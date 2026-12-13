/**
 * A tiny IndexedDB wrapper for the offline write queue and the offline snapshot (Phase 7).
 * Browser-only; no dependency. Database "spoolroom-offline":
 * - "queue": QueueEntry rows keyed by their idempotency key;
 * - "meta": the offline snapshot (spool index, locations, who is signed in).
 * Sign-out deletes the whole database (deleteOfflineDatabase).
 */
import type { QueueEntry, QueueStore } from "./queue";

export const OFFLINE_DB_NAME = "spoolroom-offline";
const VERSION = 1;
const QUEUE = "queue";
const META = "meta";

let opening: Promise<IDBDatabase> | null = null;

export function indexedDbAvailable(): boolean {
  return typeof indexedDB !== "undefined";
}

function open(): Promise<IDBDatabase> {
  if (opening) return opening;
  opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(OFFLINE_DB_NAME, VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(QUEUE)) db.createObjectStore(QUEUE, { keyPath: "key" });
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META);
    };
    request.onsuccess = () => {
      const db = request.result;
      // Another tab is deleting the database (sign-out): let it.
      db.onversionchange = () => {
        db.close();
        opening = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      opening = null;
      reject(request.error ?? new Error("IndexedDB open failed"));
    };
    request.onblocked = () => undefined;
  });
  return opening;
}

async function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const request = fn(tx.objectStore(store));
    let value: T;
    request.onsuccess = () => {
      value = request.result;
    };
    tx.oncomplete = () => resolve(value);
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

/** The queue, stored in IndexedDB. Writes complete (durably committed) before they resolve. */
export const idbQueueStore: QueueStore = {
  all: () => run<QueueEntry[]>(QUEUE, "readonly", (s) => s.getAll() as IDBRequest<QueueEntry[]>),
  put: async (entry) => {
    await run(QUEUE, "readwrite", (s) => s.put(entry));
  },
  delete: async (key) => {
    await run(QUEUE, "readwrite", (s) => s.delete(key));
  },
};

export async function getMeta<T>(key: string): Promise<T | undefined> {
  return run<T | undefined>(META, "readonly", (s) => s.get(key) as IDBRequest<T | undefined>);
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  await run(META, "readwrite", (s) => s.put(value, key));
}

export async function deleteMeta(key: string): Promise<void> {
  await run(META, "readwrite", (s) => s.delete(key));
}

/** Deletes the whole offline database (queue and snapshot). Resolves even when blocked or failing. */
export async function deleteOfflineDatabase(): Promise<void> {
  if (!indexedDbAvailable()) return;
  try {
    const db = await opening?.catch(() => null);
    db?.close();
  } catch {
    // ignore
  }
  opening = null;
  await new Promise<void>((resolve) => {
    try {
      const request = indexedDB.deleteDatabase(OFFLINE_DB_NAME);
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
      request.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });
}

/** Whether the offline database exists (true when the browser can't tell), without creating it. */
export async function offlineDatabaseExists(): Promise<boolean> {
  if (!indexedDbAvailable()) return false;
  if (typeof indexedDB.databases !== "function") return true;
  try {
    return (await indexedDB.databases()).some((d) => d.name === OFFLINE_DB_NAME);
  } catch {
    return true;
  }
}
