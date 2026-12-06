import {
  AppMode,
  InputSource,
  LiveControlState,
  LyricControlCommand,
  LyricSong,
  LyricSyncSnapshot,
  MediaAsset,
  PeerInfo,
  Project,
  ScreenRuntimeReport,
  StandbyConfig,
} from '../types/program';
import { getMediaRecord, saveMediaBlob, setMediaServerBaseUrl } from './mediaStore';
import { getOrCreateClientId, normalizeServerUrl, toWebSocketUrl } from './startupConfig';
import type { UpdateProgress } from './systemService';

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected';

export interface ServerModelPullProgress {
  presetId: string;
  status: 'not_downloaded' | 'downloading' | 'downloaded' | 'error';
  progress: number;
  downloadedBytes: number;
  totalBytes: number;
  currentFile?: string;
  error?: string;
  updatedAt?: string;
}

export interface SyncCallbacks {
  onStatusChange?: (status: ConnectionStatus, rttMs: number | null, p2pReady: boolean) => void;
  onInitState?: (payload: {
    projects: Project[];
    assets: MediaAsset[];
    inputs?: InputSource[];
    lyrics?: LyricSong[];
    lyricSync?: LyricSyncSnapshot | null;
    standbyConfig: StandbyConfig;
    liveState: LiveControlState;
    peers: PeerInfo[];
    lastScreenReport: ScreenRuntimeReport | null;
  }) => void;
  onProjectsSync?: (projects: Project[]) => void;
  onAssetsSync?: (assets: MediaAsset[]) => void;
  onInputsSync?: (inputs: InputSource[]) => void;
  onLyricsSync?: (lyrics: LyricSong[]) => void;
  onStandbySync?: (config: StandbyConfig) => void;
  onLiveSync?: (liveState: LiveControlState) => void;
  onPeersUpdate?: (peers: PeerInfo[]) => void;
  onScreenTelemetry?: (report: ScreenRuntimeReport) => void;
  onBurstMediaReceived?: (mediaId: string, fileName: string) => void;
}

interface IncomingBurstTransfer {
  mediaId: string;
  fileName: string;
  mimeType: string;
  chunks: ArrayBuffer[];
}

interface PeerRtcSession {
  peerId: string;
  pc: RTCPeerConnection;
  dc: RTCDataChannel | null;
  incoming: IncomingBurstTransfer | null;
}

export async function testServerConnection(serverUrl: string): Promise<{
  ok: boolean;
  rttMs: number;
  directorsCount: number;
  screensCount: number;
  error?: string;
}> {
  const base = normalizeServerUrl(serverUrl);
  if (!base) {
    return { ok: false, rttMs: 0, directorsCount: 0, screensCount: 0, error: '请输入服务器地址' };
  }
  const start = performance.now();
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 5000);
    const resp = await fetch(`${base}/api/health`, { signal: controller.signal });
    window.clearTimeout(timer);
    if (!resp.ok) {
      return {
        ok: false,
        rttMs: 0,
        directorsCount: 0,
        screensCount: 0,
        error: `HTTP ${resp.status}`,
      };
    }
    const data = (await resp.json()) as {
      ok?: boolean;
      directorsCount?: number;
      screensCount?: number;
    };
    const rttMs = Math.max(1, Math.round(performance.now() - start));
    return {
      ok: Boolean(data?.ok),
      rttMs,
      directorsCount: data?.directorsCount || 0,
      screensCount: data?.screensCount || 0,
    };
  } catch (err) {
    return {
      ok: false,
      rttMs: 0,
      directorsCount: 0,
      screensCount: 0,
      error: err instanceof Error ? err.message : '连接超时或不可达',
    };
  }
}

export async function uploadMediaToServer(
  serverUrl: string,
  mediaId: string,
  blob: Blob,
  fileName: string
): Promise<boolean> {
  const base = normalizeServerUrl(serverUrl);
  if (!base) return false;
  try {
    const resp = await fetch(`${base}/api/media/upload`, {
      method: 'POST',
      headers: {
        'Content-Type': blob.type || 'application/octet-stream',
        'X-Media-Id': mediaId,
        'X-File-Name': encodeURIComponent(fileName),
      },
      body: blob,
    });
    return resp.ok;
  } catch {
    return false;
  }
}

