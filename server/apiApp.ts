import express from 'express';
import dns from 'node:dns/promises';
import type {
  RawPerfumeListing,
  SearchApiResponse,
  StoreFetchTelemetry,
  StoreOffer,
  StorePlatform,
} from '../src/types/perfume.ts';
import {
  extractOffersFromText,
  isPrivateOrReservedIp,
  parsePerfumeMetadata,
  sanitizeExternalUrl,
  validateStoreUrl,
} from '../src/lib/parser.ts';
import { evaluateQueryMatch } from '../src/lib/matcher.ts';
import {
  detectRateLimitOrBlock,
  DomainProtectionManager,
  DomainThrottledError,
  normalizeDomainKey,
  normalizeQueryCacheKey,
  StaleTtlCache,
} from '../src/lib/fetchGuard.ts';

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface StoreRequestDescriptor {
  id: string;
  name: string;
  url: string;
  domain: string;
  platform: StorePlatform;
}

interface RscCatalogVariant {
  size: string;
  price: number;
  compareAtPrice?: number;
  inStock: boolean;
}

interface RscCatalogProduct {
  slug: string;
  name: string;
  brand: string;
  concentration?: string;
  image?: string;
  variants: RscCatalogVariant[];
}

interface SafeFetchResult {
  ok: boolean;
  status: number;
  text: string;
  finalUrl: string;
  blocked?: boolean;
  blockReason?: string;
}

const OFFER_CACHE_TTL_MS = 60 * 60 * 1000; // 60 minutes fresh
const OFFER_STALE_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours stale fallback
const OFFER_FORCE_REFRESH_MIN_GAP_MS = 3 * 60 * 1000; // Prevent spam clicking Refresh Offers
const SITEMAP_CACHE_TTL_MS = 60 * 60 * 1000; // 60 minutes fresh
const RSC_CATALOG_TTL_MS = 45 * 60 * 1000; // 45 minutes fresh (large Next.js catalog)
const SEARCH_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes fresh per (store, query)
const PRODUCT_DETAIL_TTL_MS = 30 * 60 * 1000; // 30 minutes fresh per product URL/handle
const MAX_RESPONSE_BYTES = 5_500_000; // 5.5 MB safety cap (accommodates Next.js RSC catalogs)
const PER_STORE_SEARCH_DEADLINE_MS = 12_500; // Keeps /api/search well under Vercel's 30s function cap
const DETAIL_LOOP_SOFT_BUDGET_MS = 8_000; // Stop fetching extra detail pages if a store is slow

const offerCache = new StaleTtlCache<StoreOffer[]>({
  freshTtlMs: OFFER_CACHE_TTL_MS,
  staleTtlMs: OFFER_STALE_TTL_MS,
  maxEntries: 120,
});
const sitemapCache = new StaleTtlCache<string[]>({
  freshTtlMs: SITEMAP_CACHE_TTL_MS,
  staleTtlMs: 12 * 60 * 60 * 1000,
  maxEntries: 60,
});
const rscCatalogCache = new StaleTtlCache<RscCatalogProduct[]>({
  freshTtlMs: RSC_CATALOG_TTL_MS,
  staleTtlMs: 8 * 60 * 60 * 1000,
  maxEntries: 40,
});
const searchResultCache = new StaleTtlCache<RawPerfumeListing[]>({
  freshTtlMs: SEARCH_CACHE_TTL_MS,
  staleTtlMs: 4 * 60 * 60 * 1000,
  maxEntries: 600,
});
const productDetailCache = new StaleTtlCache<RawPerfumeListing[]>({
  freshTtlMs: PRODUCT_DETAIL_TTL_MS,
  staleTtlMs: 6 * 60 * 60 * 1000,
  maxEntries: 800,
});
const safeHostCache = new StaleTtlCache<boolean>({
  freshTtlMs: 30 * 60 * 1000,
  staleTtlMs: 30 * 60 * 1000,
  maxEntries: 200,
});

// Polite per-domain scheduler: 1 request at a time per storefront, 450-700ms jittered spacing,
// max 14 requests/min per host, and exponential 5m -> 15m -> 30m circuit-breaker on 429/403/WAF.
const domainGuard = new DomainProtectionManager({
  minIntervalMs: 450,
  jitterMs: 250,
  maxRequestsPerWindow: 14,
  windowMs: 60_000,
  cooldownStepsMs: [5 * 60_000, 15 * 60_000, 30 * 60_000],
});

async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  const check = validateStoreUrl(rawUrl);
  if (!check.valid || !check.hostname) {
    throw new Error(check.error || 'Invalid store URL');
  }
  const parsed = new URL(rawUrl.startsWith('http') ? rawUrl : `https://${rawUrl}`);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http and https URLs are permitted');
  }
  const hostKey = parsed.hostname.toLowerCase();
  if (safeHostCache.getFresh(hostKey)) {
    return parsed;
  }
  const records = await dns.lookup(parsed.hostname, { all: true });
  if (!records || records.length === 0) {
    throw new Error('Domain could not be resolved');
  }
  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error('Private or loopback destination blocked');
    }
  }
  safeHostCache.set(hostKey, true);
  return parsed;
}

