// CRIF credit report (PDF) from the bureau provider. Called once per paid CRIF order by fulfil() in orders.ts.
//   POST {CRIF_API_URL} with X-API-KEY / X-API-SECRET (Vercel environment variables only, never in code).
//   Billing: the provider charges for 200 (report) and 422 (consumer not found); 400, 401/403 and 500 are free,
//   and a repeat request for the same PAN on the same day returns the cached result without a second charge.
// Outcomes:
//   200 with a report     -> { sample:false, bureau:'crif', score, linkEnc, ... } saved on the order (link encrypted)
//   422 not found, 400    -> permanent error: no retry, the order is refunded in full
//   401/403, 429, 5xx,
//   timeout, bad reply    -> retryable error: fulfil() retries up to 3 times, then refunds
// Nothing personal (name, PAN, mobile, link) is ever written to the logs.
import { encrypt } from './crypto.js';
import { log } from './http.js';
import { NAME_PART_RE } from './validate.js';
import type { ReportInput } from './bureau.js';

export const CRIF_URL_DEFAULT = 'https://gwitapi.in/SOFT/api/v1/credit-report/crif/fetch-pdf-report';
const TIMEOUT_MS = 25_000;
export const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
export const PHONE_RE = /^[6-9][0-9]{9}$/;

export class BureauError extends Error {
  code: string;
  permanent: boolean;
  status: number | null;
  detail: string; // the provider's message_code (letters, digits, _ only), so the customer can be told which detail was refused
  constructor(code: string, message: string, permanent: boolean, status: number | null = null, detail = '') {
    super(message);
    this.code = code;
    this.permanent = permanent;
    this.status = status;
    this.detail = detail;
  }
}

export type BureauReport = {
  sample: false;
  bureau: 'crif' | 'transunion';
  score: number | null;
  linkEnc: string | null;
  clientId: string | null;
  fetchedAt: string;
};
export type CrifReport = BureauReport & { bureau: 'crif' };

export function crifConfigured(): boolean {
  return Boolean(process.env.CRIF_API_KEY && process.env.CRIF_API_SECRET);
}

function crifUrl(): string {
  const u = (process.env.CRIF_API_URL || '').trim();
  return /^https:\/\/[^\s]+$/.test(u) ? u : CRIF_URL_DEFAULT;
}

// Older orders only (placed before the form had separate name fields):
// "Priya Anil Kulkarni" -> first "Priya", last "Anil Kulkarni". Those orders had at least two words.
export function splitName(full: string): { first: string; last: string } {
  const parts = cleanSpaces(full).split(' ').filter(Boolean);
  if (parts.length < 2) throw new BureauError('name_incomplete', 'First and last name are both needed for CRIF', true);
  return { first: parts[0].toUpperCase(), last: parts.slice(1).join(' ').toUpperCase() };
}

// The first name and the last name for the bureau. Orders from the current form carry both, exactly as the customer
// typed them in the two fields: they are sent as they are (in capitals), never split or rearranged. They are checked
// again here so that bad details stop before the paid call.
export function nameParts(input: ReportInput): { first: string; last: string } {
  if (input.firstName == null && input.lastName == null) return splitName(input.name);
  const first = cleanSpaces(input.firstName);
  const last = cleanSpaces(input.lastName);
  if (!first || !last) throw new BureauError('name_incomplete', 'First and last name are both needed', true);
  if (!NAME_PART_RE.test(first) || !NAME_PART_RE.test(last)) throw new BureauError('invalid_input', 'Name is not valid', true, null, 'invalid_name');
  return { first: first.toUpperCase(), last: last.toUpperCase() };
}

export function crifBody(input: ReportInput): Record<string, string> {
  const { first, last } = nameParts(input);
  const mobile = cleanMobile(input.phone);
  const pan = String(input.pan || '').trim().toUpperCase();
  if (!PHONE_RE.test(mobile)) throw new BureauError('invalid_mobile', 'Mobile number is not a valid 10-digit Indian number', true);
  if (!PAN_RE.test(pan)) throw new BureauError('invalid_pan', 'PAN is not in the ABCDE1234F format', true);
  return { first_name: first, last_name: last, mobile, pan, consent: 'Y' };
}

