/**
 * Polite per-domain outbound fetch guard:
 * - Serializes requests per hostname with jittered spacing (prevents burst triggers)
 * - Enforces a rolling per-domain request budget (prevents accidental floods)
 * - Detects HTTP 429/403/503 and WAF/Cloudflare challenges and trips exponential cooldowns
 * - Deduplicates identical concurrent in-flight fetches
 * - Provides stale-while-cooldown TTL caching
 */

export interface BlockDetectionResult {
  blocked: boolean;
  reason?: string;
  retryAfterMs?: number;
}

const WAF_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /just a moment\.\.\./i, reason: 'Cloudflare JS challenge' },
  { pattern: /cf-browser-verification|cf-challenge|__cf_chl_/i, reason: 'Cloudflare verification' },
  { pattern: /attention required!\s*\|\s*cloudflare/i, reason: 'Cloudflare block' },
  { pattern: /verify you are human|are you a robot/i, reason: 'Bot verification challenge' },
  { pattern: /captcha-delivery|g-recaptcha|hcaptcha/i, reason: 'CAPTCHA challenge' },
  { pattern: /<title>\s*(?:403\s+)?access\s+denied\s*<\/title>/i, reason: 'WAF Access Denied' },
  { pattern: /<title>\s*429\s+too\s+many\s+requests\s*<\/title>/i, reason: 'Rate limit page' },
];

const MIN_RETRY_AFTER_MS = 60_000; // 1 min floor
const MAX_RETRY_AFTER_MS = 30 * 60_000; // 30 min cap

export function parseRetryAfterMs(header: string | null | undefined, nowMs = Date.now()): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (!trimmed) return undefined;

  if (/^\d+$/.test(trimmed)) {
    const secs = Number.parseInt(trimmed, 10);
    if (Number.isFinite(secs) && secs > 0) {
      return Math.min(MAX_RETRY_AFTER_MS, Math.max(MIN_RETRY_AFTER_MS, secs * 1000));
    }
    return undefined;
  }

  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    const delta = parsedDate - nowMs;
    if (delta > 0) {
      return Math.min(MAX_RETRY_AFTER_MS, Math.max(MIN_RETRY_AFTER_MS, delta));
    }
  }
  return undefined;
}

export function detectRateLimitOrBlock(
  status: number,
  bodySnippet: string,
  retryAfterHeader?: string | null,
  cfMitigatedHeader?: string | null,
  nowMs = Date.now()
): BlockDetectionResult {
  const retryAfterMs = parseRetryAfterMs(retryAfterHeader, nowMs);

  if (cfMitigatedHeader && cfMitigatedHeader.toLowerCase().includes('challenge')) {
    return { blocked: true, reason: 'Cloudflare mitigated challenge', retryAfterMs };
  }

  if (status === 429) {
    return { blocked: true, reason: 'HTTP 429 Too Many Requests', retryAfterMs };
  }

  if (status === 403) {
    return { blocked: true, reason: 'HTTP 403 Forbidden', retryAfterMs };
  }

  if (status === 503 || (status >= 520 && status <= 526)) {
    const sample = bodySnippet.slice(0, 4000);
    if (status === 503 && !sample) {
      return { blocked: true, reason: 'HTTP 503 Service Unavailable', retryAfterMs };
    }
    for (const { pattern, reason } of WAF_PATTERNS) {
      if (pattern.test(sample)) {
        return { blocked: true, reason, retryAfterMs };
      }
    }
    if (status === 503) {
      return { blocked: true, reason: 'HTTP 503 Temporary Throttle', retryAfterMs };
    }
  }

  // Only scan HTML-like bodies for inline challenge pages (never false-positive on normal JSON payloads)
  const head = bodySnippet.slice(0, 4500);
  if (head.includes('<html') || head.includes('<!DOCTYPE') || head.includes('<title')) {
    for (const { pattern, reason } of WAF_PATTERNS) {
      if (pattern.test(head)) {
        return { blocked: true, reason, retryAfterMs };
      }
    }
  }

  return { blocked: false };
}

export function normalizeDomainKey(urlOrHost: string): string {
  try {
    const host = urlOrHost.includes('://') ? new URL(urlOrHost).hostname : urlOrHost;
    return host.toLowerCase().replace(/^www\./, '');
  } catch {
    return urlOrHost.toLowerCase().replace(/^www\./, '');
  }
}

