import { useState, type FormEvent } from 'react';
import { Globe, Loader2, X, CheckCircle2, AlertCircle } from 'lucide-react';
import type { StoreOffer, StorePlatform, TrackedStore } from '../types/perfume';
import { validateStoreUrl } from '../lib/parser';

interface AddStoreModalProps {
  open: boolean;
  existingDomains: string[];
  onClose: () => void;
  onAddStore: (store: TrackedStore) => void;
}

interface ProbeResponse {
  id: string;
  name: string;
  url: string;
  domain: string;
  platform: StorePlatform;
  reachable: boolean;
  sampleProduct: string;
  offers: StoreOffer[];
  error?: string;
}

export function AddStoreModal({
  open,
  existingDomains,
  onClose,
  onAddStore,
}: AddStoreModalProps) {
  const [urlInput, setUrlInput] = useState('');
  const [customName, setCustomName] = useState('');
  const [couponCode, setCouponCode] = useState('');
  const [couponPercent, setCouponPercent] = useState('');
  const [probing, setProbing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [probeResult, setProbeResult] = useState<ProbeResponse | null>(null);

  if (!open) return null;

  const resetAndClose = () => {
    setUrlInput('');
    setCustomName('');
    setCouponCode('');
    setCouponPercent('');
    setError(null);
    setProbeResult(null);
    onClose();
  };

  const handleProbe = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    const validation = validateStoreUrl(urlInput);
    if (!validation.valid || !validation.hostname) {
      setError(validation.error || 'Please enter a valid perfume website URL.');
      return;
    }

    const cleanDomain = validation.hostname.replace(/^www\./, '');
    if (existingDomains.includes(cleanDomain)) {
      setError(`${cleanDomain} is already in your tracked websites list.`);
      return;
    }

    setProbing(true);
    try {
      const res = await fetch('/api/probe-store', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: validation.normalizedUrl }),
      });
      const data = (await res.json()) as ProbeResponse;
      if (!res.ok) {
        setError(data.error || 'Could not inspect this store URL.');
        setProbeResult(null);
        return;
      }
      setProbeResult(data);
      if (!customName.trim()) {
        setCustomName(data.name);
      }
    } catch {
      setError('Network error while checking store. Please verify the URL and try again.');
    } finally {
      setProbing(false);
    }
  };

  const handleConfirmAdd = () => {
    setError(null);
    const validation = validateStoreUrl(probeResult?.url || urlInput);
    if (!validation.valid || !validation.normalizedUrl || !validation.hostname) {
      setError(validation.error || 'Enter a valid website URL first.');
      return;
    }

    const domain = validation.hostname.replace(/^www\./, '');
    if (existingDomains.includes(domain)) {
      setError(`${domain} is already tracked.`);
      return;
    }

    const storeId = probeResult?.id || domain.replace(/[^a-z0-9]/gi, '-').toLowerCase();
    const finalName =
      customName.trim() ||
      probeResult?.name ||
      domain.split('.')[0].replace(/(^|-)([a-z])/g, (_, sep, ch) => (sep ? ' ' : '') + ch.toUpperCase());

    const offers: StoreOffer[] = [...(probeResult?.offers || [])];
    const pctVal = Number.parseFloat(couponPercent);
    if (couponCode.trim() && Number.isFinite(pctVal) && pctVal > 0 && pctVal <= 50) {
      offers.unshift({
        id: `${storeId}-manual-${couponCode.trim().toUpperCase()}`,
        storeId,
        title: `Extra ${pctVal}% off with code ${couponCode.trim().toUpperCase()}`,
        code: couponCode.trim().toUpperCase(),
        discountType: 'percentage',
        discountValue: pctVal,
        source: 'manual',
        verifiedAt: new Date().toISOString(),
      });
    }

    const shipOffer = offers.find((o) => o.discountType === 'free_shipping');

    const newStore: TrackedStore = {
      id: storeId,
      name: finalName,
      url: validation.normalizedUrl,
      domain,
      platform: probeResult?.platform || 'html-generic',
      enabled: true,
      isDefault: false,
      specialty: 'Custom Tracked Perfume Website',
      freeShippingAbove: shipOffer ? shipOffer.discountValue : 1000,
      estimatedShippingFee: shipOffer?.discountValue === 0 ? 0 : 99,
      offers,
      lastCheckedAt: new Date().toISOString(),
      lastStatus: probeResult?.reachable ? 'ok' : 'idle',
    };

    onAddStore(newStore);
    resetAndClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#141311]/55 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-store-title"
    >
      <div className="w-full max-w-lg bg-white border border-[#E6E3DC] rounded-2xl shadow-[0_28px_70px_-16px_rgba(20,19,17,0.4)] overflow-hidden">
        <div className="flex items-center justify-between px-6 py-5 border-b border-[#EFECE6]">
          <h2 id="add-store-title" className="font-[family-name:var(--font-display)] text-[26px] font-semibold text-[#141311]">
            Add Perfume Website
          </h2>
          <button
            type="button"
            onClick={resetAndClose}
            aria-label="Close add store modal"
            className="p-2 text-[#6A675F] hover:text-[#141311] rounded-lg cursor-pointer focus-visible:outline-2 focus-visible:outline-[#0B6B4F]"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleProbe} className="p-6 space-y-5">
          <p className="text-sm text-[#54514A] leading-relaxed">
            Paste any Indian or international perfume website URL. ScentIndex automatically detects Shopify, WooCommerce, or web catalogs and scans active homepage offers.
          </p>

          <div>
            <label htmlFor="store-url-input" className="block text-sm font-medium text-[#141311] mb-1.5">
              Website URL
            </label>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <Globe className="w-4 h-4 text-[#7D796F] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
                <input
                  id="store-url-input"
                  type="text"
                  value={urlInput}
                  onChange={(e) => {
                    setUrlInput(e.target.value);
                    setError(null);
                  }}
                  placeholder="https://splashfragrance.in or aarfragrances.com"
                  className="w-full pl-10 pr-3 py-2.5 text-sm bg-[#FAF9F6] border border-[#DFDCD4] rounded-lg text-[#141311] placeholder:text-[#8E8A80] focus:bg-white focus:outline-none focus:border-[#0B6B4F]"
                />
              </div>
              <button
                type="submit"
                disabled={probing}
                className="px-4 py-2.5 text-sm font-medium bg-[#141311] hover:bg-[#2A2824] text-white rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 cursor-pointer"
              >
                {probing ? (
                  <span className="inline-flex items-center gap-1.5">
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                    Scanning
                  </span>
                ) : (
                  'Check Site'
                )}
              </button>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2.5 p-3.5 text-sm text-[#991B1B] bg-[#FEF2F2] border border-[#FECACA] rounded-xl"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          {probeResult && (
            <div className="p-4 bg-[#F2FAF6] border border-[#C6E6D6] rounded-xl space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#0B6B4F]">
                <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>
                  Detected {probeResult.name} ({probeResult.platform === 'shopify' ? 'Shopify Store' : probeResult.platform === 'woocommerce' ? 'WooCommerce' : 'Web Store'})
                </span>
              </div>
              {probeResult.sampleProduct && (
                <p className="text-xs text-[#54514A]">
                  Sample product found: {probeResult.sampleProduct}
                </p>
              )}
              <p className="text-xs text-[#54514A]">
                {probeResult.offers.length > 0
                  ? `${probeResult.offers.length} active offer(s) extracted: ${probeResult.offers.map((o) => o.title).join(' · ')}`
                  : 'No sitewide coupon banner detected automatically — you can add a coupon below.'}
              </p>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
            <div>
              <label htmlFor="store-name-input" className="block text-sm font-medium text-[#141311] mb-1.5">
                Store Display Name
              </label>
              <input
                id="store-name-input"
                type="text"
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
                placeholder="e.g., Splash Fragrance"
                className="w-full px-3 py-2 text-sm bg-[#FAF9F6] border border-[#DFDCD4] rounded-lg text-[#141311] placeholder:text-[#8E8A80] focus:bg-white focus:outline-none focus:border-[#0B6B4F]"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor="store-coupon-code" className="block text-sm font-medium text-[#141311] mb-1.5">
                  Coupon (Optional)
                </label>
                <input
                  id="store-coupon-code"
                  type="text"
                  value={couponCode}
                  onChange={(e) => setCouponCode(e.target.value.toUpperCase())}
                  placeholder="SAVE10"
                  className="w-full px-3 py-2 text-sm font-mono bg-[#FAF9F6] border border-[#DFDCD4] rounded-lg text-[#141311] placeholder:text-[#8E8A80] focus:bg-white focus:outline-none focus:border-[#0B6B4F]"
                />
              </div>
              <div>
                <label htmlFor="store-coupon-pct" className="block text-sm font-medium text-[#141311] mb-1.5">
                  % Off
                </label>
                <input
                  id="store-coupon-pct"
                  type="number"
                  min="1"
                  max="50"
                  value={couponPercent}
                  onChange={(e) => setCouponPercent(e.target.value)}
                  placeholder="10"
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-[#FAF9F6] border border-[#DFDCD4] rounded-lg text-[#141311] placeholder:text-[#8E8A80] focus:bg-white focus:outline-none focus:border-[#0B6B4F]"
                />
              </div>
            </div>
          </div>

          <div className="flex items-center justify-end gap-3 pt-4 border-t border-[#EFECE6]">
            <button
              type="button"
              onClick={resetAndClose}
              className="px-4 py-2 text-sm font-medium text-[#54514A] hover:text-[#141311] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleConfirmAdd}
              className="px-5 py-2.5 text-sm font-medium text-white bg-[#0B6B4F] hover:bg-[#08543E] rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              Add to Price Tracker
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