async function safeFetchText(rawUrl: string, timeoutMs = 5500, maxRedirects = 3): Promise<SafeFetchResult> {
  return domainGuard.coalesce(`url::${rawUrl}`, async (): Promise<SafeFetchResult> => {
    let currentUrl = rawUrl;
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      const safeUrl = await assertSafePublicUrl(currentUrl);
      const domainKey = normalizeDomainKey(safeUrl.hostname);

      const guardCheck = domainGuard.canMakeRequest(domainKey);
      if (!guardCheck.allowed) {
        return {
          ok: false,
          status: 429,
          text: '',
          finalUrl: safeUrl.toString(),
          blocked: true,
          blockReason: guardCheck.reason,
        };
      }

      let response: Response;
      try {
        response = await domainGuard.schedule(domainKey, () =>
          fetch(safeUrl.toString(), {
            method: 'GET',
            redirect: 'manual',
            signal: AbortSignal.timeout(timeoutMs),
            headers: {
              'User-Agent': USER_AGENT,
              Accept: 'application/json, text/html, application/xml;q=0.9, */*;q=0.8',
              'Accept-Language': 'en-IN,en-GB;q=0.9,en-US;q=0.8,en;q=0.7',
              'Upgrade-Insecure-Requests': '1',
            },
          })
        );
      } catch (err) {
        if (err instanceof DomainThrottledError) {
          return {
            ok: false,
            status: 429,
            text: '',
            finalUrl: safeUrl.toString(),
            blocked: true,
            blockReason: err.message,
          };
        }
        throw err;
      }

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) {
          return { ok: false, status: response.status, text: '', finalUrl: safeUrl.toString() };
        }
        currentUrl = new URL(location, safeUrl).toString();
        continue;
      }

      const contentLength = Number(response.headers.get('content-length') || '0');
      if (contentLength > MAX_RESPONSE_BYTES) {
        return { ok: false, status: 413, text: '', finalUrl: safeUrl.toString() };
      }

      const reader = response.body?.getReader();
      let text = '';
      if (reader) {
        const chunks: Uint8Array[] = [];
        let total = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            total += value.byteLength;
            if (total > MAX_RESPONSE_BYTES) {
              await reader.cancel();
              break;
            }
            chunks.push(value);
          }
        }
        const decoder = new TextDecoder('utf-8');
        text = chunks.map((c) => decoder.decode(c, { stream: true })).join('') + decoder.decode();
      }

      const blockCheck = detectRateLimitOrBlock(
        response.status,
        text.slice(0, 4500),
        response.headers.get('retry-after'),
        response.headers.get('cf-mitigated')
      );

      if (blockCheck.blocked) {
        domainGuard.recordBlock(
          domainKey,
          blockCheck.reason || `HTTP ${response.status}`,
          blockCheck.retryAfterMs
        );
        return {
          ok: false,
          status: response.status,
          text: '',
          finalUrl: safeUrl.toString(),
          blocked: true,
          blockReason: blockCheck.reason,
        };
      }

      if (response.ok) {
        domainGuard.recordSuccess(domainKey);
      }

      return {
        ok: response.ok,
        status: response.status,
        text,
        finalUrl: safeUrl.toString(),
      };
    }

    return { ok: false, status: 310, text: '', finalUrl: currentUrl };
  });
}

function stripHtmlToReadableText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ');
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchStoreOffers(store: StoreRequestDescriptor, forceRefresh = false): Promise<StoreOffer[]> {
  if (!forceRefresh) {
    const fresh = offerCache.getFresh(store.id);
    if (fresh !== undefined) return fresh;
  } else {
    // Even on manual refresh, enforce a polite minimum gap so rapid clicks cannot flood store homepages
    const ageMs = offerCache.getEntryAgeMs(store.id);
    if (ageMs !== undefined && ageMs < OFFER_FORCE_REFRESH_MIN_GAP_MS) {
      return offerCache.getStale(store.id) || [];
    }
  }

  if (domainGuard.isCoolingDown(store.domain)) {
    return offerCache.getStale(store.id) || [];
  }

  return domainGuard.coalesce(`offers::${store.id}`, async () => {
    try {
      const res = await safeFetchText(store.url, 5000);
      if (!res.ok || !res.text) {
        return offerCache.getStale(store.id) || [];
      }
      const visibleText = stripHtmlToReadableText(res.text);
      const offers = extractOffersFromText(visibleText, store.id, new Date().toISOString());
      offerCache.set(store.id, offers);
      return offers;
    } catch {
      return offerCache.getStale(store.id) || [];
    }
  });
}

function matchesStoreQuery(title: string, query: string): boolean {
  return evaluateQueryMatch(title, query).looseMatch;
}

interface ShopifySuggestProduct {
  id?: number | string;
  title?: string;
  handle?: string;
  url?: string;
  image?: string;
  featured_image?: { url?: string };
  vendor?: string;
  price?: string | number;
  compare_at_price_max?: string | number;
  available?: boolean;
}

interface ShopifyProductVariant {
  id?: number | string;
  title?: string;
  price?: string | number;
  compare_at_price?: string | number | null;
  available?: boolean;
}

interface ShopifyProductDetail {
  id?: number | string;
  title?: string;
  handle?: string;
  vendor?: string;
  images?: Array<{ src?: string }>;
  variants?: ShopifyProductVariant[];
}

async function searchShopifyStore(
  store: StoreRequestDescriptor,
  query: string,
  startedAt: number
): Promise<RawPerfumeListing[]> {
  const encodedQ = encodeURIComponent(query);
  const suggestUrl = `${store.url}/search/suggest.json?q=${encodedQ}&resources[type]=product&resources[limit]=10`;
  const suggestRes = await safeFetchText(suggestUrl, 5500);

  let products: ShopifySuggestProduct[] = [];
  if (suggestRes.ok && suggestRes.text) {
    try {
      const parsed = JSON.parse(suggestRes.text) as {
        resources?: { results?: { products?: ShopifySuggestProduct[] } };
      };
      products = parsed?.resources?.results?.products || [];
    } catch {
      products = [];
    }
  }

  // If the storefront signaled rate-limiting/WAF, stop immediately instead of firing fallback requests
  if (suggestRes.blocked) {
    return [];
  }

  // Fallback to /products.json scan only if predictive search returned nothing and domain is healthy
  if (products.length === 0) {
    const catalogRes = await safeFetchText(`${store.url}/products.json?limit=50`, 5500);
    if (catalogRes.ok && catalogRes.text) {
      try {
        const parsed = JSON.parse(catalogRes.text) as { products?: ShopifyProductDetail[] };
        const matched = (parsed.products || [])
          .filter((p) => p.title && matchesStoreQuery(p.title, query))
          .sort((a, b) => {
            const aStrict = evaluateQueryMatch(a.title || '', query).strictMatch ? 1 : 0;
            const bStrict = evaluateQueryMatch(b.title || '', query).strictMatch ? 1 : 0;
            return bStrict - aStrict;
          });
        return buildShopifyDetailListings(store, matched.slice(0, 4));
      } catch {
        return [];
      }
    }
    return [];
  }

  // Require all core query tokens + exclude inspired-by clones, prioritizing exact non-flanker matches first.
  // Limit to top 4 products and fetch details sequentially with caching so we never burst-hit a storefront.
  const relevant = products
    .filter((p) => p.title && matchesStoreQuery(p.title, query))
    .sort((a, b) => {
      const aStrict = evaluateQueryMatch(a.title || '', query).strictMatch ? 1 : 0;
      const bStrict = evaluateQueryMatch(b.title || '', query).strictMatch ? 1 : 0;
      return bStrict - aStrict;
    })
    .slice(0, 4);

  const detailResults: RawPerfumeListing[] = [];

  for (const item of relevant) {
    const handle =
      item.handle ||
      (item.url ? item.url.split('/products/')[1]?.split('?')[0]?.split('#')[0] : undefined);

    if (handle) {
      const cacheKey = `${store.id}::shopify::${handle.toLowerCase()}`;
      const cachedDetail = productDetailCache.getFresh(cacheKey);
      if (cachedDetail) {
        detailResults.push(...cachedDetail);
        continue;
      }

      const withinTimeBudget = Date.now() - startedAt < DETAIL_LOOP_SOFT_BUDGET_MS;
      if (withinTimeBudget && !domainGuard.isCoolingDown(store.domain)) {
        try {
          const detailRes = await safeFetchText(`${store.url}/products/${encodeURIComponent(handle)}.json`, 5000);
          if (detailRes.ok && detailRes.text) {
            const detailJson = JSON.parse(detailRes.text) as { product?: ShopifyProductDetail };
            if (detailJson.product && Array.isArray(detailJson.product.variants) && detailJson.product.variants.length > 0) {
              const built = buildShopifyDetailListings(store, [detailJson.product]);
              productDetailCache.set(cacheKey, built);
              detailResults.push(...built);
              continue;
            }
          }
        } catch {
          // Fall through to cached stale detail or suggest summary item
        }
      }

      const staleDetail = productDetailCache.getStale(cacheKey);
      if (staleDetail) {
        detailResults.push(...staleDetail);
        continue;
      }
    }

    const listedPrice = Number.parseFloat(String(item.price || '0'));
    if (!Number.isFinite(listedPrice) || listedPrice <= 0) continue;
    const mrp = Number.parseFloat(String(item.compare_at_price_max || '0'));
    const title = decodeHtmlEntities(item.title || 'Perfume');
    const meta = parsePerfumeMetadata(title, '', item.vendor || '', listedPrice, Number.isFinite(mrp) ? mrp : undefined);
    const cleanUrl = sanitizeExternalUrl(
      item.url ? item.url.split('?')[0] : `/products/${handle || ''}`,
      store.url
    );
    const imageUrl = item.image || item.featured_image?.url;

    detailResults.push({
      id: `${store.id}-${item.id || handle || title}`,
      storeId: store.id,
      storeName: store.name,
      storeDomain: store.domain,
      title,
      variantTitle: meta.volumeMl ? `${meta.volumeMl}ml` : meta.format === 'decant' ? 'Decant / Starting' : 'Standard',
      brand: meta.brand,
      url: cleanUrl,
      image: imageUrl ? sanitizeExternalUrl(imageUrl, store.url) : undefined,
      listedPrice: Math.round(listedPrice),
      mrpPrice: Number.isFinite(mrp) && mrp > listedPrice ? Math.round(mrp) : undefined,
      inStock: item.available !== false,
      volumeMl: meta.volumeMl,
      format: meta.format,
      concentration: meta.concentration,
      fetchedAt: new Date().toISOString(),
      isLive: true,
    });
  }

  return detailResults;
}

