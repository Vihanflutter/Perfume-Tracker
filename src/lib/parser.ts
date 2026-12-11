import type { PerfumeFormat, StoreOffer } from '../types/perfume';

const KNOWN_BRANDS = [
  'Rasasi',
  'Lattafa',
  'Afnan',
  'Armaf',
  'Maison Alhambra',
  'Al Haramain',
  'Ajmal',
  'Ahmed Al Maghribi',
  'Fragrance World',
  'French Avenue',
  'Swiss Arabian',
  'Rue Broca',
  'Paris Corner',
  'Khadlaj',
  'Zimaya',
  'Dior',
  'Chanel',
  'Yves Saint Laurent',
  'YSL',
  'Giorgio Armani',
  'Armani',
  'Jean Paul Gaultier',
  'JPG',
  'Versace',
  'Paco Rabanne',
  'Rabanne',
  'Tom Ford',
  'Creed',
  'Mancera',
  'Montale',
  'Nishane',
  'Xerjoff',
  'Parfums de Marly',
  'Initio',
  'Azzaro',
  'Prada',
  'Valentino',
  'Carolina Herrera',
  'Givenchy',
  'Guerlain',
  'Bvlgari',
  'Dolce & Gabbana',
  'Narciso Rodriguez',
  'Issey Miyake',
  'Nautica',
  'Davidoff',
  'Hugo Boss',
  'Montblanc',
  'Bentley',
  'Burberry',
  'Viktor & Rolf',
  'Mugler',
  'Acqua di Parma',
  'Byredo',
  'Diptyque',
  'Le Labo',
  'Amouage',
  'Roja',
  'Kayali',
];

export interface ParsedPerfumeMeta {
  volumeMl: number | null;
  format: PerfumeFormat;
  concentration: string | null;
  brand: string;
}

export function extractVolumeMl(text: string): number | null {
  if (!text) return null;
  const normalized = text.replace(/\s+/g, ' ');
  // Match patterns like "100ml", "100 ml", "100ML", "3.4 oz", "5ml", "2.5ml"
  const mlMatches = [...normalized.matchAll(/(\d+(?:\.\d+)?)\s*ml\b/gi)];
  if (mlMatches.length > 0) {
    // Pick the most plausible primary bottle/decant volume (prefer explicit variant value)
    const values = mlMatches
      .map((m) => Number.parseFloat(m[1]))
      .filter((n) => Number.isFinite(n) && n >= 1 && n <= 1000);
    if (values.length > 0) {
      return values[values.length - 1];
    }
  }
  const ozMatch = normalized.match(/(\d+(?:\.\d+)?)\s*(?:fl\.?\s*)?oz\b/i);
  if (ozMatch) {
    const oz = Number.parseFloat(ozMatch[1]);
    if (Number.isFinite(oz) && oz > 0 && oz <= 20) {
      return Math.round(oz * 29.5735);
    }
  }
  return null;
}

export function extractConcentration(text: string): string | null {
  const lower = text.toLowerCase();
  if (/\bextrait(?:\s+de\s+parfum)?\b/.test(lower)) return 'Extrait';
  if (/\belixir\b/.test(lower)) return 'Elixir';
  if (/\beau\s+de\s+parfum\b|\bedp\b/.test(lower)) return 'EDP';
  if (/\beau\s+de\s+toilette\b|\bedt\b/.test(lower)) return 'EDT';
  if (/\beau\s+de\s+cologne\b|\bedc\b/.test(lower)) return 'EDC';
  if (/\bparfum\b|\bpure\s+perfume\b/.test(lower)) return 'Parfum';
  if (/\battar\b|\bperfume\s+oil\b|\bcpo\b/.test(lower)) return 'Perfume Oil';
  if (/\bbody\s+spray\b|\bdeo\b|\bdeodorant\b/.test(lower)) return 'Body Spray';
  return null;
}

