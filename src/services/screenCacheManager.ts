import { LyricSong, MediaAsset, Project, getProgramLayers } from '../types/program';
import { loadLyricSongs } from './lyricStore';
import {
  RemoteMediaInfo,
  canBrowserDecodeMedia,
  getMediaCompatKey,
  getMediaRecord,
  getMediaServerBaseUrl,
  getServerHtmlBundleEntryUrl,
  hasMediaBlob,
  inferMediaMime,
  markPreferCompat,
  saveMediaBlob,
  warmDecodedImage,
  warmLocalMediaUrl,
  warmMediaStreamBuffer,
} from './mediaStore';
import {
  getServerHtmlServiceEntryUrl,
  isZipBlob,
  markServerHtmlUrlWarm,
  warmOfflineHtmlBundleFromBlob,
  warmSingleHtmlFromBlob,
} from './htmlBundleHelper';

export interface MediaPreloadProgress {
  status: 'idle' | 'downloading' | 'ready' | 'error';
  progressPct: number;
  readyCount: number;
  totalCount: number;
  currentFileName: string;
  totalBytes: number;
  loadedBytes: number;
  errorMsg?: string;
}

export type PreloadAssetKind =
  | 'video'
  | 'audio'
  | 'image'
  | 'html_file'
  | 'html_zip'
  | 'other';

export interface ProjectMediaEntry {
  mediaId: string;
  name: string;
  sizeBytes: number;
  isVideo: boolean;
  assetKind: PreloadAssetKind;
  htmlBundleId?: string;
  htmlEntryPath?: string;
  htmlHostingMode?: 'local' | 'server';
  htmlServiceSlug?: string;
}

const SKIP_LAYER_TYPES = new Set([
  'color',
  'shape',
  'table',
  'chart',
  'text',
  'testpattern',
  'device',
  'stream',
]);

