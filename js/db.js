// Data layer: the only module that touches local storage (IndexedDB).
// Hierarchy: Class -> Folder -> Set -> Card. Each record points at its parent by id.
//
// Sync support:
// - Deletes are soft ("tombstones": deleted: true) so they can propagate to other devices.
// - Every local write sets dirty: 1 and a fresh updatedAt; sync.js pushes dirty records and
//   marks them clean. Remote changes come in through applyRemote() (newest updatedAt wins).

const DB_NAME = 'notecards';
const DB_VERSION = 2; // 2: adds the reviews store

// store name -> { parent field, child store }
export const KINDS = {
  classes: { parentKey: null, child: 'folders' },
  folders: { parentKey: 'classId', child: 'sets' },
  sets: { parentKey: 'folderId', child: 'cards' },
  cards: { parentKey: 'setId', child: 'reviews' },
  // Spaced-repetition progress, one per card, kept apart from the card so reviewing on one device
  // never overwrites an edit to the card's text made on another. id = 'r:' + cardId.
  reviews: { parentKey: 'cardId', child: null },
};
const STORES = Object.keys(KINDS);

let dbPromise;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const [name, { parentKey }] of Object.entries(KINDS)) {
        if (db.objectStoreNames.contains(name)) continue;
        const store = db.createObjectStore(name, { keyPath: 'id' });
        if (parentKey) store.createIndex(parentKey, parentKey);
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      // A newer version of the app (in another tab) wants to upgrade the database: get out of its way.
      db.onversionchange = () => { db.close(); location.reload(); };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
  });
}