export function inferBrand(title: string, explicitVendor?: string): string {
  const cleanedVendor = (explicitVendor || '').trim();
  const combined = `${title} ${cleanedVendor}`;
  for (const brand of KNOWN_BRANDS) {
    const escaped = brand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`\\b${escaped}\\b`, 'i').test(combined)) {
      if (brand === 'YSL') return 'Yves Saint Laurent';
      if (brand === 'JPG') return 'Jean Paul Gaultier';
      return brand;
    }
  }
  if (cleanedVendor && cleanedVendor.length > 1 && !/perfume|scent|frag|belvish|whiff|mom/i.test(cleanedVendor)) {
    return cleanedVendor;
  }
  const firstWord = title.trim().split(/\s+/)[0] || 'Fragrance';
  return firstWord;
}

export function classifyFormat(
  title: string,
  variantTitle: string,
  volumeMl: number | null,
  listedPrice?: number,
  mrpPrice?: number
): PerfumeFormat {
  const combined = `${title} ${variantTitle}`.toLowerCase();
  if (/\bdiscovery\s+set\b|\bgift\s+set\b|\bsample\s+set\b|\bcombo\b|\bset\s+of\b/.test(combined)) {
    return 'discovery_set';
  }
  if (/\bpartial\b/.test(combined)) {
    return 'partial';
  }
  if (/\btester\b/.test(combined)) {
    return 'tester';
  }
  if (/\bdecant\b|\bvial\b|\bsample\b|\bminiature\b|\bmini\b|\btravel\s+spray\b|\batomi[sz]er\b/.test(combined)) {
    return 'decant';
  }
  if (volumeMl !== null && volumeMl <= 30) {
    // 2ml, 5ml, 8ml, 10ml, 15ml, 20ml, 30ml are decants/travel sizes in Indian frag stores unless explicitly retail
    if (volumeMl <= 20 || /\bdecant\b|\bvial\b|\bglass\s+bottle\b/.test(combined)) {
      return 'decant';
    }
    if (volumeMl === 30 && !/\bretail\b|\bpack\b|\bfull\b/.test(combined)) {
      return 'decant';
    }
  }
  const isBodySprayOrAttar = /\bbody\s+spray\b|\bdeo\b|\bdeodorant\b|\battar\b|\broll\s*on\b|\bmist\b/.test(combined);
  // Safeguard 1: If title mentions 50ml/100ml (e.g. "Rasasi Hawas Sapphire 100ml") but the scraped starting price is ₹250–₹750
  // (under ₹8.5/ml), the store returned a decant/vial starting price rather than the 100ml retail bottle.
  if (
    volumeMl !== null &&
    volumeMl >= 50 &&
    !isBodySprayOrAttar &&
    listedPrice !== undefined &&
    listedPrice > 0 &&
    listedPrice < 850 &&
    listedPrice / volumeMl < 8.5
  ) {
    return 'decant';
  }
  // Safeguard 2: When a store returns a multi-variant starting price with no volume specified,
  // prices under ₹900 (or < 22% of a high full-bottle MRP like ₹699 vs ₹6,799) are decant/sample sizes, not full bottles.
  const explicitlyRetailFull = /\bretail\s*(?:pack|bottle)\b|\bfull\s*bottle\b/.test(combined);
  if (volumeMl === null && !explicitlyRetailFull && listedPrice !== undefined && listedPrice > 0) {
    if (listedPrice < 900 && !isBodySprayOrAttar) {
      return 'decant';
    }
    if (mrpPrice && mrpPrice >= 2500 && listedPrice / mrpPrice < 0.22) {
      return 'decant';
    }
  }
  return 'full_bottle';
}

