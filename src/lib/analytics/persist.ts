/**
 * Optional on-device persistence of imported source files (IndexedDB, this browser only).
 * Nothing is ever uploaded. Files are re-imported into DuckDB on the next visit.
 */
const DB_NAME = "mona-analytics";
const STORE = "files";
const PREF_KEY = "mona.analytics.persist";
const HISTORY_KEY = "mona.analytics.sqlHistory";

export const MAX_PERSIST_BYTES = 200 * 1024 * 1024;

export type StoredFile = { id: string; name: string; type: string; size: number; lastModified: number; addedAt: number; blob: Blob };

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("IndexedDB indisponible dans ce navigateur."));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("Ouverture d'IndexedDB impossible."));
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await open();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const req = fn(t.objectStore(STORE));
      let out: T | undefined;
      if (req) req.onsuccess = () => { out = req.result; };
      t.oncomplete = () => resolve(out);
      t.onerror = () => reject(t.error ?? new Error("Erreur IndexedDB"));
      t.onabort = () => reject(t.error ?? new Error("Écriture annulée (quota de stockage atteint ?)"));
    });
  } finally {
    db.close();
  }
}

export async function saveFile(id: string, file: File): Promise<void> {
  if (file.size > MAX_PERSIST_BYTES) throw new Error(`« ${file.name} » dépasse ${MAX_PERSIST_BYTES / 1024 / 1024} Mo : non conservé sur l'appareil.`);
  const rec: StoredFile = { id, name: file.name, type: file.type, size: file.size, lastModified: file.lastModified, addedAt: Date.now(), blob: file };
  await tx("readwrite", (s) => s.put(rec));
}

export async function listFiles(): Promise<StoredFile[]> {
  return ((await tx<StoredFile[]>("readonly", (s) => s.getAll() as IDBRequest<StoredFile[]>)) ?? []).sort((a, b) => a.addedAt - b.addedAt);
}

export async function deleteFile(id: string): Promise<void> {
  await tx("readwrite", (s) => s.delete(id));
}

export async function clearFiles(): Promise<void> {
  await tx("readwrite", (s) => s.clear());
}

const ls = {
  get(k: string): string | null { try { return window.localStorage.getItem(k); } catch { return null; } },
  set(k: string, v: string) { try { window.localStorage.setItem(k, v); } catch { /* private mode */ } },
  del(k: string) { try { window.localStorage.removeItem(k); } catch { /* noop */ } },
};

export const persistPref = {
  get: () => ls.get(PREF_KEY) === "1",
  set: (on: boolean) => ls.set(PREF_KEY, on ? "1" : "0"),
};

export const sqlHistoryStore = {
  load(): string[] { try { return JSON.parse(ls.get(HISTORY_KEY) ?? "[]") as string[]; } catch { return []; } },
  save(h: string[]) { ls.set(HISTORY_KEY, JSON.stringify(h.slice(0, 50))); },
  clear() { ls.del(HISTORY_KEY); },
};

export async function storageEstimate(): Promise<{ usage: number; quota: number } | null> {
  try {
    const e = await navigator.storage?.estimate?.();
    return e ? { usage: e.usage ?? 0, quota: e.quota ?? 0 } : null;
  } catch {
    return null;
  }
}
