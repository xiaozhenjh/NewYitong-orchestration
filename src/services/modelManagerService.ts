import { normalizeServerUrl } from './startupConfig';
import type { ModelPresetId } from '../workers/alignment.worker';

export type ModelPurpose = 'live_align' | 'offline_align' | 'vad' | 'vocab' | 'general';

export const MODEL_PURPOSE_OPTIONS: Array<{ id: ModelPurpose; label: string }> = [
  { id: 'live_align', label: '导播实时对齐' },
  { id: 'offline_align', label: '离线原唱打轴' },
  { id: 'vad', label: '人声边界检测' },
  { id: 'vocab', label: '词表文件' },
  { id: 'general', label: '通用模型' },
];

export function getModelPurposeLabel(purpose?: string): string {
  const matched = MODEL_PURPOSE_OPTIONS.find((item) => item.id === purpose);
  return matched ? matched.label : '通用模型';
}

export interface ServerPresetStatus {
  id: Exclude<ModelPresetId, 'builtin'>;
  label: string;
  approxTotalBytes: number;
  downloaded: boolean;
  status: 'not_downloaded' | 'downloading' | 'downloaded' | 'error';
  progress: number;
  downloadedBytes: number;
  totalBytes: number;
  speedBps?: number;
  currentFile?: string;
  error?: string;
  files: Array<{ fileName: string; exists: boolean; sizeBytes: number }>;
}

export interface ServerStoredModel {
  fileName: string;
  sizeBytes: number;
  purpose: ModelPurpose;
  pairedVocabName?: string;
  updatedAt?: string;
  url: string;
}

export interface ServerModelsStatusResponse {
  ok: boolean;
  ortWasmReady: boolean;
  presets: ServerPresetStatus[];
  models: ServerStoredModel[];
}

export interface ResumableUploadProgress {
  uploadedBytes: number;
  totalBytes: number;
  percent: number;
  speedBps: number;
  chunkIndex: number;
  totalChunks: number;
  resumedFromBytes: number;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${Math.round(bytes)} B`;
}

export function formatSpeed(bps?: number): string {
  if (!bps || !Number.isFinite(bps) || bps <= 0) return '';
  if (bps >= 1024 * 1024) {
    return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
  }
  if (bps >= 1024) {
    return `${Math.round(bps / 1024)} KB/s`;
  }
  return `${Math.round(bps)} B/s`;
}

export function buildUploadId(file: { name: string; size: number; lastModified: number }): string {
  const raw = `${file.name}|${file.size}|${file.lastModified}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + ((i + 1) & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const p1 = (h1 >>> 0).toString(36).padStart(7, '0');
  const p2 = (h2 >>> 0).toString(36).padStart(7, '0');
  const sizeTag = Math.max(0, Math.floor(file.size)).toString(36);
  return `mdl_${p1}_${p2}_${sizeTag}`.slice(0, 48);
}

export async function fetchServerModelsStatus(
  serverUrl: string
): Promise<ServerModelsStatusResponse | null> {
  const base = normalizeServerUrl(serverUrl);
  if (!base) return null;
  const resp = await fetch(`${base}/api/models/status`);
  if (!resp.ok) {
    throw new Error(`获取模型状态失败 (HTTP ${resp.status})`);
  }
  return (await resp.json()) as ServerModelsStatusResponse;
}

export async function uploadModelWithResume(params: {
  file: File;
  purpose: ModelPurpose;
  serverUrl: string;
  pairedVocabName?: string;
  signal?: AbortSignal;
  onProgress?: (prog: ResumableUploadProgress) => void;
}): Promise<{ fileName: string; purpose: ModelPurpose; sizeBytes: number; url: string }> {
  const base = normalizeServerUrl(params.serverUrl);
  if (!base) {
    throw new Error('请先连接本地服务端后再上传模型');
  }
  if (!params.purpose) {
    throw new Error('请先选择模型用途');
  }

  const uploadId = buildUploadId(params.file);
  const initResp = await fetch(`${base}/api/models/upload/init`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: params.signal,
    body: JSON.stringify({
      uploadId,
      fileName: params.file.name,
      totalSize: params.file.size,
      purpose: params.purpose,
      pairedVocabName: params.pairedVocabName,
    }),
  });

  const initData = (await initResp.json().catch(() => ({}))) as {
    ok?: boolean;
    uploadedBytes?: number;
    chunkSize?: number;
    error?: string;
  };
  if (!initResp.ok || !initData.ok) {
    throw new Error(initData.error || `初始化上传失败 (HTTP ${initResp.status})`);
  }

  const chunkSize = Math.max(512 * 1024, Number(initData.chunkSize || 4 * 1024 * 1024));
  const totalBytes = params.file.size;
  const totalChunks = Math.max(1, Math.ceil(totalBytes / chunkSize));
  const resumedFromBytes = Math.max(0, Math.min(totalBytes, Number(initData.uploadedBytes || 0)));
  let offset = resumedFromBytes;

  const sessionStartMs = performance.now();
  let lastSpeedSampleMs = sessionStartMs;
  let lastSpeedSampleBytes = offset;
  let currentSpeedBps = 0;

  params.onProgress?.({
    uploadedBytes: offset,
    totalBytes,
    percent: totalBytes > 0 ? Math.min(99, Math.round((offset / totalBytes) * 100)) : 0,
    speedBps: 0,
    chunkIndex: Math.min(totalChunks, Math.floor(offset / chunkSize) + 1),
    totalChunks,
    resumedFromBytes,
  });

