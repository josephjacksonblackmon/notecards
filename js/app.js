import * as db from './db.js';
import * as sync from './sync.js';
import * as srs from './srs.js';
import * as quiz from './quiz.js';

const app = document.getElementById('app');

// ---------- helpers ----------
const esc = (s = '') =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const go = (hash) => { location.hash = hash; };

// What each level is called, what it contains, and where it links.
const LEVEL = {
  folders: { noun: 'folder', route: (r) => `#/folder/${r.id}` },
  sets: { noun: 'set', route: (r) => `#/set/${r.id}` },
};

// ---------- modal UI (form, confirm, action sheet) ----------
let closeActiveOverlay = null;

// Returns null if a sheet is already open (e.g. Enter on a still-focused "+ New" button), so sheets never stack.
function overlay(innerHtml, onClose) {
  if (document.querySelector('.overlay')) { onClose(null); return null; }
  document.activeElement?.blur?.();
  const el = document.createElement('div');
  el.className = 'overlay';
  el.innerHTML = innerHtml;
  document.body.appendChild(el);
  document.body.classList.add('modal-open');
  const close = (val) => {
    if (!el.isConnected) return;
    closeActiveOverlay = null;
    el.remove();
    document.body.classList.remove('modal-open');
    document.removeEventListener('keydown', onKey);
    onClose(val);
    if (refreshPending) setTimeout(refreshFromRemote, 0);
  };
  const onKey = (e) => { if (e.key === 'Escape') close(null); };
  document.addEventListener('keydown', onKey);
  el.addEventListener('click', (e) => { if (e.target === el) close(null); });
  closeActiveOverlay = () => close(null);
  return { el, close };
}

// fields: [{ name, label, type: 'text'|'textarea'|'email'|'password', value, placeholder, autocomplete }]
// extraButton: optional label for a second submit button (e.g. "Save & add another"); result.extra === true when used.
// onSubmit: optional async (values) => any. The sheet stays open showing the error if it throws.
// note: optional text shown under the title.
// links: optional [{ label, value }] text buttons under the fields; picking one closes the sheet with
//   { link: value, ...current field values }.
function openForm({ title, fields, submitLabel = 'Save', extraButton, onSubmit, note, links = [] }) {
  return new Promise((resolve) => {
    const fieldHtml = fields.map((f) => {
      const common = `name="${f.name}" id="f-${f.name}" placeholder="${esc(f.placeholder || '')}" ${f.required === false ? '' : 'required'}`;
      const input = f.type === 'textarea'
        ? `<textarea ${common} rows="4">${esc(f.value || '')}</textarea>`
        : `<input type="${f.type || 'text'}" ${common} value="${esc(f.value || '')}" autocomplete="${f.autocomplete || 'off'}" maxlength="200"${f.type === 'email' ? ' autocapitalize="off" spellcheck="false" inputmode="email"' : ''}${f.noCaps ? ' autocapitalize="off" autocorrect="off" spellcheck="false"' : ''}>`;
      if (f.type === 'password') {
        // A Show button, so a typo in a masked password is visible before it's saved.
        return `<label for="f-${f.name}">${esc(f.label)}</label>
          <div class="pw-wrap">${input}<button type="button" class="pw-toggle" data-pw="${f.name}" aria-label="Show password" aria-pressed="false">Show</button></div>`;
      }
      return `<label for="f-${f.name}">${esc(f.label)}</label>${input}`;
    }).join('');
    const o = overlay(`
      <form class="sheet" novalidate>
        <h2>${esc(title)}</h2>
        ${note ? `<p class="sheet-note">${esc(note)}</p>` : ''}
        ${fieldHtml}
        ${links.map((l, i) => `<button type="button" class="link-btn" data-link="${i}">${esc(l.label)}</button>`).join('')}
        <p class="form-error" hidden></p>
        <div class="sheet-actions">
          <button type="button" class="btn" data-act="cancel">Cancel</button>
          <button type="submit" class="btn primary">${esc(submitLabel)}</button>
          ${extraButton ? `<button type="submit" class="btn extra" data-extra="1">${esc(extraButton)}</button>` : ''}
        </div>
      </form>`, resolve);
    if (!o) return;
    const { el, close } = o;
    const form = el.querySelector('form');
    let extra = false;
    form.querySelectorAll('[type=submit]').forEach((b) => b.addEventListener('click', () => { extra = !!b.dataset.extra; }));
    el.querySelector('[data-act=cancel]').onclick = () => close(null);
    form.querySelectorAll('[data-pw]').forEach((b) => (b.onclick = () => {
      const input = form.elements[b.dataset.pw];
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      b.textContent = show ? 'Hide' : 'Show';
      b.setAttribute('aria-pressed', show);
      b.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    }));
    form.querySelectorAll('[data-link]').forEach((b) => (b.onclick = () => {
      const values = {};
      for (const f of fields) values[f.name] = f.type === 'password' ? '' : form.elements[f.name].value.trim();
      close({ ...values, link: links[+b.dataset.link].value });
    }));
    const err = form.querySelector('.form-error');
    let busy = false;
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (busy) return;
      const values = {};
      for (const f of fields) {
        const v = form.elements[f.name].value;
        values[f.name] = f.type === 'password' ? v : v.trim();
      }
      const missing = fields.find((f) => f.required !== false && !values[f.name]);
      if (missing) {
        err.textContent = `${missing.label} can't be empty.`;
        err.hidden = false;
        form.elements[missing.name].focus();
        return;
      }
      const result = { ...values, extra };
      if (onSubmit) {
        busy = true;
        err.hidden = true;
        form.querySelectorAll('button').forEach((b) => (b.disabled = true));
        try {
          result.value = await onSubmit(result);
        } catch (ex) {
          err.textContent = ex.message || String(ex);
          err.hidden = false;
          return;
        } finally {
          busy = false;
          form.querySelectorAll('button').forEach((b) => (b.disabled = false));
        }
      }
      close(result);
    });
    // Submit single-line forms with Enter; textareas keep Enter for newlines (Cmd/Ctrl+Enter submits).
    form.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); form.requestSubmit(); }
    });
    // Focus synchronously so iOS Safari opens the keyboard (it only does so inside the tap's handler).
    const first = form.elements[fields[0].name];
    first.focus();
    if (first.tagName === 'INPUT') first.select(); // renaming: typing replaces the old name
    else first.setSelectionRange(first.value.length, first.value.length); // editing: cursor at end
  });
}

function confirmDialog(message, okLabel = 'Delete') {
  return new Promise((resolve) => {
    const o = overlay(`
      <div class="sheet" role="alertdialog">
        <p class="confirm-msg">${esc(message)}</p>
        <div class="sheet-actions">
          <button type="button" class="btn" data-act="no">Cancel</button>
          <button type="button" class="btn danger" data-act="yes">${esc(okLabel)}</button>
        </div>
      </div>`, (v) => resolve(!!v));
    if (!o) return;
    const { el, close } = o;
    el.querySelector('[data-act=no]').onclick = () => close(false);
    el.querySelector('[data-act=yes]').onclick = () => close(true);
  });
}

function alertDialog(message) {
  return new Promise((resolve) => {
    const o = overlay(`
      <div class="sheet" role="alertdialog">
        <p class="confirm-msg">${esc(message)}</p>
        <div class="sheet-actions"><button type="button" class="btn primary" data-act="ok">OK</button></div>
      </div>`, () => resolve());
    if (!o) return;
    o.el.querySelector('[data-act=ok]').onclick = () => o.close(true);
  });
}

function actionSheet(title, actions, subtitle) {
  return new Promise((resolve) => {
    const o = overlay(`
      <div class="sheet menu">
        <h2>${esc(title)}</h2>
        ${subtitle ? `<p class="sheet-note">${esc(subtitle)}</p>` : ''}
        ${actions.map((a, i) => `<button type="button" class="btn block ${a.danger ? 'danger' : ''}" data-i="${i}">${esc(a.label)}</button>`).join('')}
        <button type="button" class="btn block" data-act="cancel">Cancel</button>
      </div>`, resolve);
    if (!o) return;
    const { el, close } = o;
    el.querySelectorAll('[data-i]').forEach((b) => (b.onclick = () => close(actions[+b.dataset.i].value)));
    el.querySelector('[data-act=cancel]').onclick = () => close(null);
  });
}

function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2200);
}

// ---------- cloud sync UI ----------
const SYNC_LABEL = { 'signed-out': 'Sign in to sync', syncing: 'Syncing…', synced: 'Synced', offline: 'Offline', error: 'Sync error' };

