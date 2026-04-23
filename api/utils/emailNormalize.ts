/**
 * Normaliza e-mails para dedup:
 * - Gmail/Googlemail: remove pontos do local-part e tudo após `+`, força gmail.com
 * - Outlook/Hotmail/Live: remove tudo após `+`
 * - Yahoo: remove tudo após `-` (tag do Yahoo)
 * - Outros: apenas lowercase/trim
 *
 * Objetivo: impedir bot de abusar de variações ("a.b@gmail.com", "ab+x@gmail.com")
 * que chegam na mesma caixa física.
 */

const GMAIL_DOMAINS = new Set(['gmail.com', 'googlemail.com']);
const OUTLOOK_PLUS_DOMAINS = new Set([
  'outlook.com', 'outlook.com.br', 'hotmail.com', 'hotmail.com.br',
  'live.com', 'live.com.br', 'msn.com',
]);
const YAHOO_DASH_DOMAINS = new Set([
  'yahoo.com', 'yahoo.com.br', 'ymail.com', 'rocketmail.com',
]);

export function normalizeEmail(input: string): string {
  const email = input.trim().toLowerCase();
  const atIndex = email.lastIndexOf('@');
  if (atIndex <= 0) return email;

  let local = email.slice(0, atIndex);
  const domain = email.slice(atIndex + 1);

  if (GMAIL_DOMAINS.has(domain)) {
    local = local.split('+')[0];
    local = local.replace(/\./g, '');
    return `${local}@gmail.com`;
  }

  if (OUTLOOK_PLUS_DOMAINS.has(domain)) {
    local = local.split('+')[0];
    return `${local}@${domain}`;
  }

  if (YAHOO_DASH_DOMAINS.has(domain)) {
    local = local.split('-')[0];
    return `${local}@${domain}`;
  }

  // Default: remove apenas +tag para outros provedores que suportam
  local = local.split('+')[0];
  return `${local}@${domain}`;
}
