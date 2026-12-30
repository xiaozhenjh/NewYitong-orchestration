import 'dotenv/config';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import http from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { spawn, spawnSync, type ChildProcess } from 'child_process';
import { createRequire } from 'module';
import JSZip from 'jszip';
import { WebSocketServer, WebSocket } from 'ws';
import { HostBlePeripheralBridge, checkBlePeripheralSupport } from './blePeripheral.ts';
import { injectBridgeSdkIntoHtml, sanitizeHtmlSlug } from './src/services/htmlBridgeScript.ts';

type AppMode = 'director' | 'screen' | 'remote';

function readCurrentVersion(): string {
  try {
    const verPath = path.resolve(process.cwd(), 'version.json');
    if (fs.existsSync(verPath)) {
      const parsed = JSON.parse(fs.readFileSync(verPath, 'utf8')) as { version?: string };
      if (parsed?.version) return String(parsed.version).replace(/^v/i, '').trim();
    }
  } catch {
    // Fallback to package.json
  }
  try {
    const pkgPath = path.resolve(process.cwd(), 'package.json');
    if (fs.existsSync(pkgPath)) {
      const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
      if (parsed?.version) return String(parsed.version).replace(/^v/i, '').trim();
    }
  } catch {
    // Fallback
  }
  return '1.3.35';
}

const SERVER_VERSION = readCurrentVersion();
const startedAt = new Date().toISOString();
const IS_PROD_MODE =
  process.env.NODE_ENV === 'production' ||
  process.argv.includes('--prod') ||
  process.argv.includes('--server-only');

interface MediaFileMeta {
  mediaId: string;
  fileName: string;
  storedName: string;
  mimeType: string;
  sizeBytes: number;
  sha256?: string;
  uploadedAt: string;
  videoCodec?: string;
  pixFmt?: string;
  audioCodec?: string;
  width?: number;
  height?: number;
  duration?: number;
  needsTranscode?: boolean;
  compatStoredName?: string;
}

interface StandbyConfig {
  bgColor: string;
  textColor: string;
  clockStyle: 'modern' | 'minimal' | 'dual';
  showSeconds: boolean;
  showDate: boolean;
  promptText: string;
}

interface LiveControlState {
  status: 'standby' | 'playing' | 'paused';
  projectId: string | null;
  cueIndex: number;
  cueId: string | null;
  masterVolume: number;
  muted: boolean;
  brightness: number;
  fitModeOverride: 'auto' | 'contain' | 'cover';
  blackout: boolean;
  fallbackActive: boolean;
  seekTime?: number;
  seekSeq?: number;
  updatedBy: AppMode;
  updatedAt: string;
  revision: number;
}

interface ServerStore {
  projects: unknown[];
  assets: unknown[];
  inputs: unknown[];
  lyrics: unknown[];
  lyricSync: Record<string, unknown> | null;
  mediaFiles: Record<string, MediaFileMeta>;
  standbyConfig: StandbyConfig;
  liveState: LiveControlState;
  revisions: {
    projects: number;
    assets: number;
    inputs: number;
    lyrics: number;
    standby: number;
    live: number;
  };
}

interface NodeComputeCapability {
  clientId: string;
  label: string;
  mode: AppMode;
  modelsLoaded: string[];
  canTranscode: boolean;
  activeTasks: number;
  cpuScore?: number;
}

type DistributedTaskType = 'align_offline' | 'transcode_compat';
type DistributedTaskStatus =
  | 'pending'
  | 'transferring'
  | 'running'
  | 'completed'
  | 'failed'
  | 'canceled';
type DistributedTaskTransport = 'webrtc' | 'server_relay' | 'local';

interface DistributedTaskRecord {
  id: string;
  type: DistributedTaskType;
  title: string;
  initiatorClientId: string;
  initiatorLabel: string;
  assignedNodeId: string | null;
  assignedNodeLabel: string | null;
  status: DistributedTaskStatus;
  progress: number;
  stageMessage: string;
  transport?: DistributedTaskTransport;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  error?: string;
  payload: {
    songId?: string;
    songTitle?: string;
    song?: Record<string, unknown>;
    mediaId?: string;
    fileName?: string;
    modelPresetId?: string;
    targetFormat?: string;
  };
  result?: {
    lines?: unknown[];
    usedModelName?: string;
    engine?: string;
    compatStoredName?: string;
    outputUrl?: string;
  };
}

interface ServerDeviceInfo {
  deviceId: string;
  kind: 'videoinput' | 'audioinput' | 'audiooutput';
  label: string;
  groupId?: string;
  permissionGranted: boolean;
  isDefault?: boolean;
}

interface ServerDeviceSnapshot {
  clientId: string;
  label: string;
  mode: AppMode;
  devices: ServerDeviceInfo[];
  supportsSetSinkId: boolean;
  videoPermission: 'granted' | 'prompt' | 'denied' | 'unknown';
  audioPermission: 'granted' | 'prompt' | 'denied' | 'unknown';
  updatedAt: string;
}

interface ServerScreenAudioRoute {
  clientId: string;
  muted: boolean;
  outputDeviceId: string;
  outputLabel?: string;
  updatedAt: string;
}

interface ClientConn {
  ws: WebSocket;
  clientId: string;
  mode: AppMode;
  label: string;
  connectedAt: string;
  capabilities?: NodeComputeCapability;
  deviceSnapshot?: ServerDeviceSnapshot;
  recordingArmed?: boolean;
}

type ServerRecordingStatus =
  | 'awaiting_consent'
  | 'recording'
  | 'uploading'
  | 'processing'
  | 'ready'
  | 'rejected'
  | 'failed';

type ServerRecordingFormat = 'auto' | 'mp4' | 'webm';

interface ServerRecordingSession {
  id: string;
  targetClientId: string;
  targetMode: AppMode;
  targetLabel: string;
  requestedByClientId: string;
  requestedByLabel: string;
  format: ServerRecordingFormat;
  fps: 30 | 60;
  bitrateMbps: 2.5 | 6 | 10;
  includeAudio: boolean;
  status: ServerRecordingStatus;
  startedAt: string;
  recordingStartedAt?: string;
  stoppedAt?: string;
  durationSec: number;
  sizeBytes: number;
  mimeType: string;
  rawMimeType?: string;
  fileName: string;
  fileExt: 'mp4' | 'webm';
  fileUrl?: string;
  error?: string;
  updatedAt: string;
  storedFileName?: string;
}

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.resolve(
  process.env.XINYITONG_DATA_DIR || path.join(process.cwd(), 'server-data')
);
const MEDIA_DIR = path.resolve(DATA_DIR, 'media');
const COMPAT_DIR = path.resolve(DATA_DIR, 'compat');
const BACKUP_DIR = path.resolve(DATA_DIR, 'backups');
const UPDATE_DIR = path.resolve(DATA_DIR, 'updates');
const HTML_BUNDLES_DIR = path.resolve(DATA_DIR, 'html-bundles');
const MODELS_DIR = path.resolve(DATA_DIR, 'models');
const TASK_RELAY_DIR = path.resolve(DATA_DIR, 'task-relay');
const RECORDINGS_DIR = path.resolve(DATA_DIR, 'recordings');

function resolveOrtWasmDir(): string {
  const candidates = [
    path.resolve(process.cwd(), 'node_modules', 'onnxruntime-web', 'dist'),
    path.resolve(process.cwd(), 'dist', 'ort-wasm'),
    path.resolve(process.cwd(), 'public', 'ort-wasm'),
  ];
  try {
    const req = createRequire(import.meta.url);
    const pkgPath = req.resolve('onnxruntime-web/package.json');
    candidates.unshift(path.join(path.dirname(pkgPath), 'dist'));
  } catch {
    // Ignore require resolution fallback
  }
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'ort-wasm-simd-threaded.wasm'))) {
      return dir;
    }
  }
  return candidates[0];
}

const ORT_WASM_DIR = resolveOrtWasmDir();

const PROJECTS_FILE = path.join(DATA_DIR, 'projects.json');
const ASSETS_FILE = path.join(DATA_DIR, 'assets.json');
const INPUTS_FILE = path.join(DATA_DIR, 'inputs.json');
const LYRICS_FILE = path.join(DATA_DIR, 'lyrics.json');
const MEDIA_INDEX_FILE = path.join(DATA_DIR, 'media-index.json');
const MODEL_MANIFEST_FILE = path.join(DATA_DIR, 'models-manifest.json');
const STANDBY_FILE = path.join(DATA_DIR, 'standby.json');
const LIVE_FILE = path.join(DATA_DIR, 'live.json');
const UPDATE_CONFIG_FILE = path.join(DATA_DIR, 'update-config.json');
const TASKS_FILE = path.join(DATA_DIR, 'tasks.json');
const HTML_SERVICES_FILE = path.join(DATA_DIR, 'html-services.json');
const RECORDINGS_INDEX_FILE = path.join(DATA_DIR, 'recordings-index.json');

interface ServerHtmlServiceRecord {
  serviceId: string;
  slug: string;
  name: string;
  mode: 'file' | 'zip';
  bundleId: string;
  entryPath: string;
  port?: number;
  enableHooks: boolean;
  enabled: boolean;
  mountPath: string;
  portActive?: boolean;
  portError?: string;
  createdAt: string;
  updatedAt: string;
}

const dedicatedHtmlServers = new Map<string, { port: number; server: http.Server }>();
let htmlSharedState: Record<string, unknown> = {};

export type ServerModelPurpose = 'live_align' | 'offline_align' | 'vad' | 'vocab' | 'general';

const VALID_MODEL_PURPOSES = new Set<ServerModelPurpose>([
  'live_align',
  'offline_align',
  'vad',
  'vocab',
  'general',
]);

interface StoredModelManifestEntry {
  fileName: string;
  purpose: ServerModelPurpose;
  sizeBytes: number;
  updatedAt: string;
  pairedVocabName?: string;
}

function normalizeModelPurpose(raw: unknown): ServerModelPurpose | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim() as ServerModelPurpose;
  return VALID_MODEL_PURPOSES.has(trimmed) ? trimmed : null;
}

function readModelManifest(): Record<string, StoredModelManifestEntry> {
  return readJsonSafe<Record<string, StoredModelManifestEntry>>(MODEL_MANIFEST_FILE, {});
}

function saveModelManifestEntry(entry: StoredModelManifestEntry): void {
  const manifest = readModelManifest();
  manifest[entry.fileName] = entry;
  writeJsonAtomic(MODEL_MANIFEST_FILE, manifest);
}

function deleteModelManifestEntry(fileName: string): void {
  const manifest = readModelManifest();
  if (manifest[fileName]) {
    delete manifest[fileName];
    writeJsonAtomic(MODEL_MANIFEST_FILE, manifest);
  }
}

export interface UpdateConfig {
  checkUrl: string;
  autoCheck: boolean;
  lastCheckedAt: string | null;
  latestVersion: string | null;
  releaseNotes: string | null;
  downloadUrl: string | null;
}

export type UpdateStageStatus =
  | 'idle'
  | 'checking'
  | 'downloading'
  | 'backing_up'
  | 'extracting'
  | 'installing'
  | 'building'
  | 'ready'
  | 'restarting'
  | 'error';

export interface UpdateProgress {
  status: UpdateStageStatus;
  progress: number;
  message: string;
  error?: string;
  downloadedBytes?: number;
  totalBytes?: number;
  targetVersion?: string;
  updatedAt?: string;
}

export interface BackupMeta {
  id: string;
  fileName: string;
  sizeBytes: number;
  createdAt: string;
  versionTag: string;
}

const DEFAULT_UPDATE_CONFIG: UpdateConfig = {
  checkUrl: '',
  autoCheck: false,
  lastCheckedAt: null,
  latestVersion: null,
  releaseNotes: null,
  downloadUrl: null,
};

let updateProgress: UpdateProgress = {
  status: 'idle',
  progress: 0,
  message: '就绪',
  updatedAt: new Date().toISOString(),
};

let isUpdateRunning = false;

const ALLOWED_MEDIA_EXTENSIONS = new Set([
  '.mp4',
  '.webm',
  '.mov',
  '.m4v',
  '.mkv',
  '.ogg',
  '.ogv',
  '.avi',
  '.flv',
  '.ts',
  '.wmv',
  '.mp3',
  '.wav',
  '.aac',
  '.m4a',
  '.flac',
  '.opus',
  '.oga',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.bmp',
  '.html',
  '.htm',
  '.zip',
]);

const VIDEO_EXTENSIONS = new Set([
  '.mp4',
  '.webm',
  '.mov',
  '.m4v',
  '.mkv',
  '.ogg',
  '.ogv',
  '.avi',
  '.flv',
  '.ts',
  '.wmv',
]);

const DEFAULT_STANDBY: StandbyConfig = {
  bgColor: '#0B0E14',
  textColor: '#F8FAFC',
  clockStyle: 'modern',
  showSeconds: true,
  showDate: true,
  promptText: '等待演播开始',
};

const DEFAULT_LIVE: LiveControlState = {
  status: 'standby',
  projectId: null,
  cueIndex: 0,
  cueId: null,
  masterVolume: 85,
  muted: false,
  brightness: 100,
  fitModeOverride: 'auto',
  blackout: false,
  fallbackActive: false,
  updatedBy: 'director',
  updatedAt: new Date().toISOString(),
  revision: 0,
};

function ensureDirs(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
  fs.mkdirSync(COMPAT_DIR, { recursive: true });
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  fs.mkdirSync(UPDATE_DIR, { recursive: true });
  fs.mkdirSync(HTML_BUNDLES_DIR, { recursive: true });
  fs.mkdirSync(MODELS_DIR, { recursive: true });
  fs.mkdirSync(TASK_RELAY_DIR, { recursive: true });
  fs.mkdirSync(RECORDINGS_DIR, { recursive: true });
}

function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function sanitizeMediaId(raw: string): string | null {
  if (!/^[a-zA-Z0-9_-]{3,96}$/.test(raw)) return null;
  return raw;
}

function resolveSafePathInDir(baseDir: string, storedName: string): string | null {
  const safeBase = path.basename(storedName);
  const resolved = path.resolve(baseDir, safeBase);
  if (!resolved.startsWith(baseDir + path.sep)) {
    return null;
  }
  return resolved;
}

function resolveSafeMediaPath(storedName: string): string | null {
  return resolveSafePathInDir(MEDIA_DIR, storedName);
}

function resolveSafeCompatPath(storedName: string): string | null {
  return resolveSafePathInDir(COMPAT_DIR, storedName);
}

function resolveSafeTaskRelayPath(taskId: string, ext = '.bin'): string | null {
  const safeId = sanitizeMediaId(taskId);
  if (!safeId) return null;
  const cleanExt = /^\.[a-z0-9]{1,8}$/i.test(ext) ? ext.toLowerCase() : '.bin';
  return resolveSafePathInDir(TASK_RELAY_DIR, `${safeId}${cleanExt}`);
}

function inferExtension(fileName: string, mimeType: string): string {
  const ext = path.extname(fileName || '').toLowerCase();
  if (ALLOWED_MEDIA_EXTENSIONS.has(ext)) return ext;
  if (mimeType.includes('mp4')) return '.mp4';
  if (mimeType.includes('webm')) return '.webm';
  if (mimeType.includes('quicktime')) return '.mov';
  if (mimeType.includes('matroska')) return '.mkv';
  if (mimeType.includes('x-msvideo')) return '.avi';
  if (mimeType.includes('mpeg') || mimeType.includes('mp3')) return '.mp3';
  if (mimeType.includes('wav')) return '.wav';
  if (mimeType.includes('aac')) return '.aac';
  if (mimeType.includes('flac')) return '.flac';
  if (mimeType.includes('audio/ogg')) return '.ogg';
  if (mimeType.includes('png')) return '.png';
  if (mimeType.includes('jpeg') || mimeType.includes('jpg')) return '.jpg';
  if (mimeType.includes('webp')) return '.webp';
  if (mimeType.includes('gif')) return '.gif';
  if (mimeType.includes('text/html')) return '.html';
  if (mimeType.includes('zip')) return '.zip';
  return '.bin';
}

function resolveMediaMime(storedName: string, recordedMime?: string): string {
  const ext = path.extname(storedName || '').toLowerCase();
  const byExt: Record<string, string> = {
    '.mp4': 'video/mp4',
    '.m4v': 'video/mp4',
    '.mov': 'video/quicktime',
    '.webm': 'video/webm',
    '.mkv': 'video/x-matroska',
    '.ogg': 'video/ogg',
    '.ogv': 'video/ogg',
    '.avi': 'video/x-msvideo',
    '.flv': 'video/x-flv',
    '.ts': 'video/mp2t',
    '.wmv': 'video/x-ms-wmv',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.aac': 'audio/aac',
    '.m4a': 'audio/mp4',
    '.flac': 'audio/flac',
    '.opus': 'audio/opus',
    '.oga': 'audio/ogg',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.bmp': 'image/bmp',
    '.html': 'text/html; charset=utf-8',
    '.htm': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.otf': 'font/otf',
    '.wasm': 'application/wasm',
    '.zip': 'application/zip',
  };
  if (recordedMime && recordedMime !== 'application/octet-stream') {
    return recordedMime;
  }
  return byExt[ext] || recordedMime || 'application/octet-stream';
}

function isVideoExtension(storedName: string, mimeType: string): boolean {
  const ext = path.extname(storedName || '').toLowerCase();
  return VIDEO_EXTENSIONS.has(ext) || mimeType.startsWith('video/');
}

let ffmpegAvailable = false;
function checkFfmpeg(): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const proc = spawn('ffmpeg', ['-version'], { stdio: 'ignore' });
      proc.on('error', () => resolve(false));
      proc.on('close', (code) => resolve(code === 0));
    } catch {
      resolve(false);
    }
  });
}

function runCommandNoShell(cmd: string, args: string[]): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    try {
      const proc = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'] });
      let stdout = '';
      proc.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
      });
      proc.on('error', () => resolve({ code: 1, stdout: '' }));
      proc.on('close', (code) => resolve({ code: code ?? 1, stdout }));
    } catch {
      resolve({ code: 1, stdout: '' });
    }
  });
}

ensureDirs();
void checkFfmpeg().then((ok) => {
  ffmpegAvailable = ok;
  console.log(`[新艺通服务端] ffmpeg transcode engine: ${ok ? 'ready' : 'unavailable'}`);
});

const store: ServerStore = {
  projects: readJsonSafe<unknown[]>(PROJECTS_FILE, []),
  assets: readJsonSafe<unknown[]>(ASSETS_FILE, []),
  inputs: readJsonSafe<unknown[]>(INPUTS_FILE, []),
  lyrics: readJsonSafe<unknown[]>(LYRICS_FILE, []),
  lyricSync: null,
  mediaFiles: readJsonSafe<Record<string, MediaFileMeta>>(MEDIA_INDEX_FILE, {}),
  standbyConfig: {
    ...DEFAULT_STANDBY,
    ...readJsonSafe<Partial<StandbyConfig>>(STANDBY_FILE, {}),
  },
  liveState: {
    ...DEFAULT_LIVE,
    ...readJsonSafe<Partial<LiveControlState>>(LIVE_FILE, {}),
  },
  revisions: {
    projects: 1,
    assets: 1,
    inputs: 1,
    lyrics: 1,
    standby: 1,
    live: 1,
  },
};

function sanitizeModelFileName(raw: string): string | null {
  const base = path.basename(raw.trim());
  if (!/^[a-zA-Z0-9._-]{3,128}$/.test(base)) return null;
  const ext = path.extname(base).toLowerCase();
  const allowed = new Set(['.onnx', '.json', '.txt', '.vocab', '.wasm', '.mjs', '.bin']);
  if (!allowed.has(ext)) return null;
  return base;
}

function validateDomesticModelUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('模型下载地址格式无效');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('模型拉取仅支持 https 协议');
  }
  const host = parsed.hostname.toLowerCase();
  if (!host || isBlockedHostOrIp(host)) {
    throw new Error('禁止访问内网或元数据地址');
  }
  if (
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  ) {
    throw new Error('禁止访问内网地址段');
  }
  const allowedHosts = ['modelscope.cn', 'www.modelscope.cn', 'hf-mirror.com'];
  const isAllowed = allowedHosts.some(
    (allowed) => host === allowed || host.endsWith(`.${allowed}`)
  );
  if (!isAllowed) {
    throw new Error('仅允许从魔搭社区(modelscope.cn)或国内镜像(hf-mirror.com)拉取模型');
  }
  return parsed;
}

interface ServerModelFileSpec {
  fileName: string;
  urls: string[];
  approxBytes: number;
}

interface ServerModelPresetSpec {
  id: 'qwen3-aligner-q4' | 'whisperx-wav2vec2-zh' | 'silero-vad-v5' | 'wenet-ctc-zh';
  label: string;
  approxTotalBytes: number;
  files: ServerModelFileSpec[];
}

interface ServerModelPullState {
  presetId: string;
  status: 'not_downloaded' | 'downloading' | 'downloaded' | 'error';
  progress: number;
  downloadedBytes: number;
  totalBytes: number;
  speedBps?: number;
  currentFile?: string;
  error?: string;
  updatedAt: string;
}

const SERVER_MODEL_PRESETS: ServerModelPresetSpec[] = [
  {
    id: 'qwen3-aligner-q4',
    label: 'Qwen3-ForcedAligner-0.6B (q4 ONNX)',
    approxTotalBytes: 592224512,
    files: [
      {
        fileName: 'qwen3-aligner-q4.onnx',
        approxBytes: 589447679,
        urls: [
          'https://hf-mirror.com/Chris-Kode/qwen3-forced-aligner-0.6b-onnx/resolve/main/qwen3-forced-aligner-0.6b-q4.onnx',
        ],
      },
      {
        fileName: 'qwen3-aligner-vocab.json',
        approxBytes: 2776833,
        urls: [
          'https://modelscope.cn/models/Qwen/Qwen3-ForcedAligner-0.6B/resolve/master/vocab.json',
          'https://hf-mirror.com/Qwen/Qwen3-ForcedAligner-0.6B/resolve/main/vocab.json',
        ],
      },
    ],
  },
  {
    id: 'whisperx-wav2vec2-zh',
    label: 'WhisperX + 中文 Wav2Vec2 对齐',
    approxTotalBytes: 243779248,
    files: [
      {
        fileName: 'whisperx-wav2vec2-zh.onnx',
        approxBytes: 243727882,
        urls: [
          'https://modelscope.cn/models/onnx-community/wav2vec2-large-xlsr-53-chinese-zh-cn-ONNX/resolve/master/onnx/model_q4.onnx',
          'https://hf-mirror.com/onnx-community/wav2vec2-large-xlsr-53-chinese-zh-cn-ONNX/resolve/main/onnx/model_q4.onnx',
        ],
      },
      {
        fileName: 'whisperx-wav2vec2-vocab.json',
        approxBytes: 51366,
        urls: [
          'https://modelscope.cn/models/onnx-community/wav2vec2-large-xlsr-53-chinese-zh-cn-ONNX/resolve/master/vocab.json',
          'https://hf-mirror.com/onnx-community/wav2vec2-large-xlsr-53-chinese-zh-cn-ONNX/resolve/main/vocab.json',
        ],
      },
    ],
  },
  {
    id: 'silero-vad-v5',
    label: 'Silero VAD v5',
    approxTotalBytes: 2320000,
    files: [
      {
        fileName: 'silero-vad-v5.onnx',
        approxBytes: 2320000,
        urls: [
          'https://modelscope.cn/models/manyeyes/silero-vad-v5-onnx/resolve/master/silero_vad.onnx',
          'https://hf-mirror.com/onnx-community/silero-vad/resolve/main/onnx/model.onnx',
        ],
      },
    ],
  },
  {
    id: 'wenet-ctc-zh',
    label: 'WeNet CTC 中文对齐',
    approxTotalBytes: 40700000,
    files: [
      {
        fileName: 'wenet-ctc-encoder.int8.onnx',
        approxBytes: 39600000,
        urls: [
          'https://modelscope.cn/models/manyeyes/wenet-u2pp-conformer-aishell-onnx-offline-20210601/resolve/master/encoder.int8.onnx',
        ],
      },
      {
        fileName: 'wenet-ctc-head.int8.onnx',
        approxBytes: 1100000,
        urls: [
          'https://modelscope.cn/models/manyeyes/wenet-u2pp-conformer-aishell-onnx-offline-20210601/resolve/master/ctc.int8.onnx',
        ],
      },
      {
        fileName: 'wenet-ctc-tokens.txt',
        approxBytes: 42000,
        urls: [
          'https://modelscope.cn/models/manyeyes/wenet-u2pp-conformer-aishell-onnx-offline-20210601/resolve/master/tokens.txt',
        ],
      },
    ],
  },
];

const modelPullStates = new Map<string, ServerModelPullState>();
const activeModelPullPromises = new Map<string, Promise<void>>();

const PRESET_REDIRECT_ALLOWLIST = [
  'modelscope.cn',
  'aliyuncs.com',
  'hf-mirror.com',
  'huggingface.co',
  'hf.co',
  'cloudfront.net',
  'amazonaws.com',
];

