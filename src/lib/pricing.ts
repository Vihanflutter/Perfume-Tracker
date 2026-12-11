import type {
  FormatFilter,
  PerfumeFormat,
  PricedPerfumeListing,
  RawPerfumeListing,
  SortKey,
  StoreOffer,
  TrackedStore,
} from '../types/perfume';
import { evaluateQueryMatch } from './matcher';

export interface EffectivePriceBreakdown {
  appliedOffer: StoreOffer | null;
  offerDiscountAmount: number;
  effectivePrice: number;
  shippingNote: string;
  estimatedShippingCost: number;
  landedPrice: number;
  pricePerMl: number | null;
  mrpSavingsPercent: number | null;
  totalSavingsVsMrp: number | null;
}

export function computeOfferDiscount(
  listedPrice: number,
  offer: StoreOffer,
  itemBrand?: string,
  itemFormat?: PerfumeFormat
): number {
  if (listedPrice <= 0) return 0;
  if (offer.minOrderValue && listedPrice < offer.minOrderValue) {
    return 0;
  }
  if (offer.applicableBrands && offer.applicableBrands.length > 0) {
    const normalizedBrand = (itemBrand || '').trim().toLowerCase();
    if (!normalizedBrand || !offer.applicableBrands.some((b) => normalizedBrand.includes(b.toLowerCase()))) {
      return 0;
    }
  }
  if (offer.applicableFormats && offer.applicableFormats.length > 0) {
    if (!itemFormat || !offer.applicableFormats.includes(itemFormat)) {
      return 0;
    }
  }
  if (offer.discountType === 'percentage' && offer.discountValue > 0) {
    const raw = (listedPrice * offer.discountValue) / 100;
    const capped = offer.maxDiscount ? Math.min(raw, offer.maxDiscount) : raw;
    return Math.round(Math.min(capped, listedPrice));
  }
  if (offer.discountType === 'flat' && offer.discountValue > 0) {
    return Math.round(Math.min(offer.discountValue, listedPrice * 0.8));
  }
  return 0;
}

export function calculateEffectivePrice(
  listedPrice: number,
  mrpPrice: number | undefined,
  volumeMl: number | null,
  storeOffers: StoreOffer[],
  includeOffers: boolean,
  freeShippingAbove?: number,
  defaultShippingFee = 99,
  itemBrand?: string,
  itemFormat?: PerfumeFormat
): EffectivePriceBreakdown {
  let appliedOffer: StoreOffer | null = null;
  let offerDiscountAmount = 0;

  if (includeOffers && storeOffers.length > 0) {
    for (const offer of storeOffers) {
      if (offer.discountType === 'percentage' || offer.discountType === 'flat') {
        const discount = computeOfferDiscount(listedPrice, offer, itemBrand, itemFormat);
        if (discount > offerDiscountAmount) {
          offerDiscountAmount = discount;
          appliedOffer = offer;
        }
      }
    }
  }

  const effectivePrice = Math.max(1, Math.round(listedPrice - offerDiscountAmount));

  // Derive free shipping threshold from either store config or auto-detected free_shipping offer
  const shippingOffer = storeOffers.find((o) => o.discountType === 'free_shipping');
  const threshold =
    shippingOffer !== undefined
      ? shippingOffer.discountValue
      : freeShippingAbove;

  let estimatedShippingCost = defaultShippingFee;
  let shippingNote = `+₹${defaultShippingFee} est. shipping`;

  if (threshold === 0) {
    estimatedShippingCost = 0;
    shippingNote = 'Free shipping';
  } else if (threshold !== undefined && effectivePrice >= threshold) {
    estimatedShippingCost = 0;
    shippingNote = 'Free shipping';
  } else if (threshold !== undefined) {
    shippingNote = `Free above ₹${threshold.toLocaleString('en-IN')}`;
  }

  const landedPrice = effectivePrice + estimatedShippingCost;
  const pricePerMl =
    volumeMl && volumeMl > 0 ? Number((effectivePrice / volumeMl).toFixed(2)) : null;

  const validMrp = mrpPrice && mrpPrice > effectivePrice ? mrpPrice : undefined;
  const totalSavingsVsMrp = validMrp ? Math.round(validMrp - effectivePrice) : null;
  const mrpSavingsPercent = validMrp
    ? Math.round(((validMrp - effectivePrice) / validMrp) * 100)
    : null;

  return {
    appliedOffer,
    offerDiscountAmount,
    effectivePrice,
    shippingNote,
    estimatedShippingCost,
    landedPrice,
    pricePerMl,
    mrpSavingsPercent,
    totalSavingsVsMrp,
  };
}

export interface FilterAndSortOptions {
  query?: string;
  exactMatchOnly?: boolean;
  formatFilter: FormatFilter;
  inStockOnly: boolean;
  includeOffers: boolean;
  selectedStoreIds: string[]; // empty means all enabled stores
  sortBy: SortKey;
  minVolumeMl?: number | null;
}

export interface ComparisonSummary {
  cheapestListing: PricedPerfumeListing | null;
  bestPerMlListing: PricedPerfumeListing | null;
  minEffectivePrice: number | null;
  maxEffectivePrice: number | null;
  maxOfferSaving: number;
  matchedStoresCount: number;
  inStockCount: number;
  totalCount: number;
  hiddenFlankersCount: number;
}

