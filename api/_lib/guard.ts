import { HttpError, log } from './http.js';
import type { Store } from './store.js';

export async function rateLimit(store: Store, key: string, limit: number, windowS: number): Promise<void> {
  const bucket = Math.floor(Date.now() / 1000 / windowS);
  const n = await store.incrWindow(`cm:rl:${key}:${bucket}`, windowS);
  if (n > limit) {
    const retry = windowS - (Math.floor(Date.now() / 1000) % windowS);
    throw new HttpError(429, 'rate_limited', 'Too many attempts. Please wait a few minutes and try again.', { headers: { 'retry-after': String(retry) } });
  }
}

export function turnstileEnabled(): boolean {
  return Boolean(process.env.TURNSTILE_SECRET_KEY);
}

/* Turnstile needs both keys: the site key shows the check on the page and the secret key lets the server verify it.
   'site_key_only' would show a check nobody verifies; 'secret_only' would refuse every order because the page has
   no check to show. Either half-setup is logged as an error (once per server instance) so it gets noticed. */
export type TurnstileSetup = 'on' | 'off' | 'site_key_only' | 'secret_only';
let turnstileWarned = false;
export function turnstileSetup(): TurnstileSetup {
  const site = Boolean(process.env.TURNSTILE_SITE_KEY), secret = Boolean(process.env.TURNSTILE_SECRET_KEY);
  const setup: TurnstileSetup = site && secret ? 'on' : site ? 'site_key_only' : secret ? 'secret_only' : 'off';
  if ((setup === 'site_key_only' || setup === 'secret_only') && !turnstileWarned) {
    turnstileWarned = true;
    log('error', 'turnstile_misconfigured', {
      setup,
      fix: setup === 'site_key_only'
        ? 'TURNSTILE_SECRET_KEY is missing: the security check is hidden until it is set'
        : 'TURNSTILE_SITE_KEY is missing: CIBIL orders are switched off until it is set'
    });
  }
  return setup;
}

export async function verifyTurnstile(token: unknown, ip: string): Promise<void> {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  turnstileSetup();
  if (!secret) return;
  if (typeof token !== 'string' || !token || token.length > 2048) {
    throw new HttpError(403, 'security_check_failed', 'Please complete the security check and try again.');
  }
  let data: { success?: unknown; 'error-codes'?: unknown } | null = null;
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret, response: token, ...(ip && ip !== 'unknown' ? { remoteip: ip } : {}) }),
      signal: AbortSignal.timeout(5000)
    });
    data = await res.json().catch(() => null);
  } catch {
    throw new HttpError(503, 'security_check_unavailable', 'Security check is unavailable. Please try again in a moment.');
  }
  if (!data || data.success !== true) {
    log('warn', 'turnstile_rejected', { codes: data && data['error-codes'] });
    throw new HttpError(403, 'security_check_failed', 'Please complete the security check and try again.');
  }
}
