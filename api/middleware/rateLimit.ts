/**
 * Rate limit em memória — janela fixa por chave (IP ou e-mail).
 *
 * Simples, sem dependências externas. Para múltiplos workers/servers,
 * substituir por Redis (mantendo a mesma interface).
 */

import { Request, Response, NextFunction } from 'express';
import { AppError } from '../types/index.js';
import { HTTP_STATUS } from '../constants/api.js';

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();

// Limpeza periódica para evitar vazamento de memória
const CLEANUP_INTERVAL_MS = 5 * 60 * 1000;
setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}, CLEANUP_INTERVAL_MS).unref?.();

export interface RateLimitOptions {
  /** Janela em segundos */
  windowSec: number;
  /** Máximo de requests na janela */
  max: number;
  /** Prefixo para distinguir diferentes limiters para a mesma chave */
  keyPrefix: string;
  /** Extrai a chave da requisição (ex.: IP, e-mail do body). Default: IP. */
  keyGenerator?: (req: Request) => string | undefined;
  /** Mensagem customizada ao bloquear */
  message?: string;
}

function defaultIpKey(req: Request): string {
  const raw =
    req.ip ||
    (req.headers['x-forwarded-for'] as string | undefined) ||
    (req.headers['x-real-ip'] as string | undefined) ||
    'unknown';
  return String(raw).split(',')[0]?.trim() || 'unknown';
}

export function rateLimit(opts: RateLimitOptions) {
  const { windowSec, max, keyPrefix, keyGenerator, message } = opts;
  const windowMs = windowSec * 1000;

  return function rateLimitMiddleware(req: Request, _res: Response, next: NextFunction): void {
    const rawKey = keyGenerator ? keyGenerator(req) : defaultIpKey(req);
    if (!rawKey) {
      next();
      return;
    }
    const key = `${keyPrefix}:${rawKey.toLowerCase()}`;
    const now = Date.now();
    const bucket = buckets.get(key);

    if (!bucket || bucket.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }

    if (bucket.count >= max) {
      const retrySec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      const err = new AppError(
        message || `Muitas requisições. Tente novamente em ${retrySec} segundos.`,
        HTTP_STATUS.RATE_LIMIT,
        'rate_limited'
      );
      next(err);
      return;
    }

    bucket.count += 1;
    next();
  };
}

export const emailKeyGenerator = (field: string = 'email') => (req: Request): string | undefined => {
  const email = (req.body?.[field] as string | undefined)?.trim().toLowerCase();
  return email && email.length > 0 ? email : undefined;
};
