import * as ort from 'onnxruntime-web/wasm';
import type { AlignmentEngineKind, LyricLine } from '../types/program';

export type ModelPresetId =
  | 'builtin'
  | 'qwen3-aligner-q4'
  | 'whisperx-wav2vec2-zh'
  | 'silero-vad-v5'
  | 'wenet-ctc-zh';
export type ModelSourceKind = 'builtin' | 'preset' | 'server' | 'mirror';
export type ModelPurpose = 'live_align' | 'offline_align' | 'vad' | 'vocab' | 'general';

export interface DomesticModelPreset {
  id: ModelPresetId;
  label: string;
  category: 'online' | 'offline' | 'general';
  sizeLabel: string;
  files: Array<{
    fileName: string;
    mirrorUrl: string;
    backupMirrorUrl?: string;
  }>;
}

export const DOMESTIC_MODEL_PRESETS: DomesticModelPreset[] = [
  {
    id: 'qwen3-aligner-q4',
    label: 'Qwen3-ForcedAligner-0.6B (q4 ONNX)',
    category: 'online',
    sizeLabel: '565 MB',
    files: [
      {
        fileName: 'qwen3-aligner-q4.onnx',
        mirrorUrl:
          'https://hf-mirror.com/Chris-Kode/qwen3-forced-aligner-0.6b-onnx/resolve/main/qwen3-forced-aligner-0.6b-q4.onnx',
      },
      {
        fileName: 'qwen3-aligner-vocab.json',
        mirrorUrl:
          'https://modelscope.cn/models/Qwen/Qwen3-ForcedAligner-0.6B/resolve/master/vocab.json',
        backupMirrorUrl:
          'https://hf-mirror.com/Qwen/Qwen3-ForcedAligner-0.6B/resolve/main/vocab.json',
      },
    ],
  },
  {
    id: 'whisperx-wav2vec2-zh',
    label: 'WhisperX + 中文 Wav2Vec2 对齐',
    category: 'offline',
    sizeLabel: '232 MB',
    files: [
      {
        fileName: 'whisperx-wav2vec2-zh.onnx',
        mirrorUrl:
          'https://modelscope.cn/models/onnx-community/wav2vec2-large-xlsr-53-chinese-zh-cn-ONNX/resolve/master/onnx/model_q4.onnx',
        backupMirrorUrl:
          'https://hf-mirror.com/onnx-community/wav2vec2-large-xlsr-53-chinese-zh-cn-ONNX/resolve/main/onnx/model_q4.onnx',
      },
      {
        fileName: 'whisperx-wav2vec2-vocab.json',
        mirrorUrl:
          'https://modelscope.cn/models/onnx-community/wav2vec2-large-xlsr-53-chinese-zh-cn-ONNX/resolve/master/vocab.json',
        backupMirrorUrl:
          'https://hf-mirror.com/onnx-community/wav2vec2-large-xlsr-53-chinese-zh-cn-ONNX/resolve/main/vocab.json',
      },
    ],
  },
  {
    id: 'silero-vad-v5',
    label: 'Silero VAD v5 人声检测',
    category: 'general',
    sizeLabel: '2.2 MB',
    files: [
      {
        fileName: 'silero-vad-v5.onnx',
        mirrorUrl:
          'https://modelscope.cn/models/manyeyes/silero-vad-v5-onnx/resolve/master/silero_vad.onnx',
        backupMirrorUrl:
          'https://hf-mirror.com/onnx-community/silero-vad/resolve/main/onnx/model.onnx',
      },
    ],
  },
  {
    id: 'wenet-ctc-zh',
    label: 'WeNet CTC 中文对齐',
    category: 'general',
    sizeLabel: '38.8 MB',
    files: [
      {
        fileName: 'wenet-ctc-encoder.int8.onnx',
        mirrorUrl:
          'https://modelscope.cn/models/manyeyes/wenet-u2pp-conformer-aishell-onnx-offline-20210601/resolve/master/encoder.int8.onnx',
      },
      {
        fileName: 'wenet-ctc-head.int8.onnx',
        mirrorUrl:
          'https://modelscope.cn/models/manyeyes/wenet-u2pp-conformer-aishell-onnx-offline-20210601/resolve/master/ctc.int8.onnx',
      },
      {
        fileName: 'wenet-ctc-tokens.txt',
        mirrorUrl:
          'https://modelscope.cn/models/manyeyes/wenet-u2pp-conformer-aishell-onnx-offline-20210601/resolve/master/tokens.txt',
      },
    ],
  },
];

export interface WorkerInitModelMsg {
  type: 'init_model';
  source: ModelSourceKind;
  presetId?: ModelPresetId;
  modelFileName?: string;
  serverBaseUrl?: string;
  mirrorUrl?: string;
  purpose?: ModelPurpose;
}

export interface WorkerCheckCacheMsg {
  type: 'check_cache';
}

export interface WorkerClearCacheMsg {
  type: 'clear_cache';
}

export interface WorkerOfflineAlignMsg {
  type: 'align_offline';
  jobId: string;
  pcm: Float32Array;
  sampleRate: number;
  lines: LyricLine[];
  durationSec: number;
}

export interface WorkerLiveAlignMsg {
  type: 'align_live';
  pcmWindow: Float32Array;
  sampleRate: number;
  expectedTimeSec: number;
  searchWindowSec: number;
  lines: LyricLine[];
  windowStartSec?: number;
}

export type AlignmentWorkerRequest =
  | WorkerInitModelMsg
  | WorkerCheckCacheMsg
  | WorkerClearCacheMsg
  | WorkerOfflineAlignMsg
  | WorkerLiveAlignMsg;

export type AlignmentWorkerResponse =
  | {
      type: 'cache_status';
      cachedFiles: string[];
      wasmCached: boolean;
      totalBytes: number;
    }
  | {
      type: 'model_progress';
      stage: 'downloading' | 'compiling';
      progress: number;
      message: string;
      engine: AlignmentEngineKind;
      speedBps?: number;
    }
  | {
      type: 'model_ready';
      engine: AlignmentEngineKind;
      presetId: ModelPresetId | 'custom';
      modelName: string;
      cached: boolean;
      purpose?: ModelPurpose;
    }
  | {
      type: 'model_error';
      error: string;
    }
  | {
      type: 'offline_progress';
      jobId: string;
      progress: number;
      message?: string;
    }
  | {
      type: 'offline_result';
      jobId: string;
      lines: LyricLine[];
      engine: AlignmentEngineKind;
      usedModelName: string;
    }
  | {
      type: 'live_result';
      matchedTimeSec: number;
      confidence: number;
      positionVariance: number;
      activeLineIndex: number;
      activeCharIndex: number;
      vadActive: boolean;
      rmsDb: number;
      engine: AlignmentEngineKind;
    };

interface WorkerGlobalBridge {
  onmessage: ((ev: MessageEvent<AlignmentWorkerRequest>) => void) | null;
  postMessage: (msg: AlignmentWorkerResponse) => void;
  location?: Location;
}

const workerBridge = self as unknown as WorkerGlobalBridge;

const MODEL_CACHE_NAME = 'xinyitong-models-v2';

let activeEngine: AlignmentEngineKind = 'builtin';
let loadedModelName = '内置声学对齐引擎';
let qwen3Session: ort.InferenceSession | null = null;
let qwen3VocabMap: Map<string, number> | null = null;
let whisperxSession: ort.InferenceSession | null = null;
let whisperxVocabMap: Map<string, number> | null = null;
let sileroSession: ort.InferenceSession | null = null;
let wenetEncoderSession: ort.InferenceSession | null = null;
let wenetCtcSession: ort.InferenceSession | null = null;
let wenetTokenMap: Map<string, number> | null = null;
let customSession: ort.InferenceSession | null = null;
let cachedWasmBinary: ArrayBuffer | null = null;
let cachedMjsUrl: string | null = null;
let cachedWasmUrl: string | null = null;

// Streaming Silero LSTM state across live frames
let liveSileroState: Float32Array = new Float32Array(2 * 1 * 128);
let liveSileroContext: Float32Array = new Float32Array(64);

function emit(msg: AlignmentWorkerResponse): void {
  workerBridge.postMessage(msg);
}

function resolveOriginBase(serverBaseUrl?: string): string {
  const cleaned = serverBaseUrl ? serverBaseUrl.trim().replace(/\/+$/, '') : '';
  if (cleaned) return cleaned;
  const loc = workerBridge.location;
  if (loc?.origin && loc.origin !== 'null') {
    return loc.origin.replace(/\/+$/, '');
  }
  return '';
}

function validateDomesticFetchUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('不支持的模型协议');
  }
  const host = parsed.hostname.toLowerCase();
  if (host.includes('huggingface.co') && !host.includes('hf-mirror.com')) {
    throw new Error('已禁用海外直连地址，请使用魔搭或国内镜像');
  }
  return parsed.toString();
}

const MODEL_IDB_NAME = 'xinyitong-model-idb-v1';
const MODEL_IDB_VERSION = 1;
const MODEL_IDB_CHUNK_BYTES = 32 * 1024 * 1024;
const MAX_CACHE_STORAGE_BYTES = 240 * 1024 * 1024;
const MAX_IDB_CACHE_BYTES = 1500 * 1024 * 1024;
const WORKER_RANGE_CHUNK_BYTES = 16 * 1024 * 1024;
const WORKER_RANGE_CONCURRENCY = 3;

interface ModelIdbMeta {
  key: string;
  totalBytes: number;
  chunkSize: number;
  chunkCount: number;
  updatedAt: number;
}

function openModelIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(MODEL_IDB_NAME, MODEL_IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('chunks')) {
          db.createObjectStore('chunks', { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function readIdbBinary(key: string): Promise<ArrayBuffer | null> {
  const db = await openModelIdb();
  if (!db) return null;
  try {
    const meta = await new Promise<ModelIdbMeta | undefined>((resolve) => {
      const tx = db.transaction('meta', 'readonly');
      const req = tx.objectStore('meta').get(key);
      req.onsuccess = () => resolve(req.result as ModelIdbMeta | undefined);
      req.onerror = () => resolve(undefined);
    });
    if (!meta || meta.totalBytes <= 0 || meta.chunkCount <= 0) return null;

    const result = new Uint8Array(meta.totalBytes);
    let offset = 0;
    for (let idx = 0; idx < meta.chunkCount; idx++) {
      const chunkRec = await new Promise<{ data?: ArrayBuffer } | undefined>((resolve) => {
        const tx = db.transaction('chunks', 'readonly');
        const req = tx.objectStore('chunks').get(`${key}#${idx}`);
        req.onsuccess = () => resolve(req.result as { data?: ArrayBuffer } | undefined);
        req.onerror = () => resolve(undefined);
      });
      if (!chunkRec?.data) return null;
      const view = new Uint8Array(chunkRec.data);
      if (offset + view.byteLength > result.byteLength) return null;
      result.set(view, offset);
      offset += view.byteLength;
    }
    return offset === meta.totalBytes ? (result.buffer as ArrayBuffer) : null;
  } catch {
    return null;
  } finally {
    db.close();
  }
}

async function writeIdbBinary(key: string, data: Uint8Array): Promise<boolean> {
  if (data.byteLength <= 0 || data.byteLength > MAX_IDB_CACHE_BYTES) return false;
  const db = await openModelIdb();
  if (!db) return false;
  try {
    const totalBytes = data.byteLength;
    const chunkCount = Math.ceil(totalBytes / MODEL_IDB_CHUNK_BYTES);
    for (let idx = 0; idx < chunkCount; idx++) {
      const start = idx * MODEL_IDB_CHUNK_BYTES;
      const end = Math.min(totalBytes, start + MODEL_IDB_CHUNK_BYTES);
      const sliceBuf = data.buffer.slice(data.byteOffset + start, data.byteOffset + end);
      const ok = await new Promise<boolean>((resolve) => {
        const tx = db.transaction('chunks', 'readwrite');
        tx.objectStore('chunks').put({
          id: `${key}#${idx}`,
          key,
          idx,
          data: sliceBuf,
        });
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      });
      if (!ok) return false;
    }

    const metaSaved = await new Promise<boolean>((resolve) => {
      const tx = db.transaction('meta', 'readwrite');
      const meta: ModelIdbMeta = {
        key,
        totalBytes,
        chunkSize: MODEL_IDB_CHUNK_BYTES,
        chunkCount,
        updatedAt: Date.now(),
      };
      tx.objectStore('meta').put(meta);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    });
    return metaSaved;
  } catch {
    return false;
  } finally {
    db.close();
  }
}

async function readCachedBinary(cacheKey: string): Promise<ArrayBuffer | null> {
  const idbBuf = await readIdbBinary(cacheKey);
  if (idbBuf && idbBuf.byteLength > 0) {
    return idbBuf;
  }
  if (typeof caches !== 'undefined') {
    try {
      const cacheUrl = `https://cache.xinyitong.local/${encodeURIComponent(cacheKey)}`;
      const cache = await caches.open(MODEL_CACHE_NAME);
      const cached = await cache.match(cacheUrl);
      if (cached) {
        const buf = await cached.arrayBuffer();
        if (buf.byteLength > 0) return buf;
      }
    } catch {
      // CacheStorage unavailable
    }
  }
  return null;
}

async function writeCachedBinary(cacheKey: string, data: Uint8Array): Promise<void> {
  const savedIdb = await writeIdbBinary(cacheKey, data);
  if (!savedIdb && typeof caches !== 'undefined' && data.byteLength <= MAX_CACHE_STORAGE_BYTES) {
    try {
      const cacheUrl = `https://cache.xinyitong.local/${encodeURIComponent(cacheKey)}`;
      const cache = await caches.open(MODEL_CACHE_NAME);
      const sliceBuf = data.buffer.slice(
        data.byteOffset,
        data.byteOffset + data.byteLength
      ) as ArrayBuffer;
      await cache.put(
        cacheUrl,
        new Response(sliceBuf, {
          headers: { 'Content-Type': 'application/octet-stream' },
        })
      );
    } catch {
      // Ignore cache write errors
    }
  }
}

async function listCachedModelKeys(): Promise<{
  cachedFiles: string[];
  wasmCached: boolean;
  totalBytes: number;
}> {
  const nameSet = new Set<string>();
  let wasmCached = Boolean(cachedWasmBinary);
  let totalBytes = 0;

  const db = await openModelIdb();
  if (db) {
    try {
      const metas = await new Promise<ModelIdbMeta[]>((resolve) => {
        const tx = db.transaction('meta', 'readonly');
        const req = tx.objectStore('meta').getAll();
        req.onsuccess = () => resolve((req.result as ModelIdbMeta[]) || []);
        req.onerror = () => resolve([]);
      });
      for (const m of metas) {
        totalBytes += m.totalBytes || 0;
        if (m.key === 'wasm:ort-wasm-simd-threaded.wasm') {
          wasmCached = true;
        } else if (m.key.startsWith('model:')) {
          nameSet.add(m.key.slice(6));
        }
      }
    } catch {
      // Ignore IDB list failure
    } finally {
      db.close();
    }
  }

  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(MODEL_CACHE_NAME);
      const keys = await cache.keys();
      for (const req of keys) {
        const url = req.url;
        if (url.includes('wasm:ort-wasm-simd-threaded.wasm')) {
          wasmCached = true;
        } else {
          const idx = url.indexOf('model:');
          if (idx >= 0) {
            nameSet.add(decodeURIComponent(url.slice(idx + 6)));
          }
        }
      }
    } catch {
      // Ignore CacheStorage error
    }
  }

  return { cachedFiles: Array.from(nameSet), wasmCached, totalBytes };
}

async function clearAllCachedModels(): Promise<void> {
  cachedWasmBinary = null;
  if (typeof caches !== 'undefined') {
    try {
      await caches.delete(MODEL_CACHE_NAME);
    } catch {
      // Ignore
    }
  }
  const db = await openModelIdb();
  if (db) {
    try {
      await new Promise<void>((resolve) => {
        const tx = db.transaction(['meta', 'chunks'], 'readwrite');
        tx.objectStore('meta').clear();
        tx.objectStore('chunks').clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      });
    } finally {
      db.close();
    }
  }
}

function formatWorkerFetchError(err: unknown, label: string, isLocalApi: boolean): string {
  const raw = err instanceof Error ? err.message : String(err || '');
  const lower = raw.toLowerCase();
  if (lower.includes('failed to fetch') || lower.includes('networkerror') || lower.includes('load failed')) {
    return isLocalApi
      ? `${label} 拉取连接中断，请确认服务端运行正常后重试`
      : `${label} 镜像直连跨域或网络受限，请通过服务端拉取`;
  }
  if (lower.includes('abort')) {
    return `${label} 下载响应超时，请点击重试`;
  }
  return raw || `${label} 网络请求失败`;
}

async function readStreamChunkWithIdleTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  idleMs = 45000
): Promise<ReadableStreamReadResult<Uint8Array>> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          void reader.cancel().catch(() => {});
          reject(new Error('数据流接收超时'));
        }, idleMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function fetchBinaryWithProgress(
  cacheKey: string,
  urls: string[],
  label: string,
  progressStart: number,
  progressSpan: number,
  engine: AlignmentEngineKind
): Promise<{ buffer: ArrayBuffer; fromCache: boolean; matchedUrl: string }> {
  const cachedBuf = await readCachedBinary(cacheKey);
  if (cachedBuf && cachedBuf.byteLength > 0) {
    emit({
      type: 'model_progress',
      stage: 'downloading',
      progress: Math.min(95, progressStart + progressSpan),
      message: `${label} 已命中缓存`,
      engine,
    });
    return { buffer: cachedBuf, fromCache: true, matchedUrl: `idb://${cacheKey}` };
  }

  let lastError = `无法获取 ${label}`;
  for (const rawUrl of urls) {
    const isLocalApi = rawUrl.includes('/api/models/');
    try {
      const safeUrl = validateDomesticFetchUrl(rawUrl);
      emit({
        type: 'model_progress',
        stage: 'downloading',
        progress: progressStart,
        message: `正在拉取 ${label}...`,
        engine,
      });

      let speedWindowMs = performance.now();
      let speedWindowBytes = 0;
      let latestSpeedBps = 0;

      const emitProgress = (received: number, total: number) => {
        const now = performance.now();
        const dt = now - speedWindowMs;
        if (dt >= 350) {
          latestSpeedBps = Math.max(0, Math.round(((received - speedWindowBytes) * 1000) / dt));
          speedWindowMs = now;
          speedWindowBytes = received;
        }
        const frac =
          total > 0 ? Math.min(1, received / total) : Math.min(0.9, received / (40 * 1024 * 1024));
        const pct = Math.min(94, progressStart + Math.round(frac * progressSpan));
        const mb = (received / (1024 * 1024)).toFixed(1);
        emit({
          type: 'model_progress',
          stage: 'downloading',
          progress: pct,
          message:
            total > 0
              ? `加载 ${label} ${mb}/${(total / (1024 * 1024)).toFixed(1)} MB`
              : `加载 ${label} ${mb} MB`,
          engine,
          speedBps: latestSpeedBps,
        });
      };

      let resultArray: Uint8Array | null = null;

      // Parallel 3-worker HTTP Range fetching for large files on local/LAN server (/api/models/)
      if (isLocalApi) {
        try {
          const headCtrl = new AbortController();
          const headTimer = setTimeout(() => headCtrl.abort(), 15000);
          const headResp = await fetch(safeUrl, { method: 'HEAD', signal: headCtrl.signal });
          clearTimeout(headTimer);

          const totalLen = Number(headResp.headers.get('content-length') || 0);
          const acceptsRange = (headResp.headers.get('accept-ranges') || '').toLowerCase().includes('bytes');
          if (headResp.ok && acceptsRange && totalLen > 24 * 1024 * 1024) {
            const target = new Uint8Array(totalLen);
            const ranges: Array<{ start: number; end: number }> = [];
            for (let off = 0; off < totalLen; off += WORKER_RANGE_CHUNK_BYTES) {
              ranges.push({
                start: off,
                end: Math.min(totalLen - 1, off + WORKER_RANGE_CHUNK_BYTES - 1),
              });
            }

            let nextRangeIdx = 0;
            let completedBytes = 0;
            const inFlightBytes = new Array<number>(WORKER_RANGE_CONCURRENCY).fill(0);
            let lastEmit = 0;

            const runRangeWorker = async (workerSlot: number) => {
              while (true) {
                const idx = nextRangeIdx++;
                if (idx >= ranges.length) break;
                const { start, end } = ranges[idx];
                const expectedLen = end - start + 1;
                let chunkOk = false;
                let chunkErr: unknown = null;

                for (let retry = 0; retry < 3; retry++) {
                  inFlightBytes[workerSlot] = 0;
                  try {
                    const chunkCtrl = new AbortController();
                    const hdrTimer = setTimeout(() => chunkCtrl.abort(), 35000);
                    const chunkResp = await fetch(safeUrl, {
                      headers: { Range: `bytes=${start}-${end}` },
                      signal: chunkCtrl.signal,
                    });
                    clearTimeout(hdrTimer);

                    if (chunkResp.status !== 206 || !chunkResp.body) {
                      throw new Error(`分片响应 HTTP ${chunkResp.status}`);
                    }
                    const reader = chunkResp.body.getReader();
                    let cursor = start;
                    while (true) {
                      const { done, value } = await readStreamChunkWithIdleTimeout(reader, 35000);
                      if (done) break;
                      if (value) {
                        target.set(value, cursor);
                        cursor += value.byteLength;
                        inFlightBytes[workerSlot] = cursor - start;
                        const now = Date.now();
                        if (now - lastEmit >= 120) {
                          lastEmit = now;
                          const inflightSum = inFlightBytes.reduce((a, b) => a + b, 0);
                          emitProgress(Math.min(totalLen, completedBytes + inflightSum), totalLen);
                        }
                      }
                    }
                    if (cursor - start !== expectedLen) {
                      throw new Error(`分片大小不匹配 (${cursor - start}/${expectedLen})`);
                    }
                    inFlightBytes[workerSlot] = 0;
                    completedBytes += expectedLen;
                    const inflightSum = inFlightBytes.reduce((a, b) => a + b, 0);
                    emitProgress(Math.min(totalLen, completedBytes + inflightSum), totalLen);
                    chunkOk = true;
                    break;
                  } catch (cErr) {
                    inFlightBytes[workerSlot] = 0;
                    chunkErr = cErr;
                    await new Promise((r) => setTimeout(r, 450 * (retry + 1)));
                  }
                }

                if (!chunkOk) {
                  throw chunkErr instanceof Error ? chunkErr : new Error('并发分片读取失败');
                }
              }
            };

            const poolCount = Math.min(WORKER_RANGE_CONCURRENCY, ranges.length);
            await Promise.all(
              Array.from({ length: poolCount }, (_, slot) => runRangeWorker(slot))
            );
            resultArray = target;
          }
        } catch (rangeErr) {
          if (resultArray === null && rangeErr instanceof TypeError) {
            throw rangeErr;
          }
        }
      }

      if (!resultArray) {
        const controller = new AbortController();
        const headerTimeout = setTimeout(() => controller.abort(), 45000);
        const resp = await fetch(safeUrl, { signal: controller.signal });
        clearTimeout(headerTimeout);

        if (!resp.ok || !resp.body) {
          lastError = `${label} 下载失败 (HTTP ${resp.status})`;
          continue;
        }

        const contentLength = Number(resp.headers.get('content-length') || 0);
        const reader = resp.body.getReader();
        let prealloc: Uint8Array | null =
          contentLength > 0 && contentLength <= 1500 * 1024 * 1024
            ? new Uint8Array(contentLength)
            : null;
        const chunks: Uint8Array[] = [];
        let received = 0;
        let lastEmit = 0;

        while (true) {
          const { done, value } = await readStreamChunkWithIdleTimeout(reader, 45000);
          if (done) break;
          if (value) {
            if (prealloc) {
              if (received + value.byteLength <= prealloc.byteLength) {
                prealloc.set(value, received);
              } else {
                chunks.push(prealloc.subarray(0, received), value);
                prealloc = null;
              }
            } else {
              chunks.push(value);
            }
            received += value.byteLength;
            const now = Date.now();
            if (now - lastEmit >= 120) {
              lastEmit = now;
              emitProgress(received, contentLength);
            }
          }
        }

        if (prealloc && received === prealloc.byteLength) {
          resultArray = prealloc;
        } else if (prealloc) {
          resultArray = prealloc.slice(0, received);
        } else {
          const combined = new Uint8Array(received);
          let offset = 0;
          for (const c of chunks) {
            combined.set(c, offset);
            offset += c.byteLength;
          }
          resultArray = combined;
        }
      }

      if (!resultArray || resultArray.byteLength === 0) {
        lastError = `${label} 内容为空`;
        continue;
      }

      await writeCachedBinary(cacheKey, resultArray);

      const finalBuffer =
        resultArray.byteOffset === 0 && resultArray.byteLength === resultArray.buffer.byteLength
          ? (resultArray.buffer as ArrayBuffer)
          : (resultArray.buffer.slice(
              resultArray.byteOffset,
              resultArray.byteOffset + resultArray.byteLength
            ) as ArrayBuffer);
      return { buffer: finalBuffer, fromCache: false, matchedUrl: safeUrl };
    } catch (err) {
      lastError = formatWorkerFetchError(err, label, isLocalApi);
    }
  }

  throw new Error(lastError);
}