export function parsePerfumeMetadata(
  title: string,
  variantTitle = '',
  explicitVendor = '',
  listedPrice?: number,
  mrpPrice?: number
): ParsedPerfumeMeta {
  // Prioritize variant volume first (e.g. variant "10ml" overrides title "100ml")
  const variantMl = extractVolumeMl(variantTitle);
  const titleMl = extractVolumeMl(title);
  let volumeMl = variantMl ?? titleMl;
  const format = classifyFormat(title, variantTitle, volumeMl, listedPrice, mrpPrice);
  // If Safeguard 1 reclassified an un-specified decant starting price whose parent title said "100ml",
  // clear the misleading 100ml volume so ₹/ml doesn't display ₹3.5/ml.
  if (format === 'decant' && variantMl === null && volumeMl !== null && volumeMl >= 50) {
    volumeMl = null;
  }
  const concentration = extractConcentration(`${title} ${variantTitle}`);
  const brand = inferBrand(title, explicitVendor);

  return {
    volumeMl,
    format,
    concentration,
    brand,
  };
}

const FALSE_POSITIVE_CODES = new Set([
  'INDIA',
  'OFFER',
  'ORDER',
  'ORDERS',
  'ABOVE',
  'BELOW',
  'CHECKOUT',
  'SHIPPING',
  'PREPAID',
  'DISCOUNT',
  'COUPON',
  'APPLY',
  'VALID',
  'STORE',
  'TERMS',
  'PINCODE',
  'PHONE',
  'EMAIL',
  'LOGIN',
  'CART',
  'FREE',
  'SAVE',
  'SHOP',
  'NOW',
  'GET',
  'ALL',
  'FOR',
  'THE',
  'USE',
]);

interface OfferScopeResult {
  isUnscopedRestriction: boolean;
  applicableBrands?: string[];
  applicableFormats?: PerfumeFormat[];
  scopeLabel?: string;
}

const SCOPED_PROMO_BRANDS = [
  'armaf',
  'riiffs',
  'lattafa',
  'rasasi',
  'afnan',
  'maison alhambra',
  'al haramain',
  'ajmal',
  'french avenue',
  'fragrance world',
  'ahmed al maghribi',
  'paris corner',
  'khadlaj',
  'zimaya',
  'dior',
  'versace',
  'mancera',
  'montale',
];