export function extractProjectMediaEntries(
  project: Project,
  assets: MediaAsset[],
  lyricSongs?: LyricSong[]
): ProjectMediaEntry[] {
  const assetByMediaId = new Map<string, MediaAsset>();
  for (const a of assets) {
    assetByMediaId.set(a.mediaId, a);
  }
  const songs = lyricSongs ?? loadLyricSongs();
  const songById = new Map<string, LyricSong>();
  for (const s of songs) {
    songById.set(s.id, s);
  }

  const seen = new Map<string, ProjectMediaEntry>();
  const register = (
    mediaId?: string,
    fallbackName?: string,
    explicitKind?: PreloadAssetKind,
    htmlMeta?: {
      bundleId?: string;
      entryPath?: string;
      hostingMode?: 'local' | 'server';
      serviceSlug?: string;
    }
  ) => {
    if (!mediaId) return;
    const prev = seen.get(mediaId);
    if (prev) {
      if (htmlMeta) {
        if (htmlMeta.bundleId && !prev.htmlBundleId) prev.htmlBundleId = htmlMeta.bundleId;
        if (htmlMeta.entryPath && !prev.htmlEntryPath) prev.htmlEntryPath = htmlMeta.entryPath;
        if (htmlMeta.hostingMode && !prev.htmlHostingMode) {
          prev.htmlHostingMode = htmlMeta.hostingMode;
        }
        if (htmlMeta.serviceSlug && !prev.htmlServiceSlug) {
          prev.htmlServiceSlug = htmlMeta.serviceSlug;
        }
      }
      return;
    }
    const asset = assetByMediaId.get(mediaId);
    const name = asset?.fileName || fallbackName || mediaId;
    const inferredMime = inferMediaMime(name, asset?.mimeType);

    let assetKind: PreloadAssetKind = explicitKind || 'other';
    if (!explicitKind) {
      if (asset?.type === 'video' || inferredMime.startsWith('video/')) assetKind = 'video';
      else if (asset?.type === 'audio' || inferredMime.startsWith('audio/')) assetKind = 'audio';
      else if (asset?.type === 'image' || inferredMime.startsWith('image/')) assetKind = 'image';
      else if (inferredMime.includes('zip')) assetKind = 'html_zip';
      else if (inferredMime.includes('html')) assetKind = 'html_file';
    }

    seen.set(mediaId, {
      mediaId,
      name,
      sizeBytes: asset?.sizeBytes || 0,
      isVideo: assetKind === 'video',
      assetKind,
      htmlBundleId: htmlMeta?.bundleId,
      htmlEntryPath: htmlMeta?.entryPath,
      htmlHostingMode: htmlMeta?.hostingMode,
      htmlServiceSlug: htmlMeta?.serviceSlug,
    });
  };

  for (const item of project.items) {
    if (item.mediaId) {
      const topKind: PreloadAssetKind | undefined =
        item.type === 'video'
          ? 'video'
          : item.type === 'image'
            ? 'image'
            : item.type === 'html'
              ? 'html_file'
              : undefined;
      register(item.mediaId, item.mediaName || item.name, topKind);
    }

    register(item.fallbackMediaId, item.fallbackMediaName, 'image');
    if (item.pptMeta?.bgMediaId) {
      register(item.pptMeta.bgMediaId, `${item.name} 背景`, 'image');
    }

    const layerLists =
      item.type === 'ppt' && item.pptDeck && item.pptDeck.slides.length > 0
        ? item.pptDeck.slides.map((s) => {
            if (s.bgMediaId) {
              register(s.bgMediaId, `${s.title} 背景`, 'image');
            }
            return s.layers;
          })
        : [getProgramLayers(item)];

    for (const layers of layerLists) {
      for (const lyr of layers) {
        if (!SKIP_LAYER_TYPES.has(lyr.type)) {
          if (lyr.type === 'html') {
            const cfg = lyr.htmlConfig;
            if (cfg?.mode !== 'url') {
              const htmlKind: PreloadAssetKind = cfg?.mode === 'zip' ? 'html_zip' : 'html_file';
              const primaryId = lyr.mediaId || cfg?.bundleId;
              register(primaryId, lyr.mediaName || lyr.name, htmlKind, {
                bundleId: cfg?.bundleId,
                entryPath: cfg?.entryPath,
                hostingMode: cfg?.hostingMode,
                serviceSlug: cfg?.serviceSlug,
              });
              if (cfg?.bundleId && lyr.mediaId && cfg.bundleId !== lyr.mediaId) {
                register(cfg.bundleId, lyr.mediaName || lyr.name, htmlKind, {
                  bundleId: cfg.bundleId,
                  entryPath: cfg.entryPath,
                  hostingMode: cfg.hostingMode,
                  serviceSlug: cfg.serviceSlug,
                });
              }
            }
          } else {
            const layerKind: PreloadAssetKind | undefined =
              lyr.type === 'video'
                ? 'video'
                : lyr.type === 'audio'
                  ? 'audio'
                  : lyr.type === 'image'
                    ? 'image'
                    : undefined;
            register(lyr.mediaId, lyr.mediaName || lyr.name, layerKind);
          }
        }
        if (lyr.type === 'lyric' && lyr.lyricConfig) {
          const song =
            (lyr.lyricConfig.songId ? songById.get(lyr.lyricConfig.songId) : undefined) ||
            lyr.lyricConfig.songSnapshot;
          if (song?.mediaId) {
            register(song.mediaId, song.mediaName || `${song.title} 伴奏`, 'audio');
          }
        }
      }
    }
  }

  return Array.from(seen.values());
}

