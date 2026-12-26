export type Bureau = 'crif' | 'transunion' | 'both';

export const PRODUCTS: Record<Bureau, { label: string; amount: number }> = {
  crif: { label: 'CRIF CIBIL', amount: 149 },
  transunion: { label: 'TransUnion CIBIL', amount: 199 },
  both: { label: 'Both Reports (CRIF + TransUnion)', amount: 299 }
};

export const ORDER_ID_RE = /^cm_[a-f0-9]{24}$/;
export const ORDER_TTL_S = 60 * 60 * 24 * 30;
export const CHECKOUT_WINDOW_MS = 30 * 60 * 1000;

export function isProd(): boolean {
  return process.env.VERCEL_ENV === 'production';
}

// Razorpay keys come only from Vercel environment variables. The key id says the mode: rzp_live_… is live,
// anything else (rzp_test_…) is test mode, which never takes real money and never calls the paid bureau.
export function razorpayConfig() {
  const keyId = process.env.RAZORPAY_KEY_ID || '';
  return {
    mode: keyId.startsWith('rzp_live_') ? 'production' : 'sandbox',
    base: 'https://api.razorpay.com/v1',
    keyId,
    secret: process.env.RAZORPAY_KEY_SECRET || '',
    webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || ''
  };
}

// Payments go through Razorpay only. 'cashfree' is kept as a type so orders placed through Cashfree before the
// switch to Razorpay can still be read; no Cashfree code runs any more.
export type Gateway = 'cashfree' | 'razorpay';

export function activeGateway(): Gateway {
  return 'razorpay';
}

export function gatewayMode(): string {
  return razorpayConfig().mode;
}

export function siteUrl(request: Request): string {
  const fixed = (process.env.SITE_URL || '').replace(/\/+$/, '');
  if (fixed) return fixed;
  if (isProd()) return '';
  return new URL(request.url).origin;
}

export function allowedHosts(request: Request): Set<string> {
  const hosts = new Set([new URL(request.url).host]);
  const add = (u: string) => { try { hosts.add(new URL(u).host); } catch { /* ignore bad entries */ } };
  if (process.env.SITE_URL) add(process.env.SITE_URL);
  (process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean).forEach(add);
  return hosts;
}