function syncPill() {
  const st = sync.getStatus();
  return `<button class="sync-pill" data-sync="${st.state}" aria-label="Cloud sync: ${SYNC_LABEL[st.state] || ''}">
    <span class="dot"></span><span class="sync-text">${SYNC_LABEL[st.state] || ''}</span></button>`;
}

function updateSyncPills() {
  document.querySelectorAll('.sync-pill').forEach((el) => { el.outerHTML = syncPill(); });
}

function timeAgo(t) {
  if (!t) return 'not yet';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 10) return 'just now';
  if (s < 60) return `${s} seconds ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return new Date(t).toLocaleString();
}

const looksLikeEmail = (v) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v);

async function accountSheet() {
  const st = sync.getStatus();
  if (!st.user) return signInSheet();
  const who = st.user.username ? `@${st.user.username}` : st.user.email;
  const syncLine = st.state === 'error' ? `Last sync failed: ${st.error}`
    : st.state === 'offline' ? "You're offline. Changes are saved here and will sync when you reconnect."
    : `Last synced ${timeAgo(st.lastSync)}.`;
  const detail = st.user.username ? `${st.user.email}. ${syncLine}` : syncLine;
  const choice = await actionSheet(who, [
    ...(st.user.username ? [] : [{ label: 'Choose a username', value: 'change' }]),
    { label: 'Sync now', value: 'sync' },
    { label: st.user.username ? 'Change username, email or password' : 'Change email or password', value: 'change' },
    { label: 'Sign out', value: 'signout', danger: true },
  ], detail);
  if (choice === 'change') {
    await changeAccountSheet({ recovery: false });
  } else if (choice === 'sync') {
    await sync.syncNow();
    const after = sync.getStatus();
    toast(after.state === 'synced' ? 'Synced' : after.error || "Couldn't sync right now");
  } else if (choice === 'signout') {
    if (!(await confirmDialog('Sign out? Your cards stay in your account and are removed from this device until you sign in again.', 'Sign out'))) return;
    try {
      await sync.signOut();
      toast('Signed out');
      go('#/');
      route();
    } catch (e) {
      await alertDialog(e.message);
    }
  }
}

async function signInSheet(login = '') {
  const res = await openForm({
    title: 'Sync across devices',
    note: 'Sign in to keep your folders and cards in sync on all your devices. Cards already on this device are added to your account.',
    fields: [
      { name: 'login', label: 'Email or username', type: 'text', noCaps: true, autocomplete: 'username', value: login, placeholder: 'you@example.com or username' },
      { name: 'password', label: 'Password', type: 'password', autocomplete: 'current-password', placeholder: 'Your password' },
    ],
    submitLabel: 'Sign in',
    links: [
      { label: 'Forgot password? Change email?', value: 'forgot' },
      { label: 'New here? Create an account', value: 'signup' },
    ],
    onSubmit: (v) => sync.signIn(v.login, v.password),
  });
  if (res?.link === 'forgot') return forgotSheet(looksLikeEmail(res.login) ? res.login : '');
  if (res?.link === 'signup') return signUpSheet(looksLikeEmail(res.login) ? { email: res.login } : { username: res.login });
  if (res) {
    const u = sync.getStatus().user;
    toast(u?.username ? `Signed in as @${u.username}` : 'Signed in, syncing');
    route();
    if (u && !u.username) setTimeout(() => toast('Tip: choose a username from the sync menu'), 2400);
  }
}

async function signUpSheet({ username = '', email = '' } = {}) {
  const res = await openForm({
    title: 'Create an account',
    note: `Pick a username; you can sign in with it or your email. ${sync.USERNAME_RULE}`,
    fields: [
      { name: 'username', label: 'Username', type: 'text', noCaps: true, autocomplete: 'username', value: sync.normalizeUsername(username), placeholder: 'e.g. jackson_b' },
      { name: 'email', label: 'Email', type: 'email', autocomplete: 'email', value: email, placeholder: 'you@example.com' },
      { name: 'password', label: 'Password', type: 'password', autocomplete: 'new-password', placeholder: 'At least 6 characters' },
    ],
    submitLabel: 'Create account',
    links: [{ label: 'Already have an account? Sign in', value: 'signin' }],
    onSubmit: (v) => {
      if (!sync.validUsername(sync.normalizeUsername(v.username))) throw new Error(sync.USERNAME_RULE);
      if (!looksLikeEmail(v.email)) throw new Error('Enter a valid email address.');
      if (v.password.length < 6) throw new Error('Password must be at least 6 characters.');
      return sync.signUp(v.email, v.password, v.username);
    },
  });
  if (res?.link === 'signin') return signInSheet(res.username || res.email);
  if (res?.value === 'confirm-email') {
    await alertDialog(`Welcome, @${sync.normalizeUsername(res.username)}! We sent a confirmation link to ${res.email}. Open it, then come back and sign in with your username or email.`);
  } else if (res?.value === 'signed-in') {
    toast(`Signed in as @${sync.normalizeUsername(res.username)}`);
    route();
  }
}

// Step 1 of a reset: email a link that signs the user in on this device.
async function forgotSheet(email = '') {
  const res = await openForm({
    title: 'Reset password or email',
    note: "Enter the email you signed up with (not your username). We'll send a link that signs you in, then you can set a new password, change your email, or both.",
    fields: [{ name: 'email', label: 'Account email', type: 'email', autocomplete: 'email', value: email, placeholder: 'you@example.com' }],
    submitLabel: 'Send link',
    onSubmit: (v) => {
      if (!looksLikeEmail(v.email)) throw new Error('Enter a valid email address.');
      return sync.requestPasswordReset(v.email);
    },
  });
  if (!res) return;
  await alertDialog(`If there's an account for ${res.email}, a reset link is on its way. Open it on this device, in the same browser you're using now. If you added Notecards to your Home Screen, open the link in Safari and reset there; the Home Screen app then signs in with the new password.`);
}

// Step 2 (after the reset link), or "Change username, email or password" while signed in.
async function changeAccountSheet({ recovery }) {
  const st = sync.getStatus();
  if (!st.user) return;
  const hadUsername = !!st.user.username;
  const usernameField = {
    name: 'username', label: 'Username', type: 'text', noCaps: true, autocomplete: 'username',
    value: st.user.username || '', placeholder: hadUsername ? '' : 'Choose a username (optional)', required: false,
  };
  const passwordField = { name: 'password', label: 'New password', type: 'password', autocomplete: 'new-password', placeholder: 'At least 6 characters', required: recovery };
  const emailField = { name: 'email', label: 'Email', type: 'email', autocomplete: 'email', value: st.user.email };
  const res = await openForm({
    title: recovery ? 'Set a new password' : hadUsername ? 'Change username, email or password' : 'Change email or password',
    note: recovery
      ? `You're signed in as ${st.user.email}. Choose a new password. You can change your email or username here too.`
      : `Leave the password blank to keep your current one. ${sync.USERNAME_RULE}`,
    fields: recovery ? [passwordField, usernameField, emailField] : [usernameField, passwordField, emailField],
    submitLabel: 'Save',
    onSubmit: (v) => {
      const username = sync.normalizeUsername(v.username);
      if (hadUsername && !username) throw new Error("Usernames can be changed but not removed.");
      if (username && !sync.validUsername(username)) throw new Error(sync.USERNAME_RULE);
      if (v.password && v.password.length < 6) throw new Error('Password must be at least 6 characters.');
      if (!looksLikeEmail(v.email)) throw new Error('Enter a valid email address.');
      return sync.updateAccount({ password: v.password, email: v.email, username: username || undefined });
    },
  });
  if (!res) {
    if (recovery) toast('Password unchanged. You can change it later from the sync menu.');
    return;
  }
  const done = [];
  const newName = sync.normalizeUsername(res.username);
  if (newName && newName !== (st.user.username || '')) done.push(`Username set to @${newName}.`);
  if (res.password) done.push('Password updated.');
  if (res.value.emailPending) done.push(`To finish changing your email to ${res.email}, click the confirmation link we sent there. Supabase may also send one to your current address; confirm both. Until then, sign in with ${st.user.email}.`);
  else if (res.email.toLowerCase() !== st.user.email.toLowerCase()) done.push(`Email changed to ${res.email}.`);
  await alertDialog(done.join(' ') || 'Saved.');
  sync.syncNow();
}