// a text value with its spaces tidied (runs of spaces made one, ends trimmed); anything that is not text becomes ''
export function cleanSpaces(v: unknown): string {
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
}

export function cleanMobile(v: unknown): string {
  return String(v || '').replace(/\D/g, '').replace(/^(?:91|0)(?=[6-9]\d{9}$)/, '');
}

function safeCode(v: unknown): string {
  return typeof v === 'string' ? v.replace(/[^a-z0-9_]/gi, '').slice(0, 40) : '';
}

// One provider call and its outcome, shared by CRIF and TransUnion (same provider, same keys, same reply format).
// tag is only used in log names ('crif_ok', 'transunion_not_found', ...); label in error messages.
export async function callBureau(o: { tag: string; label: string; bureau: 'crif' | 'transunion'; url: string; key: string; secret: string; body: Record<string, string> }): Promise<BureauReport> {
  let res: Response;
  try {
    res = await fetch(o.url, {
      method: 'POST',
      headers: { 'X-API-KEY': o.key, 'X-API-SECRET': o.secret, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(o.body),
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
  } catch (e) {
    const timeout = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
    log('warn', o.tag + '_unreachable', { timeout });
    throw new BureauError(timeout ? 'timeout' : 'unreachable', timeout ? o.label + ' did not answer in time' : o.label + ' could not be reached', false);
  }

  let json: any = null;
  try { json = await res.json(); } catch { json = null; }
  const code = safeCode(json && json.message_code);
  const status = res.status;

  if (status === 200 && json && json.success === true && json.data && typeof json.data === 'object') {
    const d = json.data;
    const n = parseInt(String(d.credit_score ?? '').trim(), 10);
    const score = Number.isFinite(n) && n >= 300 && n <= 900 ? n : null;
    const link = typeof d.credit_report_link === 'string' ? d.credit_report_link.trim() : '';
    const safeLink = /^https:\/\/[^\s"'<>]+$/.test(link) ? link : '';
    if (score === null && !safeLink) {
      log('error', o.tag + '_bad_reply', { status, code });
      throw new BureauError('bad_reply', o.label + ' answered without a score or report link', false, status);
    }
    log('info', o.tag + '_ok', { hasScore: score !== null, hasLink: Boolean(safeLink) });
    return {
      sample: false,
      bureau: o.bureau,
      score,
      linkEnc: safeLink ? encrypt(safeLink) : null,
      clientId: typeof d.client_id === 'string' ? d.client_id.slice(0, 100) : null,
      fetchedAt: new Date().toISOString()
    };
  }

  if (status === 422) {
    log('info', o.tag + '_not_found', { code });
    throw new BureauError('not_found', 'No credit record found at ' + o.label + ' for these details', true, status, o.bureau);
  }
  if (status === 400) {
    log('warn', o.tag + '_rejected_input', { code });
    throw new BureauError('invalid_input', o.label + ' rejected the details' + (code ? ' (' + code + ')' : ''), true, status, code);
  }
  if (status === 401 || status === 403) {
    log('error', o.tag + '_auth_failed', { status, code }); // wrong or expired key: needs attention, not charged
    throw new BureauError('auth', o.label + ' refused the API key', false, status);
  }
  log('error', o.tag + '_error', { status, code });
  throw new BureauError(status === 429 ? 'rate_limited' : 'provider_error', o.label + ' error ' + status, false, status);
}

export async function fetchCrifReport(input: ReportInput): Promise<CrifReport> {
  if (!crifConfigured()) throw new BureauError('not_configured', 'CRIF keys are not set', false);
  const body = crifBody(input); // bad details stop here, before any call (and before any charge)
  return (await callBureau({ tag: 'crif', label: 'CRIF', bureau: 'crif', url: crifUrl(), key: process.env.CRIF_API_KEY as string, secret: process.env.CRIF_API_SECRET as string, body })) as CrifReport;
}
