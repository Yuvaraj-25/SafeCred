// Credit report delivery from the bureau provider once its keys are set in Vercel (CRIF_API_KEY / CRIF_API_SECRET;
// TransUnion uses TRANSUNION_API_KEY / TRANSUNION_API_SECRET if set, otherwise the same CRIF keys). Without keys an
// order gets { sample: true }, which the page shows as "our team will send your report".
import { isProd } from './config.js';
import { log } from './http.js';
import { crifConfigured, fetchCrifReport } from './crif.js';
import { fetchBothReports, fetchTransunionReport, transunionConfigured } from './transunion.js';

// firstName / lastName: the two name fields of the order form (null on older orders, which have only the full name)
export type ReportInput = { bureau: string; name: string; firstName?: string | null; lastName?: string | null; pan: string; phone: string; gender: string | null; live?: boolean };
export type ReportProvider = (input: ReportInput) => Promise<unknown>;

let override: ReportProvider | null = null;

// tests (and a future provider) can replace the delivery
export function setReportProvider(fn: ReportProvider | null): void {
  override = fn;
}

// Safety rule: the paid bureau call runs only for a LIVE payment on the production site. A test (sandbox) payment,
// or any non-production deployment, never triggers a bureau charge on a real person's PAN, even if the bureau keys
// are set there by mistake. Such orders get the same "our team will send your report" result as having no keys.
// `live` is recorded on each order when it is created (the gateway's mode at that time). An order without it (placed
// through Cashfree before the switch to Razorpay) is never sent to the paid bureau.
export function liveBureauAllowed(live?: boolean): boolean {
  return isProd() && live === true;
}

export function fetchReport(input: ReportInput): Promise<unknown> {
  if (override) return override(input);
  if (!liveBureauAllowed(input.live)) {
    log('warn', 'bureau_not_live', { bureau: input.bureau, production: isProd(), live: input.live ?? null });
    return Promise.resolve({ sample: true });
  }
  if (input.bureau === 'crif' && crifConfigured()) return fetchCrifReport(input);
  if (input.bureau === 'transunion' && transunionConfigured()) return fetchTransunionReport(input);
  if (input.bureau === 'both' && crifConfigured() && transunionConfigured()) return fetchBothReports(input);
  return Promise.resolve({ sample: true });
}
