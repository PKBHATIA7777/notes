// ============================================================
// src/lib/ratelimit.ts
// Upstash Redis rate-limiter wrapper.
// Every API route calls rateLimit() first, before any DB work.
// ============================================================

import { Redis } from '@upstash/redis';

let _redis: Redis | null = null;

function getRedis(): Redis {
  if (_redis) return _redis;

  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;

  if (!url || !token) {
    throw new Error('Missing UPSTASH_REDIS_REST_URL or UPSTASH_REDIS_REST_TOKEN');
  }

  _redis = new Redis({ url, token });
  return _redis;
}

interface RateLimitConfig {
  /** Max number of requests allowed in the window */
  requests: number;
  /** Window size in seconds */
  windowSecs: number;
}

interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAfterSecs: number;
}

/**
 * Sliding-window rate limiter using Upstash Redis.
 *
 * @param key   - Unique key for this limit bucket (e.g. `create:ip:1.2.3.4`)
 * @param cfg   - { requests, windowSecs }
 */
export async function rateLimit(key: string, cfg: RateLimitConfig): Promise<RateLimitResult> {
  const redis = getRedis();
  const now = Date.now();
  const windowStart = now - cfg.windowSecs * 1000;
  const redisKey = `rl:${key}`;

  // Sliding window: store timestamps of requests in a sorted set
  const pipeline = redis.pipeline();
  pipeline.zremrangebyscore(redisKey, 0, windowStart);         // remove old entries
  pipeline.zadd(redisKey, { score: now, member: `${now}-${Math.random()}` }); // add this request
  pipeline.zcard(redisKey);                                     // count in window
  pipeline.expire(redisKey, cfg.windowSecs + 1);                // auto-expire key

  const results = await pipeline.exec();
  const count = (results[2] as number) ?? 0;

  const allowed = count <= cfg.requests;
  return {
    allowed,
    remaining: Math.max(0, cfg.requests - count),
    resetAfterSecs: cfg.windowSecs,
  };
}

/**
 * Returns true if the given bucket has exceeded `threshold` events in `windowSecs`
 * (used to trigger invisible Cloudflare Turnstile only on automated bursts).
 */
export async function checkBurst(
  key: string,
  threshold: number,
  windowSecs = 60,
): Promise<boolean> {
  const res = await rateLimit(key, { requests: threshold, windowSecs });
  return !res.allowed;
}

// ---- Pre-built limit configs (matches limits.ts) -----------

export const LIMITS_RL = {
  createNote:     { requests: 10,  windowSecs: 60 },
  saveNote:       { requests: 60,  windowSecs: 60 },
  readNote:       { requests: 120, windowSecs: 60 },
  deleteNote:     { requests: 20,  windowSecs: 60 },
  listNotes:      { requests: 30,  windowSecs: 60 },
  shareNote:      { requests: 10,  windowSecs: 60 },
  verifyOwner:    { requests: 20,  windowSecs: 60 },
  reportAbuse:    { requests: 5,   windowSecs: 60 },
  realtimeTicket: { requests: 30,  windowSecs: 60 },
  versions:       { requests: 30,  windowSecs: 60 },
  uploadImage:    { requests: 20,  windowSecs: 60 },
  readImage:      { requests: 120, windowSecs: 60 },
  deleteImage:    { requests: 30,  windowSecs: 60 },
  accountAction:  { requests: 30,  windowSecs: 60 },
} as const;
