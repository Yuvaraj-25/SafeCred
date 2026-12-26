import { safeEqual } from '../_lib/crypto.js';
import { handle, json, log } from '../_lib/http.js';
import { rpc, supabaseConfigured } from '../_lib/supabase.js';
import { referralsEnabled } from '../_lib/referrals.js';

/* Daily: delete CIBIL requests older than 2 years and accounts unused for 2 years
   (database function fm_purge_expired, see supabase/migrations). */
export const GET = handle(async (request) => {
  const secret = process.env.CRON_SECRET || '';
  const auth = request.headers.get('authorization') || '';
  if (!secret || !safeEqual(auth, `Bearer ${secret}`)) return json(401, { error: 'unauthorized' });
  if (!supabaseConfigured()) return json(200, { skipped: 'database_not_configured' });
  const result = await rpc('fm_purge_expired');
  log('info', 'retention_done', result && typeof result === 'object' ? result : {});
  // referral records older than 2 years too (only once the referral tables exist; a failure here never blocks the rest)
  let referralsDeleted: number | null = null;
  if (referralsEnabled()) {
    try { referralsDeleted = Number(await rpc('fm_purge_referrals')) || 0; } catch { log('error', 'retention_referrals_failed', {}); }
  }
  return json(200, { ok: true, ...(result && typeof result === 'object' ? result : {}), ...(referralsDeleted !== null ? { referrals_deleted: referralsDeleted } : {}) });
});
