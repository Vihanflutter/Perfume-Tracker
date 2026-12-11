import express from 'express';
import dns from 'node:dns/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  RawPerfumeListing,
  SearchApiResponse,
  StoreFetchTelemetry,
  StoreOffer,
  StorePlatform,
} from './src/types/perfume.ts';
import {
  extractOffersFromText,
  isPrivateOrReservedIp,
  parsePerfumeMetadata,
  sanitizeExternalUrl,
  validateStoreUrl,
} from './src/lib/parser.ts';
import { evaluateQueryMatch } from './src/lib/matcher.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface StoreRequestDescriptor {
  id: string;
  name: string;
  url: string;
  domain: string;
  platform: StorePlatform;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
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

const offerCache = new Map<string, CacheEntry<StoreOffer[]>>();
const sitemapCache = new Map<string, CacheEntry<string[]>>();
const rscCatalogCache = new Map<string, CacheEntry<RscCatalogProduct[]>>();

const OFFER_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const SITEMAP_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
const RSC_CATALOG_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_RESPONSE_BYTES = 5_500_000; // 5.5 MB safety cap (accommodates Next.js RSC catalogs)

async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  const check = validateStoreUrl(rawUrl);
  if (!check.valid || !check.hostname) {
    throw new Error(check.error || 'Invalid store URL');
  }
  const parsed = new URL(rawUrl.startsWith('http') ? rawUrl : `https://${rawUrl}`);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http and https URLs are permitted');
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
  return parsed;
}

