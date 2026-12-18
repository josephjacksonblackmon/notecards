// Data layer: the only module that touches storage.
// Hierarchy: Class -> Folder -> Set -> Card. Each record points at its parent by id.
// Swap this module (same exported functions) to add a sync backend later.

const DB_NAME = 'notecards';
const DB_VERSION = 1;

// store name -> { parent field, child store }
export const KINDS = {
  classes: { parentKey: null, child: 'folders' },
  folders: { parentKey: 'classId', child: 'sets' },
  sets: { parentKey: 'folderId', child: 'cards' },
  cards: { parentKey: 'setId', child: null },
};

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
    req.onsuccess = () => resolve(req.result);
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

export function newId() {
  // crypto.randomUUID needs a secure context (https or localhost); fall back for LAN testing over http.
  if (globalThis.crypto?.randomUUID && globalThis.isSecureContext) return crypto.randomUUID();
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

const byOrder = (a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.createdAt ?? 0) - (b.createdAt ?? 0);

export async function get(kind, id) {
  const db = await open();
  return reqP(db.transaction(kind).objectStore(kind).get(id));
}

export async function list(kind, parentId) {
  const db = await open();
  const store = db.transaction(kind).objectStore(kind);
  const { parentKey } = KINDS[kind];
  const rows = parentKey ? await reqP(store.index(parentKey).getAll(parentId)) : await reqP(store.getAll());
  return rows.sort(byOrder);
}

export async function count(kind, parentId) {
  const db = await open();
  const store = db.transaction(kind).objectStore(kind);
  return reqP(store.index(KINDS[kind].parentKey).count(parentId));
}

export async function create(kind, fields) {
  const db = await open();
  const now = Date.now();
  const record = { id: newId(), createdAt: now, updatedAt: now, order: now, ...fields };
  const tx = db.transaction(kind, 'readwrite');
  tx.objectStore(kind).add(record);
  await done(tx);
  return record;
}

export async function update(kind, id, fields) {
  const db = await open();
  const tx = db.transaction(kind, 'readwrite');
  const store = tx.objectStore(kind);
  const existing = await reqP(store.get(id));
  if (!existing) throw new Error(`${kind} ${id} not found`);
  const record = { ...existing, ...fields, id, updatedAt: Date.now() };
  store.put(record);
  await done(tx);
  return record;
}

// Deletes a record and everything beneath it, in one transaction.
export async function remove(kind, id) {
  const db = await open();
  const stores = Object.keys(KINDS);
  const tx = db.transaction(stores, 'readwrite');
  const removeTree = async (k, recId) => {
    const { child } = KINDS[k];
    if (child) {
      const childIds = await reqP(tx.objectStore(child).index(KINDS[child].parentKey).getAllKeys(recId));
      for (const cid of childIds) await removeTree(child, cid);
    }
    tx.objectStore(k).delete(recId);
  };
  await removeTree(kind, id);
  await done(tx);
}

export async function exportAll() {
  const db = await open();
  const out = { app: 'notecards', version: 1, exportedAt: new Date().toISOString() };
  for (const kind of Object.keys(KINDS)) {
    out[kind] = await reqP(db.transaction(kind).objectStore(kind).getAll());
  }
  return out;
}

// Merges an export into the database (records with the same id are overwritten).
export async function importAll(data) {
  if (!data || data.app !== 'notecards') throw new Error('Not a Notecards backup file');
  const db = await open();
  const stores = Object.keys(KINDS);
  const tx = db.transaction(stores, 'readwrite');
  let n = 0;
  for (const kind of stores) {
    for (const rec of data[kind] || []) {
      if (rec && rec.id) { tx.objectStore(kind).put(rec); n++; }
    }
  }
  await done(tx);
  return n;
}