function buildOrtRuntimePrefixes(originBase: string): string[] {
  const prefixes: string[] = [];
  const pushUnique = (prefix: string) => {
    const clean = prefix.replace(/\/+$/, '');
    if (clean && !prefixes.includes(clean)) {
      prefixes.push(clean);
    }
  };

  const origins: string[] = [];
  const addOrigin = (raw?: string) => {
    if (!raw) return;
    const trimmed = raw.trim().replace(/\/+$/, '');
    if (/^https?:\/\//i.test(trimmed) && !origins.includes(trimmed)) {
      origins.push(trimmed);
    }
  };
  addOrigin(originBase);
  const locOrigin = workerBridge.location?.origin;
  if (locOrigin && locOrigin !== 'null') {
    addOrigin(locOrigin);
  }

  for (const base of origins) {
    pushUnique(`${base}/api/models/ort-wasm`);
    pushUnique(`${base}/ort-wasm`);
  }
  pushUnique('https://registry.npmmirror.com/onnxruntime-web/1.31.1/files/dist');
  pushUnique('https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist');
  return prefixes;
}

async function resolveReachableAssetUrl(candidates: string[]): Promise<string> {
  for (const url of candidates) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8000);
      const resp = await fetch(url, { method: 'HEAD', signal: ctrl.signal });
      clearTimeout(timer);
      if (resp.ok) return url;
    } catch {
      // Try next candidate
    }
  }
  return candidates[0];
}

async function ensureOnnxWasmReady(
  originBase: string,
  engine: AlignmentEngineKind
): Promise<void> {
  const prefixes = buildOrtRuntimePrefixes(originBase);
  const wasmCandidates = prefixes.map((p) => `${p}/ort-wasm-simd-threaded.wasm`);
  const mjsCandidates = prefixes.map((p) => `${p}/ort-wasm-simd-threaded.mjs`);

  if (!cachedWasmBinary) {
    const { buffer, matchedUrl, fromCache } = await fetchBinaryWithProgress(
      'wasm:ort-wasm-simd-threaded.wasm',
      wasmCandidates,
      'ONNX 运行库',
      4,
      20,
      engine
    );
    cachedWasmBinary = buffer;
    if (!fromCache && matchedUrl.startsWith('http')) {
      const matchedPrefix = matchedUrl.replace(/\/ort-wasm-simd-threaded\.wasm$/, '');
      cachedWasmUrl = matchedUrl;
      const prioritizedMjs = [
        `${matchedPrefix}/ort-wasm-simd-threaded.mjs`,
        ...mjsCandidates.filter((u) => u !== `${matchedPrefix}/ort-wasm-simd-threaded.mjs`),
      ];
      cachedMjsUrl = await resolveReachableAssetUrl(prioritizedMjs);
    }
  }

  if (!cachedMjsUrl) {
    cachedMjsUrl = await resolveReachableAssetUrl(mjsCandidates);
  }
  if (!cachedWasmUrl) {
    cachedWasmUrl = cachedMjsUrl.replace(/ort-wasm-simd-threaded\.mjs$/, 'ort-wasm-simd-threaded.wasm');
  }

  const canMultiThread = Boolean(
    (self as unknown as { crossOriginIsolated?: boolean }).crossOriginIsolated
  );
  const hwThreads = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 2 : 2;
  ort.env.wasm.simd = true;
  ort.env.wasm.numThreads = canMultiThread ? Math.min(4, Math.max(2, hwThreads - 1)) : 1;
  ort.env.wasm.proxy = false;
  ort.env.wasm.initTimeout = 25000;
  ort.env.wasm.wasmBinary = cachedWasmBinary;
  ort.env.wasm.wasmPaths = {
    mjs: cachedMjsUrl,
    wasm: cachedWasmUrl,
  };
}

async function createSessionWithTimeout(
  buffer: ArrayBuffer,
  label: string,
  timeoutMs = 35000
): Promise<ort.InferenceSession> {
  const isLargeModel = buffer.byteLength >= 350 * 1024 * 1024;
  const createPromise = ort.InferenceSession.create(buffer, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: isLargeModel ? 'basic' : 'all',
    enableCpuMemArena: true,
    enableMemPattern: true,
  }).catch((err: unknown) => {
    const raw = err instanceof Error ? err.message : String(err || '');
    const lower = raw.toLowerCase();
    if (
      err instanceof RangeError ||
      lower.includes('memory') ||
      lower.includes('bad_alloc') ||
      lower.includes('allocate')
    ) {
      throw new Error(`浏览器可用内存不足以编译 ${label}，请关闭多余页面或切换轻量模型`);
    }
    throw err;
  });
  const timeoutPromise = new Promise<never>((_, reject) => {
    setTimeout(() => {
      reject(new Error(`编译 ${label} 超时，请检查内存或切换轻量模型`));
    }, timeoutMs);
  });
  return Promise.race([createPromise, timeoutPromise]);
}

async function releaseAllSessions(): Promise<void> {
  const jobs: Array<Promise<void>> = [];
  if (qwen3Session) {
    const s = qwen3Session;
    qwen3Session = null;
    jobs.push(s.release().catch(() => {}));
  }
  qwen3VocabMap = null;
  if (whisperxSession) {
    const s = whisperxSession;
    whisperxSession = null;
    jobs.push(s.release().catch(() => {}));
  }
  whisperxVocabMap = null;
  if (sileroSession) {
    const s = sileroSession;
    sileroSession = null;
    jobs.push(s.release().catch(() => {}));
  }
  if (wenetEncoderSession) {
    const s = wenetEncoderSession;
    wenetEncoderSession = null;
    jobs.push(s.release().catch(() => {}));
  }
  if (wenetCtcSession) {
    const s = wenetCtcSession;
    wenetCtcSession = null;
    jobs.push(s.release().catch(() => {}));
  }
  if (customSession) {
    const s = customSession;
    customSession = null;
    jobs.push(s.release().catch(() => {}));
  }
  wenetTokenMap = null;
  liveSileroState.fill(0);
  liveSileroContext.fill(0);
  await Promise.all(jobs);
}

// ---------- Acoustic Feature & Kaldi 80-dim FBank Extractor ----------

function computeAcousticFeatures(
  pcm: Float32Array,
  sampleRate: number
): { hopSec: number; energy: Float32Array; onset: Float32Array } {
  const hopSec = 0.02;
  const hopSamples = Math.max(80, Math.round(sampleRate * hopSec));
  const frameCount = Math.max(1, Math.floor(pcm.length / hopSamples));
  const energy = new Float32Array(frameCount);
  const onset = new Float32Array(frameCount);

  let prevEnergy = 0;
  let maxEnergy = 1e-6;
  let maxOnset = 1e-6;

  for (let f = 0; f < frameCount; f++) {
    const start = f * hopSamples;
    const end = Math.min(pcm.length, start + hopSamples);
    let sumSq = 0;
    let zcr = 0;
    for (let i = start; i < end; i++) {
      const s = pcm[i];
      sumSq += s * s;
      if (i > start && (s >= 0) !== (pcm[i - 1] >= 0)) zcr += 1;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, end - start));
    const vocalWeight = 0.7 + 0.3 * Math.min(1, zcr / (hopSamples * 0.25));
    const e = rms * vocalWeight;
    energy[f] = e;
    const diff = Math.max(0, e - prevEnergy);
    onset[f] = diff;
    prevEnergy = e * 0.8 + prevEnergy * 0.2;
    if (e > maxEnergy) maxEnergy = e;
    if (diff > maxOnset) maxOnset = diff;
  }

  for (let f = 0; f < frameCount; f++) {
    energy[f] /= maxEnergy;
    onset[f] /= maxOnset;
  }
  return { hopSec, energy, onset };
}

// Fast Radix-2 FFT + Kaldi 80-dim Mel Filterbank for WeNet Conformer CTC
let melBasisCache: Float32Array[] | null = null;
let poveyWindowCache: Float32Array | null = null;

function buildKaldiMelBank(): { melFilters: Float32Array[]; window: Float32Array } {
  if (melBasisCache && poveyWindowCache) {
    return { melFilters: melBasisCache, window: poveyWindowCache };
  }
  const winLen = 400;
  const fftSize = 512;
  const numBins = fftSize / 2 + 1;
  const numMels = 80;
  const sr = 16000;

  const win = new Float32Array(winLen);
  for (let i = 0; i < winLen; i++) {
    win[i] = Math.pow(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (winLen - 1)), 0.85);
  }

  const hzToMel = (f: number) => 1127.0 * Math.log(1.0 + f / 700.0);
  const lowMel = hzToMel(20);
  const highMel = hzToMel(8000);
  const melStep = (highMel - lowMel) / (numMels + 1);
  const fftBinWidth = sr / fftSize;

  const filters: Float32Array[] = [];
  for (let m = 0; m < numMels; m++) {
    const leftMel = lowMel + m * melStep;
    const centerMel = lowMel + (m + 1) * melStep;
    const rightMel = lowMel + (m + 2) * melStep;
    const fBank = new Float32Array(numBins);
    for (let k = 0; k < numBins; k++) {
      const freq = k * fftBinWidth;
      const mel = hzToMel(freq);
      if (mel >= leftMel && mel <= centerMel) {
        fBank[k] = (mel - leftMel) / (centerMel - leftMel);
      } else if (mel > centerMel && mel <= rightMel) {
        fBank[k] = (rightMel - mel) / (rightMel - centerMel);
      }
    }
    filters.push(fBank);
  }

  melBasisCache = filters;
  poveyWindowCache = win;
  return { melFilters: filters, window: win };
}

function fftInPlace512(re: Float32Array, im: Float32Array): void {
  const n = 512;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wlenRe = Math.cos(ang);
    const wlenIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      const half = len >> 1;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextWRe = wRe * wlenRe - wIm * wlenIm;
        wIm = wRe * wlenIm + wIm * wlenRe;
        wRe = nextWRe;
      }
    }
  }
}

function extractKaldiFbank80(pcm16k: Float32Array): { features: Float32Array; numFrames: number } {
  const frameLen = 400;
  const frameShift = 160;
  const fftSize = 512;
  const numBins = 257;
  const numMels = 80;

  if (pcm16k.length < frameLen) {
    return { features: new Float32Array(0), numFrames: 0 };
  }

  const { melFilters, window } = buildKaldiMelBank();
  const numFrames = Math.floor((pcm16k.length - frameLen) / frameShift) + 1;
  const features = new Float32Array(numFrames * numMels);
  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);
  const power = new Float32Array(numBins);

  for (let f = 0; f < numFrames; f++) {
    const start = f * frameShift;
    let sum = 0;
    for (let i = 0; i < frameLen; i++) {
      sum += pcm16k[start + i] * 32768.0;
    }
    const mean = sum / frameLen;

    re.fill(0);
    im.fill(0);
    let prev = pcm16k[start] * 32768.0 - mean;
    for (let i = 0; i < frameLen; i++) {
      const cur = pcm16k[start + i] * 32768.0 - mean;
      const emph = i === 0 ? cur * (1 - 0.97) : cur - 0.97 * prev;
      prev = cur;
      re[i] = emph * window[i];
    }

    fftInPlace512(re, im);

    for (let k = 0; k < numBins; k++) {
      power[k] = re[k] * re[k] + im[k] * im[k];
    }

    const rowOffset = f * numMels;
    for (let m = 0; m < numMels; m++) {
      const filt = melFilters[m];
      let energy = 0;
      for (let k = 0; k < numBins; k++) {
        energy += power[k] * filt[k];
      }
      features[rowOffset + m] = Math.log(Math.max(1.0, energy));
    }
  }

  return { features, numFrames };
}

// ---------- Neural Silero VAD v5 Helpers ----------