async function fetchFollowSafeRedirectsWithUrl(
  rawUrl: string,
  extraHeaders: Record<string, string>,
  allowPresetCdnRedirect: boolean,
  timeoutMs = 35000
): Promise<{ resp: globalThis.Response; finalUrl: string }> {
  let currentUrl = validateDomesticModelUrl(rawUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let resp: globalThis.Response | null = null;
    for (let hops = 0; hops < 6; hops++) {
      resp = await fetch(currentUrl.toString(), {
        redirect: 'manual',
        headers: extraHeaders,
        signal: controller.signal,
      });
      if (resp.status >= 300 && resp.status < 400) {
        const location = resp.headers.get('location');
        if (!location) break;
        const nextParsed = new URL(location, currentUrl);
        const nextHost = nextParsed.hostname.toLowerCase();
        if (nextParsed.protocol !== 'https:') {
          throw new Error('仅允许 HTTPS 重定向');
        }
        if (
          !nextHost ||
          isBlockedHostOrIp(nextHost) ||
          /^10\./.test(nextHost) ||
          /^192\.168\./.test(nextHost) ||
          /^172\.(1[6-9]|2\d|3[01])\./.test(nextHost)
        ) {
          throw new Error('重定向目标主机不在允许范围内');
        }
        if (!allowPresetCdnRedirect) {
          if (nextHost.includes('huggingface.co')) {
            throw new Error('重定向目标主机不在允许范围内');
          }
        } else {
          const allowed = PRESET_REDIRECT_ALLOWLIST.some(
            (d) => nextHost === d || nextHost.endsWith(`.${d}`)
          );
          if (!allowed) {
            throw new Error('重定向目标主机不在允许范围内');
          }
        }
        currentUrl = nextParsed;
        continue;
      }
      break;
    }
    if (!resp) throw new Error('镜像节点无响应');
    return { resp, finalUrl: currentUrl.toString() };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchFollowSafeRedirects(
  rawUrl: string,
  extraHeaders: Record<string, string>,
  allowPresetCdnRedirect: boolean,
  timeoutMs = 35000
): Promise<globalThis.Response> {
  const { resp } = await fetchFollowSafeRedirectsWithUrl(
    rawUrl,
    extraHeaders,
    allowPresetCdnRedirect,
    timeoutMs
  );
  return resp;
}

async function readWithIdleTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  idleMs = 35000
): Promise<ReadableStreamReadResult<Uint8Array>> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          void reader.cancel().catch(() => {});
          reject(new Error('分片读取超时'));
        }, idleMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function downloadModelFileFromMirrors(
  urls: string[],
  targetFileName: string,
  onByteProgress: (receivedBytes: number, contentLengthBytes: number) => void,
  options?: { isTrustedPreset?: boolean; approxBytes?: number }
): Promise<number> {
  const safeName = sanitizeModelFileName(targetFileName);
  if (!safeName) throw new Error('目标文件名无效');
  const targetPath = resolveSafePathInDir(MODELS_DIR, safeName);
  if (!targetPath) throw new Error('目标路径无效');

  const MAX_PULL_BYTES = 1500 * 1024 * 1024;
  const CHUNK_BYTES = 12 * 1024 * 1024;
  const CONCURRENCY = 3;
  const allowPresetCdnRedirect = Boolean(options?.isTrustedPreset);

  let lastErr = '拉取模型失败';
  for (const rawUrl of urls) {
    const tmpPath = `${targetPath}.tmp`;
    const statePath = `${targetPath}.tmp.state.json`;
    try {
      let totalSize = 0;
      let supportsRange = false;
      let resolvedCdnUrl = rawUrl;
      try {
        const probe = await fetchFollowSafeRedirectsWithUrl(
          rawUrl,
          { Range: 'bytes=0-0' },
          allowPresetCdnRedirect,
          25000
        );
        const probeResp = probe.resp;
        resolvedCdnUrl = probe.finalUrl;
        if (probeResp.status === 206) {
          supportsRange = true;
          const cr = probeResp.headers.get('content-range') || '';
          const m = cr.match(/\/(\d+)$/);
          if (m) totalSize = Number(m[1]) || 0;
          await probeResp.body?.cancel().catch(() => {});
        } else if (probeResp.ok) {
          totalSize = Number(probeResp.headers.get('content-length') || 0);
          await probeResp.body?.cancel().catch(() => {});
        } else {
          lastErr = `镜像节点返回 HTTP ${probeResp.status}`;
          continue;
        }
      } catch (probeErr) {
        lastErr = probeErr instanceof Error ? probeErr.message : '探测模型地址失败';
        continue;
      }

      if (totalSize > MAX_PULL_BYTES) {
        throw new Error('模型超过 1.5GB 限制');
      }

      if (supportsRange && totalSize > 16 * 1024 * 1024) {
        const numChunks = Math.ceil(totalSize / CHUNK_BYTES);
        const completedSet = new Set<number>();

        const existingState = readJsonSafe<{
          totalSize?: number;
          chunkSize?: number;
          completedIndices?: number[];
        }>(statePath, {});

        if (
          existingState.totalSize === totalSize &&
          existingState.chunkSize === CHUNK_BYTES &&
          Array.isArray(existingState.completedIndices) &&
          fs.existsSync(tmpPath)
        ) {
          for (const idx of existingState.completedIndices) {
            if (Number.isInteger(idx) && idx >= 0 && idx < numChunks) {
              completedSet.add(idx);
            }
          }
        } else {
          if (fs.existsSync(tmpPath)) {
            const legacySize = fs.statSync(tmpPath).size;
            if (legacySize > 0 && legacySize < totalSize) {
              const fullLegacyChunks = Math.floor(legacySize / CHUNK_BYTES);
              for (let c = 0; c < fullLegacyChunks; c++) completedSet.add(c);
            } else {
              fs.unlinkSync(tmpPath);
            }
          }
        }

        const fd = fs.openSync(tmpPath, fs.existsSync(tmpPath) ? 'r+' : 'w+');
        try {
          fs.ftruncateSync(fd, totalSize);
        } catch {
          // Ignore truncate if pre-allocated
        }

        const writeState = () => {
          writeJsonAtomic(statePath, {
            totalSize,
            chunkSize: CHUNK_BYTES,
            completedIndices: Array.from(completedSet),
          });
        };

        const chunkBytesWritten = new Map<number, number>();
        for (const c of completedSet) {
          const cStart = c * CHUNK_BYTES;
          const cEnd = Math.min(totalSize, cStart + CHUNK_BYTES);
          chunkBytesWritten.set(c, cEnd - cStart);
        }

        const calcTotalDownloaded = () => {
          let sum = 0;
          for (const v of chunkBytesWritten.values()) sum += v;
          return Math.min(totalSize, sum);
        };

        let lastReportAt = 0;
        const reportProgress = (force = false) => {
          const now = Date.now();
          if (force || now - lastReportAt >= 120) {
            lastReportAt = now;
            onByteProgress(calcTotalDownloaded(), totalSize);
          }
        };
        reportProgress(true);

        const pendingQueue: number[] = [];
        for (let i = 0; i < numChunks; i++) {
          if (!completedSet.has(i)) pendingQueue.push(i);
        }

        let fatalErr: Error | null = null;

        const runWorker = async () => {
          while (!fatalErr) {
            const chunkIdx = pendingQueue.shift();
            if (chunkIdx === undefined) return;
            const cStart = chunkIdx * CHUNK_BYTES;
            const cEnd = Math.min(totalSize - 1, cStart + CHUNK_BYTES - 1);
            const expectedLen = cEnd - cStart + 1;
            let chunkDone = false;
            let chunkErr: unknown = null;

            for (let retry = 0; retry < 4; retry++) {
              try {
                // Use cached CDN URL on first attempt, re-resolve original mirror if expired/failed
                const targetUrl = retry === 0 ? resolvedCdnUrl : rawUrl;
                const { resp, finalUrl } = await fetchFollowSafeRedirectsWithUrl(
                  targetUrl,
                  { Range: `bytes=${cStart}-${cEnd}` },
                  allowPresetCdnRedirect,
                  45000
                );
                resolvedCdnUrl = finalUrl;

                if (resp.status !== 206 || !resp.body) {
                  await resp.body?.cancel().catch(() => {});
                  throw new Error(`分片断点请求返回 HTTP ${resp.status}`);
                }

                const reader = resp.body.getReader();
                let writeOffset = cStart;
                let receivedInChunk = 0;
                chunkBytesWritten.set(chunkIdx, 0);

                while (true) {
                  const { done, value } = await readWithIdleTimeout(reader, 35000);
                  if (done) break;
                  if (value && value.byteLength > 0) {
                    const buf = Buffer.from(value);
                    let pos = 0;
                    while (pos < buf.length) {
                      const written = fs.writeSync(fd, buf, pos, buf.length - pos, writeOffset);
                      pos += written;
                      writeOffset += written;
                    }
                    receivedInChunk += buf.length;
                    chunkBytesWritten.set(chunkIdx, receivedInChunk);
                    reportProgress(false);
                  }
                }

                if (receivedInChunk !== expectedLen) {
                  throw new Error(`分片大小不匹配 (${receivedInChunk}/${expectedLen})`);
                }
                completedSet.add(chunkIdx);
                chunkBytesWritten.set(chunkIdx, expectedLen);
                writeState();
                reportProgress(true);
                chunkDone = true;
                break;
              } catch (err) {
                chunkErr = err;
                chunkBytesWritten.set(chunkIdx, 0);
                // If resolved CDN URL expired (403/401), reset to rawUrl
                resolvedCdnUrl = rawUrl;
                await new Promise((r) => setTimeout(r, 700 * (retry + 1)));
              }
            }

            if (!chunkDone) {
              fatalErr = chunkErr instanceof Error ? chunkErr : new Error('分片拉取中断');
              return;
            }
          }
        };

        try {
          const workers = Array.from(
            { length: Math.min(CONCURRENCY, Math.max(1, pendingQueue.length)) },
            () => runWorker()
          );
          await Promise.all(workers);
        } finally {
          fs.closeSync(fd);
        }

        if (fatalErr) {
          throw fatalErr;
        }

        if (fs.existsSync(statePath)) fs.unlinkSync(statePath);
        fs.renameSync(tmpPath, targetPath);
        onByteProgress(totalSize, totalSize);
        return totalSize;
      }

      // Single-stream download for small files or servers without Range support
      const resp = await fetchFollowSafeRedirects(rawUrl, {}, allowPresetCdnRedirect, 90000);
      if (!resp.ok || !resp.body) {
        lastErr = `镜像节点返回 HTTP ${resp.status}`;
        continue;
      }

      const contentLength = Number(resp.headers.get('content-length') || totalSize || 0);
      const writeStream = fs.createWriteStream(tmpPath);
      const reader = resp.body.getReader();
      let downloaded = 0;
      let lastReportAt = 0;

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            downloaded += value.byteLength;
            if (downloaded > MAX_PULL_BYTES) {
              throw new Error('模型超过 1.5GB 限制');
            }
            if (!writeStream.write(Buffer.from(value))) {
              await new Promise<void>((r) => writeStream.once('drain', r));
            }
            const now = Date.now();
            if (now - lastReportAt >= 120) {
              lastReportAt = now;
              onByteProgress(downloaded, contentLength);
            }
          }
        }
        await new Promise<void>((resolve, reject) => {
          writeStream.on('finish', resolve);
          writeStream.on('error', reject);
          writeStream.end();
        });
      } catch (err) {
        writeStream.destroy();
        fs.unlink(tmpPath, () => {});
        throw err;
      }

      onByteProgress(downloaded, contentLength || downloaded);
      fs.renameSync(tmpPath, targetPath);
      return downloaded;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : '国内镜像拉取失败';
    }
  }
  throw new Error(lastErr);
}

const clients = new Map<WebSocket, ClientConn>();
let lastScreenReport: unknown = null;
const screenReportsByClient = new Map<string, Record<string, unknown>>();
const screenAudioRoutesByClient = new Map<string, ServerScreenAudioRoute>();
const mediaRelayRoutes = new Map<
  string,
  {
    sourceClientId: string;
    deviceId: string;
    kind: 'videoinput' | 'audioinput';
    subscribers: Set<string>;
    relaySubscribers: Set<string>;
  }
>();
const probeJobs = new Map<string, Promise<MediaFileMeta | null>>();
const compatJobs = new Map<string, Promise<string | null>>();

function makeStreamKey(sourceClientId: string, deviceId: string): string {
  return `${sourceClientId}::${deviceId}`;
}

function sendToClientId(clientId: string, payload: unknown): boolean {
  let delivered = false;
  for (const c of clients.values()) {
    if (c.clientId === clientId && c.ws.readyState === WebSocket.OPEN) {
      sendWs(c.ws, payload);
      delivered = true;
    }
  }
  return delivered;
}

function sanitizeDeviceSnapshot(
  raw: unknown,
  fallback: { clientId: string; label: string; mode: AppMode }
): ServerDeviceSnapshot | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const rawDevices = Array.isArray(obj.devices) ? obj.devices : [];
  const devices: ServerDeviceInfo[] = [];
  for (const d of rawDevices.slice(0, 64)) {
    if (!d || typeof d !== 'object') continue;
    const item = d as Record<string, unknown>;
    const kind =
      item.kind === 'videoinput' || item.kind === 'audioinput' || item.kind === 'audiooutput'
        ? item.kind
        : null;
    const deviceId = typeof item.deviceId === 'string' ? item.deviceId.slice(0, 180) : '';
    if (!kind || !deviceId) continue;
    devices.push({
      deviceId,
      kind,
      label:
        typeof item.label === 'string' && item.label.trim()
          ? item.label.trim().slice(0, 96)
          : kind === 'videoinput'
            ? '摄像头'
            : kind === 'audioinput'
              ? '麦克风'
              : '扬声器',
      groupId: typeof item.groupId === 'string' ? item.groupId.slice(0, 128) : undefined,
      permissionGranted: Boolean(item.permissionGranted),
      isDefault: Boolean(item.isDefault),
    });
  }
  const perm = (v: unknown): 'granted' | 'prompt' | 'denied' | 'unknown' =>
    v === 'granted' || v === 'prompt' || v === 'denied' ? v : 'unknown';

  return {
    clientId: fallback.clientId,
    label: fallback.label,
    mode: fallback.mode,
    devices,
    supportsSetSinkId: Boolean(obj.supportsSetSinkId),
    videoPermission: perm(obj.videoPermission),
    audioPermission: perm(obj.audioPermission),
    updatedAt: new Date().toISOString(),
  };
}

function getScreenReportsRecord(): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const [k, v] of screenReportsByClient.entries()) {
    out[k] = v;
  }
  return out;
}

function getScreenAudioRoutesRecord(): Record<string, ServerScreenAudioRoute> {
  const out: Record<string, ServerScreenAudioRoute> = {};
  for (const [k, v] of screenAudioRoutesByClient.entries()) {
    out[k] = v;
  }
  return out;
}

function cleanupClientMediaRoutes(clientId: string): void {
  for (const [key, route] of mediaRelayRoutes.entries()) {
    if (route.sourceClientId === clientId) {
      for (const subId of route.subscribers) {
        if (subId !== clientId) {
          sendToClientId(subId, {
            type: 'media_stream:source_offline',
            sourceClientId: clientId,
            deviceId: route.deviceId,
          });
        }
      }
      mediaRelayRoutes.delete(key);
      continue;
    }
    const hadSub = route.subscribers.delete(clientId);
    const hadRelay = route.relaySubscribers.delete(clientId);
    if (hadSub && route.subscribers.size === 0) {
      sendToClientId(route.sourceClientId, {
        type: 'media_stream:demand',
        deviceId: route.deviceId,
        kind: route.kind,
        active: false,
        relayActive: false,
        subscriberIds: [],
        relaySubscriberIds: [],
      });
      mediaRelayRoutes.delete(key);
    } else if (hadSub || hadRelay) {
      sendToClientId(route.sourceClientId, {
        type: 'media_stream:demand',
        deviceId: route.deviceId,
        kind: route.kind,
        active: route.subscribers.size > 0,
        relayActive: route.relaySubscribers.size > 0,
        subscriberIds: Array.from(route.subscribers),
        relaySubscriberIds: Array.from(route.relaySubscribers),
      });
    }
  }
}

function computeNeedsTranscode(meta: MediaFileMeta): boolean {
  const ext = path.extname(meta.storedName || '').toLowerCase();
  const isUniversalContainer = ext === '.mp4' || ext === '.m4v';
  const isUniversalVideo =
    meta.videoCodec === 'h264' &&
    (meta.pixFmt === 'yuv420p' || meta.pixFmt === 'yuvj420p' || !meta.pixFmt);
  const isUniversalAudio =
    !meta.audioCodec || meta.audioCodec === 'aac' || meta.audioCodec === 'mp3';
  return !(isUniversalContainer && isUniversalVideo && isUniversalAudio);
}

async function probeMediaMeta(mediaId: string): Promise<MediaFileMeta | null> {
  const meta = store.mediaFiles[mediaId];
  if (!meta) return null;
  if (meta.videoCodec !== undefined || !ffmpegAvailable) return meta;
  if (!isVideoExtension(meta.storedName, meta.mimeType)) return meta;

  const existingJob = probeJobs.get(mediaId);
  if (existingJob) return existingJob;

  const job = (async () => {
    const filePath = resolveSafeMediaPath(meta.storedName);
    if (!filePath || !fs.existsSync(filePath)) return meta;

    const { code, stdout } = await runCommandNoShell('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'format=duration:stream=codec_type,codec_name,pix_fmt,width,height',
      '-of',
      'json',
      filePath,
    ]);

    if (code === 0 && stdout) {
      try {
        const parsed = JSON.parse(stdout) as {
          format?: { duration?: string };
          streams?: Array<{
            codec_type?: string;
            codec_name?: string;
            pix_fmt?: string;
            width?: number;
            height?: number;
          }>;
        };
        const vStream = parsed.streams?.find((s) => s.codec_type === 'video');
        const aStream = parsed.streams?.find((s) => s.codec_type === 'audio');
        const dur = Number(parsed.format?.duration);

        if (vStream) {
          meta.videoCodec = vStream.codec_name || 'unknown';
          meta.pixFmt = vStream.pix_fmt || undefined;
          meta.width = vStream.width;
          meta.height = vStream.height;
        }
        if (aStream) {
          meta.audioCodec = aStream.codec_name || undefined;
        }
        if (Number.isFinite(dur) && dur > 0) {
          meta.duration = Math.round(dur * 10) / 10;
        }
        meta.needsTranscode = computeNeedsTranscode(meta);
        writeJsonAtomic(MEDIA_INDEX_FILE, store.mediaFiles);
      } catch {
        // Ignore probe parse failures
      }
    }
    return meta;
  })().finally(() => {
    probeJobs.delete(mediaId);
  });

  probeJobs.set(mediaId, job);
  return job;
}

async function ensureCompatVideo(mediaId: string): Promise<string | null> {
  const meta = await probeMediaMeta(mediaId);
  if (!meta) return null;

  const origPath = resolveSafeMediaPath(meta.storedName);
  if (!origPath || !fs.existsSync(origPath)) return null;

  if (meta.compatStoredName) {
    const existingCompat = resolveSafeCompatPath(meta.compatStoredName);
    if (existingCompat && fs.existsSync(existingCompat)) {
      return existingCompat;
    }
  }

  // If already universal H.264 yuv420p + AAC/MP3 in MP4, no transcode required
  if (meta.videoCodec && meta.needsTranscode === false) {
    return origPath;
  }

  if (!ffmpegAvailable) {
    return origPath;
  }

  const existingJob = compatJobs.get(mediaId);
  if (existingJob) return existingJob;

  const job = (async () => {
    const outName = `${mediaId}.mp4`;
    const outPath = resolveSafeCompatPath(outName);
    if (!outPath) return origPath;
    const tmpPath = `${outPath}.tmp.mp4`;

    const canCopyVideo =
      meta.videoCodec === 'h264' &&
      (meta.pixFmt === 'yuv420p' || meta.pixFmt === 'yuvj420p');

    const args = canCopyVideo
      ? [
          '-y',
          '-i',
          origPath,
          '-c:v',
          'copy',
          '-c:a',
          'aac',
          '-b:a',
          '192k',
          '-ac',
          '2',
          '-movflags',
          '+faststart',
          tmpPath,
        ]
      : [
          '-y',
          '-i',
          origPath,
          '-vf',
          'scale=trunc(iw/2)*2:trunc(ih/2)*2',
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '21',
          '-pix_fmt',
          'yuv420p',
          '-profile:v',
          'high',
          '-level',
          '4.1',
          '-c:a',
          'aac',
          '-b:a',
          '192k',
          '-ac',
          '2',
          '-movflags',
          '+faststart',
          tmpPath,
        ];

    const { code } = await runCommandNoShell('ffmpeg', args);
    if (code === 0 && fs.existsSync(tmpPath)) {
      fs.renameSync(tmpPath, outPath);
      meta.compatStoredName = outName;
      writeJsonAtomic(MEDIA_INDEX_FILE, store.mediaFiles);
      return outPath;
    }

    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup errors
    }
    return origPath;
  })().finally(() => {
    compatJobs.delete(mediaId);
  });

  compatJobs.set(mediaId, job);
  return job;
}

const taskRelayFiles = new Map<string, { filePath: string; mimeType: string; fileName: string }>();

function loadInitialTasks(): DistributedTaskRecord[] {
  const saved = readJsonSafe<DistributedTaskRecord[]>(TASKS_FILE, []);
  if (!Array.isArray(saved)) return [];
  const nowIso = new Date().toISOString();
  return saved.slice(0, 200).map((t) => {
    if (t.status === 'pending' || t.status === 'transferring' || t.status === 'running') {
      return {
        ...t,
        status: 'failed' as DistributedTaskStatus,
        stageMessage: '服务重启导致任务中断',
        error: '服务重启导致任务中断',
        updatedAt: nowIso,
      };
    }
    return t;
  });
}

let distributedTasks: DistributedTaskRecord[] = loadInitialTasks();

function persistTasks(): void {
  if (distributedTasks.length > 200) {
    distributedTasks = distributedTasks.slice(0, 200);
  }
  writeJsonAtomic(TASKS_FILE, distributedTasks);
}

function cleanupTaskRelayFile(taskId: string): void {
  const entry = taskRelayFiles.get(taskId);
  if (entry) {
    try {
      if (fs.existsSync(entry.filePath)) {
        fs.unlinkSync(entry.filePath);
      }
    } catch {
      // Ignore cleanup error
    }
    taskRelayFiles.delete(taskId);
  }
}

function getPeerList() {
  return Array.from(clients.values()).map((c) => ({
    clientId: c.clientId,
    mode: c.mode,
    label: c.label,
    connectedAt: c.connectedAt,
    capabilities: c.capabilities,
    deviceSnapshot: c.deviceSnapshot,
    audioRoute: screenAudioRoutesByClient.get(c.clientId),
    recordingArmed: Boolean(c.recordingArmed),
  }));
}

function findConnByClientId(clientId: string): ClientConn | null {
  for (const c of clients.values()) {
    if (c.clientId === clientId) return c;
  }
  return null;
}

function getNodeActiveTaskCount(clientId: string): number {
  let count = 0;
  for (const t of distributedTasks) {
    if (
      t.assignedNodeId === clientId &&
      (t.status === 'pending' || t.status === 'transferring' || t.status === 'running')
    ) {
      count += 1;
    }
  }
  return count;
}

function selectBestNodeForTask(
  type: DistributedTaskType,
  modelPresetId?: string,
  preferredClientId?: string
): ClientConn | null {
  const online = Array.from(clients.values()).filter((c) => c.ws.readyState === WebSocket.OPEN);
  if (online.length === 0) return null;

  if (preferredClientId && preferredClientId !== 'auto') {
    const exact = online.find((c) => c.clientId === preferredClientId);
    if (exact) return exact;
  }

  if (type === 'align_offline') {
    const targetPreset = (modelPresetId || '').trim();
    const withExactModel = targetPreset
      ? online.filter((c) => c.capabilities?.modelsLoaded?.includes(targetPreset))
      : [];
    const withAnyModel = online.filter(
      (c) => (c.capabilities?.modelsLoaded || []).some((m) => m && m !== 'builtin')
    );
    const pool = withExactModel.length > 0 ? withExactModel : withAnyModel.length > 0 ? withAnyModel : online;
    pool.sort((a, b) => {
      const aCount = getNodeActiveTaskCount(a.clientId);
      const bCount = getNodeActiveTaskCount(b.clientId);
      if (aCount !== bCount) return aCount - bCount;
      // Prefer director over remote/screen when equal
      const rank = (m: AppMode) => (m === 'director' ? 0 : m === 'screen' ? 1 : 2);
      return rank(a.mode) - rank(b.mode);
    });
    return pool[0] || null;
  }

  // transcode_compat: prefer online nodes capable of browser-side transcoding with fewest active tasks
  const transcodePool = online.filter((c) => c.capabilities?.canTranscode !== false);
  const candidates = transcodePool.length > 0 ? transcodePool : [];
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    const aCount = getNodeActiveTaskCount(a.clientId);
    const bCount = getNodeActiveTaskCount(b.clientId);
    if (aCount !== bCount) return aCount - bCount;
    const rank = (m: AppMode) => (m === 'director' ? 0 : m === 'screen' ? 1 : 2);
    return rank(a.mode) - rank(b.mode);
  });
  return candidates[0] || null;
}

