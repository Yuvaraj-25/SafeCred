// TransUnion CIBIL credit report (PDF) from the same bureau provider as CRIF. Called once per paid TransUnion order
// (and, with CRIF, for "both") by fulfil() in orders.ts.
//   POST {TRANSUNION_API_URL} with X-API-KEY / X-API-SECRET. Keys: TRANSUNION_API_KEY / TRANSUNION_API_SECRET if set,
//   otherwise the CRIF keys (same provider account). Vercel environment variables only, never in code.
//   Body: { name, pan, mobile, gender: "male" | "female", consent: "Y" }.
//   Billing and outcomes are the same as CRIF (see crif.ts): 200 and 422 are charged; 422 and 400 refund the order;
//   401/403, 429, 5xx and timeouts are retried, then refunded. Nothing personal is written to the logs.
import { BureauError, PAN_RE, PHONE_RE, callBureau, cleanMobile, cleanSpaces, crifConfigured, fetchCrifReport, nameParts, type BureauReport } from './crif.js';
import type { ReportInput } from './bureau.js';

export const TRANSUNION_URL_DEFAULT = 'https://gwitapi.in/SOFT/api/v1/credit-report/cibil/fetch-pdf-report';
const NAME_RE = /^[A-Za-z][A-Za-z .'-]{0,78}[A-Za-z.]$/;

export type BothReport = { sample: false; bureau: 'both'; reports: BureauReport[]; fetchedAt: string };

function keys(): { key: string; secret: string } | null {
  const key = process.env.TRANSUNION_API_KEY || process.env.CRIF_API_KEY || '';
  const secret = process.env.TRANSUNION_API_SECRET || process.env.CRIF_API_SECRET || '';
  // never mix: a TransUnion key with a CRIF secret (or the reverse) is treated as not configured
  if (Boolean(process.env.TRANSUNION_API_KEY) !== Boolean(process.env.TRANSUNION_API_SECRET)) return null;
  return key && secret ? { key, secret } : null;
}

export function transunionConfigured(): boolean {
  return keys() !== null;
}

function transunionUrl(): string {
  const u = (process.env.TRANSUNION_API_URL || '').trim();
  return /^https:\/\/[^\s]+$/.test(u) ? u : TRANSUNION_URL_DEFAULT;
}

// The name for TransUnion: "first last" from the form's two name fields (as typed), or the full name of an older order.
function transunionName(input: ReportInput): string {
  if (input.firstName == null && input.lastName == null) return cleanSpaces(input.name);
  try {
    nameParts(input); // the same checks as for CRIF: both parts present and valid
  } catch {
    return ''; // refused below as an invalid name, before any call
  }
  return cleanSpaces(input.firstName) + ' ' + cleanSpaces(input.lastName);
}

export function transunionBody(input: ReportInput): Record<string, string> {
  const name = transunionName(input);
  const mobile = cleanMobile(input.phone);
  const pan = String(input.pan || '').trim().toUpperCase();
  const gender = String(input.gender || '').trim().toLowerCase();
  if (!NAME_RE.test(name)) throw new BureauError('invalid_input', 'Name is not valid for TransUnion', true, null, 'invalid_name');
  if (!PHONE_RE.test(mobile)) throw new BureauError('invalid_mobile', 'Mobile number is not a valid 10-digit Indian number', true);
  if (!PAN_RE.test(pan)) throw new BureauError('invalid_pan', 'PAN is not in the ABCDE1234F format', true);
  if (gender !== 'male' && gender !== 'female') throw new BureauError('invalid_input', 'Gender must be male or female for TransUnion', true, null, 'invalid_gender');
  return { name, pan, mobile, gender, consent: 'Y' };
}

export async function fetchTransunionReport(input: ReportInput): Promise<BureauReport> {
  const k = keys();
  if (!k) throw new BureauError('not_configured', 'TransUnion keys are not set', false);
  const body = transunionBody(input); // bad details stop here, before any call (and before any charge)
  return callBureau({ tag: 'transunion', label: 'TransUnion', bureau: 'transunion', url: transunionUrl(), key: k.key, secret: k.secret, body });
}

// "Both": CRIF first, then TransUnion. Both must succeed. If either fails the whole order follows the usual rules
// (retry or refund); a retry asks again, and the provider returns the same-day cached result without a second charge.
export async function fetchBothReports(input: ReportInput): Promise<BothReport> {
  if (!crifConfigured() || !transunionConfigured()) throw new BureauError('not_configured', 'Bureau keys are not set', false);
  transunionBody(input); // check TransUnion's details too before paying for the CRIF call
  const crif = await fetchCrifReport(input);
  const tu = await fetchTransunionReport(input);
  return { sample: false, bureau: 'both', reports: [crif, tu], fetchedAt: new Date().toISOString() };
}