async function computeSileroVadCurve(
  sess: ort.InferenceSession,
  pcm16k: Float32Array,
  onStep?: (frac: number) => void
): Promise<{ hopSec: number; probs: Float32Array }> {
  const chunkSize = 512; // 32ms at 16kHz
  const ctxSize = 64;
  const numChunks = Math.max(1, Math.floor(pcm16k.length / chunkSize));
  const probs = new Float32Array(numChunks);

  const stateData = new Float32Array(2 * 1 * 128);
  const context = new Float32Array(ctxSize);
  const inputBuf = new Float32Array(ctxSize + chunkSize);
  const srTensor = new ort.Tensor('int64', BigInt64Array.from([16000n]), []);

  try {
    for (let i = 0; i < numChunks; i++) {
      const start = i * chunkSize;
      inputBuf.set(context, 0);
      const slice = pcm16k.subarray(start, Math.min(pcm16k.length, start + chunkSize));
      inputBuf.set(slice, ctxSize);
      if (slice.length < chunkSize) {
        inputBuf.fill(0, ctxSize + slice.length);
      }

      const inputTensor = new ort.Tensor('float32', inputBuf, [1, ctxSize + chunkSize]);
      const stateTensor = new ort.Tensor('float32', stateData, [2, 1, 128]);
      try {
        const out = await sess.run({
          input: inputTensor,
          state: stateTensor,
          sr: srTensor,
        });
        probs[i] = (out.output.data as Float32Array)[0] ?? 0;
        stateData.set(out.stateN.data as Float32Array);
        context.set(inputBuf.subarray(ctxSize, ctxSize + ctxSize));
        out.output.dispose();
        out.stateN.dispose();
      } finally {
        inputTensor.dispose();
        stateTensor.dispose();
      }

      if (onStep && i % 40 === 0) {
        onStep(i / numChunks);
      }
    }
  } finally {
    srTensor.dispose();
  }

  return { hopSec: chunkSize / 16000, probs };
}

async function runLiveSileroStep(
  sess: ort.InferenceSession,
  pcm16kTail: Float32Array
): Promise<{ meanProb: number; peakProb: number }> {
  const chunkSize = 512;
  const ctxSize = 64;
  // Evaluate trailing ~128ms (4 x 32ms chunks) smoothly with persistent LSTM state
  const sampleCount = Math.min(pcm16kTail.length, chunkSize * 4);
  const startOffset = pcm16kTail.length - sampleCount;
  const steps = Math.max(1, Math.floor(sampleCount / chunkSize));

  const inputBuf = new Float32Array(ctxSize + chunkSize);
  const srTensor = new ort.Tensor('int64', BigInt64Array.from([16000n]), []);

  let sum = 0;
  let peak = 0;
  try {
    for (let i = 0; i < steps; i++) {
      const s = startOffset + i * chunkSize;
      inputBuf.set(liveSileroContext, 0);
      inputBuf.set(pcm16kTail.subarray(s, s + chunkSize), ctxSize);

      const inputTensor = new ort.Tensor('float32', inputBuf, [1, ctxSize + chunkSize]);
      const stateTensor = new ort.Tensor('float32', liveSileroState, [2, 1, 128]);
      try {
        const out = await sess.run({
          input: inputTensor,
          state: stateTensor,
          sr: srTensor,
        });
        const prob = (out.output.data as Float32Array)[0] ?? 0;
        sum += prob;
        if (prob > peak) peak = prob;
        liveSileroState.set(out.stateN.data as Float32Array);
        liveSileroContext.set(inputBuf.subarray(ctxSize, ctxSize + ctxSize));
        out.output.dispose();
        out.stateN.dispose();
      } finally {
        inputTensor.dispose();
        stateTensor.dispose();
      }
    }
  } finally {
    srTensor.dispose();
  }
  return { meanProb: sum / steps, peakProb: peak };
}

// ---------- WeNet Conformer CTC Vocal Forced Aligner ----------

function parseWenetTokens(text: string): Map<string, number> {
  const map = new Map<string, number>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const idx = line.lastIndexOf(' ');
    if (idx <= 0) continue;
    const token = line.slice(0, idx).trim();
    const id = parseInt(line.slice(idx + 1).trim(), 10);
    if (token && Number.isFinite(id)) {
      map.set(token, id);
    }
  }
  return map;
}

async function runWenetCtcPosteriorExtraction(
  encoder: ort.InferenceSession,
  ctcHead: ort.InferenceSession,
  pcm16k: Float32Array,
  onProgress: (frac: number) => void
): Promise<{ frameSec: number; vocabSize: number; logProbs: Float32Array; totalFrames: number }> {
  const { features, numFrames } = extractKaldiFbank80(pcm16k);
  if (numFrames < 7) {
    return { frameSec: 0.04, vocabSize: 4233, logProbs: new Float32Array(0), totalFrames: 0 };
  }

  // WeNet streaming Conformer chunk: chunkSize=16 output frames -> 67 FBank frames with stride 64 frames (640ms)
  const chunkOutputFrames = 16;
  const chunkInputFrames = 67;
  const inputStride = 64;

  let attCacheData = new Float32Array(0);
  let attCacheDims: number[] = [12, 4, 0, 128];
  let cnnCacheData = new Float32Array(12 * 1 * 256 * 7);
  let offsetVal = 0n;

  const probChunks: Float32Array[] = [];
  let vocabSize = 4233;
  let totalOutFrames = 0;

  const totalChunks = Math.max(1, Math.ceil(numFrames / inputStride));
  let chunkIdx = 0;

  for (let startF = 0; startF < numFrames; startF += inputStride) {
    const chunkBuf = new Float32Array(chunkInputFrames * 80);
    const availFrames = Math.min(chunkInputFrames, numFrames - startF);
    if (availFrames > 0) {
      chunkBuf.set(features.subarray(startF * 80, (startF + availFrames) * 80), 0);
    }

    const encOut = await encoder.run({
      chunk: new ort.Tensor('float32', chunkBuf, [1, chunkInputFrames, 80]),
      offset: new ort.Tensor('int64', BigInt64Array.from([offsetVal]), [1]),
      att_cache: new ort.Tensor('float32', attCacheData, attCacheDims),
      cnn_cache: new ort.Tensor('float32', cnnCacheData, [12, 1, 256, 7]),
    });

    const ctcOut = await ctcHead.run({
      hidden: encOut.output,
    });

    const dims = ctcOut.probs.dims;
    const outT = Number(dims[1] || 0);
    vocabSize = Number(dims[2] || 4233);
    const outProbs = new Float32Array(ctcOut.probs.data as Float32Array);
    probChunks.push(outProbs);
    totalOutFrames += outT;
    offsetVal += BigInt(outT);

    // Trim att_cache to trailing 64 context frames to cap memory/compute O(1)
    const rAtt = encOut.r_att_cache;
    const rAttDims = rAtt.dims.map(Number);
    attCacheData = new Float32Array(rAtt.data as Float32Array);
    attCacheDims = rAttDims;
    if (rAttDims[2] > 64) {
      const keep = 64;
      const tLen = rAttDims[2];
      const trimmed = new Float32Array(12 * 4 * keep * 128);
      for (let l = 0; l < 12; l++) {
        for (let h = 0; h < 4; h++) {
          const srcBase = ((l * 4 + h) * tLen + (tLen - keep)) * 128;
          const dstBase = (l * 4 + h) * keep * 128;
          trimmed.set(attCacheData.subarray(srcBase, srcBase + keep * 128), dstBase);
        }
      }
      attCacheData = trimmed;
      attCacheDims = [12, 4, keep, 128];
    }

    const rCnn = encOut.r_cnn_cache;
    cnnCacheData = new Float32Array(rCnn.data as Float32Array);

    chunkIdx += 1;
    if (chunkIdx % 3 === 0) {
      onProgress(Math.min(1, chunkIdx / totalChunks));
    }
  }

  const merged = new Float32Array(totalOutFrames * vocabSize);
  let cursor = 0;
  for (const ch of probChunks) {
    merged.set(ch, cursor);
    cursor += ch.length;
  }

  return { frameSec: 0.04, vocabSize, logProbs: merged, totalFrames: totalOutFrames };
}

function alignLineWithCtcViterbi(
  line: LyricLine,
  logProbs: Float32Array,
  vocabSize: number,
  totalFrames: number,
  frameSec: number,
  tokenMap: Map<string, number>,
  durationSec: number
): LyricLine {
  const chars = line.chars.map((c) => ({ ...c }));
  if (line.skipAlignment || chars.length === 0 || totalFrames < 4) return { ...line, chars };

  const padSec = 1.1;
  const winStartSec = Math.max(0, line.startSec - padSec);
  const winEndSec = Math.min(durationSec, Math.max(line.endSec + padSec, winStartSec + 1.0));
  const fStart = Math.max(0, Math.floor(winStartSec / frameSec));
  const fEnd = Math.min(totalFrames - 1, Math.ceil(winEndSec / frameSec));
  const T = fEnd - fStart + 1;

  // Map each LyricCharNode to a CTC token id (single Chinese character or <unk>=1)
  const unkId = tokenMap.get('<unk>') ?? 1;
  const tokenIds = chars.map((c) => {
    const clean = (c.pronunciation?.trim() || c.text).replace(/[^\u4e00-\u9fff]/g, '');
    const firstChar = clean[0];
    return firstChar ? (tokenMap.get(firstChar) ?? unkId) : unkId;
  });

  // Only execute Viterbi if at least half the chars are recognized Chinese characters and T >= 2*N
  const knownCount = tokenIds.filter((id) => id !== unkId).length;
  if (knownCount === 0 || T < chars.length + 2) {
    return { ...line, chars };
  }

  // Expanded CTC state sequence: [blk, c0, blk, c1, ..., blk]
  const S = 2 * chars.length + 1;
  const stateTokens = new Int32Array(S);
  for (let i = 0; i < S; i++) {
    stateTokens[i] = i % 2 === 0 ? 0 : tokenIds[(i - 1) >> 1];
  }

  let prevDp = new Float32Array(S).fill(-1e9);
  const backptr = new Int16Array(T * S);
  prevDp[0] = logProbs[fStart * vocabSize + stateTokens[0]];
  if (S > 1) {
    prevDp[1] = logProbs[fStart * vocabSize + stateTokens[1]];
  }

  for (let t = 1; t < T; t++) {
    const curDp = new Float32Array(S).fill(-1e9);
    const frameBase = (fStart + t) * vocabSize;
    const ptrBase = t * S;

    for (let s = 0; s < S; s++) {
      let bestPrev = prevDp[s];
      let bestFrom = s;
      if (s > 0 && prevDp[s - 1] > bestPrev) {
        bestPrev = prevDp[s - 1];
        bestFrom = s - 1;
      }
      if (s > 1 && stateTokens[s] !== 0 && stateTokens[s] !== stateTokens[s - 2]) {
        if (prevDp[s - 2] > bestPrev) {
          bestPrev = prevDp[s - 2];
          bestFrom = s - 2;
        }
      }
      // Small transition regularization when token is <unk> so unknown tokens spread naturally
      const emitLogP =
        stateTokens[s] === unkId ? -3.5 : logProbs[frameBase + stateTokens[s]];
      curDp[s] = bestPrev + emitLogP;
      backptr[ptrBase + s] = bestFrom;
    }
    prevDp = curDp;
  }

  let endState = S - 1;
  if (S >= 2 && prevDp[S - 2] > prevDp[S - 1]) {
    endState = S - 2;
  }
  if (prevDp[endState] < -1e7) {
    return { ...line, chars };
  }

  // Trace path backward
  const path = new Int16Array(T);
  let cur = endState;
  for (let t = T - 1; t >= 0; t--) {
    path[t] = cur;
    if (t > 0) cur = backptr[t * S + cur];
  }

  // Extract first & last non-blank occurrence frame for each character state (2*ci + 1)
  const charStarts = new Float32Array(chars.length).fill(-1);
  const charEnds = new Float32Array(chars.length).fill(-1);

  for (let t = 0; t < T; t++) {
    const st = path[t];
    if (st % 2 === 1) {
      const ci = (st - 1) >> 1;
      const sec = (fStart + t) * frameSec;
      if (charStarts[ci] < 0) charStarts[ci] = sec;
      charEnds[ci] = sec + frameSec * 1.4;
    }
  }

  // Smooth & enforce monotonic timing across characters
  let prevEnd = line.startSec;
  for (let ci = 0; ci < chars.length; ci++) {
    if (chars[ci].skipAlignment) {
      prevEnd = chars[ci].endSec;
      continue;
    }
    let sSec = charStarts[ci] >= 0 ? charStarts[ci] : prevEnd;
    if (ci > 0) sSec = Math.max(chars[ci - 1].startSec + 0.06, sSec);
    let eSec = charEnds[ci] >= 0 ? Math.max(sSec + 0.1, charEnds[ci]) : sSec + 0.22;
    if (ci + 1 < chars.length && charStarts[ci + 1] > sSec + 0.08) {
      eSec = Math.max(sSec + 0.08, Math.min(eSec, charStarts[ci + 1]));
    }
    chars[ci].startSec = Math.round(sSec * 1000) / 1000;
    chars[ci].endSec = Math.round(eSec * 1000) / 1000;
    prevEnd = chars[ci].endSec;
  }

  return {
    ...line,
    startSec: chars[0].startSec,
    endSec: chars[chars.length - 1].endSec,
    chars,
  };
}

