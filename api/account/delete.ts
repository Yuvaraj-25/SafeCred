import { requireAccount } from '../_lib/account.js';
import { HttpError, handle, json, log, readJson, requireSameOrigin } from '../_lib/http.js';
import { rememberFirstReports } from '../_lib/referrals.js';
import { deleteAuthUser } from '../_lib/supabase.js';

/* "Delete my data": permanently removes the logged-in user's login. The database deletes their
   profile and every CIBIL request linked to the account with it (ON DELETE CASCADE). With referrals on, only the
   keyed one-way hashes of their paid reports' PAN and mobile number are kept first (referral_used). */
export const POST = handle(async (request) => {
  requireSameOrigin(request);
  const body = await readJson(request, 256);
  if (body.confirm !== 'DELETE') throw new HttpError(422, 'confirm_required', 'Type DELETE to confirm.');
  const user = await requireAccount(request, 'delete', 5);
  // with referrals on, a PAN or number that already had a report must not look new once the account is gone
  try {
    await rememberFirstReports(user.id);
  } catch {
    log('error', 'referral_used_save_failed', {});
    throw new HttpError(503, 'delete_unavailable', 'Could not delete your data right now. Please try again in a moment.');
  }
  await deleteAuthUser(user.id);
  log('info', 'account_deleted', {});
  return json(200, { deleted: true });
});