// Another device changed something: redraw the current screen, but never under an open sheet
// or in the middle of a study session.
let refreshPending = false;
function refreshFromRemote() {
  if (document.querySelector('.overlay') || /^#\/(study|review|quiz)\//.test(location.hash)) { refreshPending = true; return; }
  if (/^#\/(explore|u\/)/.test(location.hash)) return; // these show other people's data, not this device's
  refreshPending = false;
  route({ keepScroll: true });
}

document.addEventListener('click', (e) => {
  if (e.target.closest('.sync-pill')) accountSheet();
});

// ---------- layout ----------
function header({ title, back, crumbs = [], actions = '' }) {
  const crumbHtml = crumbs.length
    ? `<nav class="crumbs">${crumbs.map((c) => `<a href="${c.href}">${esc(c.label)}</a>`).join('<span>›</span>')}</nav>`
    : '';
  return `
    <header class="topbar">
      ${back ? `<a class="nav-back" href="${back}" aria-label="Back">‹</a>` : '<span class="nav-back-spacer"></span>'}
      <div class="titles">${crumbHtml}<h1>${esc(title)}</h1></div>
      <div class="top-actions">${sync.configured ? syncPill() : ''}${actions}</div>
    </header>`;
}

// Generic list screen for folders (home) and sets (inside a folder).
async function renderLevel({ kind, parentKey, parentId, title, back, crumbs, emptyHint, childKind, childNoun, headerActions = '', footer = '' }) {
  const rows = await db.list(kind, parentId);
  const counts = childKind ? await Promise.all(rows.map((r) => db.count(childKind, r.id))) : [];
  const { noun } = LEVEL[kind];
  app.innerHTML = `
    ${header({ title, back, crumbs, actions: headerActions })}
    <main class="content">
      ${rows.length ? `<ul class="list">${rows.map((r, i) => `
        <li class="row">
          <a class="row-main" href="${LEVEL[kind].route(r)}">
            <span class="row-title">${esc(r.name)}</span>
            <span class="row-sub">${plural(counts[i], childNoun)}${r.public ? ' · <span class="badge">Public</span>' : ''}</span>
          </a>
          <button class="icon-btn" data-menu="${r.id}" aria-label="Options for ${esc(r.name)}">⋯</button>
        </li>`).join('')}</ul>`
        : `<div class="empty"><p>${esc(emptyHint)}</p></div>`}
      ${footer}
    </main>
    <button class="fab" id="add">+ New ${noun}</button>`;

  document.getElementById('add').onclick = async () => {
    const v = await openForm({ title: `New ${noun}`, fields: [{ name: 'name', label: 'Name', placeholder: `${noun[0].toUpperCase()}${noun.slice(1)} name` }], submitLabel: 'Create' });
    if (!v) return;
    await db.create(kind, parentKey ? { name: v.name, [parentKey]: parentId } : { name: v.name });
    route();
  };
  app.querySelectorAll('[data-menu]').forEach((btn) => (btn.onclick = async () => {
    const rec = rows.find((r) => r.id === btn.dataset.menu);
    const choice = await actionSheet(rec.name, [
      { label: 'Rename', value: 'rename' },
      ...(kind === 'sets' ? [{ label: rec.public ? 'Make private' : 'Make public', value: 'visibility' }] : []),
      { label: `Delete ${noun}`, value: 'delete', danger: true },
    ]);
    if (choice === 'visibility') {
      if (await setVisibility(rec, !rec.public)) route({ keepScroll: true });
    } else if (choice === 'rename') {
      const v = await openForm({ title: `Rename ${noun}`, fields: [{ name: 'name', label: 'Name', value: rec.name }] });
      if (v) { await db.update(kind, rec.id, { name: v.name }); route(); }
    } else if (choice === 'delete') {
      const below = { folders: ' and all its sets and cards', sets: ' and all its cards' }[kind];
      if (await confirmDialog(`Delete "${rec.name}"${below}? This can't be undone.`)) {
        await db.remove(kind, rec.id);
        route();
      }
    }
  }));
}

// Walks up from a record to build breadcrumbs.
async function ancestry(kind, id) {
  const chain = [];
  let k = kind, rec = await db.get(kind, id);
  if (!rec) return null;
  const parentOf = { cards: ['sets', 'setId'], sets: ['folders', 'folderId'] };
  const all = { [kind]: rec };
  while (parentOf[k]) {
    const [pk, field] = parentOf[k];
    const parent = await db.get(pk, rec[field]);
    if (!parent) break;
    all[pk] = parent; k = pk; rec = parent;
  }
  if (all.folders) chain.push({ label: all.folders.name, href: `#/folder/${all.folders.id}` });
  if (all.sets) chain.push({ label: all.sets.name, href: `#/set/${all.sets.id}` });
  return { all, chain };
}

// ---------- screens ----------
async function homeScreen() {
  await renderLevel({
    kind: 'folders', parentKey: null, parentId: undefined,
    title: 'Folders', emptyHint: 'No folders yet. Create one (e.g. "Biology 101") to hold your sets.',
    childKind: 'sets', childNoun: 'set',
    headerActions: '<a class="icon-btn" href="#/explore" aria-label="Find public sets">⌕</a><button class="icon-btn" id="more" aria-label="Backup and restore">⋯</button>',
  });
  document.getElementById('more').onclick = async () => {
    const choice = await actionSheet('Backup', [
      { label: 'Export all data (JSON)', value: 'export' },
      { label: 'Import from backup…', value: 'import' },
    ]);
    if (choice === 'export') exportData();
    if (choice === 'import') importData();
  };
}

async function folderScreen(id) {
  const a = await ancestry('folders', id);
  if (!a) return notFound();
  await renderLevel({
    kind: 'sets', parentKey: 'folderId', parentId: id,
    title: a.all.folders.name, back: '#/', crumbs: [{ label: 'Folders', href: '#/' }],
    emptyHint: 'No sets in this folder yet. A set is a deck of notecards.',
    childKind: 'cards', childNoun: 'card',
  });
}

// ---------- stars ----------
// A star is a field on the card (starred: true), so it syncs like any edit.
// "Starred only" is remembered per set on this device and limits Study, Shuffle and Quiz.
const starOnlyKey = (setId) => `notecards.starOnly.${setId}`;
const starOnly = (setId) => localStorage.getItem(starOnlyKey(setId)) === '1';
function setStarOnly(setId, on) {
  if (on) localStorage.setItem(starOnlyKey(setId), '1');
  else localStorage.removeItem(starOnlyKey(setId));
}
// The cards to study: the starred ones when "Starred only" is on and there are any.
function studyCards(setId, cards) {
  const starred = cards.filter((c) => c.starred);
  return starOnly(setId) && starred.length ? starred : cards;
}
async function setStarred(cardId, starred) {
  await db.update('cards', cardId, { starred: !!starred });
}
const starIcon = (on) => (on ? '★' : '☆');

async function setScreen(id) {
  const a = await ancestry('sets', id);
  if (!a) return notFound();
  const set = a.all.sets;
  const cards = await db.list('cards', id);
  const progress = await db.getProgress(cards.map((c) => c.id));
  const now = Date.now();
  const dueCount = cards.filter((c) => srs.isDue(progress.get(c.id), now)).length;
  const newCount = Math.min(srs.NEW_PER_SESSION, cards.filter((c) => srs.isNew(progress.get(c.id))).length);
  const reviewCount = dueCount + newCount;
  const nextDue = Math.min(...cards.map((c) => progress.get(c.id)).filter((p) => p && !srs.isNew(p)).map((p) => p.due));
  const reviewNote = !cards.length ? ''
    : reviewCount ? [dueCount && `${dueCount} due`, newCount && `${newCount} new`].filter(Boolean).join(' · ')
    : Number.isFinite(nextDue) ? `All caught up. Next review ${dayLabel(nextDue)}.` : '';
  const parentHref = a.chain[a.chain.length - 2]?.href || '#/';
  const dis = (on) => (on ? '' : 'disabled" aria-disabled="true');
  const starredCount = cards.filter((c) => c.starred).length;
  const onlyStarred = starOnly(id) && starredCount > 0;
  app.innerHTML = `
    ${header({ title: set.name, back: parentHref, crumbs: a.chain.slice(0, -1) })}
    <main class="content">
      <div class="set-bar">
        <span>${plural(cards.length, 'card')}</span>
        ${cards.length ? `<div class="star-filter">
          <button class="chip star-chip" id="star-only" aria-pressed="${onlyStarred}"${starredCount ? '' : ' disabled'}>★ Starred only <span id="star-count">(${starredCount})</span></button>
          <span class="muted small" id="star-note">${onlyStarred ? `Study, Shuffle and Quiz use your ${plural(starredCount, 'starred card')}.` : starredCount ? '' : 'Tap ☆ on a card to star it.'}</span>
        </div>` : ''}
        <div class="set-actions">
          <a class="btn ${dis(cards.length)}" href="#/study/${id}">Study</a>
          <a class="btn ${dis(cards.length)}" href="#/study/${id}/shuffle">Shuffle</a>
          <button class="btn" id="quiz"${cards.length ? '' : ' disabled'}>Quiz</button>
          <a class="btn primary ${dis(reviewCount)}" href="#/review/${id}">Review${reviewCount ? ` (${reviewCount})` : ''}</a>
        </div>
      </div>
      <div class="visibility-row">
        <button class="chip" id="visibility" aria-pressed="${!!set.public}">${set.public ? '🌐 Public' : '🔒 Private'}</button>
        <span class="muted small">${set.public ? 'Anyone can find and study this set.' : 'Only you can see this set.'}</span>
        ${set.public ? '<button class="link-btn inline" id="share-link">Share link</button>' : ''}
      </div>
      ${reviewNote ? `<p class="review-note">${esc(reviewNote)}${progress.size ? ' · <button class="link-btn inline" id="reset-progress">Reset progress</button>' : ''}</p>` : ''}
      ${cards.length ? `<ul class="cards">${cards.map((c) => `
        <li class="card-row${c.starred ? ' starred' : ''}" data-card="${c.id}" tabindex="0" role="button" aria-label="Edit card">
          <div class="card-side"><span class="side-label">Front</span><p>${esc(c.front)}</p></div>
          <div class="card-side"><span class="side-label">Back</span><p>${esc(c.back)}</p></div>
          <button class="row-star" data-star="${c.id}" aria-pressed="${!!c.starred}" aria-label="${c.starred ? 'Unstar card' : 'Star card'}">${starIcon(c.starred)}</button>
        </li>`).join('')}</ul>`
        : '<div class="empty"><p>No cards yet. Add your first card with a front (question/term) and a back (answer/definition).</p></div>'}
    </main>
    <button class="fab" id="add">+ New card</button>`;

  const cardFields = (c = {}) => [
    { name: 'front', label: 'Front', type: 'textarea', value: c.front, placeholder: 'Term or question' },
    { name: 'back', label: 'Back', type: 'textarea', value: c.back, placeholder: 'Definition or answer' },
  ];
  document.getElementById('add').onclick = async () => {
    for (;;) {
      const v = await openForm({ title: 'New card', fields: cardFields(), submitLabel: 'Save', extraButton: 'Save & add another' });
      if (!v) break;
      await db.create('cards', { setId: id, front: v.front, back: v.back });
      if (!v.extra) break;
      toast('Card saved');
    }
    route();
  };
  const editCard = async (cardId) => {
    const c = cards.find((x) => x.id === cardId);
    const choice = await actionSheet('Card', [
      { label: 'Edit card', value: 'edit' },
      { label: 'Delete card', value: 'delete', danger: true },
    ]);
    if (choice === 'edit') {
      const v = await openForm({ title: 'Edit card', fields: cardFields(c) });
      if (v) { await db.update('cards', c.id, { front: v.front, back: v.back }); route(); }
    } else if (choice === 'delete' && (await confirmDialog('Delete this card?'))) {
      await db.remove('cards', c.id);
      route();
    }
  };
  document.getElementById('quiz').onclick = () => pickQuiz(studyCards(id, cards), `#/quiz/${id}`, cards);
  const refreshStarUi = () => {
    const n = cards.filter((c) => c.starred).length;
    const chip = document.getElementById('star-only');
    if (!chip) return;
    if (!n && starOnly(id)) setStarOnly(id, false);
    const on = starOnly(id) && n > 0;
    chip.disabled = !n;
    chip.setAttribute('aria-pressed', on);
    document.getElementById('star-count').textContent = `(${n})`;
    document.getElementById('star-note').textContent = on ? `Study, Shuffle and Quiz use your ${plural(n, 'starred card')}.` : n ? '' : 'Tap ☆ on a card to star it.';
  };
  document.getElementById('star-only')?.addEventListener('click', () => { setStarOnly(id, !starOnly(id)); refreshStarUi(); });
  app.querySelectorAll('[data-star]').forEach((btn) => {
    btn.onclick = async (e) => {
      e.stopPropagation(); // don't open the edit menu
      const c = cards.find((x) => x.id === btn.dataset.star);
      c.starred = !c.starred;
      btn.textContent = starIcon(c.starred);
      btn.setAttribute('aria-pressed', c.starred);
      btn.setAttribute('aria-label', c.starred ? 'Unstar card' : 'Star card');
      btn.closest('.card-row').classList.toggle('starred', c.starred);
      refreshStarUi();
      await setStarred(c.id, c.starred);
    };
    btn.onkeydown = (e) => e.stopPropagation();
  });
  document.getElementById('visibility').onclick = async () => {
    if (await setVisibility(set, !set.public)) route({ keepScroll: true });
  };
  document.getElementById('share-link')?.addEventListener('click', () => shareSet(set));
  document.getElementById('reset-progress')?.addEventListener('click', async () => {
    if (!(await confirmDialog('Reset review progress for this set? Every card goes back to "new". Your cards themselves are kept.', 'Reset'))) return;
    await db.resetProgress(cards.map((c) => c.id));
    route({ keepScroll: true });
  });
  app.querySelectorAll('[data-card]').forEach((el) => {
    el.onclick = () => editCard(el.dataset.card);
    el.onkeydown = (e) => { if (e.key === 'Enter') editCard(el.dataset.card); };
  });
}

let studyCleanup = null;
async function studyScreen(id, opt) {
  const set = await db.get('sets', id);
  if (!set) return notFound();
  const all = await db.list('cards', id);
  const cards = studyCards(id, all);
  return studyView({ title: set.name, back: `#/set/${id}`, cards, shuffle: opt === 'shuffle', starredOnly: cards !== all, onStar: setStarred });
}

async function quizScreen(id, mode) {
  const set = await db.get('sets', id);
  if (!set) return notFound();
  if (mode !== 'type' && mode !== 'choice') { go(`#/set/${id}`); return; }
  const cards = await db.list('cards', id);
  const asked = studyCards(id, cards);
  if (!quiz.quizzable(asked).length || (mode === 'choice' && quiz.distinctAnswers(cards) < 2)) { go(`#/set/${id}`); return; }
  // Questions from the starred cards when "Starred only" is on; wrong answers from the whole set.
  return quizView({ title: set.name, back: `#/set/${id}`, cards, questions: asked, mode, starredOnly: asked !== cards });
}

// Flip-card study of any list of cards (your own set, or someone's public set).
// Swipe right (or tap ✓ / press →) to mark a card Correct, left (✗ / ←) for Incorrect; either moves on.
function studyView({ title, back, cards: original, shuffle: startShuffled, starredOnly = false, onStar = null }) {
  let shuffled = !!startShuffled;
  let deck = original;              // the cards this round is about (all, or just the ones marked incorrect)
  let order = [], i = 0, flipped = false, backFirst = false, busy = false;
  let marks = new Map();            // cardId -> 'correct' | 'incorrect', for this round
  let history = [];                 // card ids in the order they were marked, for Undo

  app.innerHTML = `
    ${header({ title, back, crumbs: [{ label: `${shuffled ? 'Studying, shuffled' : 'Studying'}${starredOnly ? ' · ★ starred' : ''}`, href: back }] })}
    <main class="content study">
      <div class="study-progress">
        <span id="pos"></span><div class="bar"><div id="bar-fill"></div></div>
        <span class="tally"><span class="tally-bad" id="n-bad" aria-label="Incorrect">✗ 0</span><span class="tally-good" id="n-good" aria-label="Correct">✓ 0</span></span>
      </div>
      <div class="flip-wrap" id="flip" tabindex="0" role="button" aria-label="Flip card">
        <div class="flip-card">
          <div class="face front"><span class="side-label" id="label-a"></span><p id="face-a"></p></div>
          <div class="face back"><span class="side-label" id="label-b"></span><p id="face-b"></p></div>
        </div>
        <div class="swipe-stamp" id="stamp" aria-hidden="true"></div>
        ${onStar ? '<button class="card-star" id="star" aria-pressed="false" aria-label="Star card" aria-keyshortcuts="S">☆</button>' : ''}
      </div>
      <p class="hint">Tap to flip · swipe right if you got it, left if you didn't</p>
      <div class="study-controls">
        <button class="btn mark-bad" id="bad" aria-label="Mark incorrect" aria-keyshortcuts="ArrowLeft">✗ Incorrect</button>
        <button class="btn primary" id="flip-btn">Flip</button>
        <button class="btn mark-good" id="good" aria-label="Mark correct" aria-keyshortcuts="ArrowRight">✓ Correct</button>
      </div>
      <div class="done" id="done" hidden></div>
      <div class="study-options">
        <button class="chip" id="undo" disabled aria-keyshortcuts="Backspace">↶ Undo</button>
        <button class="chip" id="shuffle" aria-pressed="${shuffled}">Shuffle</button>
        <button class="chip" id="side" aria-pressed="false">Back first</button>
        <button class="chip" id="restart">Restart</button>
      </div>
    </main>`;

  const $ = (s) => document.getElementById(s);
  const flipEl = $('flip');
  const stamp = $('stamp');
  const count = (m) => [...marks.values()].filter((v) => v === m).length;

  const resetCardPosition = (animate) => {
    flipEl.classList.toggle('dragging', !animate);
    flipEl.style.transform = '';
    stamp.style.opacity = 0;
  };
  const hideAnswerInstantly = () => {
    flipped = false;
    flipEl.classList.add('no-anim');
    flipEl.classList.remove('flipped');
    void flipEl.offsetWidth;
    flipEl.classList.remove('no-anim');
  };

  const show = () => {
    const finished = i >= order.length;
    for (const el of [flipEl, document.querySelector('.study-controls'), document.querySelector('.hint')]) el.hidden = finished;
    $('done').hidden = !finished;
    $('n-good').textContent = `✓ ${count('correct')}`;
    $('n-bad').textContent = `✗ ${count('incorrect')}`;
    $('undo').disabled = !history.length;
    $('pos').textContent = `${Math.min(i + 1, order.length)} / ${order.length}`;
    $('bar-fill').style.width = `${(i / order.length) * 100}%`;
    if (finished) return finish();
    const c = order[i];
    const [a, b] = backFirst ? [c.back, c.front] : [c.front, c.back];
    $('label-a').textContent = backFirst ? 'Back' : 'Front';
    $('label-b').textContent = backFirst ? 'Front' : 'Back';
    $('face-a').textContent = a;
    $('face-b').textContent = b;
    flipEl.classList.toggle('flipped', flipped);
    showStar();
  };

  const showStar = () => {
    const btn = $('star');
    if (!btn || i >= order.length) return;
    const on = !!order[i].starred;
    btn.textContent = starIcon(on);
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', on);
    btn.setAttribute('aria-label', on ? 'Unstar card' : 'Star card');
  };
  const toggleStar = async () => {
    if (!onStar || busy || i >= order.length) return;
    const c = order[i];
    c.starred = !c.starred;
    showStar();
    toast(c.starred ? '★ Starred' : 'Star removed');
    await onStar(c.id, c.starred);
  };

  const finish = () => {
    const good = count('correct'), bad = count('incorrect');
    const wrong = order.filter((c) => marks.get(c.id) === 'incorrect');
    $('done').innerHTML = `
      <p class="quiz-result">${bad ? '' : '🎉 '}${good} of ${order.length} correct</p>
      <div class="result-split"><span class="tally-good">✓ ${good} correct</span><span class="tally-bad">✗ ${bad} incorrect</span></div>
      ${wrong.length && onStar ? `<div class="star-wrong-row"><button class="btn" id="star-wrong">${wrong.every((c) => c.starred) ? '★ All starred' : `★ Star ${wrong.length === 1 ? 'this card' : `these ${wrong.length}`}`}</button></div>` : ''}
      ${wrong.length ? `<h2 class="missed-title">Marked incorrect</h2>
        <ul class="cards missed">${wrong.map((c) => `
          <li class="card-row readonly">
            <div class="card-side"><span class="side-label">Front</span><p>${esc(c.front)}</p></div>
            <div class="card-side"><span class="side-label">Back</span><p>${esc(c.back)}</p></div>
          </li>`).join('')}</ul>` : ''}
      <div class="quiz-buttons single">
        ${wrong.length ? `<button class="btn primary" id="again-wrong">Study ${plural(wrong.length, 'incorrect card')} again</button>` : ''}
        <button class="btn${wrong.length ? '' : ' primary'}" id="again">Study all again</button>
        <a class="btn" href="${back}">Back to set</a>
      </div>`;
    $('again-wrong')?.addEventListener('click', () => startRound(wrong));
    $('star-wrong')?.addEventListener('click', async (e) => {
      const toStar = wrong.filter((c) => !c.starred);
      for (const c of toStar) { c.starred = true; await onStar(c.id, true); }
      e.target.textContent = '★ All starred';
      e.target.disabled = true;
      toast(toStar.length ? `Starred ${plural(toStar.length, 'card')}` : 'Already starred');
    });
    $('again').onclick = () => startRound(original);
  };

  const startRound = (cards) => {
    deck = cards;
    order = shuffled ? srs.shuffle(deck) : [...deck];
    i = 0; marks = new Map(); history = [];
    hideAnswerInstantly();
    resetCardPosition(false);
    show();
  };

  const flip = () => { if (busy) return; flipped = !flipped; flipEl.classList.toggle('flipped', flipped); };

  // Marks the current card and moves on. The card flies off to the side it was marked.
  const mark = (result) => {
    if (busy || i >= order.length) return;
    busy = true;
    const dir = result === 'correct' ? 1 : -1;
    showStamp(dir, 1);
    flipEl.classList.remove('dragging');
    flipEl.style.transform = `translateX(${dir * 120}%) rotate(${dir * 14}deg)`;
    const c = order[i];
    marks.set(c.id, result);
    history.push(c.id);
    setTimeout(() => {
      i++;
      hideAnswerInstantly();
      resetCardPosition(false);
      show();
      busy = false;
    }, 220);
  };

  const undo = () => {
    if (busy || !history.length) return;
    const id = history.pop();
    marks.delete(id);
    i = order.findIndex((c) => c.id === id);
    hideAnswerInstantly();
    resetCardPosition(false);
    show();
  };

  const showStamp = (dir, opacity) => {
    stamp.textContent = dir > 0 ? '✓ Correct' : '✗ Incorrect';
    stamp.className = `swipe-stamp ${dir > 0 ? 'good' : 'bad'}`;
    stamp.style.opacity = opacity;
  };

  // Drag the card with a finger (or mouse). Far enough left/right marks it; otherwise it springs back.
  let drag = null, suppressClick = false;
  flipEl.addEventListener('pointerdown', (e) => {
    if (busy || e.button > 0 || e.target.closest('.card-star')) return;
    drag = { x: e.clientX, y: e.clientY, t: performance.now(), dx: 0, active: false, id: e.pointerId };
  });
  flipEl.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.active) {
      if (Math.abs(dx) < 8 || Math.abs(dx) < Math.abs(dy)) {
        if (Math.abs(dy) > 12) drag = null; // it's a vertical scroll, leave it alone
        return;
      }
      drag.active = true;
      try { flipEl.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
      flipEl.classList.add('dragging');
    }
    drag.dx = dx;
    flipEl.style.transform = `translateX(${dx}px) rotate(${dx / 22}deg)`;
    showStamp(dx, Math.min(1, Math.abs(dx) / 90));
  });
  const endDrag = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const { dx, active, t } = drag;
    drag = null;
    if (!active) return;
    suppressClick = true; // the click that follows a drag shouldn't flip the card
    setTimeout(() => (suppressClick = false), 0);
    const speed = Math.abs(dx) / Math.max(1, performance.now() - t); // px per ms
    const width = flipEl.offsetWidth || 300;
    if (Math.abs(dx) > width * 0.28 || (Math.abs(dx) > 40 && speed > 0.6)) mark(dx > 0 ? 'correct' : 'incorrect');
    else resetCardPosition(true);
  };
  flipEl.addEventListener('pointerup', endDrag);
  flipEl.addEventListener('pointercancel', (e) => { if (drag?.active) resetCardPosition(true); drag = null; });

  flipEl.onclick = (e) => { if (!suppressClick && !e.target.closest('.card-star')) flip(); };
  $('star')?.addEventListener('click', (e) => { e.stopPropagation(); toggleStar(); });
  $('flip-btn').onclick = flip;
  $('good').onclick = () => mark('correct');
  $('bad').onclick = () => mark('incorrect');
  $('undo').onclick = undo;
  $('restart').onclick = () => startRound(original);
  $('shuffle').onclick = (e) => { shuffled = !shuffled; e.target.setAttribute('aria-pressed', shuffled); startRound(deck); };
  $('side').onclick = (e) => { backFirst = !backFirst; e.target.setAttribute('aria-pressed', backFirst); hideAnswerInstantly(); show(); };

  const onKey = (e) => {
    if (document.querySelector('.overlay')) return;
    if (e.key === ' ' || e.key === 'Enter' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      if (i >= order.length) return; // let Enter press the focused button on the results screen
      e.preventDefault(); flip();
    } else if (e.key === 'ArrowRight') mark('correct');
    else if (e.key === 'ArrowLeft') mark('incorrect');
    else if (e.key === 'Backspace' || (e.key === 'z' && (e.metaKey || e.ctrlKey))) { e.preventDefault(); undo(); }
    else if ((e.key === 's' || e.key === 'S') && !e.metaKey && !e.ctrlKey) toggleStar();
  };
  document.addEventListener('keydown', onKey);
  studyCleanup = () => document.removeEventListener('keydown', onKey);
  startRound(original);
}

