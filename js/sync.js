// Cloud sync with Supabase, using its REST APIs directly (no SDK, so the app still loads offline).
//
// Model: local-first. IndexedDB (db.js) is the source of truth on each device. A sync:
//   1. pushes records with unsynced changes (dirty) to the `records` table, then
//   2. pulls rows changed on the server since the last pull (by server_updated_at).
// Conflicts: the copy with the newest updatedAt wins, both here and in the database trigger.

import * as db from './db.js';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

const SESSION_KEY = 'notecards.session';
const CURSOR_KEY = 'notecards.pullCursor';
const PULL_OVERLAP_MS = 30_000; // re-read a little history so rows committed out of order aren't missed
const PAGE = 1000;

export const configured = !!(SUPABASE_URL && SUPABASE_ANON_KEY);
const base = SUPABASE_URL.replace(/\/+$/, '');

// ---------- status ----------
// state: 'off' (not configured) | 'signed-out' | 'syncing' | 'synced' | 'offline' | 'error'
let status = { state: configured ? 'signed-out' : 'off', lastSync: null, error: null };
const statusListeners = new Set();
const remoteListeners = new Set();
export const getStatus = () => ({ ...status, user: session()?.user || null });
export function onStatus(fn) { statusListeners.add(fn); return () => statusListeners.delete(fn); }
export function onRemoteChange(fn) { remoteListeners.add(fn); return () => remoteListeners.delete(fn); }
function setStatus(patch) {
  status = { ...status, ...patch };
  statusListeners.forEach((fn) => fn(getStatus()));
}

// ---------- session ----------
function session() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY)); } catch { return null; }
}
function saveSession(s) {
  if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
  else localStorage.removeItem(SESSION_KEY);
}
export const isSignedIn = () => configured && !!session();

class AuthError extends Error {}