export function priceAndRankListings(
  rawListings: RawPerfumeListing[],
  stores: TrackedStore[],
  options: FilterAndSortOptions
): { items: PricedPerfumeListing[]; summary: ComparisonSummary } {
  const storeMap = new Map(stores.map((s) => [s.id, s]));
  const selectedSet = new Set(options.selectedStoreIds);
  const activeQuery = (options.query || '').trim();
  const exactMatchOnly = options.exactMatchOnly ?? false;
  let hiddenFlankersCount = 0;

  const filtered = rawListings.filter((item) => {
    if (item.listedPrice <= 0) return false;
    const store = storeMap.get(item.storeId);
    if (store && !store.enabled) return false;
    if (selectedSet.size > 0 && !selectedSet.has(item.storeId)) return false;
    if (options.inStockOnly && !item.inStock) return false;
    if (options.formatFilter === 'full_bottle' && item.format !== 'full_bottle') return false;
    if (options.formatFilter === 'decant' && item.format !== 'decant' && item.format !== 'discovery_set') {
      return false;
    }
    if (options.formatFilter === 'tester_partial' && item.format !== 'tester' && item.format !== 'partial') {
      return false;
    }
    if (options.minVolumeMl && item.volumeMl !== null && item.volumeMl < options.minVolumeMl) {
      return false;
    }
    if (activeQuery) {
      const match = evaluateQueryMatch(item.title, activeQuery);
      if (!match.looseMatch) {
        return false;
      }
      if (exactMatchOnly && !match.strictMatch) {
        hiddenFlankersCount += 1;
        return false;
      }
    }
    return true;
  });

  const priced: PricedPerfumeListing[] = filtered.map((item) => {
    const store = storeMap.get(item.storeId);
    const breakdown = calculateEffectivePrice(
      item.listedPrice,
      item.mrpPrice,
      item.volumeMl,
      store?.offers || [],
      options.includeOffers,
      store?.freeShippingAbove,
      store?.estimatedShippingFee ?? 99,
      item.brand,
      item.format
    );
    return {
      ...item,
      ...breakdown,
      isBestPrice: false,
      isBestPerMl: false,
    };
  });

  // Sort according to selected SortKey (keeping in-stock items ahead when prices tie)
  priced.sort((a, b) => {
    if (options.sortBy === 'effective_asc') {
      if (a.effectivePrice !== b.effectivePrice) return a.effectivePrice - b.effectivePrice;
      if (a.inStock !== b.inStock) return a.inStock ? -1 : 1;
      return a.listedPrice - b.listedPrice;
    }
    if (options.sortBy === 'listed_asc') {
      if (a.listedPrice !== b.listedPrice) return a.listedPrice - b.listedPrice;
      return a.effectivePrice - b.effectivePrice;
    }
    if (options.sortBy === 'per_ml_asc') {
      const aVal = a.pricePerMl ?? Number.POSITIVE_INFINITY;
      const bVal = b.pricePerMl ?? Number.POSITIVE_INFINITY;
      if (aVal !== bVal) return aVal - bVal;
      return a.effectivePrice - b.effectivePrice;
    }
    if (options.sortBy === 'discount_desc') {
      const aDisc = a.mrpSavingsPercent ?? -1;
      const bDisc = b.mrpSavingsPercent ?? -1;
      if (aDisc !== bDisc) return bDisc - aDisc;
      return a.effectivePrice - b.effectivePrice;
    }
    return a.effectivePrice - b.effectivePrice;
  });

  // Identify best in-stock effective price and best in-stock ₹/ml
  const inStockItems = priced.filter((p) => p.inStock);
  const pool = inStockItems.length > 0 ? inStockItems : priced;

  let cheapestListing: PricedPerfumeListing | null = null;
  let bestPerMlListing: PricedPerfumeListing | null = null;
  let maxOfferSaving = 0;

  for (const item of pool) {
    if (!cheapestListing || item.effectivePrice < cheapestListing.effectivePrice) {
      cheapestListing = item;
    }
    if (
      item.pricePerMl !== null &&
      (!bestPerMlListing || (bestPerMlListing.pricePerMl ?? Infinity) > item.pricePerMl)
    ) {
      bestPerMlListing = item;
    }
  }

  for (const item of priced) {
    if (item.offerDiscountAmount > maxOfferSaving) {
      maxOfferSaving = item.offerDiscountAmount;
    }
  }

  if (cheapestListing) {
    cheapestListing.isBestPrice = true;
  }
  if (bestPerMlListing) {
    bestPerMlListing.isBestPerMl = true;
  }

  const effectivePrices = priced.map((p) => p.effectivePrice);
  const uniqueStores = new Set(priced.map((p) => p.storeId));

  return {
    items: priced,
    summary: {
      cheapestListing,
      bestPerMlListing,
      minEffectivePrice: effectivePrices.length > 0 ? Math.min(...effectivePrices) : null,
      maxEffectivePrice: effectivePrices.length > 0 ? Math.max(...effectivePrices) : null,
      maxOfferSaving,
      matchedStoresCount: uniqueStores.size,
      inStockCount: inStockItems.length,
      totalCount: priced.length,
      hiddenFlankersCount,
    },
  };
}

export function formatINR(amount: number): string {
  return `₹${Math.round(amount).toLocaleString('en-IN')}`;
}
