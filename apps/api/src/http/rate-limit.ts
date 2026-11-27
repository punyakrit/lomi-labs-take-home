import rateLimit, { type FastifyRateLimitStore } from '@fastify/rate-limit';
import type { FastifyInstance, RouteShorthandOptions } from 'fastify';

import { problems } from './problem.ts';

/**
 * Per-IP rate limits for a public demo: uploads (which spend LLM calls) and reviews (which add
 * rows). Counters are kept in this process's memory on purpose: Redis holds only jobs (invariant
 * 1), and one API instance serves the demo. A restart resets them, which is acceptable here.
 *
 * The client address is `request.ip`: the socket address, or with `trustedProxies` the
 * right-most X-Forwarded-For entry that is not a trusted proxy (ADR 0020).
 */

export interface RateLimit {
  readonly max: number;
  readonly windowMs: number;
}

export interface RateLimits {
  /** POST /documents, POST /documents/:id/versions, POST /documents/:id/retry, together. */
  readonly uploads: RateLimit | null;
  /** POST /values/:id/review. */
  readonly reviews: RateLimit | null;
}

type Group = keyof RateLimits;

const WHAT: Readonly<Record<Group, string>> = {
  uploads: 'uploads or retries',
  reviews: 'reviews',
};

/** "1 hour", "10 minutes", "30 seconds": for messages people read. */
export function describeWindow(ms: number): string {
  const units = [
    { ms: 86_400_000, one: 'day', many: 'days' },
    { ms: 3_600_000, one: 'hour', many: 'hours' },
    { ms: 60_000, one: 'minute', many: 'minutes' },
    { ms: 1_000, one: 'second', many: 'seconds' },
  ];
  const unit = units.find((candidate) => ms >= candidate.ms && ms % candidate.ms === 0);
  if (unit === undefined) return `${String(ms)} ms`;
  const count = ms / unit.ms;
  return `${String(count)} ${count === 1 ? unit.one : unit.many}`;
}

/** Most client addresses tracked at once; the oldest window is dropped beyond it. */
const MAX_TRACKED_KEYS = 10_000;

/**
 * Fixed-window counters shared by every route. The plugin's own memory store keeps a separate
 * store per route, so a group (`groupId`, part of the key) would not share its budget across
 * routes; this store does, and stays bounded.
 */
class SharedWindowStore implements FastifyRateLimitStore {
  private readonly windows = new Map<string, { count: number; startedAt: number }>();

  incr(
    key: string,
    callback: (error: Error | null, result?: { current: number; ttl: number }) => void,
    timeWindow: number,
  ): void {
    const now = Date.now();
    const existing = this.windows.get(key);
    const window =
      existing === undefined || existing.startedAt + timeWindow <= now
        ? { count: 0, startedAt: now }
        : existing;
    window.count += 1;
    // Re-insert so Map order is least recently used first, then trim the oldest.
    this.windows.delete(key);
    this.windows.set(key, window);
    if (this.windows.size > MAX_TRACKED_KEYS) {
      const oldest = this.windows.keys().next();
      if (oldest.done !== true) this.windows.delete(oldest.value);
    }
    callback(null, { current: window.count, ttl: window.startedAt + timeWindow - now });
  }

  child(): FastifyRateLimitStore {
    return this;
  }
}

export async function registerRateLimiting(
  app: FastifyInstance,
  limits: RateLimits | undefined,
): Promise<void> {
  if (limits === undefined || (limits.uploads === null && limits.reviews === null)) return;
  // Only routes that opt in through their config are limited.
  await app.register(rateLimit, { global: false, store: SharedWindowStore });
}

/** Route options that put a route in a limited group, or nothing when the group is unlimited. */
export function limitedRoute(limits: RateLimits | undefined, group: Group): RouteShorthandOptions {
  const limit = limits?.[group] ?? null;
  if (limit === null) return {};
  return {
    config: {
      rateLimit: {
        max: limit.max,
        timeWindow: limit.windowMs,
        groupId: group,
        errorResponseBuilder: (_request, context) =>
          problems.rateLimited(
            `Too many requests: at most ${String(limit.max)} ${WHAT[group]} per ${describeWindow(limit.windowMs)} from one address. Try again in ${context.after}.`,
          ),
      },
    },
  };
}