async function fetchMediaCodecInfo(
  baseUrl: string,
  mediaId: string,
  signal?: AbortSignal
): Promise<RemoteMediaInfo | null> {
  if (!baseUrl) return null;
  const timeoutCtrl = new AbortController();
  const onAbort = () => timeoutCtrl.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = window.setTimeout(() => timeoutCtrl.abort(), 5000);
  try {
    const resp = await fetch(`${baseUrl}/api/media/info/${encodeURIComponent(mediaId)}`, {
      signal: timeoutCtrl.signal,
    });
    if (!resp.ok) return null;
    return (await resp.json()) as RemoteMediaInfo;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

async function probeServerUrlWithTimeout(url: string, signal?: AbortSignal): Promise<boolean> {
  if (!url) return false;
  const timeoutCtrl = new AbortController();
  const onAbort = () => timeoutCtrl.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = window.setTimeout(() => timeoutCtrl.abort(), 3500);
  try {
    const resp = await fetch(url, { method: 'HEAD', cache: 'no-store', signal: timeoutCtrl.signal });
    return resp.ok;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

async function warmMediaEntryIntoMemory(
  entry: ProjectMediaEntry,
  baseUrl: string,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) return;

  try {
    if (entry.assetKind === 'html_file' || entry.assetKind === 'html_zip') {
      // Warm server HTML endpoints if configured
      if (entry.htmlServiceSlug && baseUrl) {
        const svcProbe = getServerHtmlServiceEntryUrl(baseUrl, entry.htmlServiceSlug);
        if (svcProbe && (await probeServerUrlWithTimeout(svcProbe, signal))) {
          markServerHtmlUrlWarm(svcProbe);
        }
      }
      const bundleId = entry.htmlBundleId || entry.mediaId;
      const entryPath = entry.htmlEntryPath || 'index.html';
      if (bundleId) {
        const bundleUrl = getServerHtmlBundleEntryUrl(bundleId, entryPath);
        if (bundleUrl && (await probeServerUrlWithTimeout(bundleUrl, signal))) {
          markServerHtmlUrlWarm(bundleUrl);
        }
      }

      if (signal?.aborted) return;
      const rec = await getMediaRecord(entry.mediaId);
      if (!rec?.blob || rec.blob.size === 0) return;

      const looksLikeZip = entry.assetKind === 'html_zip' || (await isZipBlob(rec.blob));
      if (signal?.aborted) return;
      if (looksLikeZip) {
        await warmOfflineHtmlBundleFromBlob(bundleId || entry.mediaId, rec.blob, entryPath).catch(
          () => {}
        );
      } else {
        await warmSingleHtmlFromBlob(entry.mediaId, rec.blob).catch(() => {});
      }
      return;
    }

    const objUrl = await warmLocalMediaUrl(entry.mediaId);
    if (!objUrl || signal?.aborted) return;

    if (entry.assetKind === 'image') {
      await warmDecodedImage(objUrl);
    } else if (entry.assetKind === 'video' || entry.assetKind === 'audio') {
      await warmMediaStreamBuffer(objUrl, entry.assetKind);
    }
  } catch {
    // Keep preloading resilient; warming failure should never block cue playback
  }
}

async function runWithConcurrency<T>(
  list: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
  signal?: AbortSignal
): Promise<void> {
  if (list.length === 0) return;
  let cursor = 0;
  const runWorker = async () => {
    while (cursor < list.length) {
      if (signal?.aborted) return;
      const item = list[cursor++];
      await worker(item);
    }
  };
  const workers = Array.from({ length: Math.min(concurrency, list.length) }, () => runWorker());
  await Promise.all(workers);
}

export async function preloadProjectMedia(
  project: Project,
  assets: MediaAsset[],
  serverUrl: string,
  onProgress: (info: MediaPreloadProgress) => void,
  signal?: AbortSignal,
  lyricSongs?: LyricSong[]
): Promise<boolean> {
  const entries = extractProjectMediaEntries(project, assets, lyricSongs);
  if (entries.length === 0) {
    onProgress({
      status: 'ready',
      progressPct: 100,
      readyCount: 0,
      totalCount: 0,
      currentFileName: '',
      totalBytes: 0,
      loadedBytes: 0,
    });
    return true;
  }

  const baseUrl = (
    serverUrl ||
    getMediaServerBaseUrl() ||
    (typeof window !== 'undefined' ? window.location.origin : '')
  ).replace(/\/+$/, '');
  const tasks: Array<{ entry: ProjectMediaEntry; useCompat: boolean }> = [];
  const alreadyLocalEntries: ProjectMediaEntry[] = [];

  for (const entry of entries) {
    if (signal?.aborted) return false;
    const compatKey = getMediaCompatKey(entry.mediaId);
    if (await hasMediaBlob(compatKey)) {
      markPreferCompat(entry.mediaId);
      alreadyLocalEntries.push(entry);
      continue;
    }

    const hasRaw = await hasMediaBlob(entry.mediaId);
    if (entry.isVideo && baseUrl) {
      const info = await fetchMediaCodecInfo(baseUrl, entry.mediaId, signal);
      if (info && info.ffmpegAvailable && !canBrowserDecodeMedia(info)) {
        tasks.push({ entry, useCompat: true });
        continue;
      }
    }

    if (!hasRaw) {
      tasks.push({ entry, useCompat: false });
    } else {
      alreadyLocalEntries.push(entry);
    }
  }

  // Warm all already-cached media in parallel without blocking downloads
  const warmPromise = runWithConcurrency(
    alreadyLocalEntries,
    3,
    (entry) => warmMediaEntryIntoMemory(entry, baseUrl, signal),
    signal
  );

  const totalCount = entries.length;
  let readyCount = totalCount - tasks.length;

  if (tasks.length === 0) {
    await warmPromise;
    onProgress({
      status: 'ready',
      progressPct: 100,
      readyCount: totalCount,
      totalCount,
      currentFileName: '',
      totalBytes: 0,
      loadedBytes: 0,
    });
    return true;
  }

  if (!baseUrl) {
    await warmPromise;
    onProgress({
      status: 'error',
      progressPct: Math.round((readyCount / totalCount) * 100),
      readyCount,
      totalCount,
      currentFileName: tasks[0].entry.name,
      totalBytes: 0,
      loadedBytes: 0,
      errorMsg: '未配置服务器地址，无法下载缺失素材',
    });
    return false;
  }

  const estimatedTotal = tasks.reduce((acc, t) => acc + (t.entry.sizeBytes || 1024 * 1024), 0);
  let completedBytes = 0;
  let failedCount = 0;

  for (const { entry, useCompat } of tasks) {
    if (signal?.aborted) return false;

    onProgress({
      status: 'downloading',
      progressPct: Math.round((readyCount / totalCount) * 100),
      readyCount,
      totalCount,
      currentFileName: entry.name,
      totalBytes: estimatedTotal,
      loadedBytes: completedBytes,
    });

    try {
      const endpoint = useCompat ? 'compat' : 'file';
      const resp = await fetch(`${baseUrl}/api/media/${endpoint}/${encodeURIComponent(entry.mediaId)}`, {
        signal,
      });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }

      const contentType = useCompat
        ? 'video/mp4'
        : inferMediaMime(entry.name, resp.headers.get('content-type') || undefined);
      const contentLength = Number(resp.headers.get('content-length') || entry.sizeBytes || 0);
      const reader = resp.body?.getReader();

      let blob: Blob;
      if (reader) {
        const chunks: BlobPart[] = [];
        let fileLoaded = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunks.push(value);
            fileLoaded += value.byteLength;
            const currentTotalLoaded = completedBytes + fileLoaded;
            const fileFrac = contentLength > 0 ? Math.min(1, fileLoaded / contentLength) : 0.5;
            const overallPct = Math.min(
              99,
              Math.round(((readyCount + fileFrac) / totalCount) * 100)
            );
            onProgress({
              status: 'downloading',
              progressPct: overallPct,
              readyCount,
              totalCount,
              currentFileName: entry.name,
              totalBytes: estimatedTotal,
              loadedBytes: currentTotalLoaded,
            });
          }
        }
        blob = new Blob(chunks, { type: contentType });
        completedBytes += fileLoaded;
      } else {
        const raw = await resp.blob();
        blob =
          raw.type && raw.type !== 'application/octet-stream'
            ? raw
            : raw.slice(0, raw.size, contentType);
        completedBytes += blob.size;
      }

      if (useCompat) {
        await saveMediaBlob(getMediaCompatKey(entry.mediaId), blob, `${entry.name}.mp4`);
        markPreferCompat(entry.mediaId);
      } else {
        await saveMediaBlob(entry.mediaId, blob, entry.name);
      }

      // Immediately warm downloaded media (URL, image bitmap, HTML parse, video buffer)
      await warmMediaEntryIntoMemory(entry, baseUrl, signal);
      readyCount += 1;

      onProgress({
        status: readyCount === totalCount ? 'ready' : 'downloading',
        progressPct: Math.round((readyCount / totalCount) * 100),
        readyCount,
        totalCount,
        currentFileName: entry.name,
        totalBytes: estimatedTotal,
        loadedBytes: completedBytes,
      });
    } catch {
      if (signal?.aborted) return false;
      // Do not abort the rest of the cues if a single asset is missing on server
      failedCount += 1;
      readyCount += 1;
      // Still try warming server HTML endpoints if this was a server-hosted HTML cue
      if (entry.assetKind === 'html_file' || entry.assetKind === 'html_zip') {
        await warmMediaEntryIntoMemory(entry, baseUrl, signal);
      }
    }
  }

  await warmPromise;
  onProgress({
    status: failedCount === tasks.length && tasks.length > 0 ? 'error' : 'ready',
    progressPct: 100,
    readyCount: totalCount,
    totalCount,
    currentFileName: '',
    totalBytes: estimatedTotal,
    loadedBytes: completedBytes,
    errorMsg:
      failedCount > 0 && failedCount === tasks.length ? '部分素材暂未上传至服务端' : undefined,
  });
  return failedCount === 0;
}