// "today", "tomorrow", "in 5 days", or a date.
function dayLabel(t) {
  const start = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x.getTime(); };
  const days = Math.round((start(t) - start(Date.now())) / 86400000);
  if (days <= 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days < 7) return `in ${days} days`;
  return `on ${new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
}

// Spaced repetition: show a card, reveal the answer, rate how well you knew it.
async function reviewScreen(id) {
  const set = await db.get('sets', id);
  if (!set) return notFound();
  const cards = await db.list('cards', id);
  const progress = await db.getProgress(cards.map((c) => c.id));
  const queue = srs.buildQueue(cards, progress);
  const total = queue.length;
  let current = null, revealed = false, reviewed = 0, again = 0;

  app.innerHTML = `
    ${header({ title: set.name, back: `#/set/${id}`, crumbs: [{ label: 'Review', href: `#/set/${id}` }] })}
    <main class="content study">
      <div class="study-progress"><span id="pos"></span><div class="bar"><div id="bar-fill"></div></div></div>
      <div class="flip-wrap" id="flip" tabindex="0" role="button" aria-label="Show answer">
        <div class="flip-card">
          <div class="face front"><span class="side-label">Front<span id="tag"></span></span><p id="face-a"></p></div>
          <div class="face back"><span class="side-label">Back</span><p id="face-b"></p></div>
        </div>
      </div>
      <p class="hint" id="hint">Think of the answer, then tap the card or Show answer</p>
      <div class="study-controls single" id="reveal-row"><button class="btn primary" id="reveal">Show answer</button></div>
      <div class="rate-row" id="rate-row" hidden>
        ${srs.RATINGS.map((r, n) => `<button class="btn rate rate-${r}" data-rate="${r}" aria-keyshortcuts="${n + 1}">
          <span class="rate-name">${r[0].toUpperCase() + r.slice(1)}</span><span class="rate-when" id="when-${r}"></span></button>`).join('')}
      </div>
      <div class="done" id="done" hidden></div>
    </main>`;

  const $ = (s) => document.getElementById(s);
  const flipEl = $('flip');
  const finish = () => {
    for (const el of [flipEl, $('hint'), $('reveal-row'), $('rate-row')]) el.hidden = true;
    $('pos').textContent = total ? `${total} / ${total}` : '';
    $('bar-fill').style.width = '100%';
    const left = cards.map((c) => progress.get(c.id)).filter((p) => p && !srs.isNew(p));
    const next = Math.min(...left.map((p) => p.due));
    const moreNew = cards.filter((c) => srs.isNew(progress.get(c.id))).length;
    $('done').hidden = false;
    $('done').innerHTML = total
      ? `<p>🎉 Session done: ${plural(reviewed, 'review')}${again ? `, ${again} to keep practicing` : ''}.</p>
         <p class="muted">${Number.isFinite(next) ? `Next review ${dayLabel(next)}.` : ''}${moreNew ? ` ${plural(moreNew, 'new card')} left for next time.` : ''}</p>
         <a class="btn primary" href="#/set/${id}">Back to set</a>`
      : `<p>Nothing to review right now.</p>
         <p class="muted">${Number.isFinite(next) ? `Next review ${dayLabel(next)}.` : 'Add some cards first.'}</p>
         <a class="btn primary" href="#/set/${id}">Back to set</a>`;
  };
  const showNext = () => {
    if (!queue.length) return finish();
    current = queue.shift();
    revealed = false;
    flipEl.classList.add('no-anim');
    flipEl.classList.remove('flipped');
    void flipEl.offsetWidth;
    flipEl.classList.remove('no-anim');
    $('face-a').textContent = current.front;
    $('face-b').textContent = current.back;
    const p = progress.get(current.id);
    $('tag').textContent = srs.isNew(p) ? ' · new' : '';
    const done = total - queue.length - 1;
    $('pos').textContent = `${queue.length + 1} left`;
    $('bar-fill').style.width = `${(done / Math.max(total, 1)) * 100}%`;
    $('reveal-row').hidden = false;
    $('rate-row').hidden = true;
    $('hint').hidden = false;
    flipEl.setAttribute('aria-label', 'Show answer');
  };
  const reveal = () => {
    if (!current || revealed) return;
    revealed = true;
    flipEl.classList.add('flipped');
    const now = Date.now();
    for (const r of srs.RATINGS) $(`when-${r}`).textContent = srs.formatInterval(srs.schedule(progress.get(current.id), r, now), now);
    $('reveal-row').hidden = true;
    $('rate-row').hidden = false;
    $('hint').hidden = true;
  };
  const rate = async (r) => {
    if (!current || !revealed) return;
    const card = current;
    current = null;
    const next = srs.schedule(progress.get(card.id), r);
    progress.set(card.id, { ...progress.get(card.id), ...next });
    reviewed++;
    if (r === 'again') {
      again++;
      queue.splice(Math.min(3, queue.length), 0, card); // see it again after a few cards
    }
    showNext();
    await db.saveProgress(card.id, id, next);
  };

  flipEl.onclick = reveal;
  $('reveal').onclick = reveal;
  app.querySelectorAll('[data-rate]').forEach((b) => (b.onclick = () => rate(b.dataset.rate)));
  const onKey = (e) => {
    if (document.querySelector('.overlay')) return;
    if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); reveal(); }
    else if (revealed && /^[1-4]$/.test(e.key)) rate(srs.RATINGS[+e.key - 1]);
  };
  document.addEventListener('keydown', onKey);
  studyCleanup = () => document.removeEventListener('keydown', onKey);
  showNext();
}

// ---------- quizzes ----------
// Asks which quiz to take, then opens it at `${baseHref}/type` or `${baseHref}/choice`.
async function pickQuiz(cards, baseHref, allCards = cards) {
  const usable = quiz.quizzable(cards);
  if (!usable.length) { await alertDialog('Add cards with both a front and a back to take a quiz.'); return; }
  const mode = await actionSheet('Quiz', [
    { label: 'Type the answer', value: 'type' },
    { label: 'Multiple choice', value: 'choice' },
  ], `${plural(usable.length, 'question')}, in random order. You'll see your score at the end.`);
  if (!mode) return;
  if (mode === 'choice' && quiz.distinctAnswers(allCards) < 2) {
    await alertDialog('Multiple choice needs at least 2 cards with different answers. Try typing the answer instead.');
    return;
  }
  go(`${baseHref}/${mode}`);
}

