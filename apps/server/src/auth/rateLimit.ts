import type { FastifyRequest } from 'fastify';

export interface RateCheckResult {
  allowed: boolean;
  retryAfterSec: number;
}

interface CounterBucket {
  count: number;
  resetAtMs: number;
}

const GENERAL_WINDOW_MS = 60_000;
const GENERAL_MAX_REQ = 300;
const AUTH_BURST_WINDOW_MS = 60_000;
const AUTH_BURST_MAX_REQ = 30;
const LOCKOUT_WINDOW_MS = 15 * 60_000;
const MAX_IP_FAILURES = 10;
const MAX_USER_FAILURES = 5;

export function isLoopbackAddress(addr: string | undefined): boolean {
  if (!addr) return false;
  const normalized = addr.trim().toLowerCase();
  return (
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized === '::ffff:127.0.0.1' ||
    normalized.startsWith('127.') ||
    normalized.startsWith('::ffff:127.')
  );
}

function sanitizeHeaderIp(raw: string | string[] | undefined): string | null {
  if (!raw) return null;
  const first = Array.isArray(raw) ? raw[0] : raw;
  const candidate = first.split(',')[0]?.trim();
  if (!candidate || candidate.length > 64 || /[\r\n\s]/.test(candidate)) {
    return null;
  }
  return candidate;
}

export function resolveClientIp(request: FastifyRequest): string {
  const socketRemote = request.raw.socket?.remoteAddress ?? request.ip ?? '127.0.0.1';
  if (isLoopbackAddress(socketRemote)) {
    const cfIp = sanitizeHeaderIp(request.headers['cf-connecting-ip']);
    if (cfIp) return cfIp;

    const xffIp = sanitizeHeaderIp(request.headers['x-forwarded-for']);
    if (xffIp) return xffIp;
  }
  return socketRemote;
}

export class RateLimiter {
  private readonly generalBuckets = new Map<string, CounterBucket>();
  private readonly authBurstBuckets = new Map<string, CounterBucket>();
  private readonly ipFailureBuckets = new Map<string, CounterBucket>();
  private readonly userFailureBuckets = new Map<string, CounterBucket>();

  private checkBucket(
    map: Map<string, CounterBucket>,
    key: string,
    maxCount: number,
    windowMs: number,
    increment: boolean,
    nowMs = Date.now(),
  ): RateCheckResult {
    let bucket = map.get(key);
    if (!bucket || bucket.resetAtMs <= nowMs) {
      bucket = { count: 0, resetAtMs: nowMs + windowMs };
      map.set(key, bucket);
    }
    if (bucket.count >= maxCount) {
      const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAtMs - nowMs) / 1000));
      return { allowed: false, retryAfterSec };
    }
    if (increment) {
      bucket.count += 1;
    }
    this.pruneIfLarge(map, nowMs);
    return { allowed: true, retryAfterSec: 0 };
  }

  private pruneIfLarge(map: Map<string, CounterBucket>, nowMs: number): void {
    if (map.size < 2000) return;
    for (const [key, bucket] of map.entries()) {
      if (bucket.resetAtMs <= nowMs) {
        map.delete(key);
      }
    }
  }

  checkGeneral(ip: string, nowMs = Date.now()): RateCheckResult {
    return this.checkBucket(this.generalBuckets, ip, GENERAL_MAX_REQ, GENERAL_WINDOW_MS, true, nowMs);
  }

  checkAuthBurst(ip: string, nowMs = Date.now()): RateCheckResult {
    return this.checkBucket(this.authBurstBuckets, ip, AUTH_BURST_MAX_REQ, AUTH_BURST_WINDOW_MS, true, nowMs);
  }

  checkLoginLockout(ip: string, username: string, nowMs = Date.now()): RateCheckResult {
    const ipCheck = this.checkBucket(this.ipFailureBuckets, ip, MAX_IP_FAILURES, LOCKOUT_WINDOW_MS, false, nowMs);
    if (!ipCheck.allowed) return ipCheck;

    const userKey = `${ip}:${username.toLowerCase()}`;
    return this.checkBucket(this.userFailureBuckets, userKey, MAX_USER_FAILURES, LOCKOUT_WINDOW_MS, false, nowMs);
  }

  recordLoginFailure(ip: string, username: string, nowMs = Date.now()): void {
    this.checkBucket(this.ipFailureBuckets, ip, MAX_IP_FAILURES + 1000, LOCKOUT_WINDOW_MS, true, nowMs);
    const userKey = `${ip}:${username.toLowerCase()}`;
    this.checkBucket(this.userFailureBuckets, userKey, MAX_USER_FAILURES + 1000, LOCKOUT_WINDOW_MS, true, nowMs);
  }

  resetLoginFailures(ip: string, username: string): void {
    this.userFailureBuckets.delete(`${ip}:${username.toLowerCase()}`);
    this.ipFailureBuckets.delete(ip);
  }
}
