import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractOffersFromText,
  extractVolumeMl,
  isPrivateOrReservedIp,
  parsePerfumeMetadata,
  sanitizeExternalUrl,
  validateStoreUrl,
} from './parser';
import { calculateEffectivePrice, priceAndRankListings } from './pricing';
import type { RawPerfumeListing, StoreOffer, TrackedStore } from '../types/perfume';

test('parsePerfumeMetadata distinguishes full bottles, decants, testers, and partials accurately', () => {
  const full = parsePerfumeMetadata('Rasasi Hawas Ice Eau de Parfum 100ml For Men', '100ml');
  assert.equal(full.volumeMl, 100);
  assert.equal(full.format, 'full_bottle');
  assert.equal(full.concentration, 'EDP');
  assert.equal(full.brand, 'Rasasi');

  const decant = parsePerfumeMetadata('Rasasi Hawas Ice For Men Eau De Parfum 100ml', '10ml Decant');
  assert.equal(decant.volumeMl, 10);
  assert.equal(decant.format, 'decant');

  const partial = parsePerfumeMetadata('Jean Paul Gaultier Le Beau Paradise Garden EDP – Partial Bottle', '75ml');
  assert.equal(partial.format, 'partial');
  assert.equal(partial.brand, 'Jean Paul Gaultier');

  const tester = parsePerfumeMetadata('Dior Sauvage EDP Tester 100ml', 'Default Title');
  assert.equal(tester.format, 'tester');
  assert.equal(tester.brand, 'Dior');

  const unvolumedDecant = parsePerfumeMetadata('Rasasi Hawas For Him EDP', '', '', 699, 6799);
  assert.equal(unvolumedDecant.format, 'decant', 'low starting price without volume should classify as decant');

  assert.equal(extractVolumeMl('3.4 fl oz'), 101);
});

test('extractOffersFromText detects real promo codes, scopes brand promos, and ignores postal pin codes', () => {
  const sampleHtmlText =
    'Extra 7% OFF on All Orders. Use Code: WINTER7. Free Shipping above ₹999. Pin Code: 110015 Phone: +91 85889 96969. Flat ₹300 off on orders above ₹4,000 use code SAVE300. Use Code ARMAF & Get FLAT 30% OFF on All Armaf Retail Packs.';
  const offers = extractOffersFromText(sampleHtmlText, 'perfumepalace', '2026-12-11T00:00:00.000Z');

  const pct = offers.find((o) => o.discountType === 'percentage');
  assert.ok(pct, 'should detect percentage coupon');
  assert.equal(pct.code, 'WINTER7');
  assert.equal(pct.discountValue, 7);

  const brandPromo = offers.find((o) => o.code === 'ARMAF');
  assert.ok(brandPromo, 'should retain brand-specific coupon with brand+format scope');
  assert.equal(brandPromo.discountType, 'percentage');
  assert.equal(brandPromo.discountValue, 30);
  assert.deepEqual(brandPromo.applicableBrands, ['armaf']);
  assert.deepEqual(brandPromo.applicableFormats, ['full_bottle']);

  const flat = offers.find((o) => o.discountType === 'flat');
  assert.ok(flat, 'should detect flat rupee offer');
  assert.equal(flat.discountValue, 300);
  assert.equal(flat.minOrderValue, 4000);
  assert.equal(flat.code, 'SAVE300');

  const ship = offers.find((o) => o.discountType === 'free_shipping');
  assert.ok(ship, 'should detect free shipping threshold');
  assert.equal(ship.discountValue, 999);

  assert.equal(
    offers.some((o) => o.code === '110015'),
    false,
    'must not confuse 6-digit Indian postal pin codes with promo codes'
  );
});

