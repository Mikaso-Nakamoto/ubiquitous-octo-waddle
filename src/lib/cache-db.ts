import type { VideoSummary } from '../types/captions';

const DB_NAME = 'yt_ru_subs_cache_v1';
const DB_VERSION = 2;
const STORE_VIDEOS = 'videos';
const STORE_SUMMARIES = 'summaries';

const MAX_VIDEOS = 50;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export interface CachedVideoRecord {
  cacheKey: string; // `${videoId}::${trackKey}::${provider}::${modelKey}`
  videoId: string;
  updatedAt: number;
  /** Map of chunkIndex -> { cueId -> russianText } */
  chunks: Record<number, Record<number, string>>;
}

interface CachedSummaryRecord {
  cacheKey: string; // `${videoId}::${provider}::${modelKey}`
  updatedAt: number;
  summary: VideoSummary;
}

export function makeVideoCacheKey(
  videoId: string,
  trackKey: string,
  provider: string,
  modelKey: string,
): string {
  return `${videoId}::${trackKey}::${provider}::${modelKey}`;
}

export function makeSummaryCacheKey(
  videoId: string,
  provider: string,
  modelKey: string,
): string {
  return `${videoId}::${provider}::${modelKey}`;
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
      if (!db.objectStoreNames.contains(STORE_SUMMARIES)) {
        const store = db.createObjectStore(STORE_SUMMARIES, { keyPath: 'cacheKey' });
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

    void pruneStore(db, STORE_VIDEOS);
  } catch {
    // Non-fatal
  }
}

export async function getCachedSummary(cacheKey: string): Promise<VideoSummary | null> {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_SUMMARIES, 'readonly');
      const req = tx.objectStore(STORE_SUMMARIES).get(cacheKey);
      req.onsuccess = () => {
        const rec = req.result as CachedSummaryRecord | undefined;
        if (!rec || Date.now() - rec.updatedAt > MAX_AGE_MS) {
          resolve(null);
          return;
        }
        resolve(rec.summary);
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function putCachedSummary(
  cacheKey: string,
  summary: VideoSummary,
): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_SUMMARIES, 'readwrite');
      tx.objectStore(STORE_SUMMARIES).put({
        cacheKey,
        updatedAt: Date.now(),
        summary,
      } satisfies CachedSummaryRecord);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    void pruneStore(db, STORE_SUMMARIES);
  } catch {
    // Non-fatal
  }
}

async function pruneStore(db: IDBDatabase, storeName: string): Promise<void> {
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      const index = store.index('updatedAt');
      const records: Array<{ key: IDBValidKey; updatedAt: number }> = [];

      const cursorReq = index.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          const rec = cursor.value as { updatedAt: number };
          records.push({ key: cursor.primaryKey, updatedAt: rec.updatedAt });
          cursor.continue();
          return;
        }

        const now = Date.now();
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
      const tx = db.transaction([STORE_VIDEOS, STORE_SUMMARIES], 'readwrite');
      tx.objectStore(STORE_VIDEOS).clear();
      tx.objectStore(STORE_SUMMARIES).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Non-fatal
  }
}
