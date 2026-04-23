/**
 * Admin Routes - Endpoints administrativos
 */

import { Router } from 'express';
import { CodeService } from '../services/codeService.js';
import { SettingsService } from '../services/settingsService.js';
import { StatsService } from '../services/statsService.js';
import { ImportService } from '../services/importService.js';
import { AdminAuthService } from '../services/adminAuthService.js';
import { EmailService } from '../services/emailService.js';
import { BruteForceService } from '../services/bruteForceService.js';
import { EmailRedemptionService } from '../services/emailRedemptionService.js';
import { CsvUploadSchema, SettingsSchema, AdminRequestCodeSchema, AdminVerifyCodeSchema } from '../validators/index.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { adminAuth, signAdminToken } from '../middleware/adminAuth.js';
import { AppError, SettingsData } from '../types/index.js';
import { HTTP_STATUS, API_DEFAULTS } from '../constants/api.js';
import { requireBrowserOrigin } from '../middleware/browserOrigin.js';
import { rateLimit, emailKeyGenerator } from '../middleware/rateLimit.js';
import { verifyRecaptcha } from '../services/recaptchaService.js';
import { ERROR_MESSAGES } from '../constants/messages.js';
import { ERROR_CODES } from '../constants/api.js';

function extractIp(req: import('express').Request): string {
  const raw =
    req.ip ||
    (req.headers['x-forwarded-for'] as string | undefined) ||
    (req.headers['x-real-ip'] as string | undefined) ||
    'unknown';
  return String(raw).split(',')[0]?.trim() || 'unknown';
}
function toCsvCell(value: unknown): string {
  const raw = value == null ? '' : String(value);
  const escaped = raw.replace(/"/g, '""');
  return /[",\r\n]/.test(escaped) ? `"${escaped}"` : escaped;
}

export function createAdminRoutes(
  codeService: CodeService,
  settingsService: SettingsService,
  statsService: StatsService,
  importService: ImportService,
  adminAuthService: AdminAuthService,
  emailService: EmailService,
  bruteForceService: BruteForceService,
  emailRedemptionService: EmailRedemptionService
): Router {
  const router = Router();

  /**
   * POST /api/admin/request-code - Solicita código de login por e-mail
   */
  router.post(
    '/request-code',
    requireBrowserOrigin,
    rateLimit({ keyPrefix: 'admin-req-code:ip', windowSec: 60, max: 10 }),
    rateLimit({
      keyPrefix: 'admin-req-code:email',
      windowSec: 3600,
      max: 3,
      keyGenerator: emailKeyGenerator('email'),
      message: 'Muitas solicitações para este e-mail. Tente novamente mais tarde.',
    }),
    asyncHandler(async (req, res) => {
      const { email, captchaToken } = AdminRequestCodeSchema.parse(req.body);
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

      // Hard cap persistido no banco (defense-in-depth além do rate limit em memória).
      const recent = await adminAuthService.countRecentCodes(email, 60);
      if (recent >= 3) {
        res.json({ message: 'Se o e-mail estiver cadastrado, você receberá um código em instantes.' });
        return;
      }

      const admin = await adminAuthService.findByEmail(email);
      if (!admin) {
        res.json({ message: 'Se o e-mail estiver cadastrado, você receberá um código em instantes.' });
        return;
      }
      const { code } = await adminAuthService.createLoginCode(email);
      await emailService.sendLoginCode(email, code);
      res.json({ message: 'Se o e-mail estiver cadastrado, você receberá um código em instantes.' });
    })
  );

  /**
   * POST /api/admin/verify-code - Valida código e retorna token
   */
  router.post(
    '/verify-code',
    requireBrowserOrigin,
    rateLimit({ keyPrefix: 'admin-verify-code:ip', windowSec: 60, max: 10 }),
    rateLimit({
      keyPrefix: 'admin-verify-code:email',
      windowSec: 900,
      max: 10,
      keyGenerator: emailKeyGenerator('email'),
      message: 'Muitas tentativas para este e-mail. Tente novamente mais tarde.',
    }),
    asyncHandler(async (req, res) => {
      const { email, code } = AdminVerifyCodeSchema.parse(req.body);
      const ip = extractIp(req);

      const row = await adminAuthService.findValidCode(email, code);
      if (!row) {
        await bruteForceService.recordFailedAttempt(ip);
        throw new AppError('Código inválido ou expirado.', HTTP_STATUS.UNAUTHORIZED, 'invalid_code');
      }
      await adminAuthService.deleteCode(row.id);
      const admin = await adminAuthService.findByEmail(email);
      if (!admin) {
        throw new AppError('Usuário não encontrado.', HTTP_STATUS.UNAUTHORIZED, 'invalid_credentials');
      }
      await bruteForceService.clearAttempts(ip);
      const token = signAdminToken(admin.id, admin.email);
      res.json({ success: true, token });
    })
  );

  router.use(adminAuth);

  /**
   * GET /api/admin/stats - Estatísticas protegidas (antes público em /api/stats)
   */
  router.get(
    '/stats',
    requireBrowserOrigin,
    asyncHandler(async (_req, res) => {
      const stats = await statsService.getStats();
      res.json(stats);
    })
  );

  /**
   * POST /api/admin/clear-brute-force - Limpa bloqueios de força bruta (por IP ou todos)
   * Body opcional: { ip?: string }. Se ip informado, desbloqueia só esse IP; senão limpa todos.
   */
  router.post(
    '/clear-brute-force',
    requireBrowserOrigin,
    asyncHandler(async (req, res) => {
      const ip = (req.body?.ip as string)?.trim();
      if (ip) {
        await bruteForceService.clearAttempts(ip);
        res.json({ success: true, message: `Bloqueio do IP ${ip} removido.` });
      } else {
        await bruteForceService.clearAllAttempts();
        res.json({ success: true, message: 'Todos os bloqueios de força bruta foram removidos.' });
      }
    })
  );

  /**
   * GET /api/admin/codes - Listar códigos com paginação
   */
  router.get(
    '/codes',
    requireBrowserOrigin,
    asyncHandler(async (req, res) => {
      const page = parseInt(req.query.page as string) || 1;
      const search = req.query.search as string;
      const statusQuery = (req.query.status as string | undefined)?.toLowerCase();
      const status = statusQuery === 'used' || statusQuery === 'available' ? statusQuery : undefined;

      const result = await codeService.getAll(page, search, status);
      res.json(result);
    })
  );

  /**
   * GET /api/admin/email-redemptions - Resgates por e-mail (OTP / influencer)
   */
  router.get(
    '/email-redemptions',
    requireBrowserOrigin,
    asyncHandler(async (req, res) => {
      const page = parseInt(req.query.page as string, 10) || 1;
      const search = (req.query.search as string | undefined)?.trim();
      const result = await emailRedemptionService.getPaginated(page, search);
      res.json(result);
    })
  );

  /**
   * POST /api/admin/settings - Atualizar configurações
   */
  router.post(
    '/settings',
    requireBrowserOrigin,
    asyncHandler(async (req, res) => {
      const settings = SettingsSchema.parse(req.body) as SettingsData;
      await settingsService.updateMany(settings);
      res.json({ success: true });
    })
  );

  /**
   * POST /api/admin/upload-csv - Iniciar importação de CSV
   */
  router.post(
    '/upload-csv',
    requireBrowserOrigin,
    asyncHandler(async (req, res) => {
      const { csvData } = CsvUploadSchema.parse(req.body);

      const lines = csvData
        .split('\n')
        .filter((line: string) => line.trim());

      if (lines.length === 0) {
        throw new AppError('CSV vazio ou inválido.', HTTP_STATUS.BAD_REQUEST);
      }

      const jobId = `import_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

      // Criar job
      await importService.createJob(jobId, lines.length);

      // Processar em background
      importService
        .processChunks(jobId, lines, API_DEFAULTS.CSV_CHUNK_SIZE, codeService)
        .catch((err) => {
          console.error('Background import failed:', err);
        });

      res.json({
        success: true,
        jobId,
        message: `Importação iniciada. Processando ${lines.length} linhas em chunks de ${API_DEFAULTS.CSV_CHUNK_SIZE / 1000}k...`,
        totalLines: lines.length,
      });
    })
  );

  /**
   * GET /api/admin/import-status/:jobId - Status da importação
   */
  router.get(
    '/import-status/:jobId',
    requireBrowserOrigin,
    asyncHandler(async (req, res) => {
      const { jobId } = req.params;

      // Tentar obter do banco
      const status = await importService.getJobStatus(jobId);

      if (!status) {
        throw new AppError('Job não encontrado.', HTTP_STATUS.NOT_FOUND, 'job_not_found');
      }

      res.json(status);
    })
  );

  /**
   * GET /api/admin/export-redeemed - Exportar códigos resgatados
   */
  router.get(
    '/export-redeemed',
    requireBrowserOrigin,
    asyncHandler(async (req, res) => {
      const rows = await codeService.getRedeemedForExport();
      const filename = `resgates_${Date.now()}.csv`;
      let csv = 'codigo,email,link,data,ip\n';
      rows.forEach((row: any) => {
        const rawDate = row.redeemed_at ?? row.used_at;
        const dateValue = rawDate ? new Date(rawDate) : null;
        const dataBrasilia = dateValue && !Number.isNaN(dateValue.getTime())
          ? dateValue.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }).replace(', ', ' - ')
          : '';
        const email = row.redeemed_email || '-';

        csv += [
          toCsvCell(row.code),
          toCsvCell(email),
          toCsvCell(row.link),
          toCsvCell(dataBrasilia),
          toCsvCell(row.ip_address || ''),
        ].join(',') + '\n';
      });

      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename=${filename}`);
      res.send(csv);
    })
  );

  return router;
}
