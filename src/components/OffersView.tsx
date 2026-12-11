import { useState, type FormEvent } from 'react';
import { RefreshCw, Copy, Check, Plus, Trash2, AlertCircle } from 'lucide-react';
import type { OfferDiscountType, StoreOffer, TrackedStore } from '../types/perfume';

interface OffersViewProps {
  stores: TrackedStore[];
  refreshingOffers: boolean;
  onRefreshOffers: () => void;
  onAddManualOffer: (storeId: string, offer: StoreOffer) => void;
  onRemoveOffer: (storeId: string, offerId: string) => void;
}

export function OffersView({
  stores,
  refreshingOffers,
  onRefreshOffers,
  onAddManualOffer,
  onRemoveOffer,
}: OffersViewProps) {
  const [selectedStoreId, setSelectedStoreId] = useState(stores[0]?.id || '');
  const [discountType, setDiscountType] = useState<OfferDiscountType>('percentage');
  const [code, setCode] = useState('');
  const [valueInput, setValueInput] = useState('');
  const [minOrderInput, setMinOrderInput] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  const handleCopy = (coupon: string) => {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(coupon).catch(() => {});
    }
    setCopiedCode(coupon);
    window.setTimeout(() => setCopiedCode((prev) => (prev === coupon ? null : prev)), 1800);
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!selectedStoreId) {
      setFormError('Select a perfume store.');
      return;
    }

    const numericVal = Number.parseFloat(valueInput);
    if (!Number.isFinite(numericVal) || numericVal <= 0) {
      setFormError(
        discountType === 'percentage'
          ? 'Enter a discount percentage between 1 and 50.'
          : 'Enter a flat discount amount in ₹.'
      );
      return;
    }

    if (discountType === 'percentage' && numericVal > 50) {
      setFormError('Percentage coupon cannot exceed 50%.');
      return;
    }

    const minOrder = minOrderInput.trim() ? Number.parseInt(minOrderInput, 10) : undefined;
    if (minOrderInput.trim() && (!Number.isFinite(minOrder) || (minOrder ?? 0) < 0)) {
      setFormError('Minimum order value must be a valid positive number.');
      return;
    }

    const normalizedCode = code.trim().toUpperCase();
    const label =
      discountType === 'percentage'
        ? `Extra ${numericVal}% off${minOrder ? ` above ₹${minOrder.toLocaleString('en-IN')}` : ''}`
        : `Flat ₹${Math.round(numericVal).toLocaleString('en-IN')} off${minOrder ? ` above ₹${minOrder.toLocaleString('en-IN')}` : ''}`;

    const newOffer: StoreOffer = {
      id: `${selectedStoreId}-manual-${Date.now()}`,
      storeId: selectedStoreId,
      title: label,
      code: normalizedCode || undefined,
      discountType,
      discountValue: numericVal,
      minOrderValue: minOrder && minOrder > 0 ? minOrder : undefined,
      source: 'manual',
      verifiedAt: new Date().toISOString(),
    };

    onAddManualOffer(selectedStoreId, newOffer);
    setCode('');
    setValueInput('');
    setMinOrderInput('');
  };

  const totalOffers = stores.reduce((sum, s) => sum + s.offers.length, 0);
  const couponStoresCount = stores.filter((s) =>
    s.offers.some((o) => o.discountType === 'percentage' || o.discountType === 'flat')
  ).length;

  return (
    <section className="space-y-7">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#E4E1DA] pb-6">
        <div>
          <p className="text-xs font-medium text-[#0B6B4F]">Checkout Savings Directory</p>
          <h1 className="mt-1 font-[family-name:var(--font-display)] text-3xl sm:text-[42px] font-semibold tracking-tight text-[#141311] leading-[1.08]">
            Active store offers{' '}
            <span className="italic font-medium text-[#6A675F]">&amp; coupons.</span>
          </h1>
          <p className="mt-2 text-sm text-[#54514A]">
            {totalOffers} offers tracked across {stores.length} stores · {couponStoresCount} with direct checkout discounts applied automatically in price comparison.
          </p>
        </div>

        <button
          type="button"
          onClick={onRefreshOffers}
          disabled={refreshingOffers}
          className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-[#141311] bg-white border border-[#DFDCD4] hover:border-[#141311] rounded-lg transition-colors self-start sm:self-auto whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
        >
          <RefreshCw className={`w-4 h-4 ${refreshingOffers ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>{refreshingOffers ? 'Scanning Stores...' : 'Refresh Offers Live'}</span>
        </button>
      </div>

      {/* Add Custom Coupon Form */}
      <div className="surface-elevated rounded-2xl p-6">
        <h2 className="text-base font-semibold text-[#141311]">Add a Store Coupon or Bank Offer</h2>
        <p className="mt-1 text-xs text-[#6A675F]">
          Have a community discount code or prepaid bank offer? Add it here and ScentIndex immediately recalculates every net effective price for that store.
        </p>

        <form onSubmit={handleSubmit} className="mt-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
          <div className="lg:col-span-2">
            <label htmlFor="offer-store-select" className="block text-xs font-medium text-[#54514A] mb-1.5">
              Store
            </label>
            <select
              id="offer-store-select"
              value={selectedStoreId}
              onChange={(e) => setSelectedStoreId(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-[#FAF9F6] border border-[#DFDCD4] rounded-lg text-[#141311] focus:bg-white focus:outline-none focus:border-[#0B6B4F]"
            >
              {stores.map((store) => (
                <option key={store.id} value={store.id}>
                  {store.name} ({store.domain})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="offer-type-select" className="block text-xs font-medium text-[#54514A] mb-1.5">
              Offer Type
            </label>
            <select
              id="offer-type-select"
              value={discountType}
              onChange={(e) => setDiscountType(e.target.value as OfferDiscountType)}
              className="w-full px-3 py-2 text-sm bg-[#FAF9F6] border border-[#DFDCD4] rounded-lg text-[#141311] focus:bg-white focus:outline-none focus:border-[#0B6B4F]"
            >
              <option value="percentage">Percentage (% Off)</option>
              <option value="flat">Flat Amount (₹ Off)</option>
            </select>
          </div>

          <div>
            <label htmlFor="offer-value-input" className="block text-xs font-medium text-[#54514A] mb-1.5">
              {discountType === 'percentage' ? 'Discount (%)' : 'Discount (₹)'}
            </label>
            <input
              id="offer-value-input"
              type="number"
              min="1"
              max={discountType === 'percentage' ? '50' : '10000'}
              value={valueInput}
              onChange={(e) => setValueInput(e.target.value)}
              placeholder={discountType === 'percentage' ? '10' : '300'}
              className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-[#FAF9F6] border border-[#DFDCD4] rounded-lg text-[#141311] focus:bg-white focus:outline-none focus:border-[#0B6B4F]"
            />
          </div>

          <div>
            <label htmlFor="offer-code-input" className="block text-xs font-medium text-[#54514A] mb-1.5">
              Coupon Code
            </label>
            <input
              id="offer-code-input"
              type="text"
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="FRAG10"
              className="w-full px-3 py-2 text-sm font-mono bg-[#FAF9F6] border border-[#DFDCD4] rounded-lg text-[#141311] focus:bg-white focus:outline-none focus:border-[#0B6B4F]"
            />
          </div>

          <div>
            <label htmlFor="offer-min-input" className="block text-xs font-medium text-[#54514A] mb-1.5">
              Min Order ₹ (Opt)
            </label>
            <div className="flex gap-2">
              <input
                id="offer-min-input"
                type="number"
                min="0"
                value={minOrderInput}
                onChange={(e) => setMinOrderInput(e.target.value)}
                placeholder="1500"
                className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-[#FAF9F6] border border-[#DFDCD4] rounded-lg text-[#141311] focus:bg-white focus:outline-none focus:border-[#0B6B4F]"
              />
              <button
                type="submit"
                className="inline-flex items-center justify-center gap-1 px-4 py-2 text-sm font-medium text-white bg-[#0B6B4F] hover:bg-[#08543E] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-4 h-4" aria-hidden="true" />
                <span>Apply</span>
              </button>
            </div>
          </div>
        </form>

        {formError && (
          <div role="alert" className="mt-3 flex items-center gap-2 text-xs text-[#991B1B]">
            <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{formError}</span>
          </div>
        )}
      </div>

      {/* Store-by-store Offers Directory */}
      <div className="surface-elevated rounded-2xl divide-y divide-[#EFECE6] overflow-hidden">
        {stores.map((store) => (
          <div key={store.id} className="p-5 sm:p-6 flex flex-col lg:flex-row lg:items-start gap-4 lg:gap-8">
            <div className="lg:w-[280px] shrink-0">
              <div className="flex items-center gap-2">
                <h3 className="font-semibold text-[#141311]">{store.name}</h3>
                {!store.enabled && (
                  <span className="text-xs text-[#868278]">Paused</span>
                )}
              </div>
              <div className="text-xs text-[#6A675F] mt-0.5">
                {store.domain} · {store.specialty}
              </div>
            </div>

            <div className="flex-1 space-y-2.5">
              {store.offers.length === 0 ? (
                <p className="text-sm text-[#868278]">
                  No active coupon banner detected on homepage. Add a manual coupon above if you have one.
                </p>
              ) : (
                store.offers.map((offer) => {
                  const isPriceDiscount =
                    offer.discountType === 'percentage' || offer.discountType === 'flat';
                  return (
                    <div
                      key={offer.id}
                      className="flex flex-wrap items-center justify-between gap-3 py-2.5 border-b last:border-b-0 border-[#F2EFEA]"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-[#141311]">
                          {offer.title}
                        </div>
                        <div className="text-xs text-[#6A675F] mt-0.5">
                          {isPriceDiscount
                            ? offer.applicableBrands?.length
                              ? `Auto-applied to eligible ${offer.applicableBrands.join(', ')} listings`
                              : 'Automatically factored into Effective Price'
                            : offer.discountType === 'free_shipping'
                              ? 'Shipping policy'
                              : 'Store promotion'}
                          {' · '}
                          {offer.source === 'manual' ? 'Custom code' : 'Auto-fetched from store'}
                        </div>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        {offer.code && (
                          <button
                            type="button"
                            onClick={() => handleCopy(offer.code!)}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-mono font-medium text-[#7C4408] bg-[#FEF6E6] hover:bg-[#FDECC8] border border-[#E9C88B]/70 rounded-md transition-colors cursor-pointer"
                          >
                            <span>{offer.code}</span>
                            {copiedCode === offer.code ? (
                              <Check className="w-3.5 h-3.5 text-[#0B6B4F]" aria-hidden="true" />
                            ) : (
                              <Copy className="w-3.5 h-3.5 text-[#9A5B13]" aria-hidden="true" />
                            )}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onRemoveOffer(store.id, offer.id)}
                          aria-label={`Remove offer ${offer.title} from ${store.name}`}
                          className="p-1.5 text-[#868278] hover:text-[#991B1B] rounded-md cursor-pointer transition-colors"
                        >
                          <Trash2 className="w-4 h-4" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
