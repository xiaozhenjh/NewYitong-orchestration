const DB_NAME = 'xinyitong_media_db';
const DB_VERSION = 1;
const STORE_NAME = 'media_blobs';

export interface StoredMediaRecord {
  id: string;
  blob: Blob;
  name: string;
  mimeType: string;
  savedAt: number;
}

const urlCache = new Map<string, string>();
const compatPreferSet = new Set<string>();
const warmedImages = new Map<string, HTMLImageElement>();
const warmedMediaElements = new Map<string, HTMLMediaElement>();
const MAX_WARMED_IMAGES = 140;
const MAX_WARMED_MEDIA_ELEMENTS = 36;
let dbPromise: Promise<IDBDatabase> | null = null;
let activeServerBaseUrl = '';

export interface RemoteMediaInfo {
  ok: boolean;
  mediaId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  duration?: number;
  videoCodec?: string;
  pixFmt?: string;
  audioCodec?: string;
  width?: number;
  height?: number;
  needsTranscode?: boolean;
  compatReady?: boolean;
  ffmpegAvailable?: boolean;
}

export function inferMediaMime(fileName?: string, fallbackMime?: string): string {
  const cleanFallback =
    fallbackMime && fallbackMime !== 'application/octet-stream' ? fallbackMime : '';
  const ext = (fileName || '').split('.').pop()?.toLowerCase() || '';
  const byExt: Record<string, string> = {
    mp4: 'video/mp4',
    m4v: 'video/mp4',
    mov: 'video/quicktime',
    webm: 'video/webm',
    mkv: 'video/x-matroska',
    ogg: 'video/ogg',
    ogv: 'video/ogg',
    avi: 'video/x-msvideo',
    flv: 'video/x-flv',
    ts: 'video/mp2t',
    wmv: 'video/x-ms-wmv',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    gif: 'image/gif',
    bmp: 'image/bmp',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    flac: 'audio/flac',
    aac: 'audio/aac',
    m4a: 'audio/mp4',
    oga: 'audio/ogg',
    opus: 'audio/opus',
    html: 'text/html; charset=utf-8',
    htm: 'text/html; charset=utf-8',
    zip: 'application/zip',
  };
  if (cleanFallback) return cleanFallback;
  return byExt[ext] || fallbackMime || 'application/octet-stream';
}

export function canBrowserDecodeMedia(info: RemoteMediaInfo): boolean {
  if (typeof document === 'undefined') return true;
  if (!info.videoCodec && !info.audioCodec) {
    return !info.needsTranscode;
  }

  const v = document.createElement('video');
  const ext = (info.fileName || '').split('.').pop()?.toLowerCase() || '';
  const unsupportedContainers = new Set(['avi', 'flv', 'wmv', 'ts', 'mkv', 'mov']);
  if (unsupportedContainers.has(ext) && ext !== 'mov') {
    return false;
  }

  const vc = (info.videoCodec || '').toLowerCase();
  const pf = (info.pixFmt || '').toLowerCase();
  const ac = (info.audioCodec || '').toLowerCase();

  if (ac && !['aac', 'mp3', 'opus', 'vorbis', 'flac'].includes(ac)) {
    return false;
  }

  if (vc === 'h264') {
    if (pf && pf !== 'yuv420p' && pf !== 'yuvj420p') {
      // 10-bit / 4:2:2 / 4:4:4 H.264 fails hardware decoders on many devices
      return false;
    }
    if (ext === 'mov') {
      return v.canPlayType('video/quicktime') !== '';
    }
    return v.canPlayType('video/mp4; codecs="avc1.42E01E"') !== '';
  }

  if (vc === 'hevc' || vc === 'h265') {
    const canHvc =
      v.canPlayType('video/mp4; codecs="hvc1.1.6.L93.B0"') === 'probably' ||
      v.canPlayType('video/mp4; codecs="hev1.1.6.L93.B0"') === 'probably';
    return canHvc && ext !== 'mkv' && ext !== 'avi';
  }

  if (vc === 'vp8') {
    return v.canPlayType('video/webm; codecs="vp8"') === 'probably';
  }

  if (vc === 'vp9') {
    return v.canPlayType('video/webm; codecs="vp9"') === 'probably' && ext === 'webm';
  }

  if (vc === 'av1') {
    return v.canPlayType('video/mp4; codecs="av01.0.08M.08"') === 'probably';
  }

  return false;
}

export function setMediaServerBaseUrl(url: string): void {
  activeServerBaseUrl = url.replace(/\/+$/, '');
}

