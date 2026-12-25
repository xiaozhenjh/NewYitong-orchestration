import {
  AppMode,
  DistributedTask,
  DistributedTaskStatus,
  DistributedTaskTransport,
  DistributedTaskType,
  InputSource,
  LiveControlState,
  LyricControlCommand,
  LyricSong,
  LyricSyncSnapshot,
  MediaAsset,
  NodeComputeCapability,
  PeerInfo,
  Project,
  ScreenRuntimeReport,
  StandbyConfig,
} from '../types/program';
import { getMediaRecord, saveMediaBlob, setMediaServerBaseUrl } from './mediaStore';
import { getOrCreateClientId, normalizeServerUrl, toWebSocketUrl } from './startupConfig';
import {
  BluetoothLinkState,
  BluetoothPacket,
  bluetoothTransport,
} from './bluetoothTransport';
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
    tasks?: DistributedTask[];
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
  onTasksSync?: (tasks: DistributedTask[]) => void;
}

export interface IncomingTaskBlob {
  taskId: string;
  fileName: string;
  mimeType: string;
  blob: Blob;
}

export interface TaskLifecycleEvent {
  type: 'created' | 'progress' | 'completed' | 'failed' | 'canceled' | 'sync';
  task?: DistributedTask;
  tasks: DistributedTask[];
}

interface IncomingBurstTransfer {
  mediaId: string;
  fileName: string;
  mimeType: string;
  chunks: ArrayBuffer[];
}

interface IncomingTaskTransfer {
  taskId: string;
  fileName: string;
  mimeType: string;
  chunks: ArrayBuffer[];
}

interface PeerRtcSession {
  peerId: string;
  pc: RTCPeerConnection;
  dc: RTCDataChannel | null;
  incoming: IncomingBurstTransfer | null;
  incomingTask: IncomingTaskTransfer | null;
}