// One quiz session. mode: 'type' (type the answer) or 'choice' (multiple choice).
function quizView({ title, back, cards: allCards, questions: asked, mode, starredOnly = false }) {
  const pool = quiz.quizzable(allCards);            // wrong answers come from the whole set
  const questionPool = quiz.quizzable(asked || allCards);
  let reverse = false;  // false: show front, answer with back
  let questions, i, score, missed, answered;
  const sides = () => (reverse ? ['back', 'front'] : ['front', 'back']);
  const start = (list) => {
    questions = quiz.shuffle(list);
    i = 0; score = 0; missed = []; answered = false;
    render();
  };

  app.innerHTML = `
    ${header({ title, back, crumbs: [{ label: `${mode === 'type' ? 'Quiz: type the answer' : 'Quiz: multiple choice'}${starredOnly ? ' · ★ starred' : ''}`, href: back }] })}
    <main class="content study quiz">
      <div class="study-progress"><span id="pos"></span><div class="bar"><div id="bar-fill"></div></div><span id="score" class="quiz-score"></span></div>
      <div id="stage" class="quiz-stage"></div>
      <div class="study-options" id="options">
        ${mode === 'choice' && quiz.distinctAnswers(allCards, 'front') < 2 ? '' : '<button class="chip" id="reverse" aria-pressed="false">Answer with front</button>'}
        <button class="chip" id="restart">Start over</button>
      </div>
    </main>`;
  const $ = (id) => document.getElementById(id);
  const stage = $('stage');

  const progress = () => {
    const total = questions.length;
    $('pos').textContent = i < total ? `${i + 1} / ${total}` : `${total} / ${total}`;
    $('bar-fill').style.width = `${((i + (answered ? 1 : 0)) / total) * 100}%`;
    $('score').textContent = `${score} ✓`;
  };

  const render = () => {
    if (i >= questions.length) return finish();
    answered = false;
    const card = questions[i];
    const [ask, ans] = sides();
    const label = ask === 'front' ? 'Front' : 'Back';
    if (mode === 'type') {
      stage.innerHTML = `
        <div class="quiz-card"><span class="side-label">${label}</span><p>${esc(card[ask])}</p></div>
        <form class="quiz-answer" id="answer-form" autocomplete="off">
          <label class="visually-hidden" for="answer">Your answer</label>
          <input id="answer" type="text" placeholder="Type the ${ans}" autocapitalize="off" autocorrect="off" spellcheck="false" autocomplete="off" enterkeyhint="done">
          <div class="quiz-feedback" id="feedback" aria-live="polite"></div>
          <div class="quiz-buttons">
            <button type="button" class="btn" id="dont-know">Don't know</button>
            <button type="submit" class="btn primary" id="check">Check</button>
          </div>
        </form>`;
      const input = $('answer');
      $('answer-form').onsubmit = (e) => { e.preventDefault(); answered ? next() : checkTyped(input.value); };
      $('dont-know').onclick = () => (answered ? next() : checkTyped(''));
      input.focus();
    } else {
      const options = quiz.choicesFor(card, pool, ans);
      stage.innerHTML = `
        <div class="quiz-card"><span class="side-label">${label}</span><p>${esc(card[ask])}</p></div>
        <div class="choices" role="group" aria-label="Choose the answer">
          ${options.map((o, n) => `<button class="choice" data-n="${n}" aria-keyshortcuts="${n + 1}"><span class="choice-key">${n + 1}</span><span class="choice-text">${esc(o.text)}</span></button>`).join('')}
        </div>
        <div class="quiz-feedback" id="feedback" aria-live="polite"></div>
        <div class="quiz-buttons single" id="next-row" hidden><button class="btn primary" id="next">Next</button></div>`;
      stage.querySelectorAll('.choice').forEach((b) => (b.onclick = () => pickChoice(options, +b.dataset.n)));
      $('next').onclick = next;
      stage._options = options;
    }
    progress();
  };

  const record = (correct) => {
    answered = true;
    if (correct) score++;
    else missed.push(questions[i]);
    progress();
  };

  const checkTyped = (typed) => {
    const card = questions[i];
    const [, ans] = sides();
    const g = quiz.grade(typed, card[ans]);
    record(g.correct);
    const input = $('answer');
    input.readOnly = true;
    input.classList.add(g.correct ? 'right' : 'wrong');
    $('feedback').innerHTML = g.correct
      ? `<p class="good">✓ ${g.note ? esc(g.note) : 'Correct'}</p>${g.kind === 'exact' ? '' : `<p class="answer-line">Answer: <strong>${esc(card[ans])}</strong></p>`}`
      : `<p class="bad">${g.kind === 'blank' ? 'The answer was:' : '✗ Not quite. The answer was:'}</p><p class="answer-line"><strong>${esc(card[ans])}</strong></p>
         ${g.kind === 'wrong' ? '<button type="button" class="link-btn inline" id="override">I was right, count it</button>' : ''}`;
    $('override')?.addEventListener('click', () => {
      score++; missed.pop(); progress();
      $('feedback').innerHTML = `<p class="good">✓ Counted as correct</p><p class="answer-line">Answer: <strong>${esc(card[ans])}</strong></p>`;
      input.classList.replace('wrong', 'right');
      input.focus();
    });
    $('check').textContent = 'Next';
    $('dont-know').hidden = true;
    $('check').parentElement.classList.add('single');
    input.focus(); // keep the keyboard up on iPhone, so Return goes to the next question
  };

  const pickChoice = (options, n) => {
    if (answered) return;
    const correct = options[n].correct;
    record(correct);
    stage.querySelectorAll('.choice').forEach((b, k) => {
      b.disabled = true;
      if (options[k].correct) b.classList.add('right');
      else if (k === n) b.classList.add('wrong');
    });
    $('feedback').innerHTML = correct ? '<p class="good">✓ Correct</p>' : '<p class="bad">✗ Not quite. The right answer is highlighted.</p>';
    $('next-row').hidden = false;
    $('next').focus();
  };

  const next = () => { i++; render(); };

  const finish = () => {
    const total = questions.length;
    const pct = Math.round((score / total) * 100);
    $('pos').textContent = `${total} / ${total}`;
    $('bar-fill').style.width = '100%';
    $('score').textContent = `${score} ✓`;
    const [ask, ans] = sides();
    stage.innerHTML = `
      <div class="done quiz-done">
        <p class="quiz-result">${pct === 100 ? '🎉 ' : ''}${score} of ${total} correct <span class="muted">(${pct}%)</span></p>
        ${missed.length ? `<h2 class="missed-title">To practice</h2>
          <ul class="cards missed">${missed.map((c) => `
            <li class="card-row readonly">
              <div class="card-side"><span class="side-label">${ask === 'front' ? 'Front' : 'Back'}</span><p>${esc(c[ask])}</p></div>
              <div class="card-side"><span class="side-label">${ans === 'front' ? 'Front' : 'Back'}</span><p>${esc(c[ans])}</p></div>
            </li>`).join('')}</ul>` : '<p class="muted">You got every one.</p>'}
        <div class="quiz-buttons">
          ${missed.length ? `<button class="btn primary" id="retry">Retry ${plural(missed.length, 'missed card')}</button>` : ''}
          <button class="btn${missed.length ? '' : ' primary'}" id="again">Start over</button>
          <a class="btn" href="${back}">Back to set</a>
        </div>
      </div>`;
    $('retry')?.addEventListener('click', () => start(missed));
    $('again').onclick = () => start(questionPool);
    ($('retry') || $('again')).focus();
  };

  $('restart').onclick = () => start(questionPool);
  $('reverse')?.addEventListener('click', (e) => {
    reverse = !reverse;
    e.target.setAttribute('aria-pressed', reverse);
    start(questionPool);
  });
  const onKey = (e) => {
    if (document.querySelector('.overlay') || mode !== 'choice') return;
    if (!answered && /^[1-9]$/.test(e.key) && stage._options?.[+e.key - 1]) pickChoice(stage._options, +e.key - 1);
    else if (answered && e.key === 'Enter' && document.activeElement?.id !== 'next' && i < questions.length) { e.preventDefault(); next(); }
  };
  document.addEventListener('keydown', onKey);
  studyCleanup = () => document.removeEventListener('keydown', onKey);
  start(questionPool);
}

