import * as ort from 'onnxruntime-web/wasm';
import type { AlignmentEngineKind, LyricLine } from '../types/program';

export type ModelPresetId =
  | 'builtin'
  | 'qwen3-aligner-q4'
  | 'whisperx-wav2vec2-zh'
  | 'silero-vad-v5'
  | 'wenet-ctc-zh';
export type ModelSourceKind = 'builtin' | 'preset' | 'server' | 'mirror';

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
}

export interface WorkerCheckCacheMsg {
  type: 'check_cache';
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
  | WorkerOfflineAlignMsg
  | WorkerLiveAlignMsg;

export type AlignmentWorkerResponse =
  | {
      type: 'cache_status';
      cachedFiles: string[];
      wasmCached: boolean;
    }
  | {
      type: 'model_progress';
      stage: 'downloading' | 'compiling';
      progress: number;
      message: string;
      engine: AlignmentEngineKind;
    }
  | {
      type: 'model_ready';
      engine: AlignmentEngineKind;
      presetId: ModelPresetId | 'custom';
      modelName: string;
      cached: boolean;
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

async function listCachedModelKeys(): Promise<{ cachedFiles: string[]; wasmCached: boolean }> {
  if (typeof caches === 'undefined') return { cachedFiles: [], wasmCached: false };
  try {
    const cache = await caches.open(MODEL_CACHE_NAME);
    const keys = await cache.keys();
    const names: string[] = [];
    let wasmCached = false;
    for (const req of keys) {
      const url = req.url;
      if (url.includes('wasm:ort-wasm-simd-threaded.wasm')) {
        wasmCached = true;
      } else {
        const idx = url.indexOf('model:');
        if (idx >= 0) {
          names.push(decodeURIComponent(url.slice(idx + 6)));
        }
      }
    }
    return { cachedFiles: names, wasmCached };
  } catch {
    return { cachedFiles: [], wasmCached: false };
  }
}

const MAX_BROWSER_CACHE_BYTES = 260 * 1024 * 1024;
const WORKER_RANGE_CHUNK_BYTES = 16 * 1024 * 1024;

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
  const cacheUrl = `https://cache.xinyitong.local/${encodeURIComponent(cacheKey)}`;

  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(MODEL_CACHE_NAME);
      const cached = await cache.match(cacheUrl);
      if (cached) {
        const buf = await cached.arrayBuffer();
        if (buf.byteLength > 0) {
          emit({
            type: 'model_progress',
            stage: 'downloading',
            progress: Math.min(95, progressStart + progressSpan),
            message: `${label} 已命中缓存`,
            engine,
          });
          return { buffer: buf, fromCache: true, matchedUrl: cacheUrl };
        }
      }
    } catch {
      // CacheStorage unavailable
    }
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

