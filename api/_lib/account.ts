import { rateLimit } from './guard.js';
import { HttpError, clientIp } from './http.js';
import { getStore } from './store.js';
import { bearerFrom, supabaseConfigured, userFromToken, type SupabaseUser } from './supabase.js';

/* Shared checks for /api/account/*: database set up, request not abusive, caller logged in. */
export async function requireAccount(request: Request, action: string, limit: number): Promise<SupabaseUser> {
  if (!supabaseConfigured()) throw new HttpError(503, 'database_unavailable', 'This service is not available right now.');
  try {
    await rateLimit(getStore(), `acct-${action}:${clientIp(request)}`, limit, 600);
  } catch (e) {
    if (e && (e as { status?: unknown }).status === 429) throw e; // a missing rate-limit store must not block account actions
  }
  const user = await userFromToken(bearerFrom(request));
  if (!user) throw new HttpError(401, 'not_signed_in', 'Please log in again.');
  return user;
}

const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

function mobile(v: unknown): string | null {
  const d = String(v || '').replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');
  return /^[6-9]\d{9}$/.test(d) ? d : null;
}

const KNOWN = ['fullName', 'mobile', 'email', 'city', 'language', 'employment', 'timeline', 'interests', 'bestTime', 'contactVia'];

/* Builds the profiles row from the user's own Supabase record (never from request input). */
export function profileRow(user: SupabaseUser): Record<string, unknown> {
  const md = user.user_metadata && typeof user.user_metadata === 'object' ? user.user_metadata : {};
  const p = md.profile && typeof md.profile === 'object' && !Array.isArray(md.profile) ? md.profile : {};
  const details: Record<string, unknown> = {};
  Object.keys(p).filter((k) => !KNOWN.includes(k) && /^[A-Za-z]{1,30}$/.test(k)).slice(0, 25).forEach((k) => {
    const v = p[k];
    if (typeof v === 'string') details[k] = v.slice(0, 200);
    else if (typeof v === 'number' && Number.isFinite(v)) details[k] = v;
    else if (Array.isArray(v)) details[k] = v.filter((x) => typeof x === 'string').slice(0, 20).map((x) => x.slice(0, 60));
  });
  // self-declared by the user: informational only, never use it to grant anything
  if (md.verification === 'pending' || md.verification === 'verified') details.claimed_verification = md.verification;
  const email = str(user.email, 254) || str(p.email, 254); // the verified login email wins over a typed one
  return {
    user_id: user.id,
    role: md.role === 'agent' ? 'agent' : 'customer',
    full_name: str(p.fullName, 80) || str(md.full_name, 80),
    mobile: mobile(p.mobile),
    email,
    city: str(p.city, 60),
    language: str(p.language, 10),
    employment: str(p.employment, 40),
    timeline: str(p.timeline, 20),
    interests: Array.isArray(p.interests) ? p.interests.filter((x: unknown) => typeof x === 'string').slice(0, 20).map((x: string) => x.slice(0, 30)) : [],
    best_time: str(p.bestTime, 20),
    contact_via: str(p.contactVia, 20),
    details,
    onboarded: md.onboarded === true,
    last_active_at: new Date().toISOString()
  };
}
