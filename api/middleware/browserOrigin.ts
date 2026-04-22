import { Request, Response, NextFunction } from 'express';
import { AppError } from '../types/index.js';
import { HTTP_STATUS } from '../constants/api.js';

function getAllowedOrigins(): string[] {
  const configured = (process.env.ALLOWED_PUBLIC_ORIGINS || process.env.PUBLIC_BASE_URL || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);

  if (process.env.NODE_ENV !== 'production') {
    return Array.from(new Set([...configured, 'http://localhost:3000', 'http://127.0.0.1:3000']));
  }

  return configured;
}

export function requireBrowserOrigin(req: Request, _res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (method !== 'POST' && method !== 'PUT' && method !== 'PATCH' && method !== 'DELETE') {
    next();
    return;
  }

  const allowedOrigins = getAllowedOrigins();
  const origin = String(req.headers.origin || '').trim();
  const referer = String(req.headers.referer || '').trim();
  const fetchSite = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();

  if (allowedOrigins.length === 0 && process.env.NODE_ENV === 'production') {
    next(new AppError('Origens públicas não configuradas.', HTTP_STATUS.INTERNAL_ERROR, 'origin_not_configured'));
    return;
  }

  const hasAllowedOrigin = !!origin && allowedOrigins.includes(origin);
  const hasAllowedReferer = !!referer && allowedOrigins.some((allowed) => referer.startsWith(`${allowed}/`) || referer === allowed);
  const hasBrowserFetchMetadata = fetchSite === 'same-origin' || fetchSite === 'same-site' || fetchSite === 'none';

  if (!(hasAllowedOrigin || hasAllowedReferer) || !hasBrowserFetchMetadata) {
    next(new AppError('Acesso não autorizado.', HTTP_STATUS.FORBIDDEN, 'forbidden_origin'));
    return;
  }

  next();
}
