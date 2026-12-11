import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ActiveTab,
  FormatFilter,
  PricedPerfumeListing,
  RawPerfumeListing,
  SavedWatchlistItem,
  SearchApiResponse,
  SortKey,
  StoreFetchTelemetry,
  StoreOffer,
  TrackedStore,
} from './types/perfume';
import { DEFAULT_STORES, SEED_LISTINGS_BY_QUERY } from './lib/stores';
import { priceAndRankListings } from './lib/pricing';
import { TopBar } from './components/TopBar';
import { ComparisonView } from './components/ComparisonView';
import { OffersView } from './components/OffersView';
import { StoresView } from './components/StoresView';
import { SavedListView } from './components/SavedListView';
import { AddStoreModal } from './components/AddStoreModal';

const STORAGE_KEY_STORES = 'scentindex_stores_v1';
const STORAGE_KEY_SAVED = 'scentindex_saved_v1';

function loadInitialStores(): TrackedStore[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_STORES);
    if (!raw) return DEFAULT_STORES;
    const parsed = JSON.parse(raw) as TrackedStore[];
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_STORES;
}

function loadInitialSaved(): SavedWatchlistItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_SAVED);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as SavedWatchlistItem[];
    if (Array.isArray(parsed)) return parsed;
  } catch {
    // ignore
  }
  return [];
}

