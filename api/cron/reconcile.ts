import { safeEqual } from '../_lib/crypto.js';
import { handle, json, log } from '../_lib/http.js';
import { K, isSettled, syncOrder } from '../_lib/orders.js';
import { getStore } from '../_lib/store.js';

const BATCH = 50;
// stop starting new checks after this long (the function may run 60 s, see vercel.json), so the run ends cleanly
const BUDGET_MS = 35e3;

/* Once a day: check every pending order that is at least 2 minutes old, oldest first, in batches, until none are
   left or the time budget is spent. An order that is not settled yet goes to the back of the queue (its score becomes
   now), so orders that never settle, such as abandoned ones, cannot keep the same 50 at the front and block the rest
   (wallet money going back, referral rewards, refunds, report retries). */
export const GET = handle(async (request) => {
  const secret = process.env.CRON_SECRET || '';
  const auth = request.headers.get('authorization') || '';
  if (!secret || !safeEqual(auth, `Bearer ${secret}`)) return json(401, { error: 'unauthorized' });

  const store = getStore();
  const started = Date.now();
  const due = started - 2 * 60e3;
  const seen = new Set<string>();
  const summary = { checked: 0, settled: 0, failed: 0, requeued: 0, left: false };
  const later = async (id: string) => { await store.zadd(K.pending, Date.now(), id); summary.requeued += 1; };
  outer: while (Date.now() - started < BUDGET_MS) {
    const ids = (await store.zrangeByScore(K.pending, due, BATCH)).filter((id) => !seen.has(id));
    if (!ids.length) break;
    for (const id of ids) {
      if (Date.now() - started >= BUDGET_MS) { summary.left = true; break outer; }
      seen.add(id);
      try {
        const r = await syncOrder(store, id);
        summary.checked += 1;
        if (!r.order) await store.zrem(K.pending, id);
        else if (isSettled(r.order)) { await store.zrem(K.pending, id); summary.settled += 1; }
        else await later(id);
      } catch (e) {
        summary.failed += 1;
        log('error', 'reconcile_failed', { orderId: id, err: e && (e as { message?: unknown }).message });
        try { await later(id); } catch { /* it stays where it is and is tried on the next run */ }
      }
    }
  }
  log('info', 'reconcile_done', summary);
  return json(200, summary);
});