// ---------- public sets ----------
const userHref = (u) => `#/u/${encodeURIComponent(u)}`;
const publicSetHref = (u, setId) => `${userHref(u)}/${encodeURIComponent(setId)}`;

// Turns a set public or private. Returns true if it changed.
async function setVisibility(set, makePublic) {
  if (!makePublic) {
    await db.update('sets', set.id, { public: false });
    sync.syncNow();
    toast('Set is private');
    return true;
  }
  if (!sync.configured) { await alertDialog('Public sets need cloud sync, which isn\'t set up in this copy of the app.'); return false; }
  if (!sync.isSignedIn()) {
    if (await confirmDialog('Public sets are shared from your account. Sign in or create an account first.', 'Sign in')) await signInSheet();
    return false;
  }
  if (!sync.getStatus().user?.username) await sync.loadUsername(); // may have been chosen on another device
  if (!sync.getStatus().user?.username) {
    if (!(await confirmDialog('People find public sets by username. Choose a username first.', 'Choose username'))) return false;
    await changeAccountSheet({ recovery: false });
    if (!sync.getStatus().user?.username) return false;
  }
  const u = sync.getStatus().user.username;
  if (!(await confirmDialog(`Make "${set.name}" public? Anyone can find it under @${u} and see all its cards. You can make it private again at any time.`, 'Make public'))) return false;
  await db.update('sets', set.id, { public: true });
  sync.syncNow();
  toast('Set is public');
  return true;
}

