import { useState, type FormEvent } from 'react';
import {
  Search,
  ExternalLink,
  Bookmark,
  BookmarkCheck,
  Copy,
  Check,
  RefreshCw,
  AlertCircle,
  SlidersHorizontal,
  ArrowUpRight,
} from 'lucide-react';
import type {
  FormatFilter,
  PricedPerfumeListing,
  SortKey,
  StoreFetchTelemetry,
  TrackedStore,
} from '../types/perfume';
import type { ComparisonSummary } from '../lib/pricing';
import { formatINR } from '../lib/pricing';
import { POPULAR_SEARCHES } from '../lib/stores';
import { PerfumeThumbnail } from './PerfumeThumbnail';

const HERO_PERFUME_IMAGE = '/src/assets/images/hero_obsidian_flacons_1796990504316.jpg';

interface ComparisonViewProps {
  query: string;
  activeQuery: string;
  onQueryChange: (val: string) => void;
  onSubmitSearch: (q: string) => void;
  loading: boolean;
  error: string | null;
  lastFetchedAt: string | null;
  isLiveResult: boolean;
  listings: PricedPerfumeListing[];
  summary: ComparisonSummary;
  stores: TrackedStore[];
  storeStats: StoreFetchTelemetry[];
  formatFilter: FormatFilter;
  onFormatFilterChange: (val: FormatFilter) => void;
  inStockOnly: boolean;
  onInStockOnlyChange: (val: boolean) => void;
  includeOffers: boolean;
  onIncludeOffersChange: (val: boolean) => void;
  exactMatchOnly: boolean;
  onExactMatchOnlyChange: (val: boolean) => void;
  sortBy: SortKey;
  onSortByChange: (val: SortKey) => void;
  selectedStoreIds: string[];
  onToggleStoreFilter: (storeId: string) => void;
  onClearStoreFilters: () => void;
  savedIds: Set<string>;
  onToggleSave: (listing: PricedPerfumeListing) => void;
  onResetFilters: () => void;
  onGoToOffers: () => void;
}

const FORMAT_LABELS: Record<PricedPerfumeListing['format'], string> = {
  full_bottle: 'Full Bottle',
  decant: 'Decant / Vial',
  tester: 'Tester',
  partial: 'Partial Bottle',
  discovery_set: 'Discovery Set',
};

