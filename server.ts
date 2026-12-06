import 'dotenv/config';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import JSZip from 'jszip';
import { WebSocketServer, WebSocket } from 'ws';

type AppMode = 'director' | 'screen';

const SERVER_VERSION = '1.3.0';
const startedAt = new Date().toISOString();

interface MediaFileMeta {
  mediaId: string;
  fileName: string;
  storedName: string;
  mimeType: string;
  sizeBytes: number;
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
  mediaFiles: Record<string, MediaFileMeta>;
  standbyConfig: StandbyConfig;
  liveState: LiveControlState;
  revisions: {
    projects: number;
    assets: number;
    inputs: number;
    standby: number;
    live: number;
  };
}

interface ClientConn {
  ws: WebSocket;
  clientId: string;
  mode: AppMode;
  label: string;
  connectedAt: string;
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

const PROJECTS_FILE = path.join(DATA_DIR, 'projects.json');
const ASSETS_FILE = path.join(DATA_DIR, 'assets.json');
const INPUTS_FILE = path.join(DATA_DIR, 'inputs.json');
const MEDIA_INDEX_FILE = path.join(DATA_DIR, 'media-index.json');
const STANDBY_FILE = path.join(DATA_DIR, 'standby.json');
const LIVE_FILE = path.join(DATA_DIR, 'live.json');
const UPDATE_CONFIG_FILE = path.join(DATA_DIR, 'update-config.json');

export interface UpdateConfig {
  checkUrl: string;
  autoCheck: boolean;
  lastCheckedAt: string | null;
  latestVersion: string | null;
  releaseNotes: string | null;
  downloadUrl: string | null;
}

export interface UpdateProgress {
  status: 'idle' | 'checking' | 'downloading' | 'applying' | 'ready' | 'restarting' | 'error';
  progress: number;
  message: string;
  error?: string;
}

export interface BackupMeta {
  id: string;
  fileName: string;
  sizeBytes: number;
  createdAt: string;
  versionTag: string;
}

const DEFAULT_UPDATE_CONFIG: UpdateConfig = {
  checkUrl: 'https://raw.githubusercontent.com/xinyitong/releases/main/version.json',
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
};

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
    standby: 1,
    live: 1,
  },
};

const clients = new Map<WebSocket, ClientConn>();
let lastScreenReport: unknown = null;
const probeJobs = new Map<string, Promise<MediaFileMeta | null>>();
const compatJobs = new Map<string, Promise<string | null>>();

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