function buildShopifyDetailListings(
  store: StoreRequestDescriptor,
  products: ShopifyProductDetail[]
): RawPerfumeListing[] {
  const nowIso = new Date().toISOString();
  const out: RawPerfumeListing[] = [];

  for (const prod of products) {
    const title = decodeHtmlEntities(prod.title || '');
    if (!title) continue;
    const handle = prod.handle || '';
    const productUrl = sanitizeExternalUrl(`/products/${handle}`, store.url);
    const image = prod.images?.[0]?.src ? sanitizeExternalUrl(prod.images[0].src, store.url) : undefined;
    const variants = prod.variants || [];

    const pickedVariants = pickRepresentativeVariants(variants);

    for (const v of pickedVariants) {
      const price = Number.parseFloat(String(v.price || '0'));
      if (!Number.isFinite(price) || price <= 0) continue;
      const compareAt = v.compare_at_price ? Number.parseFloat(String(v.compare_at_price)) : 0;
      const rawVariant = v.title && v.title !== 'Default Title' ? decodeHtmlEntities(v.title) : '';
      const meta = parsePerfumeMetadata(title, rawVariant, prod.vendor || '', price, compareAt > 0 ? compareAt : undefined);

      out.push({
        id: `${store.id}-${prod.id || handle}-${v.id || rawVariant || 'default'}`,
        storeId: store.id,
        storeName: store.name,
        storeDomain: store.domain,
        title,
        variantTitle: rawVariant || (meta.volumeMl ? `${meta.volumeMl}ml` : meta.format === 'decant' ? 'Decant / Starting' : 'Standard'),
        brand: meta.brand,
        url: productUrl,
        image,
        listedPrice: Math.round(price),
        mrpPrice: Number.isFinite(compareAt) && compareAt > price ? Math.round(compareAt) : undefined,
        inStock: v.available !== false,
        volumeMl: meta.volumeMl,
        format: meta.format,
        concentration: meta.concentration,
        fetchedAt: nowIso,
        isLive: true,
      });
    }
  }
  return out;
}

function pickRepresentativeVariants(variants: ShopifyProductVariant[]): ShopifyProductVariant[] {
  const valid = variants.filter((v) => {
    const p = Number.parseFloat(String(v.price || '0'));
    return Number.isFinite(p) && p > 0;
  });
  if (valid.length <= 3) return valid;

  const sorted = [...valid].sort(
    (a, b) => Number.parseFloat(String(b.price || '0')) - Number.parseFloat(String(a.price || '0'))
  );
  const picks: ShopifyProductVariant[] = [sorted[0]];
  const tenMl = valid.find((v) => /\b10\s*ml\b/i.test(v.title || ''));
  if (tenMl && tenMl !== sorted[0]) picks.push(tenMl);
  const fiveMl = valid.find((v) => /\b5\s*ml\b/i.test(v.title || ''));
  if (fiveMl && !picks.includes(fiveMl)) picks.push(fiveMl);
  const smallest = sorted[sorted.length - 1];
  if (picks.length < 3 && !picks.includes(smallest)) picks.push(smallest);

  return picks;
}

interface WooProduct {
  id?: number;
  name?: string;
  permalink?: string;
  is_in_stock?: boolean;
  images?: Array<{ src?: string }>;
  prices?: {
    price?: string;
    regular_price?: string;
    currency_minor_unit?: number;
  };
}