export function getMediaServerBaseUrl(): string {
  return activeServerBaseUrl;
}

export function getMediaCompatKey(id: string): string {
  return `${id}__compat`;
}

export function markPreferCompat(id: string): void {
  if (id) compatPreferSet.add(id);
}

export function isPreferCompat(id: string): boolean {
  return compatPreferSet.has(id);
}

export function getServerRawMediaUrl(id: string): string | null {
  if (!id) return null;
  if (activeServerBaseUrl) {
    return `${activeServerBaseUrl}/api/media/file/${encodeURIComponent(id)}`;
  }
  return `/api/media/file/${encodeURIComponent(id)}`;
}

export function getServerCompatMediaUrl(id: string): string | null {
  if (!id) return null;
  if (activeServerBaseUrl) {
    return `${activeServerBaseUrl}/api/media/compat/${encodeURIComponent(id)}`;
  }
  return `/api/media/compat/${encodeURIComponent(id)}`;
}

export function getServerHtmlBundleEntryUrl(
  bundleId: string,
  entryPath = 'index.html'
): string | null {
  if (!bundleId) return null;
  const cleanEntry = entryPath.replace(/^\/+/, '') || 'index.html';
  if (activeServerBaseUrl) {
    return `${activeServerBaseUrl}/api/html/bundles/${encodeURIComponent(bundleId)}/${cleanEntry}`;
  }
  return `/api/html/bundles/${encodeURIComponent(bundleId)}/${cleanEntry}`;
}

const IDB_TIMEOUT_MS = 4000;

function resetDbPromise(): void {
  dbPromise = null;
}

function openMediaDatabase(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB unavailable'));
  }
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      resetDbPromise();
      reject(new Error('IndexedDB open timeout'));
    }, IDB_TIMEOUT_MS);

    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (err) {
      window.clearTimeout(timer);
      settled = true;
      resetDbPromise();
      reject(err);
      return;
    }

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => {
      window.clearTimeout(timer);
      const db = request.result;
      db.onclose = () => {
        resetDbPromise();
      };
      db.onversionchange = () => {
        try {
          db.close();
        } catch {
          // Ignore close error
        }
        resetDbPromise();
      };
      if (settled) {
        try {
          db.close();
        } catch {
          // Ignore late close error
        }
        return;
      }
      settled = true;
      resolve(db);
    };
    request.onerror = () => {
      window.clearTimeout(timer);
      if (settled) return;
      settled = true;
      resetDbPromise();
      reject(request.error || new Error('IndexedDB open error'));
    };
    request.onblocked = () => {
      window.clearTimeout(timer);
      if (settled) return;
      settled = true;
      resetDbPromise();
      reject(new Error('IndexedDB open blocked'));
    };
  });
  return dbPromise;
}

export async function saveMediaBlob(
  id: string,
  blob: Blob,
  name: string
): Promise<string> {
  const normalizedMime = inferMediaMime(name, blob.type);
  const typedBlob =
    blob.type && blob.type !== 'application/octet-stream'
      ? blob
      : blob.slice(0, blob.size, normalizedMime);

  const record: StoredMediaRecord = {
    id,
    blob: typedBlob,
    name,
    mimeType: normalizedMime,
    savedAt: Date.now(),
  };

  try {
    const db = await openMediaDatabase();
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error('IndexedDB write timeout'));
      }, 15000);
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        store.put(record);
        tx.oncomplete = () => {
          window.clearTimeout(timer);
          if (!settled) {
            settled = true;
            resolve();
          }
        };
        tx.onerror = () => {
          window.clearTimeout(timer);
          if (!settled) {
            settled = true;
            reject(tx.error || new Error('IndexedDB write error'));
          }
        };
        tx.onabort = () => {
          window.clearTimeout(timer);
          if (!settled) {
            settled = true;
            reject(tx.error || new Error('IndexedDB write aborted'));
          }
        };
      } catch (err) {
        window.clearTimeout(timer);
        resetDbPromise();
        if (!settled) {
          settled = true;
          reject(err);
        }
      }
    });
  } catch (err) {
    // Still cache in-memory ObjectURL so current tab can play even if IDB quota/lock fails
    const fallbackUrl = URL.createObjectURL(typedBlob);
    urlCache.set(id, fallbackUrl);
    throw err;
  }

  const objectUrl = URL.createObjectURL(typedBlob);
  urlCache.set(id, objectUrl);
  return objectUrl;
}