async function shareSet(set) {
  const u = sync.getStatus().user?.username;
  if (!u) return;
  const url = `${location.origin}${location.pathname}${publicSetHref(u, set.id)}`;
  try {
    if (navigator.share) await navigator.share({ title: set.name, text: `Study "${set.name}" on Notecards`, url });
    else { await navigator.clipboard.writeText(url); toast('Link copied'); }
  } catch (e) {
    if (e.name !== 'AbortError') await alertDialog(`Copy this link: ${url}`);
  }
}

let lastSearch = '';
async function exploreScreen() {
  app.innerHTML = `
    ${header({ title: 'Find public sets', back: '#/', crumbs: [{ label: 'Folders', href: '#/' }] })}
    <main class="content">
      <form class="search-box" role="search">
        <input id="q" type="search" placeholder="Search usernames" aria-label="Search usernames"
          autocapitalize="off" autocorrect="off" spellcheck="false" autocomplete="off" maxlength="20" value="${esc(lastSearch)}">
      </form>
      <div id="results"></div>
    </main>`;
  const input = document.getElementById('q');
  const results = document.getElementById('results');
  let timer = null, seq = 0;
  const run = async () => {
    const q = input.value.trim().toLowerCase().replace(/^@/, '');
    lastSearch = input.value;
    const mine = ++seq;
    if (q.length < 2) {
      results.innerHTML = '<div class="empty"><p>Type at least 2 letters of a username. Only people with at least one public set show up.</p></div>';
      return;
    }
    results.innerHTML = '<p class="muted center">Searching…</p>';
    try {
      const users = await sync.searchUsers(q);
      if (mine !== seq) return; // a newer search started
      results.innerHTML = users.length
        ? `<ul class="list">${users.map((u) => `
            <li class="row"><a class="row-main" href="${userHref(u.username)}">
              <span class="row-title">@${esc(u.username)}</span>
              <span class="row-sub">${plural(u.public_sets, 'public set')}</span></a></li>`).join('')}</ul>`
        : `<div class="empty"><p>No one matching "${esc(q)}" has public sets.</p></div>`;
    } catch (e) {
      if (mine === seq) results.innerHTML = `<div class="empty"><p>${esc(e.message)}</p></div>`;
    }
  };
  input.oninput = () => { clearTimeout(timer); timer = setTimeout(run, 300); };
  input.form.onsubmit = (e) => { e.preventDefault(); clearTimeout(timer); input.blur(); run(); };
  run();
  input.focus();
}