function mergeAutoOffers(existing: StoreOffer[], incoming: StoreOffer[]): StoreOffer[] {
  const manual = existing.filter((o) => o.source === 'manual');
  if (incoming.length === 0) return existing;
  const manualCodes = new Set(manual.map((m) => m.code).filter(Boolean));
  const freshAuto = incoming.filter((a) => !a.code || !manualCodes.has(a.code));
  return [...manual, ...freshAuto];
}

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('compare');
  const [stores, setStores] = useState<TrackedStore[]>(loadInitialStores);
  const [savedItems, setSavedItems] = useState<SavedWatchlistItem[]>(loadInitialSaved);
  const [addStoreOpen, setAddStoreOpen] = useState(false);

  // Search & Comparison State
  const [queryInput, setQueryInput] = useState('Rasasi Hawas');
  const [activeQuery, setActiveQuery] = useState('Rasasi Hawas');
  const [rawListings, setRawListings] = useState<RawPerfumeListing[]>(
    SEED_LISTINGS_BY_QUERY['rasasi hawas'] || []
  );
  const [storeStats, setStoreStats] = useState<StoreFetchTelemetry[]>([]);
  const [loadingSearch, setLoadingSearch] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [lastFetchedAt, setLastFetchedAt] = useState<string | null>(null);
  const [isLiveResult, setIsLiveResult] = useState(false);
  const [refreshingOffers, setRefreshingOffers] = useState(false);

  // Filters
  const [formatFilter, setFormatFilter] = useState<FormatFilter>('all');
  const [inStockOnly, setInStockOnly] = useState(true);
  const [includeOffers, setIncludeOffers] = useState(true);
  const [exactMatchOnly, setExactMatchOnly] = useState(true);
  const [sortBy, setSortBy] = useState<SortKey>('effective_asc');
  const [selectedStoreIds, setSelectedStoreIds] = useState<string[]>([]);

  const storesRef = useRef(stores);
  storesRef.current = stores;
  const searchSeqRef = useRef(0);
  const searchAbortRef = useRef<AbortController | null>(null);

  // Persist stores & saved list in localStorage
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_STORES, JSON.stringify(stores));
    } catch {
      // ignore quota errors
    }
  }, [stores]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_SAVED, JSON.stringify(savedItems));
    } catch {
      // ignore quota errors
    }
  }, [savedItems]);

  const executeLiveSearch = useCallback(async (searchTerm: string, overrideStores?: TrackedStore[]) => {
    const cleanTerm = searchTerm.trim();
    if (!cleanTerm) return;

    searchAbortRef.current?.abort();
    const controller = new AbortController();
    searchAbortRef.current = controller;
    const reqId = ++searchSeqRef.current;

    const currentStores = (overrideStores || storesRef.current).filter((s) => s.enabled);
    setActiveQuery(cleanTerm);
    setLoadingSearch(true);
    setSearchError(null);

    if (currentStores.length === 0) {
      setLoadingSearch(false);
      setRawListings([]);
      setSearchError('All tracked websites are currently turned off. Enable at least one store in Tracked Stores.');
      return;
    }

    try {
      const response = await fetch('/api/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          query: cleanTerm,
          stores: currentStores.map((s) => ({
            id: s.id,
            name: s.name,
            url: s.url,
            domain: s.domain,
            platform: s.platform,
          })),
        }),
      });

      if (!response.ok) {
        const errData = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || `Search request failed (${response.status})`);
      }

      const data = (await response.json()) as SearchApiResponse;
      if (reqId !== searchSeqRef.current) return;

      if (data.listings.length > 0) {
        setRawListings(data.listings);
        setIsLiveResult(true);
      } else {
        const seedFallback = SEED_LISTINGS_BY_QUERY[cleanTerm.toLowerCase()];
        if (seedFallback) {
          setRawListings(seedFallback);
          setIsLiveResult(false);
        } else {
          setRawListings([]);
          setIsLiveResult(true);
        }
      }

      setStoreStats(data.storeStats || []);
      setLastFetchedAt(data.fetchedAt);

      // Merge any newly detected live offers back into store configs
      if (data.detectedOffersByStore && Object.keys(data.detectedOffersByStore).length > 0) {
        setStores((prev) =>
          prev.map((store) => {
            const freshOffers = data.detectedOffersByStore[store.id];
            const stat = data.storeStats?.find((st) => st.storeId === store.id);
            return {
              ...store,
              offers: freshOffers ? mergeAutoOffers(store.offers, freshOffers) : store.offers,
              lastCheckedAt: data.fetchedAt,
              lastStatus: stat ? (stat.status === 'error' ? 'error' : 'ok') : store.lastStatus,
            };
          })
        );
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (reqId !== searchSeqRef.current) return;
      setSearchError(
        err instanceof Error
          ? `${err.message}. Showing available cached data where present.`
          : 'Could not reach live stores. Please retry.'
      );
    } finally {
      if (reqId === searchSeqRef.current) {
        setLoadingSearch(false);
      }
    }
  }, []);

  // Trigger initial live sync on mount
  useEffect(() => {
    executeLiveSearch('Rasasi Hawas');
  }, [executeLiveSearch]);

  const { items: pricedListings, summary } = useMemo(
    () =>
      priceAndRankListings(rawListings, stores, {
        query: activeQuery,
        exactMatchOnly,
        formatFilter,
        inStockOnly,
        includeOffers,
        selectedStoreIds,
        sortBy,
      }),
    [rawListings, stores, activeQuery, exactMatchOnly, formatFilter, inStockOnly, includeOffers, selectedStoreIds, sortBy]
  );

  const savedIds = useMemo(() => new Set(savedItems.map((i) => i.id)), [savedItems]);

  const handleToggleSave = (listing: PricedPerfumeListing) => {
    setSavedItems((prev) => {
      if (prev.some((item) => item.id === listing.id)) {
        return prev.filter((item) => item.id !== listing.id);
      }
      const raw: RawPerfumeListing = {
        id: listing.id,
        storeId: listing.storeId,
        storeName: listing.storeName,
        storeDomain: listing.storeDomain,
        title: listing.title,
        variantTitle: listing.variantTitle,
        brand: listing.brand,
        url: listing.url,
        image: listing.image,
        listedPrice: listing.listedPrice,
        mrpPrice: listing.mrpPrice,
        inStock: listing.inStock,
        volumeMl: listing.volumeMl,
        format: listing.format,
        concentration: listing.concentration,
        fetchedAt: listing.fetchedAt,
        isLive: listing.isLive,
      };
      return [{ id: listing.id, savedAt: new Date().toISOString(), listing: raw }, ...prev];
    });
  };

  const handleRefreshAllOffers = async () => {
    setRefreshingOffers(true);
    try {
      const res = await fetch('/api/offers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          stores: stores
            .filter((s) => s.enabled)
            .map((s) => ({
              id: s.id,
              name: s.name,
              url: s.url,
              domain: s.domain,
              platform: s.platform,
            })),
        }),
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        fetchedAt: string;
        offersByStore: Record<string, StoreOffer[]>;
      };
      setStores((prev) =>
        prev.map((store) => {
          const fresh = data.offersByStore[store.id];
          if (!fresh) return store;
          return {
            ...store,
            offers: mergeAutoOffers(store.offers, fresh),
            lastCheckedAt: data.fetchedAt,
          };
        })
      );
    } finally {
      setRefreshingOffers(false);
    }
  };

  const handleProbeSingleStore = async (store: TrackedStore) => {
    const res = await fetch('/api/probe-store', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: store.url }),
    });
    if (!res.ok) return;
    const data = (await res.json()) as {
      platform: TrackedStore['platform'];
      reachable: boolean;
      offers: StoreOffer[];
    };
    setStores((prev) =>
      prev.map((s) =>
        s.id === store.id
          ? {
              ...s,
              platform: data.platform || s.platform,
              offers: mergeAutoOffers(s.offers, data.offers || []),
              lastCheckedAt: new Date().toISOString(),
              lastStatus: data.reachable ? 'ok' : 'error',
            }
          : s
      )
    );
  };

  const handleAddStore = (newStore: TrackedStore) => {
    const nextStores = [newStore, ...stores];
    setStores(nextStores);
    executeLiveSearch(activeQuery, nextStores);
  };

  const handleAddManualOffer = (storeId: string, offer: StoreOffer) => {
    setStores((prev) =>
      prev.map((s) => (s.id === storeId ? { ...s, offers: [offer, ...s.offers] } : s))
    );
  };

  const handleRemoveOffer = (storeId: string, offerId: string) => {
    setStores((prev) =>
      prev.map((s) =>
        s.id === storeId ? { ...s, offers: s.offers.filter((o) => o.id !== offerId) } : s
      )
    );
  };

  const totalOffersCount = useMemo(
    () => stores.reduce((sum, s) => sum + s.offers.length, 0),
    [stores]
  );

  const enabledStoresCount = useMemo(
    () => stores.filter((s) => s.enabled).length,
    [stores]
  );

  return (
    <div className="min-h-screen flex flex-col bg-[#F5F4F0] text-[#141311]">
      <TopBar
        activeTab={activeTab}
        onSelectTab={(tab) => {
          setActiveTab(tab);
          window.scrollTo({ top: 0, behavior: 'instant' });
        }}
        onOpenAddStore={() => setAddStoreOpen(true)}
        savedCount={savedItems.length}
        offersCount={totalOffersCount}
        enabledStoresCount={enabledStoresCount}
      />

      <main className="flex-1 max-w-[1360px] w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
        {activeTab === 'compare' && (
          <ComparisonView
            query={queryInput}
            activeQuery={activeQuery}
            onQueryChange={setQueryInput}
            onSubmitSearch={(q) => executeLiveSearch(q)}
            loading={loadingSearch}
            error={searchError}
            lastFetchedAt={lastFetchedAt}
            isLiveResult={isLiveResult}
            listings={pricedListings}
            summary={summary}
            stores={stores}
            storeStats={storeStats}
            formatFilter={formatFilter}
            onFormatFilterChange={setFormatFilter}
            inStockOnly={inStockOnly}
            onInStockOnlyChange={setInStockOnly}
            includeOffers={includeOffers}
            onIncludeOffersChange={setIncludeOffers}
            exactMatchOnly={exactMatchOnly}
            onExactMatchOnlyChange={setExactMatchOnly}
            sortBy={sortBy}
            onSortByChange={setSortBy}
            selectedStoreIds={selectedStoreIds}
            onToggleStoreFilter={(storeId) =>
              setSelectedStoreIds((prev) =>
                prev.includes(storeId) ? prev.filter((id) => id !== storeId) : [...prev, storeId]
              )
            }
            onClearStoreFilters={() => setSelectedStoreIds([])}
            savedIds={savedIds}
            onToggleSave={handleToggleSave}
            onResetFilters={() => {
              setFormatFilter('all');
              setInStockOnly(false);
              setExactMatchOnly(false);
              setSelectedStoreIds([]);
            }}
            onGoToOffers={() => setActiveTab('offers')}
          />
        )}

        {activeTab === 'offers' && (
          <OffersView
            stores={stores}
            refreshingOffers={refreshingOffers}
            onRefreshOffers={handleRefreshAllOffers}
            onAddManualOffer={handleAddManualOffer}
            onRemoveOffer={handleRemoveOffer}
          />
        )}

        {activeTab === 'stores' && (
          <StoresView
            stores={stores}
            onToggleStore={(id) =>
              setStores((prev) =>
                prev.map((s) => (s.id === id ? { ...s, enabled: !s.enabled } : s))
              )
            }
            onRemoveStore={(id) => setStores((prev) => prev.filter((s) => s.id !== id))}
            onOpenAddStore={() => setAddStoreOpen(true)}
            onResetDefaultStores={() => setStores(DEFAULT_STORES)}
            onProbeSingleStore={handleProbeSingleStore}
          />
        )}

        {activeTab === 'saved' && (
          <SavedListView
            savedItems={savedItems}
            stores={stores}
            includeOffers={includeOffers}
            onRemoveItem={(id) => setSavedItems((prev) => prev.filter((item) => item.id !== id))}
            onClearAll={() => setSavedItems([])}
            onGoToCompare={() => setActiveTab('compare')}
          />
        )}
      </main>

      <footer className="border-t border-[#E4E1DA] mt-14">
        <div className="max-w-[1360px] mx-auto px-4 sm:px-6 lg:px-8 py-7 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-[#6A675F]">
          <span>
            ScentIndex — Live fragrance price &amp; offer comparison across Indian perfume storefronts.
          </span>
          <span>
            Prices and checkout coupons are fetched directly from linked retailers; verify final cart total before purchase.
          </span>
        </div>
      </footer>

      <AddStoreModal
        open={addStoreOpen}
        existingDomains={stores.map((s) => s.domain)}
        onClose={() => setAddStoreOpen(false)}
        onAddStore={handleAddStore}
      />
    </div>
  );
}
