export type StorePlatform = 'shopify' | 'woocommerce' | 'sitemap-jsonld' | 'html-generic';

export type OfferDiscountType = 'percentage' | 'flat' | 'free_shipping' | 'bundle' | 'info';

export type PerfumeFormat = 'full_bottle' | 'decant' | 'tester' | 'partial' | 'discovery_set';

export interface StoreOffer {
  id: string;
  storeId: string;
  title: string;
  code?: string;
  discountType: OfferDiscountType;
  discountValue: number; // e.g., 7 for 7%, 300 for ₹300, 999 for free shipping threshold
  minOrderValue?: number;
  maxDiscount?: number;
  applicableBrands?: string[]; // lowercase brand names when promo applies only to specific brands (e.g., ['armaf'])
  applicableFormats?: PerfumeFormat[]; // e.g., ['full_bottle'] for "Retail Packs only"
  source: 'auto' | 'manual';
  verifiedAt: string;
}

export interface TrackedStore {
  id: string;
  name: string;
  url: string;
  domain: string;
  platform: StorePlatform;
  enabled: boolean;
  isDefault: boolean;
  specialty: string;
  freeShippingAbove?: number;
  estimatedShippingFee: number;
  offers: StoreOffer[];
  lastCheckedAt?: string;
  lastStatus?: 'ok' | 'partial' | 'error' | 'idle';
  lastError?: string;
}

export interface RawPerfumeListing {
  id: string;
  storeId: string;
  storeName: string;
  storeDomain: string;
  title: string;
  variantTitle: string;
  brand: string;
  url: string;
  image?: string;
  listedPrice: number;
  mrpPrice?: number;
  inStock: boolean;
  volumeMl: number | null;
  format: PerfumeFormat;
  concentration: string | null;
  fetchedAt: string;
  isLive: boolean;
}

export interface PricedPerfumeListing extends RawPerfumeListing {
  appliedOffer: StoreOffer | null;
  offerDiscountAmount: number;
  effectivePrice: number;
  shippingNote: string;
  estimatedShippingCost: number;
  landedPrice: number;
  pricePerMl: number | null;
  mrpSavingsPercent: number | null;
  totalSavingsVsMrp: number | null;
  isBestPrice: boolean;
  isBestPerMl: boolean;
}

export interface StoreFetchTelemetry {
  storeId: string;
  storeName: string;
  domain: string;
  status: 'ok' | 'empty' | 'error';
  matchCount: number;
  detectedOffersCount: number;
  latencyMs: number;
  error?: string;
}

export interface SearchApiResponse {
  query: string;
  fetchedAt: string;
  listings: RawPerfumeListing[];
  detectedOffersByStore: Record<string, StoreOffer[]>;
  storeStats: StoreFetchTelemetry[];
}

export interface SavedWatchlistItem {
  id: string;
  savedAt: string;
  listing: RawPerfumeListing;
}

export type SortKey = 'effective_asc' | 'per_ml_asc' | 'discount_desc' | 'listed_asc';
export type FormatFilter = 'all' | 'full_bottle' | 'decant' | 'tester_partial';
export type ActiveTab = 'compare' | 'offers' | 'stores' | 'saved';