function createDefaultChineseVocabMap(): Map<string, number> {
  const map = new Map<string, number>();
  map.set('<pad>', 0);
  map.set('<s>', 1);
  map.set('</s>', 2);
  map.set('<unk>', 3);
  map.set('|', 4);
  const common =
    '的一是在不了有和人这中大为上个国我以要他时来用生到作地于出就分对成会可主发年动同工也能下过子说产种面而方后多定行学法所民得经十三之进着等部度家电力里如水化高自二理起小物现实加量都两体制机当使点从业本去把性好应开它合还因由其些然前外天政四日那社义事平形相全表间样想向代道命明关白正关五问重更指问意月名车西真给品整已计六强展论品八放直老元各认见题算十爱心歌声春花风月听唱走看飞流光远天星梦海语路';
  for (let i = 0; i < common.length; i++) {
    map.set(common[i], 5 + i);
  }
  return map;
}

function alignLineWithRawLogitsViterbi(
  line: LyricLine,
  rawLogits: Float32Array,
  logSums: Float32Array,
  vocabSize: number,
  totalFrames: number,
  frameSec: number,
  tokenMap: Map<string, number>,
  durationSec: number
): LyricLine {
  const chars = line.chars.map((c) => ({ ...c }));
  if (chars.length === 0 || totalFrames < 4) return { ...line, chars };

  const padSec = 1.1;
  const winStartSec = Math.max(0, line.startSec - padSec);
  const winEndSec = Math.min(durationSec, Math.max(line.endSec + padSec, winStartSec + 1.0));
  const fStart = Math.max(0, Math.floor(winStartSec / frameSec));
  const fEnd = Math.min(totalFrames - 1, Math.ceil(winEndSec / frameSec));
  const T = fEnd - fStart + 1;

  const unkId = tokenMap.get('<unk>') ?? 1;
  const tokenIds = chars.map((c) => {
    const clean = (c.pronunciation?.trim() || c.text).replace(/[^\u4e00-\u9fff]/g, '');
    const firstChar = clean[0];
    return firstChar ? (tokenMap.get(firstChar) ?? unkId) : unkId;
  });

  const knownCount = tokenIds.filter((id) => id !== unkId).length;
  if (knownCount === 0 || T < chars.length + 2) {
    return { ...line, chars };
  }

  const S = 2 * chars.length + 1;
  const stateTokens = new Int32Array(S);
  for (let i = 0; i < S; i++) {
    stateTokens[i] = i % 2 === 0 ? 0 : tokenIds[(i - 1) >> 1];
  }

  let prevDp = new Float32Array(S).fill(-1e9);
  const backptr = new Int16Array(T * S);
  prevDp[0] = rawLogits[fStart * vocabSize + stateTokens[0]] - logSums[fStart];
  if (S > 1) {
    prevDp[1] = rawLogits[fStart * vocabSize + stateTokens[1]] - logSums[fStart];
  }

  for (let t = 1; t < T; t++) {
    const curDp = new Float32Array(S).fill(-1e9);
    const absF = fStart + t;
    const frameBase = absF * vocabSize;
    const frameLogSum = logSums[absF];
    const ptrBase = t * S;

    for (let s = 0; s < S; s++) {
      let bestPrev = prevDp[s];
      let bestFrom = s;
      if (s > 0 && prevDp[s - 1] > bestPrev) {
        bestPrev = prevDp[s - 1];
        bestFrom = s - 1;
      }
      if (s > 1 && stateTokens[s] !== 0 && stateTokens[s] !== stateTokens[s - 2]) {
        if (prevDp[s - 2] > bestPrev) {
          bestPrev = prevDp[s - 2];
          bestFrom = s - 2;
        }
      }
      const emitLogP =
        stateTokens[s] === unkId
          ? -3.5
          : rawLogits[frameBase + stateTokens[s]] - frameLogSum;
      curDp[s] = bestPrev + emitLogP;
      backptr[ptrBase + s] = bestFrom;
    }
    prevDp = curDp;
  }

  let endState = S - 1;
  if (S >= 2 && prevDp[S - 2] > prevDp[S - 1]) {
    endState = S - 2;
  }
  if (prevDp[endState] < -1e7) {
    return { ...line, chars };
  }

  const path = new Int16Array(T);
  let cur = endState;
  for (let t = T - 1; t >= 0; t--) {
    path[t] = cur;
    if (t > 0) cur = backptr[t * S + cur];
  }

  const charStarts = new Float32Array(chars.length).fill(-1);
  const charEnds = new Float32Array(chars.length).fill(-1);
  for (let t = 0; t < T; t++) {
    const st = path[t];
    if (st % 2 === 1) {
      const ci = (st - 1) >> 1;
      const sec = (fStart + t) * frameSec;
      if (charStarts[ci] < 0) charStarts[ci] = sec;
      charEnds[ci] = sec + frameSec * 1.4;
    }
  }

  let prevEnd = line.startSec;
  for (let ci = 0; ci < chars.length; ci++) {
    let sSec = charStarts[ci] >= 0 ? charStarts[ci] : prevEnd;
    if (ci > 0) sSec = Math.max(chars[ci - 1].startSec + 0.06, sSec);
    let eSec = charEnds[ci] >= 0 ? Math.max(sSec + 0.1, charEnds[ci]) : sSec + 0.22;
    if (ci + 1 < chars.length && charStarts[ci + 1] > sSec + 0.08) {
      eSec = Math.max(sSec + 0.08, Math.min(eSec, charStarts[ci + 1]));
    }
    chars[ci].startSec = Math.round(sSec * 1000) / 1000;
    chars[ci].endSec = Math.round(eSec * 1000) / 1000;
    prevEnd = chars[ci].endSec;
  }

  return {
    ...line,
    startSec: chars[0].startSec,
    endSec: chars[chars.length - 1].endSec,
    chars,
  };
}

async function runWhisperXForcedAlignment(
  session: ort.InferenceSession,
  vocabMap: Map<string, number>,
  pcm: Float32Array,
  sampleRate: number,
  lines: LyricLine[],
  durationSec: number,
  onProgress: (pct: number, msg?: string) => void
): Promise<LyricLine[]> {
  const aligned: LyricLine[] = [];
  const total = lines.length;
  const inputName = session.inputNames[0] || 'input_values';
  const frameSec = 0.02; // Wav2Vec2 stride = 320 samples @ 16kHz = 20ms

  for (let li = 0; li < total; li++) {
    const line = lines[li];
    if (line.skipAlignment || line.chars.length === 0) {
      aligned.push(line);
      continue;
    }

    const padSec = 1.2;
    const t0 = Math.max(0, line.startSec - padSec);
    const t1 = Math.min(durationSec, Math.max(line.endSec + padSec, t0 + 1.2));
    const s0 = Math.max(0, Math.floor(t0 * sampleRate));
    const s1 = Math.min(pcm.length, Math.ceil(t1 * sampleRate));
    const sliceLen = Math.max(320, s1 - s0);
    const slicePcm = new Float32Array(sliceLen);
    slicePcm.set(pcm.subarray(s0, s0 + sliceLen));

    let sum = 0;
    for (let i = 0; i < sliceLen; i++) sum += slicePcm[i];
    const mean = sum / sliceLen;
    let sumSq = 0;
    for (let i = 0; i < sliceLen; i++) {
      const diff = slicePcm[i] - mean;
      slicePcm[i] = diff;
      sumSq += diff * diff;
    }
    const std = Math.sqrt(sumSq / sliceLen) + 1e-7;
    for (let i = 0; i < sliceLen; i++) slicePcm[i] /= std;

    const inputTensor = new ort.Tensor('float32', slicePcm, [1, sliceLen]);
    try {
      const out = await session.run({ [inputName]: inputTensor });
      const firstOut = out[session.outputNames[0]] || Object.values(out)[0];
      try {
        const dims = firstOut.dims; // [1, T, vocabSize]
        const T = dims[1];
        const vocabSize = dims[2] || 3503;
        const rawLogits = firstOut.data as Float32Array;

        // Zero-allocation 1D logSumExp per frame instead of allocating T * vocabSize buffer
        const logSums = new Float32Array(T);
        for (let t = 0; t < T; t++) {
          const base = t * vocabSize;
          let maxV = -1e9;
          for (let v = 0; v < vocabSize; v++) {
            const val = rawLogits[base + v];
            if (val > maxV) maxV = val;
          }
          let sumExp = 0;
          for (let v = 0; v < vocabSize; v++) {
            sumExp += Math.exp(rawLogits[base + v] - maxV);
          }
          logSums[t] = Math.log(sumExp + 1e-12) + maxV;
        }

        const localLine: LyricLine = {
          ...line,
          startSec: line.startSec - t0,
          endSec: line.endSec - t0,
          chars: line.chars.map((c) => ({
            ...c,
            startSec: c.startSec - t0,
            endSec: c.endSec - t0,
          })),
        };

        const localAligned = alignLineWithRawLogitsViterbi(
          localLine,
          rawLogits,
          logSums,
          vocabSize,
          T,
          frameSec,
          vocabMap,
          t1 - t0
        );

        let resLine: LyricLine = {
          ...localAligned,
          startSec: Math.round((localAligned.startSec + t0) * 1000) / 1000,
          endSec: Math.round((localAligned.endSec + t0) * 1000) / 1000,
          chars: localAligned.chars.map((c, idx) => {
            const orig = line.chars[idx];
            if (orig?.skipAlignment) {
              return {
                ...c,
                startSec: orig.startSec,
                endSec: orig.endSec,
                skipAlignment: true,
              };
            }
            return {
              ...c,
              startSec: Math.round((c.startSec + t0) * 1000) / 1000,
              endSec: Math.round((c.endSec + t0) * 1000) / 1000,
            };
          }),
        };

        if (aligned.length > 0 && resLine.chars.length > 0) {
          const prevEnd = aligned[aligned.length - 1].endSec;
          if (resLine.chars[0].startSec < prevEnd) {
            const adjStart = Math.round((prevEnd + 0.03) * 1000) / 1000;
            resLine = {
              ...resLine,
              startSec: adjStart,
              chars: resLine.chars.map((c, idx) =>
                idx === 0 && !c.skipAlignment ? { ...c, startSec: adjStart } : c
              ),
            };
          }
        }
        aligned.push(resLine);
      } finally {
        firstOut.dispose();
      }
    } catch {
      aligned.push(line);
    } finally {
      inputTensor.dispose();
    }

    if (li % 2 === 0 || li === total - 1) {
      onProgress(15 + Math.round(((li + 1) / total) * 75), `WhisperX 打轴进度 ${li + 1}/${total}`);
    }
  }

  return aligned;
}

function extractMelSpectrogram(
  pcm16k: Float32Array,
  numMels: number = 128
): { features: Float32Array; numFrames: number } {
  const frameLen = 400;
  const frameShift = 160;
  const fftSize = 512;
  const numBins = 257;

  if (pcm16k.length < frameLen) {
    return { features: new Float32Array(0), numFrames: 0 };
  }

  const { melFilters, window } = buildKaldiMelBank();
  const numFrames = Math.floor((pcm16k.length - frameLen) / frameShift) + 1;
  const features = new Float32Array(numFrames * numMels);
  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);
  const power = new Float32Array(numBins);

  for (let f = 0; f < numFrames; f++) {
    const start = f * frameShift;
    let sum = 0;
    for (let i = 0; i < frameLen; i++) {
      sum += pcm16k[start + i];
    }
    const mean = sum / frameLen;
    for (let i = 0; i < frameLen; i++) {
      re[i] = (pcm16k[start + i] - mean) * window[i];
      im[i] = 0;
    }
    for (let i = frameLen; i < fftSize; i++) {
      re[i] = 0;
      im[i] = 0;
    }
    fftInPlace512(re, im);
    for (let k = 0; k < numBins; k++) {
      power[k] = re[k] * re[k] + im[k] * im[k];
    }
    for (let m = 0; m < numMels; m++) {
      const bankIdx = Math.min(melFilters.length - 1, Math.floor((m / numMels) * melFilters.length));
      const fBank = melFilters[bankIdx];
      let energy = 0;
      for (let k = 0; k < numBins; k++) {
        energy += power[k] * fBank[k];
      }
      features[f * numMels + m] = Math.log(Math.max(1e-5, energy));
    }
  }

  return { features, numFrames };
}

let qwen3LivePassInFlight = false;
let lastQwen3NeuralBiasSec = 0;
let lastQwen3NeuralConfidence = 0;
let lastQwen3NeuralUpdatedAtMs = 0;