  while (offset < totalBytes) {
    if (params.signal?.aborted) {
      throw new DOMException('上传已暂停', 'AbortError');
    }

    const end = Math.min(totalBytes, offset + chunkSize);
    const slice = params.file.slice(offset, end);
    let chunkUploaded = false;
    let lastChunkErr: Error | null = null;

    for (let attempt = 0; attempt < 3; attempt++) {
      if (params.signal?.aborted) {
        throw new DOMException('上传已暂停', 'AbortError');
      }
      try {
        const chunkResp = await fetch(`${base}/api/models/upload/chunk`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-Upload-Id': uploadId,
            'X-Offset': String(offset),
          },
          body: slice,
          signal: params.signal,
        });

        if (chunkResp.status === 409) {
          const conflict = (await chunkResp.json().catch(() => ({}))) as {
            currentOffset?: number;
            error?: string;
          };
          if (typeof conflict.currentOffset === 'number' && conflict.currentOffset >= 0) {
            offset = Math.min(totalBytes, conflict.currentOffset);
            chunkUploaded = true;
            break;
          }
        }

        const chunkJson = (await chunkResp.json().catch(() => ({}))) as {
          ok?: boolean;
          uploadedBytes?: number;
          error?: string;
        };
        if (!chunkResp.ok || !chunkJson.ok) {
          throw new Error(chunkJson.error || `分片写入失败 (HTTP ${chunkResp.status})`);
        }

        offset = typeof chunkJson.uploadedBytes === 'number' ? chunkJson.uploadedBytes : end;
        const now = performance.now();
        const dtMs = now - lastSpeedSampleMs;
        if (dtMs >= 250) {
          currentSpeedBps = Math.max(
            0,
            Math.round(((offset - lastSpeedSampleBytes) * 1000) / dtMs)
          );
          lastSpeedSampleMs = now;
          lastSpeedSampleBytes = offset;
        }

        params.onProgress?.({
          uploadedBytes: offset,
          totalBytes,
          percent: totalBytes > 0 ? Math.min(99, Math.round((offset / totalBytes) * 100)) : 99,
          speedBps: currentSpeedBps,
          chunkIndex: Math.min(totalChunks, Math.ceil(offset / chunkSize)),
          totalChunks,
          resumedFromBytes,
        });

        chunkUploaded = true;
        break;
      } catch (err) {
        if (params.signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
          throw err;
        }
        lastChunkErr = err instanceof Error ? err : new Error('分片上传失败');
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
      }
    }

    if (!chunkUploaded) {
      throw lastChunkErr || new Error('分片上传失败');
    }
  }

  const completeResp = await fetch(`${base}/api/models/upload/complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: params.signal,
    body: JSON.stringify({ uploadId }),
  });
  const completeJson = (await completeResp.json().catch(() => ({}))) as {
    ok?: boolean;
    fileName?: string;
    purpose?: ModelPurpose;
    sizeBytes?: number;
    url?: string;
    error?: string;
  };
  if (!completeResp.ok || !completeJson.ok || !completeJson.fileName) {
    throw new Error(completeJson.error || '完成上传校验失败');
  }

  params.onProgress?.({
    uploadedBytes: totalBytes,
    totalBytes,
    percent: 100,
    speedBps: currentSpeedBps,
    chunkIndex: totalChunks,
    totalChunks,
    resumedFromBytes,
  });

  return {
    fileName: completeJson.fileName,
    purpose: completeJson.purpose || params.purpose,
    sizeBytes: completeJson.sizeBytes || totalBytes,
    url: completeJson.url || `/api/models/${encodeURIComponent(completeJson.fileName)}`,
  };
}

export async function updateServerModelPurpose(
  fileName: string,
  purpose: ModelPurpose,
  serverUrl: string
): Promise<void> {
  const base = normalizeServerUrl(serverUrl);
  if (!base) throw new Error('请先连接服务端');
  const resp = await fetch(`${base}/api/models/${encodeURIComponent(fileName)}/purpose`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ purpose }),
  });
  const data = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!resp.ok || !data.ok) {
    throw new Error(data.error || '更新用途失败');
  }
}

export async function deleteServerModel(fileName: string, serverUrl: string): Promise<void> {
  const base = normalizeServerUrl(serverUrl);
  if (!base) throw new Error('请先连接服务端');
  const resp = await fetch(`${base}/api/models/${encodeURIComponent(fileName)}`, {
    method: 'DELETE',
  });
  if (!resp.ok) {
    throw new Error(`删除模型失败 (HTTP ${resp.status})`);
  }
}

export async function pullCustomMirrorModel(params: {
  url: string;
  fileName?: string;
  purpose: ModelPurpose;
  serverUrl: string;
}): Promise<{ fileName: string; purpose: ModelPurpose; sizeBytes: number }> {
  const base = normalizeServerUrl(params.serverUrl);
  if (!base) throw new Error('请先连接服务端');
  const trimmed = params.url.trim();
  const inferredName =
    params.fileName?.trim() || trimmed.split('?')[0].split('/').pop() || 'custom-model.onnx';

  const resp = await fetch(`${base}/api/models/pull`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      url: trimmed,
      fileName: inferredName,
      purpose: params.purpose,
    }),
  });
  const data = (await resp.json().catch(() => ({}))) as {
    ok?: boolean;
    fileName?: string;
    purpose?: ModelPurpose;
    sizeBytes?: number;
    error?: string;
  };
  if (!resp.ok || !data.ok || !data.fileName) {
    throw new Error(data.error || '拉取模型失败');
  }
  return {
    fileName: data.fileName,
    purpose: data.purpose || params.purpose,
    sizeBytes: data.sizeBytes || 0,
  };
}
