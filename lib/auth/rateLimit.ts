import { normalizeUsername } from './password.ts';

const DEFAULT_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_USER_LIMIT = 10;
const DEFAULT_IP_LIMIT = 30;
const DEFAULT_MAX_BUCKETS = 1000;

export type RateLimitResult =
  | { allowed: true }
  | { allowed: false; retryAfterSeconds: number };

export type LoginRateLimiterOptions = {
  now?: () => number;
  windowMs?: number;
  userWindowLimit?: number;
  ipWindowLimit?: number;
  maxBuckets?: number;
};

type Bucket = {
  hits: number[];
  lastSeenAt: number;
};

export type LoginRateLimiter = {
  check: (ip: string, username: string) => RateLimitResult;
  recordFailure: (ip: string, username: string) => void;
  clear: (ip: string, username: string) => void;
  size: () => number;
};

function cleanIp(ip: string): string {
  return ip.trim().toLowerCase() || 'unknown';
}

export function createLoginRateLimiter(options: LoginRateLimiterOptions = {}): LoginRateLimiter {
  const now = options.now ?? (() => Date.now());
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
  const userLimit = options.userWindowLimit ?? DEFAULT_USER_LIMIT;
  const ipLimit = options.ipWindowLimit ?? DEFAULT_IP_LIMIT;
  const maxBuckets = options.maxBuckets ?? DEFAULT_MAX_BUCKETS;

  const buckets = new Map<string, Bucket>();

  function pruneBucket(key: string, bucket: Bucket, cutoff: number): Bucket | null {
    const active = bucket.hits.filter((ts) => ts > cutoff);
    if (active.length === 0) {
      buckets.delete(key);
      return null;
    }
    bucket.hits = active;
    return bucket;
  }

  function pruneAll(cutoff: number): void {
    for (const [key, bucket] of buckets) {
      pruneBucket(key, bucket, cutoff);
    }
  }

  function evictIfNeeded(cutoff: number): void {
    if (buckets.size < maxBuckets) return;
    pruneAll(cutoff);
    while (buckets.size >= maxBuckets) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey === undefined) break;
      buckets.delete(oldestKey);
    }
  }

  function addHit(key: string, ts: number, cutoff: number): void {
    const existing = buckets.get(key);
    if (existing) {
      const active = existing.hits.filter((h) => h > cutoff);
      active.push(ts);
      buckets.delete(key);
      buckets.set(key, { hits: active, lastSeenAt: ts });
      return;
    }
    evictIfNeeded(cutoff);
    buckets.set(key, { hits: [ts], lastSeenAt: ts });
  }

  function bucketRetryAfter(key: string, limit: number, ts: number, cutoff: number): number {
    const existing = buckets.get(key);
    if (!existing) return 0;
    const pruned = pruneBucket(key, existing, cutoff);
    if (!pruned || pruned.hits.length < limit) return 0;
    const oldestRelevant = pruned.hits[pruned.hits.length - limit]!;
    return Math.max(1, Math.ceil((oldestRelevant + windowMs - ts) / 1000));
  }

  function keys(ip: string, username: string) {
    const safeIp = cleanIp(ip);
    const safeUser = normalizeUsername(username);
    return {
      ipKey: `ip:${safeIp}`,
      userKey: `user:${safeIp}:${safeUser}`,
    };
  }

  return {
    check(ip, username) {
      const ts = now();
      const cutoff = ts - windowMs;
      const { ipKey, userKey } = keys(ip, username);
      const retryAfter = Math.max(
        bucketRetryAfter(userKey, userLimit, ts, cutoff),
        bucketRetryAfter(ipKey, ipLimit, ts, cutoff),
      );
      return retryAfter > 0 ? { allowed: false, retryAfterSeconds: retryAfter } : { allowed: true };
    },
    recordFailure(ip, username) {
      const ts = now();
      const cutoff = ts - windowMs;
      const { ipKey, userKey } = keys(ip, username);
      addHit(userKey, ts, cutoff);
      addHit(ipKey, ts, cutoff);
    },
    clear(ip, username) {
      const { userKey } = keys(ip, username);
      buckets.delete(userKey);
    },
    size() {
      return buckets.size;
    },
  };
}

export const loginRateLimiter = createLoginRateLimiter();