async function getMediaRecordOnce(id: string): Promise<StoredMediaRecord | null> {
  const db = await openMediaDatabase();
  return new Promise<StoredMediaRecord | null>((resolve, reject) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('IndexedDB read timeout'));
    }, IDB_TIMEOUT_MS);
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(id);
      req.onsuccess = () => {
        window.clearTimeout(timer);
        if (!settled) {
          settled = true;
          resolve((req.result as StoredMediaRecord) || null);
        }
      };
      req.onerror = () => {
        window.clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(req.error || new Error('IndexedDB read error'));
        }
      };
      tx.onabort = () => {
        window.clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(tx.error || new Error('IndexedDB read aborted'));
        }
      };
    } catch (err) {
      window.clearTimeout(timer);
      resetDbPromise();
      if (!settled) {
        settled = true;
        reject(err);
      }
    }
  });
}

export async function getMediaRecord(id: string): Promise<StoredMediaRecord | null> {
  if (!id) return null;
  try {
    return await getMediaRecordOnce(id);
  } catch {
    // Retry once after resetting potentially stale DB connection
    resetDbPromise();
    try {
      return await getMediaRecordOnce(id);
    } catch {
      return null;
    }
  }
}

export async function listAllMediaRecords(): Promise<StoredMediaRecord[]> {
  try {
    const db = await openMediaDatabase();
    return await new Promise<StoredMediaRecord[]>((resolve, reject) => {
      let settled = false;
      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error('IndexedDB list timeout'));
      }, IDB_TIMEOUT_MS * 2);
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.getAll();
        req.onsuccess = () => {
          window.clearTimeout(timer);
          if (!settled) {
            settled = true;
            resolve(Array.isArray(req.result) ? (req.result as StoredMediaRecord[]) : []);
          }
        };
        req.onerror = () => {
          window.clearTimeout(timer);
          if (!settled) {
            settled = true;
            reject(req.error || new Error('IndexedDB list error'));
          }
        };
      } catch (err) {
        window.clearTimeout(timer);
        resetDbPromise();
        if (!settled) {
          settled = true;
          reject(err);
        }
      }
    });
  } catch {
    return [];
  }
}

async function getLocalCachedObjectUrl(cacheId: string): Promise<string | null> {
  const cached = urlCache.get(cacheId);
  if (cached) return cached;

  try {
    const record = await getMediaRecord(cacheId);
    if (record && record.blob) {
      const normalizedMime = inferMediaMime(record.name, record.mimeType || record.blob.type);
      const typedBlob =
        record.blob.type && record.blob.type !== 'application/octet-stream'
          ? record.blob
          : record.blob.slice(0, record.blob.size, normalizedMime);
      const objectUrl = URL.createObjectURL(typedBlob);
      urlCache.set(cacheId, objectUrl);
      return objectUrl;
    }
  } catch {
    // Ignore IDB errors and fall back to remote server stream
  }
  return null;
}

export function getCachedMediaObjectUrlSync(id?: string): string | null {
  if (!id) return null;
  if (compatPreferSet.has(id)) {
    const compatCached = urlCache.get(getMediaCompatKey(id));
    if (compatCached) return compatCached;
  }
  return urlCache.get(id) || null;
}

export async function warmLocalMediaUrl(id?: string): Promise<string | null> {
  if (!id) return null;
  const sync = getCachedMediaObjectUrlSync(id);
  if (sync) return sync;
  if (compatPreferSet.has(id)) {
    const compatLocal = await getLocalCachedObjectUrl(getMediaCompatKey(id));
    if (compatLocal) return compatLocal;
  }
  return getLocalCachedObjectUrl(id);
}

export async function warmDecodedImage(url: string): Promise<void> {
  if (!url || typeof Image === 'undefined') return;
  if (warmedImages.has(url)) return;

  if (warmedImages.size >= MAX_WARMED_IMAGES) {
    const oldestKey = warmedImages.keys().next().value;
    if (oldestKey) warmedImages.delete(oldestKey);
  }

  await new Promise<void>((resolve) => {
    const img = new Image();
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(finish, 4000);
    img.decoding = 'async';
    img.onload = () => {
      if (typeof img.decode === 'function') {
        img.decode().catch(() => {}).finally(finish);
      } else {
        finish();
      }
    };
    img.onerror = finish;
    img.src = url;
    warmedImages.set(url, img);
  });
}