test('validateStoreUrl and isPrivateOrReservedIp block SSRF vectors and accept valid public stores', () => {
  assert.equal(validateStoreUrl('').valid, false);
  assert.equal(validateStoreUrl('http://localhost:3000').valid, false);
  assert.equal(validateStoreUrl('http://127.0.0.1/admin').valid, false);
  assert.equal(validateStoreUrl('http://169.254.169.254/latest/meta-data').valid, false);
  assert.equal(validateStoreUrl('http://192.168.1.5').valid, false);
  assert.equal(validateStoreUrl('ftp://belvish.com').valid, false);
  assert.equal(validateStoreUrl('https://user:pass@belvish.com').valid, false);
  assert.equal(isPrivateOrReservedIp('::ffff:127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('10.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('8.8.8.8'), false);

  const valid = validateStoreUrl('splashfragrance.in/shop');
  assert.equal(valid.valid, true);
  assert.equal(valid.normalizedUrl, 'https://splashfragrance.in');

  assert.equal(sanitizeExternalUrl('javascript:alert(1)', 'https://belvish.com'), 'https://belvish.com');
  assert.equal(sanitizeExternalUrl('/products/hawas', 'https://belvish.com'), 'https://belvish.com/products/hawas');
});

test('calculateEffectivePrice picks the best eligible offer and calculates price per ml', () => {
  const offers: StoreOffer[] = [
    {
      id: 'o1',
      storeId: 's1',
      title: 'Extra 7% off',
      code: 'WINTER7',
      discountType: 'percentage',
      discountValue: 7,
      source: 'auto',
      verifiedAt: '2026-12-11T00:00:00.000Z',
    },
    {
      id: 'o2',
      storeId: 's1',
      title: 'Flat ₹500 off above ₹5,000',
      code: 'BIG500',
      discountType: 'flat',
      discountValue: 500,
      minOrderValue: 5000,
      source: 'auto',
      verifiedAt: '2026-12-11T00:00:00.000Z',
    },
  ];

  // For ₹3,149, BIG500 is ineligible (< 5000), so WINTER7 (7% = ₹220) applies -> ₹2,929
  const withOffer = calculateEffectivePrice(3149, 5500, 100, offers, true, 999, 99);
  assert.equal(withOffer.appliedOffer?.code, 'WINTER7');
  assert.equal(withOffer.offerDiscountAmount, 220);
  assert.equal(withOffer.effectivePrice, 2929);
  assert.equal(withOffer.estimatedShippingCost, 0);
  assert.equal(withOffer.pricePerMl, 29.29);

  // Without offers, effectivePrice stays ₹3,149
  const withoutOffer = calculateEffectivePrice(3149, 5500, 100, offers, false, 999, 99);
  assert.equal(withoutOffer.appliedOffer, null);
  assert.equal(withoutOffer.effectivePrice, 3149);
});

test('priceAndRankListings flips cheapest winner when store coupon makes higher listed store cheaper', () => {
  const stores: TrackedStore[] = [
    {
      id: 'store-a',
      name: 'Store A',
      url: 'https://store-a.in',
      domain: 'store-a.in',
      platform: 'shopify',
      enabled: true,
      isDefault: true,
      specialty: 'Perfumes',
      estimatedShippingFee: 99,
      offers: [],
    },
    {
      id: 'store-b',
      name: 'Store B',
      url: 'https://store-b.in',
      domain: 'store-b.in',
      platform: 'shopify',
      enabled: true,
      isDefault: true,
      specialty: 'Perfumes',
      estimatedShippingFee: 0,
      offers: [
        {
          id: 'b-10',
          storeId: 'store-b',
          title: 'Extra 10% off',
          code: 'SAVE10',
          discountType: 'percentage',
          discountValue: 10,
          source: 'auto',
          verifiedAt: '2026-12-11T00:00:00.000Z',
        },
      ],
    },
  ];

  const listings: RawPerfumeListing[] = [
    {
      id: '1',
      storeId: 'store-a',
      storeName: 'Store A',
      storeDomain: 'store-a.in',
      title: 'Rasasi Hawas 100ml',
      variantTitle: '100ml',
      brand: 'Rasasi',
      url: 'https://store-a.in/p/1',
      listedPrice: 2950,
      mrpPrice: 5500,
      inStock: true,
      volumeMl: 100,
      format: 'full_bottle',
      concentration: 'EDP',
      fetchedAt: '2026-12-11T00:00:00.000Z',
      isLive: true,
    },
    {
      id: '2',
      storeId: 'store-b',
      storeName: 'Store B',
      storeDomain: 'store-b.in',
      title: 'Rasasi Hawas 100ml',
      variantTitle: '100ml',
      brand: 'Rasasi',
      url: 'https://store-b.in/p/2',
      listedPrice: 3100,
      mrpPrice: 5500,
      inStock: true,
      volumeMl: 100,
      format: 'full_bottle',
      concentration: 'EDP',
      fetchedAt: '2026-12-11T00:00:00.000Z',
      isLive: true,
    },
  ];

  // With offers enabled: Store B is ₹3100 - 10% = ₹2790 (beats Store A's ₹2950!)
  const withOffers = priceAndRankListings(listings, stores, {
    formatFilter: 'full_bottle',
    inStockOnly: true,
    includeOffers: true,
    selectedStoreIds: [],
    sortBy: 'effective_asc',
  });
  assert.equal(withOffers.summary.cheapestListing?.storeId, 'store-b');
  assert.equal(withOffers.summary.cheapestListing?.effectivePrice, 2790);

  // With offers disabled: Store A wins at ₹2950
  const withoutOffers = priceAndRankListings(listings, stores, {
    formatFilter: 'full_bottle',
    inStockOnly: true,
    includeOffers: false,
    selectedStoreIds: [],
    sortBy: 'effective_asc',
  });
  assert.equal(withoutOffers.summary.cheapestListing?.storeId, 'store-a');
  assert.equal(withoutOffers.summary.cheapestListing?.effectivePrice, 2950);
});

test('evaluateQueryMatch isolates Hawas Ice from other Hawas flankers, clones, and Ice Lust', async () => {
  const { evaluateQueryMatch } = await import('./matcher');

  assert.equal(evaluateQueryMatch('Rasasi Hawas Ice Eau de Parfum for Men', 'hawas ice').strictMatch, true);
  assert.equal(evaluateQueryMatch('RASASI HAWAS ICE FOR HIM EDP', 'hawas ice').strictMatch, true);
  assert.equal(evaluateQueryMatch('Hawas Ice EDP', 'hawas ice').strictMatch, true);

  // Other Hawas flankers must NOT match "hawas ice"
  assert.equal(evaluateQueryMatch('Rasasi Hawas Sapphire Eau de Parfum 100ml', 'hawas ice').looseMatch, false);
  assert.equal(evaluateQueryMatch('Rasasi Hawas Elixir Eau de Parfum for Men', 'hawas ice').looseMatch, false);
  assert.equal(evaluateQueryMatch('Rasasi Hawas For Him EDP', 'hawas ice').looseMatch, false);
  assert.equal(evaluateQueryMatch('Dubai Collection Ice Lust Extrait De Parfum', 'hawas ice').looseMatch, false);

  // Inspired-by clones must be rejected
  assert.equal(
    evaluateQueryMatch('Perfume Palace Ocean Ice Extrait De Parfum 50ml For Man - Inspired From Hawas Ice', 'hawas ice')
      .looseMatch,
    false
  );

  // Sub-flankers like Freeze, UltraDose, and Frost are excluded in strict exact mode, allowed when showing flankers
  for (const subFlankerTitle of [
    'Rasasi Hawas Ice Freeze Eau de Parfum',
    'Rasasi Hawas Ice UltraDose 100ml EDP for Men',
    'Kenz de Rasasi Hawas Ice Frost EDP',
  ]) {
    const res = evaluateQueryMatch(subFlankerTitle, 'hawas ice');
    assert.equal(res.strictMatch, false, `Expected strictMatch=false for ${subFlankerTitle}`);
    assert.equal(res.looseMatch, true, `Expected looseMatch=true for ${subFlankerTitle}`);
  }

  // Mis-volumed ₹349 decant whose title says "100ml" must be classified as decant with null volume
  const fakeFull = parsePerfumeMetadata('Rasasi Hawas Sapphire Eau de Parfum 100ml', '', 'Perfume Gyaan', 349);
  assert.equal(fakeFull.format, 'decant');
  assert.equal(fakeFull.volumeMl, null);
});

test('Whiff Culture variants and brand+format scoped ARMAF 30% OFF Retail Packs coupon apply accurately', () => {
  const retailMeta = parsePerfumeMetadata('Armaf Club De Nuit Intense Man Pure Parfum', '150ML - Retail Pack', 'Armaf', 6449);
  assert.equal(retailMeta.format, 'full_bottle');
  assert.equal(retailMeta.volumeMl, 150);

  const decant30 = parsePerfumeMetadata('Armaf Club De Nuit Intense Man Pure Parfum', '30ML - Glass Bottle', 'Armaf', 1249);
  assert.equal(decant30.format, 'decant');
  assert.equal(decant30.volumeMl, 30);

  const decant8 = parsePerfumeMetadata('Armaf Club De Nuit Intense Man Pure Parfum', '8ML - Metal Atomiser', 'Armaf', 389);
  assert.equal(decant8.format, 'decant');
  assert.equal(decant8.volumeMl, 8);

  const offers = extractOffersFromText(
    'Use Code WHIFF & Get FLAT ₹100 OFF on All Decant Sets • Use Code ARMAF & Get FLAT 30% OFF on All Armaf Retail Packs',
    'whiffculture'
  );
  const armafOffer = offers.find((o) => o.code === 'ARMAF');
  assert.ok(armafOffer);
  assert.equal(armafOffer.discountType, 'percentage');
  assert.equal(armafOffer.discountValue, 30);
  assert.deepEqual(armafOffer.applicableBrands, ['armaf']);
  assert.deepEqual(armafOffer.applicableFormats, ['full_bottle']);

  // Applies 30% off to Armaf 150ml Retail Pack (₹6449 -> ₹4514)
  const armafRetailPrice = calculateEffectivePrice(6449, undefined, 150, offers, true, 1499, 99, 'Armaf', 'full_bottle');
  assert.equal(armafRetailPrice.appliedOffer?.code, 'ARMAF');
  assert.equal(armafRetailPrice.effectivePrice, 4514);

  // Does NOT apply ARMAF Retail Pack coupon to Armaf 30ml decant
  const armafDecantPrice = calculateEffectivePrice(1249, undefined, 30, offers, true, 1499, 99, 'Armaf', 'decant');
  assert.equal(armafDecantPrice.appliedOffer, null);
  assert.equal(armafDecantPrice.effectivePrice, 1249);

  // Does NOT apply ARMAF coupon to Rasasi Hawas Ice 100ml Retail Pack
  const rasasiRetailPrice = calculateEffectivePrice(2999, undefined, 100, offers, true, 1499, 99, 'Rasasi', 'full_bottle');
  assert.equal(rasasiRetailPrice.appliedOffer, null);
  assert.equal(rasasiRetailPrice.effectivePrice, 2999);
});

