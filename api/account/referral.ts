import { requireAccount } from '../_lib/account.js';
import { HttpError, handle, json, log, requireSameOrigin } from '../_lib/http.js';
import { REFERRAL_DISCOUNT, REFERRAL_MONTHLY_CAP, REFERRAL_REWARD, WALLET_PER_ORDER, canRefer, codeFor, referralsEnabled, rewardsThisMonth, walletBalance } from '../_lib/referrals.js';

/* Refer a friend, for the logged-in account only: its referral code (made after its first paid report), wallet
   balance and this month's rewards. The account id comes from the verified login, never from the request. */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const POST = handle(async (request) => {
  requireSameOrigin(request);
  if (!referralsEnabled()) return json(200, { enabled: false });
  const user = await requireAccount(request, 'referral', 60);
  if (!UUID_RE.test(user.id)) throw new HttpError(401, 'not_signed_in', 'Please log in again.');
  try {
    const eligible = await canRefer(user.id);
    const [code, balance, month] = await Promise.all([
      eligible ? codeFor(user.id) : Promise.resolve(null),
      walletBalance(user.id),
      eligible ? rewardsThisMonth(user.id) : Promise.resolve(0)
    ]);
    return json(200, {
      enabled: true,
      eligible,
      code,
      balance: Math.max(0, balance),
      discount: REFERRAL_DISCOUNT,
      reward: REFERRAL_REWARD,
      walletPerOrder: WALLET_PER_ORDER,
      monthRewards: Math.min(month, REFERRAL_MONTHLY_CAP),
      monthlyCap: REFERRAL_MONTHLY_CAP
    });
  } catch (e) {
    if (e instanceof HttpError && e.status !== 502) throw e;
    log('error', 'referral_info_failed', {});
    throw new HttpError(503, 'referral_unavailable', 'Your referral details could not be loaded right now. Please try again later.');
  }
});
