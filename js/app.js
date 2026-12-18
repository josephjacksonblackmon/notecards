import * as db from './db.js';

const app = document.getElementById('app');

// ---------- helpers ----------
const esc = (s = '') =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const go = (hash) => { location.hash = hash; };

// What each level is called, what it contains, and where it links.
const LEVEL = {
  classes: { noun: 'class', route: (r) => `#/class/${r.id}` },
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
  };
  const onKey = (e) => { if (e.key === 'Escape') close(null); };
  document.addEventListener('keydown', onKey);
  el.addEventListener('click', (e) => { if (e.target === el) close(null); });
  closeActiveOverlay = () => close(null);
  return { el, close };
}

// fields: [{ name, label, type: 'text'|'textarea', value, placeholder }]
// extraButton: optional label for a second submit button (e.g. "Save & add another"); result.extra === true when used.
function openForm({ title, fields, submitLabel = 'Save', extraButton }) {
  return new Promise((resolve) => {
    const fieldHtml = fields.map((f) => {
      const common = `name="${f.name}" id="f-${f.name}" placeholder="${esc(f.placeholder || '')}" ${f.required === false ? '' : 'required'}`;
      const input = f.type === 'textarea'
        ? `<textarea ${common} rows="4">${esc(f.value || '')}</textarea>`
        : `<input type="text" ${common} value="${esc(f.value || '')}" autocomplete="off" maxlength="200">`;
      return `<label for="f-${f.name}">${esc(f.label)}</label>${input}`;
    }).join('');
    const o = overlay(`
      <form class="sheet" novalidate>
        <h2>${esc(title)}</h2>
        ${fieldHtml}
        <p class="form-error" hidden></p>
        <div class="sheet-actions">
          <button type="button" class="btn" data-act="cancel">Cancel</button>
          ${extraButton ? `<button type="submit" class="btn" data-extra="1">${esc(extraButton)}</button>` : ''}
          <button type="submit" class="btn primary">${esc(submitLabel)}</button>
        </div>
      </form>`, resolve);
    if (!o) return;
    const { el, close } = o;
    const form = el.querySelector('form');
    let extra = false;
    form.querySelectorAll('[type=submit]').forEach((b) => b.addEventListener('click', () => { extra = !!b.dataset.extra; }));
    el.querySelector('[data-act=cancel]').onclick = () => close(null);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const values = {};
      for (const f of fields) values[f.name] = form.elements[f.name].value.trim();
      const missing = fields.find((f) => f.required !== false && !values[f.name]);
      if (missing) {
        const err = form.querySelector('.form-error');
        err.textContent = `${missing.label} can't be empty.`;
        err.hidden = false;
        form.elements[missing.name].focus();
        return;
      }
      close({ ...values, extra });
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

function actionSheet(title, actions) {
  return new Promise((resolve) => {
    const o = overlay(`
      <div class="sheet menu">
        <h2>${esc(title)}</h2>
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

// ---------- layout ----------
function header({ title, back, crumbs = [], actions = '' }) {
  const crumbHtml = crumbs.length
    ? `<nav class="crumbs">${crumbs.map((c) => `<a href="${c.href}">${esc(c.label)}</a>`).join('<span>›</span>')}</nav>`
    : '';
  return `
    <header class="topbar">
      ${back ? `<a class="nav-back" href="${back}" aria-label="Back">‹</a>` : '<span class="nav-back-spacer"></span>'}
      <div class="titles">${crumbHtml}<h1>${esc(title)}</h1></div>
      <div class="top-actions">${actions}</div>
    </header>`;
}

// Generic list screen for classes, folders and sets.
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
            <span class="row-sub">${plural(counts[i], childNoun)}</span>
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
      { label: `Delete ${noun}`, value: 'delete', danger: true },
    ]);
    if (choice === 'rename') {
      const v = await openForm({ title: `Rename ${noun}`, fields: [{ name: 'name', label: 'Name', value: rec.name }] });
      if (v) { await db.update(kind, rec.id, { name: v.name }); route(); }
    } else if (choice === 'delete') {
      const below = { classes: ' and all its folders, sets and cards', folders: ' and all its sets and cards', sets: ' and all its cards' }[kind];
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
  const parentOf = { cards: ['sets', 'setId'], sets: ['folders', 'folderId'], folders: ['classes', 'classId'] };
  const all = { [kind]: rec };
  while (parentOf[k]) {
    const [pk, field] = parentOf[k];
    const parent = await db.get(pk, rec[field]);
    if (!parent) break;
    all[pk] = parent; k = pk; rec = parent;
  }
  if (all.classes) chain.push({ label: all.classes.name, href: `#/class/${all.classes.id}` });
  if (all.folders) chain.push({ label: all.folders.name, href: `#/folder/${all.folders.id}` });
  if (all.sets) chain.push({ label: all.sets.name, href: `#/set/${all.sets.id}` });
  return { all, chain };
}

// ---------- screens ----------
async function homeScreen() {
  await renderLevel({
    kind: 'classes', parentKey: null, parentId: null,
    title: 'Classes', emptyHint: 'No classes yet. Create one (e.g. "Biology 101") to get started.',
    childKind: 'folders', childNoun: 'folder',
    headerActions: '<button class="icon-btn" id="more" aria-label="Backup and restore">⋯</button>',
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

async function classScreen(id) {
  const rec = await db.get('classes', id);
  if (!rec) return notFound();
  await renderLevel({
    kind: 'folders', parentKey: 'classId', parentId: id,
    title: rec.name, back: '#/', crumbs: [{ label: 'Classes', href: '#/' }],
    emptyHint: 'No folders in this class yet. Folders group related sets, e.g. "Unit 1".',
    childKind: 'sets', childNoun: 'set',
  });
}

async function folderScreen(id) {
  const a = await ancestry('folders', id);
  if (!a) return notFound();
  await renderLevel({
    kind: 'sets', parentKey: 'folderId', parentId: id,
    title: a.all.folders.name, back: a.chain[0]?.href || '#/', crumbs: a.chain.slice(0, -1),
    emptyHint: 'No sets in this folder yet. A set is a deck of notecards.',
    childKind: 'cards', childNoun: 'card',
  });
}

async function setScreen(id) {
  const a = await ancestry('sets', id);
  if (!a) return notFound();
  const set = a.all.sets;
  const cards = await db.list('cards', id);
  const parentHref = a.chain[a.chain.length - 2]?.href || '#/';
  app.innerHTML = `
    ${header({ title: set.name, back: parentHref, crumbs: a.chain.slice(0, -1) })}
    <main class="content">
      <div class="set-bar">
        <span>${plural(cards.length, 'card')}</span>
        <a class="btn primary ${cards.length ? '' : 'disabled'}" href="${cards.length ? `#/study/${id}` : '#'}" ${cards.length ? '' : 'aria-disabled="true"'}>Study</a>
      </div>
      ${cards.length ? `<ul class="cards">${cards.map((c) => `
        <li class="card-row" data-card="${c.id}" tabindex="0" role="button" aria-label="Edit card">
          <div class="card-side"><span class="side-label">Front</span><p>${esc(c.front)}</p></div>
          <div class="card-side"><span class="side-label">Back</span><p>${esc(c.back)}</p></div>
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
  app.querySelectorAll('[data-card]').forEach((el) => {
    el.onclick = () => editCard(el.dataset.card);
    el.onkeydown = (e) => { if (e.key === 'Enter') editCard(el.dataset.card); };
  });
}

let studyCleanup = null;
async function studyScreen(id) {
  const set = await db.get('sets', id);
  if (!set) return notFound();
  const original = await db.list('cards', id);
  let order = [...original];
  let i = 0, flipped = false, shuffled = false, backFirst = false;

  app.innerHTML = `
    ${header({ title: set.name, back: `#/set/${id}`, crumbs: [{ label: 'Studying', href: `#/set/${id}` }] })}
    <main class="content study">
      <div class="study-progress"><span id="pos"></span><div class="bar"><div id="bar-fill"></div></div></div>
      <div class="flip-wrap" id="flip" tabindex="0" role="button" aria-label="Flip card">
        <div class="flip-card">
          <div class="face front"><span class="side-label" id="label-a"></span><p id="face-a"></p></div>
          <div class="face back"><span class="side-label" id="label-b"></span><p id="face-b"></p></div>
        </div>
      </div>
      <p class="hint">Tap card to flip · swipe or use arrows to move</p>
      <div class="study-controls">
        <button class="btn" id="prev" aria-label="Previous card">‹ Prev</button>
        <button class="btn primary" id="flip-btn">Flip</button>
        <button class="btn" id="next" aria-label="Next card">Next ›</button>
      </div>
      <div class="study-options">
        <button class="chip" id="shuffle" aria-pressed="false">Shuffle</button>
        <button class="chip" id="side" aria-pressed="false">Back first</button>
        <button class="chip" id="restart">Restart</button>
      </div>
      <div class="done" id="done" hidden>
        <p>🎉 You went through all ${plural(original.length, 'card')}.</p>
        <button class="btn primary" id="again">Study again</button>
      </div>
    </main>`;

  const $ = (s) => document.getElementById(s);
  const flipEl = $('flip');
  const show = () => {
    const finished = i >= order.length;
    $('done').hidden = !finished;
    flipEl.hidden = finished;
    document.querySelector('.study-controls').hidden = finished;
    document.querySelector('.hint').hidden = finished;
    $('pos').textContent = finished ? `${order.length} / ${order.length}` : `${i + 1} / ${order.length}`;
    $('bar-fill').style.width = `${(Math.min(i + (finished ? 0 : 1), order.length) / order.length) * 100}%`;
    if (finished) return;
    const c = order[i];
    const [a, b] = backFirst ? [c.back, c.front] : [c.front, c.back];
    $('label-a').textContent = backFirst ? 'Back' : 'Front';
    $('label-b').textContent = backFirst ? 'Front' : 'Back';
    $('face-a').textContent = a;
    $('face-b').textContent = b;
    flipEl.classList.toggle('flipped', flipped);
    $('prev').disabled = i === 0;
  };
  const flip = () => { flipped = !flipped; flipEl.classList.toggle('flipped', flipped); };
  const move = (d) => {
    const ni = i + d;
    if (ni < 0 || ni > order.length) return;
    // Hide the answer before the new card's text appears.
    flipped = false;
    flipEl.classList.add('no-anim');
    flipEl.classList.remove('flipped');
    void flipEl.offsetWidth;
    flipEl.classList.remove('no-anim');
    i = ni;
    show();
  };
  const restart = () => {
    order = shuffled ? [...original].sort(() => Math.random() - 0.5) : [...original];
    i = 0; flipped = false; show();
  };

  flipEl.onclick = flip;
  $('flip-btn').onclick = flip;
  $('prev').onclick = () => move(-1);
  $('next').onclick = () => move(1);
  $('restart').onclick = restart;
  $('again').onclick = restart;
  $('shuffle').onclick = (e) => { shuffled = !shuffled; e.target.setAttribute('aria-pressed', shuffled); restart(); };
  $('side').onclick = (e) => { backFirst = !backFirst; e.target.setAttribute('aria-pressed', backFirst); flipped = false; show(); };

  // Swipe left/right on the card.
  let sx = null, sy = null;
  flipEl.addEventListener('touchstart', (e) => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
  flipEl.addEventListener('touchend', (e) => {
    if (sx === null) return;
    const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
    sx = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) {
      e.preventDefault(); // don't also flip
      move(dx < 0 ? 1 : -1);
    }
  });

  const onKey = (e) => {
    if (document.querySelector('.overlay')) return;
    if (e.key === ' ' || e.key === 'Enter' || e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); flip(); }
    else if (e.key === 'ArrowRight') move(1);
    else if (e.key === 'ArrowLeft') move(-1);
  };
  document.addEventListener('keydown', onKey);
  studyCleanup = () => document.removeEventListener('keydown', onKey);
  show();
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
async function route() {
  closeActiveOverlay?.(); // a sheet never outlives its screen
  if (studyCleanup) { studyCleanup(); studyCleanup = null; }
  const [, screen, id] = (location.hash.replace(/^#/, '') || '/').split('/');
  try {
    if (!screen) await homeScreen();
    else if (screen === 'class') await classScreen(id);
    else if (screen === 'folder') await folderScreen(id);
    else if (screen === 'set') await setScreen(id);
    else if (screen === 'study') await studyScreen(id);
    else notFound();
  } catch (e) {
    console.error(e);
    app.innerHTML = `<main class="content"><div class="empty"><p>Something went wrong: ${esc(e.message)}</p><a class="btn" href="#/">Home</a></div></main>`;
  }
  window.scrollTo(0, 0);
}

window.addEventListener('hashchange', route);
route();

if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('SW registration failed', e));
}

// Ask the browser not to evict our data under storage pressure (Safari may still clear after long inactivity for non-installed sites).
navigator.storage?.persist?.();
