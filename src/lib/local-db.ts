// ============================================================
// src/lib/local-db.ts
//
// IndexedDB store with three object stores:
//   - 'kv'       general key-value (draft state, settings)
//   - 'sidebar'  the browser's note list (SidebarEntry objects)
//   - 'keys'     noteId → owner key (256-bit hex; never sent to DB)
//
// This module is BROWSER-ONLY. Never import in server code.
// ============================================================

const DB_NAME = 'hyper-notepad';
const DB_VERSION = 2;

export interface SidebarEntry {
  id: string;                 // note ID (base64url 22 chars)
  access?: 'owner' | 'shared'; // defaults to 'owner' for Step 2 entries
  ownerKey?: string;          // 256-bit hex — present for owner entries
  shareToken?: string;        // present for shared entries (or cached by owner)
  isShared?: boolean;         // whether owner currently has sharing on
  title: string;              // first line of note text
  updatedAt: string;          // ISO timestamp
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = (event) => {
      const db = req.result;
      const oldVersion = event.oldVersion;

      if (!db.objectStoreNames.contains('draft')) {
        db.createObjectStore('draft');
      }

      if (oldVersion < 2) {
        if (!db.objectStoreNames.contains('kv')) {
          db.createObjectStore('kv');
        }
        if (!db.objectStoreNames.contains('sidebar')) {
          const store = db.createObjectStore('sidebar', { keyPath: 'id' });
          store.createIndex('by_updated', 'updatedAt', { unique: false });
        }
        if (!db.objectStoreNames.contains('keys')) {
          db.createObjectStore('keys');
        }
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror  = () => reject(req.error);
  });
}

// ---- Generic KV --------------------------------------------

export async function kvSet(key: string, value: unknown): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('kv', 'readwrite');
    tx.objectStore('kv').put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror    = () => reject(tx.error);
  });
}

export async function kvGet<T>(key: string): Promise<T | undefined> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('kv', 'readonly');
    const req = tx.objectStore('kv').get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror   = () => reject(req.error);
  });
}

export async function kvDelete(key: string): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('kv', 'readwrite');
    tx.objectStore('kv').delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror    = () => reject(tx.error);
  });
}

// ---- Owner key store (noteId → hex) -------------------------

export async function keySet(noteId: string, ownerKey: string): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('keys', 'readwrite');
    tx.objectStore('keys').put(ownerKey, noteId);
    tx.oncomplete = () => resolve();
    tx.onerror    = () => reject(tx.error);
  });
}

export async function keyGet(noteId: string): Promise<string | undefined> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('keys', 'readonly');
    const req = tx.objectStore('keys').get(noteId);
    req.onsuccess = () => resolve(req.result as string | undefined);
    req.onerror   = () => reject(req.error);
  });
}

export async function keyDelete(noteId: string): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('keys', 'readwrite');
    tx.objectStore('keys').delete(noteId);
    tx.oncomplete = () => resolve();
    tx.onerror    = () => reject(tx.error);
  });
}

// ---- Sidebar store -----------------------------------------

export async function sidebarUpsert(entry: SidebarEntry): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sidebar', 'readwrite');
    tx.objectStore('sidebar').put(entry);
    tx.oncomplete = () => resolve();
    tx.onerror    = () => reject(tx.error);
  });
}

export async function sidebarDelete(noteId: string): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sidebar', 'readwrite');
    tx.objectStore('sidebar').delete(noteId);
    tx.oncomplete = () => resolve();
    tx.onerror    = () => reject(tx.error);
  });
}

export async function sidebarList(): Promise<SidebarEntry[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sidebar', 'readonly');
    const req = tx.objectStore('sidebar').getAll();
    req.onsuccess = () => {
      const all = (req.result as SidebarEntry[]).sort(
        (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
      );
      resolve(all);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function sidebarGet(noteId: string): Promise<SidebarEntry | undefined> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sidebar', 'readonly');
    const req = tx.objectStore('sidebar').get(noteId);
    req.onsuccess = () => resolve(req.result as SidebarEntry | undefined);
    req.onerror   = () => reject(req.error);
  });
}

// ---- Backward-compat wrappers ------------------------------

export async function localSet(key: string, value: unknown): Promise<void> {
  return kvSet(key, value);
}

export async function localGet<T>(key: string): Promise<T | undefined> {
  return kvGet<T>(key);
}

export async function localDelete(key: string): Promise<void> {
  return kvDelete(key);
}

// ---- Owner key generation (browser Web Crypto) -------------

export async function generateOwnerKeyBrowser(): Promise<string> {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}