function reqP(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// ---- change notifications (sync.js listens to schedule a push) ----
const listeners = new Set();
export function onLocalChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
const notify = () => listeners.forEach((fn) => { try { fn(); } catch (e) { console.error(e); } });

export function newId() {
  // crypto.randomUUID needs a secure context (https or localhost); fall back for LAN testing over http.
  if (globalThis.crypto?.randomUUID && globalThis.isSecureContext) return crypto.randomUUID();
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

// Strictly increasing timestamps, so two quick edits on one device never tie.
let lastStamp = 0;
function stamp() {
  lastStamp = Math.max(Date.now(), lastStamp + 1);
  return lastStamp;
}

const byOrder = (a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.createdAt ?? 0) - (b.createdAt ?? 0);
const live = (r) => r && !r.deleted;

export async function get(kind, id) {
  const db = await open();
  const rec = await reqP(db.transaction(kind).objectStore(kind).get(id));
  return live(rec) ? rec : undefined;
}

export async function list(kind, parentId) {
  const db = await open();
  const store = db.transaction(kind).objectStore(kind);
  const { parentKey } = KINDS[kind];
  // No parentId: every record of this kind (folders are listed this way since they became top-level).
  const rows = parentKey && parentId !== undefined ? await reqP(store.index(parentKey).getAll(parentId)) : await reqP(store.getAll());
  return rows.filter(live).sort(byOrder);
}

export async function count(kind, parentId) {
  return (await list(kind, parentId)).length;
}

export async function create(kind, fields) {
  const db = await open();
  const now = stamp();
  const record = { id: newId(), createdAt: now, updatedAt: now, order: now, deleted: false, dirty: 1, ...fields };
  const tx = db.transaction(kind, 'readwrite');
  tx.objectStore(kind).add(record);
  await done(tx);
  notify();
  return record;
}

export async function update(kind, id, fields) {
  const db = await open();
  const tx = db.transaction(kind, 'readwrite');
  const store = tx.objectStore(kind);
  const existing = await reqP(store.get(id));
  if (!live(existing)) throw new Error(`${kind} ${id} not found`);
  const record = { ...existing, ...fields, id, updatedAt: stamp(), dirty: 1 };
  store.put(record);
  await done(tx);
  notify();
  return record;
}

// Soft-deletes a record and everything beneath it, in one transaction.
export async function remove(kind, id) {
  const db = await open();
  const tx = db.transaction(STORES, 'readwrite');
  const now = stamp();
  const removeTree = async (k, recId) => {
    const { child } = KINDS[k];
    if (child) {
      const kids = await reqP(tx.objectStore(child).index(KINDS[child].parentKey).getAll(recId));
      for (const kid of kids) if (!kid.deleted) await removeTree(child, kid.id);
    }
    const store = tx.objectStore(k);
    const rec = await reqP(store.get(recId));
    if (rec) store.put({ ...rec, deleted: true, updatedAt: now, dirty: 1 });
  };
  await removeTree(kind, id);
  await done(tx);
  notify();
}

export async function exportAll() {
  const db = await open();
  const out = { app: 'notecards', version: 1, exportedAt: new Date().toISOString() };
  for (const kind of STORES) {
    const rows = await reqP(db.transaction(kind).objectStore(kind).getAll());
    out[kind] = rows.filter(live).map(({ dirty, ...rest }) => rest);
  }
  return out;
}

// Merges an export into the database. A record replaces the local copy unless the local one is newer.
export async function importAll(data) {
  if (!data || data.app !== 'notecards') throw new Error('Not a Notecards backup file');
  const db = await open();
  const tx = db.transaction(STORES, 'readwrite');
  let n = 0;
  for (const kind of STORES) {
    const store = tx.objectStore(kind);
    for (const rec of data[kind] || []) {
      if (!rec || !rec.id) continue;
      const local = await reqP(store.get(rec.id));
      if (local && (local.updatedAt ?? 0) > (rec.updatedAt ?? 0)) continue;
      store.put({ ...rec, deleted: !!rec.deleted, updatedAt: rec.updatedAt ?? stamp(), dirty: 1 });
      n++;
    }
  }
  await done(tx);
  notify();
  return n;
}

// ---------- layout change: Class > Folder > Set became Folder > Set ----------
// Classes are no longer shown; every folder is listed on the home screen. Folders keep their classId
// (so a device still on an older version shows them as before). Where two folders would now share a
// name, each gets its old class name in front: "Biology – Unit 1". Runs once per device.
export async function flattenFolders() {
  const KEY = 'notecards.layout';
  if (localStorage.getItem(KEY) === 'folders') return 0;
  const folders = await list('folders');
  const classes = new Map((await list('classes')).map((c) => [c.id, c]));
  const byName = new Map();
  for (const f of folders) {
    const k = (f.name || '').trim().toLowerCase();
    byName.set(k, [...(byName.get(k) || []), f]);
  }
  let renamed = 0;
  for (const group of byName.values()) {
    if (group.length < 2) continue;
    for (const f of group) {
      const cls = classes.get(f.classId);
      if (!cls) continue;
      await update('folders', f.id, { name: `${cls.name} – ${f.name}` });
      renamed++;
    }
  }
  localStorage.setItem(KEY, 'folders');
  return renamed;
}

// ---------- review progress ----------
export const reviewId = (cardId) => `r:${cardId}`;

// Map of cardId -> progress for the given cards (cards never reviewed are left out).
export async function getProgress(cardIds) {
  const db = await open();
  const store = db.transaction('reviews').objectStore('reviews');
  const out = new Map();
  for (const cardId of cardIds) {
    const r = await reqP(store.get(reviewId(cardId)));
    if (live(r)) out.set(cardId, r);
  }
  return out;
}

export async function saveProgress(cardId, setId, progress) {
  const db = await open();
  const tx = db.transaction('reviews', 'readwrite');
  const store = tx.objectStore('reviews');
  const id = reviewId(cardId);
  const existing = await reqP(store.get(id));
  const now = stamp();
  const { id: _i, cardId: _c, setId: _s, createdAt: _ca, updatedAt: _u, order: _o, deleted: _d, dirty: _dt, ...fields } = progress;
  store.put({
    ...(existing || { createdAt: now, order: now }),
    ...fields, id, cardId, setId, updatedAt: now, deleted: false, dirty: 1,
  });
  await done(tx);
  notify();
}

// Forget all progress for a set's cards (the "Reset progress" option).
export async function resetProgress(cardIds) {
  const db = await open();
  const tx = db.transaction('reviews', 'readwrite');
  const store = tx.objectStore('reviews');
  const now = stamp();
  for (const cardId of cardIds) {
    const r = await reqP(store.get(reviewId(cardId)));
    if (live(r)) store.put({ ...r, deleted: true, updatedAt: now, dirty: 1 });
  }
  await done(tx);
  notify();
}

// ---------- used by sync.js ----------

// All records with unsynced local changes, tagged with their kind.
export async function getDirty() {
  const db = await open();
  const out = [];
  for (const kind of STORES) {
    const rows = await reqP(db.transaction(kind).objectStore(kind).getAll());
    for (const r of rows) if (r.dirty) out.push({ kind, rec: r });
  }
  return out;
}

// Clears the dirty flag, unless the record was edited again since it was pushed.
export async function markClean(items) {
  if (!items.length) return;
  const db = await open();
  const tx = db.transaction(STORES, 'readwrite');
  for (const { kind, rec } of items) {
    const store = tx.objectStore(kind);
    const cur = await reqP(store.get(rec.id));
    if (cur && cur.updatedAt === rec.updatedAt) store.put({ ...cur, dirty: 0 });
  }
  await done(tx);
}

// Marks everything as needing upload (first sign-in on a device merges its data into the account).
export async function markAllDirty() {
  const db = await open();
  const tx = db.transaction(STORES, 'readwrite');
  for (const kind of STORES) {
    const store = tx.objectStore(kind);
    for (const r of await reqP(store.getAll())) {
      store.put({ ...r, deleted: !!r.deleted, updatedAt: r.updatedAt ?? stamp(), dirty: 1 });
    }
  }
  await done(tx);
}

// Applies records pulled from the server. Newest updatedAt wins; returns how many changed locally.
export async function applyRemote(items) {
  if (!items.length) return 0;
  const db = await open();
  const tx = db.transaction(STORES, 'readwrite');
  let changed = 0;
  for (const { kind, rec } of items) {
    if (!KINDS[kind]) continue;
    const store = tx.objectStore(kind);
    const local = await reqP(store.get(rec.id));
    if (local && (local.updatedAt ?? 0) >= rec.updatedAt) continue;
    store.put({ ...rec, dirty: 0 });
    changed++;
  }
  await done(tx);
  return changed;
}

// Wipes this device's copy (used on sign-out; the account keeps everything).
export async function clearAll() {
  const db = await open();
  const tx = db.transaction(STORES, 'readwrite');
  for (const kind of STORES) tx.objectStore(kind).clear();
  await done(tx);
}