function extractOfferScope(context: string): OfferScopeResult {
  const lower = context.toLowerCase();
  if (/on\s+all\s+orders|sitewide|on\s+prepaid|at\s+checkout/.test(lower)) {
    return { isUnscopedRestriction: false };
  }

  // Check if promo targets a specific brand (e.g., "on All Armaf Retail Packs")
  const matchedBrands: string[] = [];
  for (const brand of SCOPED_PROMO_BRANDS) {
    const escaped = brand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(?:on\\s+(?:all\\s+)?)\\b${escaped}\\b`, 'i').test(lower)) {
      matchedBrands.push(brand);
    }
  }

  const retailOnly = /\bretail\s+packs?\b|\bretail\s+bottles?\b|\bfull\s+bottles?\b/i.test(lower);
  const restrictedNonBrandSet =
    /on\s+all\s+(?:decant|sample|discovery|combo|selected|select|gift)|decant\s+sets?\b|discovery\s+sets?\b/i.test(lower);

  if (matchedBrands.length > 0 && !restrictedNonBrandSet) {
    const displayBrand = matchedBrands[0]
      .split(' ')
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ');
    return {
      isUnscopedRestriction: false,
      applicableBrands: matchedBrands,
      applicableFormats: retailOnly ? ['full_bottle'] : undefined,
      scopeLabel: retailOnly ? `${displayBrand} retail packs` : `${displayBrand}`,
    };
  }

  if (restrictedNonBrandSet) {
    return { isUnscopedRestriction: true };
  }

  return { isUnscopedRestriction: false };
}

function extractClauseContext(text: string, start: number, end: number, lookback = 25, lookahead = 55): string {
  const beforeStart = Math.max(0, start - lookback);
  const beforeChunk = text.slice(beforeStart, start);
  const lastSepOffset = Math.max(beforeChunk.lastIndexOf('•'), beforeChunk.lastIndexOf('|'), beforeChunk.lastIndexOf('\n'));
  const clippedStart = lastSepOffset >= 0 ? beforeStart + lastSepOffset + 1 : beforeStart;

  const afterEnd = Math.min(text.length, end + lookahead);
  const afterChunk = text.slice(end, afterEnd);
  const nextSepCandidates = [afterChunk.indexOf('•'), afterChunk.indexOf('|'), afterChunk.indexOf('\n')].filter((i) => i >= 0);
  const clippedEnd = nextSepCandidates.length > 0 ? end + Math.min(...nextSepCandidates) : afterEnd;

  return text.slice(clippedStart, clippedEnd).trim();
}

export function extractOffersFromText(rawText: string, storeId: string, nowIso = new Date().toISOString()): StoreOffer[] {
  if (!rawText) return [];
  const text = rawText
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&#39;/gi, "'")
    .replace(/&middot;/gi, ' ')
    .replace(/\s+/g, ' ');

  const offers: StoreOffer[] = [];
  const seenKeys = new Set<string>();

  const pushUnique = (offer: StoreOffer) => {
    const key = `${offer.discountType}:${offer.code || ''}:${offer.discountValue}:${offer.minOrderValue || 0}:${(offer.applicableBrands || []).join(',')}`;
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      offers.push(offer);
    }
  };

  // 1. Percentage discount paired with explicit coupon code (within 75 chars, allowing a period/separator between sentences)
  const pctWithCodeRegex =
    /(?:extra|flat|get|save|additional)?\s*(\d{1,2})\s*%\s*off(?:[^•|\n]{0,75}?)(?:use\s+code|coupon\s+code|promo\s+code|code)\s*[:\-]?\s*([A-Z0-9]{4,16})\b/gi;
  for (const match of text.matchAll(pctWithCodeRegex)) {
    const pct = Number.parseInt(match[1], 10);
    const code = match[2].toUpperCase();
    if (pct >= 2 && pct <= 50 && !FALSE_POSITIVE_CODES.has(code) && !/^\d{6}$/.test(code)) {
      const idx = match.index ?? 0;
      const extendedCtx = extractClauseContext(text, idx, idx + match[0].length, 25, 45);
      const scope = extractOfferScope(extendedCtx);
      const restricted = scope.isUnscopedRestriction;
      const minMatch = extendedCtx.match(/(?:above|over|on\s+orders?\s+(?:above|over|of))\s*(?:₹|rs\.?|inr)?\s*([\d,]+)/i);
      const minOrder = minMatch ? Number.parseInt(minMatch[1].replace(/,/g, ''), 10) : undefined;
      pushUnique({
        id: `${storeId}-pct-${code}`,
        storeId,
        title: restricted
          ? `${pct}% off on select collection (Code: ${code})`
          : scope.scopeLabel
            ? `Flat ${pct}% off on ${scope.scopeLabel}`
            : `Extra ${pct}% off${minOrder ? ` on orders above ₹${minOrder.toLocaleString('en-IN')}` : ' sitewide'}`,
        code,
        discountType: restricted ? 'info' : 'percentage',
        discountValue: restricted ? 0 : pct,
        minOrderValue: minOrder,
        applicableBrands: scope.applicableBrands,
        applicableFormats: scope.applicableFormats,
        source: 'auto',
        verifiedAt: nowIso,
      });
    }
  }

  // 2. Code-first percentage offer: "Use code WINTER7 for 7% off" / "Use Code ARMAF & Get FLAT 30% OFF on All Armaf Retail Packs"
  const codeFirstPctRegex =
    /(?:use\s+code|coupon\s+code|promo\s+code|code)\s*[:\-]?\s*([A-Z0-9]{4,16})(?:[^.\n•|]{0,45}?)(\d{1,2})\s*%\s*off\b/gi;
  for (const match of text.matchAll(codeFirstPctRegex)) {
    const code = match[1].toUpperCase();
    const pct = Number.parseInt(match[2], 10);
    if (pct >= 2 && pct <= 50 && !FALSE_POSITIVE_CODES.has(code) && !/^\d{6}$/.test(code)) {
      const idx = match.index ?? 0;
      const extendedCtx = extractClauseContext(text, idx, idx + match[0].length, 20, 55);
      const scope = extractOfferScope(extendedCtx);
      const restricted = scope.isUnscopedRestriction;
      pushUnique({
        id: `${storeId}-pct-${code}`,
        storeId,
        title: restricted
          ? `${pct}% off select brand/collection with code ${code}`
          : scope.scopeLabel
            ? `Flat ${pct}% off on ${scope.scopeLabel}`
            : `Extra ${pct}% off with code ${code}`,
        code,
        discountType: restricted ? 'info' : 'percentage',
        discountValue: restricted ? 0 : pct,
        applicableBrands: scope.applicableBrands,
        applicableFormats: scope.applicableFormats,
        source: 'auto',
        verifiedAt: nowIso,
      });
    }
  }

  // 3. Flat rupee off with optional coupon code: "Flat ₹300 off on orders above ₹3000"
  const flatRegex =
    /(?:flat|extra|get|save)\s*(?:₹|rs\.?|inr)\s*([\d,]{2,5})\s*off(?:[^.!|\n]{0,75})?/gi;
  for (const match of text.matchAll(flatRegex)) {
    const amount = Number.parseInt(match[1].replace(/,/g, ''), 10);
    if (amount >= 50 && amount <= 5000) {
      const ctx = match[0];
      const scope = extractOfferScope(ctx);
      const restricted = scope.isUnscopedRestriction;
      const codeMatch = ctx.match(/(?:use\s+code|coupon|code)\s*[:\-]?\s*([A-Z0-9]{4,16})\b/i);
      const code = codeMatch && !FALSE_POSITIVE_CODES.has(codeMatch[1].toUpperCase()) && !/^\d{6}$/.test(codeMatch[1])
        ? codeMatch[1].toUpperCase()
        : undefined;
      const minMatch = ctx.match(/(?:above|over|min(?:imum)?\s+order\s+(?:of)?)\s*(?:₹|rs\.?|inr)?\s*([\d,]+)/i);
      const minOrder = minMatch ? Number.parseInt(minMatch[1].replace(/,/g, ''), 10) : undefined;
      pushUnique({
        id: `${storeId}-flat-${amount}-${code || 'auto'}`,
        storeId,
        title: restricted
          ? `Flat ₹${amount.toLocaleString('en-IN')} off on select sets`
          : scope.scopeLabel
            ? `Flat ₹${amount.toLocaleString('en-IN')} off on ${scope.scopeLabel}`
            : `Flat ₹${amount.toLocaleString('en-IN')} off${minOrder ? ` above ₹${minOrder.toLocaleString('en-IN')}` : ''}`,
        code,
        discountType: restricted ? 'info' : 'flat',
        discountValue: restricted ? 0 : amount,
        minOrderValue: minOrder,
        applicableBrands: scope.applicableBrands,
        applicableFormats: scope.applicableFormats,
        source: 'auto',
        verifiedAt: nowIso,
      });
    }
  }

  // 4. Standalone prepaid / sitewide percentage discount without explicit code (if not already captured)
  if (!offers.some((o) => o.discountType === 'percentage')) {
    const autoPctRegex =
      /(?:extra|additional|flat)\s+(\d{1,2})\s*%\s*off\s+on\s+(?:all\s+orders|prepaid\s+orders|prepaid|checkout|sitewide)/gi;
    for (const match of text.matchAll(autoPctRegex)) {
      const pct = Number.parseInt(match[1], 10);
      if (pct >= 2 && pct <= 40) {
        pushUnique({
          id: `${storeId}-autopct-${pct}`,
          storeId,
          title: match[0].trim().replace(/\s+/g, ' '),
          discountType: 'percentage',
          discountValue: pct,
          source: 'auto',
          verifiedAt: nowIso,
        });
      }
    }
  }

  // 5. Free shipping threshold: "Free shipping on orders above ₹999" / "Free Shipping Over ₹1499"
  const shipRegex =
    /free\s+(?:shipping|delivery)(?:\s+on\s+(?:all\s+)?orders?)?(?:\s+(?:above|over|of|from)\s*(?:₹|rs\.?|inr)\s*([\d,]{3,5}))?/gi;
  for (const match of text.matchAll(shipRegex)) {
    const threshold = match[1] ? Number.parseInt(match[1].replace(/,/g, ''), 10) : 0;
    if (threshold === 0 || (threshold >= 299 && threshold <= 10000)) {
      pushUnique({
        id: `${storeId}-ship-${threshold}`,
        storeId,
        title: threshold > 0 ? `Free shipping above ₹${threshold.toLocaleString('en-IN')}` : 'Free shipping on all orders',
        discountType: 'free_shipping',
        discountValue: threshold,
        minOrderValue: threshold,
        source: 'auto',
        verifiedAt: nowIso,
      });
      break;
    }
  }

  // 6. Bundle deals: "Buy 3 Get 2 Free"
  const bundleRegex = /buy\s+(\d)\s+get\s+(\d)\s+free/gi;
  for (const match of text.matchAll(bundleRegex)) {
    pushUnique({
      id: `${storeId}-bundle-${match[1]}-${match[2]}`,
      storeId,
      title: `Buy ${match[1]} Get ${match[2]} Free (select items)`,
      discountType: 'bundle',
      discountValue: 0,
      source: 'auto',
      verifiedAt: nowIso,
    });
    break;
  }

  return offers;
}

export interface UrlValidationResult {
  valid: boolean;
  normalizedUrl?: string;
  hostname?: string;
  error?: string;
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata',
]);

export function isPrivateOrReservedIp(ip: string): boolean {
  const cleaned = ip.trim().toLowerCase();
  if (!cleaned) return true;

  // IPv6 mapped IPv4 (e.g., ::ffff:127.0.0.1)
  if (cleaned.startsWith('::ffff:')) {
    return isPrivateOrReservedIp(cleaned.slice(7));
  }

  // IPv6 loopback, unspecified, link-local, unique-local
  if (cleaned === '::1' || cleaned === '::' || cleaned.startsWith('fe80:') || cleaned.startsWith('fc') || cleaned.startsWith('fd')) {
    return true;
  }

  // IPv4 dotted quad
  const parts = cleaned.split('.').map((p) => Number(p));
  if (parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast / reserved
    return false;
  }

  return false;
}

export function validateStoreUrl(rawInput: string): UrlValidationResult {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { valid: false, error: 'Enter a perfume store website URL (e.g., https://belvish.com).' };
  }

  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(withProtocol);
  } catch {
    return { valid: false, error: 'Invalid website URL format. Use a valid domain like https://example.in.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { valid: false, error: 'Only http:// and https:// store URLs are supported.' };
  }

  if (parsed.username || parsed.password) {
    return { valid: false, error: 'Store URLs cannot contain embedded credentials.' };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    !hostname ||
    !hostname.includes('.') ||
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.localhost') ||
    isPrivateOrReservedIp(hostname)
  ) {
    return { valid: false, error: 'Please enter a public website domain (local or private network addresses are blocked).' };
  }

  const normalizedUrl = `${parsed.protocol}//${hostname}`;
  return {
    valid: true,
    normalizedUrl,
    hostname,
  };
}

export function sanitizeExternalUrl(url: string | undefined, fallbackBase?: string): string {
  if (!url) return fallbackBase || '#';
  try {
    const resolved = fallbackBase ? new URL(url, fallbackBase) : new URL(url);
    if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
      return resolved.toString();
    }
    return fallbackBase || '#';
  } catch {
    return fallbackBase || '#';
  }
}
