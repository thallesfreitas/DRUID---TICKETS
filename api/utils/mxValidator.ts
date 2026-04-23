/**
 * Valida se o domínio do e-mail tem registro MX.
 * Cache em memória (TTL 24h) pra evitar resolver DNS repetido.
 *
 * Falha = rejeita (domínio sem MX não recebe e-mail).
 * Erro de rede = aceita (fail-open pra não bloquear usuário legítimo
 *                em caso de DNS do servidor estar com problema).
 */

import { promises as dns } from 'dns';

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const DNS_TIMEOUT_MS = 3000;

interface CacheEntry {
  valid: boolean;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry>();

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error('DNS timeout')), ms)
    ),
  ]);
}

export async function hasMxRecord(domain: string): Promise<boolean> {
  const normalized = domain.trim().toLowerCase();
  if (!normalized) return false;

  const now = Date.now();
  const cached = cache.get(normalized);
  if (cached && cached.expiresAt > now) {
    return cached.valid;
  }

  try {
    const records = await withTimeout(dns.resolveMx(normalized), DNS_TIMEOUT_MS);
    const valid = Array.isArray(records) && records.length > 0;
    cache.set(normalized, { valid, expiresAt: now + CACHE_TTL_MS });
    return valid;
  } catch (err: any) {
    // ENOTFOUND / ENODATA = domínio não tem MX → rejeita e cacheia como inválido.
    if (err?.code === 'ENOTFOUND' || err?.code === 'ENODATA') {
      cache.set(normalized, { valid: false, expiresAt: now + CACHE_TTL_MS });
      return false;
    }
    // Timeout ou outro erro de rede: fail-open, não cacheia.
    console.warn('[mxValidator] dns error, allowing:', { domain: normalized, code: err?.code });
    return true;
  }
}

export async function isEmailDomainValid(email: string): Promise<boolean> {
  const domain = email.trim().toLowerCase().split('@')[1];
  if (!domain) return false;
  return hasMxRecord(domain);
}
