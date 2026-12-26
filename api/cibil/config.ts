import { activeGateway, gatewayMode } from '../_lib/config.js';
import { razorpayConfigured } from '../_lib/razorpay.js';
import { turnstileSetup } from '../_lib/guard.js';
import { hasDataKey } from '../_lib/crypto.js';
import { storeConfigured } from '../_lib/store.js';
import { REFERRAL_DISCOUNT, WALLET_PER_ORDER, referralsEnabled } from '../_lib/referrals.js';
import { handle, json } from '../_lib/http.js';

export const GET = handle(async () => {
  // the security check is shown only when the server can verify it; with only the secret key set every order would be
  // refused, so payments show as unavailable instead of failing after the form is filled in
  const turnstile = turnstileSetup();
  const gateway = activeGateway();
  const enabled = razorpayConfigured() && storeConfigured() && hasDataKey() && turnstile !== 'secret_only';
  return json(200, {
    enabled,
    gateway,
    mode: gatewayMode(),
    turnstileSiteKey: turnstile === 'on' ? process.env.TURNSTILE_SITE_KEY || null : null,
    // refer a friend: only sent when on (the page then shows the code box and wallet); off, the answer is as before
    ...(enabled && referralsEnabled() ? { referrals: { discount: REFERRAL_DISCOUNT, walletPerOrder: WALLET_PER_ORDER } } : {})
  });
});
