/**
 * Verifica token de verificação humana usando apenas Cloudflare Turnstile.
 *
 * Em produção, sem chave configurada a validação falha por segurança.
 */

const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

async function verifyTurnstile(token: string, userIp?: string): Promise<boolean> {
  const secretKey =
    process.env.TURNSTILE_SECRET_KEY?.trim() ||
    process.env.RECAPTCHA_SECRET_KEY?.trim();
  if (!secretKey) {
    if (process.env.NODE_ENV === 'production') {
      console.error('[Turnstile] TURNSTILE_SECRET_KEY/RECAPTCHA_SECRET_KEY ausente em produção.');
      return false;
    }
    return true;
  }
  if (!token) return false;

  try {
    const params = new URLSearchParams({
      secret: secretKey,
      response: token,
      ...(userIp && { remoteip: userIp }),
    });

    const res = await fetch(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    });

    const data = (await res.json()) as { success?: boolean; 'error-codes'?: string[]; hostname?: string };
    if (!data.success) {
      console.warn('[Turnstile] verification failed', {
        errorCodes: data['error-codes'],
        hostname: data.hostname,
        tokenLen: token.length,
        hasSecret: !!secretKey,
        secretPrefix: secretKey.slice(0, 6),
      });
    }
    return data.success === true;
  } catch (err) {
    console.error('[Turnstile] verification error:', err);
    return false;
  }
}

// ─── Função principal (exportada) ────────────────────────────
export async function verifyRecaptcha(token: string, userIp?: string): Promise<boolean> {
  // Bypass explícito somente quando ENABLE_CAPTCHA_DEV_BYPASS=true.
  // Nunca habilite em produção. Útil apenas para dev local/ngrok.
  const bypassEnabled =
    process.env.NODE_ENV !== 'production' &&
    process.env.ENABLE_CAPTCHA_DEV_BYPASS === 'true';
  if (bypassEnabled && token === 'dev-bypass') {
    return true;
  }

  return verifyTurnstile(token, userIp);
}
