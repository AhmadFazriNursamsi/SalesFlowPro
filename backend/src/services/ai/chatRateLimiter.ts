import { Request } from 'express';

interface RateBucket {
  count: number;
  resetAt: number;
}

export interface RateLimitCheckResult {
  allowed: boolean;
  code?: 'CHAT_RATE_LIMITED';
  message?: string;
  retryAfterSeconds: number;
  limit: number;
  remaining: number;
  resetEpochSeconds: number;
  scope?: 'user' | 'tenant' | 'ip';
}

const TRUSTED_PROXIES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1', 'localhost']);

export class ChatRateLimiter {
  private static buckets = new Map<string, RateBucket>();
  private static cleanupInterval: NodeJS.Timeout | null = null;

  // Rate limit policies
  public static USER_WINDOW_MS = 60 * 1000; // 1 minute
  public static USER_LIMIT = 20; // 20 requests per minute

  public static TENANT_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
  public static TENANT_LIMIT = 120; // 120 requests per 5 minutes

  public static IP_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
  public static IP_LIMIT = 120; // 120 requests per 5 minutes

  static {
    // Background pruner for expired records every 60 seconds
    if (!this.cleanupInterval) {
      this.cleanupInterval = setInterval(() => {
        const now = Date.now();
        for (const [k, v] of this.buckets.entries()) {
          if (now > v.resetAt) {
            this.buckets.delete(k);
          }
        }
      }, 60 * 1000);
      if (this.cleanupInterval.unref) {
        this.cleanupInterval.unref();
      }
    }
  }

  /**
   * Reset all in-memory rate limit buckets (used for testing and test isolation)
   */
  public static reset() {
    this.buckets.clear();
  }

  /**
   * Extract trusted client IP, rejecting spoofed headers from untrusted sources
   */
  public static extractClientIp(req: Request, tenantId?: string, userId?: string): string {
    const directIp = (req.socket?.remoteAddress || req.ip || '127.0.0.1').replace(/^::ffff:/, '');
    const isDirectTrusted = TRUSTED_PROXIES.has(directIp) || directIp.startsWith('10.') || directIp.startsWith('192.168.');

    let clientIp = directIp;
    const xForwardedFor = req.headers['x-forwarded-for'];

    if (isDirectTrusted && xForwardedFor) {
      const headerVal = Array.isArray(xForwardedFor) ? xForwardedFor[0] : xForwardedFor;
      const candidates = headerVal.split(',').map(s => s.trim());
      if (candidates.length > 0) {
        const firstCandidate = candidates[0];
        // Validate IPv4 or IPv6 format
        const ipv4Regex = /^(?:[0-9]{1,3}\.){3}[0-9]{1,3}$/;
        const ipv6Regex = /^[0-9a-fA-F:]+$/;
        if (ipv4Regex.test(firstCandidate) || ipv6Regex.test(firstCandidate)) {
          clientIp = firstCandidate.replace(/^::ffff:/, '');
        }
      }
    }

    // In local development or reverse proxy on loopback, partition by tenant+user
    // so multiple local testers or test runners do not lock each other out
    if (TRUSTED_PROXIES.has(clientIp) && tenantId && userId) {
      return `${clientIp}:${tenantId}:${userId}`;
    }

    return clientIp;
  }

  /**
   * Evaluates rate limits across User, Tenant, and IP layers.
   * Atomically increments counters only if ALL layers allow the request.
   */
  public static check(tenantId: string, userId: string, req: Request): RateLimitCheckResult {
    const now = Date.now();
    const clientIp = this.extractClientIp(req, tenantId, userId);

    const userKey = `user:${tenantId}:${userId}`;
    const tenantKey = `tenant:${tenantId}`;
    const ipKey = `ip:${clientIp}`;

    const userBucket = this.buckets.get(userKey);
    const tenantBucket = this.buckets.get(tenantKey);
    const ipBucket = this.buckets.get(ipKey);

    // 1. Check User Layer
    if (userBucket && now <= userBucket.resetAt && userBucket.count >= this.USER_LIMIT) {
      const retryAfterSeconds = Math.max(1, Math.ceil((userBucket.resetAt - now) / 1000));
      return {
        allowed: false,
        code: 'CHAT_RATE_LIMITED',
        message: 'Terlalu banyak permintaan chat dari akun Anda. Silakan tunggu sebentar sebelum mencoba lagi.',
        retryAfterSeconds,
        limit: this.USER_LIMIT,
        remaining: 0,
        resetEpochSeconds: Math.ceil(userBucket.resetAt / 1000),
        scope: 'user'
      };
    }

    // 2. Check Tenant Layer
    if (tenantBucket && now <= tenantBucket.resetAt && tenantBucket.count >= this.TENANT_LIMIT) {
      const retryAfterSeconds = Math.max(1, Math.ceil((tenantBucket.resetAt - now) / 1000));
      return {
        allowed: false,
        code: 'CHAT_RATE_LIMITED',
        message: 'Batas frekuensi chat organisasi (tenant) Anda telah tercapai. Silakan tunggu beberapa saat.',
        retryAfterSeconds,
        limit: this.TENANT_LIMIT,
        remaining: 0,
        resetEpochSeconds: Math.ceil(tenantBucket.resetAt / 1000),
        scope: 'tenant'
      };
    }

    // 3. Check IP Layer
    if (ipBucket && now <= ipBucket.resetAt && ipBucket.count >= this.IP_LIMIT) {
      const retryAfterSeconds = Math.max(1, Math.ceil((ipBucket.resetAt - now) / 1000));
      return {
        allowed: false,
        code: 'CHAT_RATE_LIMITED',
        message: 'Terlalu banyak permintaan chat dari alamat IP ini. Silakan tunggu beberapa saat.',
        retryAfterSeconds,
        limit: this.IP_LIMIT,
        remaining: 0,
        resetEpochSeconds: Math.ceil(ipBucket.resetAt / 1000),
        scope: 'ip'
      };
    }

    // All layers passed: increment atomically
    const nextUserCount = (!userBucket || now > userBucket.resetAt) ? 1 : userBucket.count + 1;
    const userResetAt = (!userBucket || now > userBucket.resetAt) ? now + this.USER_WINDOW_MS : userBucket.resetAt;
    this.buckets.set(userKey, { count: nextUserCount, resetAt: userResetAt });

    const nextTenantCount = (!tenantBucket || now > tenantBucket.resetAt) ? 1 : tenantBucket.count + 1;
    const tenantResetAt = (!tenantBucket || now > tenantBucket.resetAt) ? now + this.TENANT_WINDOW_MS : tenantBucket.resetAt;
    this.buckets.set(tenantKey, { count: nextTenantCount, resetAt: tenantResetAt });

    const nextIpCount = (!ipBucket || now > ipBucket.resetAt) ? 1 : ipBucket.count + 1;
    const ipResetAt = (!ipBucket || now > ipBucket.resetAt) ? now + this.IP_WINDOW_MS : ipBucket.resetAt;
    this.buckets.set(ipKey, { count: nextIpCount, resetAt: ipResetAt });

    return {
      allowed: true,
      retryAfterSeconds: 0,
      limit: this.USER_LIMIT,
      remaining: Math.max(0, this.USER_LIMIT - nextUserCount),
      resetEpochSeconds: Math.ceil(userResetAt / 1000),
      scope: 'user'
    };
  }
}
