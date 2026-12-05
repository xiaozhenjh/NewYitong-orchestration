const DB_NAME = 'xinyitong_media_db';
const DB_VERSION = 1;
const STORE_NAME = 'media_blobs';

interface StoredMediaRecord {
  id: string;
  blob: Blob;
  name: string;
  mimeType: string;
  savedAt: number;
}

const urlCache = new Map<string, string>();
let dbPromise: Promise<IDBDatabase> | null = null;
let activeServerBaseUrl = '';

export function setMediaServerBaseUrl(url: string): void {
  activeServerBaseUrl = url.replace(/\/+$/, '');
}

export function getMediaServerBaseUrl(): string {
  return activeServerBaseUrl;
}

function openMediaDatabase(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}

export async function saveMediaBlob(
  id: string,
  blob: Blob,
  name: string
): Promise<string> {
  const db = await openMediaDatabase();
  const record: StoredMediaRecord = {
    id,
    blob,
    name,
    mimeType: blob.type || 'application/octet-stream',
    savedAt: Date.now(),
  };

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  const existing = urlCache.get(id);
  if (existing) {
    URL.revokeObjectURL(existing);
  }
  const objectUrl = URL.createObjectURL(blob);
  urlCache.set(id, objectUrl);
  return objectUrl;
}

export async function getMediaRecord(id: string): Promise<StoredMediaRecord | null> {
  if (!id) return null;
  const db = await openMediaDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.get(id);
    req.onsuccess = () => resolve((req.result as StoredMediaRecord) || null);
    req.onerror = () => reject(req.error);
  });
}

export async function getMediaObjectUrl(id?: string): Promise<string | null> {
  if (!id) return null;
  const cached = urlCache.get(id);
  if (cached) return cached;

  try {
    const record = await getMediaRecord(id);
    if (record && record.blob) {
      const objectUrl = URL.createObjectURL(record.blob);
      urlCache.set(id, objectUrl);
      return objectUrl;
    }
  } catch {
    // Ignore IDB errors and fall back to remote server stream
  }

  if (activeServerBaseUrl) {
    return `${activeServerBaseUrl}/api/media/file/${encodeURIComponent(id)}`;
  }
  return null;
}

export async function hasMediaBlob(id?: string): Promise<boolean> {
  if (!id) return false;
  if (urlCache.has(id)) return true;
  const record = await getMediaRecord(id);
  return Boolean(record?.blob);
}

export async function deleteMediaBlob(id: string): Promise<void> {
  if (!id) return;
  const cached = urlCache.get(id);
  if (cached) {
    URL.revokeObjectURL(cached);
    urlCache.delete(id);
  }
  const db = await openMediaDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function createImageThumbnail(blob: Blob): Promise<string> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 192;
        canvas.height = 108;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.fillStyle = '#0B0D11';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          const scale = Math.min(canvas.width / img.width, canvas.height / img.height);
          const w = img.width * scale;
          const h = img.height * scale;
          ctx.drawImage(img, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
          resolve(canvas.toDataURL('image/jpeg', 0.78));
        } else {
          resolve('');
        }
      } catch {
        resolve('');
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve('');
    };
    img.src = url;
  });
}

export async function extractVideoMetadata(
  blob: Blob
): Promise<{ duration: number; thumbnailDataUrl: string }> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;

    let settled = false;
    const finish = (duration: number, thumbnailDataUrl: string) => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(url);
      resolve({ duration, thumbnailDataUrl });
    };

    const timeout = window.setTimeout(() => {
      finish(10, '');
    }, 4000);

    video.onloadedmetadata = () => {
      const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 10;
      const seekTarget = Math.min(dur * 0.15, 1.5);
      video.currentTime = seekTarget;
    };

    video.onseeked = () => {
      window.clearTimeout(timeout);
      const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 10;
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 192;
        canvas.height = 108;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.fillStyle = '#0B0D11';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          const vw = video.videoWidth || 16;
          const vh = video.videoHeight || 9;
          const scale = Math.min(canvas.width / vw, canvas.height / vh);
          const w = vw * scale;
          const h = vh * scale;
          ctx.drawImage(video, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
          finish(dur, canvas.toDataURL('image/jpeg', 0.75));
          return;
        }
      } catch {
        // Ignore canvas taint
      }
      finish(dur, '');
    };

    video.onerror = () => {
      window.clearTimeout(timeout);
      finish(10, '');
    };

    video.src = url;
  });
}