async function userScreen(username) {
  const crumbs = [{ label: 'Find public sets', href: '#/explore' }];
  app.innerHTML = `${header({ title: `@${username}`, back: '#/explore', crumbs })}<main class="content"><p class="muted center">Loading…</p></main>`;
  let sets;
  try { sets = await sync.publicSets(username); } catch (e) {
    app.querySelector('main').innerHTML = `<div class="empty"><p>${esc(e.message)}</p></div>`;
    return;
  }
  app.querySelector('main').innerHTML = sets.length
    ? `<ul class="list">${sets.map((s) => `
        <li class="row"><a class="row-main" href="${publicSetHref(username, s.id)}">
          <span class="row-title">${esc(s.name)}</span>
          <span class="row-sub">${plural(s.cards, 'card')} · updated ${dayAgo(s.updated_at)}</span></a></li>`).join('')}</ul>`
    : `<div class="empty"><p>@${esc(username)} has no public sets.</p><a class="btn" href="#/explore">Search again</a></div>`;
}

async function publicSetScreen(username, setId, mode) {
  const back = userHref(username);
  app.innerHTML = `${header({ title: 'Public set', back, crumbs: [{ label: `@${username}`, href: back }] })}<main class="content"><p class="muted center">Loading…</p></main>`;
  let set;
  try { set = await sync.publicSet(username, setId); } catch (e) {
    app.querySelector('main').innerHTML = `<div class="empty"><p>${esc(e.message)}</p></div>`;
    return;
  }
  if (!set) {
    app.querySelector('main').innerHTML = `<div class="empty"><p>This set doesn't exist or isn't public anymore.</p><a class="btn" href="${back}">See @${esc(username)}'s sets</a></div>`;
    return;
  }
  const here = publicSetHref(username, setId);
  if ((mode === 'type' || mode === 'choice') && quiz.quizzable(set.cards).length && (mode === 'type' || quiz.distinctAnswers(set.cards) >= 2)) {
    return quizView({ title: set.name, back: here, cards: set.cards, mode });
  }
  if (mode === 'study' || mode === 'shuffle') {
    if (!set.cards.length) { go(here); return; }
    return studyView({ title: set.name, back: here, cards: set.cards, shuffle: mode === 'shuffle' });
  }
  const mine = sync.getStatus().user?.username === set.username;
  const dis = (on) => (on ? '' : 'disabled" aria-disabled="true');
  app.innerHTML = `
    ${header({ title: set.name, back, crumbs: [{ label: `@${set.username}`, href: back }] })}
    <main class="content">
      <div class="set-bar">
        <span>${plural(set.cards.length, 'card')} · by @${esc(set.username)}</span>
        <div class="set-actions">
          <a class="btn ${dis(set.cards.length)}" href="${here}/study">Study</a>
          <a class="btn ${dis(set.cards.length)}" href="${here}/shuffle">Shuffle</a>
          <button class="btn primary" id="quiz"${set.cards.length ? '' : ' disabled'}>Quiz</button>
        </div>
      </div>
      ${mine ? `<p class="review-note">This is your set, as others see it. <a href="#/set/${encodeURIComponent(set.id)}">Edit it</a></p>` : ''}
      ${set.cards.length ? `<ul class="cards">${set.cards.map((c) => `
        <li class="card-row readonly">
          <div class="card-side"><span class="side-label">Front</span><p>${esc(c.front)}</p></div>
          <div class="card-side"><span class="side-label">Back</span><p>${esc(c.back)}</p></div>
        </li>`).join('')}</ul>`
        : '<div class="empty"><p>This set has no cards yet.</p></div>'}
    </main>`;
  document.getElementById('quiz').onclick = () => pickQuiz(set.cards, here);
}

function dayAgo(t) {
  const days = Math.floor((Date.now() - t) / 86400000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 30) return `${days} days ago`;
  return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function notFound() {
  app.innerHTML = `${header({ title: 'Not found', back: '#/' })}
    <main class="content"><div class="empty"><p>That item doesn't exist anymore.</p><a class="btn primary" href="#/">Go to Classes</a></div></main>`;
}

// ---------- backup ----------
async function exportData() {
  const data = await db.exportAll();
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const name = `notecards-backup-${new Date().toISOString().slice(0, 10)}.json`;
  const file = new File([blob], name, { type: 'application/json' });
  // On iOS, the share sheet is the friendliest way to save a file.
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function importData() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'application/json,.json';
  input.onchange = async () => {
    const f = input.files[0];
    if (!f) return;
    try {
      const n = await db.importAll(JSON.parse(await f.text()));
      toast(`Imported ${plural(n, 'item')}`);
      route();
    } catch (e) {
      toast(`Import failed: ${e.message}`);
    }
  };
  input.click();
}

// ---------- router ----------
async function route({ keepScroll = false } = {}) {
  closeActiveOverlay?.(); // a sheet never outlives its screen
  if (studyCleanup) { studyCleanup(); studyCleanup = null; }
  const [, screen, id, opt, mode] = (location.hash.replace(/^#/, '') || '/').split('/').map((p) => { try { return decodeURIComponent(p); } catch { return p; } });
  try {
    if (!screen) await homeScreen();
    else if (screen === 'class') { history.replaceState(null, '', '#/'); await homeScreen(); } // classes are gone
    else if (screen === 'folder') await folderScreen(id);
    else if (screen === 'set') await setScreen(id);
    else if (screen === 'study') await studyScreen(id, opt);
    else if (screen === 'review') await reviewScreen(id);
    else if (screen === 'quiz') await quizScreen(id, opt);
    else if (screen === 'explore') await exploreScreen();
    else if (screen === 'u' && id && !opt) await userScreen(id.toLowerCase());
    else if (screen === 'u' && id) await publicSetScreen(id.toLowerCase(), opt, mode);
    else notFound();
  } catch (e) {
    console.error(e);
    app.innerHTML = `<main class="content"><div class="empty"><p>Something went wrong: ${esc(e.message)}</p><a class="btn" href="#/">Home</a></div></main>`;
  }
  if (!keepScroll) window.scrollTo(0, 0);
}

window.addEventListener('hashchange', () => route());
sync.onStatus(updateSyncPills);
sync.onRemoteChange(refreshFromRemote);
db.flattenFolders().catch((e) => console.warn('Folder layout update failed', e))
  .then(() => sync.handleAuthRedirect()).then((link) => {
  route();
  sync.start();
  if (link?.recovery) changeAccountSheet({ recovery: true });
  else if (link?.message) alertDialog(link.message);
});

if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('SW registration failed', e));
}

// Ask the browser not to evict our data under storage pressure (Safari may still clear after long inactivity for non-installed sites).
navigator.storage?.persist?.();