export async function preloadAllProjectsMedia(
  projects: Project[],
  activeProjectId: string | null,
  assets: MediaAsset[],
  serverUrl: string,
  onActiveProgress: (info: MediaPreloadProgress) => void,
  signal?: AbortSignal,
  lyricSongs?: LyricSong[]
): Promise<void> {
  if (!projects || projects.length === 0) {
    onActiveProgress({
      status: 'ready',
      progressPct: 100,
      readyCount: 0,
      totalCount: 0,
      currentFileName: '',
      totalBytes: 0,
      loadedBytes: 0,
    });
    return;
  }

  const active =
    (activeProjectId ? projects.find((p) => p.id === activeProjectId) : null) || projects[0];
  const others = projects.filter((p) => p.id !== active.id);

  // Priority 1: Active project (drives progress overlay if files need downloading)
  await preloadProjectMedia(active, assets, serverUrl, onActiveProgress, signal, lyricSongs);
  if (signal?.aborted) return;

  // Priority 2: Silently preload & warm ALL remaining projects in background for instant switching
  const noopProgress = () => {};
  for (const proj of others) {
    if (signal?.aborted) return;
    await preloadProjectMedia(proj, assets, serverUrl, noopProgress, signal, lyricSongs);
  }
}

export async function warmProjectsMediaInBackground(
  projects: Project[],
  assets: MediaAsset[],
  serverUrl: string,
  signal?: AbortSignal,
  lyricSongs?: LyricSong[]
): Promise<void> {
  if (!projects || projects.length === 0) return;
  const baseUrl = (
    serverUrl ||
    getMediaServerBaseUrl() ||
    (typeof window !== 'undefined' ? window.location.origin : '')
  ).replace(/\/+$/, '');

  const seenIds = new Set<string>();
  const allEntries: ProjectMediaEntry[] = [];
  for (const proj of projects) {
    const entries = extractProjectMediaEntries(proj, assets, lyricSongs);
    for (const e of entries) {
      if (!seenIds.has(e.mediaId)) {
        seenIds.add(e.mediaId);
        allEntries.push(e);
      }
    }
  }

  await runWithConcurrency(
    allEntries,
    3,
    async (entry) => {
      if (signal?.aborted) return;
      const hasCompat = await hasMediaBlob(getMediaCompatKey(entry.mediaId));
      if (hasCompat) {
        markPreferCompat(entry.mediaId);
      }
      await warmMediaEntryIntoMemory(entry, baseUrl, signal);
    },
    signal
  );
}