export async function deleteMediaFromServer(
  serverUrl: string,
  mediaId: string
): Promise<void> {
  const base = normalizeServerUrl(serverUrl);
  if (!base) return;
  try {
    await fetch(`${base}/api/media/${encodeURIComponent(mediaId)}`, {
      method: 'DELETE',
    });
  } catch {
    // Ignore cleanup failures
  }
}

export class XinyitongSyncClient {
  private readonly clientId = getOrCreateClientId();
  private serverUrl = '';
  private mode: AppMode = 'director';
  private ws: WebSocket | null = null;
  private status: ConnectionStatus = 'disconnected';
  private rttMs: number | null = null;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private reconnectAttempt = 0;
  private disposed = false;
  private callbacks: SyncCallbacks = {};
  private rtcSessions = new Map<string, PeerRtcSession>();
  private updateProgressListeners = new Set<(progress: UpdateProgress) => void>();
  private modelPullListeners = new Set<(progress: ServerModelPullProgress) => void>();
  private lyricTickListeners = new Set<(snapshot: LyricSyncSnapshot) => void>();
  private lyricCommandListeners = new Set<(command: LyricControlCommand) => void>();
  private lyricSongsListeners = new Set<(songs: LyricSong[]) => void>();

  setCallbacks(cb: SyncCallbacks): void {
    this.callbacks = cb;
  }

  subscribeUpdateProgress(listener: (progress: UpdateProgress) => void): () => void {
    this.updateProgressListeners.add(listener);
    return () => {
      this.updateProgressListeners.delete(listener);
    };
  }

  subscribeModelPullProgress(listener: (progress: ServerModelPullProgress) => void): () => void {
    this.modelPullListeners.add(listener);
    return () => {
      this.modelPullListeners.delete(listener);
    };
  }

  subscribeLyricTicks(listener: (snapshot: LyricSyncSnapshot) => void): () => void {
    this.lyricTickListeners.add(listener);
    return () => {
      this.lyricTickListeners.delete(listener);
    };
  }

  subscribeLyricCommands(listener: (command: LyricControlCommand) => void): () => void {
    this.lyricCommandListeners.add(listener);
    return () => {
      this.lyricCommandListeners.delete(listener);
    };
  }

  subscribeLyricSongs(listener: (songs: LyricSong[]) => void): () => void {
    this.lyricSongsListeners.add(listener);
    return () => {
      this.lyricSongsListeners.delete(listener);
    };
  }

  private emitLyricTick(snapshot: LyricSyncSnapshot): void {
    for (const listener of this.lyricTickListeners) {
      listener(snapshot);
    }
  }

  private emitLyricCommand(command: LyricControlCommand): void {
    for (const listener of this.lyricCommandListeners) {
      listener(command);
    }
  }

  getClientId(): string {
    return this.clientId;
  }

  getServerUrl(): string {
    return this.serverUrl;
  }

  isP2pReady(): boolean {
    for (const s of this.rtcSessions.values()) {
      if (s.dc && s.dc.readyState === 'open') return true;
    }
    return false;
  }

  connect(serverUrl: string, mode: AppMode): void {
    const normalized = normalizeServerUrl(serverUrl);
    const sameTarget = normalized === this.serverUrl && mode === this.mode;
    if (sameTarget && this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    this.disposed = false;
    this.serverUrl = normalized;
    this.mode = mode;
    setMediaServerBaseUrl(normalized);

    this.cleanupSocket();
    this.cleanupAllRtc();

    if (!normalized) {
      this.updateStatus('disconnected', null);
      return;
    }

    this.openSocket();
  }

  switchMode(mode: AppMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    this.cleanupAllRtc();
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.sendWs({
        type: 'hello',
        clientId: this.clientId,
        mode: this.mode,
      });
    }
  }

  disconnect(): void {
    this.disposed = true;
    this.cleanupSocket();
    this.cleanupAllRtc();
    this.updateStatus('disconnected', null);
  }

  private updateStatus(next: ConnectionStatus, rtt: number | null): void {
    this.status = next;
    this.rttMs = rtt;
    this.callbacks.onStatusChange?.(next, rtt, this.isP2pReady());
  }