async function searchWooCommerceStore(
  store: StoreRequestDescriptor,
  query: string
): Promise<RawPerfumeListing[]> {
  const url = `${store.url}/wp-json/wc/store/v1/products?search=${encodeURIComponent(query)}&per_page=10`;
  const res = await safeFetchText(url, 5500);
  if (!res.ok || !res.text) return [];

  try {
    const items = JSON.parse(res.text) as WooProduct[];
    if (!Array.isArray(items)) return [];
    const nowIso = new Date().toISOString();

    return items
      .filter((item) => item.name && matchesStoreQuery(item.name, query))
      .slice(0, 6)
      .map((item) => {
        const title = decodeHtmlEntities(item.name || '');
        const minorUnit = item.prices?.currency_minor_unit ?? 2;
        const divisor = Math.pow(10, minorUnit);
        const rawPrice = Number.parseFloat(item.prices?.price || '0');
        const rawReg = Number.parseFloat(item.prices?.regular_price || '0');
        const listedPrice = Math.round(rawPrice > 100000 ? rawPrice / divisor : rawPrice / (minorUnit > 0 && rawPrice >= 10000 ? divisor : 1));
        const mrpPrice = Math.round(rawReg > 100000 ? rawReg / divisor : rawReg / (minorUnit > 0 && rawReg >= 10000 ? divisor : 1));
        const meta = parsePerfumeMetadata(title, '', '', listedPrice, mrpPrice > listedPrice ? mrpPrice : undefined);
        return {
          id: `${store.id}-wc-${item.id || title}`,
          storeId: store.id,
          storeName: store.name,
          storeDomain: store.domain,
          title,
          variantTitle: meta.volumeMl ? `${meta.volumeMl}ml` : 'Standard',
          brand: meta.brand,
          url: sanitizeExternalUrl(item.permalink, store.url),
          image: item.images?.[0]?.src ? sanitizeExternalUrl(item.images[0].src, store.url) : undefined,
          listedPrice,
          mrpPrice: mrpPrice > listedPrice ? mrpPrice : undefined,
          inStock: item.is_in_stock !== false,
          volumeMl: meta.volumeMl,
          format: meta.format,
          concentration: meta.concentration,
          fetchedAt: nowIso,
          isLive: true,
        };
      })
      .filter((item) => item.listedPrice > 0);
  } catch {
    return [];
  }
}

