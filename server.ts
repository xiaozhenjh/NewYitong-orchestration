import 'dotenv/config';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { WebSocketServer, WebSocket } from 'ws';

type AppMode = 'director' | 'screen';

interface MediaFileMeta {
  mediaId: string;
  fileName: string;
  storedName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedAt: string;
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
  mediaFiles: Record<string, MediaFileMeta>;
  standbyConfig: StandbyConfig;
  liveState: LiveControlState;
  revisions: {
    projects: number;
    assets: number;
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

const PROJECTS_FILE = path.join(DATA_DIR, 'projects.json');
const ASSETS_FILE = path.join(DATA_DIR, 'assets.json');
const MEDIA_INDEX_FILE = path.join(DATA_DIR, 'media-index.json');
const STANDBY_FILE = path.join(DATA_DIR, 'standby.json');
const LIVE_FILE = path.join(DATA_DIR, 'live.json');

const ALLOWED_MEDIA_EXTENSIONS = new Set([
  '.mp4',
  '.webm',
  '.mov',
  '.m4v',
  '.mkv',
  '.ogg',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.bmp',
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

function resolveSafeMediaPath(storedName: string): string | null {
  const safeBase = path.basename(storedName);
  const resolved = path.resolve(MEDIA_DIR, safeBase);
  if (!resolved.startsWith(MEDIA_DIR + path.sep)) {
    return null;
  }
  return resolved;
}

function inferExtension(fileName: string, mimeType: string): string {
  const ext = path.extname(fileName || '').toLowerCase();
  if (ALLOWED_MEDIA_EXTENSIONS.has(ext)) return ext;
  if (mimeType.includes('mp4')) return '.mp4';
  if (mimeType.includes('webm')) return '.webm';
  if (mimeType.includes('quicktime')) return '.mov';
  if (mimeType.includes('png')) return '.png';
  if (mimeType.includes('jpeg') || mimeType.includes('jpg')) return '.jpg';
  if (mimeType.includes('webp')) return '.webp';
  if (mimeType.includes('gif')) return '.gif';
  return '.bin';
}

ensureDirs();

const store: ServerStore = {
  projects: readJsonSafe<unknown[]>(PROJECTS_FILE, []),
  assets: readJsonSafe<unknown[]>(ASSETS_FILE, []),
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
    standby: 1,
    live: 1,
  },
};

const clients = new Map<WebSocket, ClientConn>();
let lastScreenReport: unknown = null;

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
      'Content-Type, Range, X-Media-Id, X-File-Name, X-Client-Id'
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
      !mimeType.startsWith('image/') &&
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

    writeStream.on('finish', () => {
      if (aborted) return;
      store.mediaFiles[mediaId] = {
        mediaId,
        fileName,
        storedName,
        mimeType,
        sizeBytes: totalBytes,
        uploadedAt: new Date().toISOString(),
      };
      writeJsonAtomic(MEDIA_INDEX_FILE, store.mediaFiles);
      res.json({
        ok: true,
        mediaId,
        sizeBytes: totalBytes,
        url: `/api/media/file/${mediaId}`,
      });
    });

    writeStream.on('error', () => {
      if (!aborted) {
        res.status(500).json({ error: 'Failed to write media file' });
      }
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

    const stat = fs.statSync(filePath);
    const total = stat.size;
    const contentType = meta.mimeType || 'application/octet-stream';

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

  app.head('/api/media/file/:mediaId', handleMediaServe);
  app.get('/api/media/file/:mediaId', handleMediaServe);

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
      delete store.mediaFiles[mediaId];
      writeJsonAtomic(MEDIA_INDEX_FILE, store.mediaFiles);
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

  // Attach WebSocket Server on /ws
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