export function normalizeQueryCacheKey(storeId: string, query: string): string {
  const cleanQuery = query.toLowerCase().replace(/\s+/g, ' ').trim();
  return `${storeId.toLowerCase()}::${cleanQuery}`;
}

export interface StaleCacheEntry<T> {
  value: T;
  fetchedAt: number;
  freshUntil: number;
  staleUntil: number;
}

export class StaleTtlCache<T> {
  private readonly store = new Map<string, StaleCacheEntry<T>>();
  private readonly freshTtlMs: number;
  private readonly staleTtlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(options: {
    freshTtlMs: number;
    staleTtlMs: number;
    maxEntries?: number;
    now?: () => number;
  }) {
    this.freshTtlMs = options.freshTtlMs;
    this.staleTtlMs = Math.max(options.freshTtlMs, options.staleTtlMs);
    this.maxEntries = options.maxEntries ?? 500;
    this.now = options.now ?? (() => Date.now());
  }

  getFresh(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    const t = this.now();
    if (t <= entry.freshUntil) return entry.value;
    if (t > entry.staleUntil) {
      this.store.delete(key);
    }
    return undefined;
  }

  getStale(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    const t = this.now();
    if (t <= entry.staleUntil) return entry.value;
    this.store.delete(key);
    return undefined;
  }

  getEntryAgeMs(key: string): number | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    return Math.max(0, this.now() - entry.fetchedAt);
  }

  set(key: string, value: T): void {
    const t = this.now();
    if (this.store.size >= this.maxEntries && !this.store.has(key)) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) this.store.delete(oldestKey);
    }
    this.store.set(key, {
      value,
      fetchedAt: t,
      freshUntil: t + this.freshTtlMs,
      staleUntil: t + this.staleTtlMs,
    });
  }

  size(): number {
    return this.store.size;
  }
}

interface DomainState {
  chain: Promise<void>;
  lastRequestEndedAt: number;
  requestTimestamps: number[];
  strikes: number;
  cooldownUntil: number;
  lastReason?: string;
}

export interface DomainGuardOptions {
  minIntervalMs?: number;
  jitterMs?: number;
  maxRequestsPerWindow?: number;
  windowMs?: number;
  cooldownStepsMs?: number[];
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

export interface DomainHealthSnapshot {
  domain: string;
  inCooldown: boolean;
  cooldownRemainingMs: number;
  strikes: number;
  recentRequests: number;
  lastReason?: string;
}

export class DomainProtectionManager {
  private readonly domains = new Map<string, DomainState>();
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private readonly minIntervalMs: number;
  private readonly jitterMs: number;
  private readonly maxRequestsPerWindow: number;
  private readonly windowMs: number;
  private readonly cooldownStepsMs: number[];
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;

  constructor(options: DomainGuardOptions = {}) {
    this.minIntervalMs = options.minIntervalMs ?? 450;
    this.jitterMs = options.jitterMs ?? 250;
    this.maxRequestsPerWindow = options.maxRequestsPerWindow ?? 14;
    this.windowMs = options.windowMs ?? 60_000;
    this.cooldownStepsMs = options.cooldownStepsMs ?? [
      5 * 60_000, // Strike 1: 5 min
      15 * 60_000, // Strike 2: 15 min
      30 * 60_000, // Strike 3+: 30 min
    ];
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.random = options.random ?? (() => Math.random());
  }

  private getState(domain: string): DomainState {
    const key = normalizeDomainKey(domain);
    let state = this.domains.get(key);
    if (!state) {
      state = {
        chain: Promise.resolve(),
        lastRequestEndedAt: 0,
        requestTimestamps: [],
        strikes: 0,
        cooldownUntil: 0,
      };
      this.domains.set(key, state);
    }
    return state;
  }

  private pruneWindow(state: DomainState, nowMs: number): void {
    const cutoff = nowMs - this.windowMs;
    while (state.requestTimestamps.length > 0 && state.requestTimestamps[0] < cutoff) {
      state.requestTimestamps.shift();
    }
  }

  isCoolingDown(domain: string): boolean {
    const state = this.getState(domain);
    return state.cooldownUntil > this.now();
  }