function extractProductsFromJsonLd(html: string, store: StoreRequestDescriptor, fallbackUrl: string): RawPerfumeListing[] {
  const listings: RawPerfumeListing[] = [];
  const nowIso = new Date().toISOString();
  const ldRegex = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;

  for (const match of html.matchAll(ldRegex)) {
    try {
      const parsed = JSON.parse(match[1]) as Record<string, unknown>;
      const nodes: Record<string, unknown>[] = [];
      if (Array.isArray(parsed)) {
        nodes.push(...(parsed as Record<string, unknown>[]));
      } else if (Array.isArray(parsed['@graph'])) {
        nodes.push(...(parsed['@graph'] as Record<string, unknown>[]));
      } else {
        nodes.push(parsed);
      }

      for (const node of nodes) {
        const type = String(node['@type'] || '');
        if (!type.toLowerCase().includes('product')) continue;
        const name = decodeHtmlEntities(String(node.name || ''));
        if (!name) continue;
        const offersRaw = node.offers;
        const offerList = Array.isArray(offersRaw) ? offersRaw : offersRaw ? [offersRaw] : [];

        for (const off of offerList as Record<string, unknown>[]) {
          const lowPrice = Number.parseFloat(String(off.price || off.lowPrice || '0'));
          const highPrice = Number.parseFloat(String(off.highPrice || '0'));
          if (!Number.isFinite(lowPrice) || lowPrice <= 0) continue;
          const availStr = String(off.availability || '').toLowerCase();
          const inStock = !availStr.includes('outofstock');
          const itemUrl = sanitizeExternalUrl(String(off.url || node.url || fallbackUrl), store.url);
          const imageRaw = node.image;
          const image = typeof imageRaw === 'string'
            ? imageRaw
            : Array.isArray(imageRaw) && typeof imageRaw[0] === 'string'
              ? imageRaw[0]
              : undefined;

          const lowMeta = parsePerfumeMetadata(name, '', '', lowPrice);
          listings.push({
            id: `${store.id}-ld-${name}-${lowPrice}`,
            storeId: store.id,
            storeName: store.name,
            storeDomain: store.domain,
            title: name,
            variantTitle: lowMeta.volumeMl ? `${lowMeta.volumeMl}ml` : lowMeta.format === 'decant' ? 'Decant / Starting' : 'Standard',
            brand: lowMeta.brand,
            url: itemUrl,
            image: image ? sanitizeExternalUrl(image, store.url) : undefined,
            listedPrice: Math.round(lowPrice),
            inStock,
            volumeMl: lowMeta.volumeMl,
            format: lowMeta.format,
            concentration: lowMeta.concentration,
            fetchedAt: nowIso,
            isLive: true,
          });

          if (Number.isFinite(highPrice) && highPrice >= 1200 && highPrice > lowPrice * 1.8) {
            const highMeta = parsePerfumeMetadata(name, 'Full Bottle', '', highPrice);
            listings.push({
              id: `${store.id}-ld-${name}-${highPrice}-full`,
              storeId: store.id,
              storeName: store.name,
              storeDomain: store.domain,
              title: name,
              variantTitle: highMeta.volumeMl ? `${highMeta.volumeMl}ml Retail` : 'Full Bottle',
              brand: highMeta.brand,
              url: itemUrl,
              image: image ? sanitizeExternalUrl(image, store.url) : undefined,
              listedPrice: Math.round(highPrice),
              inStock,
              volumeMl: highMeta.volumeMl,
              format: 'full_bottle',
              concentration: highMeta.concentration,
              fetchedAt: nowIso,
              isLive: true,
            });
          }
        }
      }
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  }
  return listings;
}

async function searchSitemapStore(
  store: StoreRequestDescriptor,
  query: string,
  startedAt: number
): Promise<RawPerfumeListing[]> {
  let urls = sitemapCache.getFresh(store.id);
  if (!urls) {
    if (domainGuard.isCoolingDown(store.domain)) {
      urls = sitemapCache.getStale(store.id) || [];
    } else {
      const res = await safeFetchText(`${store.url}/sitemap.xml`, 5000);
      if (res.ok && res.text) {
        urls = [...res.text.matchAll(/<loc>(https?:\/\/[^<]+)<\/loc>/gi)].map((m) => m[1]);
        sitemapCache.set(store.id, urls);
      } else {
        urls = sitemapCache.getStale(store.id) || [];
      }
    }
  }

  const matchedUrls = urls
    .filter((u) => {
      const slug = u.toLowerCase();
      if (/privacy|shipping|terms|contact|about|blog|policy|cart|login/.test(slug)) return false;
      const slugText = slug.replace(/^https?:\/\/[^/]+/, '').replace(/[-_/]+/g, ' ');
      return matchesStoreQuery(slugText, query);
    })
    .sort((a, b) => {
      const aText = a.replace(/^https?:\/\/[^/]+/, '').replace(/[-_/]+/g, ' ');
      const bText = b.replace(/^https?:\/\/[^/]+/, '').replace(/[-_/]+/g, ' ');
      const aStrict = evaluateQueryMatch(aText, query).strictMatch ? 1 : 0;
      const bStrict = evaluateQueryMatch(bText, query).strictMatch ? 1 : 0;
      return bStrict - aStrict;
    })
    .slice(0, 3);

  const results: RawPerfumeListing[] = [];

  for (const productUrl of matchedUrls) {
    const cacheKey = `${store.id}::page::${productUrl}`;
    const cachedPage = productDetailCache.getFresh(cacheKey);
    if (cachedPage) {
      results.push(...cachedPage.filter((item) => matchesStoreQuery(item.title, query)));
      continue;
    }

    if (Date.now() - startedAt >= DETAIL_LOOP_SOFT_BUDGET_MS) {
      break;
    }

    if (domainGuard.isCoolingDown(store.domain)) {
      const stalePage = productDetailCache.getStale(cacheKey);
      if (stalePage) {
        results.push(...stalePage.filter((item) => matchesStoreQuery(item.title, query)));
      }
      break;
    }

    try {
      const res = await safeFetchText(productUrl, 4500);
      if (res.blocked) break;
      if (!res.ok || !res.text) continue;
      const allFromLd = extractProductsFromJsonLd(res.text, store, productUrl);
      if (allFromLd.length > 0) {
        productDetailCache.set(cacheKey, allFromLd);
        results.push(...allFromLd.filter((item) => matchesStoreQuery(item.title, query)));
        continue;
      }

      const ogTitle = res.text.match(/<meta[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["']/i)?.[1];
      const titleTag = res.text.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1];
      const title = decodeHtmlEntities((ogTitle || titleTag || '').split('|')[0]);
      if (!title) continue;
      const priceMatch = res.text.match(/(?:₹|Rs\.?\s*)([\d,]{3,6})/i);
      const price = priceMatch ? Number.parseInt(priceMatch[1].replace(/,/g, ''), 10) : 0;
      if (price < 100) continue;
      const meta = parsePerfumeMetadata(title, '', '', price);
      const pageListing: RawPerfumeListing[] = [
        {
          id: `${store.id}-page-${productUrl}`,
          storeId: store.id,
          storeName: store.name,
          storeDomain: store.domain,
          title,
          variantTitle: meta.volumeMl ? `${meta.volumeMl}ml` : meta.format === 'decant' ? 'Decant / Starting' : 'Standard',
          brand: meta.brand,
          url: sanitizeExternalUrl(productUrl, store.url),
          listedPrice: price,
          inStock: !/out\s+of\s+stock|sold\s+out/i.test(stripHtmlToReadableText(res.text).slice(0, 3000)),
          volumeMl: meta.volumeMl,
          format: meta.format,
          concentration: meta.concentration,
          fetchedAt: new Date().toISOString(),
          isLive: true,
        },
      ];
      productDetailCache.set(cacheKey, pageListing);
      if (matchesStoreQuery(title, query)) {
        results.push(...pageListing);
      }
    } catch {
      // skip unreachable page
    }
  }

  return results;
}

const UPPERCASE_PRESERVE = new Set(['EDP', 'EDT', 'EDC', 'YSL', 'JPG', '9PM', '9AM', 'CDNIM', 'ADG', 'BDC', 'II', 'III', 'IV']);

function formatCleanProductTitle(brand: string, rawName: string): string {
  const cleanName = decodeHtmlEntities(rawName).trim();
  const cleanBrand = decodeHtmlEntities(brand).trim();

  const isAllCaps = cleanName.length > 4 && cleanName === cleanName.toUpperCase() && /[A-Z]/.test(cleanName);
  const formattedName = isAllCaps
    ? cleanName
        .split(/\s+/)
        .map((w) => {
          const stripped = w.replace(/[^A-Z0-9]/g, '');
          if (UPPERCASE_PRESERVE.has(stripped)) return w;
          return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
        })
        .join(' ')
    : cleanName;

  if (!cleanBrand) return formattedName;
  if (formattedName.toLowerCase().startsWith(cleanBrand.toLowerCase())) {
    return formattedName;
  }
  return `${cleanBrand} ${formattedName}`;
}

function parseNextRscCatalog(html: string): RscCatalogProduct[] {
  if (!html || (!html.includes('\\"variants\\":[') && !html.includes('"variants":['))) {
    return [];
  }
  const unescaped = html.includes('\\"variants\\":[') ? html.replace(/\\"/g, '"') : html;
  const products: RscCatalogProduct[] = [];
  const seenSlugs = new Set<string>();

  let idx = 0;
  while ((idx = unescaped.indexOf('{"id":"', idx)) !== -1) {
    const varMarker = unescaped.indexOf('"variants":[', idx);
    if (varMarker === -1 || varMarker - idx > 2800) {
      idx += 7;
      continue;
    }

    const headerSlice = unescaped.slice(idx, varMarker);
    const slugMatch = headerSlice.match(/"slug":"([^"]+)"/);
    const nameMatch = headerSlice.match(/"name":"([^"]+)"/);
    if (!slugMatch || !nameMatch) {
      idx += 7;
      continue;
    }

    const slug = slugMatch[1];
    if (seenSlugs.has(slug)) {
      idx = varMarker + 12;
      continue;
    }

    const varArrayStart = varMarker + '"variants":'.length;
    const varArrayEnd = unescaped.indexOf(']', varArrayStart);
    if (varArrayEnd === -1 || varArrayEnd - varArrayStart > 4000) {
      idx = varMarker + 12;
      continue;
    }

    const brandMatch = headerSlice.match(/"brand":"([^"]*)"/);
    const concMatch = headerSlice.match(/"concentration":"([^"]*)"/);
    const imgMatch = headerSlice.match(/"images":\["(https?:\/\/[^"]+)"/);

    let parsedVariants: RscCatalogVariant[] = [];
    try {
      const rawVariants = JSON.parse(unescaped.slice(varArrayStart, varArrayEnd + 1)) as Array<{
        size?: string;
        title?: string;
        price?: number | string;
        compareAtPrice?: number | string;
        mrp?: number | string;
        inStock?: boolean;
        available?: boolean;
      }>;
      if (Array.isArray(rawVariants)) {
        parsedVariants = rawVariants
          .map((v) => {
            const price = typeof v.price === 'number' ? v.price : Number.parseFloat(String(v.price || 0));
            const rawMrp = v.compareAtPrice ?? v.mrp;
            const mrp = rawMrp !== undefined ? Number.parseFloat(String(rawMrp)) : undefined;
            return {
              size: String(v.size || v.title || 'Standard').trim(),
              price: Number.isFinite(price) ? Math.round(price) : 0,
              compareAtPrice: mrp && Number.isFinite(mrp) && mrp > price ? Math.round(mrp) : undefined,
              inStock: v.inStock !== undefined ? Boolean(v.inStock) : v.available !== false,
            };
          })
          .filter((v) => v.price >= 50 && v.price <= 150000);
      }
    } catch {
      parsedVariants = [];
    }

    if (parsedVariants.length > 0) {
      seenSlugs.add(slug);
      products.push({
        slug,
        name: nameMatch[1],
        brand: brandMatch?.[1] || '',
        concentration: concMatch?.[1] || undefined,
        image: imgMatch?.[1] || undefined,
        variants: parsedVariants,
      });
    }

    idx = varArrayEnd + 1;
  }

  return products;
}