async function safeFetchText(rawUrl: string, timeoutMs = 6500, maxRedirects = 3): Promise<{ ok: boolean; status: number; text: string; finalUrl: string }> {
  let currentUrl = rawUrl;
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const safeUrl = await assertSafePublicUrl(currentUrl);
    const response = await fetch(safeUrl.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json, text/html, application/xml;q=0.9, */*;q=0.8',
        'Accept-Language': 'en-IN,en;q=0.9',
      },
    });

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
    if (!reader) {
      return { ok: response.ok, status: response.status, text: '', finalUrl: safeUrl.toString() };
    }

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
    const text = chunks.map((c) => decoder.decode(c, { stream: true })).join('') + decoder.decode();
    return {
      ok: response.ok,
      status: response.status,
      text,
      finalUrl: safeUrl.toString(),
    };
  }

  return { ok: false, status: 310, text: '', finalUrl: currentUrl };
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
  const cached = offerCache.get(store.id);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }
  try {
    const res = await safeFetchText(store.url, 5500);
    if (!res.ok || !res.text) return cached?.value || [];
    const visibleText = stripHtmlToReadableText(res.text);
    const offers = extractOffersFromText(visibleText, store.id, new Date().toISOString());
    offerCache.set(store.id, {
      value: offers,
      expiresAt: Date.now() + OFFER_CACHE_TTL_MS,
    });
    return offers;
  } catch {
    return cached?.value || [];
  }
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
  query: string
): Promise<RawPerfumeListing[]> {
  const encodedQ = encodeURIComponent(query);
  const suggestUrl = `${store.url}/search/suggest.json?q=${encodedQ}&resources[type]=product&resources[limit]=10`;
  const suggestRes = await safeFetchText(suggestUrl, 6000);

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

  // Fallback to /products.json scan if predictive search returned nothing
  if (products.length === 0) {
    const catalogRes = await safeFetchText(`${store.url}/products.json?limit=80`, 6000);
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
        return buildShopifyDetailListings(store, matched.slice(0, 6));
      } catch {
        return [];
      }
    }
    return [];
  }

  // Require all core query tokens + exclude inspired-by clones, prioritizing exact non-flanker matches first
  const relevant = products
    .filter((p) => p.title && matchesStoreQuery(p.title, query))
    .sort((a, b) => {
      const aStrict = evaluateQueryMatch(a.title || '', query).strictMatch ? 1 : 0;
      const bStrict = evaluateQueryMatch(b.title || '', query).strictMatch ? 1 : 0;
      return bStrict - aStrict;
    })
    .slice(0, 6);

  const detailResults = await Promise.all(
    relevant.map(async (item): Promise<RawPerfumeListing[]> => {
      const handle =
        item.handle ||
        (item.url ? item.url.split('/products/')[1]?.split('?')[0]?.split('#')[0] : undefined);

      if (handle) {
        try {
          const detailRes = await safeFetchText(`${store.url}/products/${encodeURIComponent(handle)}.json`, 6500);
          if (detailRes.ok && detailRes.text) {
            const detailJson = JSON.parse(detailRes.text) as { product?: ShopifyProductDetail };
            if (detailJson.product && Array.isArray(detailJson.product.variants) && detailJson.product.variants.length > 0) {
              return buildShopifyDetailListings(store, [detailJson.product]);
            }
          }
        } catch {
          // Fall through to suggest summary item
        }
      }

      const listedPrice = Number.parseFloat(String(item.price || '0'));
      if (!Number.isFinite(listedPrice) || listedPrice <= 0) return [];
      const mrp = Number.parseFloat(String(item.compare_at_price_max || '0'));
      const title = decodeHtmlEntities(item.title || 'Perfume');
      const meta = parsePerfumeMetadata(title, '', item.vendor || '', listedPrice, Number.isFinite(mrp) ? mrp : undefined);
      const cleanUrl = sanitizeExternalUrl(
        item.url ? item.url.split('?')[0] : `/products/${handle || ''}`,
        store.url
      );
      const imageUrl = item.image || item.featured_image?.url;

      return [
        {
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
        },
      ];
    })
  );

  return detailResults.flat();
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

    // Keep up to 4 most distinct variants per product (e.g. full bottle + key decant sizes) so table stays clean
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

  // Prefer keeping the highest-price retail bottle, a 10ml/5ml decant, and any tester/partial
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
  const res = await safeFetchText(url, 6000);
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

          // If AggregateOffer also exposes a distinct full-bottle highPrice, add it as the Full Bottle variant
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
  query: string
): Promise<RawPerfumeListing[]> {
  let urls: string[] = [];
  const cached = sitemapCache.get(store.id);
  if (cached && cached.expiresAt > Date.now()) {
    urls = cached.value;
  } else {
    const res = await safeFetchText(`${store.url}/sitemap.xml`, 5500);
    if (res.ok && res.text) {
      urls = [...res.text.matchAll(/<loc>(https?:\/\/[^<]+)<\/loc>/gi)].map((m) => m[1]);
      sitemapCache.set(store.id, { value: urls, expiresAt: Date.now() + SITEMAP_CACHE_TTL_MS });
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
    .slice(0, 4);

  const results = await Promise.all(
    matchedUrls.map(async (productUrl) => {
      try {
        const res = await safeFetchText(productUrl, 5000);
        if (!res.ok || !res.text) return [];
        const fromLd = extractProductsFromJsonLd(res.text, store, productUrl).filter((item) =>
          matchesStoreQuery(item.title, query)
        );
        if (fromLd.length > 0) return fromLd;

        // Fallback to OG tags + ₹ price regex on product page
        const ogTitle = res.text.match(/<meta[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["']/i)?.[1];
        const titleTag = res.text.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1];
        const title = decodeHtmlEntities((ogTitle || titleTag || '').split('|')[0]);
        if (!title || !matchesStoreQuery(title, query)) return [];
        const priceMatch = res.text.match(/(?:₹|Rs\.?\s*)([\d,]{3,6})/i);
        const price = priceMatch ? Number.parseInt(priceMatch[1].replace(/,/g, ''), 10) : 0;
        if (price < 100) return [];
        const meta = parsePerfumeMetadata(title, '', '', price);
        return [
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
          } satisfies RawPerfumeListing,
        ];
      } catch {
        return [];
      }
    })
  );

  return results.flat();
}

const UPPERCASE_PRESERVE = new Set(['EDP', 'EDT', 'EDC', 'YSL', 'JPG', '9PM', '9AM', 'CDNIM', 'ADG', 'BDC', 'II', 'III', 'IV']);

function formatCleanProductTitle(brand: string, rawName: string): string {
  const cleanName = decodeHtmlEntities(rawName).trim();
  const cleanBrand = decodeHtmlEntities(brand).trim();

  // If the storefront stores titles in ALL CAPS (e.g. "CLUB DE NUIT INTENSE MAN PURE PARFUM"),
  // convert to crisp Title Case while preserving fragrance acronyms.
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
  query: string
): Promise<RawPerfumeListing[]> {
  // 0. Instant cached lookup for Next.js RSC catalog storefronts (e.g., Whiff Culture)
  const cachedCatalog = rscCatalogCache.get(store.id);
  if (cachedCatalog && cachedCatalog.expiresAt > Date.now()) {
    return searchNextRscCatalog(store, cachedCatalog.value, query);
  }

  const searchUrl = `${store.url}/search?q=${encodeURIComponent(query)}`;
  const res = await safeFetchText(searchUrl, 8000);

  if (res.ok && res.text) {
    // 1. Parse embedded Next.js RSC product catalog (extracts all variants, prices, stock, and CDN images)
    const rscCatalog = parseNextRscCatalog(res.text);
    if (rscCatalog.length >= 10) {
      rscCatalogCache.set(store.id, {
        value: rscCatalog,
        expiresAt: Date.now() + RSC_CATALOG_TTL_MS,
      });
    }
    if (rscCatalog.length > 0) {
      return searchNextRscCatalog(store, rscCatalog, query);
    }

    // 2. Check JSON-LD products
    const ldItems = extractProductsFromJsonLd(res.text, store, searchUrl).filter(
      (item) => matchesStoreQuery(item.title, query)
    );
    if (ldItems.length > 0) return ldItems.slice(0, 6);
  }

  // 3. Try Shopify suggest just in case a custom site runs Shopify
  const shopifyTry = await searchShopifyStore(store, query).catch(() => []);
  if (shopifyTry.length > 0) return shopifyTry;

  if (!res.ok || !res.text) {
    return searchSitemapStore(store, query);
  }

  // 4. Fallback anchor-card parser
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
  try {
    const [listings, offers] = await Promise.all([
      (async () => {
        if (store.platform === 'shopify') {
          return searchShopifyStore(store, query);
        }
        if (store.platform === 'woocommerce') {
          return searchWooCommerceStore(store, query);
        }
        if (store.platform === 'sitemap-jsonld') {
          return searchSitemapStore(store, query);
        }
        return searchGenericHtmlStore(store, query);
      })(),
      fetchStoreOffers(store),
    ]);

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
    return {
      listings: [],
      offers: [],
      telemetry: {
        storeId: store.id,
        storeName: store.name,
        domain: store.domain,
        status: 'error',
        matchCount: 0,
        detectedOffersCount: 0,
        latencyMs: Date.now() - start,
        error: err instanceof Error ? err.message : 'Store unreachable',
      },
    };
  }
}

async function createServer() {
  const app = express();
  app.use(express.json({ limit: '100kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, timestamp: new Date().toISOString() });
  });

  // Search across all enabled stores (default 10 + any user-added websites)
  app.post('/api/search', async (req, res) => {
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

    // 1. Check Shopify
    try {
      const sh = await safeFetchText(`${baseUrl}/products.json?limit=2`, 5000);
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

    // 2. Check WooCommerce
    if (platform === 'html-generic') {
      try {
        const wc = await safeFetchText(`${baseUrl}/wp-json/wc/store/v1/products?per_page=2`, 5000);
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

    // 3. Fetch homepage for title + active offers
    let detectedOffers: StoreOffer[] = [];
    let reachable = false;
    try {
      const home = await safeFetchText(baseUrl, 5500);
      if (home.ok && home.text) {
        reachable = true;
        const ogSite = home.text.match(/<meta[^>]*property=["']og:site_name["'][^>]*content=["']([^"']+)["']/i)?.[1];
        const titleTag = home.text.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1];
        const candidateName = decodeHtmlEntities((ogSite || titleTag || '').split(/[|–—-]/)[0]).trim();
        if (candidateName && candidateName.length >= 2 && candidateName.length <= 40) {
          storeName = candidateName;
        }
        detectedOffers = extractOffersFromText(stripHtmlToReadableText(home.text), storeId, new Date().toISOString());
      }
    } catch {
      // Store might block homepage bot requests while allowing JSON or vice versa
    }

    // 4. Check sitemap if still generic
    if (platform === 'html-generic') {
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

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`ScentIndex server listening on http://localhost:${port}`);
  });
}

createServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
