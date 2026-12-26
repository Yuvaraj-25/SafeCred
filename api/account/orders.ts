import { requireAccount } from '../_lib/account.js';
import { PRODUCTS } from '../_lib/config.js';
import { HttpError, handle, json, log, requireSameOrigin } from '../_lib/http.js';
import { selectRows } from '../_lib/supabase.js';

/* "My Orders" for a logged-in account: the CIBIL orders placed while logged in, read from the database so they show
   on any device and after the bureau's PDF link has expired (that link is never stored).
   Only the caller's own rows: the account id comes from their verified Supabase login, never from the request.
   Only the fields below leave the server: no PAN (masked copy only), no full mobile, no internal follow-up notes. */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BASE_COLUMNS = 'order_id,bureau,amount,payment_status,report_ready,report_scores,report_fetched_at,created_at,name,pan_masked,mobile,consent_for';
const COLUMNS = BASE_COLUMNS + ',gateway_order_id';
const DISCOUNT_COLUMNS = COLUMNS + ',discount';
const RZP_ORDER_RE = /^order_[A-Za-z0-9]{6,40}$/;
const LIMIT = 50;
const BUREAUS = ['crif', 'transunion'] as const;

function scores(v: unknown): Record<string, number | null> | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out: Record<string, number | null> = {};
  for (const b of BUREAUS) {
    if (!(b in (v as Record<string, unknown>))) continue;
    const n = (v as Record<string, unknown>)[b];
    out[b] = typeof n === 'number' && Number.isInteger(n) && n >= 300 && n <= 900 ? n : null;
  }
  return Object.keys(out).length ? out : null;
}

function str(v: unknown, max: number): string {
  return typeof v === 'string' ? v.slice(0, max) : '';
}

function maskPhone(v: unknown): string {
  const d = String(v || '').replace(/\D/g, '');
  return d.length === 10 ? d.slice(0, 2) + '******' + d.slice(8) : '';
}

export function accountOrderView(row: Record<string, unknown>) {
  const bureau = row.bureau === 'crif' || row.bureau === 'transunion' || row.bureau === 'both' ? row.bureau : null;
  return {
    orderId: str(row.order_id, 40),
    // Razorpay's order number: the Order ID customers see (null for older orders placed through Cashfree)
    gatewayOrderId: typeof row.gateway_order_id === 'string' && RZP_ORDER_RE.test(row.gateway_order_id) ? row.gateway_order_id : null,
    bureau,
    bureauLabel: bureau ? PRODUCTS[bureau].label : '',
    // what the customer paid: the list price less a referral or wallet discount (0 before the referral columns exist)
    amount: typeof row.amount === 'number' ? row.amount - (typeof row.discount === 'number' && row.discount > 0 && row.discount < row.amount ? row.discount : 0) : null,
    status: str(row.payment_status, 20),
    reportReady: row.report_ready === true,
    scores: scores(row.report_scores),
    reportAt: str(row.report_fetched_at, 40) || null,
    createdAt: str(row.created_at, 40),
    customer: { name: str(row.name, 80), pan: /^[A-Z]{5}\*{4}[A-Z]$/.test(String(row.pan_masked || '')) ? row.pan_masked : '', phone: maskPhone(row.mobile) },
    consentFor: row.consent_for === 'client' ? 'client' : 'self'
  };
}

export const POST = handle(async (request) => {
  requireSameOrigin(request);
  const user = await requireAccount(request, 'orders', 60);
  if (!UUID_RE.test(user.id)) throw new HttpError(401, 'not_signed_in', 'Please log in again.');
  let rows: unknown;
  const query = (cols: string) => selectRows('cibil_requests', `select=${cols}&user_id=eq.${encodeURIComponent(user.id)}&order=created_at.desc&limit=${LIMIT}`);
  try {
    // a database where the gateway_order_id column was not added yet still lists the orders (without Razorpay's id)
    // (and one without the referral columns lists them at the list price)
    try { rows = await query(DISCOUNT_COLUMNS); } catch { try { rows = await query(COLUMNS); } catch { rows = await query(BASE_COLUMNS); } }
  } catch {
    log('error', 'account_orders_failed', {});
    throw new HttpError(503, 'orders_unavailable', 'Your saved orders could not be loaded right now. Please try again later.');
  }
  const list = Array.isArray(rows) ? rows.filter((r) => r && typeof r === 'object').map((r) => accountOrderView(r as Record<string, unknown>)) : [];
  return json(200, { orders: list.filter((o) => /^cm_[a-f0-9]{24}$/.test(o.orderId)) });
});