function resolveLineCharAtTime(
  lines: LyricLine[],
  timeSec: number
): { activeLineIndex: number; activeCharIndex: number } {
  if (!lines || lines.length === 0) {
    return { activeLineIndex: -1, activeCharIndex: -1 };
  }
  const t = Math.max(0, timeSec);
  let bestLine = 0;
  for (let li = 0; li < lines.length; li++) {
    if (lines[li].startSec <= t) {
      bestLine = li;
    } else {
      break;
    }
  }
  const chars = lines[bestLine]?.chars || [];
  let bestChar = -1;
  for (let ci = 0; ci < chars.length; ci++) {
    if (chars[ci].startSec <= t) {
      bestChar = ci;
    } else {
      break;
    }
  }
  return { activeLineIndex: bestLine, activeCharIndex: bestChar };
}

function buildTextIdsForQwen3(
  lines: LyricLine[],
  expectedTimeSec: number,
  searchWindowSec: number,
  vocabMap: Map<string, number> | null
): BigInt64Array {
  const tokens: number[] = [];
  if (vocabMap && vocabMap.size > 0) {
    const qStart = Math.max(0, expectedTimeSec - searchWindowSec - 1.0);
    const qEnd = expectedTimeSec + searchWindowSec + 1.0;
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      if (line.endSec < qStart || line.startSec > qEnd) continue;
      for (let ci = 0; ci < line.chars.length; ci++) {
        const ch = (line.chars[ci].pronunciation || line.chars[ci].text || '').trim();
        for (const sym of ch) {
          const tid = vocabMap.get(sym);
          if (typeof tid === 'number') tokens.push(tid);
        }
      }
    }
  }
  if (tokens.length === 0) {
    tokens.push(151705, 151705);
  }
  const maxLen = Math.min(64, tokens.length);
  const arr = new BigInt64Array(maxLen);
  for (let i = 0; i < maxLen; i++) arr[i] = BigInt(tokens[i]);
  return arr;
}

function maybeTriggerQwen3NeuralPass(
  session: ort.InferenceSession,
  pcmWindow: Float32Array,
  expectedTimeSec: number,
  searchWindowSec: number,
  lines: LyricLine[],
  tailEnergyRatio: number
): void {
  if (qwen3LivePassInFlight) return;
  const now = performance.now();
  if (now - lastQwen3NeuralUpdatedAtMs < 140) return;
  qwen3LivePassInFlight = true;

  void (async () => {
    const inputs: Record<string, ort.Tensor> = {};
    try {
      const inputNames = session.inputNames;
      if (inputNames.includes('samples') && inputNames.includes('text_ids')) {
        const tailLen = Math.min(pcmWindow.length, 16000 * 2);
        const audioSlice = pcmWindow.slice(pcmWindow.length - tailLen);
        inputs.samples = new ort.Tensor('float32', audioSlice, [tailLen]);
        const ids = buildTextIdsForQwen3(lines, expectedTimeSec, searchWindowSec, qwen3VocabMap);
        inputs.text_ids = new ort.Tensor('int64', ids, [ids.length]);
      } else if (inputNames.length > 0) {
        const { features, numFrames } = extractMelSpectrogram(pcmWindow, 80);
        const frames = Math.min(128, Math.max(16, numFrames));
        const padded = new Float32Array(80 * frames);
        const copyFrames = Math.min(frames, numFrames);
        for (let f = 0; f < copyFrames; f++) {
          for (let m = 0; m < 80; m++) {
            padded[m * frames + f] = features[f * 80 + m] ?? 0;
          }
        }
        inputs[inputNames[0]] = new ort.Tensor('float32', padded, [1, 80, frames]);
        if (inputNames.length > 1) {
          const ids = buildTextIdsForQwen3(lines, expectedTimeSec, searchWindowSec, qwen3VocabMap);
          inputs[inputNames[1]] = new ort.Tensor('int64', ids, [1, ids.length]);
        }
      }

      if (Object.keys(inputs).length === 0) return;
      const outputs = await session.run(inputs);
      try {
        const firstOut = outputs[session.outputNames[0]] || Object.values(outputs)[0];
        const data = firstOut?.data;
        if (data && data.length > 0) {
          // Extract activation peak center relative to window tail
          let weightedIdx = 0;
          let weightSum = 0;
          const len = Math.min(data.length, 512);
          for (let i = 0; i < len; i++) {
            const val = Number(data[i]);
            if (Number.isFinite(val)) {
              const prob = 1 / (1 + Math.exp(-Math.max(-10, Math.min(10, val))));
              weightedIdx += i * prob;
              weightSum += prob;
            }
          }
          if (weightSum > 0.01) {
            const normalizedPos = weightedIdx / (weightSum * Math.max(1, len - 1));
            // Center 0.5 -> neutral; higher -> active edge near tail -> positive bias
            const rawBias = (normalizedPos - 0.55) * 0.45 * tailEnergyRatio;
            lastQwen3NeuralBiasSec = Math.max(-0.35, Math.min(0.35, rawBias));
            lastQwen3NeuralConfidence = Math.min(0.95, 0.7 + weightSum / (len * 2));
            lastQwen3NeuralUpdatedAtMs = performance.now();
          }
        }
      } finally {
        for (const tensor of Object.values(outputs)) {
          try {
            tensor.dispose();
          } catch {
            // Ignore dispose failure
          }
        }
      }
    } catch {
      // Shape mismatch or runtime guard: fall back seamlessly to acoustic correlation
    } finally {
      for (const tensor of Object.values(inputs)) {
        try {
          tensor.dispose();
        } catch {
          // Ignore dispose failure
        }
      }
      qwen3LivePassInFlight = false;
    }
  })();
}

// ---------- Offline Forced Alignment Pipeline ----------

async function runOfflineAlignmentPipeline(
  pcm: Float32Array,
  sampleRate: number,
  lines: LyricLine[],
  durationSec: number,
  onProgress: (progress: number, message: string) => void
): Promise<{
  lines: LyricLine[];
  engine: AlignmentEngineKind;
  usedModelName: string;
}> {
  if (!lines || lines.length === 0) {
    onProgress(100, '无歌词行需要对齐');
    return {
      lines: [],
      engine: activeEngine,
      usedModelName: loadedModelName,
    };
  }

  onProgress(8, '提取人声声学与起音特征...');

  if (whisperxSession && whisperxVocabMap) {
    const aligned = await runWhisperXForcedAlignment(
      whisperxSession,
      whisperxVocabMap,
      pcm,
      sampleRate,
      lines,
      durationSec,
      (pct, msg) => onProgress(pct, msg || 'WhisperX 强制对齐中...')
    );
    onProgress(100, '对齐完成');
    return {
      lines: aligned,
      engine: 'whisperx_wav2vec2',
      usedModelName: loadedModelName,
    };
  }

  if (wenetEncoderSession && wenetCtcSession && wenetTokenMap) {
    const ctc = await runWenetCtcPosteriorExtraction(
      wenetEncoderSession,
      wenetCtcSession,
      pcm,
      (frac) => onProgress(12 + Math.round(frac * 58), 'WeNet CTC 解码帧后验...')
    );
    if (ctc.totalFrames >= 4) {
      const aligned = lines.map((line, idx) => {
        if (idx % 3 === 0 || idx === lines.length - 1) {
          onProgress(
            70 + Math.round(((idx + 1) / lines.length) * 28),
            `WeNet Viterbi 对齐 ${idx + 1}/${lines.length}`
          );
        }
        return alignLineWithCtcViterbi(
          line,
          ctc.logProbs,
          ctc.vocabSize,
          ctc.totalFrames,
          ctc.frameSec,
          wenetTokenMap!,
          durationSec
        );
      });
      onProgress(100, '对齐完成');
      return {
        lines: aligned,
        engine: 'wenet_ctc',
        usedModelName: loadedModelName,
      };
    }
  }

  // Neural VAD / Acoustic Onset DP Alignment
  const acoustic = computeAcousticFeatures(pcm, sampleRate);
  let vadCurve: { hopSec: number; probs: Float32Array } | null = null;
  if (sileroSession) {
    try {
      vadCurve = await computeSileroVadCurve(sileroSession, pcm, (frac) => {
        onProgress(15 + Math.round(frac * 45), 'Silero VAD 人声边界识别中...');
      });
    } catch {
      vadCurve = null;
    }
  }

  const aligned: LyricLine[] = [];
  const totalLines = lines.length;
  let prevLineEnd = 0;

  for (let li = 0; li < totalLines; li++) {
    const line = lines[li];
    const chars = line.chars.map((c) => ({ ...c }));
    if (line.skipAlignment || chars.length === 0) {
      aligned.push(line);
      prevLineEnd = Math.max(prevLineEnd, line.endSec);
      continue;
    }

    const searchStart = Math.max(prevLineEnd, line.startSec - 0.38);
    const searchEnd = Math.min(durationSec, Math.max(line.endSec + 0.38, searchStart + 0.6));
    const f0 = Math.max(0, Math.floor(searchStart / acoustic.hopSec));
    const f1 = Math.min(acoustic.energy.length - 1, Math.ceil(searchEnd / acoustic.hopSec));

    let activeStart = line.startSec;
    let activeEnd = line.endSec;

    if (f1 > f0 + 2) {
      let bestStartF = f0;
      let bestEndF = f1;
      for (let f = f0; f <= f1; f++) {
        const vadScore = vadCurve
          ? vadCurve.probs[
              Math.min(
                vadCurve.probs.length - 1,
                Math.floor((f * acoustic.hopSec) / vadCurve.hopSec)
              )
            ] ?? 0.5
          : 0.5;
        if (acoustic.energy[f] * 0.65 + acoustic.onset[f] * 0.35 > 0.16 && vadScore >= 0.3) {
          bestStartF = f;
          break;
        }
      }
      for (let f = f1; f >= bestStartF + 1; f--) {
        const vadScore = vadCurve
          ? vadCurve.probs[
              Math.min(
                vadCurve.probs.length - 1,
                Math.floor((f * acoustic.hopSec) / vadCurve.hopSec)
              )
            ] ?? 0.5
          : 0.5;
        if (acoustic.energy[f] > 0.14 && vadScore >= 0.28) {
          bestEndF = f;
          break;
        }
      }
      activeStart = Math.max(prevLineEnd, bestStartF * acoustic.hopSec);
      activeEnd = Math.max(activeStart + Math.max(0.25, chars.length * 0.1), bestEndF * acoustic.hopSec);
    }

    const span = Math.max(0.25, activeEnd - activeStart);
    const baseStep = span / chars.length;
    let cursor = activeStart;

    for (let ci = 0; ci < chars.length; ci++) {
      if (chars[ci].skipAlignment) {
        prevLineEnd = Math.max(prevLineEnd, chars[ci].endSec);
        continue;
      }
      let cStart = cursor;
      // Snap character onset slightly toward nearby acoustic onset peak within ±0.12s
      const centerF = Math.round(cStart / acoustic.hopSec);
      const rad = Math.round(0.12 / acoustic.hopSec);
      let peakF = centerF;
      let peakVal = -1;
      for (
        let f = Math.max(f0, centerF - rad);
        f <= Math.min(f1, centerF + rad);
        f++
      ) {
        const score = acoustic.onset[f] * 0.7 + acoustic.energy[f] * 0.3;
        if (score > peakVal) {
          peakVal = score;
          peakF = f;
        }
      }
      if (peakVal > 0.25) {
        const candidateStart = peakF * acoustic.hopSec;
        if (candidateStart >= cursor - 0.08 && candidateStart <= activeEnd - (chars.length - ci) * 0.06) {
          cStart = Math.max(ci > 0 ? chars[ci - 1].startSec + 0.06 : prevLineEnd, candidateStart);
        }
      }
      const nextFloor = cStart + 0.07;
      const cEnd =
        ci === chars.length - 1
          ? Math.max(nextFloor, activeEnd)
          : Math.max(nextFloor, cStart + baseStep);
      chars[ci].startSec = Math.round(cStart * 1000) / 1000;
      chars[ci].endSec = Math.round(cEnd * 1000) / 1000;
      cursor = cEnd;
    }

    const resLine: LyricLine = {
      ...line,
      startSec: chars[0].startSec,
      endSec: chars[chars.length - 1].endSec,
      chars,
    };
    prevLineEnd = resLine.endSec;
    aligned.push(resLine);

    if (li % 3 === 0 || li === totalLines - 1) {
      onProgress(
        60 + Math.round(((li + 1) / totalLines) * 38),
        `音频包络打轴进度 ${li + 1}/${totalLines}`
      );
    }
  }

  onProgress(100, '对齐完成');
  return {
    lines: aligned,
    engine: activeEngine,
    usedModelName: loadedModelName,
  };
}

