// The bureau's PDF of a ready report, sent from our own site so the browser saves it as a file (a link to the
// bureau's site only opens in the browser) and so a phone can share the file itself to WhatsApp or email.
// Asked for through /api/cibil/status with { pdf: true } (the plan allows only 12 functions), after the same checks:
// the order id and the access token kept on the device that paid. The PDF is only fetched while the order view would
// still send the bureau's link (about 10 minutes); nothing is stored or logged.
import { HttpError, log } from './http.js';
import { publicView, type Order } from './orders.js';

// a function's reply can be at most 4.5 MB; a bigger PDF is opened from the bureau's link instead
export const PDF_MAX_BYTES = 4_400_000;
const FETCH_TIMEOUT_MS = 20_000;

type LinkReport = { bureau?: unknown; link?: unknown };

export async function pdfResponse(order: Order, i: 0 | 1): Promise<Response> {
  const id = order.id;
  // the same report the order's own view shows: the link only while its window is open
  const report = publicView(order).report as (LinkReport & { reports?: LinkReport[] }) | null;
  const one: LinkReport | undefined = report && Array.isArray(report.reports) ? report.reports[i] : i === 0 && report ? report : undefined;
  const link = one && typeof one.link === 'string' && /^https:\/\//.test(one.link) ? one.link : '';
  if (!link) throw new HttpError(410, 'link_expired', 'The PDF link has expired.');

  let res: Response;
  try {
    res = await fetch(link, { redirect: 'follow', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch (e) {
    log('error', 'pdf_fetch_failed', { order: id, err: (e as Error)?.name });
    throw new HttpError(502, 'pdf_unavailable', 'The bureau did not send the PDF. Please try again.');
  }
  if (!res.ok || !res.body) {
    log('error', 'pdf_fetch_failed', { order: id, status: res.status });
    throw new HttpError(502, 'pdf_unavailable', 'The bureau did not send the PDF. Please try again.');
  }
  if (Number(res.headers.get('content-length') || 0) > PDF_MAX_BYTES) {
    await res.body.cancel().catch(() => {});
    throw new HttpError(413, 'pdf_too_large', 'The PDF is too large to send from here.');
  }
  // read with a size cap (the length header can be missing or wrong)
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > PDF_MAX_BYTES) {
      await reader.cancel().catch(() => {});
      throw new HttpError(413, 'pdf_too_large', 'The PDF is too large to send from here.');
    }
    parts.push(value);
  }
  const pdf = Buffer.concat(parts);
  if (pdf.subarray(0, 5).toString('latin1') !== '%PDF-') {
    log('error', 'pdf_not_pdf', { order: id, size });
    throw new HttpError(502, 'pdf_unavailable', 'The bureau did not send the PDF. Please try again.');
  }

  const who = one && one.bureau === 'transunion' ? 'TransUnion' : 'CRIF';
  return new Response(pdf, {
    status: 200,
    headers: {
      'content-type': 'application/pdf',
      'content-length': String(pdf.byteLength),
      'content-disposition': `attachment; filename="SafeCred-${who}-CIBIL-Report.pdf"`,
      'cache-control': 'no-store, max-age=0',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'x-frame-options': 'DENY'
    }
  });
}
