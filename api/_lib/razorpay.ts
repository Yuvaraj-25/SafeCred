import { createHmac } from 'node:crypto';
import { razorpayConfig } from './config.js';
import { safeEqual } from './crypto.js';
import { HttpError } from './http.js';

/* Razorpay Orders, Payments and Refunds API (https://api.razorpay.com/v1), basic auth with the key id and secret.
   Amounts are in paise. Nothing here trusts the browser: the order and payment state is always read back from
   Razorpay with the secret key before an order is marked paid. */

export class RazorpayError extends Error {
  status: number;
  code: string;
  constructor(status: number, code?: string) {
    super(`razorpay ${status} ${code || ''}`.trim());
    this.status = status;
    this.code = code || '';
  }
}

export function razorpayConfigured(): boolean {
  const c = razorpayConfig();
  return Boolean(c.keyId && c.secret);
}

async function call(method: string, path: string, body?: unknown): Promise<any> {
  const c = razorpayConfig();
  if (!c.keyId || !c.secret) throw new HttpError(503, 'payments_unavailable', 'Payments are not available right now.');
  let res: Response;
  try {
    res = await fetch(c.base + path, {
      method,
      headers: {
        authorization: 'Basic ' + Buffer.from(c.keyId + ':' + c.secret).toString('base64'),
        accept: 'application/json',
        ...(body ? { 'content-type': 'application/json' } : {})
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10000)
    });
  } catch (e) {
    throw new RazorpayError(0, e && (e as { name?: unknown }).name === 'TimeoutError' ? 'timeout' : 'network');
  }
  const data: any = await res.json().catch(() => null);
  if (!res.ok) throw new RazorpayError(res.status, data && data.error && data.error.code);
  return data;
}

const enc = encodeURIComponent;

export const createOrder = (order: Record<string, unknown>) => call('POST', '/orders', order);
export const fetchOrder = (id: string) => call('GET', `/orders/${enc(id)}`);
export const fetchOrderPayments = async (id: string): Promise<any[]> => {
  const r = await call('GET', `/orders/${enc(id)}/payments`);
  return r && Array.isArray(r.items) ? r.items : [];
};
export const capturePayment = (paymentId: string, amount: number, currency: string) =>
  call('POST', `/payments/${enc(paymentId)}/capture`, { amount, currency });
export const createRefund = (paymentId: string, refund: Record<string, unknown>) => call('POST', `/payments/${enc(paymentId)}/refund`, refund);
export const listRefunds = async (paymentId: string): Promise<any[]> => {
  const r = await call('GET', `/payments/${enc(paymentId)}/refunds`);
  return r && Array.isArray(r.items) ? r.items : [];
};
export const fetchRefund = (paymentId: string, refundId: string) => call('GET', `/payments/${enc(paymentId)}/refunds/${enc(refundId)}`);

// Webhooks are signed with the webhook secret set in the Razorpay dashboard: hex HMAC-SHA256 of the raw body.
export function verifyWebhookSignature(rawBody: string, signature: string | null): boolean {
  const { webhookSecret } = razorpayConfig();
  if (!webhookSecret || !signature) return false;
  const expected = createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
  return safeEqual(expected, signature);
}