export async function testServerConnection(serverUrl: string): Promise<{
  ok: boolean;
  rttMs: number;
  directorsCount: number;
  screensCount: number;
  remotesCount: number;
  error?: string;
}> {
  const base = normalizeServerUrl(serverUrl);
  if (!base) {
    return {
      ok: false,
      rttMs: 0,
      directorsCount: 0,
      screensCount: 0,
      remotesCount: 0,
      error: '请输入服务器地址',
    };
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
        remotesCount: 0,
        error: `HTTP ${resp.status}`,
      };
    }
    const data = (await resp.json()) as {
      ok?: boolean;
      directorsCount?: number;
      screensCount?: number;
      remotesCount?: number;
    };
    const rttMs = Math.max(1, Math.round(performance.now() - start));
    return {
      ok: Boolean(data?.ok),
      rttMs,
      directorsCount: data?.directorsCount || 0,
      screensCount: data?.screensCount || 0,
      remotesCount: data?.remotesCount || 0,
    };
  } catch (err) {
    return {
      ok: false,
      rttMs: 0,
      directorsCount: 0,
      screensCount: 0,
      remotesCount: 0,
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
        'X-Client-Id': getOrCreateClientId(),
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
  private btStateListeners = new Set<(state: BluetoothLinkState) => void>();
  private seenBtMsgIds = new Set<string>();
  private btSeq = 0;
  private btPingTimer: number | null = null;
  private latestProjectsSnapshot: Project[] = [];
  private latestLyricsSnapshot: LyricSong[] = [];
  private latestStandbySnapshot: StandbyConfig | null = null;
  private latestLiveSnapshot: LiveControlState | null = null;
  private p2pChangeListeners = new Set<() => void>();
  private peers: PeerInfo[] = [];
  private tasks: DistributedTask[] = [];
  private localCapabilities: Omit<NodeComputeCapability, 'clientId' | 'mode' | 'label'> = {
    modelsLoaded: [],
    canTranscode:
      typeof MediaRecorder !== 'undefined' && typeof HTMLCanvasElement !== 'undefined',
    activeTasks: 0,
  };
  private taskListeners = new Set<(tasks: DistributedTask[]) => void>();
  private taskEventListeners = new Set<(ev: TaskLifecycleEvent) => void>();
  private incomingTaskBlobListeners = new Set<(data: IncomingTaskBlob) => void>();

  constructor() {
    bluetoothTransport.subscribeState((state) => {
      for (const listener of this.btStateListeners) {
        listener(state);
      }
      if (state.status === 'connected') {
        this.sendBtPacket('bt:hello', {
          clientId: this.clientId,
          mode: this.mode,
          label:
            this.mode === 'screen'
              ? '大屏幕端'
              : this.mode === 'remote'
                ? '遥控器'
                : '导播台',
        });
        this.startBtPingLoop();
      } else {
        this.stopBtPingLoop();
      }
    });

    bluetoothTransport.subscribePackets((packet) => {
      this.handleBluetoothPacket(packet);
    });
  }

  setCallbacks(cb: SyncCallbacks): void {
    this.callbacks = cb;
  }

  subscribeBluetoothState(listener: (state: BluetoothLinkState) => void): () => void {
    this.btStateListeners.add(listener);
    listener(bluetoothTransport.getState());
    return () => {
      this.btStateListeners.delete(listener);
    };
  }

  getBluetoothState(): BluetoothLinkState {
    return bluetoothTransport.getState();
  }

  async connectBluetoothBle(): Promise<boolean> {
    return bluetoothTransport.connectBle();
  }

  async connectBluetoothSpp(): Promise<boolean> {
    return bluetoothTransport.connectSpp();
  }

  async disconnectBluetooth(): Promise<void> {
    await bluetoothTransport.disconnect();
  }

  getP2pPeerStatus(peerId: string): 'connected' | 'connecting' | 'idle' {
    if (!peerId || peerId === this.clientId) return 'connected';
    const session = this.rtcSessions.get(peerId);
    if (!session) return 'idle';
    if (session.dc?.readyState === 'open') return 'connected';
    if (
      session.pc.connectionState === 'connecting' ||
      session.pc.iceConnectionState === 'checking' ||
      session.dc?.readyState === 'connecting'
    ) {
      return 'connecting';
    }
    return 'idle';
  }

  async connectP2pPeer(peerId: string): Promise<boolean> {
    if (typeof RTCPeerConnection === 'undefined') return false;
    if (!peerId || peerId === this.clientId) return false;
    const existing = this.rtcSessions.get(peerId);
    if (existing) {
      try {
        existing.dc?.close();
        existing.pc.close();
      } catch {
        // Ignore
      }
      this.rtcSessions.delete(peerId);
    }
    await this.createOfferForPeer(peerId);
    this.notifyP2pChange();
    return true;
  }

  subscribeP2pChange(listener: () => void): () => void {
    this.p2pChangeListeners.add(listener);
    return () => {
      this.p2pChangeListeners.delete(listener);
    };
  }

  private notifyP2pChange(): void {
    this.callbacks.onStatusChange?.(this.status, this.rttMs, this.isP2pReady());
    for (const listener of this.p2pChangeListeners) {
      try {
        listener();
      } catch {
        // Ignore
      }
    }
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

  subscribeTasks(listener: (tasks: DistributedTask[]) => void): () => void {
    this.taskListeners.add(listener);
    listener(this.tasks);
    return () => {
      this.taskListeners.delete(listener);
    };
  }

  subscribeTaskEvents(listener: (ev: TaskLifecycleEvent) => void): () => void {
    this.taskEventListeners.add(listener);
    return () => {
      this.taskEventListeners.delete(listener);
    };
  }

  subscribeIncomingTaskBlobs(listener: (data: IncomingTaskBlob) => void): () => void {
    this.incomingTaskBlobListeners.add(listener);
    return () => {
      this.incomingTaskBlobListeners.delete(listener);
    };
  }

  getPeers(): PeerInfo[] {
    return this.peers;
  }

  getTasks(): DistributedTask[] {
    return this.tasks;
  }

  private emitTasks(type: TaskLifecycleEvent['type'], task?: DistributedTask): void {
    this.callbacks.onTasksSync?.(this.tasks);
    for (const listener of this.taskListeners) {
      try {
        listener(this.tasks);
      } catch {
        // Ignore
      }
    }
    for (const listener of this.taskEventListeners) {
      try {
        listener({ type, task, tasks: this.tasks });
      } catch {
        // Ignore
      }
    }
  }

  private upsertTask(task: DistributedTask): void {
    const idx = this.tasks.findIndex((t) => t.id === task.id);
    if (idx >= 0) {
      const next = this.tasks.slice();
      next[idx] = task;
      this.tasks = next;
    } else {
      this.tasks = [task, ...this.tasks].slice(0, 200);
    }
  }

  private buildFullCapabilities(): NodeComputeCapability {
    return {
      clientId: this.clientId,
      mode: this.mode,
      label:
        this.mode === 'screen'
          ? '大屏幕端'
          : this.mode === 'remote'
            ? '遥控器'
            : '导播台',
      modelsLoaded: this.localCapabilities.modelsLoaded,
      canTranscode: this.localCapabilities.canTranscode,
      activeTasks: this.localCapabilities.activeTasks,
      cpuScore: this.localCapabilities.cpuScore,
    };
  }

  updateLocalCapabilities(
    patch: Partial<Omit<NodeComputeCapability, 'clientId' | 'mode' | 'label'>>
  ): void {
    this.localCapabilities = {
      ...this.localCapabilities,
      ...patch,
    };
    this.sendWs({
      type: 'node:capabilities',
      capabilities: this.buildFullCapabilities(),
    });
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

  getRtcPeerCount(): number {
    let count = 0;
    for (const s of this.rtcSessions.values()) {
      if (s.dc && s.dc.readyState === 'open') count += 1;
    }
    return count;
  }

  isP2pReady(): boolean {
    return this.getRtcPeerCount() > 0;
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
        capabilities: this.buildFullCapabilities(),
      });
    }
    if (bluetoothTransport.isConnected()) {
      this.sendBtPacket('bt:hello', {
        clientId: this.clientId,
        mode: this.mode,
        label:
          this.mode === 'screen'
            ? '大屏幕端'
            : this.mode === 'remote'
              ? '遥控器'
              : '导播台',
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
        capabilities: this.buildFullCapabilities(),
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
      const projects = Array.isArray(msg.projects) ? (msg.projects as Project[]) : [];
      const tasks = Array.isArray(msg.tasks) ? (msg.tasks as DistributedTask[]) : [];
      this.peers = peers;
      this.tasks = tasks;
      if (projects.length > 0) this.latestProjectsSnapshot = projects;
      if (lyrics.length > 0) this.latestLyricsSnapshot = lyrics;
      if (msg.standbyConfig) this.latestStandbySnapshot = msg.standbyConfig as StandbyConfig;
      if (msg.liveState) this.latestLiveSnapshot = msg.liveState as LiveControlState;

      this.callbacks.onInitState?.({
        projects,
        assets: Array.isArray(msg.assets) ? (msg.assets as MediaAsset[]) : [],
        inputs: Array.isArray(msg.inputs) ? (msg.inputs as InputSource[]) : [],
        lyrics,
        lyricSync,
        standbyConfig: msg.standbyConfig as StandbyConfig,
        liveState: msg.liveState as LiveControlState,
        peers,
        lastScreenReport: (msg.lastScreenReport as ScreenRuntimeReport) || null,
        tasks,
      });
      this.emitTasks('sync');
      if (lyrics.length > 0) {
        for (const listener of this.lyricSongsListeners) listener(lyrics);
      }
      if (lyricSync) {
        this.emitLyricTick(lyricSync);
      }
      this.reconcileRtcPeers(peers);
      if (bluetoothTransport.isConnected()) {
        this.sendBtStateSync();
      }
      return;
    }

    if (type === 'peers:update' && Array.isArray(msg.peers)) {
      const peers = msg.peers as PeerInfo[];
      this.peers = peers;
      this.callbacks.onPeersUpdate?.(peers);
      this.reconcileRtcPeers(peers);
      return;
    }

    if (type === 'tasks:sync' && Array.isArray(msg.tasks)) {
      this.tasks = msg.tasks as DistributedTask[];
      this.emitTasks('sync');
      return;
    }

    if (type === 'task:created' && msg.task) {
      const task = msg.task as DistributedTask;
      this.upsertTask(task);
      this.emitTasks('created', task);
      return;
    }

    if (type === 'task:progress' && msg.task) {
      const task = msg.task as DistributedTask;
      this.upsertTask(task);
      this.emitTasks('progress', task);
      return;
    }

    if (type === 'task:completed' && msg.task) {
      const task = msg.task as DistributedTask;
      this.upsertTask(task);
      this.emitTasks('completed', task);
      return;
    }

    if (type === 'task:failed' && msg.task) {
      const task = msg.task as DistributedTask;
      this.upsertTask(task);
      this.emitTasks('failed', task);
      return;
    }

    if (type === 'task:canceled' && msg.task) {
      const task = msg.task as DistributedTask;
      this.upsertTask(task);
      this.emitTasks('canceled', task);
      return;
    }

    if (type === 'sync:projects' && Array.isArray(msg.projects)) {
      const projects = msg.projects as Project[];
      this.latestProjectsSnapshot = projects;
      this.callbacks.onProjectsSync?.(projects);
      if (bluetoothTransport.isConnected()) {
        this.sendBtStateSync();
      }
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
      this.latestLyricsSnapshot = songs;
      this.callbacks.onLyricsSync?.(songs);
      for (const listener of this.lyricSongsListeners) listener(songs);
      return;
    }

    if (type === 'lyric:tick' && msg.snapshot) {
      this.emitLyricTick(msg.snapshot as LyricSyncSnapshot);
      if (bluetoothTransport.isConnected()) {
        this.sendBtPacket('lyric:tick', { snapshot: msg.snapshot });
      }
      return;
    }

    if (type === 'lyric:command' && msg.command) {
      this.emitLyricCommand(msg.command as LyricControlCommand);
      if (bluetoothTransport.isConnected()) {
        this.sendBtPacket('lyric:command', { command: msg.command });
      }
      return;
    }

    if (type === 'sync:standby' && msg.standbyConfig) {
      const standbyConfig = msg.standbyConfig as StandbyConfig;
      this.latestStandbySnapshot = standbyConfig;
      this.callbacks.onStandbySync?.(standbyConfig);
      if (bluetoothTransport.isConnected()) {
        this.sendBtPacket('standby:update', { standbyConfig });
      }
      return;
    }

    if (type === 'sync:live' && msg.liveState) {
      const liveState = msg.liveState as LiveControlState;
      this.latestLiveSnapshot = liveState;
      this.callbacks.onLiveSync?.(liveState);
      if (bluetoothTransport.isConnected()) {
        this.sendBtPacket('live:command', { liveState });
      }
      return;
    }

    if (type === 'screen:telemetry' && msg.report) {
      const report = msg.report as ScreenRuntimeReport;
      this.callbacks.onScreenTelemetry?.(report);
      if (bluetoothTransport.isConnected()) {
        this.sendBtPacket('screen:telemetry', { report });
      }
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

  private getModeRank(mode: AppMode): number {
    if (mode === 'director') return 2;
    if (mode === 'remote') return 1;
    return 0;
  }

  private shouldInitiateRtc(peer: PeerInfo): boolean {
    const selfRank = this.getModeRank(this.mode);
    const peerRank = this.getModeRank(peer.mode);
    if (selfRank !== peerRank) return selfRank > peerRank;
    return this.clientId < peer.clientId;
  }

  private reconcileRtcPeers(peers: PeerInfo[]): void {
    if (typeof RTCPeerConnection === 'undefined') return;

    const validPeers = peers.filter(
      (p) =>
        p.clientId !== this.clientId &&
        !(this.mode === 'screen' && p.mode === 'screen')
    );
    const validIds = new Set(validPeers.map((p) => p.clientId));

    // Close stale sessions
    for (const [peerId, session] of this.rtcSessions.entries()) {
      if (!validIds.has(peerId)) {
        try {
          session.dc?.close();
          session.pc.close();
        } catch {
          // Ignore
        }
        this.rtcSessions.delete(peerId);
      }
    }

    // Initiate direct P2P DataChannel deterministically (no offer glare)
    for (const peer of validPeers) {
      if (!this.rtcSessions.has(peer.clientId) && this.shouldInitiateRtc(peer)) {
        void this.createOfferForPeer(peer.clientId);
      }
    }
    this.callbacks.onStatusChange?.(this.status, this.rttMs, this.isP2pReady());
  }

  private setupDataChannel(session: PeerRtcSession, dc: RTCDataChannel): void {
    dc.binaryType = 'arraybuffer';
    session.dc = dc;

    dc.onopen = () => {
      this.notifyP2pChange();
    };

    dc.onclose = () => {
      this.notifyP2pChange();
    };

    dc.onmessage = async (event) => {
      if (event.data instanceof ArrayBuffer) {
        if (session.incomingTask) {
          session.incomingTask.chunks.push(event.data);
        } else if (session.incoming) {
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
      } else if (kind === 'screen:telemetry' && msg.report) {
        this.callbacks.onScreenTelemetry?.(msg.report as ScreenRuntimeReport);
      } else if (kind === 'standby:update' && msg.standbyConfig) {
        this.callbacks.onStandbySync?.(msg.standbyConfig as StandbyConfig);
      } else if (kind === 'lyric:tick' && msg.snapshot) {
        this.emitLyricTick(msg.snapshot as LyricSyncSnapshot);
      } else if (kind === 'lyric:command' && msg.command) {
        this.emitLyricCommand(msg.command as LyricControlCommand);
      } else if (kind === 'task_media:start' && typeof msg.taskId === 'string') {
        session.incomingTask = {
          taskId: msg.taskId,
          fileName: String(msg.fileName || msg.taskId),
          mimeType: String(msg.mimeType || 'application/octet-stream'),
          chunks: [],
        };
      } else if (kind === 'task_media:end' && session.incomingTask) {
        const transfer = session.incomingTask;
        session.incomingTask = null;
        const blob = new Blob(transfer.chunks, { type: transfer.mimeType });
        for (const listener of this.incomingTaskBlobListeners) {
          try {
            listener({
              taskId: transfer.taskId,
              fileName: transfer.fileName,
              mimeType: transfer.mimeType,
              blob,
            });
          } catch {
            // Ignore listener errors
          }
        }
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
      const session: PeerRtcSession = {
        peerId,
        pc,
        dc: null,
        incoming: null,
        incomingTask: null,
      };
      this.rtcSessions.set(peerId, session);

      const dc = pc.createDataChannel('xinyitong-fast', { ordered: true });
      this.setupDataChannel(session, dc);

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
          if (this.rtcSessions.get(peerId) === session) {
            this.rtcSessions.delete(peerId);
            this.notifyP2pChange();
          }
        } else {
          this.notifyP2pChange();
        }
      };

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
        session = {
          peerId: fromClientId,
          pc,
          dc: null,
          incoming: null,
          incomingTask: null,
        };
        this.rtcSessions.set(fromClientId, session);

        pc.ondatachannel = (ev) => {
          if (session) this.setupDataChannel(session, ev.channel);
        };

        pc.onconnectionstatechange = () => {
          if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
            if (this.rtcSessions.get(fromClientId) === session) {
              this.rtcSessions.delete(fromClientId);
              this.notifyP2pChange();
            }
          } else {
            this.notifyP2pChange();
          }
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

  // --- Bluetooth P2P & Gateway Transport ---

  private recordSeenBtMsg(msgId: string): boolean {
    if (!msgId) return false;
    if (this.seenBtMsgIds.has(msgId)) return true;
    this.seenBtMsgIds.add(msgId);
    if (this.seenBtMsgIds.size > 300) {
      const first = this.seenBtMsgIds.values().next().value;
      if (first) this.seenBtMsgIds.delete(first);
    }
    return false;
  }

  private sendBtPacket(type: string, payload?: unknown): void {
    if (!bluetoothTransport.isConnected()) return;
    this.btSeq += 1;
    const msgId = `${this.clientId}_${this.btSeq}_${Date.now().toString(36)}`;
    this.recordSeenBtMsg(msgId);
    bluetoothTransport.sendPacket({
      v: 1,
      msgId,
      originId: this.clientId,
      type,
      payload,
    });
  }

  private startBtPingLoop(): void {
    this.stopBtPingLoop();
    this.sendBtPacket('bt:ping', { ts: performance.now() });
    this.btPingTimer = window.setInterval(() => {
      this.sendBtPacket('bt:ping', { ts: performance.now() });
    }, 5000);
  }

  private stopBtPingLoop(): void {
    if (this.btPingTimer !== null) {
      window.clearInterval(this.btPingTimer);
      this.btPingTimer = null;
    }
  }

  private compactProjectsForBluetooth(projects: Project[]): Project[] {
    return projects.slice(0, 12).map((p) => ({
      ...p,
      items: p.items.slice(0, 120).map((it) => ({
        ...it,
        thumbnailDataUrl: undefined,
        htmlContent: undefined,
      })),
    }));
  }

  private sendBtStateSync(): void {
    if (!bluetoothTransport.isConnected()) return;
    this.sendBtPacket('bt:state_sync', {
      liveState: this.latestLiveSnapshot,
      standbyConfig: this.latestStandbySnapshot,
      lyrics:
        this.latestLyricsSnapshot.length > 0
          ? this.latestLyricsSnapshot.slice(0, 24)
          : undefined,
      projects:
        this.latestProjectsSnapshot.length > 0
          ? this.compactProjectsForBluetooth(this.latestProjectsSnapshot)
          : undefined,
    });
  }

  private handleBluetoothPacket(packet: BluetoothPacket): void {
    if (packet.originId === this.clientId) return;
    if (this.recordSeenBtMsg(packet.msgId)) return;

    const payload = (packet.payload || {}) as Record<string, unknown>;

    if (packet.type === 'bt:ping' && typeof payload.ts === 'number') {
      this.sendBtPacket('bt:pong', { ts: payload.ts });
      return;
    }

    if (packet.type === 'bt:pong' && typeof payload.ts === 'number') {
      const rtt = Math.max(1, Math.round(performance.now() - payload.ts));
      bluetoothTransport.setRttMs(rtt);
      return;
    }

    if (packet.type === 'bt:hello') {
      if (this.mode === 'director' || this.mode === 'screen' || this.latestProjectsSnapshot.length > 0) {
        this.sendBtStateSync();
      }
      return;
    }

    if (packet.type === 'bt:state_sync') {
      if (Array.isArray(payload.lyrics) && payload.lyrics.length > 0) {
        const incomingLyrics = payload.lyrics as LyricSong[];
        this.latestLyricsSnapshot = incomingLyrics;
        this.callbacks.onLyricsSync?.(incomingLyrics);
        for (const listener of this.lyricSongsListeners) listener(incomingLyrics);
      }
      if (Array.isArray(payload.projects) && payload.projects.length > 0) {
        const incomingProjects = payload.projects as Project[];
        this.latestProjectsSnapshot = incomingProjects;
        this.callbacks.onProjectsSync?.(incomingProjects);
      }
      if (payload.standbyConfig) {
        const standby = payload.standbyConfig as StandbyConfig;
        this.latestStandbySnapshot = standby;
        this.callbacks.onStandbySync?.(standby);
      }
      if (payload.liveState) {
        const live = payload.liveState as LiveControlState;
        this.latestLiveSnapshot = live;
        this.callbacks.onLiveSync?.(live);
      }
      return;
    }

    if (packet.type === 'live:command') {
      const patch = (payload.patch || null) as Partial<LiveControlState> | null;
      const liveState = (payload.liveState || null) as LiveControlState | null;
      if (liveState) {
        this.latestLiveSnapshot = liveState;
        this.callbacks.onLiveSync?.(liveState);
      }
      // Bridge Bluetooth command onto WebRTC / WS mesh if this node is online
      if (patch && (this.status === 'connected' || this.isP2pReady())) {
        this.sendLiveCommand(patch, liveState || undefined, { skipBluetooth: true });
      }
      return;
    }

    if (packet.type === 'screen:telemetry' && payload.report) {
      const report = payload.report as ScreenRuntimeReport;
      this.callbacks.onScreenTelemetry?.(report);
      if (this.status === 'connected' || this.isP2pReady()) {
        this.sendScreenReport(report, { skipBluetooth: true });
      }
      return;
    }

    if (packet.type === 'standby:update' && payload.standbyConfig) {
      const cfg = payload.standbyConfig as StandbyConfig;
      this.latestStandbySnapshot = cfg;
      this.callbacks.onStandbySync?.(cfg);
      if (this.status === 'connected' || this.isP2pReady()) {
        this.pushStandbyConfig(cfg, { skipBluetooth: true });
      }
      return;
    }

    if (packet.type === 'lyric:tick' && payload.snapshot) {
      this.emitLyricTick(payload.snapshot as LyricSyncSnapshot);
      return;
    }

    if (packet.type === 'lyric:command' && payload.command) {
      const cmd = payload.command as LyricControlCommand;
      this.emitLyricCommand(cmd);
      if (this.status === 'connected' || this.isP2pReady()) {
        this.sendLyricCommand(cmd, { skipBluetooth: true });
      }
    }
  }

  // --- Public Sync & Control Methods ---

  pushProjects(projects: Project[]): void {
    this.latestProjectsSnapshot = projects;
    this.sendWs({ type: 'projects:sync', projects });
    if (bluetoothTransport.isConnected()) {
      this.sendBtStateSync();
    }
  }

  pushAssets(assets: MediaAsset[]): void {
    this.sendWs({ type: 'assets:sync', assets });
  }

  pushInputs(inputs: InputSource[]): void {
    this.sendWs({ type: 'inputs:sync', inputs });
  }

  pushLyrics(lyrics: LyricSong[]): void {
    this.latestLyricsSnapshot = lyrics;
    this.sendWs({ type: 'lyrics:sync', lyrics });
    if (bluetoothTransport.isConnected()) {
      this.sendBtStateSync();
    }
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
    if (bluetoothTransport.isConnected()) {
      this.sendBtPacket('lyric:tick', { snapshot });
    }
  }

  sendLyricCommand(command: LyricControlCommand, opts?: { skipBluetooth?: boolean }): void {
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
    if (!opts?.skipBluetooth && bluetoothTransport.isConnected()) {
      this.sendBtPacket('lyric:command', { command });
    }
    this.emitLyricCommand(command);
  }

  pushStandbyConfig(standbyConfig: StandbyConfig, opts?: { skipBluetooth?: boolean }): void {
    this.latestStandbySnapshot = standbyConfig;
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
    if (!opts?.skipBluetooth && bluetoothTransport.isConnected()) {
      this.sendBtPacket('standby:update', { standbyConfig });
    }
  }

  sendLiveCommand(
    patch: Partial<LiveControlState>,
    optimisticFull?: LiveControlState,
    opts?: { skipBluetooth?: boolean }
  ): void {
    if (optimisticFull) {
      this.latestLiveSnapshot = optimisticFull;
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
    if (!opts?.skipBluetooth && bluetoothTransport.isConnected()) {
      this.sendBtPacket('live:command', {
        patch,
        liveState: optimisticFull || this.latestLiveSnapshot,
      });
    }
  }

  sendScreenReport(report: ScreenRuntimeReport, opts?: { skipBluetooth?: boolean }): void {
    const json = JSON.stringify({ kind: 'screen:telemetry', report });
    for (const s of this.rtcSessions.values()) {
      if (s.dc?.readyState === 'open') {
        try {
          s.dc.send(json);
        } catch {
          // Ignore P2P transient error
        }
      }
    }
    this.sendWs({ type: 'screen:report', report });
    if (!opts?.skipBluetooth && bluetoothTransport.isConnected()) {
      this.sendBtPacket('screen:telemetry', { report });
    }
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

  // --- Distributed Tasks & P2P/Relay Blob Transfer ---

  async createTask(params: {
    type: DistributedTaskType;
    title: string;
    assignedNodeId?: string;
    transport?: DistributedTaskTransport;
    payload: DistributedTask['payload'];
  }): Promise<DistributedTask | null> {
    const base = normalizeServerUrl(this.serverUrl);
    if (base) {
      try {
        const resp = await fetch(`${base}/api/tasks`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...params,
            initiatorClientId: this.clientId,
            initiatorLabel:
              this.mode === 'screen'
                ? '大屏幕端'
                : this.mode === 'remote'
                  ? '遥控器'
                  : '导播台',
          }),
        });
        if (resp.ok) {
          const data = (await resp.json()) as { ok?: boolean; task?: DistributedTask };
          if (data?.task) {
            this.upsertTask(data.task);
            this.emitTasks('created', data.task);
            return data.task;
          }
        }
      } catch {
        // Fall through to WebSocket
      }
    }
    if (this.sendWs({ type: 'task:create', task: params })) {
      return null;
    }
    return null;
  }

  claimTask(taskId: string): void {
    this.sendWs({ type: 'task:claim', taskId });
  }

  reportTaskProgress(
    taskId: string,
    patch: {
      status?: DistributedTaskStatus;
      progress?: number;
      stageMessage?: string;
      transport?: DistributedTaskTransport;
    }
  ): void {
    this.sendWs({ type: 'task:progress', taskId, ...patch });
  }

  completeTask(taskId: string, result?: DistributedTask['result'], stageMessage?: string): void {
    this.sendWs({ type: 'task:complete', taskId, result, stageMessage });
  }

  failTask(taskId: string, error: string): void {
    this.sendWs({ type: 'task:fail', taskId, error });
  }

  cancelTask(taskId: string): void {
    const base = normalizeServerUrl(this.serverUrl);
    if (base && (!this.ws || this.ws.readyState !== WebSocket.OPEN)) {
      void fetch(`${base}/api/tasks/${encodeURIComponent(taskId)}/cancel`, { method: 'POST' });
      return;
    }
    this.sendWs({ type: 'task:cancel', taskId });
  }

  retryTask(taskId: string, assignedNodeId?: string): void {
    const base = normalizeServerUrl(this.serverUrl);
    if (base && (!this.ws || this.ws.readyState !== WebSocket.OPEN)) {
      void fetch(`${base}/api/tasks/${encodeURIComponent(taskId)}/retry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ assignedNodeId }),
      });
      return;
    }
    this.sendWs({ type: 'task:retry', taskId, assignedNodeId });
  }

  clearTaskHistory(): void {
    const base = normalizeServerUrl(this.serverUrl);
    if (base && (!this.ws || this.ws.readyState !== WebSocket.OPEN)) {
      void fetch(`${base}/api/tasks/history`, { method: 'DELETE' });
      return;
    }
    this.sendWs({ type: 'task:clear_history' });
  }

  async sendTaskBlobToPeer(
    peerId: string,
    taskId: string,
    fileName: string,
    mimeType: string,
    blob: Blob
  ): Promise<boolean> {
    if (!peerId || peerId === this.clientId) return false;
    const session = this.rtcSessions.get(peerId);
    const dc = session?.dc;
    if (!dc || dc.readyState !== 'open') return false;

    try {
      const buffer = await blob.arrayBuffer();
      const CHUNK_SIZE = 48 * 1024;
      dc.send(
        JSON.stringify({
          kind: 'task_media:start',
          taskId,
          fileName,
          mimeType: mimeType || blob.type || 'application/octet-stream',
          totalSize: buffer.byteLength,
        })
      );

      for (let offset = 0; offset < buffer.byteLength; offset += CHUNK_SIZE) {
        if (dc.readyState !== 'open') return false;
        while (dc.bufferedAmount > 4 * 1024 * 1024) {
          await new Promise((r) => window.setTimeout(r, 15));
        }
        const slice = buffer.slice(offset, Math.min(buffer.byteLength, offset + CHUNK_SIZE));
        dc.send(slice);
      }

      if (dc.readyState !== 'open') return false;
      dc.send(JSON.stringify({ kind: 'task_media:end', taskId }));
      return true;
    } catch {
      return false;
    }
  }

  async relayTaskBlobToServer(taskId: string, blob: Blob, fileName: string): Promise<boolean> {
    const base = normalizeServerUrl(this.serverUrl);
    if (!base) return false;
    try {
      const resp = await fetch(`${base}/api/tasks/relay/${encodeURIComponent(taskId)}`, {
        method: 'POST',
        headers: {
          'Content-Type': blob.type || 'application/octet-stream',
          'X-File-Name': encodeURIComponent(fileName),
          'X-Client-Id': this.clientId,
        },
        body: blob,
      });
      return resp.ok;
    } catch {
      return false;
    }
  }

  async fetchRelayedTaskBlob(taskId: string): Promise<Blob | null> {
    const base = normalizeServerUrl(this.serverUrl);
    if (!base) return null;
    try {
      const resp = await fetch(`${base}/api/tasks/relay/${encodeURIComponent(taskId)}`);
      if (!resp.ok) return null;
      return await resp.blob();
    } catch {
      return null;
    }
  }
}

export const syncClient = new XinyitongSyncClient();
