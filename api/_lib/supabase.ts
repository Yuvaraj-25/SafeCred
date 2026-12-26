import { HttpError, log } from './http.js';

/* Server-only Supabase access (never shipped to browsers).
   Uses the service_role key from SUPABASE_SERVICE_ROLE_KEY, which bypasses Row Level Security,
   so every caller here must already have decided what the request is allowed to touch. */

const URL_RE = /^https:\/\/[a-z0-9]{20}\.supabase\.co$/;
const TIMEOUT_MS = 6000;

export type SupabaseUser = { id: string; email?: unknown; user_metadata?: any; [k: string]: unknown };

function keyRole(key: string): 'service' | 'anon' | 'unknown' {
  if (key.startsWith('sb_secret_')) return 'service';
  if (key.startsWith('sb_publishable_')) return 'anon';
  const parts = key.split('.');
  if (parts.length !== 3) return 'unknown';
  try {
    const p = JSON.parse(Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    return p && p.role === 'service_role' ? 'service' : p && p.role === 'anon' ? 'anon' : 'unknown';
  } catch {
    return 'unknown';
  }
}

export function supabaseAdminConfig(env: Record<string, string | undefined> = process.env): { url: string; key: string } | null {
  const url = String(env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = String(env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!URL_RE.test(url) || !key || keyRole(key) !== 'service') return null;
  return { url, key };
}

export function supabaseConfigured(): boolean {
  return !!supabaseAdminConfig();
}

type CallOpts = { method?: string; body?: unknown; headers?: Record<string, string>; bearer?: string };

async function call(path: string, { method = 'GET', body, headers = {}, bearer }: CallOpts = {}): Promise<{ ok: boolean; status: number; data: any }> {
  const cfg = supabaseAdminConfig();
  if (!cfg) throw new HttpError(503, 'database_unavailable', 'This service is not available right now.');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(cfg.url + path, {
      method,
      headers: {
        apikey: cfg.key,
        authorization: 'Bearer ' + (bearer || cfg.key),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...headers
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ctrl.signal
    });
    const text = await res.text();
    let data: any = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    return { ok: res.ok, status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

/* Who is this? Verifies a Supabase access token with Supabase itself and returns the user,
   or null when the token is missing, expired or revoked. */
export async function userFromToken(token: unknown): Promise<SupabaseUser | null> {
  if (typeof token !== 'string' || token.length < 20 || token.length > 4096 || !/^[A-Za-z0-9._-]+$/.test(token)) return null;
  const r = await call('/auth/v1/user', { bearer: token });
  if (!r.ok || !r.data || typeof r.data.id !== 'string') return null;
  return r.data;
}

export function bearerFrom(request: Request): string | null {
  const h = request.headers.get('authorization') || '';
  const m = /^Bearer ([A-Za-z0-9._-]{20,4096})$/.exec(h);
  return m ? m[1] : null;
}

async function rest(path: string, opts: CallOpts): Promise<any> {
  const r = await call('/rest/v1/' + path, opts);
  if (!r.ok) {
    log('error', 'supabase_rest_failed', { path: path.split('?')[0], status: r.status, code: r.data && r.data.code });
    throw new HttpError(502, 'database_error', 'Could not save your details. Please try again.');
  }
  return r.data;
}

export function insertRow(table: string, row: Record<string, unknown>): Promise<any> {
  return rest(table, { method: 'POST', body: row, headers: { prefer: 'return=minimal' } });
}

// insert, or do nothing if a row with the same key is already there (a retry whose earlier try did get through)
export function insertRowOnce(table: string, row: Record<string, unknown>, onConflict: string): Promise<any> {
  return rest(`${table}?on_conflict=${encodeURIComponent(onConflict)}`, {
    method: 'POST', body: row, headers: { prefer: 'resolution=ignore-duplicates,return=minimal' }
  });
}

export function upsertRow(table: string, row: Record<string, unknown>, onConflict: string): Promise<any> {
  return rest(`${table}?on_conflict=${encodeURIComponent(onConflict)}`, {
    method: 'POST', body: row, headers: { prefer: 'resolution=merge-duplicates,return=minimal' }
  });
}

export function updateWhere(table: string, column: string, value: string, patch: Record<string, unknown>): Promise<any> {
  return rest(`${table}?${encodeURIComponent(column)}=eq.${encodeURIComponent(value)}`, {
    method: 'PATCH', body: patch, headers: { prefer: 'return=minimal' }
  });
}

// read rows; the caller builds the whole PostgREST query (select list, filters, order, limit)
export function selectRows(table: string, query: string): Promise<any> {
  return rest(`${table}?${query}`, { method: 'GET' });
}

export function rpc(fn: string, args: Record<string, unknown> = {}): Promise<any> {
  return rest(`rpc/${encodeURIComponent(fn)}`, { method: 'POST', body: args });
}

export async function deleteAuthUser(id: unknown): Promise<void> {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(400, 'bad_request', 'Invalid account.');
  const r = await call('/auth/v1/admin/users/' + id, { method: 'DELETE' });
  if (!r.ok && r.status !== 404) {
    log('error', 'supabase_delete_user_failed', { status: r.status });
    throw new HttpError(502, 'database_error', 'Could not delete your account right now. Please try again.');
  }
}