export async function warmMediaStreamBuffer(
  url: string,
  kind: 'video' | 'audio'
): Promise<void> {
  if (!url || typeof document === 'undefined') return;
  if (warmedMediaElements.has(url)) return;

  if (warmedMediaElements.size >= MAX_WARMED_MEDIA_ELEMENTS) {
    const oldestKey = warmedMediaElements.keys().next().value;
    if (oldestKey) {
      const oldEl = warmedMediaElements.get(oldestKey);
      if (oldEl) {
        try {
          oldEl.pause();
          oldEl.removeAttribute('src');
          oldEl.load();
        } catch {
          // Ignore cleanup errors
        }
      }
      warmedMediaElements.delete(oldestKey);
    }
  }

  await new Promise<void>((resolve) => {
    const el = document.createElement(kind);
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      el.onloadeddata = null;
      el.oncanplay = null;
      el.onerror = null;
      resolve();
    };
    const timer = window.setTimeout(finish, 2500);
    el.preload = 'auto';
    el.muted = true;
    if (kind === 'video') {
      (el as HTMLVideoElement).playsInline = true;
    }
    el.onloadeddata = finish;
    el.oncanplay = finish;
    el.onerror = finish;
    el.src = url;
    try {
      el.load();
    } catch {
      finish();
    }
    warmedMediaElements.set(url, el);
  });
}

export async function getMediaObjectUrl(id?: string): Promise<string | null> {
  if (!id) return null;

  // Prefer already-transcoded local compat cache if marked incompatible on this device
  if (compatPreferSet.has(id)) {
    const compatLocal = await getLocalCachedObjectUrl(getMediaCompatKey(id));
    if (compatLocal) return compatLocal;
    const compatRemote = getServerCompatMediaUrl(id);
    if (compatRemote) return compatRemote;
  }

  const localUrl = await getLocalCachedObjectUrl(id);
  if (localUrl) return localUrl;

  if (activeServerBaseUrl) {
    return `${activeServerBaseUrl}/api/media/file/${encodeURIComponent(id)}`;
  }
  return null;
}

export async function fetchAndCacheCompatMedia(
  id: string,
  fileName?: string,
  signal?: AbortSignal
): Promise<string | null> {
  const compatKey = getMediaCompatKey(id);
  const existing = await getLocalCachedObjectUrl(compatKey);
  if (existing) {
    markPreferCompat(id);
    return existing;
  }

  const compatUrl = getServerCompatMediaUrl(id);
  if (!compatUrl) return null;

  const resp = await fetch(compatUrl, { signal });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}`);
  }
  const rawBlob = await resp.blob();
  const mp4Blob =
    rawBlob.type && rawBlob.type.startsWith('video/')
      ? rawBlob
      : rawBlob.slice(0, rawBlob.size, 'video/mp4');
  const objUrl = await saveMediaBlob(compatKey, mp4Blob, `${fileName || id}.mp4`);
  markPreferCompat(id);
  return objUrl;
}

export async function hasMediaBlob(id?: string): Promise<boolean> {
  if (!id) return false;
  if (compatPreferSet.has(id)) {
    const compatRec = await getMediaRecord(getMediaCompatKey(id));
    if (compatRec?.blob) return true;
  }
  if (urlCache.has(id)) return true;
  const record = await getMediaRecord(id);
  return Boolean(record?.blob);
}

export async function deleteMediaBlob(id: string): Promise<void> {
  if (!id) return;
  for (const key of [id, getMediaCompatKey(id)]) {
    const cached = urlCache.get(key);
    if (cached) {
      warmedImages.delete(cached);
      const oldMedia = warmedMediaElements.get(cached);
      if (oldMedia) {
        try {
          oldMedia.pause();
          oldMedia.removeAttribute('src');
          oldMedia.load();
        } catch {
          // Ignore cleanup
        }
        warmedMediaElements.delete(cached);
      }
      URL.revokeObjectURL(cached);
      urlCache.delete(key);
    }
    const db = await openMediaDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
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

export async function extractAudioMetadata(blob: Blob): Promise<{ duration: number }> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const audio = document.createElement('audio');
    audio.preload = 'metadata';

    let settled = false;
    const finish = (duration: number) => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(url);
      resolve({ duration });
    };

    const timeout = window.setTimeout(() => finish(30), 3500);
    audio.onloadedmetadata = () => {
      window.clearTimeout(timeout);
      const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 30;
      finish(dur);
    };
    audio.onerror = () => {
      window.clearTimeout(timeout);
      finish(30);
    };
    audio.src = url;
  });
}
