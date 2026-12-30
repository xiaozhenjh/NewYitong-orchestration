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
  RecordingCommandEvent,
  RecordingFormat,
  RecordingSession,
  ScreenAudioRoute,
  ScreenRuntimeReport,
  StandbyConfig,
  TerminalDeviceSnapshot,
} from '../types/program';
import {
  collectLocalDeviceSnapshot,
  loadSavedNodeAlias,
  saveNodeAlias,
} from './deviceRegistry';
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
    screenReports?: Record<string, ScreenRuntimeReport>;
    screenAudioRoutes?: Record<string, ScreenAudioRoute>;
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
  makingOffer: boolean;
  ignoreOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
  lastDcPongMs: number;
  lastIceState: RTCIceConnectionState;
  sendersByStreamKey: Map<string, RTCRtpSender>;
}

export interface MediaDemandEvent {
  deviceId: string;
  kind: 'videoinput' | 'audioinput';
  active: boolean;
  relayActive: boolean;
  subscriberIds: string[];
  relaySubscriberIds: string[];
}

export interface MediaRelayFrameEvent {
  sourceClientId: string;
  deviceId: string;
  kind: 'video' | 'audio';
  data: string;
  sampleRate?: number;
  width?: number;
  height?: number;
  ts?: number;
}

export interface RemoteTrackEvent {
  peerId: string;
  track: MediaStreamTrack;
  streams: readonly MediaStream[];
}

export interface IdentifyEvent {
  targetClientId: string;
  label?: string;
  indexNumber?: number;
  durationMs: number;
}

export interface ProbeDevicesEvent {
  targetClientId: string;
  kind: 'video' | 'audio' | 'both';
  requestedBy?: string;
}