// ---------- Live Microphone Tracking (Neural VAD / Qwen3 + Acoustic Syllable Correlation) ----------

async function alignLiveAcousticWindow(
  pcmWindow: Float32Array,
  sampleRate: number,
  expectedTimeSec: number,
  searchWindowSec: number,
  lines: LyricLine[]
): Promise<{
  matchedTimeSec: number;
  confidence: number;
  positionVariance: number;
  activeLineIndex: number;
  activeCharIndex: number;
  vadActive: boolean;
  rmsDb: number;
}> {
  const recentSamples = Math.min(pcmWindow.length, Math.round(sampleRate * 0.24));
  let sumSq = 0;
  for (let i = pcmWindow.length - recentSamples; i < pcmWindow.length; i++) {
    const v = pcmWindow[i];
    sumSq += v * v;
  }
  const rms = Math.sqrt(sumSq / Math.max(1, recentSamples));
  const rmsDb = Math.max(-90, 20 * Math.log10(Math.max(rms, 1e-5)));

  let neuralVadProb = 0;
  if (sileroSession && pcmWindow.length >= 512) {
    try {
      const vadRes = await runLiveSileroStep(sileroSession, pcmWindow);
      neuralVadProb = vadRes.peakProb;
    } catch {
      neuralVadProb = 0;
    }
  }

  const vadActive = sileroSession
    ? neuralVadProb >= 0.4 && rmsDb > -52
    : qwen3Session
      ? rmsDb > -48
      : rmsDb > -44;

  const { onset, energy } = computeAcousticFeatures(pcmWindow, sampleRate);
  const frameCount = energy.length;

  // Measure trailing ~340ms energy vs onset ratio to detect sustained vowel holds (拖音)
  const tailFrames = Math.max(4, Math.floor(frameCount * 0.14));
  let tailEnergy = 0;
  let tailOnset = 0;
  for (let f = Math.max(0, frameCount - tailFrames); f < frameCount; f++) {
    tailEnergy += energy[f];
    tailOnset += onset[f];
  }
  const avgTailEnergy = tailEnergy / tailFrames;
  const avgTailOnset = tailOnset / tailFrames;
  const isSustainedHold = vadActive && avgTailEnergy > 0.34 && avgTailOnset < 0.14;

  if (qwen3Session && vadActive) {
    maybeTriggerQwen3NeuralPass(
      qwen3Session,
      pcmWindow,
      expectedTimeSec,
      searchWindowSec,
      lines,
      Math.min(1.2, avgTailEnergy * 1.4)
    );
  }

  const winDurationSec = pcmWindow.length / Math.max(8000, sampleRate);
  const queryStart = Math.max(0, expectedTimeSec - searchWindowSec - winDurationSec);
  const queryEnd = expectedTimeSec + searchWindowSec + 0.5;

  const N = 28;
  const liveEnergyProfile = new Float32Array(N);
  const liveOnsetProfile = new Float32Array(N);
  const featHop = Math.max(1, Math.floor(frameCount / N));
  for (let i = 0; i < N; i++) {
    let eAcc = 0;
    let oAcc = 0;
    const start = i * featHop;
    const end = Math.min(frameCount, start + featHop);
    for (let j = start; j < end; j++) {
      eAcc += energy[j];
      oAcc += onset[j];
    }
    const denom = Math.max(1, end - start);
    liveEnergyProfile[i] = eAcc / denom;
    liveOnsetProfile[i] = oAcc / denom;
  }

  const relevantChars: Array<{ lineIdx: number; charIdx: number; startSec: number; endSec: number }> = [];
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    if (line.endSec < queryStart || line.startSec > queryEnd) continue;
    for (let ci = 0; ci < line.chars.length; ci++) {
      relevantChars.push({
        lineIdx: li,
        charIdx: ci,
        startSec: line.chars[ci].startSec,
        endSec: line.chars[ci].endSec,
      });
    }
  }

  if (relevantChars.length === 0 || !vadActive) {
    const fallbackPos = resolveLineCharAtTime(lines, expectedTimeSec);
    return {
      matchedTimeSec: Math.round(expectedTimeSec * 1000) / 1000,
      confidence: vadActive ? 0.54 : 0.25,
      positionVariance: 0.22,
      activeLineIndex: fallbackPos.activeLineIndex,
      activeCharIndex: fallbackPos.activeCharIndex,
      vadActive,
      rmsDb: Math.round(rmsDb * 10) / 10,
    };
  }

  const stepSec = 0.06;
  const candidates: Array<{ timeSec: number; score: number }> = [];
  for (
    let candEnd = Math.max(0.15, expectedTimeSec - searchWindowSec);
    candEnd <= expectedTimeSec + searchWindowSec;
    candEnd += stepSec
  ) {
    const candStart = Math.max(0, candEnd - winDurationSec);
    let dotE = 0;
    let normEA = 1e-6;
    let normEB = 1e-6;
    let dotO = 0;
    let normOA = 1e-6;
    let normOB = 1e-6;

    for (let b = 0; b < N; b++) {
      const t = candStart + ((b + 0.5) / N) * (candEnd - candStart);
      let refEnergy = 0.06;
      let refOnset = 0.04;
      for (let k = 0; k < relevantChars.length; k++) {
        const ch = relevantChars[k];
        if (t >= ch.startSec && t <= ch.endSec) {
          const span = Math.max(0.05, ch.endSec - ch.startSec);
          const pos = (t - ch.startSec) / span;
          refEnergy = pos < 0.75 ? 0.92 : 0.68;
          refOnset = pos < 0.28 ? 1.0 : 0.16;
          break;
        }
      }
      const ae = liveEnergyProfile[b];
      const ao = liveOnsetProfile[b];
      dotE += ae * refEnergy;
      normEA += ae * ae;
      normEB += refEnergy * refEnergy;

      dotO += ao * refOnset;
      normOA += ao * ao;
      normOB += refOnset * refOnset;
    }

    const cosE = dotE / (Math.sqrt(normEA) * Math.sqrt(normEB));
    const cosO = dotO / (Math.sqrt(normOA) * Math.sqrt(normOB));
    const neuralBias =
      qwen3Session && performance.now() - lastQwen3NeuralUpdatedAtMs < 600
        ? lastQwen3NeuralBiasSec
        : 0;
    const holdBias = isSustainedHold ? -0.16 : 0;
    const targetAnchor = expectedTimeSec + neuralBias + holdBias;
    const distPenalty = Math.abs(candEnd - targetAnchor) * 0.042;
    candidates.push({
      timeSec: candEnd,
      score: cosE * 0.58 + cosO * 0.42 - distPenalty,
    });
  }

  candidates.sort((a, b) => b.score - a.score);
  const top1 = candidates[0] || { timeSec: expectedTimeSec, score: 0.6 };
  const top2 = candidates[1] || top1;
  const top3 = candidates[2] || top2;
  const meanTop = (top1.timeSec + top2.timeSec + top3.timeSec) / 3;
  const variance = Math.sqrt(
    ((top1.timeSec - meanTop) ** 2 +
      (top2.timeSec - meanTop) ** 2 +
      (top3.timeSec - meanTop) ** 2) /
      3
  );

  const qwenFresh = Boolean(qwen3Session && performance.now() - lastQwen3NeuralUpdatedAtMs < 600);
  const neuralBoost = qwenFresh
    ? Math.max(0.05, (lastQwen3NeuralConfidence - 0.55) * 0.25)
    : sileroSession
      ? neuralVadProb * 0.16
      : 0;
  const dbBoost = Math.min(0.15, Math.max(0, (rmsDb + 46) / 140));
  const confidence = Math.max(0.15, Math.min(0.98, top1.score * 0.8 + dbBoost + neuralBoost));

  let rawMatched = top1.timeSec;
  if (isSustainedHold && rawMatched > expectedTimeSec - 0.05) {
    rawMatched = expectedTimeSec - 0.18;
  }

  const clampedMatched =
    expectedTimeSec +
    Math.max(-searchWindowSec, Math.min(searchWindowSec, rawMatched - expectedTimeSec));
  const matchedTimeSec = Math.max(0, Math.round(clampedMatched * 1000) / 1000);
  const resolvedPos = resolveLineCharAtTime(lines, matchedTimeSec);

  return {
    matchedTimeSec,
    confidence: Math.round(confidence * 1000) / 1000,
    positionVariance: Math.round(variance * 1000) / 1000,
    activeLineIndex: resolvedPos.activeLineIndex,
    activeCharIndex: resolvedPos.activeCharIndex,
    vadActive,
    rmsDb: Math.round(rmsDb * 10) / 10,
  };
}

// ---------- Worker Dispatcher ----------