function getPeerList() {
  return Array.from(clients.values()).map((c) => ({
    clientId: c.clientId,
    mode: c.mode,
    label: c.label,
    connectedAt: c.connectedAt,
  }));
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

const updateConfig: UpdateConfig = {
  ...DEFAULT_UPDATE_CONFIG,
  ...readJsonSafe<Partial<UpdateConfig>>(UPDATE_CONFIG_FILE, {}),
};

function compareSemver(v1: string, v2: string): number {
  const parse = (v: string) =>
    v
      .replace(/^v/i, '')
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
    'server.ts',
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

  const srcDir = path.resolve(process.cwd(), 'src');
  if (fs.existsSync(srcDir)) {
    addDirToZip(srcDir, zip.folder('src')!);
  }
  const distDir = path.resolve(process.cwd(), 'dist');
  if (fs.existsSync(distDir)) {
    addDirToZip(distDir, zip.folder('dist')!);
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

async function applyZipPayload(buf: Buffer) {
  const zip = await JSZip.loadAsync(buf);
  const entries = Object.keys(zip.files);
  if (entries.length === 0) {
    throw new Error('升级包为空');
  }

  // 1. Create a safety backup of current codebase
  const backup = await createCodeBackup(SERVER_VERSION);

  // 2. Extract files with Zip Slip containment checks
  for (const [relPath, file] of Object.entries(zip.files)) {
    if (file.dir) continue;
    const target = path.resolve(process.cwd(), relPath);

    // Strict containment inside process.cwd()
    if (!target.startsWith(process.cwd() + path.sep)) {
      throw new Error(`非法路径穿透尝试: ${relPath}`);
    }

    // Protect user data & media directory from being overwritten by update
    if (target.startsWith(DATA_DIR + path.sep) || target === DATA_DIR) {
      continue;
    }

    fs.mkdirSync(path.dirname(target), { recursive: true });
    const content = await file.async('nodebuffer');
    fs.writeFileSync(target, content);
  }

  return backup;
}

async function checkRemoteUpdate(customUrl?: string): Promise<{
  hasUpdate: boolean;
  currentVersion: string;
  latestVersion: string;
  releaseNotes: string;
  downloadUrl: string;
}> {
  const targetUrl = customUrl || updateConfig.checkUrl;
  if (!targetUrl) {
    throw new Error('未配置更新源地址');
  }

  updateProgress = { status: 'checking', progress: 10, message: '正在检查最新版本...' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    const resp = await fetch(targetUrl, { signal: controller.signal });
    clearTimeout(timer);
    if (!resp.ok) {
      throw new Error(`更新源响应错误: HTTP ${resp.status}`);
    }
    const data = (await resp.json()) as {
      version?: string;
      tag_name?: string;
      latestVersion?: string;
      releaseNotes?: string;
      body?: string;
      downloadUrl?: string;
      assets?: Array<{ browser_download_url?: string; name?: string }>;
    };

    const latest =
      data.version ||
      data.latestVersion ||
      data.tag_name?.replace(/^v/i, '') ||
      SERVER_VERSION;
    const notes = data.releaseNotes || data.body || '常规优化与稳定性提升';
    let dlUrl = data.downloadUrl || '';

    if (!dlUrl && Array.isArray(data.assets)) {
      const zipAsset = data.assets.find((a) => a.name?.endsWith('.zip'));
      if (zipAsset?.browser_download_url) {
        dlUrl = zipAsset.browser_download_url;
      }
    }

    const hasUpdate = compareSemver(latest, SERVER_VERSION) > 0;
    updateConfig.lastCheckedAt = new Date().toISOString();
    updateConfig.latestVersion = latest;
    updateConfig.releaseNotes = notes;
    updateConfig.downloadUrl = dlUrl;
    writeJsonAtomic(UPDATE_CONFIG_FILE, updateConfig);

    updateProgress = {
      status: 'idle',
      progress: 100,
      message: hasUpdate ? `发现新版本 v${latest}` : '已是最新版本',
    };

    return {
      hasUpdate,
      currentVersion: SERVER_VERSION,
      latestVersion: latest,
      releaseNotes: notes,
      downloadUrl: dlUrl,
    };
  } catch (err) {
    clearTimeout(timer);
    const msg = err instanceof Error ? err.message : '检查更新失败';
    updateProgress = { status: 'error', progress: 0, message: msg, error: msg };
    throw new Error(msg);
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
      'GET, POST, PUT, DELETE, HEAD, OPTIONS'
    );
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Range, X-Media-Id, X-Bundle-Id, X-File-Name, X-Client-Id'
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
    });
  });

  // Full State Snapshot
  app.get('/api/state', (_req: Request, res: Response) => {
    res.json({
      projects: store.projects,
      assets: store.assets,
      inputs: store.inputs,
      standbyConfig: store.standbyConfig,
      liveState: store.liveState,
      revisions: store.revisions,
      peers: getPeerList(),
      lastScreenReport,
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
    const writeStream = fs.createWriteStream(targetPath);

    req.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BYTES) {
        aborted = true;
        writeStream.destroy();
        fs.unlink(targetPath, () => {});
        res.status(413).json({ error: 'File exceeds 512MB limit' });
      }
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
        uploadedAt: new Date().toISOString(),
      };
      store.mediaFiles[mediaId] = newMeta;
      writeJsonAtomic(MEDIA_INDEX_FILE, store.mediaFiles);
      res.json({
        ok: true,
        mediaId,
        sizeBytes: totalBytes,
        mimeType: resolvedMime,
        url: `/api/media/file/${mediaId}`,
      });

      // Background probe + pre-transcode incompatible video codecs to H.264/AAC MP4
      if (isVideoExtension(storedName, resolvedMime)) {
        void probeMediaMeta(mediaId).then((probed) => {
          if (probed?.needsTranscode) {
            void ensureCompatVideo(mediaId);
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

    if (fs.existsSync(targetPath) && fs.statSync(targetPath).isDirectory()) {
      targetPath = path.join(targetPath, 'index.html');
    }

    if (!fs.existsSync(targetPath) || !fs.statSync(targetPath).isFile()) {
      res.status(404).send('Asset not found');
      return;
    }

    const mime = resolveMediaMime(targetPath);
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    fs.createReadStream(targetPath).pipe(res);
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
    });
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

  app.head('/api/media/file/:mediaId', handleMediaServe);
  app.get('/api/media/file/:mediaId', handleMediaServe);
  app.head('/api/media/compat/:mediaId', handleCompatMediaServe);
  app.get('/api/media/compat/:mediaId', handleCompatMediaServe);

  // JSON Body Routes for Projects, Assets, Standby, Live Control
  app.use('/api', express.json({ limit: '50mb' }));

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

  app.delete('/api/media/:mediaId', (req: Request, res: Response) => {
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
    const sourceMode: AppMode = req.body?.sourceMode === 'screen' ? 'screen' : 'director';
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

  function triggerServerRestart() {
    broadcast({
      type: 'server:restarting',
      message: '服务端升级完成，正在重启服务...',
    });
    updateProgress = { status: 'restarting', progress: 100, message: '服务重启中...' };
    setTimeout(() => {
      try {
        server.close();
      } catch {
        // Ignore
      }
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
    }, 1200);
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

  app.put('/api/system/update/config', (req: Request, res: Response) => {
    const checkUrl =
      typeof req.body?.checkUrl === 'string' ? req.body.checkUrl.trim() : updateConfig.checkUrl;
    const autoCheck =
      typeof req.body?.autoCheck === 'boolean' ? req.body.autoCheck : updateConfig.autoCheck;
    updateConfig.checkUrl = checkUrl;
    updateConfig.autoCheck = autoCheck;
    writeJsonAtomic(UPDATE_CONFIG_FILE, updateConfig);
    res.json({ ok: true, updateConfig });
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
    const downloadUrl =
      typeof req.body?.downloadUrl === 'string' && req.body.downloadUrl.trim()
        ? req.body.downloadUrl.trim()
        : updateConfig.downloadUrl;

    if (!downloadUrl) {
      res.status(400).json({ error: '缺少更新包下载地址' });
      return;
    }

    updateProgress = { status: 'downloading', progress: 20, message: '正在下载升级包...' };
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 60000);
      const resp = await fetch(downloadUrl, { signal: controller.signal });
      clearTimeout(timer);

      if (!resp.ok) {
        throw new Error(`下载更新包失败: HTTP ${resp.status}`);
      }

      updateProgress = { status: 'applying', progress: 70, message: '正在备份并应用更新...' };
      const arrayBuf = await resp.arrayBuffer();
      const buf = Buffer.from(arrayBuf);
      const backup = await applyZipPayload(buf);

      updateProgress = { status: 'ready', progress: 95, message: '更新已就绪，正在重启服务...' };
      res.json({ ok: true, backupFile: backup.fileName });
      triggerServerRestart();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '应用更新失败';
      updateProgress = { status: 'error', progress: 0, message: msg, error: msg };
      res.status(500).json({ error: msg });
    }
  });

  // Direct offline update package upload (supports up to 200MB)
  app.post('/api/system/update/upload', (req: Request, res: Response) => {
    updateProgress = { status: 'downloading', progress: 30, message: '正在接收升级包...' };
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    const MAX_ZIP_BYTES = 200 * 1024 * 1024;
    let aborted = false;

    req.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_ZIP_BYTES) {
        aborted = true;
        req.destroy();
        updateProgress = { status: 'error', progress: 0, message: '升级包超过 200MB 限制' };
        res.status(413).json({ error: '升级包超过 200MB 限制' });
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', async () => {
      if (aborted) return;
      updateProgress = { status: 'applying', progress: 75, message: '正在解压并替换文件...' };
      try {
        const buf = Buffer.concat(chunks);
        const backup = await applyZipPayload(buf);
        updateProgress = { status: 'ready', progress: 95, message: '升级包已安装，重启中...' };
        res.json({ ok: true, backupFile: backup.fileName });
        triggerServerRestart();
      } catch (err) {
        const msg = err instanceof Error ? err.message : '解压升级包失败';
        updateProgress = { status: 'error', progress: 0, message: msg, error: msg };
        res.status(500).json({ error: msg });
      }
    });

    req.on('error', () => {
      if (!aborted) {
        updateProgress = { status: 'error', progress: 0, message: '传输中断' };
        res.status(500).json({ error: '传输中断' });
      }
    });
  });

  // Rollback to a previous backup
  app.post('/api/system/update/rollback', async (req: Request, res: Response) => {
    const backupId = sanitizeMediaId(String(req.body?.backupId || ''));
    if (!backupId || !backupId.endsWith('.zip')) {
      res.status(400).json({ error: '无效的备份文件标识' });
      return;
    }

    const backupPath = resolveSafePathInDir(BACKUP_DIR, backupId);
    if (!backupPath || !fs.existsSync(backupPath)) {
      res.status(404).json({ error: '未找到该备份文件' });
      return;
    }

    updateProgress = { status: 'applying', progress: 50, message: '正在恢复历史备份...' };
    try {
      const buf = fs.readFileSync(backupPath);
      await applyZipPayload(buf);
      updateProgress = { status: 'ready', progress: 95, message: '已回滚，正在重启服务...' };
      res.json({ ok: true, backupId });
      triggerServerRestart();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '回滚失败';
      updateProgress = { status: 'error', progress: 0, message: msg, error: msg };
      res.status(500).json({ error: msg });
    }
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
    triggerServerRestart();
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
        conn.mode = msg.mode === 'screen' ? 'screen' : 'director';
        conn.label =
          typeof msg.label === 'string' && msg.label.trim()
            ? msg.label.trim().slice(0, 48)
            : conn.mode === 'screen'
              ? '大屏幕端'
              : '导播台';

        sendWs(ws, {
          type: 'init:state',
          projects: store.projects,
          assets: store.assets,
          inputs: store.inputs,
          standbyConfig: store.standbyConfig,
          liveState: store.liveState,
          revisions: store.revisions,
          peers: getPeerList(),
          lastScreenReport,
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
        return;
      }

      if (type === 'screen:report' && typeof msg.report === 'object' && msg.report) {
        lastScreenReport = msg.report;
        broadcastToMode('director', {
          type: 'screen:telemetry',
          report: msg.report,
        });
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
      broadcast({ type: 'peers:update', peers: getPeerList() });
    });
  });

  // Frontend Hosting (Vite Middleware in Dev, Static Dist in Prod)
  const isProd =
    process.env.NODE_ENV === 'production' ||
    process.argv.includes('--prod') ||
    process.argv.includes('--server-only');

  if (!isProd) {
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

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[新艺通服务端] listening on http://0.0.0.0:${PORT}`);
    console.log(`[新艺通服务端] data directory: ${DATA_DIR}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