export interface PeerLinkHealth {
  p2pConnected: boolean;
  iceState: RTCIceConnectionState | 'none';
  connState: RTCPeerConnectionState | 'none';
  lastPongAgeMs: number;
  dcOpen: boolean;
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
  const rawBase = serverUrl || (typeof window !== 'undefined' ? window.location.origin : '');
  const base = normalizeServerUrl(rawBase);
  if (!base || !mediaId) return false;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 60000);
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
      signal: controller.signal,
    });
    return resp.ok;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timer);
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
  private latestAssetsSnapshot: MediaAsset[] = [];
  private latestLyricsSnapshot: LyricSong[] = [];
  private latestLyricSyncSnapshot: LyricSyncSnapshot | null = null;
  private latestStandbySnapshot: StandbyConfig | null = null;
  private latestLiveSnapshot: LiveControlState | null = null;
  private htmlSharedState: Record<string, unknown> = {};
  private htmlSharedStateListeners = new Set<(state: Record<string, unknown>) => void>();
  private htmlCustomEventListeners = new Set<
    (ev: { eventName: string; payload: unknown; senderId?: string; ts?: number }) => void
  >();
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
  private customLabel = loadSavedNodeAlias();
  private iceServers: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];
  private iceServersLoaded = false;
  private localDeviceSnapshot: TerminalDeviceSnapshot | null = null;
  private screenReports: Record<string, ScreenRuntimeReport> = {};
  private screenAudioRoutes: Record<string, ScreenAudioRoute> = {};
  private screenReportsListeners = new Set<(reports: Record<string, ScreenRuntimeReport>) => void>();
  private screenAudioRouteListeners = new Set<(routes: Record<string, ScreenAudioRoute>) => void>();
  private peersListeners = new Set<(peers: PeerInfo[]) => void>();
  private localAudioRouteListeners = new Set<(route: ScreenAudioRoute) => void>();
  private identifyListeners = new Set<(ev: IdentifyEvent) => void>();
  private probeDevicesListeners = new Set<(ev: ProbeDevicesEvent) => void>();
  private precacheTriggerListeners = new Set<(requestedBy?: string) => void>();
  private mediaDemandListeners = new Set<(ev: MediaDemandEvent) => void>();
  private mediaRelayFrameListeners = new Set<(ev: MediaRelayFrameEvent) => void>();
  private mediaSourceOfflineListeners = new Set<(sourceClientId: string, deviceId: string) => void>();
  private remoteTrackListeners = new Set<(ev: RemoteTrackEvent) => void>();
  private deviceChangeBound = false;
  private mediaPingTimer: number | null = null;
  private mediaPingActivePeers = new Set<string>();
  private iceRestartTimers = new Map<string, number>();
  private recordings: RecordingSession[] = [];
  private recordingsListeners = new Set<(list: RecordingSession[]) => void>();
  private recordCommandListeners = new Set<(ev: RecordingCommandEvent) => void>();
  private recordingErrorListeners = new Set<(error: string) => void>();
  private recordingArmed = false;
  private mediaAvailableListeners = new Set<(mediaId: string, fileName: string) => void>();
  private mediaRequestCooldown = new Map<string, number>();
  private mediaFulfillCooldown = new Map<string, number>();
  private reconcileInFlight = false;

  constructor() {
    this.setupDeviceChangeListener();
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
    if (
      session.dc?.readyState === 'open' ||
      session.pc.iceConnectionState === 'connected' ||
      session.pc.iceConnectionState === 'completed'
    ) {
      return 'connected';
    }
    if (
      session.pc.connectionState === 'connecting' ||
      session.pc.iceConnectionState === 'checking' ||
      session.dc?.readyState === 'connecting'
    ) {
      return 'connecting';
    }
    return 'idle';
  }

  getPeerLinkHealth(peerId: string): PeerLinkHealth {
    const session = this.rtcSessions.get(peerId);
    if (!session) {
      return {
        p2pConnected: false,
        iceState: 'none',
        connState: 'none',
        lastPongAgeMs: Number.POSITIVE_INFINITY,
        dcOpen: false,
      };
    }
    const dcOpen = session.dc?.readyState === 'open';
    const iceState = session.pc.iceConnectionState;
    const connState = session.pc.connectionState;
    const p2pConnected =
      (iceState === 'connected' || iceState === 'completed' || connState === 'connected') &&
      connState !== 'failed' &&
      connState !== 'closed' &&
      connState !== 'disconnected';
    return {
      p2pConnected,
      iceState,
      connState,
      lastPongAgeMs: session.lastDcPongMs > 0 ? Date.now() - session.lastDcPongMs : Number.POSITIVE_INFINITY,
      dcOpen,
    };
  }

  setPeerFastProbe(peerId: string, active: boolean): void {
    if (!peerId || peerId === this.clientId) return;
    if (active) {
      this.mediaPingActivePeers.add(peerId);
      if (this.mediaPingTimer === null) {
        this.mediaPingTimer = window.setInterval(() => {
          this.sendMediaPings();
        }, 220);
      }
      this.sendMediaPings();
    } else {
      this.mediaPingActivePeers.delete(peerId);
      if (this.mediaPingActivePeers.size === 0 && this.mediaPingTimer !== null) {
        window.clearInterval(this.mediaPingTimer);
        this.mediaPingTimer = null;
      }
    }
  }

  private sendMediaPings(): void {
    const now = Date.now();
    for (const peerId of this.mediaPingActivePeers) {
      const session = this.rtcSessions.get(peerId);
      if (session?.dc && session.dc.readyState === 'open') {
        try {
          session.dc.send(JSON.stringify({ kind: 'media:ping', ts: now }));
        } catch {
          // Ignore send failure
        }
      }
    }
  }

  async ensureRtcIceConfig(): Promise<RTCIceServer[]> {
    if (this.iceServersLoaded) return this.iceServers;
    const base = normalizeServerUrl(this.serverUrl);
    if (!base) return this.iceServers;
    try {
      const resp = await fetch(`${base}/api/rtc/config`);
      if (resp.ok) {
        const data = (await resp.json()) as { iceServers?: RTCIceServer[] };
        if (Array.isArray(data.iceServers) && data.iceServers.length > 0) {
          this.iceServers = data.iceServers;
        }
      }
    } catch {
      // Keep default STUN server
    } finally {
      this.iceServersLoaded = true;
    }
    return this.iceServers;
  }

  getNodeDisplayName(): string {
    if (this.customLabel) return this.customLabel;
    return this.mode === 'screen'
      ? '大屏幕端'
      : this.mode === 'remote'
        ? '遥控器'
        : '导播台';
  }

  renameNode(targetClientId: string, label: string): void {
    const clean = label.trim().slice(0, 48);
    if (!clean) return;
    if (!targetClientId || targetClientId === this.clientId) {
      this.customLabel = clean;
      saveNodeAlias(clean);
    }
    this.sendWs({
      type: 'node:rename',
      targetClientId: targetClientId || this.clientId,
      label: clean,
    });
  }

  identifyScreen(targetClientId: string, label?: string, indexNumber?: number): void {
    this.sendWs({
      type: 'node:identify',
      targetClientId,
      label,
      indexNumber,
      durationMs: 4000,
    });
  }

  probeRemoteDevices(targetClientId: string, kind: 'video' | 'audio' | 'both' = 'both'): void {
    this.sendWs({
      type: 'node:probe_devices',
      targetClientId,
      kind,
    });
  }

  triggerScreenPrecache(targetClientId?: string): void {
    this.sendWs({
      type: 'node:precache_trigger',
      targetClientId: targetClientId || '',
    });
  }

  setScreenAudioRoute(
    targetClientId: string,
    patch: { muted?: boolean; outputDeviceId?: string; outputLabel?: string }
  ): void {
    this.sendWs({
      type: 'node:audio_route',
      targetClientId,
      muted: patch.muted,
      outputDeviceId: patch.outputDeviceId,
      outputLabel: patch.outputLabel,
    });
  }

  getRecordings(): RecordingSession[] {
    return this.recordings;
  }

  subscribeRecordings(listener: (list: RecordingSession[]) => void): () => void {
    this.recordingsListeners.add(listener);
    listener(this.recordings);
    return () => {
      this.recordingsListeners.delete(listener);
    };
  }

  subscribeRecordCommand(listener: (ev: RecordingCommandEvent) => void): () => void {
    this.recordCommandListeners.add(listener);
    return () => {
      this.recordCommandListeners.delete(listener);
    };
  }

  subscribeRecordingError(listener: (error: string) => void): () => void {
    this.recordingErrorListeners.add(listener);
    return () => {
      this.recordingErrorListeners.delete(listener);
    };
  }

  private emitRecordings(): void {
    const snap = this.recordings.slice();
    for (const listener of this.recordingsListeners) listener(snap);
  }

  private upsertRecording(rec: RecordingSession): void {
    const idx = this.recordings.findIndex((r) => r.id === rec.id);
    if (idx >= 0) {
      const next = this.recordings.slice();
      next[idx] = rec;
      this.recordings = next;
    } else {
      this.recordings = [rec, ...this.recordings];
    }
    this.recordings.sort((a, b) => (b.startedAt || '').localeCompare(a.startedAt || ''));
    this.emitRecordings();
  }

  setRecordingArmed(armed: boolean): void {
    this.recordingArmed = armed;
    this.sendWs({ type: 'node:record_armed', armed });
  }

  requestRecording(params: {
    targetClientId: string;
    format: RecordingFormat;
    fps: 30 | 60;
    bitrateMbps: 2.5 | 6 | 10;
    includeAudio: boolean;
  }): boolean {
    return this.sendWs({
      type: 'record:request',
      targetClientId: params.targetClientId,
      format: params.format,
      fps: params.fps,
      bitrateMbps: params.bitrateMbps,
      includeAudio: params.includeAudio,
    });
  }

  stopRecording(sessionId: string): boolean {
    return this.sendWs({ type: 'record:stop', sessionId });
  }

  rejectRecording(sessionId: string, reason?: string): void {
    this.sendWs({ type: 'record:reject', sessionId, reason });
  }

  reportRecordingError(sessionId: string, error: string): void {
    this.sendWs({ type: 'record:error', sessionId, error });
  }

  async fetchRecordings(): Promise<RecordingSession[]> {
    const base = normalizeServerUrl(this.serverUrl);
    if (!base) return this.recordings;
    try {
      const resp = await fetch(`${base}/api/recordings`);
      if (!resp.ok) return this.recordings;
      const data = (await resp.json()) as { recordings?: RecordingSession[] };
      if (Array.isArray(data.recordings)) {
        this.recordings = data.recordings;
        this.emitRecordings();
      }
      return this.recordings;
    } catch {
      return this.recordings;
    }
  }

  async deleteRecording(id: string): Promise<boolean> {
    const base = normalizeServerUrl(this.serverUrl);
    if (!base) return false;
    try {
      const resp = await fetch(`${base}/api/recordings/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      if (resp.ok) {
        this.recordings = this.recordings.filter((r) => r.id !== id);
        this.emitRecordings();
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  getRecordingFileUrl(id: string, download = false): string {
    const base = normalizeServerUrl(this.serverUrl);
    const path = `/api/recordings/file/${encodeURIComponent(id)}${download ? '?download=1' : ''}`;
    return base ? `${base}${path}` : path;
  }

  getScreenReports(): Record<string, ScreenRuntimeReport> {
    return this.screenReports;
  }

  getScreenAudioRoutes(): Record<string, ScreenAudioRoute> {
    return this.screenAudioRoutes;
  }

  getLocalAudioRoute(): ScreenAudioRoute | null {
    return this.screenAudioRoutes[this.clientId] || null;
  }

  getPeers(): PeerInfo[] {
    return this.peers;
  }

  subscribePeers(listener: (peers: PeerInfo[]) => void): () => void {
    this.peersListeners.add(listener);
    listener(this.peers);
    return () => {
      this.peersListeners.delete(listener);
    };
  }

  getLocalDeviceSnapshot(): TerminalDeviceSnapshot | null {
    return this.localDeviceSnapshot;
  }

  subscribeScreenReports(listener: (reports: Record<string, ScreenRuntimeReport>) => void): () => void {
    this.screenReportsListeners.add(listener);
    listener(this.screenReports);
    return () => {
      this.screenReportsListeners.delete(listener);
    };
  }

  subscribeScreenAudioRoutes(listener: (routes: Record<string, ScreenAudioRoute>) => void): () => void {
    this.screenAudioRouteListeners.add(listener);
    listener(this.screenAudioRoutes);
    return () => {
      this.screenAudioRouteListeners.delete(listener);
    };
  }

  subscribeLocalAudioRoute(listener: (route: ScreenAudioRoute) => void): () => void {
    this.localAudioRouteListeners.add(listener);
    const cur = this.screenAudioRoutes[this.clientId];
    if (cur) listener(cur);
    return () => {
      this.localAudioRouteListeners.delete(listener);
    };
  }

  subscribeIdentify(listener: (ev: IdentifyEvent) => void): () => void {
    this.identifyListeners.add(listener);
    return () => {
      this.identifyListeners.delete(listener);
    };
  }

  subscribeProbeDevices(listener: (ev: ProbeDevicesEvent) => void): () => void {
    this.probeDevicesListeners.add(listener);
    return () => {
      this.probeDevicesListeners.delete(listener);
    };
  }

  subscribePrecacheTrigger(listener: (requestedBy?: string) => void): () => void {
    this.precacheTriggerListeners.add(listener);
    return () => {
      this.precacheTriggerListeners.delete(listener);
    };
  }

  subscribeMediaDemand(listener: (ev: MediaDemandEvent) => void): () => void {
    this.mediaDemandListeners.add(listener);
    return () => {
      this.mediaDemandListeners.delete(listener);
    };
  }

  subscribeMediaRelayFrame(listener: (ev: MediaRelayFrameEvent) => void): () => void {
    this.mediaRelayFrameListeners.add(listener);
    return () => {
      this.mediaRelayFrameListeners.delete(listener);
    };
  }

  subscribeMediaSourceOffline(
    listener: (sourceClientId: string, deviceId: string) => void
  ): () => void {
    this.mediaSourceOfflineListeners.add(listener);
    return () => {
      this.mediaSourceOfflineListeners.delete(listener);
    };
  }

  subscribeRemoteTrack(listener: (ev: RemoteTrackEvent) => void): () => void {
    this.remoteTrackListeners.add(listener);
    return () => {
      this.remoteTrackListeners.delete(listener);
    };
  }

  sendMediaSubscribe(
    sourceClientId: string,
    deviceId: string,
    kind: 'videoinput' | 'audioinput',
    preferRelay = false
  ): void {
    this.sendWs({
      type: 'media_stream:subscribe',
      sourceClientId,
      deviceId,
      kind,
      preferRelay,
    });
  }

  sendMediaUnsubscribe(sourceClientId: string, deviceId: string): void {
    this.sendWs({
      type: 'media_stream:unsubscribe',
      sourceClientId,
      deviceId,
    });
  }

  sendMediaRelayControl(
    sourceClientId: string,
    deviceId: string,
    kind: 'videoinput' | 'audioinput',
    enabled: boolean
  ): void {
    this.sendWs({
      type: 'media_stream:relay_control',
      sourceClientId,
      deviceId,
      kind,
      enabled,
    });
  }

  sendMediaRelayFrame(payload: {
    deviceId: string;
    kind: 'video' | 'audio';
    data: string;
    sampleRate?: number;
    width?: number;
    height?: number;
    ts: number;
  }): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    // Backpressure guard to avoid queueing stale frames on slow links
    if (this.ws.bufferedAmount > 512 * 1024) return;
    this.sendWs({
      type: 'media_stream:relay_frame',
      ...payload,
    });
  }

  private setupDeviceChangeListener(): void {
    if (this.deviceChangeBound || typeof navigator === 'undefined' || !navigator.mediaDevices) {
      return;
    }
    this.deviceChangeBound = true;
    try {
      navigator.mediaDevices.addEventListener?.('devicechange', () => {
        void this.publishLocalDevices();
      });
    } catch {
      // Ignore unsupported event
    }
  }

  async publishLocalDevices(): Promise<TerminalDeviceSnapshot> {
    const snap = await collectLocalDeviceSnapshot({
      clientId: this.clientId,
      label: this.getNodeDisplayName(),
      mode: this.mode,
    });
    this.localDeviceSnapshot = snap;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.sendWs({
        type: 'node:devices',
        deviceSnapshot: snap,
      });
    }
    return snap;
  }

  async attachStreamTrackToPeer(
    peerId: string,
    streamKey: string,
    track: MediaStreamTrack,
    stream: MediaStream
  ): Promise<boolean> {
    if (!peerId || peerId === this.clientId || typeof RTCPeerConnection === 'undefined') {
      return false;
    }
    let session = this.rtcSessions.get(peerId);
    if (!session) {
      await this.createOfferForPeer(peerId);
      session = this.rtcSessions.get(peerId);
    }
    if (!session) return false;
    const prevSender = session.sendersByStreamKey.get(streamKey);
    if (prevSender) {
      try {
        await prevSender.replaceTrack(track);
        return true;
      } catch {
        try {
          session.pc.removeTrack(prevSender);
        } catch {
          // Ignore
        }
        session.sendersByStreamKey.delete(streamKey);
      }
    }
    try {
      const sender = session.pc.addTrack(track, stream);
      session.sendersByStreamKey.set(streamKey, sender);
      // Explicitly renegotiate if not automatically fired or already stable
      await this.triggerRenegotiation(peerId, session);
      return true;
    } catch {
      return false;
    }
  }

  detachStreamTrackFromPeer(peerId: string, streamKey: string): void {
    const session = this.rtcSessions.get(peerId);
    if (!session) return;
    const sender = session.sendersByStreamKey.get(streamKey);
    if (!sender) return;
    session.sendersByStreamKey.delete(streamKey);
    try {
      session.pc.removeTrack(sender);
      void this.triggerRenegotiation(peerId, session);
    } catch {
      // Ignore
    }
  }

  detachAllStreamTracksByPrefix(streamKey: string): void {
    for (const [peerId, session] of this.rtcSessions.entries()) {
      const sender = session.sendersByStreamKey.get(streamKey);
      if (sender) {
        session.sendersByStreamKey.delete(streamKey);
        try {
          session.pc.removeTrack(sender);
          void this.triggerRenegotiation(peerId, session);
        } catch {
          // Ignore
        }
      }
    }
  }

  restartIceForPeer(peerId: string): void {
    const session = this.rtcSessions.get(peerId);
    if (!session) {
      void this.createOfferForPeer(peerId);
      return;
    }
    if (session.pc.connectionState === 'closed') {
      this.rtcSessions.delete(peerId);
      void this.createOfferForPeer(peerId);
      return;
    }
    try {
      if (typeof session.pc.restartIce === 'function') {
        session.pc.restartIce();
      }
      void this.triggerRenegotiation(peerId, session, true);
    } catch {
      // Ignore
    }
  }

  private async triggerRenegotiation(
    peerId: string,
    session: PeerRtcSession,
    iceRestart = false
  ): Promise<void> {
    if (session.makingOffer || session.pc.signalingState !== 'stable') return;
    try {
      session.makingOffer = true;
      const offer = await session.pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
      if (session.pc.signalingState !== 'stable') return;
      await session.pc.setLocalDescription(offer);
      this.sendWs({
        type: 'rtc:signal',
        toClientId: peerId,
        signal: { type: 'offer', sdp: session.pc.localDescription || offer },
      });
    } catch {
      // Ignore transient negotiation error
    } finally {
      session.makingOffer = false;
    }
  }

  private isPolitePeer(peerId: string): boolean {
    return this.clientId > peerId;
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
      label: this.getNodeDisplayName(),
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
    this.latestLyricSyncSnapshot = snapshot;
    for (const listener of this.lyricTickListeners) {
      listener(snapshot);
    }
  }

  private emitLyricCommand(command: LyricControlCommand): void {
    for (const listener of this.lyricCommandListeners) {
      listener(command);
    }
  }

  getHtmlSharedState(): Record<string, unknown> {
    return { ...this.htmlSharedState };
  }

  subscribeHtmlSharedState(listener: (state: Record<string, unknown>) => void): () => void {
    this.htmlSharedStateListeners.add(listener);
    listener({ ...this.htmlSharedState });
    return () => {
      this.htmlSharedStateListeners.delete(listener);
    };
  }

  patchHtmlSharedState(patch: Record<string, unknown>): void {
    if (!patch || typeof patch !== 'object') return;
    this.htmlSharedState = { ...this.htmlSharedState, ...patch };
    const snap = { ...this.htmlSharedState };
    for (const listener of this.htmlSharedStateListeners) {
      listener(snap);
    }
    this.sendWs({
      type: 'html:shared_state_patch',
      patch,
    });
  }

  subscribeHtmlCustomEvent(
    listener: (ev: { eventName: string; payload: unknown; senderId?: string; ts?: number }) => void
  ): () => void {
    this.htmlCustomEventListeners.add(listener);
    return () => {
      this.htmlCustomEventListeners.delete(listener);
    };
  }

  emitHtmlCustomEvent(eventName: string, payload: unknown): void {
    if (!eventName) return;
    const ev = {
      eventName,
      payload,
      senderId: this.clientId,
      ts: Date.now(),
    };
    for (const listener of this.htmlCustomEventListeners) {
      listener(ev);
    }
    this.sendWs({
      type: 'html:custom_event',
      eventName,
      payload,
      ts: ev.ts,
    });
  }

  getHtmlBridgeSnapshot(): {
    projects: Project[];
    assets: MediaAsset[];
    lyrics: LyricSong[];
    lyricSync: LyricSyncSnapshot | null;
    liveState: LiveControlState | null;
    sharedState: Record<string, unknown>;
  } {
    return {
      projects: this.latestProjectsSnapshot,
      assets: this.latestAssetsSnapshot,
      lyrics: this.latestLyricsSnapshot,
      lyricSync: this.latestLyricSyncSnapshot,
      liveState: this.latestLiveSnapshot,
      sharedState: { ...this.htmlSharedState },
    };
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
      void this.ensureRtcIceConfig();
      const label = this.getNodeDisplayName();
      this.sendWs({
        type: 'hello',
        clientId: this.clientId,
        mode: this.mode,
        label,
        capabilities: this.buildFullCapabilities(),
        deviceSnapshot: this.localDeviceSnapshot || undefined,
      });
      void this.publishLocalDevices();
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
      for (const listener of this.peersListeners) listener(this.peers);
      this.tasks = tasks;
      const assets = Array.isArray(msg.assets) ? (msg.assets as MediaAsset[]) : [];
      if (projects.length > 0) this.latestProjectsSnapshot = projects;
      if (assets.length > 0) this.latestAssetsSnapshot = assets;
      if (lyrics.length > 0) this.latestLyricsSnapshot = lyrics;
      if (lyricSync) this.latestLyricSyncSnapshot = lyricSync;
      if (msg.standbyConfig) this.latestStandbySnapshot = msg.standbyConfig as StandbyConfig;
      if (msg.liveState) this.latestLiveSnapshot = msg.liveState as LiveControlState;
      if (msg.htmlSharedState && typeof msg.htmlSharedState === 'object') {
        this.htmlSharedState = msg.htmlSharedState as Record<string, unknown>;
        const snap = { ...this.htmlSharedState };
        for (const listener of this.htmlSharedStateListeners) listener(snap);
      }
      if (Array.isArray(msg.recordings)) {
        this.recordings = msg.recordings as RecordingSession[];
        this.emitRecordings();
      }

      const screenReports =
        msg.screenReports && typeof msg.screenReports === 'object'
          ? (msg.screenReports as Record<string, ScreenRuntimeReport>)
          : {};
      const screenAudioRoutes =
        msg.screenAudioRoutes && typeof msg.screenAudioRoutes === 'object'
          ? (msg.screenAudioRoutes as Record<string, ScreenAudioRoute>)
          : {};
      this.screenReports = screenReports;
      this.screenAudioRoutes = screenAudioRoutes;
      for (const listener of this.screenReportsListeners) listener(this.screenReports);
      for (const listener of this.screenAudioRouteListeners) listener(this.screenAudioRoutes);
      const selfRoute = this.screenAudioRoutes[this.clientId];
      if (selfRoute) {
        for (const listener of this.localAudioRouteListeners) listener(selfRoute);
      }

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
        screenReports,
        screenAudioRoutes,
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
      if (this.recordingArmed) {
        this.sendWs({ type: 'node:record_armed', armed: true });
      }
      if (bluetoothTransport.isConnected()) {
        this.sendBtStateSync();
      }
      return;
    }

    if (type === 'peers:update' && Array.isArray(msg.peers)) {
      const peers = msg.peers as PeerInfo[];
      this.peers = peers;
      const aliveIds = new Set(peers.map((p) => p.clientId));
      let repChanged = false;
      const nextReports: Record<string, ScreenRuntimeReport> = {};
      for (const [k, v] of Object.entries(this.screenReports)) {
        if (aliveIds.has(k)) nextReports[k] = v;
        else repChanged = true;
      }
      if (repChanged) {
        this.screenReports = nextReports;
        for (const listener of this.screenReportsListeners) listener(this.screenReports);
      }
      this.callbacks.onPeersUpdate?.(peers);
      for (const listener of this.peersListeners) listener(this.peers);
      this.reconcileRtcPeers(peers);
      return;
    }

    if (type === 'node:renamed' && msg.clientId === this.clientId && typeof msg.label === 'string') {
      this.customLabel = msg.label.trim().slice(0, 48);
      saveNodeAlias(this.customLabel);
      return;
    }

    if (type === 'node:identify') {
      const ev: IdentifyEvent = {
        targetClientId: String(msg.targetClientId || this.clientId),
        label: typeof msg.label === 'string' ? msg.label : undefined,
        indexNumber: typeof msg.indexNumber === 'number' ? msg.indexNumber : undefined,
        durationMs: typeof msg.durationMs === 'number' ? msg.durationMs : 4000,
      };
      for (const listener of this.identifyListeners) listener(ev);
      return;
    }

    if (type === 'node:probe_devices') {
      const ev: ProbeDevicesEvent = {
        targetClientId: String(msg.targetClientId || this.clientId),
        kind: msg.kind === 'video' || msg.kind === 'audio' || msg.kind === 'both' ? msg.kind : 'both',
        requestedBy: typeof msg.requestedBy === 'string' ? msg.requestedBy : undefined,
      };
      for (const listener of this.probeDevicesListeners) listener(ev);
      return;
    }

    if (type === 'node:precache_trigger') {
      const reqBy = typeof msg.requestedBy === 'string' ? msg.requestedBy : undefined;
      for (const listener of this.precacheTriggerListeners) listener(reqBy);
      return;
    }

    if (type === 'node:audio_route' && msg.audioRoute) {
      const route = msg.audioRoute as ScreenAudioRoute;
      this.screenAudioRoutes = { ...this.screenAudioRoutes, [route.clientId]: route };
      for (const listener of this.screenAudioRouteListeners) listener(this.screenAudioRoutes);
      if (route.clientId === this.clientId) {
        for (const listener of this.localAudioRouteListeners) listener(route);
      }
      return;
    }

    if (type === 'screen:audio_route_update' && msg.audioRoute) {
      const route = msg.audioRoute as ScreenAudioRoute;
      this.screenAudioRoutes = { ...this.screenAudioRoutes, [route.clientId]: route };
      for (const listener of this.screenAudioRouteListeners) listener(this.screenAudioRoutes);
      return;
    }

    if (type === 'recording:updated' && msg.recording && typeof msg.recording === 'object') {
      this.upsertRecording(msg.recording as RecordingSession);
      return;
    }

    if (type === 'recording:list' && Array.isArray(msg.recordings)) {
      this.recordings = msg.recordings as RecordingSession[];
      this.emitRecordings();
      return;
    }

    if (type === 'recording:deleted' && typeof msg.id === 'string') {
      this.recordings = this.recordings.filter((r) => r.id !== msg.id);
      this.emitRecordings();
      return;
    }

    if (type === 'recording:error' && typeof msg.error === 'string') {
      for (const listener of this.recordingErrorListeners) listener(msg.error);
      return;
    }

    if (type === 'record:command' && msg.session && typeof msg.session === 'object') {
      const action =
        msg.action === 'stop' || msg.action === 'cancel' ? msg.action : 'start';
      const ev: RecordingCommandEvent = {
        action,
        session: msg.session as RecordingSession,
      };
      for (const listener of this.recordCommandListeners) listener(ev);
      return;
    }

    if (type === 'media_stream:demand' && typeof msg.deviceId === 'string') {
      const ev: MediaDemandEvent = {
        deviceId: msg.deviceId,
        kind: msg.kind === 'audioinput' ? 'audioinput' : 'videoinput',
        active: Boolean(msg.active),
        relayActive: Boolean(msg.relayActive),
        subscriberIds: Array.isArray(msg.subscriberIds) ? (msg.subscriberIds as string[]) : [],
        relaySubscriberIds: Array.isArray(msg.relaySubscriberIds)
          ? (msg.relaySubscriberIds as string[])
          : [],
      };
      for (const listener of this.mediaDemandListeners) listener(ev);
      return;
    }

    if (type === 'media_stream:relay_frame' && typeof msg.deviceId === 'string') {
      const ev: MediaRelayFrameEvent = {
        sourceClientId: String(msg.sourceClientId || ''),
        deviceId: msg.deviceId,
        kind: msg.kind === 'audio' ? 'audio' : 'video',
        data: String(msg.data || ''),
        sampleRate: typeof msg.sampleRate === 'number' ? msg.sampleRate : undefined,
        width: typeof msg.width === 'number' ? msg.width : undefined,
        height: typeof msg.height === 'number' ? msg.height : undefined,
        ts: typeof msg.ts === 'number' ? msg.ts : undefined,
      };
      for (const listener of this.mediaRelayFrameListeners) listener(ev);
      return;
    }

    if (type === 'media_stream:source_offline' && typeof msg.sourceClientId === 'string' && typeof msg.deviceId === 'string') {
      for (const listener of this.mediaSourceOfflineListeners) {
        listener(msg.sourceClientId, msg.deviceId);
      }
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
      const assets = msg.assets as MediaAsset[];
      this.latestAssetsSnapshot = assets;
      this.callbacks.onAssetsSync?.(assets);
      return;
    }

    if (type === 'html:shared_state' && msg.sharedState && typeof msg.sharedState === 'object') {
      this.htmlSharedState = msg.sharedState as Record<string, unknown>;
      const snap = { ...this.htmlSharedState };
      for (const listener of this.htmlSharedStateListeners) listener(snap);
      return;
    }

    if (type === 'html:custom_event' && typeof msg.eventName === 'string') {
      const ev = {
        eventName: msg.eventName,
        payload: msg.payload,
        senderId: typeof msg.senderId === 'string' ? msg.senderId : undefined,
        ts: typeof msg.ts === 'number' ? msg.ts : Date.now(),
      };
      for (const listener of this.htmlCustomEventListeners) listener(ev);
      return;
    }

    if (type === 'media:available' && typeof msg.mediaId === 'string') {
      const mediaId = msg.mediaId;
      const fileName = typeof msg.fileName === 'string' ? msg.fileName : mediaId;
      for (const listener of this.mediaAvailableListeners) {
        try {
          listener(mediaId, fileName);
        } catch {
          // Ignore listener errors
        }
      }
      this.callbacks.onBurstMediaReceived?.(mediaId, fileName);
      return;
    }

    if (type === 'media:request' && typeof msg.mediaId === 'string') {
      const mediaId = msg.mediaId;
      const now = Date.now();
      const lastSent = this.mediaFulfillCooldown.get(mediaId) || 0;
      if (now - lastSent < 4000) return;
      this.mediaFulfillCooldown.set(mediaId, now);
      void (async () => {
        try {
          const rec = await getMediaRecord(mediaId);
          if (!rec?.blob) return;
          const fileName = rec.name || (typeof msg.fileName === 'string' ? msg.fileName : mediaId);
          const mimeType = rec.mimeType || rec.blob.type || 'application/octet-stream';
          await this.syncRawMediaToServerAndPeers(mediaId, fileName, mimeType, rec.blob);
        } catch {
          // Ignore peer fulfill errors
        }
      })();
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
      if (report.clientId) {
        this.screenReports = { ...this.screenReports, [report.clientId]: report };
        for (const listener of this.screenReportsListeners) listener(this.screenReports);
      }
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

    const validPeers = peers.filter((p) => p.clientId !== this.clientId);
    const validIds = new Set(validPeers.map((p) => p.clientId));

    // Close stale sessions
    for (const [peerId, session] of this.rtcSessions.entries()) {
      if (!validIds.has(peerId)) {
        const restartTimer = this.iceRestartTimers.get(peerId);
        if (restartTimer !== undefined) {
          window.clearTimeout(restartTimer);
          this.iceRestartTimers.delete(peerId);
        }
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
      session.lastDcPongMs = Date.now();
      if (kind === 'media:ping') {
        try {
          dc.send(JSON.stringify({ kind: 'media:pong', ts: msg.ts }));
        } catch {
          // Ignore
        }
        return;
      }
      if (kind === 'media:pong') {
        return;
      }
      if (kind === 'live:command' && msg.liveState) {
        this.callbacks.onLiveSync?.(msg.liveState as LiveControlState);
      } else if (kind === 'screen:telemetry' && msg.report) {
        const rep = msg.report as ScreenRuntimeReport;
        if (rep.clientId) {
          this.screenReports = { ...this.screenReports, [rep.clientId]: rep };
          for (const listener of this.screenReportsListeners) listener(this.screenReports);
        }
        this.callbacks.onScreenTelemetry?.(rep);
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

  private createPeerSessionObject(peerId: string): PeerRtcSession {
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    const session: PeerRtcSession = {
      peerId,
      pc,
      dc: null,
      incoming: null,
      incomingTask: null,
      makingOffer: false,
      ignoreOffer: false,
      isSettingRemoteAnswerPending: false,
      lastDcPongMs: 0,
      lastIceState: pc.iceConnectionState,
      sendersByStreamKey: new Map<string, RTCRtpSender>(),
    };

    pc.ondatachannel = (ev) => {
      this.setupDataChannel(session, ev.channel);
    };

    pc.ontrack = (ev) => {
      session.lastDcPongMs = Date.now();
      for (const listener of this.remoteTrackListeners) {
        try {
          listener({ peerId, track: ev.track, streams: ev.streams });
        } catch {
          // Ignore listener error
        }
      }
      this.notifyP2pChange();
    };

    pc.onnegotiationneeded = () => {
      void this.triggerRenegotiation(peerId, session);
    };

    pc.oniceconnectionstatechange = () => {
      session.lastIceState = pc.iceConnectionState;
      if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
        session.lastDcPongMs = Date.now();
        const existingTimer = this.iceRestartTimers.get(peerId);
        if (existingTimer !== undefined) {
          window.clearTimeout(existingTimer);
          this.iceRestartTimers.delete(peerId);
        }
      } else if (pc.iceConnectionState === 'disconnected' || pc.iceConnectionState === 'failed') {
        // Schedule rapid background ICE restart while relay carries media smoothly
        if (!this.iceRestartTimers.has(peerId)) {
          const timer = window.setTimeout(() => {
            this.iceRestartTimers.delete(peerId);
            const cur = this.rtcSessions.get(peerId);
            if (cur === session && (cur.pc.iceConnectionState === 'disconnected' || cur.pc.iceConnectionState === 'failed')) {
              this.restartIceForPeer(peerId);
            }
          }, 900);
          this.iceRestartTimers.set(peerId, timer);
        }
      }
      this.notifyP2pChange();
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        session.lastDcPongMs = Date.now();
        this.notifyP2pChange();
      } else if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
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

    this.rtcSessions.set(peerId, session);
    return session;
  }

  private async createOfferForPeer(peerId: string): Promise<void> {
    try {
      await this.ensureRtcIceConfig();
      const session = this.createPeerSessionObject(peerId);
      const dc = session.pc.createDataChannel('xinyitong-fast', { ordered: true });
      this.setupDataChannel(session, dc);
      await this.triggerRenegotiation(peerId, session);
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
      if (!session) {
        await this.ensureRtcIceConfig();
        session = this.createPeerSessionObject(fromClientId);
      }

      const pc = session.pc;
      const polite = this.isPolitePeer(fromClientId);

      if (signal.type === 'offer' && signal.sdp) {
        const readyForOffer =
          !session.makingOffer &&
          (pc.signalingState === 'stable' || session.isSettingRemoteAnswerPending);
        const offerCollision = !readyForOffer;
        session.ignoreOffer = !polite && offerCollision;
        if (session.ignoreOffer) return;

        session.isSettingRemoteAnswerPending = false;
        await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        this.sendWs({
          type: 'rtc:signal',
          toClientId: fromClientId,
          signal: { type: 'answer', sdp: pc.localDescription || answer },
        });
        return;
      }

      if (signal.type === 'answer' && signal.sdp) {
        session.isSettingRemoteAnswerPending = true;
        try {
          await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
        } finally {
          session.isSettingRemoteAnswerPending = false;
        }
        return;
      }

      if (signal.type === 'ice' && signal.candidate) {
        try {
          await pc.addIceCandidate(new RTCIceCandidate(signal.candidate));
        } catch (err) {
          if (!session.ignoreOffer) {
            throw err;
          }
        }
      }
    } catch {
      // Relay failover in distributedMediaRouter keeps streams uninterrupted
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

  subscribeMediaAvailable(listener: (mediaId: string, fileName: string) => void): () => void {
    this.mediaAvailableListeners.add(listener);
    return () => {
      this.mediaAvailableListeners.delete(listener);
    };
  }

  requestMediaFromPeers(mediaId: string, fileName?: string): void {
    if (!mediaId) return;
    const now = Date.now();
    const lastReq = this.mediaRequestCooldown.get(mediaId) || 0;
    if (now - lastReq < 4000) return;
    this.mediaRequestCooldown.set(mediaId, now);
    this.sendWs({
      type: 'media:request',
      mediaId,
      fileName: fileName || mediaId,
    });
  }

  async reconcileMissingServerMedia(
    entries: Array<{ mediaId: string; fileName?: string; mimeType?: string }>
  ): Promise<number> {
    if (this.reconcileInFlight || entries.length === 0) return 0;
    const rawBase = this.serverUrl || (typeof window !== 'undefined' ? window.location.origin : '');
    const base = normalizeServerUrl(rawBase);
    if (!base) return 0;

    const dedup = new Map<string, { mediaId: string; fileName?: string; mimeType?: string }>();
    for (const e of entries) {
      if (e.mediaId && !dedup.has(e.mediaId)) dedup.set(e.mediaId, e);
    }
    const list = Array.from(dedup.values());
    if (list.length === 0) return 0;

    this.reconcileInFlight = true;
    let uploaded = 0;
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 8000);
      let checkData: { results?: Record<string, { existsSameId?: boolean }> } | null = null;
      try {
        const resp = await fetch(`${base}/api/media/check-batch`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ items: list.map((e) => ({ id: e.mediaId })) }),
          signal: controller.signal,
        });
        if (resp.ok) {
          checkData = (await resp.json()) as {
            results?: Record<string, { existsSameId?: boolean }>;
          };
        }
      } finally {
        window.clearTimeout(timer);
      }

      if (!checkData?.results) return 0;
      for (const entry of list) {
        if (checkData.results[entry.mediaId]?.existsSameId) continue;
        const rec = await getMediaRecord(entry.mediaId);
        if (!rec?.blob) continue;
        const ok = await uploadMediaToServer(
          base,
          entry.mediaId,
          rec.blob,
          entry.fileName || rec.name || entry.mediaId
        );
        if (ok) {
          uploaded += 1;
          void this.broadcastBurstBlob(
            entry.mediaId,
            entry.fileName || rec.name || entry.mediaId,
            rec.mimeType || entry.mimeType || rec.blob.type || 'application/octet-stream',
            rec.blob
          );
        }
      }
    } catch {
      // Ignore transient reconciliation failures
    } finally {
      this.reconcileInFlight = false;
    }
    return uploaded;
  }

  async syncRawMediaToServerAndPeers(
    mediaId: string,
    fileName: string,
    mimeType: string,
    blob: Blob
  ): Promise<void> {
    const effectiveBase =
      this.serverUrl || (typeof window !== 'undefined' ? window.location.origin : '');
    const uploadPromise = effectiveBase
      ? uploadMediaToServer(effectiveBase, mediaId, blob, fileName)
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
