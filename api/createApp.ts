/**
 * Criação da aplicação Express com injeção de dependências
 */

import express from 'express';
import { dbClient } from './database/client.js';
import { CodeService } from './services/codeService.js';
import { SettingsService } from './services/settingsService.js';
import { StatsService } from './services/statsService.js';
import { BruteForceService } from './services/bruteForceService.js';
import { ImportService } from './services/importService.js';
import { RedeemService } from './services/redeemService.js';
import { AdminAuthService } from './services/adminAuthService.js';
import { EmailService } from './services/emailService.js';
import { EmailRedemptionService } from './services/emailRedemptionService.js';
import { createPublicRoutes } from './routes/public.js';
import { createAdminRoutes } from './routes/admin.js';
import { errorHandler } from './middleware/errorHandler.js';

export async function createApp() {
  const app = express();

  // Confia em X-Forwarded-For quando atrás de proxy (Docker, nginx, ngrok, etc.)
  app.set('trust proxy', true);

  // ===== Middleware =====
  // Limite pequeno global; o upload de CSV é re-parseado em sua rota dedicada (autenticada).
  app.use((req, res, next) => {
    if (req.path === '/api/admin/upload-csv') {
      express.json({ limit: '12mb' })(req, res, next);
      return;
    }
    express.json({ limit: '1mb' })(req, res, next);
  });
  app.use(express.urlencoded({ limit: '1mb', extended: true }));

  // ===== Logging estruturado =====
  app.use((req, res, next) => {
    const start = Date.now();
    const ip =
      (req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0]?.trim() ||
      req.ip ||
      'unknown';
    res.on('finish', () => {
      const ms = Date.now() - start;
      // Logar apenas rotas da API para evitar ruído de assets.
      if (!req.path.startsWith('/api')) return;
      const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
      const logLine = {
        t: new Date().toISOString(),
        level,
        method: req.method,
        path: req.path,
        status: res.statusCode,
        ms,
        ip,
      };
      const stream = level === 'error' || level === 'warn' ? console.error : console.log;
      stream(JSON.stringify(logLine));
    });
    next();
  });

  // ===== Inicializar banco de dados =====
  try {
    await dbClient.connect();
    await dbClient.initializeSchema();
  } catch (err) {
    console.error('CRITICAL: Database initialization failed:', err);
    // Continue mesmo se falhar, em produção isso será tratado
  }

  // ===== Instanciar serviços =====
  const codeService = new CodeService(dbClient);
  const settingsService = new SettingsService(dbClient);
  const statsService = new StatsService(dbClient);
  const bruteForceService = new BruteForceService(dbClient);
  const importService = new ImportService(dbClient);
  const adminAuthService = new AdminAuthService(dbClient);
  const emailService = new EmailService();
  const redeemService = new RedeemService(codeService, settingsService, bruteForceService, dbClient, emailService);
  const emailRedemptionService = new EmailRedemptionService(dbClient);

  // ===== Registrar rotas =====
  const publicRoutes = createPublicRoutes(
    codeService,
    settingsService,
    statsService,
    bruteForceService,
    redeemService
  );
  const adminRoutes = createAdminRoutes(
    codeService,
    settingsService,
    statsService,
    importService,
    adminAuthService,
    emailService,
    bruteForceService,
    emailRedemptionService
  );

  app.use('/api', publicRoutes);
  app.use('/api/admin', adminRoutes);

  // ===== Error handler (deve ser o último middleware) =====
  app.use(errorHandler);

  return { app };
}