async function authRequest(path, body, token, method = 'POST') {
  const res = await fetch(`${base}/auth/v1/${path}`, {
    method,
    headers: { apikey: SUPABASE_ANON_KEY, 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body || {}),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new AuthError(json.error_description || json.msg || json.message || `Sign-in failed (${res.status})`);
  return json;
}

function storeAuth(json) {
  saveSession({
    access_token: json.access_token,
    refresh_token: json.refresh_token,
    expires_at: Date.now() + (json.expires_in || 3600) * 1000,
    user: { id: json.user.id, email: json.user.email },
  });
}

// Returns a valid access token, refreshing it when close to expiry.
let refreshing = null;
async function accessToken() {
  const s = session();
  if (!s) throw new AuthError('Not signed in');
  if (Date.now() < s.expires_at - 60_000) return s.access_token;
  refreshing ||= authRequest('token?grant_type=refresh_token', { refresh_token: s.refresh_token })
    .then((json) => { storeAuth(json); return json.access_token; })
    .catch((e) => {
      // Only a rejected refresh token means the session is over; network errors just retry later.
      if (e instanceof AuthError) {
        saveSession(null);
        setStatus({ state: 'signed-out', error: 'Signed out: please sign in again.' });
        throw new AuthError('Your sign-in has expired. Sign in again, then try once more.');
      }
      throw e;
    })
    .finally(() => { refreshing = null; });
  return refreshing;
}

export async function signIn(email, password) {
  storeAuth(await authRequest('token?grant_type=password', { email, password }));
  localStorage.removeItem(CURSOR_KEY);
  await db.markAllDirty(); // merge this device's existing cards into the account
  setStatus({ state: 'syncing', error: null });
  await syncNow();
}

// Returns 'signed-in' or 'confirm-email' (when the project requires email confirmation first).
export async function signUp(email, password) {
  // Supabase only honours redirect_to if it's in the project's allowed Redirect URLs; otherwise it uses the Site URL.
  const json = await authRequest(`signup?redirect_to=${linkReturnUrl()}`, { email, password });
  if (json.access_token) {
    storeAuth(json);
    localStorage.removeItem(CURSOR_KEY);
    await db.markAllDirty();
    await syncNow();
    return 'signed-in';
  }
  return 'confirm-email';
}

// Links in Supabase emails (confirm sign-up, reset password, change email) land on the app with
// details in the URL hash, e.g. #access_token=…&refresh_token=…&expires_in=…&type=recovery,
// or #message=… / #error=…. Turn that into a session, then clean the URL.
// Returns { message, recovery } (recovery: true means "let the user set a new password/email"),
// or null if the URL had nothing for us.
const linkReturnUrl = () => encodeURIComponent(location.origin + location.pathname);

export async function handleAuthRedirect() {
  const hash = location.hash.replace(/^#/, '');
  if (!configured || !/(^|&)(access_token|error|message)=/.test(hash)) return null;
  const p = new URLSearchParams(hash);
  history.replaceState(null, '', location.pathname + location.search + '#/');
  if (p.get('error')) return { message: `Link problem: ${p.get('error_description') || p.get('error')}` };
  // Halfway through an email change: Supabase confirms one address and waits for the other.
  if (!p.get('access_token')) return { message: p.get('message') };
  const type = p.get('type');
  try {
    const res = await fetch(`${base}/auth/v1/user`, {
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${p.get('access_token')}` },
    });
    if (!res.ok) throw new Error();
    const user = await res.json();
    const sameUser = session()?.user?.id === user.id;
    storeAuth({
      access_token: p.get('access_token'),
      refresh_token: p.get('refresh_token'),
      expires_in: Number(p.get('expires_in')) || 3600,
      user,
    });
    if (!sameUser) {
      // Signing in on this device for the first time: merge its cards into the account.
      localStorage.removeItem(CURSOR_KEY);
      await db.markAllDirty();
    }
    if (type === 'recovery') return { message: null, recovery: true };
    if (type === 'email_change') return { message: `Email changed to ${user.email}` };
    return { message: `Email confirmed, signed in as ${user.email}` };
  } catch {
    return { message: type === 'recovery' ? 'That reset link has expired. Request a new one.' : 'Link accepted. Sign in to start syncing.' };
  }
}

// Emails a link that signs the user in and lets them pick a new password (and/or email).
export async function requestPasswordReset(email) {
  await authRequest(`recover?redirect_to=${linkReturnUrl()}`, { email });
}

// Changes the signed-in user's password and/or email. A new email only takes effect once the
// user clicks the confirmation link Supabase sends (to the new address, and by default the old one too).
// Returns { emailPending: boolean }.
export async function updateAccount({ password, email }) {
  const body = {};
  if (password) body.password = password;
  const current = session()?.user?.email;
  if (email && email.toLowerCase() !== (current || '').toLowerCase()) body.email = email;
  if (!Object.keys(body).length) throw new Error('Nothing to change.');
  const user = await authRequest(`user?redirect_to=${linkReturnUrl()}`, body, await accessToken(), 'PUT');
  const emailPending = !!body.email && (user.email || '').toLowerCase() !== body.email.toLowerCase();
  if (body.email && !emailPending) saveSession({ ...session(), user: { ...session().user, email: user.email } });
  setStatus({}); // refresh the pill/account sheet with the current email
  return { emailPending };
}

// Uploads pending changes, then removes this device's copy. Refuses if the upload fails,
// so unsynced edits are never lost.
export async function signOut() {
  await syncNow();
  if ((await db.getDirty()).length) throw new Error("Some changes haven't uploaded yet. Connect to the internet and try again.");
  const s = session();
  if (s) authRequest('logout', {}, s.access_token).catch(() => {});
  saveSession(null);
  localStorage.removeItem(CURSOR_KEY);
  await db.clearAll();
  setStatus({ state: 'signed-out', lastSync: null, error: null });
  remoteListeners.forEach((fn) => fn());
}

// ---------- data ----------
async function rest(path, { method = 'GET', body, prefer } = {}) {
  const token = await accessToken();
  const res = await fetch(`${base}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(prefer ? { Prefer: prefer } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) { saveSession({ ...session(), expires_at: 0 }); } // force refresh next time
  if (!res.ok) {
    const json = await res.json().catch(() => ({}));
    throw new Error(json.message || `Sync request failed (${res.status})`);
  }
  return method === 'GET' ? res.json() : null;
}

async function push() {
  const dirty = await db.getDirty();
  const userId = session().user.id;
  for (let i = 0; i < dirty.length; i += 500) {
    const batch = dirty.slice(i, i + 500);
    await rest('records?on_conflict=user_id,id', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=minimal',
      body: batch.map(({ kind, rec }) => {
        const { dirty: _d, ...data } = rec;
        return { user_id: userId, id: rec.id, kind, data, updated_at: rec.updatedAt, deleted: !!rec.deleted };
      }),
    });
    await db.markClean(batch);
  }
  return dirty.length;
}

async function pull() {
  let cursor = localStorage.getItem(CURSOR_KEY);
  let changed = 0;
  for (;;) {
    // Postgres sends microseconds (…:01.123456+00:00); trim to milliseconds so every Safari can parse it.
    const cursorMs = cursor ? Date.parse(cursor.replace(/(\.\d{3})\d+/, '$1')) : NaN;
    const since = Number.isFinite(cursorMs) ? new Date(cursorMs - PULL_OVERLAP_MS).toISOString() : null;
    const filter = since ? `&server_updated_at=gt.${encodeURIComponent(since)}` : '';
    const rows = await rest(`records?select=id,kind,data,updated_at,deleted,server_updated_at${filter}&order=server_updated_at.asc&limit=${PAGE}`);
    changed += await db.applyRemote(rows.map((r) => ({
      kind: r.kind,
      rec: { ...r.data, id: r.id, updatedAt: Number(r.updated_at), deleted: r.deleted },
    })));
    if (rows.length) {
      const newest = rows[rows.length - 1].server_updated_at;
      if (newest === cursor && rows.length === PAGE) break; // safety: no progress possible
      cursor = newest;
      localStorage.setItem(CURSOR_KEY, cursor);
    }
    if (rows.length < PAGE) break;
  }
  return changed;
}

let running = null;
let again = false;
export function syncNow() {
  if (!isSignedIn()) return Promise.resolve();
  if (running) { again = true; return running; }
  running = (async () => {
    do {
      again = false;
      setStatus({ state: 'syncing' });
      try {
        await push();
        const changed = await pull();
        setStatus({ state: 'synced', lastSync: Date.now(), error: null });
        if (changed) remoteListeners.forEach((fn) => fn());
      } catch (e) {
        if (!isSignedIn()) return;
        const offline = !navigator.onLine || e instanceof TypeError; // fetch network failure
        setStatus({ state: offline ? 'offline' : 'error', error: offline ? null : e.message });
        return;
      }
    } while (again);
  })().finally(() => { running = null; });
  return running;
}

// ---------- scheduling ----------
let pushTimer = null;
export function start() {
  if (!configured) return;
  if (isSignedIn()) setStatus({ state: 'synced' });
  db.onLocalChange(() => {
    clearTimeout(pushTimer);
    pushTimer = setTimeout(syncNow, 1500);
  });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncNow(); });
  window.addEventListener('online', syncNow);
  setInterval(() => { if (document.visibilityState === 'visible') syncNow(); }, 60_000);
  syncNow();
}