function createDistributedTask(params: {
  id?: string;
  type: DistributedTaskType;
  title: string;
  initiatorClientId: string;
  initiatorLabel: string;
  assignedNodeId?: string | null;
  transport?: DistributedTaskTransport;
  payload: DistributedTaskRecord['payload'];
}): DistributedTaskRecord {
  const existingId = params.id && sanitizeMediaId(params.id) ? params.id : '';
  if (existingId) {
    const found = distributedTasks.find((t) => t.id === existingId);
    if (found) return found;
  }

  const taskId = existingId || `tsk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const nowIso = new Date().toISOString();
  const preferredId =
    params.assignedNodeId && params.assignedNodeId !== 'auto'
      ? params.assignedNodeId
      : undefined;
  const chosenNode = selectBestNodeForTask(params.type, params.payload.modelPresetId, preferredId);

  const task: DistributedTaskRecord = {
    id: taskId,
    type: params.type,
    title: String(params.title || (params.type === 'align_offline' ? '原唱对齐' : '格式转换')).slice(0, 120),
    initiatorClientId: params.initiatorClientId,
    initiatorLabel: params.initiatorLabel || '未知终端',
    assignedNodeId: chosenNode ? chosenNode.clientId : null,
    assignedNodeLabel: chosenNode ? chosenNode.label : null,
    status: 'pending',
    progress: 0,
    stageMessage: chosenNode ? `已派发至 ${chosenNode.label}` : '等待可用节点接单',
    transport:
      params.transport ||
      (chosenNode && chosenNode.clientId === params.initiatorClientId ? 'local' : 'webrtc'),
    createdAt: nowIso,
    updatedAt: nowIso,
    payload: params.payload || {},
  };

  distributedTasks.unshift(task);
  persistTasks();
  broadcast({ type: 'task:created', task });
  return task;
}

function sanitizeCapabilities(
  raw: unknown,
  fallback: { clientId: string; label: string; mode: AppMode }
): NodeComputeCapability {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const modelsLoaded = Array.isArray(obj.modelsLoaded)
    ? Array.from(
        new Set(
          obj.modelsLoaded
            .filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
            .map((m) => m.trim().slice(0, 64))
        )
      )
    : [];
  return {
    clientId: fallback.clientId,
    label: typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim().slice(0, 48) : fallback.label,
    mode: fallback.mode,
    modelsLoaded,
    canTranscode: obj.canTranscode !== false,
    activeTasks: typeof obj.activeTasks === 'number' && Number.isFinite(obj.activeTasks)
      ? Math.max(0, Math.round(obj.activeTasks))
      : getNodeActiveTaskCount(fallback.clientId),
    cpuScore: typeof obj.cpuScore === 'number' && Number.isFinite(obj.cpuScore) ? obj.cpuScore : undefined,
  };
}

function sendWs(ws: WebSocket, payload: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcast(payload: unknown, excludeClientId?: string): void {
  const text = JSON.stringify(payload);
  for (const conn of clients.values()) {
    if (excludeClientId && conn.clientId === excludeClientId) continue;
    if (conn.ws.readyState === WebSocket.OPEN) {
      conn.ws.send(text);
    }
  }
}

function broadcastToMode(targetMode: AppMode, payload: unknown): void {
  const text = JSON.stringify(payload);
  for (const conn of clients.values()) {
    if (conn.mode === targetMode && conn.ws.readyState === WebSocket.OPEN) {
      conn.ws.send(text);
    }
  }
}

function sanitizeStandby(input: Partial<StandbyConfig>): StandbyConfig {
  const validHex = (val: unknown, fallback: string) =>
    typeof val === 'string' && /^#[0-9a-fA-F]{6}$/.test(val.trim())
      ? val.trim()
      : fallback;

  const validStyle = (val: unknown): StandbyConfig['clockStyle'] =>
    val === 'minimal' || val === 'dual' ? val : 'modern';

  return {
    bgColor: validHex(input.bgColor, store.standbyConfig.bgColor),
    textColor: validHex(input.textColor, store.standbyConfig.textColor),
    clockStyle:
      input.clockStyle !== undefined
        ? validStyle(input.clockStyle)
        : store.standbyConfig.clockStyle,
    showSeconds:
      typeof input.showSeconds === 'boolean'
        ? input.showSeconds
        : store.standbyConfig.showSeconds,
    showDate:
      typeof input.showDate === 'boolean'
        ? input.showDate
        : store.standbyConfig.showDate,
    promptText:
      typeof input.promptText === 'string'
        ? input.promptText.slice(0, 120)
        : store.standbyConfig.promptText,
  };
}

function applyLivePatch(
  patch: Partial<LiveControlState>,
  sourceMode: AppMode
): LiveControlState {
  const next: LiveControlState = {
    ...store.liveState,
    updatedBy: sourceMode,
    updatedAt: new Date().toISOString(),
    revision: store.liveState.revision + 1,
  };

  if (patch.status === 'standby' || patch.status === 'playing' || patch.status === 'paused') {
    next.status = patch.status;
  }
  if (patch.projectId === null || typeof patch.projectId === 'string') {
    next.projectId = patch.projectId;
  }
  if (typeof patch.cueIndex === 'number' && Number.isFinite(patch.cueIndex)) {
    next.cueIndex = Math.max(0, Math.floor(patch.cueIndex));
  }
  if (patch.cueId === null || typeof patch.cueId === 'string') {
    next.cueId = patch.cueId;
  }
  if (typeof patch.masterVolume === 'number' && Number.isFinite(patch.masterVolume)) {
    next.masterVolume = Math.max(0, Math.min(100, Math.round(patch.masterVolume)));
  }
  if (typeof patch.muted === 'boolean') {
    next.muted = patch.muted;
  }
  if (typeof patch.brightness === 'number' && Number.isFinite(patch.brightness)) {
    next.brightness = Math.max(20, Math.min(150, Math.round(patch.brightness)));
  }
  if (
    patch.fitModeOverride === 'auto' ||
    patch.fitModeOverride === 'contain' ||
    patch.fitModeOverride === 'cover'
  ) {
    next.fitModeOverride = patch.fitModeOverride;
  }
  if (typeof patch.blackout === 'boolean') {
    next.blackout = patch.blackout;
  }
  if (typeof patch.fallbackActive === 'boolean') {
    next.fallbackActive = patch.fallbackActive;
  }
  if (typeof patch.seekTime === 'number' && Number.isFinite(patch.seekTime)) {
    next.seekTime = Math.max(0, patch.seekTime);
  }
  if (typeof patch.seekSeq === 'number' && Number.isFinite(patch.seekSeq)) {
    next.seekSeq = patch.seekSeq;
  }

  store.liveState = next;
  store.revisions.live += 1;
  writeJsonAtomic(LIVE_FILE, next);
  return next;
}

const loadedUpdateConfig = readJsonSafe<Partial<UpdateConfig>>(UPDATE_CONFIG_FILE, {});
const LEGACY_PLACEHOLDER_URL =
  'https://raw.githubusercontent.com/xinyitong/releases/main/version.json';
if (loadedUpdateConfig.checkUrl === LEGACY_PLACEHOLDER_URL) {
  loadedUpdateConfig.checkUrl = '';
}

const updateConfig: UpdateConfig = {
  ...DEFAULT_UPDATE_CONFIG,
  ...loadedUpdateConfig,
};

function emitUpdateProgress(next: UpdateProgress): void {
  updateProgress = {
    ...next,
    progress: Math.max(0, Math.min(100, Math.round(next.progress))),
    updatedAt: new Date().toISOString(),
  };
  broadcast({
    type: 'update:progress',
    updateProgress,
  });
}

function compareSemver(v1: string, v2: string): number {
  const parse = (v: string) =>
    v
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((n) => parseInt(n, 10) || 0);
  const p1 = parse(v1);
  const p2 = parse(v2);
  for (let i = 0; i < Math.max(p1.length, p2.length); i++) {
    const n1 = p1[i] ?? 0;
    const n2 = p2[i] ?? 0;
    if (n1 > n2) return 1;
    if (n1 < n2) return -1;
  }
  return 0;
}

function isBlockedHostOrIp(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === 'metadata.google.internal'
  ) {
    return true;
  }
  if (/^127\./.test(host)) return true;
  if (/^169\.254\./.test(host)) return true;
  if (/^fe80:/i.test(host) || /^fd00:ec2::254$/i.test(host)) return true;
  return false;
}

function validateRemoteHttpUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('地址格式无效，请输入完整的 http:// 或 https:// 地址');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持 http 或 https 协议地址');
  }
  if (!parsed.hostname || isBlockedHostOrIp(parsed.hostname)) {
    throw new Error('处于安全限制，禁止访问本机回环或云元数据地址');
  }
  return parsed;
}

function sanitizeBackupFileName(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || path.basename(trimmed) !== trimmed) return null;
  if (!/^[a-zA-Z0-9._-]{5,128}\.zip$/.test(trimmed)) return null;
  return trimmed;
}

function listBackups(): BackupMeta[] {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  const files = fs.readdirSync(BACKUP_DIR);
  return files
    .filter((f) => f.endsWith('.zip'))
    .map((f) => {
      const fullPath = path.join(BACKUP_DIR, f);
      const stat = fs.statSync(fullPath);
      const match = f.match(/^backup-v([^-]+)-(\d+)\.zip$/);
      return {
        id: f,
        fileName: f,
        sizeBytes: stat.size,
        createdAt: match
          ? new Date(parseInt(match[2], 10)).toISOString()
          : stat.mtime.toISOString(),
        versionTag: match ? match[1] : 'unknown',
      };
    })
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

async function createCodeBackup(versionTag = SERVER_VERSION): Promise<BackupMeta> {
  const zip = new JSZip();
  const timestamp = Date.now();
  const safeTag = versionTag.replace(/[^a-zA-Z0-9._-]/g, '_');
  const backupName = `backup-v${safeTag}-${timestamp}.zip`;
  const backupPath = path.join(BACKUP_DIR, backupName);

  const filesToInclude = [
    'package.json',
    'package-lock.json',
    'version.json',
    'metadata.json',
    'server.ts',
    'blePeripheral.ts',
    'tsconfig.json',
    'vite.config.ts',
    'index.html',
  ];

  for (const f of filesToInclude) {
    const full = path.resolve(process.cwd(), f);
    if (fs.existsSync(full)) {
      zip.file(f, fs.readFileSync(full));
    }
  }

  function addDirToZip(baseDir: string, zipFolder: JSZip) {
    if (!fs.existsSync(baseDir)) return;
    const entries = fs.readdirSync(baseDir, { withFileTypes: true });
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name === '.git' || e.name === 'server-data') {
        continue;
      }
      const full = path.join(baseDir, e.name);
      if (e.isDirectory()) {
        addDirToZip(full, zipFolder.folder(e.name)!);
      } else if (e.isFile()) {
        zipFolder.file(e.name, fs.readFileSync(full));
      }
    }
  }

  for (const dirName of ['src', 'public', 'dist']) {
    const dirPath = path.resolve(process.cwd(), dirName);
    if (fs.existsSync(dirPath)) {
      addDirToZip(dirPath, zip.folder(dirName)!);
    }
  }

  const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  fs.writeFileSync(backupPath, buf);

  return {
    id: backupName,
    fileName: backupName,
    sizeBytes: buf.length,
    createdAt: new Date().toISOString(),
    versionTag,
  };
}

function getNpmCommand(): string {
  return process.platform === 'win32' ? 'npm.cmd' : 'npm';
}

function runNpmStep(
  args: string[],
  timeoutMs: number
): Promise<{ ok: boolean; errorOutput: string }> {
  return new Promise((resolve) => {
    try {
      const child = spawn(getNpmCommand(), args, {
        cwd: process.cwd(),
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stderr = '';
      let stdout = '';
      const timer = setTimeout(() => {
        try {
          child.kill('SIGTERM');
        } catch {
          // Ignore
        }
        resolve({ ok: false, errorOutput: '命令执行超时' });
      }, timeoutMs);

      child.stdout?.on('data', (chunk: Buffer) => {
        stdout = (stdout + chunk.toString('utf8')).slice(-2000);
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr = (stderr + chunk.toString('utf8')).slice(-2000);
      });
      child.on('error', (err) => {
        clearTimeout(timer);
        resolve({ ok: false, errorOutput: err.message });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({
          ok: code === 0,
          errorOutput: (stderr || stdout).trim(),
        });
      });
    } catch (err) {
      resolve({
        ok: false,
        errorOutput: err instanceof Error ? err.message : '启动构建进程失败',
      });
    }
  });
}

function readPackageDepsSnapshot(): string {
  const pkg = readJsonSafe<{
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  }>(path.resolve(process.cwd(), 'package.json'), {});
  return JSON.stringify({
    dependencies: pkg.dependencies || {},
    devDependencies: pkg.devDependencies || {},
  });
}

function detectZipRootPrefix(entryPaths: string[]): string {
  const normalized = entryPaths
    .map((p) => p.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, ''))
    .filter((p) => p && !p.startsWith('__MACOSX/') && path.basename(p) !== '.DS_Store');

  if (normalized.length === 0) return '';

  const firstSegments = new Set(normalized.map((p) => p.split('/')[0]).filter(Boolean));
  if (firstSegments.size !== 1) return '';

  const rootCandidate = Array.from(firstSegments)[0];
  const prefix = `${rootCandidate}/`;
  const allUnderRoot = normalized.every((p) => p === rootCandidate || p.startsWith(prefix));
  if (!allUnderRoot) return '';

  const coreMarkers = new Set([
    `${prefix}package.json`,
    `${prefix}server.ts`,
    `${prefix}version.json`,
    `${prefix}index.html`,
  ]);
  const hasCoreMarker = normalized.some(
    (p) =>
      coreMarkers.has(p) ||
      p.startsWith(`${prefix}src/`) ||
      p.startsWith(`${prefix}dist/`)
  );

  return hasCoreMarker ? prefix : '';
}

async function applyZipPayload(
  buf: Buffer,
  options?: { createBackup?: boolean; targetVersion?: string }
): Promise<{ backup: BackupMeta | null; newVersion: string }> {
  if (buf.length < 22 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
    throw new Error('文件不是有效的 ZIP 压缩包');
  }

  const zip = await JSZip.loadAsync(buf);
  const allKeys = Object.keys(zip.files);
  const stripPrefix = detectZipRootPrefix(allKeys);

  const fileEntries: Array<{ relPath: string; file: JSZip.JSZipObject }> = [];
  for (const [rawKey, file] of Object.entries(zip.files)) {
    if (file.dir) continue;
    const cleanKey = rawKey.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '');
    if (!cleanKey || cleanKey.startsWith('__MACOSX/') || path.basename(cleanKey) === '.DS_Store') {
      continue;
    }
    const relPath =
      stripPrefix && cleanKey.startsWith(stripPrefix)
        ? cleanKey.slice(stripPrefix.length)
        : cleanKey;
    if (!relPath) continue;
    fileEntries.push({ relPath, file });
  }

  if (fileEntries.length === 0) {
    throw new Error('升级包为空');
  }

  const hasAppContent = fileEntries.some(
    ({ relPath }) =>
      relPath === 'package.json' ||
      relPath === 'server.ts' ||
      relPath === 'version.json' ||
      relPath === 'index.html' ||
      relPath.startsWith('src/') ||
      relPath.startsWith('dist/')
  );
  if (!hasAppContent) {
    throw new Error('升级包结构异常：未检测到新艺通程序文件');
  }

  // Validate all entry paths BEFORE writing any file
  const cwd = process.cwd();
  for (const { relPath } of fileEntries) {
    const target = path.resolve(cwd, relPath);
    if (!target.startsWith(cwd + path.sep)) {
      throw new Error(`非法路径穿透尝试: ${relPath}`);
    }
  }

  // 1. Create a safety backup of current codebase
  let backup: BackupMeta | null = null;
  if (options?.createBackup !== false) {
    emitUpdateProgress({
      status: 'backing_up',
      progress: 48,
      message: `正在备份当前版本 v${SERVER_VERSION}...`,
      targetVersion: options?.targetVersion,
    });
    backup = await createCodeBackup(SERVER_VERSION);
  }

  const prevDepsSnapshot = readPackageDepsSnapshot();

  // 2. Extract files with progress feedback
  let extracted = 0;
  let touchedFrontendSource = false;
  let zipIncludedDist = false;

  for (const { relPath, file } of fileEntries) {
    const target = path.resolve(cwd, relPath);

    // Protect runtime data, dependencies, and git metadata
    if (
      target.startsWith(DATA_DIR + path.sep) ||
      target === DATA_DIR ||
      relPath === 'node_modules' ||
      relPath.startsWith('node_modules/') ||
      relPath === '.git' ||
      relPath.startsWith('.git/')
    ) {
      continue;
    }

    if (
      relPath.startsWith('src/') ||
      relPath === 'index.html' ||
      relPath === 'vite.config.ts' ||
      relPath === 'tsconfig.json'
    ) {
      touchedFrontendSource = true;
    }
    if (relPath === 'dist/index.html') {
      zipIncludedDist = true;
    }

    fs.mkdirSync(path.dirname(target), { recursive: true });
    const content = await file.async('nodebuffer');
    fs.writeFileSync(target, content);

    extracted += 1;
    if (extracted === fileEntries.length || extracted % 8 === 0) {
      const pct = 55 + Math.round((extracted / fileEntries.length) * 17);
      emitUpdateProgress({
        status: 'extracting',
        progress: pct,
        message: `正在校验并解压文件 (${extracted}/${fileEntries.length})...`,
        targetVersion: options?.targetVersion,
      });
    }
  }

  // 3. Install dependencies if package.json dependencies changed
  const nextDepsSnapshot = readPackageDepsSnapshot();
  const nodeModulesExists = fs.existsSync(path.resolve(cwd, 'node_modules'));
  if (prevDepsSnapshot !== nextDepsSnapshot || !nodeModulesExists) {
    emitUpdateProgress({
      status: 'installing',
      progress: 75,
      message: '检测到依赖变化，正在安装运行依赖...',
      targetVersion: options?.targetVersion,
    });
    const npmRes = await runNpmStep(['install', '--no-audit', '--no-fund'], 180000);
    if (!npmRes.ok) {
      throw new Error(`安装依赖失败: ${npmRes.errorOutput || '请检查网络连接或恢复备份'}`);
    }
  }

  // 4. Rebuild production static bundle if source changed without prebuilt dist/
  const hasDistOnDisk = fs.existsSync(path.resolve(cwd, 'dist'));
  if (touchedFrontendSource && !zipIncludedDist && (IS_PROD_MODE || hasDistOnDisk)) {
    emitUpdateProgress({
      status: 'building',
      progress: 86,
      message: '正在编译新版前端资源...',
      targetVersion: options?.targetVersion,
    });
    const buildRes = await runNpmStep(['run', 'build'], 180000);
    if (!buildRes.ok) {
      throw new Error(`编译前端失败: ${buildRes.errorOutput || '构建异常，请恢复备份'}`);
    }
  }

  const newVersion = readCurrentVersion();
  return { backup, newVersion };
}

async function resolveGithubOrRemoteManifest(
  targetUrl: string
): Promise<{
  version: string;
  notes: string;
  downloadUrl: string;
  directPackage?: boolean;
}> {
  const parsed = validateRemoteHttpUrl(targetUrl);

  // Direct .zip link
  if (parsed.pathname.toLowerCase().endsWith('.zip')) {
    const nameMatch = path.basename(parsed.pathname).match(/v?(\d+\.\d+\.\d+)/i);
    return {
      version: nameMatch ? nameMatch[1] : SERVER_VERSION,
      notes: '直链更新包，可直接安装并自动备份当前版本。',
      downloadUrl: parsed.toString(),
      directPackage: true,
    };
  }

  // Convert GitHub repository/release/blob URLs into API release or raw manifest URLs
  let fetchUrl = parsed.toString();
  let githubRepoSlug: string | null = null;
  const hostLower = parsed.hostname.toLowerCase();
  if (hostLower === 'github.com') {
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length >= 2) {
      githubRepoSlug = `${parts[0]}/${parts[1].replace(/\.git$/i, '')}`;
      if (
        parts.length === 2 ||
        (parts.length === 3 && parts[2] === 'releases') ||
        (parts.length === 4 && parts[2] === 'releases' && parts[3] === 'latest')
      ) {
        fetchUrl = `https://api.github.com/repos/${githubRepoSlug}/releases/latest`;
      } else if (parts.length >= 5 && parts[2] === 'releases' && parts[3] === 'tag') {
        fetchUrl = `https://api.github.com/repos/${githubRepoSlug}/releases/tags/${encodeURIComponent(parts[4])}`;
      } else if (parts.length >= 5 && parts[2] === 'blob') {
        const branch = parts[3];
        const filePath = parts.slice(4).join('/');
        fetchUrl = `https://raw.githubusercontent.com/${githubRepoSlug}/${branch}/${filePath}`;
      }
    }
  } else if (hostLower === 'raw.githubusercontent.com') {
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length >= 2) {
      githubRepoSlug = `${parts[0]}/${parts[1]}`;
    }
  }

  const pickReleaseZipAsset = (assets: unknown): { url: string; name: string } | null => {
    if (!Array.isArray(assets)) return null;
    const typed = assets as Array<{ browser_download_url?: string; name?: string }>;
    const preferred = typed.find(
      (a) =>
        a.name &&
        a.name.toLowerCase().endsWith('.zip') &&
        (a.name.toLowerCase().includes('update') || a.name.toLowerCase().startsWith('xinyitong'))
    );
    if (preferred?.browser_download_url) {
      return { url: preferred.browser_download_url, name: preferred.name || '' };
    }
    const fallback = typed.find((a) => a.name?.toLowerCase().endsWith('.zip'));
    if (fallback?.browser_download_url) {
      return { url: fallback.browser_download_url, name: fallback.name || '' };
    }
    return null;
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const resp = await fetch(fetchUrl, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json, application/vnd.github+json, */*',
        'User-Agent': 'Xinyitong-Updater/1.0',
      },
    });
    clearTimeout(timer);

    // If GitHub repo has no releases yet, fall back to default branch archive ZIP
    if (resp.status === 404 && githubRepoSlug) {
      const repoResp = await fetch(`https://api.github.com/repos/${githubRepoSlug}`, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'Xinyitong-Updater/1.0',
        },
      });
      if (repoResp.ok) {
        const repoData = (await repoResp.json()) as { default_branch?: string };
        const branch = repoData.default_branch || 'main';
        return {
          version: SERVER_VERSION,
          notes: `已关联仓库 ${githubRepoSlug} (${branch} 分支源码包)`,
          downloadUrl: `https://codeload.github.com/${githubRepoSlug}/zip/refs/heads/${branch}`,
          directPackage: true,
        };
      }
    }

    if (!resp.ok) {
      throw new Error(`更新源响应错误: HTTP ${resp.status}`);
    }

    const contentType = (resp.headers.get('content-type') || '').toLowerCase();
    if (
      contentType.includes('application/zip') ||
      contentType.includes('application/x-zip') ||
      contentType.includes('application/octet-stream')
    ) {
      return {
        version: SERVER_VERSION,
        notes: '直链更新包，可直接安装并自动备份当前版本。',
        downloadUrl: fetchUrl,
        directPackage: true,
      };
    }

    const rawJson = (await resp.json()) as unknown;
    const item = Array.isArray(rawJson)
      ? ((rawJson.find(
          (entry: Record<string, unknown>) => entry && entry.draft !== true
        ) || rawJson[0] || {}) as Record<string, unknown>)
      : ((rawJson || {}) as Record<string, unknown>);

    const matchedZipAsset = pickReleaseZipAsset(item.assets);

    const candidateStrings = [
      typeof item.version === 'string' ? item.version : '',
      typeof item.latestVersion === 'string' ? item.latestVersion : '',
      typeof item.tag_name === 'string' ? item.tag_name : '',
      typeof item.name === 'string' ? item.name : '',
      matchedZipAsset?.name || '',
    ];
    let latest = SERVER_VERSION;
    for (const candidate of candidateStrings) {
      const cleaned = candidate.trim();
      if (!cleaned) continue;
      const semverMatch = cleaned.match(/v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/i);
      if (semverMatch) {
        latest = semverMatch[1];
        break;
      }
    }

    const notes =
      (typeof item.releaseNotes === 'string' && item.releaseNotes) ||
      (typeof item.body === 'string' && item.body) ||
      '常规优化与稳定性提升';

    let dlUrl = typeof item.downloadUrl === 'string' ? item.downloadUrl.trim() : '';
    if (!dlUrl && matchedZipAsset) {
      dlUrl = matchedZipAsset.url;
    }
    if (!dlUrl && typeof item.zipball_url === 'string') {
      dlUrl = item.zipball_url;
    }

    // If a GitHub raw version.json didn't specify downloadUrl, inspect the repo's latest release
    if (!dlUrl && githubRepoSlug && hostLower === 'raw.githubusercontent.com') {
      try {
        const relResp = await fetch(
          `https://api.github.com/repos/${githubRepoSlug}/releases/latest`,
          {
            headers: {
              Accept: 'application/vnd.github+json',
              'User-Agent': 'Xinyitong-Updater/1.0',
            },
          }
        );
        if (relResp.ok) {
          const relData = (await relResp.json()) as Record<string, unknown>;
          const relAsset = pickReleaseZipAsset(relData.assets);
          if (relAsset?.url) {
            dlUrl = relAsset.url;
          } else if (typeof relData.zipball_url === 'string') {
            dlUrl = relData.zipball_url;
          }
        }
      } catch {
        // Ignore fallback lookup failure
      }
    }

    if (dlUrl) {
      dlUrl = new URL(dlUrl, fetchUrl).toString();
    }

    return { version: latest, notes, downloadUrl: dlUrl };
  } catch (err) {
    clearTimeout(timer);
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('连接更新源超时，请检查网络或代理');
    }
    throw err;
  }
}

async function checkRemoteUpdate(customUrl?: string): Promise<{
  hasUpdate: boolean;
  directPackage?: boolean;
  currentVersion: string;
  latestVersion: string;
  releaseNotes: string;
  downloadUrl: string;
}> {
  const targetUrl = (customUrl ?? updateConfig.checkUrl ?? '').trim();
  if (!targetUrl) {
    throw new Error('未配置更新源地址，请填写 version.json、GitHub 仓库或升级包直链');
  }

  emitUpdateProgress({ status: 'checking', progress: 15, message: '正在连接更新源...' });

  try {
    const resolved = await resolveGithubOrRemoteManifest(targetUrl);
    const hasNewerSemver = compareSemver(resolved.version, SERVER_VERSION) > 0;
    const hasUpdate = Boolean(resolved.directPackage || hasNewerSemver);

    updateConfig.lastCheckedAt = new Date().toISOString();
    updateConfig.latestVersion = resolved.version;
    updateConfig.releaseNotes = resolved.notes;
    updateConfig.downloadUrl = resolved.downloadUrl;
    writeJsonAtomic(UPDATE_CONFIG_FILE, updateConfig);

    emitUpdateProgress({
      status: 'idle',
      progress: 0,
      message: resolved.directPackage
        ? '已就绪，可安装直链升级包'
        : hasUpdate
          ? `发现新版本 v${resolved.version}`
          : '已是最新版本',
    });

    return {
      hasUpdate,
      directPackage: resolved.directPackage,
      currentVersion: SERVER_VERSION,
      latestVersion: resolved.version,
      releaseNotes: resolved.notes,
      downloadUrl: resolved.downloadUrl,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : '检查更新失败';
    emitUpdateProgress({ status: 'error', progress: 0, message: msg, error: msg });
    throw new Error(msg);
  }
}

async function downloadZipWithProgress(
  downloadUrl: string,
  targetVersion?: string
): Promise<Buffer> {
  const validated = validateRemoteHttpUrl(downloadUrl);
  const MAX_DOWNLOAD_BYTES = 250 * 1024 * 1024;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 180000);

  try {
    emitUpdateProgress({
      status: 'downloading',
      progress: 5,
      message: '正在连接下载服务器...',
      downloadedBytes: 0,
      totalBytes: 0,
      targetVersion,
    });

    const resp = await fetch(validated.toString(), {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Xinyitong-Updater/1.0',
        Accept: 'application/zip, application/octet-stream, */*',
      },
    });

    if (!resp.ok) {
      throw new Error(`下载更新包失败: HTTP ${resp.status}`);
    }

    const totalBytes = Number(resp.headers.get('content-length') || 0);
    if (totalBytes > MAX_DOWNLOAD_BYTES) {
      throw new Error('升级包超过 250MB 大小限制');
    }

    if (!resp.body) {
      const arrayBuf = await resp.arrayBuffer();
      const buf = Buffer.from(arrayBuf);
      emitUpdateProgress({
        status: 'downloading',
        progress: 45,
        message: `下载完成 (${(buf.length / (1024 * 1024)).toFixed(1)} MB)`,
        downloadedBytes: buf.length,
        totalBytes: buf.length,
        targetVersion,
      });
      return buf;
    }

    const reader = resp.body.getReader();
    const chunks: Buffer[] = [];
    let downloadedBytes = 0;
    let lastEmitAt = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.length === 0) continue;

      downloadedBytes += value.length;
      if (downloadedBytes > MAX_DOWNLOAD_BYTES) {
        await reader.cancel();
        throw new Error('升级包超过 250MB 大小限制');
      }
      chunks.push(Buffer.from(value));

      const now = Date.now();
      if (now - lastEmitAt >= 150) {
        lastEmitAt = now;
        const pct =
          totalBytes > 0
            ? 5 + Math.round((downloadedBytes / totalBytes) * 40)
            : Math.min(42, 8 + Math.round(downloadedBytes / (512 * 1024)));
        const dlMb = (downloadedBytes / (1024 * 1024)).toFixed(1);
        const totalMb = totalBytes > 0 ? ` / ${(totalBytes / (1024 * 1024)).toFixed(1)} MB` : ' MB';
        emitUpdateProgress({
          status: 'downloading',
          progress: pct,
          message: `正在下载更新包 (${dlMb}${totalMb})...`,
          downloadedBytes,
          totalBytes: totalBytes || undefined,
          targetVersion,
        });
      }
    }

    const fullBuf = Buffer.concat(chunks);
    emitUpdateProgress({
      status: 'downloading',
      progress: 45,
      message: `下载完成 (${(fullBuf.length / (1024 * 1024)).toFixed(1)} MB)`,
      downloadedBytes: fullBuf.length,
      totalBytes: fullBuf.length,
      targetVersion,
    });
    return fullBuf;
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('下载更新包超时，请检查网络状况后重试');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function startServer() {
  const app = express();
  const server = http.createServer(app);

  // Allow cross-origin requests from standalone desktop Tauri clients or custom hosts
  app.use((req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    } else {
      res.setHeader('Access-Control-Allow-Origin', '*');
    }
    res.setHeader(
      'Access-Control-Allow-Methods',
      'GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS'
    );
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Range, X-Media-Id, X-Bundle-Id, X-File-Name, X-Client-Id, X-Model-Purpose, X-Upload-Id, X-Offset, X-Task-Id, X-Service-Name, X-Service-Slug, X-Service-Mode, X-Service-Port, X-Enable-Hooks, X-Duration-Sec, X-Mime-Type, X-Recording-Id'
    );
    res.setHeader(
      'Access-Control-Expose-Headers',
      'Content-Length, Content-Range, Accept-Ranges'
    );
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // Health & Latency Endpoint
  app.get('/api/health', (_req: Request, res: Response) => {
    const peers = getPeerList();
    res.json({
      ok: true,
      app: '新艺通',
      time: new Date().toISOString(),
      peersCount: peers.length,
      directorsCount: peers.filter((p) => p.mode === 'director').length,
      screensCount: peers.filter((p) => p.mode === 'screen').length,
      remotesCount: peers.filter((p) => p.mode === 'remote').length,
      bluetoothConnected: Boolean(btBridgeStream),
    });
  });

  // WebRTC ICE Server Configuration Endpoint
  app.get('/api/rtc/config', (_req: Request, res: Response) => {
    let iceServers: Array<{ urls: string | string[]; username?: string; credential?: string }> = [
      { urls: 'stun:stun.l.google.com:19302' },
    ];
    const rawEnv = process.env.RTC_ICE_SERVERS_JSON;
    if (rawEnv) {
      try {
        const parsed = JSON.parse(rawEnv);
        if (Array.isArray(parsed)) {
          iceServers = parsed;
        }
      } catch {
        // Fallback to default STUN config
      }
    }
    res.json({ iceServers });
  });

  // Server Bluetooth RFCOMM / Serial Port Bridge
  let btBridgePortPath: string | null = null;
  let btBridgeStream: fs.ReadStream | null = null;
  let btBridgeWriteFd: number | null = null;
  let btWinSerialProc: ChildProcess | null = null;
  let btBridgeRxBuffer = '';
  let btBridgeError: string | null = null;
  const serverBtSeenIds = new Set<string>();

  function listCandidateBluetoothPorts(): string[] {
    if (process.platform === 'win32') {
      try {
        const res = spawnSync(
          'reg',
          ['query', 'HKLM\\HARDWARE\\DEVICEMAP\\SERIALCOMM'],
          { encoding: 'utf8', timeout: 1500 }
        );
        if (res.status === 0 && res.stdout) {
          const found = new Set<string>();
          for (const line of res.stdout.split(/\r?\n/)) {
            const match = line.match(/\b(COM\d{1,3})\b/i);
            if (match) {
              found.add(match[1].toUpperCase());
            }
          }
          return Array.from(found).sort(
            (a, b) => Number.parseInt(a.slice(3), 10) - Number.parseInt(b.slice(3), 10)
          );
        }
      } catch {
        // Ignore registry query failure
      }
      return [];
    }
    try {
      const entries = fs.readdirSync('/dev');
      if (process.platform === 'darwin') {
        const audioPattern =
          /incoming-port|airpod|headphone|headset|earphone|earbud|speaker|buds|beats|sony|wh-|wf-|bose|jbl|audio/i;
        return entries
          .filter(
            (name) =>
              name.startsWith('cu.') &&
              name !== 'cu.debug-console' &&
              name !== 'cu.wlan-debug' &&
              !audioPattern.test(name)
          )
          .sort((a, b) => {
            const aBt = /bluetooth|serial|usb|slab|wch/i.test(a) ? 0 : 1;
            const bBt = /bluetooth|serial|usb|slab|wch/i.test(b) ? 0 : 1;
            return aBt - bBt || a.localeCompare(b);
          })
          .map((name) => `/dev/${name}`);
      }
      return entries
        .filter(
          (name) =>
            /^rfcomm\d+$/i.test(name) ||
            /^ttyUSB\d+$/i.test(name) ||
            /^ttyACM\d+$/i.test(name)
        )
        .map((name) => `/dev/${name}`);
    } catch {
      return [];
    }
  }

  function isAllowedBluetoothPortPath(portPath: string): boolean {
    const trimmed = portPath.trim();
    return (
      /^\/dev\/(rfcomm\d+|cu\.[A-Za-z0-9._-]+|tty\.[A-Za-z0-9._-]+|ttyUSB\d+|ttyACM\d+)$/.test(
        trimmed
      ) || /^(\\\\.\\)?COM\d{1,3}$/i.test(trimmed)
    );
  }

  function buildServerBtStateSyncPayload() {
    return {
      liveState: store.liveState,
      standbyConfig: store.standbyConfig,
      projects: store.projects.slice(0, 12).map((rawProj) => {
        const p = (rawProj && typeof rawProj === 'object'
          ? rawProj
          : {}) as Record<string, unknown>;
        return {
          ...p,
          items: Array.isArray(p.items)
            ? p.items.slice(0, 120).map((rawItem) => {
                const it = (rawItem && typeof rawItem === 'object'
                  ? rawItem
                  : {}) as Record<string, unknown>;
                return {
                  ...it,
                  thumbnailDataUrl: undefined,
                  htmlContent: undefined,
                };
              })
            : [],
        };
      }),
    };
  }

  const blePeripheral = new HostBlePeripheralBridge({
    onPacket: (pkt) => {
      handleServerBtPacket(pkt);
    },
    onClientSubscribed: () => {
      sendServerBtFrame('bt:state_sync', buildServerBtStateSyncPayload());
    },
  });

  function hasActiveServerBtTransport(): boolean {
    return btBridgeWriteFd !== null || btWinSerialProc !== null || blePeripheral.isActive();
  }

  function sendServerBtFrame(type: string, payload: unknown): void {
    if (!hasActiveServerBtTransport()) return;
    const msgId = `srv_bt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    serverBtSeenIds.add(msgId);
    const line = `${JSON.stringify({
      v: 1,
      msgId,
      originId: 'server_bridge',
      type,
      payload,
    })}\n`;
    if (btBridgeWriteFd !== null) {
      try {
        const buf = Buffer.from(line, 'utf8');
        fs.write(btBridgeWriteFd, buf, 0, buf.length, null, () => {});
      } catch {
        // Ignore write error; stream close handles cleanup
      }
    }
    if (btWinSerialProc && btWinSerialProc.stdin?.writable) {
      try {
        const b64 = Buffer.from(line, 'utf8').toString('base64');
        btWinSerialProc.stdin.write(`TX:${b64}\n`);
      } catch {
        // Ignore write error
      }
    }
    if (blePeripheral.isActive()) {
      blePeripheral.sendLine(line);
    }
  }

  function closeServerBtBridge(reason: string | null = null): void {
    if (btBridgeStream) {
      try {
        btBridgeStream.destroy();
      } catch {
        // Ignore
      }
      btBridgeStream = null;
    }
    if (btBridgeWriteFd !== null) {
      try {
        fs.closeSync(btBridgeWriteFd);
      } catch {
        // Ignore
      }
      btBridgeWriteFd = null;
    }
    if (btWinSerialProc) {
      const proc = btWinSerialProc;
      btWinSerialProc = null;
      try {
        if (proc.stdin?.writable) proc.stdin.write('STOP\n');
      } catch {
        // Ignore
      }
      try {
        proc.kill('SIGTERM');
      } catch {
        // Ignore
      }
    }
    btBridgePortPath = null;
    btBridgeRxBuffer = '';
    btBridgeError = reason;
  }

  function handleServerBtPacket(pkt: {
    msgId?: string;
    originId?: string;
    type?: string;
    payload?: Record<string, unknown>;
  }): void {
    if (!pkt || typeof pkt.type !== 'string') return;
    if (pkt.msgId) {
      if (serverBtSeenIds.has(pkt.msgId)) return;
      serverBtSeenIds.add(pkt.msgId);
      if (serverBtSeenIds.size > 300) {
        const oldest = serverBtSeenIds.values().next().value;
        if (oldest) serverBtSeenIds.delete(oldest);
      }
    }
    const payload = pkt.payload || {};

    if (pkt.type === 'bt:ping' && typeof payload.ts === 'number') {
      sendServerBtFrame('bt:pong', { ts: payload.ts });
      return;
    }

    if (pkt.type === 'bt:hello') {
      sendServerBtFrame('bt:state_sync', buildServerBtStateSyncPayload());
      return;
    }

    if (pkt.type === 'live:command' && payload.patch && typeof payload.patch === 'object') {
      const nextLive = applyLivePatch(payload.patch as Partial<LiveControlState>, 'remote');
      broadcast({ type: 'sync:live', liveState: nextLive, senderId: 'server_bt_bridge' });
      return;
    }

    if (pkt.type === 'standby:update' && payload.standbyConfig && typeof payload.standbyConfig === 'object') {
      const nextConfig = sanitizeStandby(payload.standbyConfig as Partial<StandbyConfig>);
      store.standbyConfig = nextConfig;
      store.revisions.standby += 1;
      writeJsonAtomic(STANDBY_FILE, nextConfig);
      broadcast({
        type: 'sync:standby',
        standbyConfig: nextConfig,
        revision: store.revisions.standby,
        senderId: 'server_bt_bridge',
      });
      return;
    }

    if (pkt.type === 'lyric:command' && payload.command && typeof payload.command === 'object') {
      broadcast({
        type: 'lyric:command',
        command: payload.command,
        senderId: 'server_bt_bridge',
      });
    }
  }

  app.use('/api/bluetooth', express.json());

  app.get('/api/bluetooth/status', (_req: Request, res: Response) => {
    res.json({
      connected: Boolean((btBridgeStream && btBridgeWriteFd !== null) || btWinSerialProc),
      portPath: btBridgePortPath,
      availablePorts: listCandidateBluetoothPorts(),
      error: btBridgeError,
      advertising: blePeripheral.getStatus(),
    });
  });

  app.post('/api/bluetooth/advertise/start', async (req: Request, res: Response) => {
    const localName =
      typeof req.body?.localName === 'string' && req.body.localName.trim()
        ? req.body.localName.trim()
        : 'XinYiTong';
    const result = await blePeripheral.start(localName);
    if (!result.ok) {
      res.status(400).json({
        ok: false,
        error: result.error || '主机 BLE 广播启动失败',
        advertising: result.status,
      });
      return;
    }
    res.json({ ok: true, advertising: result.status });
  });

  app.post('/api/bluetooth/advertise/stop', async (_req: Request, res: Response) => {
    await blePeripheral.stop();
    res.json({ ok: true, advertising: blePeripheral.getStatus() });
  });

  app.post('/api/bluetooth/connect', async (req: Request, res: Response) => {
    const portPath = typeof req.body?.portPath === 'string' ? req.body.portPath.trim() : '';
    if (!portPath || !isAllowedBluetoothPortPath(portPath)) {
      res.status(400).json({ ok: false, error: '无效的蓝牙串口设备路径' });
      return;
    }

    const isWindowsCom = process.platform === 'win32' && /^(\\\\.\\)?COM\d{1,3}$/i.test(portPath);
    if (isWindowsCom) {
      const normalizedCom = portPath.replace(/^\\\\\.\\/, '').toUpperCase();
      closeServerBtBridge(null);
      const sysRoot = process.env.SystemRoot || 'C:\\Windows';
      const psBin = path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const psScript = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$sp = New-Object System.IO.Ports.SerialPort '${normalizedCom}', 115200, 'None', 8, 'One'
$sp.DtrEnable = $true
$sp.RtsEnable = $true
$sp.ReadTimeout = 50
$sp.Open()
[Console]::Out.WriteLine('READY')
[Console]::Out.Flush()
$readTask = [Console]::In.ReadLineAsync()
$buf = New-Object byte[] 4096
try {
  while ($sp.IsOpen) {
    if ($sp.BytesToRead -gt 0) {
      $n = $sp.Read($buf, 0, [Math]::Min($buf.Length, $sp.BytesToRead))
      if ($n -gt 0) {
        $slice = New-Object byte[] $n
        [Array]::Copy($buf, 0, $slice, 0, $n)
        $b64 = [Convert]::ToBase64String($slice)
        [Console]::Out.WriteLine("RX:$b64")
        [Console]::Out.Flush()
      }
    }
    if ($readTask.IsCompleted) {
      $line = $readTask.Result
      if ($null -eq $line -or $line -eq 'STOP') { break }
      if ($line.StartsWith('TX:')) {
        $raw = [Convert]::FromBase64String($line.Substring(3))
        if ($raw.Length -gt 0) { $sp.Write($raw, 0, $raw.Length) }
      }
      $readTask = [Console]::In.ReadLineAsync()
    }
    Start-Sleep -Milliseconds 10
  }
} finally {
  try { $sp.Close() } catch {}
}
`;
      const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
      const proc = spawn(
        fs.existsSync(psBin) ? psBin : 'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
        { stdio: ['pipe', 'pipe', 'pipe'] }
      );
      btWinSerialProc = proc;
      btBridgePortPath = normalizedCom;
      btBridgeError = null;

      let outBuf = '';
      let settled = false;
      const finishInit = (ok: boolean, errMsg?: string) => {
        if (settled) return;
        settled = true;
        if (ok) {
          sendServerBtFrame('bt:hello', {
            clientId: 'server_bridge',
            mode: 'director',
            label: '服务端蓝牙网桥',
          });
          res.json({ ok: true, connected: true, portPath: normalizedCom });
        } else {
          closeServerBtBridge(errMsg || '打开 Windows 串口失败');
          res.status(500).json({ ok: false, error: errMsg || '打开 Windows 串口失败' });
        }
      };

      const initTimer = setTimeout(() => {
        finishInit(false, `打开串口 ${normalizedCom} 超时`);
      }, 6000);

      proc.stdout?.on('data', (chunk: Buffer) => {
        outBuf += chunk.toString('utf8');
        let nl = outBuf.indexOf('\n');
        while (nl !== -1) {
          const line = outBuf.slice(0, nl).trim();
          outBuf = outBuf.slice(nl + 1);
          if (line === 'READY') {
            clearTimeout(initTimer);
            finishInit(true);
          } else if (line.startsWith('RX:')) {
            const raw = Buffer.from(line.slice(3), 'base64').toString('utf8');
            btBridgeRxBuffer += raw;
            if (btBridgeRxBuffer.length > 262144) btBridgeRxBuffer = btBridgeRxBuffer.slice(-8192);
            let pnl = btBridgeRxBuffer.indexOf('\n');
            while (pnl !== -1) {
              const pktLine = btBridgeRxBuffer.slice(0, pnl).trim();
              btBridgeRxBuffer = btBridgeRxBuffer.slice(pnl + 1);
              if (pktLine) {
                try {
                  handleServerBtPacket(JSON.parse(pktLine));
                } catch {
                  // Ignore partial packet
                }
              }
              pnl = btBridgeRxBuffer.indexOf('\n');
            }
          }
          nl = outBuf.indexOf('\n');
        }
      });

      let errTail = '';
      proc.stderr?.on('data', (d: Buffer) => {
        errTail = (errTail + d.toString('utf8')).slice(-400);
      });

      proc.on('close', () => {
        clearTimeout(initTimer);
        if (!settled) {
          finishInit(false, errTail.trim() || `无法打开串口 ${normalizedCom}`);
        } else if (btWinSerialProc === proc) {
          closeServerBtBridge('蓝牙串口已断开');
        }
      });
      return;
    }

    if (!fs.existsSync(portPath)) {
      res.status(404).json({ ok: false, error: `设备不存在: ${portPath}` });
      return;
    }
    closeServerBtBridge(null);
    try {
      const sttyFlag = process.platform === 'darwin' ? '-f' : '-F';
      spawnSync('stty', [sttyFlag, portPath, '115200', 'raw', '-echo'], { timeout: 1000 });
    } catch {
      // Best effort baud setup
    }
    try {
      const writeFd = fs.openSync(portPath, 'w');
      const readStream = fs.createReadStream(portPath, { encoding: 'utf8' });
      btBridgeWriteFd = writeFd;
      btBridgeStream = readStream;
      btBridgePortPath = portPath;
      btBridgeError = null;

      readStream.on('data', (chunk: string | Buffer) => {
        btBridgeRxBuffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        if (btBridgeRxBuffer.length > 262144) {
          btBridgeRxBuffer = btBridgeRxBuffer.slice(-8192);
        }
        let nl = btBridgeRxBuffer.indexOf('\n');
        while (nl !== -1) {
          const line = btBridgeRxBuffer.slice(0, nl).trim();
          btBridgeRxBuffer = btBridgeRxBuffer.slice(nl + 1);
          if (line) {
            try {
              handleServerBtPacket(JSON.parse(line));
            } catch {
              // Ignore malformed partial line
            }
          }
          nl = btBridgeRxBuffer.indexOf('\n');
        }
      });

      readStream.on('error', (err) => {
        closeServerBtBridge(err.message);
      });

      readStream.on('close', () => {
        closeServerBtBridge('蓝牙串口已断开');
      });

      sendServerBtFrame('bt:hello', {
        clientId: 'server_bridge',
        mode: 'director',
        label: '服务端蓝牙网桥',
      });

      res.json({ ok: true, connected: true, portPath });
    } catch (err) {
      closeServerBtBridge(err instanceof Error ? err.message : '打开蓝牙串口失败');
      res.status(500).json({ ok: false, error: btBridgeError || '打开蓝牙串口失败' });
    }
  });

  app.post('/api/bluetooth/disconnect', (_req: Request, res: Response) => {
    closeServerBtBridge(null);
    res.json({ ok: true, connected: false });
  });

  // Full State Snapshot
  app.get('/api/state', (_req: Request, res: Response) => {
    res.json({
      projects: store.projects,
      assets: store.assets,
      inputs: store.inputs,
      lyrics: store.lyrics,
      lyricSync: store.lyricSync,
      standbyConfig: store.standbyConfig,
      liveState: store.liveState,
      revisions: store.revisions,
      peers: getPeerList(),
      lastScreenReport,
      screenReports: getScreenReportsRecord(),
      screenAudioRoutes: getScreenAudioRoutesRecord(),
    });
  });

  // Upload Raw Media Stream directly to Disk (supports up to 512MB)
  app.post('/api/media/upload', (req: Request, res: Response) => {
    const rawMediaId = String(req.headers['x-media-id'] || req.query.mediaId || '');
    const mediaId = sanitizeMediaId(rawMediaId);
    if (!mediaId) {
      res.status(400).json({ error: 'Invalid mediaId' });
      return;
    }

    const encodedName = String(req.headers['x-file-name'] || req.query.fileName || mediaId);
    let fileName = mediaId;
    try {
      fileName = decodeURIComponent(encodedName);
    } catch {
      fileName = encodedName;
    }

    const mimeType = String(req.headers['content-type'] || 'application/octet-stream');
    if (
      !mimeType.startsWith('video/') &&
      !mimeType.startsWith('audio/') &&
      !mimeType.startsWith('image/') &&
      !mimeType.startsWith('text/html') &&
      mimeType !== 'application/zip' &&
      mimeType !== 'application/x-zip-compressed' &&
      mimeType !== 'application/x-zip' &&
      mimeType !== 'application/octet-stream'
    ) {
      res.status(400).json({ error: 'Unsupported media content type' });
      return;
    }

    const ext = inferExtension(fileName, mimeType);
    if (ext === '.bin') {
      res.status(400).json({ error: 'Unsupported media extension' });
      return;
    }

    const storedName = `${mediaId}${ext}`;
    const targetPath = resolveSafeMediaPath(storedName);
    if (!targetPath) {
      res.status(400).json({ error: 'Invalid target path' });
      return;
    }

    const MAX_BYTES = 512 * 1024 * 1024;
    let totalBytes = 0;
    let aborted = false;
    const hash = crypto.createHash('sha256');
    const writeStream = fs.createWriteStream(targetPath);

    req.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BYTES) {
        aborted = true;
        writeStream.destroy();
        fs.unlink(targetPath, () => {});
        res.status(413).json({ error: 'File exceeds 512MB limit' });
        return;
      }
      hash.update(chunk);
    });

    req.pipe(writeStream);

    const resolvedMime = resolveMediaMime(storedName, mimeType);

    writeStream.on('finish', () => {
      if (aborted) return;
      const newMeta: MediaFileMeta = {
        mediaId,
        fileName,
        storedName,
        mimeType: resolvedMime,
        sizeBytes: totalBytes,
        sha256: hash.digest('hex'),
        uploadedAt: new Date().toISOString(),
      };
      store.mediaFiles[mediaId] = newMeta;
      writeJsonAtomic(MEDIA_INDEX_FILE, store.mediaFiles);
      broadcast({
        type: 'media:available',
        mediaId,
        fileName,
        mimeType: resolvedMime,
        sizeBytes: totalBytes,
      });
      res.json({
        ok: true,
        mediaId,
        sizeBytes: totalBytes,
        mimeType: resolvedMime,
        url: `/api/media/file/${mediaId}`,
      });

      // Probe video codec and dispatch distributed transcoding to an online client node (avoid server CPU)
      if (isVideoExtension(storedName, resolvedMime)) {
        void probeMediaMeta(mediaId).then((probed) => {
          if (probed?.needsTranscode) {
            const clientIdHeader = String(req.headers['x-client-id'] || '').trim().slice(0, 64);
            const senderConn = clientIdHeader ? findConnByClientId(clientIdHeader) : null;
            const targetNode = selectBestNodeForTask('transcode_compat');
            if (targetNode) {
              createDistributedTask({
                type: 'transcode_compat',
                title: `格式转换 · ${fileName}`,
                initiatorClientId: senderConn?.clientId || clientIdHeader || 'server',
                initiatorLabel: senderConn?.label || '服务端',
                assignedNodeId: targetNode.clientId,
                transport: senderConn?.clientId === targetNode.clientId ? 'local' : 'server_relay',
                payload: {
                  mediaId,
                  fileName,
                  targetFormat: 'mp4',
                },
              });
            }
          }
        });
      }
    });

    writeStream.on('error', () => {
      if (!aborted) {
        res.status(500).json({ error: 'Failed to write media file' });
      }
    });
  });

  // Upload and extract HTML+CSS+JS ZIP Bundle with Zip Slip protection
  app.post('/api/html/upload-bundle', (req: Request, res: Response) => {
    const rawBundleId = String(req.headers['x-bundle-id'] || req.query.bundleId || '');
    const bundleId = sanitizeMediaId(rawBundleId);
    if (!bundleId) {
      res.status(400).json({ error: 'Invalid bundleId' });
      return;
    }

    const encodedName = String(
      req.headers['x-file-name'] || req.query.fileName || `${bundleId}.zip`
    );
    let fileName = `${bundleId}.zip`;
    try {
      fileName = decodeURIComponent(encodedName);
    } catch {
      fileName = encodedName;
    }

    const MAX_BUNDLE_BYTES = 200 * 1024 * 1024;
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let aborted = false;

    req.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BUNDLE_BYTES) {
        aborted = true;
        res.status(413).json({ error: 'HTML bundle exceeds 200MB limit' });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', async () => {
      if (aborted) return;
      try {
        const buf = Buffer.concat(chunks);
        const zip = await JSZip.loadAsync(buf);
        const bundleDir = path.resolve(HTML_BUNDLES_DIR, bundleId);
        if (!bundleDir.startsWith(HTML_BUNDLES_DIR + path.sep)) {
          res.status(400).json({ error: 'Invalid bundle directory' });
          return;
        }

        if (fs.existsSync(bundleDir)) {
          fs.rmSync(bundleDir, { recursive: true, force: true });
        }
        fs.mkdirSync(bundleDir, { recursive: true });

        const extractedHtmlPaths: string[] = [];
        for (const [rawEntryName, zipEntry] of Object.entries(zip.files)) {
          if (zipEntry.dir) continue;
          const relClean = rawEntryName.replace(/\\/g, '/').replace(/^\/+/, '');
          if (!relClean || relClean.startsWith('__MACOSX/') || relClean.includes('/__MACOSX/')) {
            continue;
          }
          const destPath = path.resolve(bundleDir, relClean);
          if (!destPath.startsWith(bundleDir + path.sep)) {
            fs.rmSync(bundleDir, { recursive: true, force: true });
            res.status(400).json({ error: `非法压缩包路径: ${rawEntryName}` });
            return;
          }
          fs.mkdirSync(path.dirname(destPath), { recursive: true });
          const content = await zipEntry.async('nodebuffer');
          fs.writeFileSync(destPath, content);
          if (/\.html?$/i.test(relClean)) {
            extractedHtmlPaths.push(relClean);
          }
        }

        if (extractedHtmlPaths.length === 0) {
          fs.rmSync(bundleDir, { recursive: true, force: true });
          res.status(400).json({ error: '压缩包内未找到 HTML 入口文件' });
          return;
        }

        extractedHtmlPaths.sort((a, b) => {
          const dA = a.split('/').length;
          const dB = b.split('/').length;
          if (dA !== dB) return dA - dB;
          const bA = path.basename(a).toLowerCase();
          const bB = path.basename(b).toLowerCase();
          const idxA = bA === 'index.html' || bA === 'index.htm';
          const idxB = bB === 'index.html' || bB === 'index.htm';
          if (idxA && !idxB) return -1;
          if (!idxA && idxB) return 1;
          return a.localeCompare(b);
        });

        const entryPath = extractedHtmlPaths[0];
        const storedName = `${bundleId}.zip`;
        const rawZipPath = resolveSafeMediaPath(storedName);
        if (rawZipPath) {
          fs.writeFileSync(rawZipPath, buf);
          store.mediaFiles[bundleId] = {
            mediaId: bundleId,
            fileName,
            storedName,
            mimeType: 'application/zip',
            sizeBytes: buf.length,
            uploadedAt: new Date().toISOString(),
          };
          writeJsonAtomic(MEDIA_INDEX_FILE, store.mediaFiles);
        }

        res.json({
          ok: true,
          bundleId,
          mediaId: bundleId,
          entryPath,
          bundleUrl: `/api/html/bundles/${encodeURIComponent(bundleId)}/${entryPath}`,
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : '解包 HTML 压缩包失败',
        });
      }
    });

    req.on('error', () => {
      if (!aborted) {
        res.status(500).json({ error: '读取上传数据失败' });
      }
    });
  });

  // Serve extracted HTML bundle assets statically with strict path containment
  app.get('/api/html/bundles/:bundleId/*', (req: Request, res: Response) => {
    const bundleId = sanitizeMediaId(String(req.params.bundleId || ''));
    if (!bundleId) {
      res.status(400).send('Invalid bundleId');
      return;
    }
    const bundleDir = path.resolve(HTML_BUNDLES_DIR, bundleId);
    if (!bundleDir.startsWith(HTML_BUNDLES_DIR + path.sep) || !fs.existsSync(bundleDir)) {
      res.status(404).send('HTML bundle not found');
      return;
    }

    const wildcard = String((req.params as Record<string, string>)[0] || 'index.html');
    let relPath = wildcard;
    try {
      relPath = decodeURIComponent(wildcard);
    } catch {
      relPath = wildcard;
    }
    relPath = relPath.replace(/\\/g, '/').replace(/^\/+/, '') || 'index.html';

    let targetPath = path.resolve(bundleDir, relPath);
    if (!targetPath.startsWith(bundleDir + path.sep) && targetPath !== bundleDir) {
      res.status(403).send('Forbidden');
      return;
    }

    try {
      if (fs.existsSync(targetPath) && fs.statSync(targetPath).isDirectory()) {
        targetPath = path.join(targetPath, 'index.html');
      }
      if (!fs.existsSync(targetPath) || !fs.statSync(targetPath).isFile()) {
        res.status(404).send('Asset not found');
        return;
      }
    } catch {
      res.status(404).send('Asset not found');
      return;
    }

    const mime = resolveMediaMime(targetPath);
    if (req.method === 'HEAD') {
      res.setHeader('Content-Type', mime);
      res.setHeader('Cache-Control', /\.html?$/i.test(targetPath) ? 'no-cache' : 'public, max-age=3600');
      res.status(200).end();
      return;
    }
    if (
      /\.html?$/i.test(targetPath) &&
      String(req.query.xytHooks || '') === '1'
    ) {
      try {
        const protoHeader = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
        const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || `127.0.0.1:${PORT}`).split(',')[0].trim();
        const htmlText = fs.readFileSync(targetPath, 'utf8');
        const injected = injectBridgeSdkIntoHtml(htmlText, {
          serverBaseUrl: `${protoHeader}://${hostHeader}`,
          enableHooks: true,
        });
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(injected);
      } catch {
        res.status(500).send('Failed to read HTML asset');
      }
      return;
    }
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    const stream = fs.createReadStream(targetPath);
    stream.on('error', () => {
      if (!res.headersSent) res.status(404).send('Asset not found');
      else res.end();
    });
    stream.pipe(res);
  });

  // --- HTML Service Registry (/h/:slug + optional dedicated port) ---
  const RESERVED_HTML_SLUGS = new Set(['api', 'ws', 'assets', 'h', 'ort-wasm', 'src', 'node_modules']);

  const readHtmlServices = (): Record<string, ServerHtmlServiceRecord> => {
    return readJsonSafe<Record<string, ServerHtmlServiceRecord>>(HTML_SERVICES_FILE, {});
  };

  const writeHtmlServices = (services: Record<string, ServerHtmlServiceRecord>): void => {
    writeJsonAtomic(HTML_SERVICES_FILE, services);
  };

  const resolveUniqueHtmlSlug = (
    desired: string,
    services: Record<string, ServerHtmlServiceRecord>,
    ignoreBundleId?: string
  ): string => {
    let base = sanitizeHtmlSlug(desired) || `html-${Math.random().toString(36).slice(2, 6)}`;
    if (RESERVED_HTML_SLUGS.has(base)) {
      base = `app-${base}`;
    }
    let candidate = base;
    let suffix = 2;
    const isTaken = (s: string) =>
      RESERVED_HTML_SLUGS.has(s) ||
      Object.values(services).some((rec) => rec.bundleId !== ignoreBundleId && rec.slug === s);
    while (isTaken(candidate)) {
      candidate = `${base.slice(0, 40)}-${suffix++}`;
    }
    return candidate;
  };

  const serveHtmlBundleAsset = (
    req: Request,
    res: Response,
    bundleId: string,
    relPathRaw: string,
    options: { slug?: string; enableHooks: boolean; mainServerOrigin: string }
  ): void => {
    const bundleDir = path.resolve(HTML_BUNDLES_DIR, bundleId);
    if (!bundleDir.startsWith(HTML_BUNDLES_DIR + path.sep) || !fs.existsSync(bundleDir)) {
      res.status(404).send('HTML service bundle not found');
      return;
    }

    let relPath = relPathRaw;
    try {
      relPath = decodeURIComponent(relPathRaw);
    } catch {
      relPath = relPathRaw;
    }
    relPath = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!relPath) relPath = 'index.html';

    let targetPath = path.resolve(bundleDir, relPath);
    if (!targetPath.startsWith(bundleDir + path.sep) && targetPath !== bundleDir) {
      res.status(403).send('Forbidden');
      return;
    }

    try {
      if (fs.existsSync(targetPath) && fs.statSync(targetPath).isDirectory()) {
        targetPath = path.join(targetPath, 'index.html');
      }
      if (!fs.existsSync(targetPath) || !fs.statSync(targetPath).isFile()) {
        res.status(404).send('File not found');
        return;
      }
    } catch {
      res.status(404).send('File not found');
      return;
    }

    const isHtmlDoc = /\.html?$/i.test(targetPath);
    if (req.method === 'HEAD') {
      res.setHeader('Content-Type', resolveMediaMime(targetPath));
      res.setHeader('Cache-Control', isHtmlDoc ? 'no-cache' : 'public, max-age=3600');
      res.status(200).end();
      return;
    }
    if (isHtmlDoc && options.enableHooks) {
      try {
        const rawHtml = fs.readFileSync(targetPath, 'utf8');
        const injected = injectBridgeSdkIntoHtml(rawHtml, {
          slug: options.slug,
          serverBaseUrl: options.mainServerOrigin,
          enableHooks: true,
        });
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(injected);
      } catch {
        res.status(500).send('Failed to read HTML file');
      }
      return;
    }

    res.setHeader('Content-Type', resolveMediaMime(targetPath));
    res.setHeader('Cache-Control', isHtmlDoc ? 'no-cache' : 'public, max-age=3600');
    const stream = fs.createReadStream(targetPath);
    stream.on('error', () => {
      if (!res.headersSent) res.status(404).send('File not found');
      else res.end();
    });
    stream.pipe(res);
  };

  const stopDedicatedHtmlPort = async (bundleId: string): Promise<void> => {
    const active = dedicatedHtmlServers.get(bundleId);
    if (!active) return;
    dedicatedHtmlServers.delete(bundleId);
    await new Promise<void>((resolve) => {
      try {
        active.server.close(() => resolve());
      } catch {
        resolve();
      }
    });
  };

  const reconcileDedicatedHtmlPort = async (
    svc: ServerHtmlServiceRecord,
    servicesMap: Record<string, ServerHtmlServiceRecord>
  ): Promise<ServerHtmlServiceRecord> => {
    const requestedPort = Number(svc.port || 0);
    const existing = dedicatedHtmlServers.get(svc.bundleId);

    if (!svc.enabled || !Number.isInteger(requestedPort) || requestedPort <= 0) {
      await stopDedicatedHtmlPort(svc.bundleId);
      return {
        ...svc,
        port: requestedPort > 0 ? requestedPort : undefined,
        portActive: false,
        portError: undefined,
      };
    }

    if (requestedPort < 1024 || requestedPort > 65535 || requestedPort === PORT) {
      await stopDedicatedHtmlPort(svc.bundleId);
      return {
        ...svc,
        port: requestedPort,
        portActive: false,
        portError: requestedPort === PORT ? `不能与主服务端口 ${PORT} 相同` : '端口须在 1024-65535 之间',
      };
    }

    const conflict = Object.values(servicesMap).find(
      (other) =>
        other.bundleId !== svc.bundleId &&
        other.enabled &&
        other.port === requestedPort &&
        dedicatedHtmlServers.has(other.bundleId)
    );
    if (conflict) {
      await stopDedicatedHtmlPort(svc.bundleId);
      return {
        ...svc,
        port: requestedPort,
        portActive: false,
        portError: `端口 ${requestedPort} 已被「${conflict.name}」占用`,
      };
    }

    if (existing && existing.port === requestedPort) {
      return { ...svc, port: requestedPort, portActive: true, portError: undefined };
    }

    await stopDedicatedHtmlPort(svc.bundleId);

    return new Promise((resolve) => {
      const subApp = express();
      subApp.use((req: Request, res: Response, next: NextFunction) => {
        res.setHeader('Access-Control-Allow-Origin', '*');
        if (req.method === 'OPTIONS') {
          res.status(204).end();
          return;
        }
        next();
      });

      subApp.get('*', (req: Request, res: Response) => {
        const latestMap = readHtmlServices();
        const currentSvc = latestMap[svc.bundleId];
        if (!currentSvc || !currentSvc.enabled) {
          res.status(404).send('HTML service stopped');
          return;
        }
        const hostOnly = String(req.headers.host || '127.0.0.1').split(':')[0];
        const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
        const mainOrigin = `${proto}://${hostOnly}:${PORT}`;
        const rawPath = req.path.replace(/^\/+/, '');
        const rel = rawPath || currentSvc.entryPath || 'index.html';
        serveHtmlBundleAsset(req, res, currentSvc.bundleId, rel, {
          slug: currentSvc.slug,
          enableHooks: currentSvc.enableHooks !== false,
          mainServerOrigin: mainOrigin,
        });
      });

      const subServer = http.createServer(subApp);
      let settled = false;

      subServer.once('error', (err: NodeJS.ErrnoException) => {
        if (!settled) {
          settled = true;
          dedicatedHtmlServers.delete(svc.bundleId);
          resolve({
            ...svc,
            port: requestedPort,
            portActive: false,
            portError:
              err.code === 'EADDRINUSE'
                ? `端口 ${requestedPort} 已被占用`
                : err.message || '独立端口启动失败',
          });
        }
      });

      subServer.listen(requestedPort, '0.0.0.0', () => {
        if (!settled) {
          settled = true;
          dedicatedHtmlServers.set(svc.bundleId, { port: requestedPort, server: subServer });
          console.log(`[新艺通服务端] HTML dedicated port :${requestedPort} -> /h/${svc.slug}`);
          resolve({
            ...svc,
            port: requestedPort,
            portActive: true,
            portError: undefined,
          });
        }
      });
    });
  };

  // Boot persisted HTML services with dedicated ports
  void (async () => {
    const initialMap = readHtmlServices();
    let changed = false;
    for (const [bId, rec] of Object.entries(initialMap)) {
      if (rec.enabled && rec.port && rec.port > 0) {
        const updated = await reconcileDedicatedHtmlPort(rec, initialMap);
        initialMap[bId] = updated;
        changed = true;
      }
    }
    if (changed) writeHtmlServices(initialMap);
  })();

  // List managed HTML services
  app.get('/api/html/services', (_req: Request, res: Response) => {
    const map = readHtmlServices();
    const list = Object.values(map).map((s) => ({
      ...s,
      portActive: dedicatedHtmlServers.has(s.bundleId),
    }));
    res.json({ ok: true, services: list });
  });

  // Publish single .html or .zip bundle as a mounted server HTML service
  app.post('/api/html/services/publish', (req: Request, res: Response) => {
    const rawId = String(req.headers['x-bundle-id'] || req.query.bundleId || '');
    const bundleId = sanitizeMediaId(rawId);
    if (!bundleId) {
      res.status(400).json({ error: '无效的服务标识 bundleId' });
      return;
    }

    const decodeHeader = (val: unknown, fallback: string) => {
      const s = String(val || '').trim();
      if (!s) return fallback;
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    };

    const fileName = path.basename(decodeHeader(req.headers['x-file-name'], 'index.html')) || 'index.html';
    const serviceName = decodeHeader(req.headers['x-service-name'], fileName.replace(/\.[^.]+$/, '')).slice(0, 64);
    const desiredSlug = decodeHeader(req.headers['x-service-slug'], serviceName || bundleId);
    const mode = String(req.headers['x-service-mode'] || '') === 'zip' ? 'zip' : 'file';
    const parsedPort = Number(req.headers['x-service-port'] || 0);
    const requestedPort = Number.isInteger(parsedPort) && parsedPort > 0 ? parsedPort : undefined;
    const enableHooks = String(req.headers['x-enable-hooks'] ?? '1') !== '0';

    const MAX_BUNDLE_BYTES = 200 * 1024 * 1024;
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let aborted = false;

    req.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BUNDLE_BYTES) {
        aborted = true;
        res.status(413).json({ error: 'HTML 服务包超过 200MB 限制' });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', async () => {
      if (aborted) return;
      try {
        const buf = Buffer.concat(chunks);
        const bundleDir = path.resolve(HTML_BUNDLES_DIR, bundleId);
        if (!bundleDir.startsWith(HTML_BUNDLES_DIR + path.sep)) {
          res.status(400).json({ error: 'Invalid bundle directory' });
          return;
        }
        if (fs.existsSync(bundleDir)) {
          fs.rmSync(bundleDir, { recursive: true, force: true });
        }
        fs.mkdirSync(bundleDir, { recursive: true });

        let entryPath = 'index.html';
        if (mode === 'zip') {
          const zip = await JSZip.loadAsync(buf);
          const extractedHtmlPaths: string[] = [];
          for (const [rawEntryName, zipEntry] of Object.entries(zip.files)) {
            if (zipEntry.dir) continue;
            const relClean = rawEntryName.replace(/\\/g, '/').replace(/^\/+/, '');
            if (!relClean || relClean.startsWith('__MACOSX/') || relClean.includes('/__MACOSX/')) {
              continue;
            }
            const destPath = path.resolve(bundleDir, relClean);
            if (!destPath.startsWith(bundleDir + path.sep)) {
              fs.rmSync(bundleDir, { recursive: true, force: true });
              res.status(400).json({ error: `非法压缩包路径: ${rawEntryName}` });
              return;
            }
            fs.mkdirSync(path.dirname(destPath), { recursive: true });
            const content = await zipEntry.async('nodebuffer');
            fs.writeFileSync(destPath, content);
            if (/\.html?$/i.test(relClean)) {
              extractedHtmlPaths.push(relClean);
            }
          }
          if (extractedHtmlPaths.length === 0) {
            fs.rmSync(bundleDir, { recursive: true, force: true });
            res.status(400).json({ error: '压缩包内未找到 HTML 入口文件' });
            return;
          }
          extractedHtmlPaths.sort((a, b) => {
            const dA = a.split('/').length;
            const dB = b.split('/').length;
            if (dA !== dB) return dA - dB;
            const bA = path.basename(a).toLowerCase();
            const bB = path.basename(b).toLowerCase();
            const idxA = bA === 'index.html' || bA === 'index.htm';
            const idxB = bB === 'index.html' || bB === 'index.htm';
            if (idxA && !idxB) return -1;
            if (!idxA && idxB) return 1;
            return a.localeCompare(b);
          });
          entryPath = extractedHtmlPaths[0];
        } else {
          const destPath = path.resolve(bundleDir, 'index.html');
          fs.writeFileSync(destPath, buf);
          entryPath = 'index.html';
        }

        // Also mirror raw archive/html in mediaFiles so screen pre-caching / offline fallback works
        const storedName = `${bundleId}.${mode === 'zip' ? 'zip' : 'html'}`;
        const rawPath = resolveSafeMediaPath(storedName);
        if (rawPath) {
          fs.writeFileSync(rawPath, buf);
          store.mediaFiles[bundleId] = {
            mediaId: bundleId,
            fileName,
            storedName,
            mimeType: mode === 'zip' ? 'application/zip' : 'text/html; charset=utf-8',
            sizeBytes: buf.length,
            uploadedAt: new Date().toISOString(),
          };
          writeJsonAtomic(MEDIA_INDEX_FILE, store.mediaFiles);
        }

        const servicesMap = readHtmlServices();
        const slug = resolveUniqueHtmlSlug(desiredSlug, servicesMap, bundleId);
        const now = new Date().toISOString();
        const prev = servicesMap[bundleId];
        const baseRec: ServerHtmlServiceRecord = {
          serviceId: prev?.serviceId || `hsvc_${bundleId}`,
          slug,
          name: serviceName || slug,
          mode,
          bundleId,
          entryPath,
          port: requestedPort,
          enableHooks,
          enabled: true,
          mountPath: `/h/${slug}/`,
          createdAt: prev?.createdAt || now,
          updatedAt: now,
        };

        const reconciled = await reconcileDedicatedHtmlPort(baseRec, servicesMap);
        servicesMap[bundleId] = reconciled;
        writeHtmlServices(servicesMap);

        res.json({ ok: true, service: reconciled });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : '发布服务端 HTML 失败',
        });
      }
    });

    req.on('error', () => {
      if (!aborted) {
        res.status(500).json({ error: '读取上传数据失败' });
      }
    });
  });

  // Update HTML service slug / port / hook injection / enabled status
  app.patch('/api/html/services/:bundleId', async (req: Request, res: Response) => {
    const bundleId = sanitizeMediaId(String(req.params.bundleId || ''));
    if (!bundleId) {
      res.status(400).json({ error: 'Invalid bundleId' });
      return;
    }
    const servicesMap = readHtmlServices();
    const existing = servicesMap[bundleId];
    if (!existing) {
      res.status(404).json({ error: '未找到对应的 HTML 托管服务' });
      return;
    }

    const nextSlug =
      typeof req.body?.slug === 'string' && req.body.slug.trim()
        ? resolveUniqueHtmlSlug(req.body.slug, servicesMap, bundleId)
        : existing.slug;
    const nextPortRaw = req.body?.port;
    const nextPort =
      nextPortRaw === undefined
        ? existing.port
        : Number.isInteger(Number(nextPortRaw)) && Number(nextPortRaw) > 0
          ? Number(nextPortRaw)
          : undefined;

    const draft: ServerHtmlServiceRecord = {
      ...existing,
      name:
        typeof req.body?.name === 'string' && req.body.name.trim()
          ? req.body.name.trim().slice(0, 64)
          : existing.name,
      slug: nextSlug,
      mountPath: `/h/${nextSlug}/`,
      port: nextPort,
      enableHooks:
        typeof req.body?.enableHooks === 'boolean' ? req.body.enableHooks : existing.enableHooks,
      enabled: typeof req.body?.enabled === 'boolean' ? req.body.enabled : existing.enabled,
      updatedAt: new Date().toISOString(),
    };

    const reconciled = await reconcileDedicatedHtmlPort(draft, servicesMap);
    servicesMap[bundleId] = reconciled;
    writeHtmlServices(servicesMap);
    res.json({ ok: true, service: reconciled });
  });

  // Stop & remove HTML service
  app.delete('/api/html/services/:bundleId', async (req: Request, res: Response) => {
    const bundleId = sanitizeMediaId(String(req.params.bundleId || ''));
    if (!bundleId) {
      res.status(400).json({ error: 'Invalid bundleId' });
      return;
    }
    await stopDedicatedHtmlPort(bundleId);
    const servicesMap = readHtmlServices();
    if (servicesMap[bundleId]) {
      delete servicesMap[bundleId];
      writeHtmlServices(servicesMap);
    }
    res.json({ ok: true });
  });

  // Serve mounted HTML services on main server at /h/:slug/*
  app.get('/h/:slug', (req: Request, res: Response) => {
    const slug = sanitizeHtmlSlug(String(req.params.slug || ''));
    if (!slug) {
      res.status(404).send('HTML service not found');
      return;
    }
    const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    res.redirect(302, `/h/${encodeURIComponent(slug)}/${qs}`);
  });

  app.get('/h/:slug/*', (req: Request, res: Response) => {
    const slug = sanitizeHtmlSlug(String(req.params.slug || ''));
    if (!slug) {
      res.status(404).send('HTML service not found');
      return;
    }
    const servicesMap = readHtmlServices();
    const svc = Object.values(servicesMap).find((s) => s.slug === slug && s.enabled);
    if (!svc) {
      res.status(404).send('HTML service not found or stopped');
      return;
    }
    const wildcard = String((req.params as Record<string, string>)[0] || '');
    const relPath = wildcard || svc.entryPath || 'index.html';
    const protoHeader = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
    const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || `127.0.0.1:${PORT}`).split(',')[0].trim();

    serveHtmlBundleAsset(req, res, svc.bundleId, relPath, {
      slug: svc.slug,
      enableHooks: svc.enableHooks !== false,
      mainServerOrigin: `${protoHeader}://${hostHeader}`,
    });
  });

  const streamFileWithRange = (
    req: Request,
    res: Response,
    filePath: string,
    contentType: string
  ) => {
    const stat = fs.statSync(filePath);
    const total = stat.size;

    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');

    if (req.method === 'HEAD') {
      res.setHeader('Content-Length', String(total));
      res.status(200).end();
      return;
    }

    const rangeHeader = req.headers.range;
    if (rangeHeader && rangeHeader.startsWith('bytes=')) {
      const parts = rangeHeader.replace('bytes=', '').split('-');
      const start = Math.max(0, parseInt(parts[0], 10) || 0);
      const end = parts[1] ? Math.min(total - 1, parseInt(parts[1], 10)) : total - 1;
      if (start >= total || end < start) {
        res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
        return;
      }
      const chunkSize = end - start + 1;
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
      res.setHeader('Content-Length', String(chunkSize));
      fs.createReadStream(filePath, { start, end }).pipe(res);
      return;
    }

    res.setHeader('Content-Length', String(total));
    fs.createReadStream(filePath).pipe(res);
  };

  // Probe media codec metadata
  app.get('/api/media/info/:mediaId', async (req: Request, res: Response) => {
    const mediaId = sanitizeMediaId(String(req.params.mediaId || ''));
    if (!mediaId) {
      res.status(400).json({ error: 'Invalid mediaId' });
      return;
    }
    const meta = await probeMediaMeta(mediaId);
    if (!meta) {
      res.status(404).json({ error: 'Media not found' });
      return;
    }
    const compatPath = meta.compatStoredName ? resolveSafeCompatPath(meta.compatStoredName) : null;
    res.json({
      ok: true,
      mediaId,
      fileName: meta.fileName,
      mimeType: resolveMediaMime(meta.storedName, meta.mimeType),
      sizeBytes: meta.sizeBytes,
      duration: meta.duration,
      videoCodec: meta.videoCodec,
      pixFmt: meta.pixFmt,
      audioCodec: meta.audioCodec,
      width: meta.width,
      height: meta.height,
      needsTranscode: Boolean(meta.needsTranscode),
      compatReady: Boolean(compatPath && fs.existsSync(compatPath)),
      ffmpegAvailable,
      sha256: meta.sha256,
    });
  });

  // Batch media existence & SHA-256 deduplication check
  app.post('/api/media/check-batch', async (req: Request, res: Response) => {
    const body = req.body as { items?: Array<{ id?: string; sha256?: string }> };
    const reqItems = Array.isArray(body?.items) ? body.items.slice(0, 500) : [];

    const ensureFileSha256 = async (meta: MediaFileMeta): Promise<string> => {
      if (meta.sha256) return meta.sha256;
      const fp = resolveSafeMediaPath(meta.storedName);
      if (!fp || !fs.existsSync(fp)) return '';
      const digest = await new Promise<string>((resolve) => {
        const h = crypto.createHash('sha256');
        const stream = fs.createReadStream(fp);
        stream.on('data', (c) => h.update(c));
        stream.on('end', () => resolve(h.digest('hex')));
        stream.on('error', () => resolve(''));
      });
      if (digest) {
        meta.sha256 = digest;
      }
      return digest;
    };

    const shaToMediaId = new Map<string, string>();
    let indexMutated = false;

    for (const meta of Object.values(store.mediaFiles)) {
      const fp = resolveSafeMediaPath(meta.storedName);
      if (!fp || !fs.existsSync(fp)) continue;
      if (!meta.sha256) {
        const computed = await ensureFileSha256(meta);
        if (computed) indexMutated = true;
      }
      if (meta.sha256 && !shaToMediaId.has(meta.sha256)) {
        shaToMediaId.set(meta.sha256, meta.mediaId);
      }
    }

    if (indexMutated) {
      writeJsonAtomic(MEDIA_INDEX_FILE, store.mediaFiles);
    }

    const results: Record<
      string,
      {
        existsSameId: boolean;
        sameContent: boolean;
        matchedMediaId?: string;
        sha256?: string;
        sizeBytes?: number;
      }
    > = {};

    for (const entry of reqItems) {
      const rawId = sanitizeMediaId(String(entry?.id || ''));
      if (!rawId) continue;
      const incomingSha = typeof entry?.sha256 === 'string' ? entry.sha256.trim().toLowerCase() : '';
      const existingById = store.mediaFiles[rawId];
      const existingPath = existingById ? resolveSafeMediaPath(existingById.storedName) : null;
      const idExistsOnDisk = Boolean(existingById && existingPath && fs.existsSync(existingPath));

      if (idExistsOnDisk && existingById) {
        const existingSha = existingById.sha256 || (await ensureFileSha256(existingById));
        const sameContent = Boolean(incomingSha && existingSha && incomingSha === existingSha);
        results[rawId] = {
          existsSameId: true,
          sameContent,
          matchedMediaId: sameContent
            ? rawId
            : incomingSha
              ? shaToMediaId.get(incomingSha)
              : undefined,
          sha256: existingSha || undefined,
          sizeBytes: existingById.sizeBytes,
        };
      } else {
        const matchedBySha = incomingSha ? shaToMediaId.get(incomingSha) : undefined;
        results[rawId] = {
          existsSameId: false,
          sameContent: false,
          matchedMediaId: matchedBySha,
        };
      }
    }

    res.json({ ok: true, results });
  });

  // Stream Media File with Range Support (HEAD + GET)
  const handleMediaServe = (req: Request, res: Response) => {
    const mediaId = sanitizeMediaId(String(req.params.mediaId || ''));
    if (!mediaId) {
      res.status(400).json({ error: 'Invalid mediaId' });
      return;
    }
    const meta = store.mediaFiles[mediaId];
    if (!meta) {
      res.status(404).json({ error: 'Media not found' });
      return;
    }
    const filePath = resolveSafeMediaPath(meta.storedName);
    if (!filePath || !fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Media file missing on disk' });
      return;
    }

    const contentType = resolveMediaMime(meta.storedName, meta.mimeType);
    streamFileWithRange(req, res, filePath, contentType);
  };

  // Stream Universal H.264/AAC MP4 Compatible Media File (transcoding on demand if needed)
  const handleCompatMediaServe = async (req: Request, res: Response) => {
    const mediaId = sanitizeMediaId(String(req.params.mediaId || ''));
    if (!mediaId) {
      res.status(400).json({ error: 'Invalid mediaId' });
      return;
    }
    const meta = store.mediaFiles[mediaId];
    if (!meta) {
      res.status(404).json({ error: 'Media not found' });
      return;
    }

    const resolvedPath = await ensureCompatVideo(mediaId);
    if (!resolvedPath || !fs.existsSync(resolvedPath)) {
      res.status(404).json({ error: 'Media file missing on disk' });
      return;
    }

    const isCompatMp4 = resolvedPath.startsWith(COMPAT_DIR + path.sep);
    const contentType = isCompatMp4
      ? 'video/mp4'
      : resolveMediaMime(meta.storedName, meta.mimeType);
    streamFileWithRange(req, res, resolvedPath, contentType);
  };

  // Receive transcoded compatible video from a distributed worker client
  app.post('/api/media/compat/:mediaId', (req: Request, res: Response) => {
    const mediaId = sanitizeMediaId(String(req.params.mediaId || ''));
    if (!mediaId) {
      res.status(400).json({ error: 'Invalid mediaId' });
      return;
    }
    const meta = store.mediaFiles[mediaId];
    if (!meta) {
      res.status(404).json({ error: 'Media not found' });
      return;
    }
    const contentType = String(req.headers['content-type'] || 'video/mp4').toLowerCase();
    const ext = contentType.includes('webm') ? '.webm' : '.mp4';
    const outName = `${mediaId}_compat${ext}`;
    const outPath = resolveSafeCompatPath(outName);
    if (!outPath) {
      res.status(400).json({ error: 'Invalid target path' });
      return;
    }

    const MAX_BYTES = 512 * 1024 * 1024;
    let totalBytes = 0;
    let aborted = false;
    const tmpPath = `${outPath}.tmp`;
    const writeStream = fs.createWriteStream(tmpPath);

    req.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BYTES) {
        aborted = true;
        writeStream.destroy();
        fs.unlink(tmpPath, () => {});
        res.status(413).json({ error: 'File exceeds 512MB limit' });
      }
    });

    req.pipe(writeStream);

    writeStream.on('finish', () => {
      if (aborted) return;
      if (totalBytes < 1024) {
        fs.unlink(tmpPath, () => {});
        res.status(400).json({ error: 'Transcoded file too small' });
        return;
      }
      try {
        if (meta.compatStoredName && meta.compatStoredName !== outName) {
          const oldCompat = resolveSafeCompatPath(meta.compatStoredName);
          if (oldCompat && fs.existsSync(oldCompat)) {
            fs.unlinkSync(oldCompat);
          }
        }
        fs.renameSync(tmpPath, outPath);
        meta.compatStoredName = outName;
        meta.needsTranscode = false;
        writeJsonAtomic(MEDIA_INDEX_FILE, store.mediaFiles);
        res.json({
          ok: true,
          mediaId,
          compatStoredName: outName,
          url: `/api/media/compat/${encodeURIComponent(mediaId)}`,
          sizeBytes: totalBytes,
        });
      } catch {
        fs.unlink(tmpPath, () => {});
        res.status(500).json({ error: 'Failed to finalize transcoded file' });
      }
    });

    writeStream.on('error', () => {
      if (!aborted) {
        fs.unlink(tmpPath, () => {});
        res.status(500).json({ error: 'Failed to write transcoded file' });
      }
    });
  });

  app.head('/api/media/file/:mediaId', handleMediaServe);
  app.get('/api/media/file/:mediaId', handleMediaServe);
  app.head('/api/media/compat/:mediaId', handleCompatMediaServe);
  app.get('/api/media/compat/:mediaId', handleCompatMediaServe);

  // Distributed Task Binary Relay (fallback when WebRTC P2P is unavailable)
  app.post('/api/tasks/relay/:taskId', (req: Request, res: Response) => {
    const taskId = sanitizeMediaId(String(req.params.taskId || ''));
    if (!taskId) {
      res.status(400).json({ error: 'Invalid taskId' });
      return;
    }
    const mimeType = String(req.headers['content-type'] || 'application/octet-stream');
    const encodedName = String(req.headers['x-file-name'] || `${taskId}.bin`);
    let fileName = `${taskId}.bin`;
    try {
      fileName = decodeURIComponent(encodedName);
    } catch {
      fileName = encodedName;
    }
    const ext = inferExtension(fileName, mimeType) || '.bin';
    const targetPath = resolveSafeTaskRelayPath(taskId, ext);
    if (!targetPath) {
      res.status(400).json({ error: 'Invalid relay path' });
      return;
    }

    const MAX_RELAY_BYTES = 250 * 1024 * 1024;
    let totalBytes = 0;
    let aborted = false;
    const writeStream = fs.createWriteStream(targetPath);

    req.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_RELAY_BYTES) {
        aborted = true;
        writeStream.destroy();
        fs.unlink(targetPath, () => {});
        res.status(413).json({ error: 'Relay file exceeds 250MB limit' });
      }
    });

    req.pipe(writeStream);

    writeStream.on('finish', () => {
      if (aborted) return;
      taskRelayFiles.set(taskId, { filePath: targetPath, mimeType, fileName });
      const task = distributedTasks.find((t) => t.id === taskId);
      if (task) {
        task.transport = 'server_relay';
        task.updatedAt = new Date().toISOString();
        persistTasks();
        broadcast({ type: 'task:progress', task });
      }
      res.json({
        ok: true,
        taskId,
        sizeBytes: totalBytes,
        url: `/api/tasks/relay/${encodeURIComponent(taskId)}`,
      });
    });

    writeStream.on('error', () => {
      if (!aborted) {
        res.status(500).json({ error: 'Failed to store relay payload' });
      }
    });
  });

  app.get('/api/tasks/relay/:taskId', (req: Request, res: Response) => {
    const taskId = sanitizeMediaId(String(req.params.taskId || ''));
    if (!taskId) {
      res.status(400).json({ error: 'Invalid taskId' });
      return;
    }
    const entry = taskRelayFiles.get(taskId);
    if (!entry || !fs.existsSync(entry.filePath)) {
      res.status(404).json({ error: 'Relay payload not found' });
      return;
    }
    streamFileWithRange(req, res, entry.filePath, entry.mimeType || 'application/octet-stream');
  });

  // JSON Body Routes for Projects, Assets, Standby, Live Control, Tasks
  app.use('/api', express.json({ limit: '50mb' }));

  app.get('/api/tasks', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      tasks: distributedTasks,
      peers: getPeerList(),
    });
  });

  app.post('/api/tasks', (req: Request, res: Response) => {
    const type = req.body?.type === 'transcode_compat' ? 'transcode_compat' : 'align_offline';
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const initiatorClientId =
      typeof req.body?.initiatorClientId === 'string' ? req.body.initiatorClientId.slice(0, 64) : 'api';
    const initiatorLabel =
      typeof req.body?.initiatorLabel === 'string' ? req.body.initiatorLabel.slice(0, 48) : '外部终端';
    const assignedNodeId =
      typeof req.body?.assignedNodeId === 'string' ? req.body.assignedNodeId.slice(0, 64) : 'auto';
    const payload =
      req.body?.payload && typeof req.body.payload === 'object' ? req.body.payload : {};

    const task = createDistributedTask({
      id: typeof req.body?.id === 'string' ? req.body.id : undefined,
      type,
      title,
      initiatorClientId,
      initiatorLabel,
      assignedNodeId,
      payload,
    });
    res.json({ ok: true, task });
  });

  app.post('/api/tasks/:taskId/cancel', (req: Request, res: Response) => {
    const taskId = sanitizeMediaId(String(req.params.taskId || ''));
    const task = taskId ? distributedTasks.find((t) => t.id === taskId) : null;
    if (!task) {
      res.status(404).json({ error: 'Task not found' });
      return;
    }
    if (task.status === 'pending' || task.status === 'transferring' || task.status === 'running') {
      task.status = 'canceled';
      task.stageMessage = '已取消';
      task.updatedAt = new Date().toISOString();
      cleanupTaskRelayFile(task.id);
      persistTasks();
      broadcast({ type: 'task:canceled', task });
    }
    res.json({ ok: true, task });
  });

  app.post('/api/tasks/:taskId/retry', (req: Request, res: Response) => {
    const taskId = sanitizeMediaId(String(req.params.taskId || ''));
    const task = taskId ? distributedTasks.find((t) => t.id === taskId) : null;
    if (!task) {
      res.status(404).json({ error: 'Task not found' });
      return;
    }
    const preferred =
      typeof req.body?.assignedNodeId === 'string' ? req.body.assignedNodeId : undefined;
    const node = selectBestNodeForTask(task.type, task.payload.modelPresetId, preferred);
    task.assignedNodeId = node ? node.clientId : null;
    task.assignedNodeLabel = node ? node.label : null;
    task.status = 'pending';
    task.progress = 0;
    task.error = undefined;
    task.completedAt = undefined;
    task.stageMessage = node ? `已重新派发至 ${node.label}` : '等待可用节点接单';
    task.updatedAt = new Date().toISOString();
    persistTasks();
    broadcast({ type: 'task:progress', task });
    res.json({ ok: true, task });
  });

  app.delete('/api/tasks/history', (_req: Request, res: Response) => {
    distributedTasks = distributedTasks.filter(
      (t) => t.status === 'pending' || t.status === 'transferring' || t.status === 'running'
    );
    persistTasks();
    broadcast({ type: 'tasks:sync', tasks: distributedTasks });
    res.json({ ok: true, tasks: distributedTasks });
  });

  app.put('/api/projects', (req: Request, res: Response) => {
    const projects = req.body?.projects;
    const senderId = typeof req.body?.clientId === 'string' ? req.body.clientId : undefined;
    if (!Array.isArray(projects)) {
      res.status(400).json({ error: 'projects must be an array' });
      return;
    }
    store.projects = projects;
    store.revisions.projects += 1;
    writeJsonAtomic(PROJECTS_FILE, projects);
    broadcast(
      {
        type: 'sync:projects',
        projects,
        revision: store.revisions.projects,
        senderId,
      },
      senderId
    );
    res.json({ ok: true, revision: store.revisions.projects });
  });

  app.put('/api/assets', (req: Request, res: Response) => {
    const assets = req.body?.assets;
    const senderId = typeof req.body?.clientId === 'string' ? req.body.clientId : undefined;
    if (!Array.isArray(assets)) {
      res.status(400).json({ error: 'assets must be an array' });
      return;
    }
    store.assets = assets;
    store.revisions.assets += 1;
    writeJsonAtomic(ASSETS_FILE, assets);
    broadcast(
      {
        type: 'sync:assets',
        assets,
        revision: store.revisions.assets,
        senderId,
      },
      senderId
    );
    res.json({ ok: true, revision: store.revisions.assets });
  });

  app.get('/api/inputs', (_req: Request, res: Response) => {
    res.json({ ok: true, inputs: store.inputs, revision: store.revisions.inputs });
  });

  app.put('/api/inputs', (req: Request, res: Response) => {
    const inputs = req.body?.inputs;
    const senderId = typeof req.body?.clientId === 'string' ? req.body.clientId : undefined;
    if (!Array.isArray(inputs)) {
      res.status(400).json({ error: 'inputs must be an array' });
      return;
    }
    store.inputs = inputs;
    store.revisions.inputs += 1;
    writeJsonAtomic(INPUTS_FILE, inputs);
    broadcast(
      {
        type: 'sync:inputs',
        inputs,
        revision: store.revisions.inputs,
        senderId,
      },
      senderId
    );
    res.json({ ok: true, revision: store.revisions.inputs });
  });

  // Lyrics library persistence & sync
  app.get('/api/lyrics', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      lyrics: store.lyrics,
      lyricSync: store.lyricSync,
      revision: store.revisions.lyrics,
    });
  });

  app.put('/api/lyrics', (req: Request, res: Response) => {
    const lyrics = req.body?.lyrics;
    const senderId = typeof req.body?.clientId === 'string' ? req.body.clientId : undefined;
    if (!Array.isArray(lyrics)) {
      res.status(400).json({ error: 'lyrics must be an array' });
      return;
    }
    store.lyrics = lyrics;
    store.revisions.lyrics += 1;
    writeJsonAtomic(LYRICS_FILE, lyrics);
    broadcast(
      {
        type: 'sync:lyrics',
        lyrics,
        revision: store.revisions.lyrics,
        senderId,
      },
      senderId
    );
    res.json({ ok: true, revision: store.revisions.lyrics });
  });

  // Domestic / Offline ONNX Model & WASM Runtime Hosting
  const serveOrtWasmAsset = (req: Request, res: Response) => {
    const fileName = sanitizeModelFileName(String(req.params.fileName || ''));
    if (!fileName || (!fileName.endsWith('.wasm') && !fileName.endsWith('.mjs'))) {
      res.status(400).send('Invalid runtime asset name');
      return;
    }
    const runtimeDir = fs.existsSync(path.join(ORT_WASM_DIR, fileName))
      ? ORT_WASM_DIR
      : resolveOrtWasmDir();
    const targetPath = resolveSafePathInDir(runtimeDir, fileName);
    if (!targetPath || !fs.existsSync(targetPath)) {
      res.status(404).send('WASM runtime asset not found');
      return;
    }
    const stat = fs.statSync(targetPath);
    const mime = fileName.endsWith('.wasm')
      ? 'application/wasm'
      : 'application/javascript; charset=utf-8';
    res.setHeader('Content-Type', mime);
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    if (req.method === 'HEAD') {
      res.status(200).end();
      return;
    }
    fs.createReadStream(targetPath).pipe(res);
  };

  app.get('/api/models/ort-wasm/:fileName', serveOrtWasmAsset);
  app.get('/ort-wasm/:fileName', serveOrtWasmAsset);

  app.get('/api/models/status', (_req: Request, res: Response) => {
    const manifest = readModelManifest();
    const existingMap = new Map<string, number>();
    if (fs.existsSync(MODELS_DIR)) {
      for (const e of fs.readdirSync(MODELS_DIR, { withFileTypes: true })) {
        if (
          e.isFile() &&
          !e.name.endsWith('.tmp') &&
          !e.name.endsWith('.part') &&
          !e.name.endsWith('.state.json') &&
          !e.name.startsWith('.upload-')
        ) {
          const stat = fs.statSync(path.join(MODELS_DIR, e.name));
          if (stat.size > 0) existingMap.set(e.name, stat.size);
        }
      }
    }

    const runtimeDir = resolveOrtWasmDir();
    const ortWasmPath = resolveSafePathInDir(runtimeDir, 'ort-wasm-simd-threaded.wasm');
    const ortMjsPath = resolveSafePathInDir(runtimeDir, 'ort-wasm-simd-threaded.mjs');
    const ortWasmReady = Boolean(
      ortWasmPath && fs.existsSync(ortWasmPath) && ortMjsPath && fs.existsSync(ortMjsPath)
    );

    const presets = SERVER_MODEL_PRESETS.map((preset) => {
      const files = preset.files.map((f) => {
        const sizeBytes = existingMap.get(f.fileName) || 0;
        return {
          fileName: f.fileName,
          exists: sizeBytes > 0,
          sizeBytes,
        };
      });
      const allReady = files.every((f) => f.exists);
      const diskBytes = files.reduce((acc, f) => acc + f.sizeBytes, 0);
      const pullState = modelPullStates.get(preset.id);

      const status =
        pullState?.status === 'downloading'
          ? 'downloading'
          : allReady
            ? 'downloaded'
            : pullState?.status === 'error'
              ? 'error'
              : 'not_downloaded';

      return {
        id: preset.id,
        label: preset.label,
        approxTotalBytes: preset.approxTotalBytes,
        files,
        downloaded: allReady,
        status,
        progress:
          status === 'downloading'
            ? pullState?.progress || 0
            : allReady
              ? 100
              : 0,
        downloadedBytes:
          status === 'downloading'
            ? pullState?.downloadedBytes || diskBytes
            : diskBytes,
        totalBytes:
          status === 'downloading'
            ? pullState?.totalBytes || preset.approxTotalBytes
            : allReady
              ? diskBytes
              : preset.approxTotalBytes,
        speedBps: status === 'downloading' ? pullState?.speedBps || 0 : 0,
        currentFile: pullState?.currentFile,
        error: status === 'error' ? pullState?.error : undefined,
      };
    });

    const models = Array.from(existingMap.entries())
      .map(([fileName, sizeBytes]) => ({
        fileName,
        sizeBytes,
        purpose: manifest[fileName]?.purpose || 'general',
        pairedVocabName: manifest[fileName]?.pairedVocabName,
        url: `/api/models/${encodeURIComponent(fileName)}`,
      }))
      .sort((a, b) => a.fileName.localeCompare(b.fileName));

    res.json({ ok: true, ortWasmReady, presets, models });
  });

  app.post('/api/models/pull-preset', (req: Request, res: Response) => {
    const presetId = typeof req.body?.presetId === 'string' ? req.body.presetId.trim() : '';
    const preset = SERVER_MODEL_PRESETS.find((p) => p.id === presetId);
    if (!preset) {
      res.status(400).json({ error: '未知模型预设' });
      return;
    }

    const alreadyAllDownloaded = preset.files.every((f) => {
      const p = resolveSafePathInDir(MODELS_DIR, f.fileName);
      return Boolean(p && fs.existsSync(p) && fs.statSync(p).size > 0);
    });
    if (alreadyAllDownloaded) {
      const readyState: ServerModelPullState = {
        presetId: preset.id,
        status: 'downloaded',
        progress: 100,
        downloadedBytes: preset.files.reduce((acc, f) => {
          const p = resolveSafePathInDir(MODELS_DIR, f.fileName);
          return acc + (p && fs.existsSync(p) ? fs.statSync(p).size : 0);
        }, 0),
        totalBytes: preset.approxTotalBytes,
        updatedAt: new Date().toISOString(),
      };
      modelPullStates.set(preset.id, readyState);
      res.json({ ok: true, alreadyReady: true, state: readyState });
      return;
    }

    if (!activeModelPullPromises.has(preset.id)) {
      const initialState: ServerModelPullState = {
        presetId: preset.id,
        status: 'downloading',
        progress: 2,
        downloadedBytes: 0,
        totalBytes: preset.approxTotalBytes,
        currentFile: preset.files[0]?.fileName,
        updatedAt: new Date().toISOString(),
      };
      modelPullStates.set(preset.id, initialState);
      broadcast({ type: 'model:pull_progress', ...initialState });

      const job = (async () => {
        try {
          let completedPrefixBytes = 0;
          const totalApprox = preset.files.reduce((acc, f) => acc + f.approxBytes, 0) || 1;
          let speedWindowStart = Date.now();
          let speedWindowBytes = 0;
          let latestSpeedBps = 0;

          for (const spec of preset.files) {
            const p = resolveSafePathInDir(MODELS_DIR, spec.fileName);
            if (p && fs.existsSync(p) && fs.statSync(p).size > 0) {
              completedPrefixBytes += fs.statSync(p).size;
              continue;
            }
            const fileDownloaded = await downloadModelFileFromMirrors(
              spec.urls,
              spec.fileName,
              (received, contentLen) => {
                const denom = Math.max(totalApprox, completedPrefixBytes + (contentLen || spec.approxBytes));
                const totalSoFar = completedPrefixBytes + received;
                const now = Date.now();
                const dtMs = now - speedWindowStart;
                if (dtMs >= 600) {
                  latestSpeedBps = Math.max(0, Math.round(((totalSoFar - speedWindowBytes) * 1000) / dtMs));
                  speedWindowStart = now;
                  speedWindowBytes = totalSoFar;
                }
                const pct = Math.min(99, Math.max(2, Math.round((totalSoFar / denom) * 100)));
                const st: ServerModelPullState = {
                  presetId: preset.id,
                  status: 'downloading',
                  progress: pct,
                  downloadedBytes: totalSoFar,
                  totalBytes: denom,
                  speedBps: latestSpeedBps,
                  currentFile: spec.fileName,
                  updatedAt: new Date().toISOString(),
                };
                modelPullStates.set(preset.id, st);
                broadcast({ type: 'model:pull_progress', ...st });
              },
              { isTrustedPreset: true, approxBytes: spec.approxBytes }
            );
            completedPrefixBytes += fileDownloaded;
          }

          const doneState: ServerModelPullState = {
            presetId: preset.id,
            status: 'downloaded',
            progress: 100,
            downloadedBytes: completedPrefixBytes,
            totalBytes: completedPrefixBytes,
            updatedAt: new Date().toISOString(),
          };
          modelPullStates.set(preset.id, doneState);
          broadcast({ type: 'model:pull_progress', ...doneState });
        } catch (err) {
          const msg = err instanceof Error ? err.message : '拉取失败';
          const errState: ServerModelPullState = {
            presetId: preset.id,
            status: 'error',
            progress: 0,
            downloadedBytes: 0,
            totalBytes: preset.approxTotalBytes,
            error: msg,
            updatedAt: new Date().toISOString(),
          };
          modelPullStates.set(preset.id, errState);
          broadcast({ type: 'model:pull_progress', ...errState });
        } finally {
          activeModelPullPromises.delete(preset.id);
        }
      })();
      activeModelPullPromises.set(preset.id, job);
    }

    res.status(202).json({
      ok: true,
      started: true,
      state: modelPullStates.get(preset.id),
    });
  });

  app.get('/api/models', (_req: Request, res: Response) => {
    if (!fs.existsSync(MODELS_DIR)) {
      res.json({ ok: true, models: [] });
      return;
    }
    const manifest = readModelManifest();
    const entries = fs.readdirSync(MODELS_DIR, { withFileTypes: true });
    const models = entries
      .filter(
        (e) =>
          e.isFile() &&
          !e.name.endsWith('.tmp') &&
          !e.name.endsWith('.part') &&
          !e.name.endsWith('.state.json') &&
          !e.name.startsWith('.upload-')
      )
      .map((e) => {
        const full = path.join(MODELS_DIR, e.name);
        const stat = fs.statSync(full);
        return {
          fileName: e.name,
          sizeBytes: stat.size,
          purpose: manifest[e.name]?.purpose || 'general',
          pairedVocabName: manifest[e.name]?.pairedVocabName,
          updatedAt: stat.mtime.toISOString(),
          url: `/api/models/${encodeURIComponent(e.name)}`,
        };
      })
      .sort((a, b) => a.fileName.localeCompare(b.fileName));
    res.json({ ok: true, models });
  });

  // Resumable chunked model upload (requires purpose)
  app.post('/api/models/upload/init', (req: Request, res: Response) => {
    const uploadId = typeof req.body?.uploadId === 'string' ? req.body.uploadId.trim() : '';
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(uploadId)) {
      res.status(400).json({ error: '无效的 uploadId' });
      return;
    }
    const fileName = sanitizeModelFileName(String(req.body?.fileName || ''));
    if (!fileName) {
      res.status(400).json({ error: '模型文件名无效，仅支持 .onnx/.json/.txt/.vocab/.bin' });
      return;
    }
    const purpose = normalizeModelPurpose(req.body?.purpose);
    if (!purpose) {
      res.status(400).json({ error: '上传模型必须指定用途' });
      return;
    }
    const totalSize = Number(req.body?.totalSize || 0);
    const MAX_MODEL_BYTES = 1500 * 1024 * 1024;
    if (!Number.isFinite(totalSize) || totalSize <= 0 || totalSize > MAX_MODEL_BYTES) {
      res.status(400).json({ error: '模型大小必须在 1B - 1.5GB 之间' });
      return;
    }
    const pairedVocabName =
      typeof req.body?.pairedVocabName === 'string'
        ? sanitizeModelFileName(req.body.pairedVocabName) || undefined
        : undefined;

    fs.mkdirSync(MODELS_DIR, { recursive: true });
    const partPath = resolveSafePathInDir(MODELS_DIR, `.upload-${uploadId}.part`);
    const metaPath = resolveSafePathInDir(MODELS_DIR, `.upload-${uploadId}.json`);
    if (!partPath || !metaPath) {
      res.status(400).json({ error: '无效上传路径' });
      return;
    }

    let uploadedBytes = 0;
    const prevMeta = readJsonSafe<{
      fileName?: string;
      totalSize?: number;
      purpose?: ServerModelPurpose;
    }>(metaPath, {});

    if (
      prevMeta.fileName === fileName &&
      prevMeta.totalSize === totalSize &&
      fs.existsSync(partPath)
    ) {
      const statSize = fs.statSync(partPath).size;
      if (statSize <= totalSize) {
        uploadedBytes = statSize;
      } else {
        fs.unlinkSync(partPath);
      }
    } else {
      if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
      fs.writeFileSync(partPath, Buffer.alloc(0));
    }

    writeJsonAtomic(metaPath, {
      uploadId,
      fileName,
      totalSize,
      purpose,
      pairedVocabName,
      updatedAt: new Date().toISOString(),
    });

    res.json({
      ok: true,
      uploadId,
      fileName,
      totalSize,
      purpose,
      uploadedBytes,
      chunkSize: 4 * 1024 * 1024,
    });
  });

  app.put('/api/models/upload/chunk', (req: Request, res: Response) => {
    const uploadId = String(req.headers['x-upload-id'] || req.query.uploadId || '').trim();
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(uploadId)) {
      res.status(400).json({ error: '无效的 uploadId' });
      return;
    }
    const offset = Number(req.headers['x-offset'] ?? req.query.offset);
    if (!Number.isInteger(offset) || offset < 0) {
      res.status(400).json({ error: '无效分片偏移量' });
      return;
    }

    const partPath = resolveSafePathInDir(MODELS_DIR, `.upload-${uploadId}.part`);
    const metaPath = resolveSafePathInDir(MODELS_DIR, `.upload-${uploadId}.json`);
    if (!partPath || !metaPath || !fs.existsSync(metaPath)) {
      res.status(404).json({ error: '上传会话不存在或已过期' });
      return;
    }

    const meta = readJsonSafe<{ totalSize?: number }>(metaPath, {});
    const totalSize = Number(meta.totalSize || 0);
    const currentOffset = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0;
    if (offset !== currentOffset) {
      res.status(409).json({ error: '分片偏移量不一致，请从当前进度续传', currentOffset });
      return;
    }

    const MAX_CHUNK_BYTES = 8 * 1024 * 1024;
    let chunkBytes = 0;
    let aborted = false;
    const writeStream = fs.createWriteStream(partPath, { flags: 'a' });

    req.on('data', (chunk: Buffer) => {
      chunkBytes += chunk.length;
      if (chunkBytes > MAX_CHUNK_BYTES || currentOffset + chunkBytes > totalSize) {
        aborted = true;
        writeStream.destroy();
        if (!res.headersSent) {
          res.status(413).json({ error: '分片超出允许大小限制' });
        }
      }
    });

    req.pipe(writeStream);
    writeStream.on('finish', () => {
      if (aborted) return;
      const newSize = fs.existsSync(partPath) ? fs.statSync(partPath).size : currentOffset + chunkBytes;
      res.json({ ok: true, uploadId, uploadedBytes: newSize });
    });
    writeStream.on('error', () => {
      if (!aborted && !res.headersSent) {
        res.status(500).json({ error: '写入分片失败' });
      }
    });
  });

  app.post('/api/models/upload/complete', (req: Request, res: Response) => {
    const uploadId = typeof req.body?.uploadId === 'string' ? req.body.uploadId.trim() : '';
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(uploadId)) {
      res.status(400).json({ error: '无效的 uploadId' });
      return;
    }
    const partPath = resolveSafePathInDir(MODELS_DIR, `.upload-${uploadId}.part`);
    const metaPath = resolveSafePathInDir(MODELS_DIR, `.upload-${uploadId}.json`);
    if (!partPath || !metaPath || !fs.existsSync(metaPath) || !fs.existsSync(partPath)) {
      res.status(404).json({ error: '上传会话不存在' });
      return;
    }
    const meta = readJsonSafe<{
      fileName?: string;
      totalSize?: number;
      purpose?: ServerModelPurpose;
      pairedVocabName?: string;
    }>(metaPath, {});
    const fileName = sanitizeModelFileName(String(meta.fileName || ''));
    const purpose = normalizeModelPurpose(meta.purpose);
    if (!fileName || !purpose) {
      res.status(400).json({ error: '上传元数据无效' });
      return;
    }
    const actualSize = fs.statSync(partPath).size;
    if (actualSize !== meta.totalSize) {
      res.status(400).json({
        error: `文件大小校验未通过 (${actualSize}/${meta.totalSize})`,
        uploadedBytes: actualSize,
      });
      return;
    }
    const targetPath = resolveSafePathInDir(MODELS_DIR, fileName);
    if (!targetPath) {
      res.status(400).json({ error: '目标存储路径无效' });
      return;
    }

    fs.renameSync(partPath, targetPath);
    fs.unlinkSync(metaPath);

    const nowIso = new Date().toISOString();
    saveModelManifestEntry({
      fileName,
      purpose,
      sizeBytes: actualSize,
      updatedAt: nowIso,
      pairedVocabName: meta.pairedVocabName,
    });

    res.json({
      ok: true,
      fileName,
      purpose,
      sizeBytes: actualSize,
      url: `/api/models/${encodeURIComponent(fileName)}`,
    });
  });

  app.post('/api/models/upload', (req: Request, res: Response) => {
    const encodedName = String(req.headers['x-file-name'] || req.query.fileName || '');
    let rawName = encodedName;
    try {
      rawName = decodeURIComponent(encodedName);
    } catch {
      rawName = encodedName;
    }
    const fileName = sanitizeModelFileName(rawName);
    if (!fileName) {
      res.status(400).json({ error: '模型文件名无效，仅支持 .onnx/.json/.txt/.vocab/.bin' });
      return;
    }
    const purpose =
      normalizeModelPurpose(req.headers['x-model-purpose'] || req.query.purpose) || 'general';
    const targetPath = resolveSafePathInDir(MODELS_DIR, fileName);
    if (!targetPath) {
      res.status(400).json({ error: '无效模型存储路径' });
      return;
    }
    const tmpPath = `${targetPath}.tmp`;
    const MAX_MODEL_BYTES = 1500 * 1024 * 1024;
    let totalBytes = 0;
    let aborted = false;
    const writeStream = fs.createWriteStream(tmpPath);

    req.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_MODEL_BYTES) {
        aborted = true;
        writeStream.destroy();
        fs.unlink(tmpPath, () => {});
        res.status(413).json({ error: '模型文件超过 1.5GB 限制' });
      }
    });

    req.pipe(writeStream);
    writeStream.on('finish', () => {
      if (aborted) return;
      fs.renameSync(tmpPath, targetPath);
      saveModelManifestEntry({
        fileName,
        purpose,
        sizeBytes: totalBytes,
        updatedAt: new Date().toISOString(),
      });
      res.json({
        ok: true,
        fileName,
        purpose,
        sizeBytes: totalBytes,
        url: `/api/models/${encodeURIComponent(fileName)}`,
      });
    });
    writeStream.on('error', () => {
      if (!aborted) {
        res.status(500).json({ error: '写入模型文件失败' });
      }
    });
  });

  app.patch('/api/models/:fileName/purpose', (req: Request, res: Response) => {
    const fileName = sanitizeModelFileName(String(req.params.fileName || ''));
    if (!fileName) {
      res.status(400).json({ error: 'Invalid model filename' });
      return;
    }
    const purpose = normalizeModelPurpose(req.body?.purpose);
    if (!purpose) {
      res.status(400).json({ error: '模型用途无效' });
      return;
    }
    const targetPath = resolveSafePathInDir(MODELS_DIR, fileName);
    if (!targetPath || !fs.existsSync(targetPath)) {
      res.status(404).json({ error: '模型文件不存在' });
      return;
    }
    const stat = fs.statSync(targetPath);
    saveModelManifestEntry({
      fileName,
      purpose,
      sizeBytes: stat.size,
      updatedAt: new Date().toISOString(),
    });
    res.json({ ok: true, fileName, purpose });
  });

  app.post('/api/models/pull', async (req: Request, res: Response) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    const requestedName =
      typeof req.body?.fileName === 'string' && req.body.fileName.trim()
        ? req.body.fileName.trim()
        : path.basename(rawUrl.split('?')[0] || 'silero-vad-v5.onnx');
    const purpose = normalizeModelPurpose(req.body?.purpose) || 'general';

    try {
      validateDomesticModelUrl(rawUrl);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '下载地址无效' });
      return;
    }

    const fileName = sanitizeModelFileName(requestedName);
    if (!fileName) {
      res.status(400).json({ error: '目标文件名无效' });
      return;
    }

    try {
      const downloaded = await downloadModelFileFromMirrors([rawUrl], fileName, (received, total) => {
        const pct = total > 0 ? Math.min(99, Math.round((received / total) * 100)) : 50;
        broadcast({
          type: 'model:pull_progress',
          presetId: fileName,
          status: 'downloading',
          progress: pct,
          downloadedBytes: received,
          totalBytes: total || received,
          currentFile: fileName,
          updatedAt: new Date().toISOString(),
        });
      });
      saveModelManifestEntry({
        fileName,
        purpose,
        sizeBytes: downloaded,
        updatedAt: new Date().toISOString(),
      });
      broadcast({
        type: 'model:pull_progress',
        presetId: fileName,
        status: 'downloaded',
        progress: 100,
        downloadedBytes: downloaded,
        totalBytes: downloaded,
        currentFile: fileName,
        updatedAt: new Date().toISOString(),
      });
      res.json({
        ok: true,
        fileName,
        purpose,
        sizeBytes: downloaded,
        url: `/api/models/${encodeURIComponent(fileName)}`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '拉取模型失败';
      const status = msg.includes('不允许') || msg.includes('HTTPS') ? 403 : 502;
      res.status(status).json({ error: msg });
    }
  });

  app.get('/api/models/:fileName', (req: Request, res: Response) => {
    const fileName = sanitizeModelFileName(String(req.params.fileName || ''));
    if (!fileName) {
      res.status(400).send('Invalid model filename');
      return;
    }
    const targetPath = resolveSafePathInDir(MODELS_DIR, fileName);
    if (!targetPath || !fs.existsSync(targetPath) || !fs.statSync(targetPath).isFile()) {
      res.status(404).send('Model not found');
      return;
    }
    const stat = fs.statSync(targetPath);
    const totalSize = stat.size;
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');

    const rangeHeader = req.headers.range;
    if (rangeHeader && totalSize > 0) {
      const m = rangeHeader.match(/bytes=(\d+)-(\d*)/);
      if (m) {
        const start = Number(m[1]);
        const end = m[2] ? Math.min(totalSize - 1, Number(m[2])) : totalSize - 1;
        if (Number.isNaN(start) || start >= totalSize || end < start) {
          res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
          return;
        }
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
        res.setHeader('Content-Length', String(end - start + 1));
        fs.createReadStream(targetPath, { start, end }).pipe(res);
        return;
      }
    }

    res.setHeader('Content-Length', String(totalSize));
    fs.createReadStream(targetPath).pipe(res);
  });

  app.delete('/api/models/:fileName', (req: Request, res: Response) => {
    const fileName = sanitizeModelFileName(String(req.params.fileName || ''));
    if (!fileName) {
      res.status(400).json({ error: 'Invalid model filename' });
      return;
    }
    const targetPath = resolveSafePathInDir(MODELS_DIR, fileName);
    if (targetPath && fs.existsSync(targetPath)) {
      fs.unlinkSync(targetPath);
    }
    deleteModelManifestEntry(fileName);
    res.json({ ok: true });
  });

  app.delete('/api/media/:mediaId', async (req: Request, res: Response) => {
    const mediaId = sanitizeMediaId(String(req.params.mediaId || ''));
    if (!mediaId) {
      res.status(400).json({ error: 'Invalid mediaId' });
      return;
    }
    const meta = store.mediaFiles[mediaId];
    if (meta) {
      const filePath = resolveSafeMediaPath(meta.storedName);
      if (filePath && fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
      if (meta.compatStoredName) {
        const compatPath = resolveSafeCompatPath(meta.compatStoredName);
        if (compatPath && fs.existsSync(compatPath)) {
          fs.unlinkSync(compatPath);
        }
      }
      delete store.mediaFiles[mediaId];
      writeJsonAtomic(MEDIA_INDEX_FILE, store.mediaFiles);
    }
    const bundleDir = path.resolve(HTML_BUNDLES_DIR, mediaId);
    if (bundleDir.startsWith(HTML_BUNDLES_DIR + path.sep) && fs.existsSync(bundleDir)) {
      fs.rmSync(bundleDir, { recursive: true, force: true });
    }
    await stopDedicatedHtmlPort(mediaId);
    const servicesMap = readHtmlServices();
    if (servicesMap[mediaId]) {
      delete servicesMap[mediaId];
      writeHtmlServices(servicesMap);
    }
    res.json({ ok: true });
  });

  app.put('/api/standby', (req: Request, res: Response) => {
    const config = sanitizeStandby((req.body?.standbyConfig || req.body || {}) as Partial<StandbyConfig>);
    const senderId = typeof req.body?.clientId === 'string' ? req.body.clientId : undefined;
    store.standbyConfig = config;
    store.revisions.standby += 1;
    writeJsonAtomic(STANDBY_FILE, config);
    broadcast(
      {
        type: 'sync:standby',
        standbyConfig: config,
        revision: store.revisions.standby,
        senderId,
      },
      senderId
    );
    res.json({ ok: true, standbyConfig: config, revision: store.revisions.standby });
  });

  app.put('/api/live', (req: Request, res: Response) => {
    const patch = (req.body?.patch || req.body || {}) as Partial<LiveControlState>;
    const sourceMode: AppMode =
      req.body?.sourceMode === 'screen'
        ? 'screen'
        : req.body?.sourceMode === 'remote'
          ? 'remote'
          : 'director';
    const senderId = typeof req.body?.clientId === 'string' ? req.body.clientId : undefined;
    const next = applyLivePatch(patch, sourceMode);
    broadcast(
      {
        type: 'sync:live',
        liveState: next,
        senderId,
      },
      senderId
    );
    res.json({ ok: true, liveState: next });
  });

  // ---- Screen & Remote Recording API ----
  const recordings: ServerRecordingSession[] = (() => {
    const raw = readJsonSafe<ServerRecordingSession[]>(RECORDINGS_INDEX_FILE, []);
    if (!Array.isArray(raw)) return [];
    let dirty = false;
    const nowIso = new Date().toISOString();
    const cleaned = raw.map((r) => {
      if (
        r.status === 'awaiting_consent' ||
        r.status === 'recording' ||
        r.status === 'uploading' ||
        r.status === 'processing'
      ) {
        dirty = true;
        return {
          ...r,
          status: 'failed' as const,
          error: '服务重启中断',
          updatedAt: nowIso,
        };
      }
      return r;
    });
    if (dirty) {
      writeJsonAtomic(RECORDINGS_INDEX_FILE, cleaned);
    }
    return cleaned;
  })();

  const recordingBroadcastTs = new Map<string, number>();

  function persistRecordings(): void {
    writeJsonAtomic(RECORDINGS_INDEX_FILE, recordings.slice(0, 200));
  }

  function sanitizeRecordingSessionForPublic(r: ServerRecordingSession) {
    const { storedFileName: _ignored, ...pub } = r;
    return pub;
  }

  function getPublicRecordingsList() {
    return recordings
      .slice()
      .sort((a, b) => (b.startedAt || '').localeCompare(a.startedAt || ''))
      .map(sanitizeRecordingSessionForPublic);
  }

  function emitRecordingUpdated(rec: ServerRecordingSession, force = false): void {
    const now = Date.now();
    const last = recordingBroadcastTs.get(rec.id) || 0;
    if (!force && now - last < 900) return;
    recordingBroadcastTs.set(rec.id, now);
    broadcast({
      type: 'recording:updated',
      recording: sanitizeRecordingSessionForPublic(rec),
    });
  }

  function buildRecordingFileName(targetLabel: string, ext: 'mp4' | 'webm', d = new Date()): string {
    const pad = (n: number) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    const safeLabel =
      String(targetLabel || '屏幕')
        .replace(/[\\/:*?"<>|\r\n]+/g, '_')
        .trim()
        .slice(0, 32) || '屏幕';
    return `${safeLabel}-${stamp}.${ext}`;
  }

  function resolveRecordingPartPath(id: string): string | null {
    const safeId = sanitizeMediaId(id);
    if (!safeId) return null;
    return resolveSafePathInDir(RECORDINGS_DIR, `.rec-${safeId}.part`);
  }

  function resolveRecordingStoredPath(storedName: string): string | null {
    if (!storedName) return null;
    return resolveSafePathInDir(RECORDINGS_DIR, storedName);
  }

  function checkFfmpegAvailable(): boolean {
    try {
      const r = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' });
      return r.status === 0;
    } catch {
      return false;
    }
  }

  const HAS_FFMPEG = checkFfmpegAvailable();

  function runFfmpeg(args: string[]): Promise<void> {
    return new Promise((resolve, reject) => {
      const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
      let stderrTail = '';
      proc.stderr.on('data', (chunk: Buffer) => {
        stderrTail = (stderrTail + chunk.toString('utf8')).slice(-800);
      });
      proc.on('error', (err) => reject(err));
      proc.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(stderrTail.trim() || `ffmpeg exited ${code}`));
      });
    });
  }

  async function finalizeRecordingFile(rec: ServerRecordingSession): Promise<void> {
    const partPath = resolveRecordingPartPath(rec.id);
    if (!partPath || !fs.existsSync(partPath)) {
      rec.status = 'failed';
      rec.error = '未收到录制数据';
      rec.updatedAt = new Date().toISOString();
      persistRecordings();
      emitRecordingUpdated(rec, true);
      return;
    }

    const partStat = fs.statSync(partPath);
    if (partStat.size < 256) {
      try {
        fs.unlinkSync(partPath);
      } catch {
        // Ignore cleanup
      }
      rec.status = 'failed';
      rec.error = '录制文件为空';
      rec.updatedAt = new Date().toISOString();
      persistRecordings();
      emitRecordingUpdated(rec, true);
      return;
    }

    const rawMime = (rec.rawMimeType || '').toLowerCase();
    const rawIsMp4 = rawMime.includes('mp4');
    const rawExt: 'mp4' | 'webm' = rawIsMp4 ? 'mp4' : 'webm';
    const wantMp4 = rec.format === 'mp4' || (rec.format === 'auto' && rawIsMp4);
    const targetExt: 'mp4' | 'webm' = wantMp4 ? 'mp4' : 'webm';

    rec.status = 'processing';
    rec.sizeBytes = partStat.size;
    rec.updatedAt = new Date().toISOString();
    emitRecordingUpdated(rec, true);

    const outStored = `rec-${rec.id}.${targetExt}`;
    const outPath = resolveRecordingStoredPath(outStored);
    if (!outPath) {
      rec.status = 'failed';
      rec.error = '输出路径无效';
      rec.updatedAt = new Date().toISOString();
      persistRecordings();
      emitRecordingUpdated(rec, true);
      return;
    }

    let finalExt: 'mp4' | 'webm' = targetExt;
    let finalStored = outStored;
    let finalPath = outPath;

    try {
      if (HAS_FFMPEG) {
        if (targetExt === 'mp4' && !rawIsMp4) {
          // Convert WebM recording to universal H.264/AAC MP4 with faststart
          await runFfmpeg([
            '-y',
            '-i',
            partPath,
            '-c:v',
            'libx264',
            '-preset',
            'veryfast',
            '-crf',
            '22',
            '-pix_fmt',
            'yuv420p',
            '-c:a',
            'aac',
            '-b:a',
            '128k',
            '-movflags',
            '+faststart',
            outPath,
          ]);
        } else if (targetExt === 'mp4' && rawIsMp4) {
          await runFfmpeg([
            '-y',
            '-i',
            partPath,
            '-c',
            'copy',
            '-movflags',
            '+faststart',
            outPath,
          ]);
        } else {
          // Remux WebM to write duration/cues header for proper seeking
          await runFfmpeg(['-y', '-i', partPath, '-c', 'copy', outPath]);
        }
        try {
          fs.unlinkSync(partPath);
        } catch {
          // Ignore cleanup
        }
      } else {
        // No ffmpeg: keep original container directly
        finalExt = rawExt;
        finalStored = `rec-${rec.id}.${finalExt}`;
        finalPath = resolveRecordingStoredPath(finalStored) || outPath;
        fs.renameSync(partPath, finalPath);
      }
    } catch {
      // Fallback: try video-only remux if audio stream caused error, or preserve raw file
      let recovered = false;
      if (HAS_FFMPEG && targetExt === 'mp4' && !rawIsMp4) {
        try {
          await runFfmpeg([
            '-y',
            '-i',
            partPath,
            '-c:v',
            'libx264',
            '-preset',
            'veryfast',
            '-crf',
            '22',
            '-pix_fmt',
            'yuv420p',
            '-an',
            '-movflags',
            '+faststart',
            outPath,
          ]);
          try {
            fs.unlinkSync(partPath);
          } catch {
            // Ignore
          }
          recovered = true;
        } catch {
          recovered = false;
        }
      }
      if (!recovered) {
        finalExt = rawExt;
        finalStored = `rec-${rec.id}.${finalExt}`;
        finalPath = resolveRecordingStoredPath(finalStored) || outPath;
        try {
          if (fs.existsSync(partPath)) {
            fs.renameSync(partPath, finalPath);
            recovered = true;
          }
        } catch {
          recovered = false;
        }
      }
      if (!recovered) {
        rec.status = 'failed';
        rec.error = '视频封装失败';
        rec.updatedAt = new Date().toISOString();
        persistRecordings();
        emitRecordingUpdated(rec, true);
        return;
      }
    }

    const finalStat = fs.existsSync(finalPath) ? fs.statSync(finalPath) : null;
    if (!finalStat || finalStat.size < 256) {
      rec.status = 'failed';
      rec.error = '导出文件损坏';
      rec.updatedAt = new Date().toISOString();
      persistRecordings();
      emitRecordingUpdated(rec, true);
      return;
    }

    rec.status = 'ready';
    rec.fileExt = finalExt;
    rec.mimeType = finalExt === 'mp4' ? 'video/mp4' : 'video/webm';
    rec.fileName = buildRecordingFileName(rec.targetLabel, finalExt, new Date(rec.startedAt));
    rec.storedFileName = finalStored;
    rec.fileUrl = `/api/recordings/file/${encodeURIComponent(rec.id)}`;
    rec.sizeBytes = finalStat.size;
    rec.error = undefined;
    rec.updatedAt = new Date().toISOString();
    persistRecordings();
    emitRecordingUpdated(rec, true);
    broadcast({ type: 'recording:list', recordings: getPublicRecordingsList() });
  }

  function createRecordingSessionRecord(params: {
    targetClientId: string;
    targetMode: AppMode;
    targetLabel: string;
    requestedByClientId: string;
    requestedByLabel: string;
    format?: string;
    fps?: number;
    bitrateMbps?: number;
    includeAudio?: boolean;
    initialStatus?: ServerRecordingStatus;
    rawMimeType?: string;
  }): ServerRecordingSession {
    const id = `rec_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const format: ServerRecordingFormat =
      params.format === 'mp4' || params.format === 'webm' ? params.format : 'auto';
    const fps: 30 | 60 = params.fps === 60 ? 60 : 30;
    const bitrateMbps: 2.5 | 6 | 10 =
      params.bitrateMbps === 2.5 || params.bitrateMbps === 10 ? params.bitrateMbps : 6;
    const ext: 'mp4' | 'webm' = format === 'webm' ? 'webm' : 'mp4';
    const nowIso = new Date().toISOString();
    const rec: ServerRecordingSession = {
      id,
      targetClientId: params.targetClientId,
      targetMode: params.targetMode,
      targetLabel: params.targetLabel,
      requestedByClientId: params.requestedByClientId,
      requestedByLabel: params.requestedByLabel,
      format,
      fps,
      bitrateMbps,
      includeAudio: params.includeAudio !== false,
      status: params.initialStatus || 'awaiting_consent',
      startedAt: nowIso,
      recordingStartedAt: params.initialStatus === 'recording' ? nowIso : undefined,
      durationSec: 0,
      sizeBytes: 0,
      mimeType: ext === 'mp4' ? 'video/mp4' : 'video/webm',
      rawMimeType: params.rawMimeType,
      fileName: buildRecordingFileName(params.targetLabel, ext),
      fileExt: ext,
      updatedAt: nowIso,
    };
    recordings.unshift(rec);
    persistRecordings();
    return rec;
  }

  app.get('/api/recordings', (_req: Request, res: Response) => {
    res.json({ ok: true, hasFfmpeg: HAS_FFMPEG, recordings: getPublicRecordingsList() });
  });

  app.post('/api/recordings/local/init', (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const clientId = typeof body.clientId === 'string' ? body.clientId.slice(0, 64) : 'local';
    const targetLabel =
      typeof body.targetLabel === 'string' && body.targetLabel.trim()
        ? body.targetLabel.trim().slice(0, 48)
        : '本机窗口';
    const rawMimeType =
      typeof body.rawMimeType === 'string' ? body.rawMimeType.slice(0, 120) : 'video/webm';
    const rec = createRecordingSessionRecord({
      targetClientId: clientId,
      targetMode: 'director',
      targetLabel,
      requestedByClientId: clientId,
      requestedByLabel: '导播台',
      format: typeof body.format === 'string' ? body.format : 'mp4',
      fps: typeof body.fps === 'number' ? body.fps : 30,
      bitrateMbps: typeof body.bitrateMbps === 'number' ? body.bitrateMbps : 6,
      includeAudio: body.includeAudio !== false,
      initialStatus: 'recording',
      rawMimeType,
    });
    const partPath = resolveRecordingPartPath(rec.id);
    if (partPath) {
      fs.writeFileSync(partPath, Buffer.alloc(0));
    }
    emitRecordingUpdated(rec, true);
    res.json({ ok: true, recording: sanitizeRecordingSessionForPublic(rec) });
  });

  app.post('/api/recordings/:id/init', (req: Request, res: Response) => {
    const id = sanitizeMediaId(String(req.params.id || ''));
    if (!id) {
      res.status(400).json({ error: '无效的录制 ID' });
      return;
    }
    const rec = recordings.find((r) => r.id === id);
    if (!rec) {
      res.status(404).json({ error: '录制会话不存在' });
      return;
    }
    const rawMimeType =
      typeof req.body?.rawMimeType === 'string'
        ? req.body.rawMimeType.slice(0, 120)
        : rec.rawMimeType || 'video/webm';
    const partPath = resolveRecordingPartPath(rec.id);
    if (!partPath) {
      res.status(400).json({ error: '路径无效' });
      return;
    }
    fs.writeFileSync(partPath, Buffer.alloc(0));
    const nowIso = new Date().toISOString();
    rec.rawMimeType = rawMimeType;
    rec.status = 'recording';
    rec.recordingStartedAt = nowIso;
    rec.sizeBytes = 0;
    rec.durationSec = 0;
    rec.updatedAt = nowIso;
    persistRecordings();
    emitRecordingUpdated(rec, true);
    res.json({ ok: true, recording: sanitizeRecordingSessionForPublic(rec) });
  });

  app.put('/api/recordings/:id/chunk', (req: Request, res: Response) => {
    const id = sanitizeMediaId(String(req.params.id || ''));
    if (!id) {
      res.status(400).json({ error: '无效的录制 ID' });
      return;
    }
    const rec = recordings.find((r) => r.id === id);
    if (!rec) {
      res.status(404).json({ error: '录制会话不存在' });
      return;
    }
    const partPath = resolveRecordingPartPath(rec.id);
    if (!partPath) {
      res.status(400).json({ error: '路径无效' });
      return;
    }
    const durHeader = Number(req.headers['x-duration-sec']);
    if (Number.isFinite(durHeader) && durHeader >= 0) {
      rec.durationSec = Math.max(rec.durationSec, durHeader);
    }

    const MAX_CHUNK_BYTES = 32 * 1024 * 1024;
    const MAX_TOTAL_BYTES = 4 * 1024 * 1024 * 1024;
    const currentSize = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0;
    let chunkBytes = 0;
    let aborted = false;
    const writeStream = fs.createWriteStream(partPath, { flags: 'a' });

    req.on('data', (chunk: Buffer) => {
      chunkBytes += chunk.length;
      if (chunkBytes > MAX_CHUNK_BYTES || currentSize + chunkBytes > MAX_TOTAL_BYTES) {
        aborted = true;
        writeStream.destroy();
        if (!res.headersSent) {
          res.status(413).json({ error: '录制文件超出容量上限' });
        }
      }
    });

    req.pipe(writeStream);
    writeStream.on('finish', () => {
      if (aborted) return;
      const newSize = fs.existsSync(partPath) ? fs.statSync(partPath).size : currentSize + chunkBytes;
      rec.sizeBytes = newSize;
      rec.updatedAt = new Date().toISOString();
      emitRecordingUpdated(rec, false);
      res.json({ ok: true, id: rec.id, sizeBytes: newSize, durationSec: rec.durationSec });
    });
    writeStream.on('error', () => {
      if (!aborted && !res.headersSent) {
        res.status(500).json({ error: '写入录制分片失败' });
      }
    });
  });

  app.post('/api/recordings/:id/complete', (req: Request, res: Response) => {
    const id = sanitizeMediaId(String(req.params.id || ''));
    if (!id) {
      res.status(400).json({ error: '无效的录制 ID' });
      return;
    }
    const rec = recordings.find((r) => r.id === id);
    if (!rec) {
      res.status(404).json({ error: '录制会话不存在' });
      return;
    }
    if (rec.status === 'ready' || rec.status === 'processing') {
      res.json({ ok: true, recording: sanitizeRecordingSessionForPublic(rec) });
      return;
    }
    const durationSec = Number(req.body?.durationSec);
    if (Number.isFinite(durationSec) && durationSec >= 0) {
      rec.durationSec = Math.max(rec.durationSec, durationSec);
    }
    if (typeof req.body?.rawMimeType === 'string' && req.body.rawMimeType.trim()) {
      rec.rawMimeType = req.body.rawMimeType.slice(0, 120);
    }
    rec.stoppedAt = new Date().toISOString();
    rec.status = 'uploading';
    rec.updatedAt = rec.stoppedAt;
    emitRecordingUpdated(rec, true);
    res.json({ ok: true, recording: sanitizeRecordingSessionForPublic(rec) });
    void finalizeRecordingFile(rec);
  });

  const handleRecordingServe = (req: Request, res: Response) => {
    const id = sanitizeMediaId(String(req.params.id || ''));
    if (!id) {
      res.status(400).json({ error: '无效的录制 ID' });
      return;
    }
    const rec = recordings.find((r) => r.id === id);
    if (!rec || rec.status !== 'ready' || !rec.storedFileName) {
      res.status(404).json({ error: '录制文件不存在' });
      return;
    }
    const filePath = resolveRecordingStoredPath(rec.storedFileName);
    if (!filePath || !fs.existsSync(filePath)) {
      res.status(404).json({ error: '录制文件已丢失' });
      return;
    }
    if (req.query.download === '1' || req.query.download === 'true') {
      const encoded = encodeURIComponent(rec.fileName);
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="recording.${rec.fileExt}"; filename*=UTF-8''${encoded}`
      );
    }
    streamFileWithRange(req, res, filePath, rec.mimeType || 'video/mp4');
  };

  app.head('/api/recordings/file/:id', handleRecordingServe);
  app.get('/api/recordings/file/:id', handleRecordingServe);

  app.delete('/api/recordings/:id', (req: Request, res: Response) => {
    const id = sanitizeMediaId(String(req.params.id || ''));
    if (!id) {
      res.status(400).json({ error: '无效的录制 ID' });
      return;
    }
    const idx = recordings.findIndex((r) => r.id === id);
    if (idx < 0) {
      res.status(404).json({ error: '录制记录不存在' });
      return;
    }
    const [removed] = recordings.splice(idx, 1);
    const partPath = resolveRecordingPartPath(removed.id);
    if (partPath && fs.existsSync(partPath)) {
      try {
        fs.unlinkSync(partPath);
      } catch {
        // Ignore cleanup
      }
    }
    if (removed.storedFileName) {
      const storedPath = resolveRecordingStoredPath(removed.storedFileName);
      if (storedPath && fs.existsSync(storedPath)) {
        try {
          fs.unlinkSync(storedPath);
        } catch {
          // Ignore cleanup
        }
      }
    }
    recordingBroadcastTs.delete(removed.id);
    persistRecordings();
    broadcast({ type: 'recording:deleted', id: removed.id });
    broadcast({ type: 'recording:list', recordings: getPublicRecordingsList() });
    res.json({ ok: true, id: removed.id });
  });

  let restartScheduled = false;
  function triggerServerRestart(targetVersion?: string) {
    if (restartScheduled) return;
    restartScheduled = true;

    broadcast({
      type: 'server:restarting',
      message: '服务端升级完成，正在重启服务...',
      targetVersion,
    });
    emitUpdateProgress({
      status: 'restarting',
      progress: 100,
      message: '正在重启服务，请等待重连...',
      targetVersion,
    });

    setTimeout(() => {
      let spawned = false;
      const spawnReplacementAndExit = () => {
        if (spawned) return;
        spawned = true;
        try {
          const child = spawn(process.argv[0], process.argv.slice(1), {
            env: process.env,
            cwd: process.cwd(),
            detached: true,
            stdio: 'inherit',
          });
          child.unref();
        } catch {
          // Ignore spawn error
        }
        process.exit(0);
      };

      // Close all WebSocket connections so server.close releases port 3000 cleanly
      for (const conn of clients.values()) {
        try {
          conn.ws.close(1012, 'Server restarting');
        } catch {
          // Ignore
        }
      }
      try {
        wss.close();
      } catch {
        // Ignore
      }
      try {
        if (typeof (server as http.Server & { closeAllConnections?: () => void }).closeAllConnections === 'function') {
          (server as http.Server & { closeAllConnections?: () => void }).closeAllConnections!();
        }
        server.close(() => {
          spawnReplacementAndExit();
        });
      } catch {
        spawnReplacementAndExit();
      }

      // Safety fallback in case a keep-alive handle delays server.close callback
      setTimeout(spawnReplacementAndExit, 2000);
    }, 450);
  }

  // System Info & Update Management Endpoints
  app.get('/api/system/info', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      version: SERVER_VERSION,
      nodeVersion: process.version,
      platform: process.platform,
      uptime: Math.floor(process.uptime()),
      startedAt,
      updateConfig,
      updateProgress,
      backups: listBackups(),
    });
  });

  app.get('/api/system/update/progress', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      version: SERVER_VERSION,
      startedAt,
      isUpdateRunning,
      updateProgress,
    });
  });

  const runOnlineUpdateInBackground = (
    initialUrl: string,
    targetVersionHint?: string
  ) => {
    isUpdateRunning = true;
    emitUpdateProgress({
      status: 'downloading',
      progress: 3,
      message: '准备在线升级任务...',
      targetVersion: targetVersionHint,
    });

    void (async () => {
      try {
        let downloadUrl = initialUrl;
        // Resolve GitHub repo/manifest URLs if user pasted a non-.zip link directly
        const parsed = new URL(downloadUrl);
        if (
          (parsed.hostname.toLowerCase() === 'github.com' ||
            parsed.hostname.toLowerCase() === 'raw.githubusercontent.com') &&
          !parsed.pathname.toLowerCase().endsWith('.zip')
        ) {
          emitUpdateProgress({
            status: 'checking',
            progress: 4,
            message: '正在解析 GitHub 更新包地址...',
            targetVersion: targetVersionHint,
          });
          const resolved = await resolveGithubOrRemoteManifest(downloadUrl);
          if (!resolved.downloadUrl) {
            throw new Error('未能从该地址解析出可下载的 ZIP 更新包');
          }
          downloadUrl = resolved.downloadUrl;
        }

        const buf = await downloadZipWithProgress(downloadUrl, targetVersionHint);
        const result = await applyZipPayload(buf, {
          createBackup: true,
          targetVersion: targetVersionHint,
        });

        emitUpdateProgress({
          status: 'ready',
          progress: 96,
          message: `更新包已就绪 (v${result.newVersion})，准备重启服务...`,
          targetVersion: result.newVersion,
        });
        isUpdateRunning = false;
        triggerServerRestart(result.newVersion);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '在线升级失败';
        emitUpdateProgress({
          status: 'error',
          progress: 0,
          message: msg,
          error: msg,
        });
        isUpdateRunning = false;
      }
    })();
  };

  app.put('/api/system/update/config', (req: Request, res: Response) => {
    const checkUrl =
      typeof req.body?.checkUrl === 'string' ? req.body.checkUrl.trim() : updateConfig.checkUrl;
    const autoCheck =
      typeof req.body?.autoCheck === 'boolean' ? req.body.autoCheck : updateConfig.autoCheck;
    if (checkUrl) {
      try {
        validateRemoteHttpUrl(checkUrl);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : '更新源地址无效' });
        return;
      }
    }
    updateConfig.checkUrl = checkUrl;
    updateConfig.autoCheck = autoCheck;
    if (typeof req.body?.downloadUrl === 'string' && req.body.downloadUrl.trim()) {
      try {
        validateRemoteHttpUrl(req.body.downloadUrl.trim());
        updateConfig.downloadUrl = req.body.downloadUrl.trim();
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : '更新包地址无效' });
        return;
      }
    }
    writeJsonAtomic(UPDATE_CONFIG_FILE, updateConfig);
    res.json({ ok: true, updateConfig });
  });

  // Receive pushed update package metadata / URL from GitHub Actions or CI pipelines
  app.post('/api/system/update/push', (req: Request, res: Response) => {
    const requiredToken = (process.env.UPDATE_PUSH_TOKEN || '').trim();
    if (requiredToken) {
      const authHeader = String(req.headers.authorization || '');
      const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
        ? authHeader.slice(7).trim()
        : '';
      const headerToken = String(req.headers['x-update-token'] || '').trim();
      const providedToken = bearerToken || headerToken;
      if (!providedToken || providedToken !== requiredToken) {
        res.status(401).json({ ok: false, error: '推送令牌校验失败' });
        return;
      }
    }

    const rawDownloadUrl =
      typeof req.body?.downloadUrl === 'string' ? req.body.downloadUrl.trim() : '';
    const rawCheckUrl =
      typeof req.body?.checkUrl === 'string' ? req.body.checkUrl.trim() : '';

    if (!rawDownloadUrl) {
      res.status(400).json({ ok: false, error: '缺少 downloadUrl 更新包地址' });
      return;
    }

    try {
      validateRemoteHttpUrl(rawDownloadUrl);
      if (rawCheckUrl) {
        validateRemoteHttpUrl(rawCheckUrl);
      }
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : '推送的更新地址无效',
      });
      return;
    }

    const rawVersion =
      (typeof req.body?.latestVersion === 'string' && req.body.latestVersion.trim()) ||
      (typeof req.body?.version === 'string' && req.body.version.trim()) ||
      SERVER_VERSION;
    const nextVersion = rawVersion.replace(/^v/i, '').trim() || SERVER_VERSION;
    const notes =
      typeof req.body?.releaseNotes === 'string' && req.body.releaseNotes.trim()
        ? req.body.releaseNotes.trim()
        : updateConfig.releaseNotes || 'GitHub Actions 自动构建更新包';

    if (rawCheckUrl) {
      updateConfig.checkUrl = rawCheckUrl;
    }
    updateConfig.downloadUrl = rawDownloadUrl;
    updateConfig.latestVersion = nextVersion;
    updateConfig.releaseNotes = notes;
    updateConfig.lastCheckedAt = new Date().toISOString();
    writeJsonAtomic(UPDATE_CONFIG_FILE, updateConfig);

    broadcast({
      type: 'update:config',
      updateConfig,
    });

    const hasUpdate = compareSemver(nextVersion, SERVER_VERSION) > 0;
    const autoApply = req.body?.autoApply === true || req.body?.autoApply === 'true';
    let applyStarted = false;

    if (autoApply && hasUpdate && !isUpdateRunning) {
      applyStarted = true;
      runOnlineUpdateInBackground(rawDownloadUrl, nextVersion);
    }

    res.json({
      ok: true,
      hasUpdate,
      applyStarted,
      currentVersion: SERVER_VERSION,
      updateConfig,
    });
  });

  app.post('/api/system/update/check', async (req: Request, res: Response) => {
    const customUrl =
      typeof req.body?.checkUrl === 'string' && req.body.checkUrl.trim()
        ? req.body.checkUrl.trim()
        : undefined;
    try {
      const result = await checkRemoteUpdate(customUrl);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : '检查更新失败',
      });
    }
  });

  app.post('/api/system/update/apply', async (req: Request, res: Response) => {
    if (isUpdateRunning) {
      res.status(409).json({ error: '已有升级任务正在进行中' });
      return;
    }

    const downloadUrl =
      typeof req.body?.downloadUrl === 'string' && req.body.downloadUrl.trim()
        ? req.body.downloadUrl.trim()
        : (updateConfig.downloadUrl || '');

    if (!downloadUrl) {
      res.status(400).json({ error: '缺少升级包下载地址，请先检查更新或输入直链' });
      return;
    }

    try {
      validateRemoteHttpUrl(downloadUrl);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '下载地址无效' });
      return;
    }

    const targetVersionHint =
      typeof req.body?.targetVersion === 'string' && req.body.targetVersion.trim()
        ? req.body.targetVersion.trim()
        : updateConfig.latestVersion || undefined;

    res.status(202).json({ ok: true, started: true, message: '已启动在线升级' });
    runOnlineUpdateInBackground(downloadUrl, targetVersionHint);
  });

  // Direct offline update package upload (supports up to 250MB)
  app.post('/api/system/update/upload', (req: Request, res: Response) => {
    if (isUpdateRunning) {
      res.status(409).json({ error: '已有升级任务正在进行中' });
      return;
    }

    isUpdateRunning = true;
    const totalExpected = Number(req.headers['content-length'] || 0);
    emitUpdateProgress({
      status: 'downloading',
      progress: 4,
      message: '正在接收本地升级包...',
      downloadedBytes: 0,
      totalBytes: totalExpected || undefined,
    });

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    const MAX_ZIP_BYTES = 250 * 1024 * 1024;
    let aborted = false;
    let lastEmitAt = 0;

    req.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_ZIP_BYTES) {
        aborted = true;
        req.destroy();
        emitUpdateProgress({
          status: 'error',
          progress: 0,
          message: '升级包超过 250MB 限制',
          error: '升级包超过 250MB 限制',
        });
        isUpdateRunning = false;
        res.status(413).json({ error: '升级包超过 250MB 限制' });
        return;
      }
      chunks.push(chunk);

      const now = Date.now();
      if (now - lastEmitAt >= 150) {
        lastEmitAt = now;
        const pct =
          totalExpected > 0
            ? 4 + Math.round((totalBytes / totalExpected) * 41)
            : Math.min(42, 8 + Math.round(totalBytes / (512 * 1024)));
        emitUpdateProgress({
          status: 'downloading',
          progress: pct,
          message: `正在上传升级包 (${(totalBytes / (1024 * 1024)).toFixed(1)} MB)...`,
          downloadedBytes: totalBytes,
          totalBytes: totalExpected || undefined,
        });
      }
    });

    req.on('end', () => {
      if (aborted) return;
      const buf = Buffer.concat(chunks);
      res.status(202).json({ ok: true, started: true, message: '升级包已接收，正在后台部署' });

      void (async () => {
        try {
          const result = await applyZipPayload(buf, { createBackup: true });
          emitUpdateProgress({
            status: 'ready',
            progress: 96,
            message: `升级包部署完成 (v${result.newVersion})，正在重启服务...`,
            targetVersion: result.newVersion,
          });
          isUpdateRunning = false;
          triggerServerRestart(result.newVersion);
        } catch (err) {
          const msg = err instanceof Error ? err.message : '解压升级包失败';
          emitUpdateProgress({ status: 'error', progress: 0, message: msg, error: msg });
          isUpdateRunning = false;
        }
      })();
    });

    req.on('error', () => {
      if (!aborted) {
        emitUpdateProgress({
          status: 'error',
          progress: 0,
          message: '升级包传输中断',
          error: '升级包传输中断',
        });
        isUpdateRunning = false;
        res.status(500).json({ error: '升级包传输中断' });
      }
    });
  });

  // Rollback to a previous backup
  app.post('/api/system/update/rollback', (req: Request, res: Response) => {
    if (isUpdateRunning) {
      res.status(409).json({ error: '已有升级或回滚任务正在进行中' });
      return;
    }

    const backupId = sanitizeBackupFileName(String(req.body?.backupId || ''));
    if (!backupId) {
      res.status(400).json({ error: '无效的备份文件标识' });
      return;
    }

    const backupPath = resolveSafePathInDir(BACKUP_DIR, backupId);
    if (!backupPath || !fs.existsSync(backupPath)) {
      res.status(404).json({ error: '未找到该备份文件' });
      return;
    }

    isUpdateRunning = true;
    emitUpdateProgress({
      status: 'extracting',
      progress: 50,
      message: `正在恢复历史备份 ${backupId}...`,
    });
    res.status(202).json({ ok: true, started: true, backupId });

    void (async () => {
      try {
        const buf = fs.readFileSync(backupPath);
        const result = await applyZipPayload(buf, { createBackup: false });
        emitUpdateProgress({
          status: 'ready',
          progress: 96,
          message: `已恢复至备份版本 (v${result.newVersion})，正在重启服务...`,
          targetVersion: result.newVersion,
        });
        isUpdateRunning = false;
        triggerServerRestart(result.newVersion);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '回滚失败';
        emitUpdateProgress({ status: 'error', progress: 0, message: msg, error: msg });
        isUpdateRunning = false;
      }
    })();
  });

  // Create manual backup snapshot
  app.post('/api/system/backup', async (_req: Request, res: Response) => {
    try {
      const backup = await createCodeBackup(SERVER_VERSION);
      res.json({ ok: true, backup, backups: listBackups() });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '创建备份失败' });
    }
  });

  // Export current build as update bundle for deployment
  app.get('/api/system/update/export-bundle', async (_req: Request, res: Response) => {
    try {
      const backup = await createCodeBackup(SERVER_VERSION);
      const backupPath = path.join(BACKUP_DIR, backup.fileName);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="xinyitong-update-v${SERVER_VERSION}.zip"`
      );
      fs.createReadStream(backupPath).pipe(res);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '生成更新包失败' });
    }
  });

  // Graceful restart trigger
  app.post('/api/system/restart', (_req: Request, res: Response) => {
    res.json({ ok: true, message: '服务端即将重启' });
    triggerServerRestart(SERVER_VERSION);
  });
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws: WebSocket) => {
    const defaultClientId = `cli_${Math.random().toString(36).slice(2, 10)}`;
    const conn: ClientConn = {
      ws,
      clientId: defaultClientId,
      mode: 'director',
      label: '未命名终端',
      connectedAt: new Date().toISOString(),
    };
    clients.set(ws, conn);

    ws.on('message', (raw: Buffer) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = String(msg.type || '');

      if (type === 'hello') {
        if (typeof msg.clientId === 'string' && msg.clientId.length > 0) {
          conn.clientId = msg.clientId.slice(0, 64);
        }
        conn.mode =
          msg.mode === 'screen'
            ? 'screen'
            : msg.mode === 'remote'
              ? 'remote'
              : 'director';
        conn.label =
          typeof msg.label === 'string' && msg.label.trim()
            ? msg.label.trim().slice(0, 48)
            : conn.mode === 'screen'
              ? '大屏幕端'
              : conn.mode === 'remote'
                ? '遥控器'
                : '导播台';

        if (msg.capabilities) {
          conn.capabilities = sanitizeCapabilities(msg.capabilities, {
            clientId: conn.clientId,
            label: conn.label,
            mode: conn.mode,
          });
        }

        if (msg.deviceSnapshot) {
          conn.deviceSnapshot = sanitizeDeviceSnapshot(msg.deviceSnapshot, {
            clientId: conn.clientId,
            label: conn.label,
            mode: conn.mode,
          });
        }

        sendWs(ws, {
          type: 'init:state',
          projects: store.projects,
          assets: store.assets,
          inputs: store.inputs,
          lyrics: store.lyrics,
          lyricSync: store.lyricSync,
          standbyConfig: store.standbyConfig,
          liveState: store.liveState,
          revisions: store.revisions,
          peers: getPeerList(),
          tasks: distributedTasks,
          lastScreenReport,
          screenReports: getScreenReportsRecord(),
          screenAudioRoutes: getScreenAudioRoutesRecord(),
          htmlSharedState,
          recordings: getPublicRecordingsList(),
        });
        broadcast({ type: 'peers:update', peers: getPeerList() });
        return;
      }

      if (type === 'ping') {
        sendWs(ws, { type: 'pong', ts: msg.ts });
        return;
      }

      if (type === 'projects:sync' && Array.isArray(msg.projects)) {
        store.projects = msg.projects;
        store.revisions.projects += 1;
        writeJsonAtomic(PROJECTS_FILE, msg.projects);
        broadcast(
          {
            type: 'sync:projects',
            projects: msg.projects,
            revision: store.revisions.projects,
            senderId: conn.clientId,
          },
          conn.clientId
        );
        return;
      }

      if (type === 'assets:sync' && Array.isArray(msg.assets)) {
        store.assets = msg.assets;
        store.revisions.assets += 1;
        writeJsonAtomic(ASSETS_FILE, msg.assets);
        broadcast(
          {
            type: 'sync:assets',
            assets: msg.assets,
            revision: store.revisions.assets,
            senderId: conn.clientId,
          },
          conn.clientId
        );
        return;
      }

      if (type === 'inputs:sync' && Array.isArray(msg.inputs)) {
        store.inputs = msg.inputs;
        store.revisions.inputs += 1;
        writeJsonAtomic(INPUTS_FILE, msg.inputs);
        broadcast(
          {
            type: 'sync:inputs',
            inputs: msg.inputs,
            revision: store.revisions.inputs,
            senderId: conn.clientId,
          },
          conn.clientId
        );
        return;
      }

      if (type === 'lyrics:sync' && Array.isArray(msg.lyrics)) {
        store.lyrics = msg.lyrics;
        store.revisions.lyrics += 1;
        writeJsonAtomic(LYRICS_FILE, msg.lyrics);
        broadcast(
          {
            type: 'sync:lyrics',
            lyrics: msg.lyrics,
            revision: store.revisions.lyrics,
            senderId: conn.clientId,
          },
          conn.clientId
        );
        return;
      }

      if (type === 'lyric:tick' && typeof msg.snapshot === 'object' && msg.snapshot) {
        store.lyricSync = msg.snapshot as Record<string, unknown>;
        broadcast(
          {
            type: 'lyric:tick',
            snapshot: msg.snapshot,
            senderId: conn.clientId,
          },
          conn.clientId
        );
        sendServerBtFrame('lyric:tick', { snapshot: msg.snapshot });
        return;
      }

      if (type === 'lyric:command' && typeof msg.command === 'object' && msg.command) {
        broadcast(
          {
            type: 'lyric:command',
            command: msg.command,
            senderId: conn.clientId,
          },
          conn.clientId
        );
        sendServerBtFrame('lyric:command', { command: msg.command });
        return;
      }

      if (type === 'standby:update' && typeof msg.standbyConfig === 'object' && msg.standbyConfig) {
        const nextConfig = sanitizeStandby(msg.standbyConfig as Partial<StandbyConfig>);
        store.standbyConfig = nextConfig;
        store.revisions.standby += 1;
        writeJsonAtomic(STANDBY_FILE, nextConfig);
        broadcast(
          {
            type: 'sync:standby',
            standbyConfig: nextConfig,
            revision: store.revisions.standby,
            senderId: conn.clientId,
          },
          conn.clientId
        );
        sendServerBtFrame('standby:update', { standbyConfig: nextConfig });
        return;
      }

      if (type === 'live:command' && typeof msg.patch === 'object' && msg.patch) {
        const nextLive = applyLivePatch(msg.patch as Partial<LiveControlState>, conn.mode);
        broadcast(
          {
            type: 'sync:live',
            liveState: nextLive,
            senderId: conn.clientId,
          },
          conn.clientId
        );
        sendServerBtFrame('live:command', { patch: msg.patch, liveState: nextLive });
        return;
      }

      if (type === 'html:custom_event' && typeof msg.eventName === 'string' && msg.eventName.trim()) {
        broadcast(
          {
            type: 'html:custom_event',
            eventName: msg.eventName.trim().slice(0, 128),
            payload: msg.payload ?? null,
            senderId: conn.clientId,
            ts: typeof msg.ts === 'number' ? msg.ts : Date.now(),
          },
          conn.clientId
        );
        return;
      }

      if (type === 'html:shared_state_patch' && msg.patch && typeof msg.patch === 'object') {
        const incomingPatch = msg.patch as Record<string, unknown>;
        const nextShared: Record<string, unknown> = { ...htmlSharedState };
        for (const [k, v] of Object.entries(incomingPatch)) {
          if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
          if (v === undefined) {
            delete nextShared[k];
          } else {
            nextShared[k] = v;
          }
        }
        // Keep shared state bounded cleanly
        const keys = Object.keys(nextShared);
        if (keys.length > 256) {
          for (const oldKey of keys.slice(0, keys.length - 256)) {
            delete nextShared[oldKey];
          }
        }
        htmlSharedState = nextShared;
        broadcast(
          {
            type: 'html:shared_state',
            sharedState: htmlSharedState,
            senderId: conn.clientId,
          },
          conn.clientId
        );
        return;
      }

      if (type === 'screen:report' && typeof msg.report === 'object' && msg.report) {
        const repObj = msg.report as Record<string, unknown>;
        const repClientId =
          typeof repObj.clientId === 'string' && repObj.clientId
            ? repObj.clientId
            : conn.clientId;
        const enriched = {
          ...repObj,
          clientId: repClientId,
          label: conn.label,
        };
        lastScreenReport = enriched;
        screenReportsByClient.set(repClientId, enriched);
        broadcastToMode('director', {
          type: 'screen:telemetry',
          report: enriched,
        });
        broadcastToMode('remote', {
          type: 'screen:telemetry',
          report: enriched,
        });
        sendServerBtFrame('screen:telemetry', { report: enriched });
        return;
      }

      if (type === 'node:capabilities' && msg.capabilities) {
        conn.capabilities = sanitizeCapabilities(msg.capabilities, {
          clientId: conn.clientId,
          label: conn.label,
          mode: conn.mode,
        });
        broadcast({ type: 'peers:update', peers: getPeerList() });
        return;
      }

      if (type === 'node:devices' && msg.deviceSnapshot) {
        conn.deviceSnapshot = sanitizeDeviceSnapshot(msg.deviceSnapshot, {
          clientId: conn.clientId,
          label: conn.label,
          mode: conn.mode,
        });
        broadcast({ type: 'peers:update', peers: getPeerList() });
        return;
      }

      if (type === 'node:rename') {
        const targetClientId =
          typeof msg.targetClientId === 'string' && msg.targetClientId
            ? msg.targetClientId.slice(0, 64)
            : conn.clientId;
        const nextLabel =
          typeof msg.label === 'string' && msg.label.trim() ? msg.label.trim().slice(0, 48) : '';
        if (!nextLabel) return;
        for (const c of clients.values()) {
          if (c.clientId === targetClientId) {
            c.label = nextLabel;
            if (c.capabilities) {
              c.capabilities.label = nextLabel;
            }
            if (c.deviceSnapshot) {
              c.deviceSnapshot.label = nextLabel;
            }
            sendWs(c.ws, {
              type: 'node:renamed',
              clientId: targetClientId,
              label: nextLabel,
            });
          }
        }
        const rep = screenReportsByClient.get(targetClientId);
        if (rep) {
          rep.label = nextLabel;
        }
        broadcast({ type: 'peers:update', peers: getPeerList() });
        return;
      }

      if (type === 'node:identify' && typeof msg.targetClientId === 'string') {
        const targetId = msg.targetClientId.slice(0, 64);
        const durationMs = Math.max(
          1500,
          Math.min(10000, typeof msg.durationMs === 'number' ? msg.durationMs : 4000)
        );
        sendToClientId(targetId, {
          type: 'node:identify',
          targetClientId: targetId,
          label: typeof msg.label === 'string' ? msg.label.slice(0, 48) : undefined,
          indexNumber: typeof msg.indexNumber === 'number' ? msg.indexNumber : undefined,
          durationMs,
        });
        return;
      }

      if (type === 'node:probe_devices' && typeof msg.targetClientId === 'string') {
        const targetId = msg.targetClientId.slice(0, 64);
        const kind =
          msg.kind === 'video' || msg.kind === 'audio' || msg.kind === 'both' ? msg.kind : 'both';
        sendToClientId(targetId, {
          type: 'node:probe_devices',
          targetClientId: targetId,
          kind,
          requestedBy: conn.label,
        });
        return;
      }

      if (type === 'node:precache_trigger') {
        const targetId = typeof msg.targetClientId === 'string' ? msg.targetClientId : '';
        if (targetId) {
          sendToClientId(targetId, { type: 'node:precache_trigger', requestedBy: conn.label });
        } else {
          broadcastToMode('screen', { type: 'node:precache_trigger', requestedBy: conn.label });
        }
        return;
      }

      if (type === 'node:audio_route' && typeof msg.targetClientId === 'string') {
        const targetId = msg.targetClientId.slice(0, 64);
        const prev = screenAudioRoutesByClient.get(targetId);
        const nextRoute: ServerScreenAudioRoute = {
          clientId: targetId,
          muted: typeof msg.muted === 'boolean' ? msg.muted : prev?.muted ?? false,
          outputDeviceId:
            typeof msg.outputDeviceId === 'string'
              ? msg.outputDeviceId.slice(0, 180)
              : prev?.outputDeviceId ?? '',
          outputLabel:
            typeof msg.outputLabel === 'string'
              ? msg.outputLabel.slice(0, 96)
              : prev?.outputLabel,
          updatedAt: new Date().toISOString(),
        };
        screenAudioRoutesByClient.set(targetId, nextRoute);
        sendToClientId(targetId, {
          type: 'node:audio_route',
          audioRoute: nextRoute,
        });
        broadcast({
          type: 'screen:audio_route_update',
          audioRoute: nextRoute,
        });
        broadcast({ type: 'peers:update', peers: getPeerList() });
        return;
      }

      if (type === 'node:record_armed') {
        conn.recordingArmed = Boolean(msg.armed);
        broadcast({ type: 'peers:update', peers: getPeerList() });
        return;
      }

      if (type === 'record:request' && typeof msg.targetClientId === 'string') {
        const targetId = msg.targetClientId.slice(0, 64);
        const targetConn = findConnByClientId(targetId);
        if (!targetConn) {
          sendWs(ws, {
            type: 'recording:error',
            error: '目标终端已离线',
          });
          return;
        }
        const existing = recordings.find(
          (r) =>
            r.targetClientId === targetId &&
            (r.status === 'awaiting_consent' || r.status === 'recording')
        );
        if (existing) {
          emitRecordingUpdated(existing, true);
          return;
        }
        const rec = createRecordingSessionRecord({
          targetClientId: targetConn.clientId,
          targetMode: targetConn.mode,
          targetLabel: targetConn.label,
          requestedByClientId: conn.clientId,
          requestedByLabel: conn.label,
          format: typeof msg.format === 'string' ? msg.format : 'mp4',
          fps: typeof msg.fps === 'number' ? msg.fps : 30,
          bitrateMbps: typeof msg.bitrateMbps === 'number' ? msg.bitrateMbps : 6,
          includeAudio: msg.includeAudio !== false,
          initialStatus: 'awaiting_consent',
        });
        emitRecordingUpdated(rec, true);
        sendToClientId(targetId, {
          type: 'record:command',
          action: 'start',
          session: sanitizeRecordingSessionForPublic(rec),
        });
        return;
      }

      if (type === 'record:stop' && typeof msg.sessionId === 'string') {
        const rec = recordings.find((r) => r.id === msg.sessionId);
        if (!rec) return;
        if (rec.status === 'awaiting_consent') {
          rec.status = 'rejected';
          rec.error = '已取消录制请求';
          rec.stoppedAt = new Date().toISOString();
          rec.updatedAt = rec.stoppedAt;
          persistRecordings();
          emitRecordingUpdated(rec, true);
          sendToClientId(rec.targetClientId, {
            type: 'record:command',
            action: 'cancel',
            session: sanitizeRecordingSessionForPublic(rec),
          });
        } else if (rec.status === 'recording') {
          rec.status = 'uploading';
          rec.stoppedAt = new Date().toISOString();
          rec.updatedAt = rec.stoppedAt;
          emitRecordingUpdated(rec, true);
          sendToClientId(rec.targetClientId, {
            type: 'record:command',
            action: 'stop',
            session: sanitizeRecordingSessionForPublic(rec),
          });
        }
        return;
      }

      if (type === 'record:reject' && typeof msg.sessionId === 'string') {
        const rec = recordings.find((r) => r.id === msg.sessionId);
        if (!rec) return;
        if (rec.status === 'awaiting_consent' || rec.status === 'recording') {
          rec.status = 'rejected';
          rec.error =
            typeof msg.reason === 'string' && msg.reason.trim()
              ? msg.reason.trim().slice(0, 80)
              : '目标终端已拒绝';
          rec.stoppedAt = new Date().toISOString();
          rec.updatedAt = rec.stoppedAt;
          persistRecordings();
          emitRecordingUpdated(rec, true);
        }
        return;
      }

      if (type === 'record:error' && typeof msg.sessionId === 'string') {
        const rec = recordings.find((r) => r.id === msg.sessionId);
        if (!rec) return;
        if (
          rec.status === 'awaiting_consent' ||
          rec.status === 'recording' ||
          rec.status === 'uploading'
        ) {
          rec.status = 'failed';
          rec.error =
            typeof msg.error === 'string' && msg.error.trim()
              ? msg.error.trim().slice(0, 120)
              : '录制失败';
          rec.stoppedAt = new Date().toISOString();
          rec.updatedAt = rec.stoppedAt;
          persistRecordings();
          emitRecordingUpdated(rec, true);
        }
        return;
      }

      if (type === 'media:request' && typeof msg.mediaId === 'string') {
        const mediaId = sanitizeMediaId(msg.mediaId);
        if (!mediaId) return;
        const fileName = typeof msg.fileName === 'string' ? msg.fileName.slice(0, 120) : mediaId;
        const existing = store.mediaFiles[mediaId];
        const existingPath = existing ? resolveSafeMediaPath(existing.storedName) : null;
        if (existing && existingPath && fs.existsSync(existingPath)) {
          sendWs(ws, {
            type: 'media:available',
            mediaId,
            fileName: existing.fileName || fileName,
            mimeType: resolveMediaMime(existing.storedName, existing.mimeType),
            sizeBytes: existing.sizeBytes,
          });
          return;
        }
        broadcast(
          {
            type: 'media:request',
            mediaId,
            fileName,
            requestedBy: conn.clientId,
          },
          conn.clientId
        );
        return;
      }

      if (type === 'media_stream:subscribe' && typeof msg.sourceClientId === 'string' && typeof msg.deviceId === 'string') {
        const sourceClientId = msg.sourceClientId.slice(0, 64);
        const deviceId = msg.deviceId.slice(0, 180);
        const kind: 'videoinput' | 'audioinput' = msg.kind === 'audioinput' ? 'audioinput' : 'videoinput';
        const wantRelay = Boolean(msg.preferRelay);
        const key = makeStreamKey(sourceClientId, deviceId);
        let route = mediaRelayRoutes.get(key);
        if (!route) {
          route = {
            sourceClientId,
            deviceId,
            kind,
            subscribers: new Set<string>(),
            relaySubscribers: new Set<string>(),
          };
          mediaRelayRoutes.set(key, route);
        }
        route.kind = kind;
        route.subscribers.add(conn.clientId);
        if (wantRelay) {
          route.relaySubscribers.add(conn.clientId);
        }
        sendToClientId(sourceClientId, {
          type: 'media_stream:demand',
          deviceId,
          kind,
          active: true,
          relayActive: route.relaySubscribers.size > 0,
          subscriberIds: Array.from(route.subscribers),
          relaySubscriberIds: Array.from(route.relaySubscribers),
        });
        return;
      }

      if (type === 'media_stream:unsubscribe' && typeof msg.sourceClientId === 'string' && typeof msg.deviceId === 'string') {
        const sourceClientId = msg.sourceClientId.slice(0, 64);
        const deviceId = msg.deviceId.slice(0, 180);
        const key = makeStreamKey(sourceClientId, deviceId);
        const route = mediaRelayRoutes.get(key);
        if (!route) return;
        route.subscribers.delete(conn.clientId);
        route.relaySubscribers.delete(conn.clientId);
        if (route.subscribers.size === 0) {
          mediaRelayRoutes.delete(key);
          sendToClientId(sourceClientId, {
            type: 'media_stream:demand',
            deviceId,
            kind: route.kind,
            active: false,
            relayActive: false,
            subscriberIds: [],
            relaySubscriberIds: [],
          });
        } else {
          sendToClientId(sourceClientId, {
            type: 'media_stream:demand',
            deviceId,
            kind: route.kind,
            active: true,
            relayActive: route.relaySubscribers.size > 0,
            subscriberIds: Array.from(route.subscribers),
            relaySubscriberIds: Array.from(route.relaySubscribers),
          });
        }
        return;
      }

      if (type === 'media_stream:relay_control' && typeof msg.sourceClientId === 'string' && typeof msg.deviceId === 'string') {
        const sourceClientId = msg.sourceClientId.slice(0, 64);
        const deviceId = msg.deviceId.slice(0, 180);
        const enabled = Boolean(msg.enabled);
        const key = makeStreamKey(sourceClientId, deviceId);
        let route = mediaRelayRoutes.get(key);
        if (!route && enabled) {
          route = {
            sourceClientId,
            deviceId,
            kind: msg.kind === 'audioinput' ? 'audioinput' : 'videoinput',
            subscribers: new Set<string>([conn.clientId]),
            relaySubscribers: new Set<string>(),
          };
          mediaRelayRoutes.set(key, route);
        }
        if (!route) return;
        const prevRelayCount = route.relaySubscribers.size;
        if (enabled) {
          route.subscribers.add(conn.clientId);
          route.relaySubscribers.add(conn.clientId);
        } else {
          route.relaySubscribers.delete(conn.clientId);
        }
        if (route.relaySubscribers.size !== prevRelayCount) {
          sendToClientId(sourceClientId, {
            type: 'media_stream:demand',
            deviceId,
            kind: route.kind,
            active: route.subscribers.size > 0,
            relayActive: route.relaySubscribers.size > 0,
            subscriberIds: Array.from(route.subscribers),
            relaySubscriberIds: Array.from(route.relaySubscribers),
          });
        }
        return;
      }

      if (type === 'media_stream:relay_frame' && typeof msg.deviceId === 'string') {
        const deviceId = msg.deviceId.slice(0, 180);
        const key = makeStreamKey(conn.clientId, deviceId);
        const route = mediaRelayRoutes.get(key);
        // Zero-broadcast rule: drop silently if no active relay subscribers exist
        if (!route || route.relaySubscribers.size === 0) return;
        const payload = {
          type: 'media_stream:relay_frame',
          sourceClientId: conn.clientId,
          deviceId,
          kind: msg.kind === 'audio' ? 'audio' : 'video',
          data: msg.data,
          sampleRate: msg.sampleRate,
          width: msg.width,
          height: msg.height,
          ts: msg.ts,
        };
        for (const subId of route.relaySubscribers) {
          if (subId !== conn.clientId) {
            sendToClientId(subId, payload);
          }
        }
        return;
      }

      if (type === 'task:create' && msg.task && typeof msg.task === 'object') {
        const raw = msg.task as Record<string, unknown>;
        const taskType: DistributedTaskType =
          raw.type === 'transcode_compat' ? 'transcode_compat' : 'align_offline';
        const payloadObj =
          raw.payload && typeof raw.payload === 'object'
            ? (raw.payload as DistributedTaskRecord['payload'])
            : {};
        createDistributedTask({
          id: typeof raw.id === 'string' ? raw.id : undefined,
          type: taskType,
          title: typeof raw.title === 'string' ? raw.title : '',
          initiatorClientId: conn.clientId,
          initiatorLabel: conn.label,
          assignedNodeId: typeof raw.assignedNodeId === 'string' ? raw.assignedNodeId : 'auto',
          transport:
            raw.transport === 'webrtc' || raw.transport === 'server_relay' || raw.transport === 'local'
              ? raw.transport
              : undefined,
          payload: payloadObj,
        });
        return;
      }

      if (type === 'task:claim' && typeof msg.taskId === 'string') {
        const task = distributedTasks.find((t) => t.id === msg.taskId);
        if (task && task.status === 'pending') {
          task.assignedNodeId = conn.clientId;
          task.assignedNodeLabel = conn.label;
          task.status = 'transferring';
          task.stageMessage = '正在获取素材';
          task.updatedAt = new Date().toISOString();
          persistTasks();
          broadcast({ type: 'task:progress', task });
        }
        return;
      }

      if (type === 'task:progress' && typeof msg.taskId === 'string') {
        const task = distributedTasks.find((t) => t.id === msg.taskId);
        if (!task || task.status === 'canceled' || task.status === 'completed') return;
        if (
          msg.status === 'pending' ||
          msg.status === 'transferring' ||
          msg.status === 'running'
        ) {
          task.status = msg.status;
        }
        if (typeof msg.progress === 'number' && Number.isFinite(msg.progress)) {
          task.progress = Math.max(0, Math.min(100, Math.round(msg.progress)));
        }
        if (typeof msg.stageMessage === 'string') {
          task.stageMessage = msg.stageMessage.slice(0, 120);
        }
        if (
          msg.transport === 'webrtc' ||
          msg.transport === 'server_relay' ||
          msg.transport === 'local'
        ) {
          task.transport = msg.transport;
        }
        if (!task.assignedNodeId) {
          task.assignedNodeId = conn.clientId;
          task.assignedNodeLabel = conn.label;
        }
        task.updatedAt = new Date().toISOString();
        persistTasks();
        broadcast({ type: 'task:progress', task });
        return;
      }

      if (type === 'task:complete' && typeof msg.taskId === 'string') {
        const task = distributedTasks.find((t) => t.id === msg.taskId);
        if (!task || task.status === 'canceled') return;
        task.status = 'completed';
        task.progress = 100;
        task.stageMessage = typeof msg.stageMessage === 'string' ? msg.stageMessage.slice(0, 120) : '已完成';
        const nowIso = new Date().toISOString();
        task.updatedAt = nowIso;
        task.completedAt = nowIso;
        if (msg.result && typeof msg.result === 'object') {
          task.result = msg.result as DistributedTaskRecord['result'];
        }
        // Apply aligned lyrics back into server store so all clients stay consistent
        if (
          task.type === 'align_offline' &&
          task.payload.songId &&
          Array.isArray(task.result?.lines)
        ) {
          const updatedSongs = (store.lyrics as Array<Record<string, unknown>>).map((s) => {
            if (s && s.id === task.payload.songId) {
              return { ...s, lines: task.result!.lines, updatedAt: nowIso };
            }
            return s;
          });
          store.lyrics = updatedSongs;
          store.revisions.lyrics += 1;
          writeJsonAtomic(LYRICS_FILE, store.lyrics);
          broadcast({
            type: 'sync:lyrics',
            lyrics: store.lyrics,
            revision: store.revisions.lyrics,
            senderId: conn.clientId,
          });
        }
        cleanupTaskRelayFile(task.id);
        persistTasks();
        broadcast({ type: 'task:completed', task });
        return;
      }

      if (type === 'task:fail' && typeof msg.taskId === 'string') {
        const task = distributedTasks.find((t) => t.id === msg.taskId);
        if (!task || task.status === 'canceled' || task.status === 'completed') return;
        task.status = 'failed';
        const errText = typeof msg.error === 'string' && msg.error.trim() ? msg.error.trim().slice(0, 160) : '执行失败';
        task.error = errText;
        task.stageMessage = errText;
        task.updatedAt = new Date().toISOString();
        cleanupTaskRelayFile(task.id);
        persistTasks();
        broadcast({ type: 'task:failed', task });
        return;
      }

      if (type === 'task:cancel' && typeof msg.taskId === 'string') {
        const task = distributedTasks.find((t) => t.id === msg.taskId);
        if (
          task &&
          (task.status === 'pending' || task.status === 'transferring' || task.status === 'running')
        ) {
          task.status = 'canceled';
          task.stageMessage = '已取消';
          task.updatedAt = new Date().toISOString();
          cleanupTaskRelayFile(task.id);
          persistTasks();
          broadcast({ type: 'task:canceled', task });
        }
        return;
      }

      if (type === 'task:retry' && typeof msg.taskId === 'string') {
        const task = distributedTasks.find((t) => t.id === msg.taskId);
        if (task) {
          const preferred =
            typeof msg.assignedNodeId === 'string' ? msg.assignedNodeId : undefined;
          const node = selectBestNodeForTask(task.type, task.payload.modelPresetId, preferred);
          task.assignedNodeId = node ? node.clientId : null;
          task.assignedNodeLabel = node ? node.label : null;
          task.status = 'pending';
          task.progress = 0;
          task.error = undefined;
          task.completedAt = undefined;
          task.stageMessage = node ? `已重新派发至 ${node.label}` : '等待可用节点接单';
          task.updatedAt = new Date().toISOString();
          persistTasks();
          broadcast({ type: 'task:progress', task });
        }
        return;
      }

      if (type === 'task:clear_history') {
        distributedTasks = distributedTasks.filter(
          (t) => t.status === 'pending' || t.status === 'transferring' || t.status === 'running'
        );
        persistTasks();
        broadcast({ type: 'tasks:sync', tasks: distributedTasks });
        return;
      }

      if (type === 'rtc:signal') {
        const toClientId = typeof msg.toClientId === 'string' ? msg.toClientId : null;
        const payload = {
          type: 'rtc:signal',
          fromClientId: conn.clientId,
          fromMode: conn.mode,
          signal: msg.signal,
        };
        if (toClientId) {
          for (const c of clients.values()) {
            if (c.clientId === toClientId) {
              sendWs(c.ws, payload);
            }
          }
        } else {
          broadcast(payload, conn.clientId);
        }
      }
    });

    ws.on('close', () => {
      clients.delete(ws);
      cleanupClientMediaRoutes(conn.clientId);
      screenReportsByClient.delete(conn.clientId);
      const nowIso = new Date().toISOString();
      let tasksChanged = false;
      for (const t of distributedTasks) {
        if (
          t.assignedNodeId === conn.clientId &&
          (t.status === 'transferring' || t.status === 'running')
        ) {
          t.status = 'failed';
          t.error = '执行节点离线';
          t.stageMessage = '执行节点离线';
          t.updatedAt = nowIso;
          cleanupTaskRelayFile(t.id);
          broadcast({ type: 'task:failed', task: t });
          tasksChanged = true;
        }
      }
      if (tasksChanged) {
        persistTasks();
      }
      for (const rec of recordings) {
        if (rec.targetClientId === conn.clientId) {
          if (rec.status === 'awaiting_consent') {
            rec.status = 'failed';
            rec.error = '目标终端已断开';
            rec.stoppedAt = nowIso;
            rec.updatedAt = nowIso;
            persistRecordings();
            emitRecordingUpdated(rec, true);
          } else if (rec.status === 'recording' || rec.status === 'uploading') {
            rec.stoppedAt = nowIso;
            rec.updatedAt = nowIso;
            if (rec.sizeBytes > 1024) {
              void finalizeRecordingFile(rec);
            } else {
              rec.status = 'failed';
              rec.error = '目标终端已断开';
              persistRecordings();
              emitRecordingUpdated(rec, true);
            }
          }
        }
      }
      broadcast({ type: 'peers:update', peers: getPeerList() });
    });
  });

  // Frontend Hosting (Vite Middleware in Dev, Static Dist in Prod)
  if (!IS_PROD_MODE) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req: Request, res: Response) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    } else {
      app.get('/', (_req: Request, res: Response) => {
        res.json({
          app: '新艺通独立服务端',
          status: 'running',
          api: '/api/health',
        });
      });
    }
  }

  const shutdownServerExtras = () => {
    void blePeripheral.stop();
    for (const bundleId of Array.from(dedicatedHtmlServers.keys())) {
      void stopDedicatedHtmlPort(bundleId);
    }
  };
  process.once('SIGTERM', shutdownServerExtras);
  process.once('SIGINT', shutdownServerExtras);

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[新艺通服务端] listening on http://0.0.0.0:${PORT}`);
    console.log(`[新艺通服务端] data directory: ${DATA_DIR}`);
    const btSupport = checkBlePeripheralSupport();
    if (btSupport.supported) {
      void blePeripheral.start('XinYiTong').catch(() => {});
    }
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
