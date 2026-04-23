/**
 * Validadores de input usando Zod
 */

import { z } from 'zod';
import { isDisposableEmail } from '../constants/disposableEmailDomains.js';
import { normalizeEmail } from '../utils/emailNormalize.js';

const emailField = z
  .string()
  .trim()
  .toLowerCase()
  .email('E-mail inválido')
  .max(254, 'E-mail muito longo')
  .transform((value) => normalizeEmail(value))
  .refine((value) => !isDisposableEmail(value), {
    message: 'E-mails descartáveis não são permitidos.',
  });

export const RedeemSchema = z.object({
  code: z.string().trim().min(1, 'Código é obrigatório').max(64, 'Código inválido'),
  captchaToken: z.string().trim().min(1, 'reCAPTCHA é obrigatório').max(4096),
});

export const RequestVerificationSchema = z.object({
  promoCode: z.string().trim().min(1, 'Código promocional é obrigatório').max(64),
  email: emailField,
  captchaToken: z.string().trim().min(1, 'reCAPTCHA é obrigatório').max(4096),
});

export const RedeemInfluencerSchema = z.object({
  email: emailField,
  verificationCode: z.string().trim().regex(/^\d{6}$/, 'Código de validação deve ter 6 dígitos'),
  captchaToken: z.string().trim().min(1, 'reCAPTCHA é obrigatório').max(4096),
});

// ~10MB de texto cru (≈ 500k linhas curtas). Cobre importações grandes legítimas e barra DoS.
const CSV_MAX_CHARS = 10 * 1024 * 1024;

export const CsvUploadSchema = z.object({
  csvData: z
    .string()
    .min(1, 'CSV não pode estar vazio')
    .max(CSV_MAX_CHARS, 'CSV excede o tamanho máximo permitido'),
});

export const SettingsSchema = z.object({
  start_date: z.string().max(64).optional().default(''),
  end_date: z.string().max(64).optional().default(''),
});

export const AdminLoginSchema = z.object({
  password: z.string().min(1, 'Senha é obrigatória').max(256),
});

export const AdminRequestCodeSchema = z.object({
  email: emailField,
  captchaToken: z.string().trim().min(1, 'reCAPTCHA é obrigatório').max(4096),
});

export const AdminVerifyCodeSchema = z.object({
  email: emailField,
  code: z.string().trim().regex(/^\d{6}$/, 'Código inválido'),
});

export type RedeemRequest = z.infer<typeof RedeemSchema>;
export type RequestVerificationRequest = z.infer<typeof RequestVerificationSchema>;
export type RedeemInfluencerRequest = z.infer<typeof RedeemInfluencerSchema>;
export type CsvUploadRequest = z.infer<typeof CsvUploadSchema>;
export type SettingsRequest = z.infer<typeof SettingsSchema>;
export type AdminLoginRequest = z.infer<typeof AdminLoginSchema>;
export type AdminRequestCodeRequest = z.infer<typeof AdminRequestCodeSchema>;
export type AdminVerifyCodeRequest = z.infer<typeof AdminVerifyCodeSchema>;

/**
 * Validação de linha de CSV
 */
export function validateCsvLine(line: string): { code: string; link: string } | null {
  const parts = line.split(',').map(s => s.trim());
  const [code, link] = parts;

  if (!code || !link) {
    return null;
  }

  return {
    code: code.toUpperCase(),
    link,
  };
}

/**
 * Validar múltiplas linhas CSV
 */
export function validateCsvLines(lines: string[]): { code: string; link: string }[] {
  return lines
    .map(line => validateCsvLine(line))
    .filter((item): item is { code: string; link: string } => item !== null);
}