export function ComparisonView({
  query,
  activeQuery,
  onQueryChange,
  onSubmitSearch,
  loading,
  error,
  lastFetchedAt,
  isLiveResult,
  listings,
  summary,
  stores,
  storeStats,
  formatFilter,
  onFormatFilterChange,
  inStockOnly,
  onInStockOnlyChange,
  includeOffers,
  onIncludeOffersChange,
  exactMatchOnly,
  onExactMatchOnlyChange,
  sortBy,
  onSortByChange,
  selectedStoreIds,
  onToggleStoreFilter,
  onClearStoreFilters,
  savedIds,
  onToggleSave,
  onResetFilters,
  onGoToOffers,
}: ComparisonViewProps) {
  const [viewMode, setViewMode] = useState<'table' | 'grouped'>('table');
  const [showStoreFilter, setShowStoreFilter] = useState(false);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (query.trim()) {
      onSubmitSearch(query.trim());
    }
  };

  const handleCopyCoupon = (code: string) => {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(code).catch(() => {});
    }
    setCopiedCode(code);
    window.setTimeout(() => setCopiedCode((prev) => (prev === code ? null : prev)), 1800);
  };

  const enabledStores = stores.filter((s) => s.enabled);

  // Build grouped-by-store summary
  const groupedByStore = enabledStores
    .map((store) => {
      const matches = listings.filter((l) => l.storeId === store.id);
      const cheapest = matches.find((m) => m.inStock) || matches[0] || null;
      const telemetry = storeStats.find((s) => s.storeId === store.id);
      return { store, matches, cheapest, telemetry };
    })
    .filter((g) => g.matches.length > 0)
    .sort((a, b) => (a.cheapest?.effectivePrice ?? Infinity) - (b.cheapest?.effectivePrice ?? Infinity));

  const minPrice = summary.minEffectivePrice ?? 0;
  const maxPrice = summary.maxEffectivePrice ?? 0;
  const priceRange = Math.max(1, maxPrice - minPrice);
  const isSameQueryLoading =
    loading && query.trim().toLowerCase() === activeQuery.trim().toLowerCase();

  return (
    <div className="space-y-7">
      {/* Architectural Obsidian Hero Stage */}
      <section className="relative overflow-hidden rounded-2xl bg-[#141311] text-white shadow-[0_24px_60px_-28px_rgba(20,19,17,0.45)]">
        {/* Seamless right-aligned editorial fragrance photography */}
        <div className="hidden lg:block absolute inset-y-0 right-0 w-[56%] pointer-events-none select-none">
          <img
            src={HERO_PERFUME_IMAGE}
            alt="Three sculpted crystal and smoked amber perfume flacons on dark basalt stone plinths"
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover object-center opacity-95"
          />
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-r from-[#141311] via-[#141311]/72 via-38% to-transparent"
          />
          <div
            aria-hidden="true"
            className="absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-[#141311]/80 to-transparent"
          />
        </div>

        {/* Left editorial copy + Luminous Command Search Bar */}
        <div className="relative z-10 p-6 sm:p-9 lg:p-11 lg:max-w-[66%] space-y-6">
          <div className="space-y-3">
            <p className="text-xs font-medium tracking-[0.04em] text-[#D7B987]">
              India Fragrance Price Index · {enabledStores.length} Live Storefronts
            </p>
            <h1 className="font-[family-name:var(--font-display)] text-[34px] sm:text-[44px] lg:text-[50px] font-semibold tracking-[-0.015em] text-[#FAF8F4] leading-[1.06]">
              Compare live perfume prices{' '}
              <span className="italic font-medium text-[#EBD7B4]">with active store offers.</span>
            </h1>
            <p className="text-sm sm:text-[15px] text-[#C5C1B8] max-w-xl leading-relaxed">
              Search once across Perfume Network, Whiff Culture, Mom Perfume, Fragstalk, Belvish, Scentoria, Perfume Palace, and your own websites to uncover the lowest net price after checkout coupons.
            </p>
          </div>

          {/* Luminous Ivory Command Search Box */}
          <div className="space-y-3.5 pt-1">
            <form
              onSubmit={handleSearchSubmit}
              className="flex flex-col sm:flex-row gap-2 bg-white p-1.5 rounded-xl shadow-[0_18px_42px_-12px_rgba(0,0,0,0.55)] max-w-2xl"
            >
              <label htmlFor="perfume-search-input" className="sr-only">
                Search perfume name or brand
              </label>
              <div className="relative flex-1">
                <Search
                  className="w-4 h-4 text-[#7D796F] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  id="perfume-search-input"
                  type="search"
                  value={query}
                  onChange={(e) => onQueryChange(e.target.value)}
                  placeholder="Search Rasasi Hawas Ice, Club De Nuit Pure Parfum, Khamrah..."
                  className="w-full pl-10 pr-4 py-2.5 text-sm bg-transparent rounded-lg text-[#141311] placeholder:text-[#8E8A80] focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={isSameQueryLoading}
                className="px-6 py-2.5 text-sm font-medium text-white bg-[#0B6B4F] hover:bg-[#08543E] rounded-lg transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-65 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0B6B4F]"
              >
                {isSameQueryLoading ? 'Fetching Prices...' : 'Compare Prices'}
              </button>
            </form>

            {/* Quick popular Indian fragrance links (clean typography, zero pills) */}
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#A8A399]">
              <span className="font-medium text-[#D2CEC5]">Popular:</span>
              {POPULAR_SEARCHES.map((term, idx) => {
                const isActive = activeQuery.toLowerCase() === term.toLowerCase();
                return (
                  <span key={term} className="inline-flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        onQueryChange(term);
                        onSubmitSearch(term);
                      }}
                      className={`transition-colors duration-150 cursor-pointer ${
                        isActive
                          ? 'font-medium text-[#EBD7B4] underline underline-offset-4'
                          : 'hover:text-white'
                      }`}
                    >
                      {term}
                    </button>
                    {idx < POPULAR_SEARCHES.length - 1 && (
                      <span aria-hidden="true" className="text-[#56524B]">
                        ·
                      </span>
                    )}
                  </span>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* Full-Width 4-Column Summary KPI Strip (Single elevation, hairline dividers) */}
      <section
        aria-label="Price comparison summary"
        data-testid="summary-strip"
        className="surface-elevated rounded-2xl grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-[#ECE9E2]"
      >
        <div className="p-5 sm:p-6">
          <div className="text-xs font-medium text-[#6A675F]">
            {includeOffers ? 'Lowest Effective Price' : 'Lowest Listed Price'}
          </div>
          {summary.cheapestListing ? (
            <>
              <div className="mt-1.5 flex items-baseline gap-2.5">
                <span className="font-mono text-[26px] font-semibold tracking-tight text-[#0B6B4F] tabular-nums">
                  {formatINR(summary.cheapestListing.effectivePrice)}
                </span>
                {summary.cheapestListing.pricePerMl !== null && (
                  <span className="text-xs font-mono text-[#6A675F] tabular-nums">
                    ₹{summary.cheapestListing.pricePerMl.toFixed(1)}/ml
                  </span>
                )}
              </div>
              <div className="mt-1.5 text-xs text-[#54514A] truncate">
                {summary.cheapestListing.storeName}
                {summary.cheapestListing.appliedOffer?.code
                  ? ` · Code ${summary.cheapestListing.appliedOffer.code}`
                  : summary.cheapestListing.volumeMl
                    ? ` · ${summary.cheapestListing.volumeMl}ml`
                    : ''}
              </div>
            </>
          ) : (
            <div className="mt-2 text-sm text-[#868278]">No matching listings</div>
          )}
        </div>

        <div className="p-5 sm:p-6">
          <div className="text-xs font-medium text-[#6A675F]">Spread Across Stores</div>
          {summary.minEffectivePrice !== null && summary.maxEffectivePrice !== null ? (
            <>
              <div className="mt-1.5 font-mono text-[26px] font-semibold tracking-tight text-[#141311] tabular-nums">
                {formatINR(summary.minEffectivePrice)}
                {summary.maxEffectivePrice > summary.minEffectivePrice && (
                  <span className="text-base font-normal text-[#868278]">
                    {' '}
                    – {formatINR(summary.maxEffectivePrice)}
                  </span>
                )}
              </div>
              <div className="mt-1.5 flex items-center justify-between gap-3 text-xs text-[#54514A]">
                <span>
                  {summary.maxEffectivePrice > summary.minEffectivePrice
                    ? `Save up to ${formatINR(summary.maxEffectivePrice - summary.minEffectivePrice)}`
                    : 'Single price point matched'}
                </span>
                {summary.maxEffectivePrice > summary.minEffectivePrice && (
                  <span
                    aria-hidden="true"
                    className="hidden sm:inline-block w-16 h-1.5 rounded-full bg-[#ECE9E2] overflow-hidden shrink-0"
                  >
                    <span
                      className="block h-full bg-[#0B6B4F] rounded-full"
                      style={{
                        width: `${Math.max(18, Math.min(88, Math.round((summary.minEffectivePrice / summary.maxEffectivePrice) * 100)))}%`,
                      }}
                    />
                  </span>
                )}
              </div>
            </>
          ) : (
            <div className="mt-2 text-sm text-[#868278]">—</div>
          )}
        </div>

        <div className="p-5 sm:p-6">
          <div className="text-xs font-medium text-[#6A675F]">Best Active Offer Saving</div>
          <div className="mt-1.5 font-mono text-[26px] font-semibold tracking-tight text-[#9A5B13] tabular-nums">
            {summary.maxOfferSaving > 0 ? `-${formatINR(summary.maxOfferSaving)}` : '₹0'}
          </div>
          <div className="mt-1.5 text-xs text-[#54514A]">
            {includeOffers ? (
              <button
                type="button"
                onClick={onGoToOffers}
                className="inline-flex items-center gap-1 hover:text-[#0B6B4F] hover:underline cursor-pointer"
              >
                <span>Manage store coupons &amp; offers</span>
                <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            ) : (
              'Turn on Apply Offers to see net discounts'
            )}
          </div>
        </div>

        <div className="p-5 sm:p-6">
          <div className="text-xs font-medium text-[#6A675F]">Live Store Coverage</div>
          <div className="mt-1.5 font-mono text-[26px] font-semibold tracking-tight text-[#141311] tabular-nums">
            {summary.matchedStoresCount}
            <span className="text-base font-normal text-[#868278]"> / {enabledStores.length} stores</span>
          </div>
          <div className="mt-1.5 text-xs text-[#54514A]">
            {summary.totalCount} {summary.totalCount === 1 ? 'variant' : 'variants'} · {summary.inStockCount} in stock
          </div>
        </div>
      </section>

      {/* Filter & Controls Toolbar */}
      <section className="space-y-3">
        <div className="surface-elevated rounded-xl p-2.5 flex flex-col xl:flex-row xl:items-center justify-between gap-2.5">
          {/* Format Filter Segmented Control + Tactile Toggles */}
          <div className="flex flex-wrap items-center gap-1.5">
            <div
              role="group"
              aria-label="Filter by bottle format"
              className="inline-flex items-center p-0.5 bg-[#F2F0EB] rounded-lg max-w-full overflow-x-auto"
            >
              {(
                [
                  { id: 'all', label: 'All Formats' },
                  { id: 'full_bottle', label: 'Full Bottles' },
                  { id: 'decant', label: 'Decants' },
                  { id: 'tester_partial', label: 'Testers / Partials' },
                ] as const
              ).map((tab) => {
                const active = formatFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => onFormatFilterChange(tab.id)}
                    aria-pressed={active}
                    className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-all duration-150 whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? 'bg-white text-[#141311] shadow-xs'
                        : 'text-[#6A675F] hover:text-[#141311]'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <label
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors duration-150 cursor-pointer select-none whitespace-nowrap ${
                includeOffers
                  ? 'border-[#0B6B4F]/30 bg-[#0B6B4F]/[0.05] text-[#141311]'
                  : 'border-[#E6E3DC] bg-[#FAF9F6] text-[#54514A]'
              }`}
            >
              <input
                type="checkbox"
                checked={includeOffers}
                onChange={(e) => onIncludeOffersChange(e.target.checked)}
                className="w-3.5 h-3.5 accent-[#0B6B4F] cursor-pointer"
              />
              <span>Apply Offers</span>
            </label>

            <label
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors duration-150 cursor-pointer select-none whitespace-nowrap ${
                inStockOnly
                  ? 'border-[#0B6B4F]/30 bg-[#0B6B4F]/[0.05] text-[#141311]'
                  : 'border-[#E6E3DC] bg-[#FAF9F6] text-[#54514A]'
              }`}
            >
              <input
                type="checkbox"
                checked={inStockOnly}
                onChange={(e) => onInStockOnlyChange(e.target.checked)}
                className="w-3.5 h-3.5 accent-[#0B6B4F] cursor-pointer"
              />
              <span>In Stock</span>
            </label>

            <label
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors duration-150 cursor-pointer select-none whitespace-nowrap ${
                exactMatchOnly
                  ? 'border-[#0B6B4F]/30 bg-[#0B6B4F]/[0.05] text-[#141311]'
                  : 'border-[#E6E3DC] bg-[#FAF9F6] text-[#54514A]'
              }`}
            >
              <input
                type="checkbox"
                checked={exactMatchOnly}
                onChange={(e) => onExactMatchOnlyChange(e.target.checked)}
                className="w-3.5 h-3.5 accent-[#0B6B4F] cursor-pointer"
              />
              <span>Exact Match</span>
            </label>
          </div>

          {/* Sort, View Mode & Store Filter */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowStoreFilter((prev) => !prev)}
              aria-expanded={showStoreFilter}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium border rounded-lg transition-colors duration-150 whitespace-nowrap cursor-pointer ${
                selectedStoreIds.length > 0 || showStoreFilter
                  ? 'border-[#141311] text-[#141311] bg-[#141311]/[0.04]'
                  : 'border-[#DFDCD4] text-[#54514A] hover:text-[#141311] hover:border-[#B9B5AB]'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
              <span>
                Stores{selectedStoreIds.length > 0 ? ` (${selectedStoreIds.length})` : ''}
              </span>
            </button>

            <div className="inline-flex items-center p-0.5 bg-[#F2F0EB] rounded-lg">
              <button
                type="button"
                onClick={() => setViewMode('table')}
                aria-pressed={viewMode === 'table'}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-all duration-150 whitespace-nowrap cursor-pointer ${
                  viewMode === 'table' ? 'bg-white text-[#141311] shadow-xs' : 'text-[#6A675F] hover:text-[#141311]'
                }`}
              >
                All Listings
              </button>
              <button
                type="button"
                onClick={() => setViewMode('grouped')}
                aria-pressed={viewMode === 'grouped'}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-all duration-150 whitespace-nowrap cursor-pointer ${
                  viewMode === 'grouped' ? 'bg-white text-[#141311] shadow-xs' : 'text-[#6A675F] hover:text-[#141311]'
                }`}
              >
                By Store
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <label htmlFor="sort-select" className="text-xs text-[#6A675F] whitespace-nowrap">
                Sort:
              </label>
              <select
                id="sort-select"
                value={sortBy}
                onChange={(e) => onSortByChange(e.target.value as SortKey)}
                className="px-2.5 py-1.5 text-xs font-medium bg-[#FAF9F6] border border-[#DFDCD4] rounded-lg text-[#141311] focus:outline-none focus:border-[#0B6B4F] cursor-pointer"
              >
                <option value="effective_asc">Effective Price: Low to High</option>
                <option value="per_ml_asc">Price per ml: Low to High</option>
                <option value="discount_desc">Highest Discount %</option>
                <option value="listed_asc">Listed Price: Low to High</option>
              </select>
            </div>
          </div>
        </div>

        {/* Expandable Store Filter Row */}
        {showStoreFilter && (
          <div className="surface-elevated rounded-xl p-4 flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-[#54514A] mr-1">Filter stores:</span>
            {enabledStores.map((store) => {
              const checked = selectedStoreIds.includes(store.id);
              return (
                <button
                  key={store.id}
                  type="button"
                  onClick={() => onToggleStoreFilter(store.id)}
                  aria-pressed={checked}
                  className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors duration-150 whitespace-nowrap cursor-pointer ${
                    checked
                      ? 'bg-[#141311] text-white border-[#141311]'
                      : 'bg-[#FAF9F6] text-[#54514A] border-[#DFDCD4] hover:border-[#141311] hover:text-[#141311]'
                  }`}
                >
                  {store.name}
                </button>
              );
            })}
            {selectedStoreIds.length > 0 && (
              <button
                type="button"
                onClick={onClearStoreFilters}
                className="ml-auto text-xs font-medium text-[#0B6B4F] hover:underline cursor-pointer"
              >
                Show all stores
              </button>
            )}
          </div>
        )}
      </section>

      {/* Results Header + Live Refresh Status */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-0.5 text-xs text-[#6A675F]">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span>
            Showing <span className="font-mono font-semibold text-[#141311] tabular-nums">{listings.length}</span>{' '}
            results for <span className="font-semibold text-[#141311]">“{activeQuery}”</span>
            {!isLiveResult && ' · Cached baseline (refreshing live stores...)'}
            {isLiveResult && lastFetchedAt && (
              <>
                {' · '}Updated{' '}
                {new Date(lastFetchedAt).toLocaleTimeString('en-IN', {
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </>
            )}
          </span>
          {exactMatchOnly && summary.hiddenFlankersCount > 0 && (
            <span>
              · {summary.hiddenFlankersCount} other{' '}
              {summary.hiddenFlankersCount === 1 ? 'flanker' : 'flankers'} hidden{' '}
              <button
                type="button"
                onClick={() => onExactMatchOnlyChange(false)}
                className="font-medium text-[#0B6B4F] hover:underline cursor-pointer"
              >
                Show flankers
              </button>
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => onSubmitSearch(activeQuery)}
          disabled={loading}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0B6B4F] hover:text-[#08543E] hover:underline cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>Refresh Live Prices</span>
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 bg-[#FEF2F2] border border-[#FECACA] rounded-xl text-sm text-[#991B1B]"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => onSubmitSearch(activeQuery)}
            className="text-xs font-semibold underline self-start sm:self-auto cursor-pointer"
          >
            Retry live fetch
          </button>
        </div>
      )}

      {/* Main Price Comparison Table or Grouped View */}
      {loading && listings.length === 0 ? (
        <div className="surface-elevated rounded-2xl overflow-hidden" aria-busy="true">
          <div className="border-b border-[#EAE7E0] bg-[#FAF9F6] h-11" />
          <div className="divide-y divide-[#EFECE6]">
            {Array.from({ length: 6 }).map((_, idx) => (
              <div key={idx} className="p-5 flex items-center justify-between gap-4 animate-pulse">
                <div className="flex items-center gap-3.5 flex-1">
                  <div className="w-[52px] h-[52px] rounded-xl bg-[#ECEAE4]" />
                  <div className="space-y-2 flex-1 max-w-md">
                    <div className="h-4 bg-[#ECEAE4] rounded w-3/4" />
                    <div className="h-3 bg-[#F3F1EC] rounded w-1/2" />
                  </div>
                </div>
                <div className="h-4 bg-[#ECEAE4] rounded w-20" />
                <div className="h-5 bg-[#ECEAE4] rounded w-24" />
              </div>
            ))}
          </div>
        </div>
      ) : listings.length === 0 ? (
        <div className="surface-elevated rounded-2xl px-6 py-16 text-center">
          <h2 className="font-[family-name:var(--font-display)] text-3xl font-semibold text-[#141311]">
            No matching listings for current filters
          </h2>
          <p className="mt-2 text-sm text-[#54514A] max-w-md mx-auto">
            Try switching format back to All Formats, turning off In Stock, or searching a broader fragrance name like “Hawas” or “Khamrah”.
          </p>
          <button
            type="button"
            onClick={onResetFilters}
            className="mt-6 px-5 py-2.5 text-sm font-medium text-white bg-[#141311] hover:bg-[#2A2824] rounded-lg transition-colors cursor-pointer"
          >
            Reset Filters
          </button>
        </div>
      ) : viewMode === 'grouped' ? (
        <div className="surface-elevated rounded-2xl divide-y divide-[#EFECE6] overflow-hidden">
          {groupedByStore.map(({ store, matches, cheapest }) => {
            if (!cheapest) return null;
            return (
              <div
                key={store.id}
                className={`group p-5 flex flex-col md:flex-row md:items-center justify-between gap-4 transition-colors duration-150 ${
                  cheapest.isBestPrice ? 'bg-[#F2FAF6]/80 hover:bg-[#EBF6F0]' : 'hover:bg-[#FAF9F6]'
                }`}
              >
                <div className="flex items-center gap-4 min-w-0">
                  <PerfumeThumbnail src={cheapest.image} title={cheapest.title} format={cheapest.format} />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-[#141311]">{store.name}</span>
                      <span className="text-xs text-[#6A675F]">
                        {store.domain} · {matches.length} {matches.length === 1 ? 'listing' : 'listings'}
                      </span>
                      {cheapest.isBestPrice && (
                        <span className="text-xs font-semibold text-[#0B6B4F]">· Lowest Price</span>
                      )}
                    </div>
                    <div className="text-sm text-[#3A3833] mt-1 truncate">{cheapest.title}</div>
                    <div className="text-xs text-[#6A675F] mt-0.5">
                      {cheapest.variantTitle}
                      {cheapest.appliedOffer
                        ? ` · Offer: ${cheapest.appliedOffer.code || cheapest.appliedOffer.title} (-${formatINR(cheapest.offerDiscountAmount)})`
                        : ` · ${cheapest.shippingNote}`}
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between md:justify-end gap-5 shrink-0">
                  <div className="text-right">
                    <div className="font-mono text-lg font-semibold text-[#0B6B4F] tabular-nums">
                      {formatINR(cheapest.effectivePrice)}
                    </div>
                    {cheapest.offerDiscountAmount > 0 && (
                      <div className="text-xs font-mono text-[#868278] line-through tabular-nums">
                        {formatINR(cheapest.listedPrice)}
                      </div>
                    )}
                  </div>
                  <a
                    href={cheapest.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg transition-colors duration-150 whitespace-nowrap ${
                      cheapest.isBestPrice
                        ? 'bg-[#0B6B4F] hover:bg-[#08543E] text-white'
                        : 'bg-[#141311] hover:bg-[#2A2824] text-white'
                    }`}
                  >
                    <span>Buy Now</span>
                    <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                  </a>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div
          data-testid="price-comparison-table"
          className="surface-elevated rounded-2xl overflow-hidden"
        >
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#EAE7E0] bg-[#FAF9F6] text-[11.5px] font-semibold text-[#6A675F]">
                  <th className="py-3.5 px-5">Perfume &amp; Variant</th>
                  <th className="py-3.5 px-4">Store</th>
                  <th className="py-3.5 px-4 text-right">Listed / MRP</th>
                  <th className="py-3.5 px-4">Active Offer</th>
                  <th className="py-3.5 px-4 text-right">
                    {includeOffers ? 'Effective Price' : 'Price'}
                  </th>
                  <th className="py-3.5 px-4">Availability</th>
                  <th className="py-3.5 px-5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EFECE6] text-sm">
                {listings.map((item) => {
                  const isSaved = savedIds.has(item.id);
                  const relativeRatio =
                    maxPrice > minPrice
                      ? Math.max(12, Math.min(100, Math.round(((item.effectivePrice - minPrice) / priceRange) * 85 + 15)))
                      : 100;

                  return (
                    <tr
                      key={item.id}
                      className={`group transition-colors duration-150 ${
                        item.isBestPrice
                          ? 'bg-[#F2FAF6]/85 hover:bg-[#E9F6EF]'
                          : 'hover:bg-[#FAF9F6]'
                      }`}
                    >
                      <td className="py-4 px-5">
                        <div className="flex items-center gap-3.5 min-w-[260px] max-w-[390px]">
                          <PerfumeThumbnail src={item.image} title={item.title} format={item.format} />
                          <div className="min-w-0">
                            <div className="font-medium text-[#141311] leading-snug line-clamp-2">
                              {item.title}
                            </div>
                            <div className="text-xs text-[#6A675F] mt-1 truncate">
                              {item.brand}
                              {' · '}
                              {item.variantTitle}
                              {item.concentration ? ` · ${item.concentration}` : ''}
                              {' · '}
                              {FORMAT_LABELS[item.format]}
                            </div>
                          </div>
                        </div>
                      </td>

                      <td className="py-4 px-4 whitespace-nowrap">
                        <div className="font-medium text-[#141311]">{item.storeName}</div>
                        <div className="text-xs text-[#7D796F] mt-0.5">{item.storeDomain}</div>
                      </td>

                      <td className="py-4 px-4 text-right whitespace-nowrap">
                        <div className="font-mono text-[#141311] tabular-nums">
                          {formatINR(item.listedPrice)}
                        </div>
                        {item.mrpPrice && item.mrpPrice > item.listedPrice && (
                          <div className="text-xs font-mono text-[#868278] tabular-nums mt-0.5">
                            <span className="line-through">{formatINR(item.mrpPrice)}</span>
                            {item.mrpSavingsPercent !== null && (
                              <span className="ml-1.5 font-medium text-[#0B6B4F]">-{item.mrpSavingsPercent}%</span>
                            )}
                          </div>
                        )}
                      </td>

                      <td className="py-4 px-4 min-w-[180px]">
                        {item.appliedOffer ? (
                          <div className="space-y-1.5">
                            <div className="text-xs font-semibold text-[#9A5B13]">
                              -{formatINR(item.offerDiscountAmount)} (
                              {item.appliedOffer.discountType === 'percentage'
                                ? `${item.appliedOffer.discountValue}% off`
                                : 'flat off'}
                              )
                            </div>
                            {item.appliedOffer.code ? (
                              <button
                                type="button"
                                onClick={() => handleCopyCoupon(item.appliedOffer!.code!)}
                                className="inline-flex items-center gap-1.5 px-2 py-0.5 text-[11.5px] font-mono font-medium text-[#7C4408] bg-[#FEF6E6] hover:bg-[#FDECC8] border border-[#E9C88B]/70 rounded-md transition-colors cursor-pointer"
                              >
                                <span>Code: {item.appliedOffer.code}</span>
                                {copiedCode === item.appliedOffer.code ? (
                                  <Check className="w-3 h-3 text-[#0B6B4F]" aria-hidden="true" />
                                ) : (
                                  <Copy className="w-3 h-3 text-[#9A5B13]" aria-hidden="true" />
                                )}
                              </button>
                            ) : (
                              <div className="text-xs text-[#6A675F]">{item.appliedOffer.title}</div>
                            )}
                          </div>
                        ) : (
                          <div className="text-xs text-[#7D796F]">{item.shippingNote}</div>
                        )}
                      </td>

                      <td className="py-4 px-4 text-right whitespace-nowrap">
                        <div
                          className={`font-mono text-[16px] font-semibold tabular-nums ${
                            item.isBestPrice ? 'text-[#0B6B4F]' : 'text-[#141311]'
                          }`}
                        >
                          {formatINR(item.effectivePrice)}
                        </div>
                        {(item.pricePerMl !== null || item.isBestPrice) && (
                          <div className="text-xs font-mono text-[#6A675F] tabular-nums mt-0.5">
                            {item.pricePerMl !== null && (
                              <span>₹{item.pricePerMl.toFixed(1)}/ml</span>
                            )}
                            {item.isBestPrice && (
                              <span className="font-sans font-semibold text-[#0B6B4F]">
                                {item.pricePerMl !== null ? ' · Best Price' : 'Best Price'}
                              </span>
                            )}
                          </div>
                        )}
                        {maxPrice > minPrice && (
                          <div
                            aria-hidden="true"
                            className="mt-1.5 ml-auto w-20 h-[3px] rounded-full bg-[#ECE9E2] overflow-hidden"
                          >
                            <div
                              className={`h-full rounded-full ${
                                item.isBestPrice ? 'bg-[#0B6B4F]' : 'bg-[#BDB8AC]'
                              }`}
                              style={{ width: `${relativeRatio}%` }}
                            />
                          </div>
                        )}
                      </td>

                      <td className="py-4 px-4 whitespace-nowrap text-xs font-medium">
                        {item.inStock ? (
                          <span className="text-[#0B6B4F]">In Stock</span>
                        ) : (
                          <span className="text-[#868278]">Out of Stock</span>
                        )}
                      </td>

                      <td className="py-4 px-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          <a
                            href={item.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg transition-all duration-150 whitespace-nowrap ${
                              item.isBestPrice
                                ? 'bg-[#0B6B4F] hover:bg-[#08543E] text-white shadow-xs'
                                : 'border border-[#D9D5CC] text-[#141311] hover:bg-[#141311] hover:text-white hover:border-[#141311] bg-white'
                            }`}
                          >
                            <span>Visit Store</span>
                            <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                          </a>
                          <button
                            type="button"
                            onClick={() => onToggleSave(item)}
                            aria-label={
                              isSaved
                                ? `Remove ${item.title} from ${item.storeName} from saved list`
                                : `Save ${item.title} from ${item.storeName}`
                            }
                            aria-pressed={isSaved}
                            className={`p-2 rounded-lg border transition-colors duration-150 cursor-pointer ${
                              isSaved
                                ? 'border-[#0B6B4F]/40 text-[#0B6B4F] bg-[#0B6B4F]/[0.06]'
                                : 'border-[#E6E3DC] text-[#6A675F] hover:text-[#141311] hover:border-[#BDB8AC] bg-white'
                            }`}
                          >
                            {isSaved ? (
                              <BookmarkCheck className="w-4 h-4" aria-hidden="true" />
                            ) : (
                              <Bookmark className="w-4 h-4" aria-hidden="true" />
                            )}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
