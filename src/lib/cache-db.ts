const DB_NAME = 'yt_ru_subs_cache_v1';
const DB_VERSION = 1;
const STORE_VIDEOS = 'videos';

const MAX_VIDEOS = 50;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export interface CachedVideoRecord {
  cacheKey: string; // `${videoId}::${trackKey}::${provider}::${modelKey}`
  videoId: string;
  updatedAt: number;
  /** Map of chunkIndex -> { cueId -> russianText } */
  chunks: Record<number, Record<number, string>>;
}

export function makeVideoCacheKey(
  videoId: string,
  trackKey: string,
  provider: string,
  modelKey: string,
): string {
  return `${videoId}::${trackKey}::${provider}::${modelKey}`;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_VIDEOS)) {
        const store = db.createObjectStore(STORE_VIDEOS, { keyPath: 'cacheKey' });
        store.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });

  return dbPromise;
}

export async function getCachedVideoChunks(
  cacheKey: string,
): Promise<Record<number, Record<number, string>>> {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_VIDEOS, 'readonly');
      const req = tx.objectStore(STORE_VIDEOS).get(cacheKey);
      req.onsuccess = () => {
        const rec = req.result as CachedVideoRecord | undefined;
        if (!rec || Date.now() - rec.updatedAt > MAX_AGE_MS) {
          resolve({});
          return;
        }
        resolve(rec.chunks ?? {});
      };
      req.onerror = () => resolve({});
    });
  } catch {
    return {};
  }
}

export async function getCachedChunk(
  cacheKey: string,
  chunkIndex: number,
): Promise<Record<number, string> | null> {
  const all = await getCachedVideoChunks(cacheKey);
  return all[chunkIndex] ?? null;
}

export async function putCachedChunk(
  cacheKey: string,
  videoId: string,
  chunkIndex: number,
  translations: Record<number, string>,
): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_VIDEOS, 'readwrite');
      const store = tx.objectStore(STORE_VIDEOS);
      const getReq = store.get(cacheKey);

      getReq.onsuccess = () => {
        const existing = getReq.result as CachedVideoRecord | undefined;
        const record: CachedVideoRecord = {
          cacheKey,
          videoId,
          updatedAt: Date.now(),
          chunks: {
            ...(existing?.chunks ?? {}),
            [chunkIndex]: translations,
          },
        };
        store.put(record);
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    void pruneCache(db);
  } catch {
    // Cache write failures are non-fatal
  }
}

async function pruneCache(db: IDBDatabase): Promise<void> {
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_VIDEOS, 'readwrite');
      const store = tx.objectStore(STORE_VIDEOS);
      const index = store.index('updatedAt');
      const records: Array<{ key: IDBValidKey; updatedAt: number }> = [];

      const cursorReq = index.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          const rec = cursor.value as CachedVideoRecord;
          records.push({ key: cursor.primaryKey, updatedAt: rec.updatedAt });
          cursor.continue();
          return;
        }

        const now = Date.now();
        // Delete expired records first
        let remaining = records.length;
        for (const item of records) {
          if (now - item.updatedAt > MAX_AGE_MS || remaining > MAX_VIDEOS) {
            store.delete(item.key);
            remaining--;
          }
        }
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Non-fatal
  }
}

export async function clearAllCache(): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_VIDEOS, 'readwrite');
      tx.objectStore(STORE_VIDEOS).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Non-fatal
  }
}
