import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectRateLimitOrBlock,
  DomainProtectionManager,
  DomainThrottledError,
  normalizeDomainKey,
  normalizeQueryCacheKey,
  parseRetryAfterMs,
  StaleTtlCache,
} from './fetchGuard';

test('detectRateLimitOrBlock identifies HTTP 429, 403, and Cloudflare challenge pages', () => {
  const r429 = detectRateLimitOrBlock(429, 'Too many requests', '120');
  assert.equal(r429.blocked, true);
  assert.equal(r429.retryAfterMs, 120_000);

  const r403 = detectRateLimitOrBlock(403, '<html><title>Access Denied</title></html>');
  assert.equal(r403.blocked, true);

  const rCf = detectRateLimitOrBlock(
    200,
    '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>cf-browser-verification</body></html>'
  );
  assert.equal(rCf.blocked, true);

  const rCfHeader = detectRateLimitOrBlock(503, '', null, 'challenge');
  assert.equal(rCfHeader.blocked, true);

  // Normal JSON and HTML pages must NOT trigger false positives
  const normalJson = detectRateLimitOrBlock(200, '{"products":[{"title":"Rasasi Hawas Ice"}]}');
  assert.equal(normalJson.blocked, false);

  const normalHtml = detectRateLimitOrBlock(200, '<!DOCTYPE html><html><title>Whiff Culture</title><body>₹4,500</body></html>');
  assert.equal(normalHtml.blocked, false);
});

test('parseRetryAfterMs clamps seconds and HTTP dates safely', () => {
  const now = Date.UTC(2026, 11, 11, 10, 0, 0);
  // Clamps very short values up to 60s minimum safety cooldown
  assert.equal(parseRetryAfterMs('10', now), 60_000);
  // Respects valid mid-range seconds
  assert.equal(parseRetryAfterMs('300', now), 300_000);
  // Caps huge values at 30 minutes
  assert.equal(parseRetryAfterMs('999999', now), 30 * 60_000);
  // Parses HTTP-date format
  const tenMinLater = new Date(now + 10 * 60_000).toUTCString();
  assert.equal(parseRetryAfterMs(tenMinLater, now), 10 * 60_000);
});

test('DomainProtectionManager serializes per-domain requests with polite spacing', async () => {
  let clock = 1_000;
  const sleeps: number[] = [];
  let active = 0;
  let maxConcurrent = 0;

  const guard = new DomainProtectionManager({
    minIntervalMs: 400,
    jitterMs: 100,
    random: () => 0.5, // deterministic 450ms spacing
    now: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
  });

  const makeTask = (id: number) =>
    guard.schedule('https://www.perfumenetwork.in/products.json', async () => {
      active += 1;
      maxConcurrent = Math.max(maxConcurrent, active);
      clock += 20;
      active -= 1;
      return id;
    });

  const results = await Promise.all([makeTask(1), makeTask(2), makeTask(3)]);
  assert.deepEqual(results, [1, 2, 3]);
  assert.equal(maxConcurrent, 1, 'Requests to the same domain must never run concurrently');
  assert.deepEqual(sleeps, [450, 450], 'Subsequent requests must wait the polite spacing interval');
});

test('DomainProtectionManager enforces exponential circuit breaker cooldown and rolling budget', async () => {
  let clock = 10_000;
  const guard = new DomainProtectionManager({
    minIntervalMs: 0,
    jitterMs: 0,
    maxRequestsPerWindow: 3,
    windowMs: 60_000,
    cooldownStepsMs: [300_000, 900_000, 1_800_000],
    now: () => clock,
    sleep: async () => {},
  });

  // First 3 requests within 60s succeed
  await guard.schedule('belvish.com', async () => 'a');
  await guard.schedule('belvish.com', async () => 'b');
  await guard.schedule('belvish.com', async () => 'c');

  // 4th request inside the 60s window is blocked by politeness budget
  await assert.rejects(
    () => guard.schedule('belvish.com', async () => 'd'),
    (err: unknown) => err instanceof DomainThrottledError
  );

  // Advance past window, then simulate a 429 block -> exponential backoff
  clock += 65_000;
  const firstBackoff = guard.recordBlock('belvish.com', 'HTTP 429');
  assert.equal(firstBackoff, 300_000);
  assert.equal(guard.isCoolingDown('www.belvish.com'), true);

  await assert.rejects(
    () => guard.schedule('https://belvish.com/search', async () => 'blocked'),
    (err: unknown) => err instanceof DomainThrottledError
  );

  // Advance past first cooldown, trigger 2nd strike -> 15 min backoff
  clock += 305_000;
  assert.equal(guard.isCoolingDown('belvish.com'), false);
  const secondBackoff = guard.recordBlock('belvish.com', 'HTTP 429 again');
  assert.equal(secondBackoff, 900_000);

  // After cooldown expires and a success is recorded, strikes reset
  clock += 905_000;
  guard.recordSuccess('belvish.com');
  assert.equal(guard.getSnapshot('belvish.com').strikes, 0);
});

test('DomainProtectionManager coalesces identical concurrent requests', async () => {
  const guard = new DomainProtectionManager();
  let calls = 0;

  const task = () =>
    guard.coalesce('whiffculture::cdni', async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 15));
      return 'ok';
    });

  const [a, b, c] = await Promise.all([task(), task(), task()]);
  assert.deepEqual([a, b, c], ['ok', 'ok', 'ok']);
  assert.equal(calls, 1, 'Concurrent identical calls must execute only once');
});

test('StaleTtlCache returns fresh hits and preserves stale fallback during cooldowns', () => {
  let clock = 0;
  const cache = new StaleTtlCache<string>({
    freshTtlMs: 10_000,
    staleTtlMs: 60_000,
    now: () => clock,
  });

  cache.set(normalizeQueryCacheKey('whiffculture', '  Hawas   Ice '), 'cached-list');
  const key = normalizeQueryCacheKey('whiffculture', 'hawas ice');

  assert.equal(cache.getFresh(key), 'cached-list');
  clock = 15_000; // past fresh, within stale
  assert.equal(cache.getFresh(key), undefined);
  assert.equal(cache.getStale(key), 'cached-list');
  clock = 70_000; // past stale
  assert.equal(cache.getStale(key), undefined);
  assert.equal(normalizeDomainKey('https://www.WhiffCulture.com/search'), 'whiffculture.com');
});