  private openSocket(): void {
    const wsUrl = toWebSocketUrl(this.serverUrl);
    if (!wsUrl) {
      this.updateStatus('disconnected', null);
      return;
    }

    this.updateStatus('connecting', this.rttMs);
    let socket: WebSocket;
    try {
      socket = new WebSocket(wsUrl);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = socket;

    socket.onopen = () => {
      this.reconnectAttempt = 0;
      this.updateStatus('connected', this.rttMs);
      this.sendWs({
        type: 'hello',
        clientId: this.clientId,
        mode: this.mode,
      });
      this.startPingLoop();
    };

    socket.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(event.data) as Record<string, unknown>;
      } catch {
        return;
      }
      this.handleWsMessage(msg);
    };

    socket.onclose = () => {
      if (this.ws === socket) {
        this.ws = null;
      }
      this.stopPingLoop();
      this.updateStatus('disconnected', null);
      if (!this.disposed) {
        this.scheduleReconnect();
      }
    };

    socket.onerror = () => {
      // Handled by onclose
    };
  }

  private cleanupSocket(): void {
    this.stopPingLoop();
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.onclose = null;
        this.ws.close();
      } catch {
        // Ignore close error
      }
      this.ws = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== null || this.disposed || !this.serverUrl) return;
    const delay = Math.min(8000, 1000 * Math.pow(1.5, this.reconnectAttempt));
    this.reconnectAttempt += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.disposed && this.serverUrl) {
        this.openSocket();
      }
    }, delay);
  }

  private startPingLoop(): void {
    this.stopPingLoop();
    this.sendWs({ type: 'ping', ts: performance.now() });
    this.pingTimer = window.setInterval(() => {
      this.sendWs({ type: 'ping', ts: performance.now() });
    }, 5000);
  }

  private stopPingLoop(): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private sendWs(payload: unknown): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  private handleWsMessage(msg: Record<string, unknown>): void {
    const type = String(msg.type || '');

    if (type === 'pong' && typeof msg.ts === 'number') {
      const rtt = Math.max(1, Math.round(performance.now() - msg.ts));
      this.updateStatus('connected', rtt);
      return;
    }

    if (type === 'init:state') {
      const peers = Array.isArray(msg.peers) ? (msg.peers as PeerInfo[]) : [];
      const lyrics = Array.isArray(msg.lyrics) ? (msg.lyrics as LyricSong[]) : [];
      const lyricSync = (msg.lyricSync as LyricSyncSnapshot) || null;
      this.callbacks.onInitState?.({
        projects: Array.isArray(msg.projects) ? (msg.projects as Project[]) : [],
        assets: Array.isArray(msg.assets) ? (msg.assets as MediaAsset[]) : [],
        inputs: Array.isArray(msg.inputs) ? (msg.inputs as InputSource[]) : [],
        lyrics,
        lyricSync,
        standbyConfig: msg.standbyConfig as StandbyConfig,
        liveState: msg.liveState as LiveControlState,
        peers,
        lastScreenReport: (msg.lastScreenReport as ScreenRuntimeReport) || null,
      });
      if (lyrics.length > 0) {
        for (const listener of this.lyricSongsListeners) listener(lyrics);
      }
      if (lyricSync) {
        this.emitLyricTick(lyricSync);
      }
      this.reconcileRtcPeers(peers);
      return;
    }

    if (type === 'peers:update' && Array.isArray(msg.peers)) {
      const peers = msg.peers as PeerInfo[];
      this.callbacks.onPeersUpdate?.(peers);
      this.reconcileRtcPeers(peers);
      return;
    }

    if (type === 'sync:projects' && Array.isArray(msg.projects)) {
      this.callbacks.onProjectsSync?.(msg.projects as Project[]);
      return;
    }

    if (type === 'sync:assets' && Array.isArray(msg.assets)) {
      this.callbacks.onAssetsSync?.(msg.assets as MediaAsset[]);
      return;
    }

    if (type === 'sync:inputs' && Array.isArray(msg.inputs)) {
      this.callbacks.onInputsSync?.(msg.inputs as InputSource[]);
      return;
    }

    if (type === 'sync:lyrics' && Array.isArray(msg.lyrics)) {
      const songs = msg.lyrics as LyricSong[];
      this.callbacks.onLyricsSync?.(songs);
      for (const listener of this.lyricSongsListeners) listener(songs);
      return;
    }

    if (type === 'lyric:tick' && msg.snapshot) {
      this.emitLyricTick(msg.snapshot as LyricSyncSnapshot);
      return;
    }

    if (type === 'lyric:command' && msg.command) {
      this.emitLyricCommand(msg.command as LyricControlCommand);
      return;
    }

    if (type === 'sync:standby' && msg.standbyConfig) {
      this.callbacks.onStandbySync?.(msg.standbyConfig as StandbyConfig);
      return;
    }

    if (type === 'sync:live' && msg.liveState) {
      this.callbacks.onLiveSync?.(msg.liveState as LiveControlState);
      return;
    }

    if (type === 'screen:telemetry' && msg.report) {
      this.callbacks.onScreenTelemetry?.(msg.report as ScreenRuntimeReport);
      return;
    }

    if (type === 'update:progress' && msg.updateProgress) {
      const progress = msg.updateProgress as UpdateProgress;
      for (const listener of this.updateProgressListeners) {
        listener(progress);
      }
      return;
    }

    if (type === 'server:restarting') {
      const progress: UpdateProgress = {
        status: 'restarting',
        progress: 100,
        message: typeof msg.message === 'string' ? msg.message : '服务端正在重启，请等待重连...',
        targetVersion: typeof msg.targetVersion === 'string' ? msg.targetVersion : undefined,
      };
      for (const listener of this.updateProgressListeners) {
        listener(progress);
      }
      return;
    }

    if (type === 'model:pull_progress') {
      const mp = msg as unknown as ServerModelPullProgress;
      for (const listener of this.modelPullListeners) {
        listener(mp);
      }
      return;
    }

    if (type === 'rtc:signal' && typeof msg.fromClientId === 'string' && msg.signal) {
      void this.handleRtcSignal(
        msg.fromClientId,
        msg.signal as {
          type: 'offer' | 'answer' | 'ice';
          sdp?: RTCSessionDescriptionInit;
          candidate?: RTCIceCandidateInit;
        }
      );
    }
  }

  // --- WebRTC P2P Fast Local Channel ---

  private cleanupAllRtc(): void {
    for (const session of this.rtcSessions.values()) {
      try {
        session.dc?.close();
        session.pc.close();
      } catch {
        // Ignore cleanup errors
      }
    }
    this.rtcSessions.clear();
    this.callbacks.onStatusChange?.(this.status, this.rttMs, false);
  }

  private reconcileRtcPeers(peers: PeerInfo[]): void {
    if (typeof RTCPeerConnection === 'undefined') return;
    if (this.mode !== 'director') return;

    const screenIds = new Set(
      peers.filter((p) => p.mode === 'screen' && p.clientId !== this.clientId).map((p) => p.clientId)
    );

    // Close stale sessions
    for (const [peerId, session] of this.rtcSessions.entries()) {
      if (!screenIds.has(peerId)) {
        try {
          session.dc?.close();
          session.pc.close();
        } catch {
          // Ignore
        }
        this.rtcSessions.delete(peerId);
      }
    }

    // Initiate direct P2P DataChannel to new screen peers
    for (const peerId of screenIds) {
      if (!this.rtcSessions.has(peerId)) {
        void this.createOfferForPeer(peerId);
      }
    }
  }

  private setupDataChannel(session: PeerRtcSession, dc: RTCDataChannel): void {
    dc.binaryType = 'arraybuffer';
    session.dc = dc;

    dc.onopen = () => {
      this.callbacks.onStatusChange?.(this.status, this.rttMs, this.isP2pReady());
    };

    dc.onclose = () => {
      this.callbacks.onStatusChange?.(this.status, this.rttMs, this.isP2pReady());
    };

    dc.onmessage = async (event) => {
      if (event.data instanceof ArrayBuffer) {
        if (session.incoming) {
          session.incoming.chunks.push(event.data);
        }
        return;
      }

      if (typeof event.data !== 'string') return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(event.data) as Record<string, unknown>;
      } catch {
        return;
      }

      const kind = String(msg.kind || '');
      if (kind === 'live:command' && msg.liveState) {
        this.callbacks.onLiveSync?.(msg.liveState as LiveControlState);
      } else if (kind === 'standby:update' && msg.standbyConfig) {
        this.callbacks.onStandbySync?.(msg.standbyConfig as StandbyConfig);
      } else if (kind === 'lyric:tick' && msg.snapshot) {
        this.emitLyricTick(msg.snapshot as LyricSyncSnapshot);
      } else if (kind === 'lyric:command' && msg.command) {
        this.emitLyricCommand(msg.command as LyricControlCommand);
      } else if (kind === 'media:start' && typeof msg.mediaId === 'string') {
        session.incoming = {
          mediaId: msg.mediaId,
          fileName: String(msg.fileName || msg.mediaId),
          mimeType: String(msg.mimeType || 'application/octet-stream'),
          chunks: [],
        };
      } else if (kind === 'media:end' && session.incoming) {
        const transfer = session.incoming;
        session.incoming = null;
        const blob = new Blob(transfer.chunks, { type: transfer.mimeType });
        await saveMediaBlob(transfer.mediaId, blob, transfer.fileName);
        this.callbacks.onBurstMediaReceived?.(transfer.mediaId, transfer.fileName);
      }
    };
  }

  private async createOfferForPeer(peerId: string): Promise<void> {
    try {
      const pc = new RTCPeerConnection({ iceServers: [] });
      const session: PeerRtcSession = { peerId, pc, dc: null, incoming: null };
      this.rtcSessions.set(peerId, session);

      const dc = pc.createDataChannel('xinyitong-fast', { ordered: true });
      this.setupDataChannel(session, dc);

      pc.onicecandidate = (e) => {
        if (e.candidate) {
          this.sendWs({
            type: 'rtc:signal',
            toClientId: peerId,
            signal: { type: 'ice', candidate: e.candidate.toJSON() },
          });
        }
      };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.sendWs({
        type: 'rtc:signal',
        toClientId: peerId,
        signal: { type: 'offer', sdp: offer },
      });
    } catch {
      this.rtcSessions.delete(peerId);
    }
  }

  private async handleRtcSignal(
    fromClientId: string,
    signal: {
      type: 'offer' | 'answer' | 'ice';
      sdp?: RTCSessionDescriptionInit;
      candidate?: RTCIceCandidateInit;
    }
  ): Promise<void> {
    if (typeof RTCPeerConnection === 'undefined') return;
    try {
      let session = this.rtcSessions.get(fromClientId);

      if (signal.type === 'offer' && signal.sdp) {
        if (session) {
          session.pc.close();
        }
        const pc = new RTCPeerConnection({ iceServers: [] });
        session = { peerId: fromClientId, pc, dc: null, incoming: null };
        this.rtcSessions.set(fromClientId, session);

        pc.ondatachannel = (ev) => {
          if (session) this.setupDataChannel(session, ev.channel);
        };

        pc.onicecandidate = (e) => {
          if (e.candidate) {
            this.sendWs({
              type: 'rtc:signal',
              toClientId: fromClientId,
              signal: { type: 'ice', candidate: e.candidate.toJSON() },
            });
          }
        };

        await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        this.sendWs({
          type: 'rtc:signal',
          toClientId: fromClientId,
          signal: { type: 'answer', sdp: answer },
        });
        return;
      }

      if (!session) return;

      if (signal.type === 'answer' && signal.sdp) {
        await session.pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
      } else if (signal.type === 'ice' && signal.candidate) {
        await session.pc.addIceCandidate(new RTCIceCandidate(signal.candidate));
      }
    } catch {
      // Fallback cleanly to WebSocket if P2P ICE fails across subnets
    }
  }

  // --- Public Sync & Control Methods ---

  pushProjects(projects: Project[]): void {
    this.sendWs({ type: 'projects:sync', projects });
  }

  pushAssets(assets: MediaAsset[]): void {
    this.sendWs({ type: 'assets:sync', assets });
  }

  pushInputs(inputs: InputSource[]): void {
    this.sendWs({ type: 'inputs:sync', inputs });
  }

  pushLyrics(lyrics: LyricSong[]): void {
    this.sendWs({ type: 'lyrics:sync', lyrics });
  }

  sendLyricTick(snapshot: LyricSyncSnapshot): void {
    const json = JSON.stringify({ kind: 'lyric:tick', snapshot });
    let sentP2p = false;
    for (const s of this.rtcSessions.values()) {
      if (s.dc?.readyState === 'open') {
        try {
          s.dc.send(json);
          sentP2p = true;
        } catch {
          // Ignore P2P transient error
        }
      }
    }
    if (!sentP2p) {
      this.sendWs({ type: 'lyric:tick', snapshot });
    }
  }

  sendLyricCommand(command: LyricControlCommand): void {
    const json = JSON.stringify({ kind: 'lyric:command', command });
    for (const s of this.rtcSessions.values()) {
      if (s.dc?.readyState === 'open') {
        try {
          s.dc.send(json);
        } catch {
          // Ignore P2P transient error
        }
      }
    }
    this.sendWs({ type: 'lyric:command', command });
    this.emitLyricCommand(command);
  }

  pushStandbyConfig(standbyConfig: StandbyConfig): void {
    const json = JSON.stringify({ kind: 'standby:update', standbyConfig });
    for (const s of this.rtcSessions.values()) {
      if (s.dc?.readyState === 'open') {
        try {
          s.dc.send(json);
        } catch {
          // Ignore P2P transient error
        }
      }
    }
    this.sendWs({ type: 'standby:update', standbyConfig });
  }

  sendLiveCommand(patch: Partial<LiveControlState>, optimisticFull?: LiveControlState): void {
    if (optimisticFull) {
      const json = JSON.stringify({ kind: 'live:command', liveState: optimisticFull });
      for (const s of this.rtcSessions.values()) {
        if (s.dc?.readyState === 'open') {
          try {
            s.dc.send(json);
          } catch {
            // Ignore P2P transient error
          }
        }
      }
    }
    this.sendWs({ type: 'live:command', patch });
  }

  sendScreenReport(report: ScreenRuntimeReport): void {
    this.sendWs({ type: 'screen:report', report });
  }

  async syncRawMediaToServerAndPeers(
    mediaId: string,
    fileName: string,
    mimeType: string,
    blob: Blob
  ): Promise<void> {
    const uploadPromise = this.serverUrl
      ? uploadMediaToServer(this.serverUrl, mediaId, blob, fileName)
      : Promise.resolve(false);

    const p2pPromise = this.broadcastBurstBlob(
      mediaId,
      fileName,
      mimeType || 'application/octet-stream',
      blob
    );

    await Promise.all([uploadPromise, p2pPromise]);
  }

  async syncMediaAssetToServerAndPeers(asset: MediaAsset): Promise<void> {
    const rec = await getMediaRecord(asset.mediaId);
    if (!rec?.blob) return;

    await this.syncRawMediaToServerAndPeers(
      asset.mediaId,
      asset.fileName,
      rec.mimeType || asset.mimeType || 'application/octet-stream',
      rec.blob
    );
  }

  private async broadcastBurstBlob(
    mediaId: string,
    fileName: string,
    mimeType: string,
    blob: Blob
  ): Promise<void> {
    const openChannels: RTCDataChannel[] = [];
    for (const s of this.rtcSessions.values()) {
      if (s.dc && s.dc.readyState === 'open') {
        openChannels.push(s.dc);
      }
    }
    if (openChannels.length === 0) return;

    const buffer = await blob.arrayBuffer();
    const CHUNK_SIZE = 48 * 1024;

    for (const dc of openChannels) {
      try {
        dc.send(
          JSON.stringify({
            kind: 'media:start',
            mediaId,
            fileName,
            mimeType,
            totalSize: buffer.byteLength,
          })
        );

        for (let offset = 0; offset < buffer.byteLength; offset += CHUNK_SIZE) {
          if (dc.readyState !== 'open') break;
          while (dc.bufferedAmount > 4 * 1024 * 1024) {
            await new Promise((r) => window.setTimeout(r, 15));
          }
          const slice = buffer.slice(offset, Math.min(buffer.byteLength, offset + CHUNK_SIZE));
          dc.send(slice);
        }

        if (dc.readyState === 'open') {
          dc.send(JSON.stringify({ kind: 'media:end', mediaId }));
        }
      } catch {
        // Fallback to HTTP download on Screen side
      }
    }
  }
}

export const syncClient = new XinyitongSyncClient();
