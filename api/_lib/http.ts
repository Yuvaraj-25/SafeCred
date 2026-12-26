import { allowedHosts } from './config.js';

const BASE_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store, max-age=0',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY'
};

export type Handler = (request: Request) => Promise<Response>;

export class HttpError extends Error {
  status: number;
  code: string;
  extra: Record<string, unknown> & { headers?: Record<string, string> };
  constructor(status: number, code: string, message: string, extra: Record<string, unknown> & { headers?: Record<string, string> } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...BASE_HEADERS, ...headers } });
}

export function log(level: string, msg: string, data: Record<string, unknown> = {}): void {
  const line = JSON.stringify({ level, msg, ...data, at: new Date().toISOString() });
  if (level === 'error') console.error(line); else console.log(line);
}

export function handle(fn: Handler): Handler {
  return async (request) => {
    try {
      return await fn(request);
    } catch (e) {
      if (e instanceof HttpError) {
        const { headers, ...rest } = e.extra;
        return json(e.status, { error: e.code, message: e.message, ...rest }, headers);
      }
      const err = e as { name?: unknown; message?: unknown } | null | undefined;
      log('error', 'unhandled_error', { name: err && err.name, err: err && err.message });
      return json(500, { error: 'server_error', message: 'Something went wrong. Please try again.' });
    }
  };
}

export function requireSameOrigin(request: Request): void {
  const origin = request.headers.get('origin');
  let host = '';
  try { host = origin ? new URL(origin).host : ''; } catch { host = ''; }
  if (!host || !allowedHosts(request).has(host)) {
    throw new HttpError(403, 'forbidden_origin', 'This request is not allowed.');
  }
}

export async function readJson(request: Request, maxBytes = 4096): Promise<Record<string, unknown>> {
  const type = request.headers.get('content-type') || '';
  if (!type.toLowerCase().startsWith('application/json')) {
    throw new HttpError(415, 'unsupported_media_type', 'Send the request as JSON.');
  }
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > maxBytes) throw new HttpError(413, 'payload_too_large', 'Request is too large.');
  const text = await request.text();
  if (Buffer.byteLength(text) > maxBytes) throw new HttpError(413, 'payload_too_large', 'Request is too large.');
  let body: unknown;
  try { body = JSON.parse(text); } catch { throw new HttpError(400, 'bad_json', 'Request could not be read.'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'bad_json', 'Request could not be read.');
  return body as Record<string, unknown>;
}

export function clientIp(request: Request): string {
  // Only trust Cloudflare's header when the site is actually proxied through Cloudflare; otherwise anyone could forge it.
  const cf = process.env.TRUST_CF_CONNECTING_IP === '1' && request.headers.get('cf-connecting-ip');
  if (cf) return cf.trim();
  const real = request.headers.get('x-real-ip');
  if (real) return real.trim();
  const fwd = request.headers.get('x-forwarded-for');
  return fwd ? fwd.split(',')[0].trim() : 'unknown';
}
