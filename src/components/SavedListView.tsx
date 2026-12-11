import { ExternalLink, Trash2, ArrowRight } from 'lucide-react';
import type { SavedWatchlistItem, TrackedStore } from '../types/perfume';
import { calculateEffectivePrice, formatINR } from '../lib/pricing';
import { PerfumeThumbnail } from './PerfumeThumbnail';

interface SavedListViewProps {
  savedItems: SavedWatchlistItem[];
  stores: TrackedStore[];
  includeOffers: boolean;
  onRemoveItem: (id: string) => void;
  onClearAll: () => void;
  onGoToCompare: () => void;
}

export function SavedListView({
  savedItems,
  stores,
  includeOffers,
  onRemoveItem,
  onClearAll,
  onGoToCompare,
}: SavedListViewProps) {
  const storeMap = new Map(stores.map((s) => [s.id, s]));

  const pricedItems = savedItems.map((entry) => {
    const store = storeMap.get(entry.listing.storeId);
    const breakdown = calculateEffectivePrice(
      entry.listing.listedPrice,
      entry.listing.mrpPrice,
      entry.listing.volumeMl,
      store?.offers || [],
      includeOffers,
      store?.freeShippingAbove,
      store?.estimatedShippingFee ?? 99,
      entry.listing.brand,
      entry.listing.format
    );
    return {
      entry,
      breakdown,
    };
  });

  const totalListed = pricedItems.reduce((sum, x) => sum + x.entry.listing.listedPrice, 0);
  const totalOfferDiscount = pricedItems.reduce((sum, x) => sum + x.breakdown.offerDiscountAmount, 0);
  const totalNet = pricedItems.reduce((sum, x) => sum + x.breakdown.effectivePrice, 0);

  return (
    <section className="space-y-7">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#E4E1DA] pb-6">
        <div>
          <p className="text-xs font-medium text-[#0B6B4F]">Personal Fragrance Watchlist</p>
          <h1 className="mt-1 font-[family-name:var(--font-display)] text-3xl sm:text-[42px] font-semibold tracking-tight text-[#141311] leading-[1.08]">
            Saved{' '}
            <span className="italic font-medium text-[#6A675F]">shortlist.</span>
          </h1>
          <p className="mt-2 text-sm text-[#54514A]">
            Track your shortlisted bottles and decants with live coupon discounts recalculated automatically.
          </p>
        </div>
        {savedItems.length > 0 && (
          <button
            type="button"
            onClick={onClearAll}
            className="text-sm font-medium text-[#991B1B] hover:underline self-start sm:self-auto cursor-pointer whitespace-nowrap"
          >
            Clear All ({savedItems.length})
          </button>
        )}
      </div>

      {savedItems.length === 0 ? (
        <div className="surface-elevated rounded-2xl px-6 py-16 text-center max-w-2xl mx-auto">
          <h2 className="font-[family-name:var(--font-display)] text-3xl font-semibold text-[#141311]">
            No perfumes saved yet
          </h2>
          <p className="mt-2 text-sm text-[#54514A] max-w-md mx-auto">
            Click Save on any row in the price comparison table to compare your shortlist and estimate total net spend with active store coupons.
          </p>
          <button
            type="button"
            onClick={onGoToCompare}
            className="mt-6 inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-[#141311] hover:bg-[#2A2824] rounded-lg transition-colors cursor-pointer"
          >
            <span>Compare Perfume Prices</span>
            <ArrowRight className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      ) : (
        <>
          {/* Summary Strip */}
          <div className="surface-elevated rounded-2xl grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-[#ECE9E2]">
            <div className="p-5 sm:p-6">
              <div className="text-xs font-medium text-[#6A675F]">Combined Listed Total</div>
              <div className="mt-1.5 font-mono text-[26px] font-semibold tracking-tight text-[#141311] tabular-nums">
                {formatINR(totalListed)}
              </div>
              <div className="mt-1.5 text-xs text-[#6A675F]">
                {savedItems.length} {savedItems.length === 1 ? 'fragrance' : 'fragrances'} saved
              </div>
            </div>
            <div className="p-5 sm:p-6">
              <div className="text-xs font-medium text-[#6A675F]">Active Offer Savings</div>
              <div className="mt-1.5 font-mono text-[26px] font-semibold tracking-tight text-[#9A5B13] tabular-nums">
                -{formatINR(totalOfferDiscount)}
              </div>
              <div className="mt-1.5 text-xs text-[#6A675F]">
                {includeOffers ? 'Store coupons applied' : 'Offers toggled off in filter bar'}
              </div>
            </div>
            <div className="p-5 sm:p-6">
              <div className="text-xs font-medium text-[#6A675F]">Estimated Net Total</div>
              <div className="mt-1.5 font-mono text-[26px] font-semibold tracking-tight text-[#0B6B4F] tabular-nums">
                {formatINR(totalNet)}
              </div>
              <div className="mt-1.5 text-xs text-[#6A675F]">
                Before individual store shipping
              </div>
            </div>
          </div>

          {/* Saved Table */}
          <div className="surface-elevated rounded-2xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#EAE7E0] bg-[#FAF9F6] text-[11.5px] font-semibold text-[#6A675F]">
                    <th className="py-3.5 px-5">Perfume</th>
                    <th className="py-3.5 px-4">Store</th>
                    <th className="py-3.5 px-4 text-right">Listed</th>
                    <th className="py-3.5 px-4">Active Offer</th>
                    <th className="py-3.5 px-4 text-right">Net Price</th>
                    <th className="py-3.5 px-5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EFECE6] text-sm">
                  {pricedItems.map(({ entry, breakdown }) => {
                    const item = entry.listing;
                    return (
                      <tr key={entry.id} className="group hover:bg-[#FAF9F6] transition-colors duration-150">
                        <td className="py-4 px-5">
                          <div className="flex items-center gap-3.5 min-w-[240px]">
                            <PerfumeThumbnail src={item.image} title={item.title} format={item.format} />
                            <div className="min-w-0">
                              <div className="font-medium text-[#141311] leading-snug line-clamp-2">
                                {item.title}
                              </div>
                              <div className="text-xs text-[#6A675F] mt-1">
                                {item.brand}
                                {item.volumeMl ? ` · ${item.volumeMl}ml` : ''}
                                {item.concentration ? ` · ${item.concentration}` : ''}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="py-4 px-4 whitespace-nowrap">
                          <div className="font-medium text-[#141311]">{item.storeName}</div>
                          <div className="text-xs text-[#7D796F] mt-0.5">{item.storeDomain}</div>
                        </td>
                        <td className="py-4 px-4 text-right font-mono tabular-nums text-[#54514A] whitespace-nowrap">
                          {formatINR(item.listedPrice)}
                        </td>
                        <td className="py-4 px-4 text-xs">
                          {breakdown.appliedOffer ? (
                            <div>
                              <span className="font-semibold text-[#9A5B13]">
                                {breakdown.appliedOffer.code
                                  ? `Code: ${breakdown.appliedOffer.code}`
                                  : breakdown.appliedOffer.title}
                              </span>
                              <div className="text-[#6A675F] mt-0.5">
                                Saves {formatINR(breakdown.offerDiscountAmount)}
                              </div>
                            </div>
                          ) : (
                            <span className="text-[#7D796F]">{breakdown.shippingNote}</span>
                          )}
                        </td>
                        <td className="py-4 px-4 text-right whitespace-nowrap">
                          <div className="font-mono text-[15px] font-semibold text-[#0B6B4F] tabular-nums">
                            {formatINR(breakdown.effectivePrice)}
                          </div>
                          {breakdown.pricePerMl !== null && (
                            <div className="text-xs font-mono text-[#6A675F] tabular-nums mt-0.5">
                              ₹{breakdown.pricePerMl.toFixed(1)}/ml
                            </div>
                          )}
                        </td>
                        <td className="py-4 px-5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-2">
                            <a
                              href={item.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#141311] border border-[#D9D5CC] hover:bg-[#141311] hover:text-white hover:border-[#141311] bg-white rounded-lg transition-colors"
                            >
                              <span>Buy</span>
                              <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                            </a>
                            <button
                              type="button"
                              onClick={() => onRemoveItem(entry.id)}
                              aria-label={`Remove ${item.title} from saved list`}
                              className="p-2 text-[#868278] hover:text-[#991B1B] rounded-lg cursor-pointer transition-colors"
                            >
                              <Trash2 className="w-4 h-4" aria-hidden="true" />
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
        </>
      )}
    </section>
  );
}
