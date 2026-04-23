/**
 * Public Routes - Endpoints acessíveis publicamente
 */

import { Router } from 'express';
import { CodeService } from '../services/codeService.js';
import { SettingsService } from '../services/settingsService.js';
import { StatsService } from '../services/statsService.js';
import { BruteForceService } from '../services/bruteForceService.js';
import { RedeemService } from '../services/redeemService.js';
import { RedeemSchema, RequestVerificationSchema, RedeemInfluencerSchema } from '../validators/index.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { AppError } from '../types/index.js';
import { HTTP_STATUS, ERROR_CODES } from '../constants/api.js';
import { ERROR_MESSAGES } from '../constants/messages.js';
import { verifyRecaptcha } from '../services/recaptchaService.js';
import { requireBrowserOrigin } from '../middleware/browserOrigin.js';
import { rateLimit, emailKeyGenerator } from '../middleware/rateLimit.js';

export function createPublicRoutes(
  codeService: CodeService,
  settingsService: SettingsService,
  statsService: StatsService,
  bruteForceService: BruteForceService,
  redeemService: RedeemService
): Router {
  const router = Router();

  /**
   * GET /api/health - Health check
   */
  router.get('/health', (req, res) => {
    res.json({
      status: 'ok',
      time: new Date().toISOString(),
      db_connected: true,
    });
  });

  /**
   * GET /api/settings - Obter configurações
   */
  router.get(
    '/settings',
    asyncHandler(async (req, res) => {
      const settings = await settingsService.getAll();
      res.json(settings);
    })
  );

  /**
   * POST /api/redeem - Resgatar código
   */
  router.post(
    '/redeem',
    requireBrowserOrigin,
    rateLimit({ keyPrefix: 'redeem:ip', windowSec: 60, max: 10 }),
    asyncHandler(async (req, res) => {
      const { code, captchaToken } = RedeemSchema.parse(req.body);
      const ip = extractIp(req);

      const block = await bruteForceService.isBlocked(ip);
      if (block.blocked) {
        throw new AppError(
          `Muitas tentativas. Tente novamente em ${block.minutesRemaining} minutos.`,
          HTTP_STATUS.RATE_LIMIT,
          'ip_blocked'
        );
      }

      const captchaOk = await verifyRecaptcha(captchaToken, ip);
      if (!captchaOk) {
        await bruteForceService.recordFailedAttempt(ip);
        throw new AppError(
          ERROR_MESSAGES.CAPTCHA_REQUIRED,
          HTTP_STATUS.BAD_REQUEST,
          ERROR_CODES.CAPTCHA_REQUIRED
        );
      }

      const result = await redeemService.redeem(code, ip);
      res.json(result);
    })
  );

  /**
   * POST /api/request-verification - Solicita OTP por e-mail
   */
  router.post(
    '/request-verification',
    requireBrowserOrigin,
    rateLimit({ keyPrefix: 'req-verif:ip:min', windowSec: 60, max: 2 }),
    rateLimit({ keyPrefix: 'req-verif:ip:hour', windowSec: 3600, max: 5 }),
    rateLimit({
      keyPrefix: 'req-verif:email',
      windowSec: 3600,
      max: 3,
      keyGenerator: emailKeyGenerator('email'),
      message: 'Muitas solicitações para este e-mail. Tente novamente mais tarde.',
    }),
    asyncHandler(async (req, res) => {
      const { promoCode, email, captchaToken } = RequestVerificationSchema.parse(req.body);
      const ip = extractIp(req);

      const block = await bruteForceService.isBlocked(ip);
      if (block.blocked) {
        throw new AppError(
          `Muitas tentativas. Tente novamente em ${block.minutesRemaining} minutos.`,
          HTTP_STATUS.RATE_LIMIT,
          'ip_blocked'
        );
      }

      const captchaOk = await verifyRecaptcha(captchaToken, ip);
      if (!captchaOk) {
        await bruteForceService.recordFailedAttempt(ip);
        throw new AppError(
          ERROR_MESSAGES.CAPTCHA_REQUIRED,
          HTTP_STATUS.BAD_REQUEST,
          ERROR_CODES.CAPTCHA_REQUIRED
        );
      }

      // Conta toda tentativa no bucket de brute force (não só falhas de captcha).
      // Impede abuso por e-mails rotacionados do mesmo IP mesmo com captchas válidos.
      await bruteForceService.recordFailedAttempt(ip);

      const result = await redeemService.requestVerification(promoCode, email);
      res.json(result);
    })
  );

  /**
   * POST /api/redeem-influencer - Valida OTP e entrega prêmio aleatório
   */
  router.post(
    '/redeem-influencer',
    requireBrowserOrigin,
    rateLimit({ keyPrefix: 'redeem-inf:ip:min', windowSec: 60, max: 3 }),
    rateLimit({ keyPrefix: 'redeem-inf:ip:hour', windowSec: 3600, max: 5 }),
    rateLimit({
      keyPrefix: 'redeem-inf:email',
      windowSec: 3600,
      max: 10,
      keyGenerator: emailKeyGenerator('email'),
      message: 'Muitas tentativas para este e-mail. Tente novamente mais tarde.',
    }),
    asyncHandler(async (req, res) => {
      const { email, verificationCode, captchaToken } = RedeemInfluencerSchema.parse(req.body);
      const ip = extractIp(req);

      const block = await bruteForceService.isBlocked(ip);
      if (block.blocked) {
        throw new AppError(
          `Muitas tentativas. Tente novamente em ${block.minutesRemaining} minutos.`,
          HTTP_STATUS.RATE_LIMIT,
          'ip_blocked'
        );
      }

      const captchaOk = await verifyRecaptcha(captchaToken, ip);
      if (!captchaOk) {
        await bruteForceService.recordFailedAttempt(ip);
        throw new AppError(
          ERROR_MESSAGES.CAPTCHA_REQUIRED,
          HTTP_STATUS.BAD_REQUEST,
          ERROR_CODES.CAPTCHA_REQUIRED
        );
      }

      const result = await redeemService.redeemInfluencer(email, verificationCode, ip);
      // Resgate concluído com sucesso — limpa contador.
      await bruteForceService.clearAttempts(ip);
      res.json(result);
    })
  );

  return router;
}

/**
 * Extrai IP do cliente (considera proxy e x-forwarded-for).
 * Prefere IPv4 quando houver (inclui IPv4-mapped IPv6 como ::ffff:x.y.z.w).
 * Se o cliente for só IPv6, retorna o IPv6.
 */
function extractIp(req: import('express').Request): string {
  const raw =
    req.ip ||
    (req.headers['x-forwarded-for'] as string | undefined) ||
    (req.headers['x-real-ip'] as string | undefined) ||
    'unknown';
  const candidates = String(raw).split(',').map((s) => s.trim());
  for (const candidate of candidates) {
    const ipv4 = toIPv4IfPossible(candidate);
    if (ipv4) return ipv4;
  }
  return candidates[0] || 'unknown';
}

const IPv4_REGEX = /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;
const IPv4_MAPPED_REGEX = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i;

function toIPv4IfPossible(ip: string): string | null {
  if (IPv4_REGEX.test(ip)) return ip;
  const mapped = ip.match(IPv4_MAPPED_REGEX);
  if (mapped) return mapped[1];
  return null;
}