  canMakeRequest(domain: string): { allowed: boolean; reason?: string; retryAfterMs?: number } {
    const state = this.getState(domain);
    const nowMs = this.now();

    if (state.cooldownUntil > nowMs) {
      return {
        allowed: false,
        reason: state.lastReason || 'Domain cooling down after rate-limit signal',
        retryAfterMs: state.cooldownUntil - nowMs,
      };
    }

    this.pruneWindow(state, nowMs);
    if (state.requestTimestamps.length >= this.maxRequestsPerWindow) {
      const oldest = state.requestTimestamps[0];
      return {
        allowed: false,
        reason: 'Per-domain politeness rate budget reached',
        retryAfterMs: Math.max(1000, oldest + this.windowMs - nowMs),
      };
    }

    return { allowed: true };
  }

  recordSuccess(domain: string): void {
    const state = this.getState(domain);
    state.strikes = 0;
    state.cooldownUntil = 0;
    state.lastReason = undefined;
  }

  recordBlock(domain: string, reason: string, retryAfterMs?: number): number {
    const state = this.getState(domain);
    const nowMs = this.now();
    state.strikes += 1;
    const stepIdx = Math.min(state.strikes - 1, this.cooldownStepsMs.length - 1);
    const backoffMs = Math.max(this.cooldownStepsMs[stepIdx], retryAfterMs ?? 0);
    state.cooldownUntil = nowMs + backoffMs;
    state.lastReason = reason;
    return backoffMs;
  }

  /**
   * Serializes outbound HTTP requests per domain with polite spacing and budget checks.
   */
  async schedule<T>(domain: string, task: () => Promise<T>): Promise<T> {
    const state = this.getState(domain);

    let release!: () => void;
    const prevChain = state.chain;
    state.chain = new Promise<void>((resolve) => {
      release = resolve;
    });

    await prevChain;

    try {
      const check = this.canMakeRequest(domain);
      if (!check.allowed) {
        throw new DomainThrottledError(normalizeDomainKey(domain), check.reason || 'Rate limited', check.retryAfterMs || 60_000);
      }

      const nowMs = this.now();
      if (state.lastRequestEndedAt > 0) {
        const targetGap = this.minIntervalMs + Math.round(this.random() * this.jitterMs);
        const elapsed = nowMs - state.lastRequestEndedAt;
        if (elapsed < targetGap) {
          await this.sleep(targetGap - elapsed);
        }
      }

      // Re-check cooldown after waking from spacing delay
      const postSleepCheck = this.canMakeRequest(domain);
      if (!postSleepCheck.allowed) {
        throw new DomainThrottledError(
          normalizeDomainKey(domain),
          postSleepCheck.reason || 'Rate limited',
          postSleepCheck.retryAfterMs || 60_000
        );
      }

      state.requestTimestamps.push(this.now());
      return await task();
    } finally {
      state.lastRequestEndedAt = this.now();
      release();
    }
  }

  /**
   * Deduplicates concurrent identical async operations so multiple callers
   * share a single outbound request instead of multiplying traffic.
   */
  coalesce<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.inFlight.get(key) as Promise<T> | undefined;
    if (existing) return existing;

    const promise = fn().finally(() => {
      this.inFlight.delete(key);
    });
    this.inFlight.set(key, promise);
    return promise;
  }

  getSnapshot(domain: string): DomainHealthSnapshot {
    const key = normalizeDomainKey(domain);
    const state = this.getState(key);
    const nowMs = this.now();
    this.pruneWindow(state, nowMs);
    const remaining = Math.max(0, state.cooldownUntil - nowMs);
    return {
      domain: key,
      inCooldown: remaining > 0,
      cooldownRemainingMs: remaining,
      strikes: state.strikes,
      recentRequests: state.requestTimestamps.length,
      lastReason: state.lastReason,
    };
  }
}

export class DomainThrottledError extends Error {
  readonly domain: string;
  readonly retryAfterMs: number;

  constructor(domain: string, reason: string, retryAfterMs: number) {
    super(`${domain}: ${reason}`);
    this.name = 'DomainThrottledError';
    this.domain = domain;
    this.retryAfterMs = retryAfterMs;
  }
}
