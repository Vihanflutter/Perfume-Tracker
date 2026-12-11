import { useState } from 'react';
import { Plus, ExternalLink, Trash2, RefreshCw, RotateCcw } from 'lucide-react';
import type { TrackedStore } from '../types/perfume';

interface StoresViewProps {
  stores: TrackedStore[];
  onToggleStore: (storeId: string) => void;
  onRemoveStore: (storeId: string) => void;
  onOpenAddStore: () => void;
  onResetDefaultStores: () => void;
  onProbeSingleStore: (store: TrackedStore) => Promise<void>;
}

const PLATFORM_LABELS: Record<TrackedStore['platform'], string> = {
  shopify: 'Shopify API',
  woocommerce: 'WooCommerce API',
  'sitemap-jsonld': 'Sitemap + Schema',
  'html-generic': 'Next.js / Web Catalog',
};

export function StoresView({
  stores,
  onToggleStore,
  onRemoveStore,
  onOpenAddStore,
  onResetDefaultStores,
  onProbeSingleStore,
}: StoresViewProps) {
  const [probingId, setProbingId] = useState<string | null>(null);

  const enabledCount = stores.filter((s) => s.enabled).length;

  const handleTest = async (store: TrackedStore) => {
    setProbingId(store.id);
    try {
      await onProbeSingleStore(store);
    } finally {
      setProbingId(null);
    }
  };

  return (
    <section className="space-y-7">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#E4E1DA] pb-6">
        <div>
          <p className="text-xs font-medium text-[#0B6B4F]">Live Storefront Connectors</p>
          <h1 className="mt-1 font-[family-name:var(--font-display)] text-3xl sm:text-[42px] font-semibold tracking-tight text-[#141311] leading-[1.08]">
            Tracked perfume{' '}
            <span className="italic font-medium text-[#6A675F]">websites.</span>
          </h1>
          <p className="mt-2 text-sm text-[#54514A]">
            {enabledCount} of {stores.length} websites enabled for live price comparison. Add any custom storefront URL to expand your index.
          </p>
        </div>

        <div className="flex items-center gap-2.5 self-start sm:self-auto">
          <button
            type="button"
            onClick={onResetDefaultStores}
            className="inline-flex items-center gap-1.5 px-3.5 py-2.5 text-sm font-medium text-[#54514A] hover:text-[#141311] bg-white border border-[#DFDCD4] hover:border-[#141311] rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" aria-hidden="true" />
            <span>Reset Defaults</span>
          </button>
          <button
            type="button"
            onClick={onOpenAddStore}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 text-sm font-medium text-white bg-[#141311] hover:bg-[#2A2824] rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>Add Website</span>
          </button>
        </div>
      </div>

      <div className="surface-elevated rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#EAE7E0] bg-[#FAF9F6] text-[11.5px] font-semibold text-[#6A675F]">
                <th className="py-3.5 px-5">Active</th>
                <th className="py-3.5 px-4">Website</th>
                <th className="py-3.5 px-4">Connector</th>
                <th className="py-3.5 px-4">Active Offers</th>
                <th className="py-3.5 px-4">Shipping</th>
                <th className="py-3.5 px-5 text-right">Manage</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EFECE6] text-sm">
              {stores.map((store) => {
                const couponCount = store.offers.filter(
                  (o) => o.discountType === 'percentage' || o.discountType === 'flat'
                ).length;
                return (
                  <tr
                    key={store.id}
                    className={`transition-colors duration-150 ${store.enabled ? 'hover:bg-[#FAF9F6]' : 'bg-[#FAF9F6]/70 opacity-65'}`}
                  >
                    <td className="py-4 px-5 whitespace-nowrap">
                      <label className="inline-flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={store.enabled}
                          onChange={() => onToggleStore(store.id)}
                          aria-label={`Include ${store.name} in price comparison`}
                          className="w-4 h-4 accent-[#0B6B4F] rounded cursor-pointer"
                        />
                        <span className="text-xs font-medium text-[#54514A]">
                          {store.enabled ? 'On' : 'Off'}
                        </span>
                      </label>
                    </td>
                    <td className="py-4 px-4">
                      <div className="font-semibold text-[#141311]">
                        {store.name}
                        {!store.isDefault && (
                          <span className="ml-2 text-xs font-medium text-[#0B6B4F]">· Custom</span>
                        )}
                      </div>
                      <div className="text-xs text-[#6A675F] mt-0.5">
                        {store.domain} · {store.specialty}
                      </div>
                    </td>
                    <td className="py-4 px-4 text-xs text-[#54514A] whitespace-nowrap">
                      {PLATFORM_LABELS[store.platform]}
                      {store.lastStatus === 'error' && (
                        <div className="text-[#991B1B] mt-0.5">Last check failed</div>
                      )}
                    </td>
                    <td className="py-4 px-4 text-xs whitespace-nowrap">
                      {couponCount > 0 ? (
                        <span className="font-semibold text-[#9A5B13]">
                          {couponCount} coupon {couponCount === 1 ? 'offer' : 'offers'}
                        </span>
                      ) : (
                        <span className="text-[#7D796F]">
                          {store.offers.length > 0
                            ? `${store.offers.length} store ${store.offers.length === 1 ? 'perk' : 'perks'}`
                            : 'None detected'}
                        </span>
                      )}
                    </td>
                    <td className="py-4 px-4 text-xs font-mono text-[#54514A] tabular-nums whitespace-nowrap">
                      {store.freeShippingAbove === 0
                        ? 'Free all orders'
                        : store.freeShippingAbove
                          ? `Free >= ₹${store.freeShippingAbove.toLocaleString('en-IN')}`
                          : `~₹${store.estimatedShippingFee}`}
                    </td>
                    <td className="py-4 px-5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleTest(store)}
                          disabled={probingId === store.id}
                          aria-label={`Scan offers for ${store.name}`}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#54514A] hover:text-[#141311] border border-[#DFDCD4] hover:border-[#141311] rounded-lg transition-colors cursor-pointer disabled:opacity-50 bg-white"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${probingId === store.id ? 'animate-spin' : ''}`} aria-hidden="true" />
                          <span>Scan</span>
                        </button>
                        <a
                          href={store.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`Visit ${store.name} website`}
                          className="p-2 text-[#54514A] hover:text-[#141311] rounded-lg transition-colors"
                        >
                          <ExternalLink className="w-4 h-4" aria-hidden="true" />
                        </a>
                        {!store.isDefault && (
                          <button
                            type="button"
                            onClick={() => onRemoveStore(store.id)}
                            aria-label={`Remove ${store.name}`}
                            className="p-2 text-[#868278] hover:text-[#991B1B] rounded-lg cursor-pointer transition-colors"
                          >
                            <Trash2 className="w-4 h-4" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
