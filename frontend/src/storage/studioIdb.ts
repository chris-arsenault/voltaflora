const DB_NAME = "voltaflora-studio-v1";
const DB_VERSION = 1;
const ITEMS_STORE = "items";
const META_STORE = "meta";

export interface StudioDbAdapter {
  getAllItems<T>(): Promise<T[]>;
  putItem<T extends { id: string }>(item: T): Promise<void>;
  deleteItem(id: string): Promise<void>;
  getMeta<T>(key: string): Promise<T | undefined>;
  putMeta<T>(key: string, value: T): Promise<void>;
}

function createMemoryAdapter(): StudioDbAdapter {
  const items = new Map<string, unknown>();
  const meta = new Map<string, unknown>();
  return {
    async getAllItems<T>() {
      return [...items.values()] as T[];
    },
    async putItem<T extends { id: string }>(item: T) {
      items.set(item.id, structuredClone(item));
    },
    async deleteItem(id: string) {
      items.delete(id);
    },
    async getMeta<T>(key: string) {
      return meta.get(key) as T | undefined;
    },
    async putMeta<T>(key: string, value: T) {
      meta.set(key, structuredClone(value));
    },
  };
}

function openIndexedDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(ITEMS_STORE)) {
        db.createObjectStore(ITEMS_STORE, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(META_STORE)) {
        db.createObjectStore(META_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? Error("Failed to open Studio IndexedDB"));
  });
}

function txRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? Error("IndexedDB request failed"));
  });
}

function createIdbAdapter(db: IDBDatabase): StudioDbAdapter {
  return {
    async getAllItems<T>() {
      const tx = db.transaction(ITEMS_STORE, "readonly");
      return txRequest<T[]>(tx.objectStore(ITEMS_STORE).getAll());
    },
    async putItem<T extends { id: string }>(item: T) {
      const tx = db.transaction(ITEMS_STORE, "readwrite");
      await txRequest(tx.objectStore(ITEMS_STORE).put(item));
    },
    async deleteItem(id: string) {
      const tx = db.transaction(ITEMS_STORE, "readwrite");
      await txRequest(tx.objectStore(ITEMS_STORE).delete(id));
    },
    async getMeta<T>(key: string) {
      const tx = db.transaction(META_STORE, "readonly");
      return txRequest<T | undefined>(tx.objectStore(META_STORE).get(key));
    },
    async putMeta<T>(key: string, value: T) {
      const tx = db.transaction(META_STORE, "readwrite");
      await txRequest(tx.objectStore(META_STORE).put(value, key));
    },
  };
}

export async function openStudioDb(): Promise<StudioDbAdapter> {
  if (typeof indexedDB === "undefined") {
    return createMemoryAdapter();
  }
  try {
    const db = await openIndexedDb();
    return createIdbAdapter(db);
  } catch {
    return createMemoryAdapter();
  }
}

export function createTestMemoryAdapter(): StudioDbAdapter {
  return createMemoryAdapter();
}