workerBridge.onmessage = async (ev: MessageEvent<AlignmentWorkerRequest>) => {
  const msg = ev.data;

  if (msg.type === 'check_cache') {
    const status = await listCachedModelKeys();
    emit({ type: 'cache_status', ...status });
    return;
  }

  if (msg.type === 'clear_cache') {
    await clearAllCachedModels();
    const status = await listCachedModelKeys();
    emit({ type: 'cache_status', ...status });
    return;
  }

  if (msg.type === 'init_model') {
    if (msg.source === 'builtin' || msg.presetId === 'builtin') {
      await releaseAllSessions();
      activeEngine = 'builtin';
      loadedModelName = '内置包络引擎';
      emit({
        type: 'model_ready',
        engine: 'builtin',
        presetId: 'builtin',
        modelName: loadedModelName,
        cached: true,
      });
      return;
    }

    const originBase = resolveOriginBase(msg.serverBaseUrl);
    const presetId: ModelPresetId | 'custom' =
      msg.presetId === 'qwen3-aligner-q4'
        ? 'qwen3-aligner-q4'
        : msg.presetId === 'whisperx-wav2vec2-zh'
          ? 'whisperx-wav2vec2-zh'
          : msg.presetId === 'wenet-ctc-zh'
            ? 'wenet-ctc-zh'
            : msg.presetId === 'silero-vad-v5'
              ? 'silero-vad-v5'
              : msg.source === 'preset'
                ? 'qwen3-aligner-q4'
                : 'custom';

    const targetEngine: AlignmentEngineKind =
      presetId === 'qwen3-aligner-q4'
        ? 'qwen3_aligner'
        : presetId === 'whisperx-wav2vec2-zh'
          ? 'whisperx_wav2vec2'
          : presetId === 'wenet-ctc-zh'
            ? 'wenet_ctc'
            : presetId === 'silero-vad-v5'
              ? 'silero_vad'
              : 'custom_onnx';

    try {
      await releaseAllSessions();
      await ensureOnnxWasmReady(originBase, targetEngine);

      if (presetId === 'qwen3-aligner-q4') {
        const preset = DOMESTIC_MODEL_PRESETS.find((p) => p.id === 'qwen3-aligner-q4')!;
        const spec = preset.files[0];
        const vocabSpec = preset.files[1];
        const urls = originBase
          ? [`${originBase}/api/models/${encodeURIComponent(spec.fileName)}`]
          : [spec.mirrorUrl];
        if (originBase) urls.push(spec.mirrorUrl);
        if (spec.backupMirrorUrl) urls.push(spec.backupMirrorUrl);

        let modelRes: { buffer: ArrayBuffer; fromCache: boolean } | null = await fetchBinaryWithProgress(
          `model:${spec.fileName}`,
          urls,
          'Qwen3-ForcedAligner-0.6B (q4)',
          24,
          48,
          'qwen3_aligner'
        );

        let vocabFromCache = true;
        if (vocabSpec) {
          const vocabUrls = originBase
            ? [`${originBase}/api/models/${encodeURIComponent(vocabSpec.fileName)}`, vocabSpec.mirrorUrl]
            : [vocabSpec.mirrorUrl];
          if (vocabSpec.backupMirrorUrl) vocabUrls.push(vocabSpec.backupMirrorUrl);
          try {
            const vRes = await fetchBinaryWithProgress(
              `model:${vocabSpec.fileName}`,
              vocabUrls,
              'Qwen3 词表 vocab.json',
              73,
              4,
              'qwen3_aligner'
            );
            vocabFromCache = vRes.fromCache;
            const vocabObj = JSON.parse(new TextDecoder('utf-8').decode(vRes.buffer)) as Record<string, number>;
            qwen3VocabMap = new Map(Object.entries(vocabObj));
          } catch {
            qwen3VocabMap = null;
          }
        }

        emit({
          type: 'model_progress',
          stage: 'compiling',
          progress: 80,
          message: '编译 Qwen3-ForcedAligner (q4) 推理会话...',
          engine: 'qwen3_aligner',
        });

        const modelFromCache = modelRes.fromCache;
        const bufToCompile = modelRes.buffer;
        modelRes = null;
        qwen3Session = await createSessionWithTimeout(bufToCompile, 'Qwen3-ForcedAligner-0.6B', 65000);

        emit({
          type: 'model_progress',
          stage: 'compiling',
          progress: 95,
          message: '执行 Qwen3 热身推理校验...',
          engine: 'qwen3_aligner',
        });

        const warmInputs: Record<string, ort.Tensor> = {};
        const inputNames = qwen3Session.inputNames;
        if (inputNames.includes('samples') && inputNames.includes('text_ids')) {
          warmInputs.samples = new ort.Tensor('float32', new Float32Array(16000), [16000]);
          warmInputs.text_ids = new ort.Tensor('int64', BigInt64Array.from([151705n, 151705n]), [2]);
        } else if (inputNames.length > 0) {
          warmInputs[inputNames[0]] = new ort.Tensor('float32', new Float32Array(1 * 80 * 128), [1, 80, 128]);
          if (inputNames.length > 1) {
            warmInputs[inputNames[1]] = new ort.Tensor('int64', BigInt64Array.from([151644n, 872n]), [1, 2]);
          }
        }
        try {
          if (Object.keys(warmInputs).length > 0) {
            await qwen3Session.run(warmInputs);
          }
        } catch {
          // Warmup fallback
        }

        activeEngine = 'qwen3_aligner';
        loadedModelName = 'Qwen3-ForcedAligner-0.6B (q4 ONNX)';
        emit({
          type: 'model_ready',
          engine: 'qwen3_aligner',
          presetId: 'qwen3-aligner-q4',
          modelName: loadedModelName,
          cached: modelFromCache && vocabFromCache,
        });
        return;
      }

      if (presetId === 'whisperx-wav2vec2-zh') {
        const preset = DOMESTIC_MODEL_PRESETS.find((p) => p.id === 'whisperx-wav2vec2-zh')!;
        const modelSpec = preset.files[0];
        const vocabSpec = preset.files[1];

        const modelUrls = originBase
          ? [`${originBase}/api/models/${encodeURIComponent(modelSpec.fileName)}`, modelSpec.mirrorUrl]
          : [modelSpec.mirrorUrl];
        if (modelSpec.backupMirrorUrl) modelUrls.push(modelSpec.backupMirrorUrl);

        const vocabUrls = originBase
          ? [`${originBase}/api/models/${encodeURIComponent(vocabSpec.fileName)}`, vocabSpec.mirrorUrl]
          : [vocabSpec.mirrorUrl];
        if (vocabSpec.backupMirrorUrl) vocabUrls.push(vocabSpec.backupMirrorUrl);

        let modelRes: { buffer: ArrayBuffer; fromCache: boolean } | null = await fetchBinaryWithProgress(
          `model:${modelSpec.fileName}`,
          modelUrls,
          'WhisperX 中文 Wav2Vec2 模型',
          25,
          48,
          'whisperx_wav2vec2'
        );

        let vocabResBuffer: ArrayBuffer | null = null;
        let vocabFromCache = false;
        try {
          const vRes = await fetchBinaryWithProgress(
            `model:${vocabSpec.fileName}`,
            vocabUrls,
            'WhisperX 中文字表 vocab.json',
            75,
            5,
            'whisperx_wav2vec2'
          );
          vocabResBuffer = vRes.buffer;
          vocabFromCache = vRes.fromCache;
        } catch {
          // Fallback to built-in vocabulary map
        }

        emit({
          type: 'model_progress',
          stage: 'compiling',
          progress: 82,
          message: '编译 WhisperX Wav2Vec2 推理会话...',
          engine: 'whisperx_wav2vec2',
        });

        const modelFromCache = modelRes.fromCache;
        const bufToCompile = modelRes.buffer;
        modelRes = null;
        whisperxSession = await createSessionWithTimeout(bufToCompile, 'WhisperX Wav2Vec2', 60000);
        if (vocabResBuffer) {
          try {
            const vocabObj = JSON.parse(new TextDecoder('utf-8').decode(vocabResBuffer)) as Record<string, number>;
            whisperxVocabMap = new Map(Object.entries(vocabObj));
          } catch {
            whisperxVocabMap = createDefaultChineseVocabMap();
          }
        } else {
          whisperxVocabMap = createDefaultChineseVocabMap();
        }

        emit({
          type: 'model_progress',
          stage: 'compiling',
          progress: 95,
          message: '执行 Wav2Vec2 热身校验...',
          engine: 'whisperx_wav2vec2',
        });

        const warmInputName = whisperxSession.inputNames[0] || 'input_values';
        try {
          await whisperxSession.run({
            [warmInputName]: new ort.Tensor('float32', new Float32Array(16000), [1, 16000]),
          });
        } catch {
          // Warmup fallback
        }

        activeEngine = 'whisperx_wav2vec2';
        loadedModelName = 'WhisperX + 中文 Wav2Vec2 对齐';
        emit({
          type: 'model_ready',
          engine: 'whisperx_wav2vec2',
          presetId: 'whisperx-wav2vec2-zh',
          modelName: loadedModelName,
          cached: modelFromCache && vocabFromCache,
        });
        return;
      }

      if (presetId === 'silero-vad-v5') {
        const preset = DOMESTIC_MODEL_PRESETS.find((p) => p.id === 'silero-vad-v5')!;
        const spec = preset.files[0];
        const urls = originBase
          ? [`${originBase}/api/models/${encodeURIComponent(spec.fileName)}`, spec.mirrorUrl]
          : [spec.mirrorUrl];
        if (spec.backupMirrorUrl) urls.push(spec.backupMirrorUrl);

        const { buffer, fromCache } = await fetchBinaryWithProgress(
          `model:${spec.fileName}`,
          urls,
          'Silero VAD v5',
          26,
          44,
          'silero_vad'
        );

        emit({
          type: 'model_progress',
          stage: 'compiling',
          progress: 78,
          message: '编译 Silero VAD 会话...',
          engine: 'silero_vad',
        });

        sileroSession = await createSessionWithTimeout(buffer, 'Silero VAD v5', 25000);

        emit({
          type: 'model_progress',
          stage: 'compiling',
          progress: 94,
          message: '执行热身推理校验...',
          engine: 'silero_vad',
        });
        await sileroSession.run({
          input: new ort.Tensor('float32', new Float32Array(576), [1, 576]),
          state: new ort.Tensor('float32', new Float32Array(2 * 1 * 128), [2, 1, 128]),
          sr: new ort.Tensor('int64', BigInt64Array.from([16000n]), []),
        });

        activeEngine = 'silero_vad';
        loadedModelName = 'Silero VAD v5';
        emit({
          type: 'model_ready',
          engine: 'silero_vad',
          presetId: 'silero-vad-v5',
          modelName: loadedModelName,
          cached: fromCache,
        });
        return;
      }

      if (presetId === 'wenet-ctc-zh') {
        const preset = DOMESTIC_MODEL_PRESETS.find((p) => p.id === 'wenet-ctc-zh')!;
        const buildUrls = (f: (typeof preset.files)[0]) =>
          originBase
            ? [`${originBase}/api/models/${encodeURIComponent(f.fileName)}`, f.mirrorUrl]
            : [f.mirrorUrl];

        const encRes = await fetchBinaryWithProgress(
          `model:${preset.files[0].fileName}`,
          buildUrls(preset.files[0]),
          'WeNet CTC 声学编码器',
          25,
          36,
          'wenet_ctc'
        );
        const ctcRes = await fetchBinaryWithProgress(
          `model:${preset.files[1].fileName}`,
          buildUrls(preset.files[1]),
          'WeNet CTC 解码头',
          62,
          10,
          'wenet_ctc'
        );
        const tokRes = await fetchBinaryWithProgress(
          `model:${preset.files[2].fileName}`,
          buildUrls(preset.files[2]),
          '中文字表 tokens.txt',
          73,
          5,
          'wenet_ctc'
        );

        emit({
          type: 'model_progress',
          stage: 'compiling',
          progress: 80,
          message: '编译 WeNet CTC 推理会话...',
          engine: 'wenet_ctc',
        });

        wenetEncoderSession = await createSessionWithTimeout(encRes.buffer, 'WeNet 编码器', 35000);
        wenetCtcSession = await createSessionWithTimeout(ctcRes.buffer, 'WeNet CTC 头', 20000);
        wenetTokenMap = parseWenetTokens(new TextDecoder('utf-8').decode(tokRes.buffer));

        emit({
          type: 'model_progress',
          stage: 'compiling',
          progress: 94,
          message: '执行 CTC 热身推理校验...',
          engine: 'wenet_ctc',
        });
        const warmEnc = await wenetEncoderSession.run({
          chunk: new ort.Tensor('float32', new Float32Array(1 * 67 * 80), [1, 67, 80]),
          offset: new ort.Tensor('int64', BigInt64Array.from([0n]), [1]),
          att_cache: new ort.Tensor('float32', new Float32Array(0), [12, 4, 0, 128]),
          cnn_cache: new ort.Tensor('float32', new Float32Array(12 * 1 * 256 * 7), [12, 1, 256, 7]),
        });
        await wenetCtcSession.run({ hidden: warmEnc.output });

        activeEngine = 'wenet_ctc';
        loadedModelName = 'WeNet CTC 中文对齐';
        emit({
          type: 'model_ready',
          engine: 'wenet_ctc',
          presetId: 'wenet-ctc-zh',
          modelName: loadedModelName,
          cached: encRes.fromCache && ctcRes.fromCache && tokRes.fromCache,
        });
        return;
      }

      // Custom single ONNX file from server or mirror URL (routed by purpose + tensor names)
      const fileName = msg.modelFileName || 'custom-model.onnx';
      const purpose: ModelPurpose = msg.purpose || 'general';
      const urls: string[] = [];
      if (originBase && msg.source === 'server') {
        urls.push(`${originBase}/api/models/${encodeURIComponent(fileName)}`);
      }
      if (msg.mirrorUrl) urls.push(msg.mirrorUrl);

      const { buffer, fromCache } = await fetchBinaryWithProgress(
        `model:${fileName}`,
        urls,
        fileName,
        25,
        48,
        'custom_onnx'
      );

      emit({
        type: 'model_progress',
        stage: 'compiling',
        progress: 82,
        message: `编译 ${fileName}...`,
        engine: 'custom_onnx',
      });
      const sess = await createSessionWithTimeout(buffer, fileName, 45000);
      if (
        purpose === 'vad' ||
        (sess.inputNames.includes('input') &&
          sess.inputNames.includes('state') &&
          sess.inputNames.includes('sr'))
      ) {
        sileroSession = sess;
        activeEngine = 'silero_vad';
      } else if (purpose === 'offline_align' || sess.inputNames.includes('input_values')) {
        whisperxSession = sess;
        whisperxVocabMap = whisperxVocabMap || createDefaultChineseVocabMap();
        activeEngine = 'whisperx_wav2vec2';
      } else if (purpose === 'live_align') {
        qwen3Session = sess;
        activeEngine = 'qwen3_aligner';
      } else {
        customSession = sess;
        activeEngine = 'custom_onnx';
      }
      loadedModelName = fileName;
      emit({
        type: 'model_ready',
        engine: activeEngine,
        presetId: 'custom',
        modelName: loadedModelName,
        cached: fromCache,
        purpose,
      });
    } catch (err) {
      await releaseAllSessions();
      activeEngine = 'builtin';
      loadedModelName = '内置包络引擎';
      emit({
        type: 'model_error',
        error: err instanceof Error ? err.message : '模型加载失败，已保留内置引擎',
      });
    }
    return;
  }

  if (msg.type === 'align_offline') {
    const res = await runOfflineAlignmentPipeline(
      msg.pcm,
      msg.sampleRate,
      msg.lines,
      msg.durationSec,
      (progress, message) => {
        emit({
          type: 'offline_progress',
          jobId: msg.jobId,
          progress,
          message,
        });
      }
    );
    emit({
      type: 'offline_result',
      jobId: msg.jobId,
      lines: res.lines,
      engine: res.engine,
      usedModelName: res.usedModelName,
    });
    return;
  }

  if (msg.type === 'align_live') {
    const res = await alignLiveAcousticWindow(
      msg.pcmWindow,
      msg.sampleRate,
      msg.expectedTimeSec,
      msg.searchWindowSec,
      msg.lines
    );
    emit({
      type: 'live_result',
      ...res,
      engine: activeEngine,
    });
  }
};
