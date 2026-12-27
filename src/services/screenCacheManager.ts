import { LyricSong, MediaAsset, Project, getProgramLayers } from '../types/program';
import { loadLyricSongs } from './lyricStore';
import {
  RemoteMediaInfo,
  canBrowserDecodeMedia,
  getMediaCompatKey,
  getMediaServerBaseUrl,
  hasMediaBlob,
  inferMediaMime,
  markPreferCompat,
  saveMediaBlob,
} from './mediaStore';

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

export interface ProjectMediaEntry {
  mediaId: string;
  name: string;
  sizeBytes: number;
  isVideo: boolean;
}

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
  const register = (mediaId?: string, fallbackName?: string, isVideo = false) => {
    if (!mediaId || seen.has(mediaId)) return;
    const asset = assetByMediaId.get(mediaId);
    const name = asset?.fileName || fallbackName || mediaId;
    const inferredMime = inferMediaMime(name, asset?.mimeType);
    seen.set(mediaId, {
      mediaId,
      name,
      sizeBytes: asset?.sizeBytes || 0,
      isVideo: isVideo || asset?.type === 'video' || inferredMime.startsWith('video/'),
    });
  };

  for (const item of project.items) {
    register(item.mediaId, item.mediaName || item.name, item.type === 'video');
    register(item.fallbackMediaId, item.fallbackMediaName, false);
    if (item.pptMeta?.bgMediaId) {
      register(item.pptMeta.bgMediaId, `${item.name} 背景`, false);
    }
    const layerLists =
      item.type === 'ppt' && item.pptDeck && item.pptDeck.slides.length > 0
        ? item.pptDeck.slides.map((s) => {
            if (s.bgMediaId) {
              register(s.bgMediaId, `${s.title} 背景`, false);
            }
            return s.layers;
          })
        : [getProgramLayers(item)];

    for (const layers of layerLists) {
      for (const lyr of layers) {
        if (lyr.type !== 'color' && lyr.type !== 'shape' && lyr.type !== 'table' && lyr.type !== 'chart') {
          register(lyr.mediaId, lyr.mediaName || lyr.name, lyr.type === 'video');
        }
        if (lyr.type === 'lyric' && lyr.lyricConfig) {
          const song =
            (lyr.lyricConfig.songId ? songById.get(lyr.lyricConfig.songId) : undefined) ||
            lyr.lyricConfig.songSnapshot;
          if (song?.mediaId) {
            register(song.mediaId, song.mediaName || `${song.title} 伴奏`, false);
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
  try {
    const resp = await fetch(`${baseUrl}/api/media/info/${encodeURIComponent(mediaId)}`, {
      signal,
    });
    if (!resp.ok) return null;
    return (await resp.json()) as RemoteMediaInfo;
  } catch {
    return null;
  }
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

  const baseUrl = (serverUrl || getMediaServerBaseUrl()).replace(/\/+$/, '');
  const tasks: Array<{ entry: ProjectMediaEntry; useCompat: boolean }> = [];

  for (const entry of entries) {
    if (signal?.aborted) return false;
    const compatKey = getMediaCompatKey(entry.mediaId);
    if (await hasMediaBlob(compatKey)) {
      markPreferCompat(entry.mediaId);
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
    }
  }

  const totalCount = entries.length;
  let readyCount = totalCount - tasks.length;

  if (tasks.length === 0) {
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
        blob = raw.type && raw.type !== 'application/octet-stream'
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
    } catch (err) {
      if (signal?.aborted) return false;
      onProgress({
        status: 'error',
        progressPct: Math.round((readyCount / totalCount) * 100),
        readyCount,
        totalCount,
        currentFileName: entry.name,
        totalBytes: estimatedTotal,
        loadedBytes: completedBytes,
        errorMsg: err instanceof Error ? err.message : '素材下载失败',
      });
      return false;
    }
  }

  onProgress({
    status: 'ready',
    progressPct: 100,
    readyCount: totalCount,
    totalCount,
    currentFileName: '',
    totalBytes: estimatedTotal,
    loadedBytes: completedBytes,
  });
  return true;
}
