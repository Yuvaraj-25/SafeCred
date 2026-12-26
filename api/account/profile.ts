import { profileRow, requireAccount } from '../_lib/account.js';
import { handle, json, requireSameOrigin } from '../_lib/http.js';
import { upsertRow } from '../_lib/supabase.js';

/* Saves the logged-in user's profile into the profiles table. The row is built from the user's
   own Supabase record (verified with their access token), so a caller can only ever write
   their own row and only the known profile fields. */
export const POST = handle(async (request) => {
  requireSameOrigin(request);
  const user = await requireAccount(request, 'profile', 60);
  await upsertRow('profiles', profileRow(user), 'user_id');
  return json(200, { ok: true });
});