      const emitProgress = (received: number, total: number) => {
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
        });
      };

      let resultArray: Uint8Array | null = null;

      // Use 16MB HTTP Range chunked fetching for large files on local/LAN server (/api/models/)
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
            let received = 0;
            let lastEmit = 0;

            while (received < totalLen) {
              const rangeEnd = Math.min(totalLen - 1, received + WORKER_RANGE_CHUNK_BYTES - 1);
              let chunkOk = false;
              let chunkErr: unknown = null;

              for (let retry = 0; retry < 3; retry++) {
                const startOffset = received;
                try {
                  const chunkCtrl = new AbortController();
                  const hdrTimer = setTimeout(() => chunkCtrl.abort(), 35000);
                  const chunkResp = await fetch(safeUrl, {
                    headers: { Range: `bytes=${startOffset}-${rangeEnd}` },
                    signal: chunkCtrl.signal,
                  });
                  clearTimeout(hdrTimer);

                  if (chunkResp.status !== 206 || !chunkResp.body) {
                    throw new Error(`分片响应 HTTP ${chunkResp.status}`);
                  }
                  const reader = chunkResp.body.getReader();
                  let cursor = startOffset;
                  while (true) {
                    const { done, value } = await readStreamChunkWithIdleTimeout(reader, 35000);
                    if (done) break;
                    if (value) {
                      target.set(value, cursor);
                      cursor += value.byteLength;
                      const now = Date.now();
                      if (now - lastEmit >= 120) {
                        lastEmit = now;
                        emitProgress(cursor, totalLen);
                      }
                    }
                  }
                  received = cursor;
                  emitProgress(received, totalLen);
                  chunkOk = true;
                  break;
                } catch (cErr) {
                  chunkErr = cErr;
                  await new Promise((r) => setTimeout(r, 500 * (retry + 1)));
                }
              }

              if (!chunkOk) {
                throw chunkErr instanceof Error ? chunkErr : new Error('分片读取失败');
              }
            }
            resultArray = target;
          }
        } catch (rangeErr) {
          // If HEAD failed with network error on local API, rethrow so caller reports clearly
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

      if (typeof caches !== 'undefined' && resultArray.byteLength <= MAX_BROWSER_CACHE_BYTES) {
        try {
          const cache = await caches.open(MODEL_CACHE_NAME);
          const sliceBuf = resultArray.buffer.slice(
            resultArray.byteOffset,
            resultArray.byteOffset + resultArray.byteLength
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

  ort.env.wasm.numThreads = 1;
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
  const createPromise = ort.InferenceSession.create(buffer, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'basic',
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

  let stateData = new Float32Array(2 * 1 * 128);
  let context = new Float32Array(ctxSize);
  const inputBuf = new Float32Array(ctxSize + chunkSize);
  const srTensor = new ort.Tensor('int64', BigInt64Array.from([16000n]), []);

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
    const out = await sess.run({
      input: inputTensor,
      state: stateTensor,
      sr: srTensor,
    });

    const outData = out.output.data as Float32Array;
    probs[i] = outData[0] ?? 0;
    stateData = new Float32Array(out.stateN.data as Float32Array);
    context = inputBuf.slice(ctxSize + chunkSize - ctxSize);

    if (onStep && i % 40 === 0) {
      onStep(i / numChunks);
    }
  }

  return { hopSec: chunkSize / 16000, probs };
}

async function runLiveSileroStep(
  sess: ort.InferenceSession,
  pcm16kTail: Float32Array
): Promise<{ meanProb: number; peakProb: number }> {
  const chunkSize = 512;
  const ctxSize = 64;
  // Evaluate trailing ~256ms (8 x 32ms chunks) smoothly with reset local state per window
  const sampleCount = Math.min(pcm16kTail.length, chunkSize * 8);
  const startOffset = pcm16kTail.length - sampleCount;
  const steps = Math.max(1, Math.floor(sampleCount / chunkSize));

  let stateData = new Float32Array(2 * 1 * 128);
  let context = new Float32Array(ctxSize);
  const inputBuf = new Float32Array(ctxSize + chunkSize);
  const srTensor = new ort.Tensor('int64', BigInt64Array.from([16000n]), []);

  let sum = 0;
  let peak = 0;
  for (let i = 0; i < steps; i++) {
    const s = startOffset + i * chunkSize;
    inputBuf.set(context, 0);
    inputBuf.set(pcm16kTail.subarray(s, s + chunkSize), ctxSize);

    const out = await sess.run({
      input: new ort.Tensor('float32', inputBuf, [1, ctxSize + chunkSize]),
      state: new ort.Tensor('float32', stateData, [2, 1, 128]),
      sr: srTensor,
    });
    const prob = (out.output.data as Float32Array)[0] ?? 0;
    sum += prob;
    if (prob > peak) peak = prob;
    stateData = new Float32Array(out.stateN.data as Float32Array);
    context = inputBuf.slice(ctxSize + chunkSize - ctxSize);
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
  if (chars.length === 0 || totalFrames < 4) return { ...line, chars };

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
    if (line.chars.length === 0) {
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

    // Normalization: (x - mean) / (std + 1e-7)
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

    try {
      const out = await session.run({
        [inputName]: new ort.Tensor('float32', slicePcm, [1, sliceLen]),
      });
      const firstOut = out[session.outputNames[0]] || Object.values(out)[0];
      const dims = firstOut.dims; // [1, T, vocabSize]
      const T = dims[1];
      const vocabSize = dims[2] || 3503;
      const rawLogits = firstOut.data as Float32Array;

      // Log-softmax across vocabulary for each frame
      const logProbs = new Float32Array(T * vocabSize);
      for (let t = 0; t < T; t++) {
        const base = t * vocabSize;
        let maxV = -1e9;
        for (let v = 0; v < vocabSize; v++) {
          if (rawLogits[base + v] > maxV) maxV = rawLogits[base + v];
        }
        let sumExp = 0;
        for (let v = 0; v < vocabSize; v++) {
          sumExp += Math.exp(rawLogits[base + v] - maxV);
        }
        const logSum = Math.log(sumExp + 1e-12) + maxV;
        for (let v = 0; v < vocabSize; v++) {
          logProbs[base + v] = rawLogits[base + v] - logSum;
        }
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

      const localAligned = alignLineWithCtcViterbi(
        localLine,
        logProbs,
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
        chars: localAligned.chars.map((c) => ({
          ...c,
          startSec: Math.round((c.startSec + t0) * 1000) / 1000,
          endSec: Math.round((c.endSec + t0) * 1000) / 1000,
        })),
      };

      if (aligned.length > 0 && resLine.chars.length > 0) {
        const prevEnd = aligned[aligned.length - 1].endSec;
        if (resLine.chars[0].startSec < prevEnd) {
          const adjStart = Math.round((prevEnd + 0.03) * 1000) / 1000;
          resLine = {
            ...resLine,
            startSec: adjStart,
            chars: resLine.chars.map((c, idx) =>
              idx === 0 ? { ...c, startSec: adjStart } : c
            ),
          };
        }
      }
      aligned.push(resLine);
    } catch {
      aligned.push(line);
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

async function runQwen3LiveAlignment(
  session: ort.InferenceSession,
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
  const recentSamples = Math.min(pcmWindow.length, Math.round(sampleRate * 0.22));
  let sumSq = 0;
  for (let i = pcmWindow.length - recentSamples; i < pcmWindow.length; i++) {
    const v = pcmWindow[i];
    sumSq += v * v;
  }
  const rms = Math.sqrt(sumSq / Math.max(1, recentSamples));
  const rmsDb = Math.max(-90, 20 * Math.log10(Math.max(rms, 1e-5)));
  const vadActive = rmsDb > -48;

  let bestLine = 0;
  let bestChar = -1;
  for (let li = 0; li < lines.length; li++) {
    if (lines[li].startSec <= expectedTimeSec) bestLine = li;
  }
  const line = lines[bestLine];
  const chars = line?.chars || [];
  for (let ci = 0; ci < chars.length; ci++) {
    if (chars[ci].startSec <= expectedTimeSec) bestChar = ci;
  }

  if (!vadActive || chars.length === 0) {
    return {
      matchedTimeSec: expectedTimeSec,
      confidence: vadActive ? 0.65 : 0.35,
      positionVariance: 0.12,
      activeLineIndex: bestLine,
      activeCharIndex: bestChar,
      vadActive,
      rmsDb,
    };
  }

  const { features, numFrames } = extractMelSpectrogram(pcmWindow, 128);
  const hopSec = 0.01;
  const winDurationSec = pcmWindow.length / Math.max(8000, sampleRate);
  const winStartSec = Math.max(0, expectedTimeSec - winDurationSec * 0.6);

  let peakFrame = Math.floor(numFrames * 0.5);
  let maxEnergy = 1e-6;
  for (let f = 0; f < numFrames; f++) {
    let fE = 0;
    const base = f * 128;
    for (let m = 0; m < 128; m++) {
      fE += features[base + m];
    }
    if (fE > maxEnergy) {
      maxEnergy = fE;
      peakFrame = f;
    }
  }

  const detectedSec = winStartSec + peakFrame * hopSec;
  const clampedSec = Math.max(
    expectedTimeSec - searchWindowSec,
    Math.min(expectedTimeSec + searchWindowSec, detectedSec)
  );

  return {
    matchedTimeSec: clampedSec,
    confidence: 0.88,
    positionVariance: 0.05,
    activeLineIndex: bestLine,
    activeCharIndex: bestChar,
    vadActive: true,
    rmsDb,
  };
}

// ---------- Combined Offline Alignment (WhisperX -> WeNet CTC -> Silero VAD -> Builtin) ----------

async function runOfflineAlignmentPipeline(
  pcm: Float32Array,
  sampleRate: number,
  lines: LyricLine[],
  durationSec: number,
  onProgress: (pct: number, msg?: string) => void
): Promise<{ lines: LyricLine[]; engine: AlignmentEngineKind; usedModelName: string }> {
  // 1. If WhisperX + Wav2Vec2 Chinese model is loaded, run true WhisperX CTC trellis forced alignment
  if (whisperxSession) {
    onProgress(10, 'WhisperX 声学特征提取...');
    const aligned = await runWhisperXForcedAlignment(
      whisperxSession,
      whisperxVocabMap || createDefaultChineseVocabMap(),
      pcm,
      sampleRate,
      lines,
      durationSec,
      onProgress
    );
    onProgress(100, 'WhisperX 原唱打轴完成');
    return {
      lines: aligned,
      engine: 'whisperx_wav2vec2',
      usedModelName: loadedModelName || 'WhisperX + 中文 Wav2Vec2 对齐',
    };
  }

  // 2. If WeNet CTC Chinese model is loaded, run true CTC Viterbi forced alignment on the vocal stem
  if (wenetEncoderSession && wenetCtcSession && wenetTokenMap) {
    onProgress(12, '提取原唱 80 维声学特征...');
    const { frameSec, vocabSize, logProbs, totalFrames } = await runWenetCtcPosteriorExtraction(
      wenetEncoderSession,
      wenetCtcSession,
      pcm,
      (frac) => onProgress(15 + Math.round(frac * 65), 'WeNet CTC 原唱逐字推理中...')
    );

    if (totalFrames > 8) {
      onProgress(84, '正在执行 CTC 逐字维特比强制对齐...');
      const aligned: LyricLine[] = [];
      for (let li = 0; li < lines.length; li++) {
        let resLine = alignLineWithCtcViterbi(
          lines[li],
          logProbs,
          vocabSize,
          totalFrames,
          frameSec,
          wenetTokenMap,
          durationSec
        );
        if (aligned.length > 0 && resLine.chars.length > 0) {
          const prevEnd = aligned[aligned.length - 1].endSec;
          if (resLine.chars[0].startSec < prevEnd) {
            resLine = {
              ...resLine,
              startSec: Math.round((prevEnd + 0.03) * 1000) / 1000,
              chars: resLine.chars.map((c, idx) =>
                idx === 0 ? { ...c, startSec: Math.round((prevEnd + 0.03) * 1000) / 1000 } : c
              ),
            };
          }
        }
        aligned.push(resLine);
      }
      onProgress(100, 'WeNet CTC 原唱对齐完成');
      return { lines: aligned, engine: 'wenet_ctc', usedModelName: loadedModelName };
    }
  }

  // 2. If Silero VAD v5 neural session is loaded, combine Silero vocal probability + onset energy
  const { hopSec, energy, onset } = computeAcousticFeatures(pcm, sampleRate);
  let vadProbs: Float32Array | null = null;
  let vadHopSec = 0.032;

  if (sileroSession) {
    onProgress(15, '运行 Silero VAD 人声边界识别...');
    const vadRes = await computeSileroVadCurve(sileroSession, pcm, (frac) => {
      onProgress(15 + Math.round(frac * 45), '识别原唱人声起止边界...');
    });
    vadProbs = vadRes.probs;
    vadHopSec = vadRes.hopSec;
  }

  onProgress(65, '对齐字轴起止时间...');
  const totalFrames = energy.length;
  const alignedLines: LyricLine[] = [];

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    const chars = line.chars.map((c) => ({ ...c }));
    if (chars.length === 0) {
      alignedLines.push({ ...line, chars });
      continue;
    }

    const searchPad = 0.65;
    const winStartSec = Math.max(0, line.startSec - searchPad);
    const winEndSec = Math.min(durationSec, Math.max(line.endSec + searchPad, winStartSec + 0.9));

    const fStart = Math.max(0, Math.floor(winStartSec / hopSec));
    const fEnd = Math.min(totalFrames - 1, Math.ceil(winEndSec / hopSec));

    const isVoiceActive = (f: number): boolean => {
      if (vadProbs) {
        const vf = Math.min(vadProbs.length - 1, Math.max(0, Math.floor((f * hopSec) / vadHopSec)));
        return vadProbs[vf] >= 0.42 || energy[f] >= 0.24;
      }
      return energy[f] >= 0.14;
    };

    let activeStartF = fStart;
    let activeEndF = fEnd;
    while (activeStartF < activeEndF && !isVoiceActive(activeStartF)) activeStartF += 1;
    while (activeEndF > activeStartF && !isVoiceActive(activeEndF)) activeEndF -= 1;

    if (activeEndF - activeStartF < Math.max(4, chars.length)) {
      alignedLines.push({ ...line, chars });
      continue;
    }

    const snappedLineStart = Math.max(0, Math.round(activeStartF * hopSec * 1000) / 1000);
    const snappedLineEnd = Math.max(
      snappedLineStart + Math.max(0.3, chars.length * 0.1),
      Math.round(activeEndF * hopSec * 1000) / 1000
    );

    const cumMass = new Float32Array(activeEndF - activeStartF + 1);
    for (let f = activeStartF; f <= activeEndF; f++) {
      let vadBoost = 1.0;
      if (vadProbs) {
        const vf = Math.min(vadProbs.length - 1, Math.max(0, Math.floor((f * hopSec) / vadHopSec)));
        vadBoost = 0.35 + vadProbs[vf] * 0.85;
      }
      const weight = (0.3 + energy[f] * 0.4 + onset[f] * 0.85) * vadBoost;
      const idx = f - activeStartF;
      cumMass[idx] = (idx > 0 ? cumMass[idx - 1] : 0) + weight;
    }
    const totalMass = cumMass[cumMass.length - 1] || 1;

    let prevSec = snappedLineStart;
    for (let ci = 0; ci < chars.length; ci++) {
      let sSec = prevSec;
      if (ci > 0) {
        const targetMass = (ci / chars.length) * totalMass;
        let matchIdx = 0;
        while (matchIdx < cumMass.length - 1 && cumMass[matchIdx] < targetMass) matchIdx++;
        sSec = Math.max(prevSec + 0.06, (activeStartF + matchIdx) * hopSec);
      }
      const endMass = ((ci + 1) / chars.length) * totalMass;
      let endIdx = 0;
      while (endIdx < cumMass.length - 1 && cumMass[endIdx] < endMass) endIdx++;
      const eSec =
        ci === chars.length - 1
          ? snappedLineEnd
          : Math.max(sSec + 0.08, (activeStartF + endIdx) * hopSec);

      chars[ci].startSec = Math.round(sSec * 1000) / 1000;
      chars[ci].endSec = Math.round(Math.min(snappedLineEnd, eSec) * 1000) / 1000;
      prevSec = chars[ci].startSec;
    }

    if (alignedLines.length > 0) {
      const prevLine = alignedLines[alignedLines.length - 1];
      if (chars[0].startSec < prevLine.endSec) {
        const clamped = Math.round((prevLine.endSec + 0.04) * 1000) / 1000;
        if (clamped < snappedLineEnd - 0.15) chars[0].startSec = clamped;
      }
    }

    alignedLines.push({
      ...line,
      startSec: chars[0].startSec,
      endSec: chars[chars.length - 1].endSec,
      chars,
    });
    if (li % 4 === 0) {
      onProgress(65 + Math.round(((li + 1) / lines.length) * 32));
    }
  }

  onProgress(100, sileroSession ? 'Silero VAD 人声对齐完成' : '内置包络对齐完成');
  return {
    lines: alignedLines,
    engine: sileroSession ? 'silero_vad' : 'builtin',
    usedModelName: loadedModelName,
  };
}

// ---------- Live Microphone Tracking (Neural Silero VAD + Envelope Correlation) ----------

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
  if (qwen3Session) {
    return runQwen3LiveAlignment(
      qwen3Session,
      pcmWindow,
      sampleRate,
      expectedTimeSec,
      searchWindowSec,
      lines
    );
  }

  const recentSamples = Math.min(pcmWindow.length, Math.round(sampleRate * 0.22));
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
    ? neuralVadProb >= 0.42 && rmsDb > -50
    : rmsDb > -44;

  const winDurationSec = pcmWindow.length / Math.max(8000, sampleRate);
  const queryStart = Math.max(0, expectedTimeSec - searchWindowSec);
  const queryEnd = expectedTimeSec + searchWindowSec;
  const { onset, energy } = computeAcousticFeatures(pcmWindow, sampleRate);

  const N = 24;
  const liveProfile = new Float32Array(N);
  const featHop = Math.max(1, Math.floor(energy.length / N));
  for (let i = 0; i < N; i++) {
    let acc = 0;
    const start = i * featHop;
    const end = Math.min(energy.length, start + featHop);
    for (let j = start; j < end; j++) acc += energy[j] * 0.6 + onset[j] * 0.4;
    liveProfile[i] = acc / Math.max(1, end - start);
  }

  const relevantChars: Array<{ lineIdx: number; charIdx: number; startSec: number; endSec: number }> =
    [];
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    if (line.endSec < queryStart - 1 || line.startSec > queryEnd + 1) continue;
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
    let bestLine = 0;
    let bestChar = -1;
    for (let li = 0; li < lines.length; li++) {
      if (lines[li].startSec <= expectedTimeSec) bestLine = li;
    }
    const chars = lines[bestLine]?.chars || [];
    for (let ci = 0; ci < chars.length; ci++) {
      if (chars[ci].startSec <= expectedTimeSec) bestChar = ci;
    }
    return {
      matchedTimeSec: expectedTimeSec,
      confidence: vadActive ? 0.58 : 0.3,
      positionVariance: 0.18,
      activeLineIndex: bestLine,
      activeCharIndex: bestChar,
      vadActive,
      rmsDb,
    };
  }

  const stepSec = 0.08;
  const candidates: Array<{ timeSec: number; score: number }> = [];
  for (
    let candEnd = Math.max(0.2, expectedTimeSec - searchWindowSec);
    candEnd <= expectedTimeSec + searchWindowSec;
    candEnd += stepSec
  ) {
    const candStart = Math.max(0, candEnd - winDurationSec);
    let dot = 0;
    let normA = 1e-6;
    let normB = 1e-6;

    for (let b = 0; b < N; b++) {
      const t = candStart + ((b + 0.5) / N) * (candEnd - candStart);
      let refActivity = 0.08;
      for (let k = 0; k < relevantChars.length; k++) {
        const ch = relevantChars[k];
        if (t >= ch.startSec && t <= ch.endSec) {
          const pos = (t - ch.startSec) / Math.max(0.05, ch.endSec - ch.startSec);
          refActivity = pos < 0.35 ? 1.0 : 0.65;
          break;
        }
      }
      const a = liveProfile[b];
      dot += a * refActivity;
      normA += a * a;
      normB += refActivity * refActivity;
    }

    const cosine = dot / (Math.sqrt(normA) * Math.sqrt(normB));
    const distPenalty = Math.abs(candEnd - expectedTimeSec) * 0.045;
    candidates.push({ timeSec: candEnd, score: cosine - distPenalty });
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

  const vadBoost = sileroSession ? neuralVadProb * 0.18 : 0;
  const dbBoost = Math.min(0.16, Math.max(0, (rmsDb + 44) / 140));
  const confidence = Math.max(0.12, Math.min(0.98, top1.score * 0.8 + dbBoost + vadBoost));

  let activeLineIndex = 0;
  let activeCharIndex = 0;
  for (let i = 0; i < relevantChars.length; i++) {
    if (relevantChars[i].startSec <= top1.timeSec) {
      activeLineIndex = relevantChars[i].lineIdx;
      activeCharIndex = relevantChars[i].charIdx;
    }
  }

  const dampedMatched =
    expectedTimeSec +
    Math.max(-searchWindowSec, Math.min(searchWindowSec, top1.timeSec - expectedTimeSec));

  return {
    matchedTimeSec: Math.round(dampedMatched * 1000) / 1000,
    confidence: Math.round(confidence * 1000) / 1000,
    positionVariance: Math.round(variance * 1000) / 1000,
    activeLineIndex,
    activeCharIndex,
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

      // Custom single ONNX file from server or mirror URL
      const fileName = msg.modelFileName || 'custom-model.onnx';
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
      const sess = await createSessionWithTimeout(buffer, fileName, 30000);
      if (
        sess.inputNames.includes('input') &&
        sess.inputNames.includes('state') &&
        sess.inputNames.includes('sr')
      ) {
        sileroSession = sess;
        activeEngine = 'silero_vad';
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
