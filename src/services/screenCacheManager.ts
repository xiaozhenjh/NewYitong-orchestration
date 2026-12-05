import { MediaAsset, Project, getProgramLayers } from '../types/program';
import { getMediaServerBaseUrl, hasMediaBlob, saveMediaBlob } from './mediaStore';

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
}

export function extractProjectMediaEntries(
  project: Project,
  assets: MediaAsset[]
): ProjectMediaEntry[] {
  const assetByMediaId = new Map<string, MediaAsset>();
  for (const a of assets) {
    assetByMediaId.set(a.mediaId, a);
  }

  const seen = new Map<string, ProjectMediaEntry>();
  const register = (mediaId?: string, fallbackName?: string) => {
    if (!mediaId || seen.has(mediaId)) return;
    const asset = assetByMediaId.get(mediaId);
    seen.set(mediaId, {
      mediaId,
      name: asset?.fileName || fallbackName || mediaId,
      sizeBytes: asset?.sizeBytes || 0,
    });
  };

  for (const item of project.items) {
    register(item.mediaId, item.mediaName || item.name);
    register(item.fallbackMediaId, item.fallbackMediaName);
    const layers = getProgramLayers(item);
    for (const lyr of layers) {
      if (lyr.type !== 'color') {
        register(lyr.mediaId, lyr.mediaName || lyr.name);
      }
    }
  }

  return Array.from(seen.values());
}

export async function preloadProjectMedia(
  project: Project,
  assets: MediaAsset[],
  serverUrl: string,
  onProgress: (info: MediaPreloadProgress) => void,
  signal?: AbortSignal
): Promise<boolean> {
  const entries = extractProjectMediaEntries(project, assets);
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

  const missing: ProjectMediaEntry[] = [];
  for (const entry of entries) {
    const exists = await hasMediaBlob(entry.mediaId);
    if (!exists) {
      missing.push(entry);
    }
  }

  const totalCount = entries.length;
  let readyCount = totalCount - missing.length;

  if (missing.length === 0) {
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

  const baseUrl = (serverUrl || getMediaServerBaseUrl()).replace(/\/+$/, '');
  if (!baseUrl) {
    onProgress({
      status: 'error',
      progressPct: Math.round((readyCount / totalCount) * 100),
      readyCount,
      totalCount,
      currentFileName: missing[0].name,
      totalBytes: 0,
      loadedBytes: 0,
      errorMsg: '未配置服务器地址，无法下载缺失素材',
    });
    return false;
  }

  const estimatedTotal = missing.reduce((acc, m) => acc + (m.sizeBytes || 1024 * 1024), 0);
  let completedBytes = 0;

  for (const entry of missing) {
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
      const resp = await fetch(`${baseUrl}/api/media/file/${encodeURIComponent(entry.mediaId)}`, {
        signal,
      });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }

      const contentType = resp.headers.get('content-type') || 'application/octet-stream';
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
        blob = await resp.blob();
        completedBytes += blob.size;
      }

      await saveMediaBlob(entry.mediaId, blob, entry.name);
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