function searchNextRscCatalog(
  store: StoreRequestDescriptor,
  catalog: RscCatalogProduct[],
  query: string
): RawPerfumeListing[] {
  const nowIso = new Date().toISOString();
  const matched = catalog
    .map((p) => {
      const fullTitle = formatCleanProductTitle(p.brand, p.name);
      const match = evaluateQueryMatch(fullTitle, query);
      return { product: p, fullTitle, match };
    })
    .filter((entry) => entry.match.looseMatch)
    .sort((a, b) => {
      if (a.match.strictMatch !== b.match.strictMatch) {
        return a.match.strictMatch ? -1 : 1;
      }
      return b.match.score - a.match.score;
    })
    .slice(0, 6);

  const listings: RawPerfumeListing[] = [];
  const seenKeys = new Set<string>();

  for (const { product, fullTitle } of matched) {
    const productUrl = sanitizeExternalUrl(`/products/${product.slug}`, store.url);
    const productImage = product.image ? sanitizeExternalUrl(product.image, store.url) : undefined;
    const concFallback = product.concentration ? parsePerfumeMetadata(product.concentration).concentration : null;

    for (const v of product.variants) {
      const dedupeKey = `${product.slug}-${v.size.toLowerCase()}-${v.price}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      const meta = parsePerfumeMetadata(fullTitle, v.size, product.brand, v.price, v.compareAtPrice);
      listings.push({
        id: `${store.id}-rsc-${product.slug}-${listings.length}`,
        storeId: store.id,
        storeName: store.name,
        storeDomain: store.domain,
        title: fullTitle,
        variantTitle: v.size,
        brand: meta.brand,
        url: productUrl,
        image: productImage,
        listedPrice: v.price,
        mrpPrice: v.compareAtPrice,
        inStock: v.inStock,
        volumeMl: meta.volumeMl,
        format: meta.format,
        concentration: meta.concentration || concFallback,
        fetchedAt: nowIso,
        isLive: true,
      });
    }
  }

  return listings;
}

async function searchGenericHtmlStore(
  store: StoreRequestDescriptor,
  query: string,
  startedAt: number
): Promise<RawPerfumeListing[]> {
  const freshCatalog = rscCatalogCache.getFresh(store.id);
  if (freshCatalog) {
    return searchNextRscCatalog(store, freshCatalog, query);
  }

  if (domainGuard.isCoolingDown(store.domain)) {
    const staleCatalog = rscCatalogCache.getStale(store.id);
    return staleCatalog ? searchNextRscCatalog(store, staleCatalog, query) : [];
  }

  const searchUrl = `${store.url}/search?q=${encodeURIComponent(query)}`;
  const res = await safeFetchText(searchUrl, 7500);

  if (res.blocked) {
    const staleCatalog = rscCatalogCache.getStale(store.id);
    return staleCatalog ? searchNextRscCatalog(store, staleCatalog, query) : [];
  }

  if (res.ok && res.text) {
    const rscCatalog = parseNextRscCatalog(res.text);
    if (rscCatalog.length >= 10) {
      rscCatalogCache.set(store.id, rscCatalog);
    }
    if (rscCatalog.length > 0) {
      return searchNextRscCatalog(store, rscCatalog, query);
    }

    const ldItems = extractProductsFromJsonLd(res.text, store, searchUrl).filter(
      (item) => matchesStoreQuery(item.title, query)
    );
    if (ldItems.length > 0) return ldItems.slice(0, 6);
  }

  if (!domainGuard.isCoolingDown(store.domain) && Date.now() - startedAt < DETAIL_LOOP_SOFT_BUDGET_MS) {
    const shopifyTry = await searchShopifyStore(store, query, startedAt).catch(() => []);
    if (shopifyTry.length > 0) return shopifyTry;
  }

  if (!res.ok || !res.text) {
    if (domainGuard.isCoolingDown(store.domain)) return [];
    return searchSitemapStore(store, query, startedAt);
  }

  const listings: RawPerfumeListing[] = [];
  const seenTitles = new Set<string>();
  const nowIso = new Date().toISOString();
  const anchorRegex = /<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]{15,1200}?)<\/a>/gi;
  for (const m of res.text.matchAll(anchorRegex)) {
    const href = m[1];
    const blockText = stripHtmlToReadableText(m[2]);
    if (!blockText || blockText.length > 260) continue;
    const priceMatch = blockText.match(/(?:₹|Rs\.?\s*)([\d,]{2,6})/i);
    if (!priceMatch) continue;
    const price = Number.parseInt(priceMatch[1].replace(/,/g, ''), 10);
    if (price < 99 || price > 150000) continue;
    const title = blockText.replace(/(?:₹|Rs\.?\s*)[\d,]+(?:\.\d{2})?/gi, '').replace(/\s+/g, ' ').trim().slice(0, 95);
    if (!title || !matchesStoreQuery(title, query) || seenTitles.has(title.toLowerCase())) continue;
    seenTitles.add(title.toLowerCase());
    const meta = parsePerfumeMetadata(title, '', '', price);
    listings.push({
      id: `${store.id}-html-${listings.length}-${price}`,
      storeId: store.id,
      storeName: store.name,
      storeDomain: store.domain,
      title,
      variantTitle: meta.volumeMl ? `${meta.volumeMl}ml` : meta.format === 'decant' ? 'Decant / Starting' : 'Standard',
      brand: meta.brand,
      url: sanitizeExternalUrl(href, store.url),
      listedPrice: price,
      inStock: !/sold\s+out|out\s+of\s+stock/i.test(blockText),
      volumeMl: meta.volumeMl,
      format: meta.format,
      concentration: meta.concentration,
      fetchedAt: nowIso,
      isLive: true,
    });
    if (listings.length >= 5) break;
  }

  return listings;
}

async function searchSingleStore(
  store: StoreRequestDescriptor,
  query: string
): Promise<{ listings: RawPerfumeListing[]; offers: StoreOffer[]; telemetry: StoreFetchTelemetry }> {
  const start = Date.now();
  const cacheKey = normalizeQueryCacheKey(store.id, query);

  const runSearch = async (): Promise<{
    listings: RawPerfumeListing[];
    offers: StoreOffer[];
    telemetry: StoreFetchTelemetry;
  }> => {
    try {
      const freshListings = searchResultCache.getFresh(cacheKey);
      if (freshListings !== undefined) {
        const cachedOffers = offerCache.getFresh(store.id) ?? offerCache.getStale(store.id) ?? [];
        return {
          listings: freshListings,
          offers: cachedOffers,
          telemetry: {
            storeId: store.id,
            storeName: store.name,
            domain: store.domain,
            status: freshListings.length > 0 ? 'ok' : 'empty',
            matchCount: freshListings.length,
            detectedOffersCount: cachedOffers.length,
            latencyMs: Date.now() - start,
          },
        };
      }

      if (domainGuard.isCoolingDown(store.domain)) {
        const staleListings = searchResultCache.getStale(cacheKey) || [];
        const staleOffers = offerCache.getStale(store.id) || [];
        return {
          listings: staleListings,
          offers: staleOffers,
          telemetry: {
            storeId: store.id,
            storeName: store.name,
            domain: store.domain,
            status: staleListings.length > 0 ? 'ok' : 'empty',
            matchCount: staleListings.length,
            detectedOffersCount: staleOffers.length,
            latencyMs: Date.now() - start,
          },
        };
      }

      const listings = await domainGuard.coalesce(`search::${cacheKey}`, async () => {
        let fetched: RawPerfumeListing[];
        if (store.platform === 'shopify') {
          fetched = await searchShopifyStore(store, query, start);
        } else if (store.platform === 'woocommerce') {
          fetched = await searchWooCommerceStore(store, query);
        } else if (store.platform === 'sitemap-jsonld') {
          fetched = await searchSitemapStore(store, query, start);
        } else {
          fetched = await searchGenericHtmlStore(store, query, start);
        }

        if (fetched.length > 0 || !domainGuard.isCoolingDown(store.domain)) {
          searchResultCache.set(cacheKey, fetched);
        } else {
          return searchResultCache.getStale(cacheKey) || [];
        }
        return fetched;
      });

      const offers =
        Date.now() - start < DETAIL_LOOP_SOFT_BUDGET_MS
          ? await fetchStoreOffers(store)
          : offerCache.getFresh(store.id) ?? offerCache.getStale(store.id) ?? [];

      return {
        listings,
        offers,
        telemetry: {
          storeId: store.id,
          storeName: store.name,
          domain: store.domain,
          status: listings.length > 0 ? 'ok' : 'empty',
          matchCount: listings.length,
          detectedOffersCount: offers.length,
          latencyMs: Date.now() - start,
        },
      };
    } catch (err) {
      const staleListings = searchResultCache.getStale(cacheKey) || [];
      const staleOffers = offerCache.getStale(store.id) || [];
      return {
        listings: staleListings,
        offers: staleOffers,
        telemetry: {
          storeId: store.id,
          storeName: store.name,
          domain: store.domain,
          status: staleListings.length > 0 ? 'ok' : 'error',
          matchCount: staleListings.length,
          detectedOffersCount: staleOffers.length,
          latencyMs: Date.now() - start,
          error: staleListings.length > 0 ? undefined : err instanceof Error ? err.message : 'Store unreachable',
        },
      };
    }
  };

  // Hard per-store deadline guarantees one slow storefront never triggers a serverless 504 timeout
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadlinePromise = new Promise<{
    listings: RawPerfumeListing[];
    offers: StoreOffer[];
    telemetry: StoreFetchTelemetry;
  }>((resolve) => {
    timer = setTimeout(() => {
      const staleListings = searchResultCache.getStale(cacheKey) || [];
      const staleOffers = offerCache.getStale(store.id) || [];
      resolve({
        listings: staleListings,
        offers: staleOffers,
        telemetry: {
          storeId: store.id,
          storeName: store.name,
          domain: store.domain,
          status: staleListings.length > 0 ? 'ok' : 'error',
          matchCount: staleListings.length,
          detectedOffersCount: staleOffers.length,
          latencyMs: Date.now() - start,
          error: staleListings.length > 0 ? undefined : 'Store response timed out',
        },
      });
    }, PER_STORE_SEARCH_DEADLINE_MS);
  });

  try {
    return await Promise.race([runSearch(), deadlinePromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function createApiApp(): express.Express {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '100kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, timestamp: new Date().toISOString() });
  });

  // Lightweight inbound rate-limiter to prevent accidental loops or abuse from flooding upstream stores
  const inboundHits = new Map<string, number[]>();
  const checkInboundLimit = (bucket: string, ip: string, maxHits: number, windowMs: number): boolean => {
    const key = `${bucket}::${ip || 'local'}`;
    const now = Date.now();
    const cutoff = now - windowMs;
    const list = (inboundHits.get(key) || []).filter((ts) => ts >= cutoff);
    if (list.length >= maxHits) {
      inboundHits.set(key, list);
      return false;
    }
    list.push(now);
    inboundHits.set(key, list);
    return true;
  };

  // Search across all enabled stores (default 10 + any user-added websites)
  app.post('/api/search', async (req, res) => {
    if (!checkInboundLimit('search', req.ip || '', 30, 60_000)) {
      res.status(429).json({ error: 'Too many searches in a short window. Please wait a few seconds.' });
      return;
    }

    const rawQuery = typeof req.body?.query === 'string' ? req.body.query.trim().slice(0, 120) : '';
    const rawStores = Array.isArray(req.body?.stores) ? req.body.stores.slice(0, 20) : [];

    if (!rawQuery) {
      res.status(400).json({ error: 'Search query is required.' });
      return;
    }

    const validPlatforms = new Set<StorePlatform>([
      'shopify',
      'woocommerce',
      'sitemap-jsonld',
      'html-generic',
    ]);
    const validatedStores: StoreRequestDescriptor[] = [];
    for (const s of rawStores as Array<{
      id?: string;
      name?: string;
      url?: string;
      platform?: StorePlatform;
    }>) {
      if (!s || typeof s.url !== 'string') continue;
      const check = validateStoreUrl(s.url);
      if (!check.valid || !check.normalizedUrl || !check.hostname) continue;
      const platform: StorePlatform =
        s.platform && validPlatforms.has(s.platform) ? s.platform : 'html-generic';
      validatedStores.push({
        id: String(s.id || check.hostname).slice(0, 64),
        name: String(s.name || check.hostname).slice(0, 80),
        url: check.normalizedUrl,
        domain: check.hostname.replace(/^www\./, ''),
        platform,
      });
    }

    if (validatedStores.length === 0) {
      res.status(400).json({ error: 'At least one valid store URL is required.' });
      return;
    }

    const results = await Promise.all(
      validatedStores.map((store) => searchSingleStore(store, rawQuery))
    );

    const listings: RawPerfumeListing[] = [];
    const detectedOffersByStore: Record<string, StoreOffer[]> = {};
    const storeStats: StoreFetchTelemetry[] = [];

    for (const r of results) {
      listings.push(...r.listings);
      if (r.offers.length > 0) {
        detectedOffersByStore[r.telemetry.storeId] = r.offers;
      }
      storeStats.push(r.telemetry);
    }

    const payload: SearchApiResponse = {
      query: rawQuery,
      fetchedAt: new Date().toISOString(),
      listings,
      detectedOffersByStore,
      storeStats,
    };

    res.json(payload);
  });

  // Live refresh offers from all active stores
  app.post('/api/offers', async (req, res) => {
    if (!checkInboundLimit('offers', req.ip || '', 12, 60_000)) {
      res.status(429).json({ error: 'Too many offer refresh requests. Please wait briefly.' });
      return;
    }

    const rawStores = Array.isArray(req.body?.stores) ? req.body.stores.slice(0, 20) : [];
    const offersByStore: Record<string, StoreOffer[]> = {};

    await Promise.all(
      rawStores.map(async (s: { id?: string; name?: string; url?: string; platform?: StorePlatform }) => {
        if (!s || typeof s.url !== 'string') return;
        const check = validateStoreUrl(s.url);
        if (!check.valid || !check.normalizedUrl || !check.hostname) return;
        const desc: StoreRequestDescriptor = {
          id: String(s.id || check.hostname).slice(0, 64),
          name: String(s.name || check.hostname).slice(0, 80),
          url: check.normalizedUrl,
          domain: check.hostname.replace(/^www\./, ''),
          platform: s.platform || 'html-generic',
        };
        const offers = await fetchStoreOffers(desc, true);
        offersByStore[desc.id] = offers;
      })
    );

    res.json({
      fetchedAt: new Date().toISOString(),
      offersByStore,
    });
  });

  // Probe any user-added perfume website URL -> auto-detect platform, store title, and live offers
  app.post('/api/probe-store', async (req, res) => {
    if (!checkInboundLimit('probe', req.ip || '', 8, 60_000)) {
      res.status(429).json({ error: 'Too many store checks in a minute. Please wait briefly.' });
      return;
    }

    const rawUrl = typeof req.body?.url === 'string' ? req.body.url : '';
    const check = validateStoreUrl(rawUrl);
    if (!check.valid || !check.normalizedUrl || !check.hostname) {
      res.status(400).json({ error: check.error || 'Invalid website URL.' });
      return;
    }

    const baseUrl = check.normalizedUrl;
    const domain = check.hostname.replace(/^www\./, '');
    const storeId = domain.replace(/[^a-z0-9]/gi, '-').toLowerCase();

    try {
      await assertSafePublicUrl(baseUrl);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to reach store domain.' });
      return;
    }

    let platform: StorePlatform = 'html-generic';
    let sampleProduct = '';
    let storeName = domain.split('.')[0].replace(/(^|-)([a-z])/g, (_, sep, ch) => (sep ? ' ' : '') + ch.toUpperCase());
    let detectedOffers: StoreOffer[] = [];
    let reachable = false;
    let homeHtml = '';

    try {
      const home = await safeFetchText(baseUrl, 5000);
      if (home.ok && home.text) {
        reachable = true;
        homeHtml = home.text;
        const ogSite = home.text.match(/<meta[^>]*property=["']og:site_name["'][^>]*content=["']([^"']+)["']/i)?.[1];
        const titleTag = home.text.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1];
        const candidateName = decodeHtmlEntities((ogSite || titleTag || '').split(/[|–—-]/)[0]).trim();
        if (candidateName && candidateName.length >= 2 && candidateName.length <= 40) {
          storeName = candidateName;
        }
        detectedOffers = extractOffersFromText(stripHtmlToReadableText(home.text), storeId, new Date().toISOString());
        offerCache.set(storeId, detectedOffers);
      }
    } catch {
      // Store might block homepage while exposing public JSON
    }

    const hintsShopify = !homeHtml || /cdn\.shopify\.com|Shopify\.shop|shopify-section/i.test(homeHtml);
    const hintsWoo = !homeHtml || /wp-content\/plugins\/woocommerce|woocommerce|wp-json/i.test(homeHtml);

    if (hintsShopify && !domainGuard.isCoolingDown(domain)) {
      try {
        const sh = await safeFetchText(`${baseUrl}/products.json?limit=2`, 4500);
        if (sh.ok && sh.text) {
          const j = JSON.parse(sh.text) as { products?: Array<{ title?: string }> };
          if (Array.isArray(j.products) && j.products.length > 0) {
            platform = 'shopify';
            sampleProduct = j.products[0].title || '';
          }
        }
      } catch {
        // ignore
      }
    }

    if (platform === 'html-generic' && hintsWoo && !domainGuard.isCoolingDown(domain)) {
      try {
        const wc = await safeFetchText(`${baseUrl}/wp-json/wc/store/v1/products?per_page=2`, 4500);
        if (wc.ok && wc.text) {
          const j = JSON.parse(wc.text) as Array<{ name?: string }>;
          if (Array.isArray(j) && j.length > 0) {
            platform = 'woocommerce';
            sampleProduct = j[0].name || '';
          }
        }
      } catch {
        // ignore
      }
    }

    if (platform === 'html-generic' && !domainGuard.isCoolingDown(domain)) {
      try {
        const sm = await safeFetchText(`${baseUrl}/sitemap.xml`, 4000);
        if (sm.ok && sm.text.includes('<urlset')) {
          platform = 'sitemap-jsonld';
        }
      } catch {
        // ignore
      }
    }

    res.json({
      id: storeId,
      name: storeName,
      url: baseUrl,
      domain,
      platform,
      reachable: reachable || platform === 'shopify' || platform === 'woocommerce',
      sampleProduct,
      offers: detectedOffers,
    });
  });

  return app;
}
