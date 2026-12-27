import {
  MediaDemandEvent,
  MediaRelayFrameEvent,
  RemoteTrackEvent,
  syncClient,
} from './syncClient';

export type StreamTransportState =
  | 'local'
  | 'webrtc'
  | 'server_relay'
  | 'connecting'
  | 'error';

export interface StreamSubscriptionState {
  stream: MediaStream | null;
  transport: StreamTransportState;
  error: string | null;
}

interface ProducerEntry {
  deviceId: string;
  kind: 'videoinput' | 'audioinput';
  stream: MediaStream;
  track: MediaStreamTrack;
  subscriberIds: Set<string>;
  relayActive: boolean;
  // Video relay pre-warmed helpers (0 bytes sent when relayActive === false)
  videoEl: HTMLVideoElement | null;
  canvas: HTMLCanvasElement | null;
  canvasCtx: CanvasRenderingContext2D | null;
  videoRelayTimer: number | null;
  // Audio relay helpers (active only when relayActive === true)
  audioCtx: AudioContext | null;
  audioProcessor: ScriptProcessorNode | null;
  audioSource: MediaStreamAudioSourceNode | null;
}

interface LocalRefEntry {
  key: string;
  deviceId: string;
  kind: 'videoinput' | 'audioinput';
  stream: MediaStream | null;
  error: string | null;
  listeners: Set<(state: StreamSubscriptionState) => void>;
}

interface RemoteSubEntry {
  key: string;
  sourceClientId: string;
  deviceId: string;
  kind: 'videoinput' | 'audioinput';
  listeners: Set<(state: StreamSubscriptionState) => void>;
  mode: StreamTransportState;
  error: string | null;
  // WebRTC direct track
  rtcStream: MediaStream | null;
  rtcTrack: MediaStreamTrack | null;
  rtcTrackUnmutedAtMs: number;
  // Relay decoded stream
  relayCanvas: HTMLCanvasElement | null;
  relayCanvasCtx: CanvasRenderingContext2D | null;
  relayVideoStream: MediaStream | null;
  relayAudioCtx: AudioContext | null;
  relayAudioDest: MediaStreamAudioDestinationNode | null;
  relayAudioNextPlayTime: number;
  relayImageDecoding: boolean;
  lastRelayFrameMs: number;
  // Failover watchdog state
  p2pHealthySinceMs: number;
  lastIceRestartAtMs: number;
  lastUnhealthyMs: number;
}

function makeKey(ownerClientId: string, deviceId: string, kind: 'videoinput' | 'audioinput'): string {
  return `${ownerClientId}::${deviceId}::${kind}`;
}

function makeSenderStreamKey(deviceId: string, kind: 'videoinput' | 'audioinput'): string {
  return `media::${kind}::${deviceId}`;
}

function downsampleTo16kInt16Base64(input: Float32Array, sourceRate: number): string {
  const targetRate = 16000;
  const ratio = sourceRate / targetRate;
  const outLen = Math.max(1, Math.floor(input.length / ratio));
  const pcm16 = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let j = start; j < end; j++) sum += input[j];
    const sample = Math.max(-1, Math.min(1, sum / (end - start)));
    pcm16[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }
  const bytes = new Uint8Array(pcm16.buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function decodeInt16Base64ToFloat32(base64: string): Float32Array<ArrayBuffer> | null {
  try {
    const bin = atob(base64);
    const len = bin.length;
    if (len < 2) return null;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    const pcm16 = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(len / 2));
    const out = new Float32Array(pcm16.length);
    for (let i = 0; i < pcm16.length; i++) {
      out[i] = pcm16[i] / 32768;
    }
    return out;
  } catch {
    return null;
  }
}

class DistributedMediaRouter {
  private producers = new Map<string, ProducerEntry>();
  private localSubs = new Map<string, LocalRefEntry>();
  private remoteSubs = new Map<string, RemoteSubEntry>();
  private watchdogTimer: number | null = null;
  private initialized = false;

  private ensureInit(): void {
    if (this.initialized) return;
    this.initialized = true;

    syncClient.subscribeMediaDemand((ev) => {
      void this.handleMediaDemand(ev);
    });
    syncClient.subscribeMediaRelayFrame((ev) => {
      this.handleRelayFrame(ev);
    });
    syncClient.subscribeRemoteTrack((ev) => {
      this.handleRemoteTrack(ev);
    });
    syncClient.subscribeMediaSourceOffline((sourceClientId, deviceId) => {
      this.handleSourceOffline(sourceClientId, deviceId);
    });
  }

  init(): void {
    this.ensureInit();
  }

  // --- Consumer API (shared by MediaStage and LiveLyricFollowEngine) ---

  subscribeStream(
    target: {
      ownerClientId?: string;
      deviceId?: string;
      kind: 'videoinput' | 'audioinput';
    },
    onState: (state: StreamSubscriptionState) => void
  ): () => void {
    this.ensureInit();
    const selfId = syncClient.getClientId();
    const ownerClientId = target.ownerClientId?.trim() || selfId;
    const deviceId = target.deviceId?.trim() || 'default';
    const isLocal = !ownerClientId || ownerClientId === selfId;

    if (isLocal) {
      return this.subscribeLocal(deviceId, target.kind, onState);
    }
    return this.subscribeRemote(ownerClientId, deviceId, target.kind, onState);
  }

  private subscribeLocal(
    deviceId: string,
    kind: 'videoinput' | 'audioinput',
    onState: (state: StreamSubscriptionState) => void
  ): () => void {
    const key = makeKey('__local__', deviceId, kind);
    let entry = this.localSubs.get(key);
    if (!entry) {
      entry = {
        key,
        deviceId,
        kind,
        stream: null,
        error: null,
        listeners: new Set(),
      };
      this.localSubs.set(key, entry);
      void this.openLocalEntry(entry);
    }
    entry.listeners.add(onState);
    if (entry.stream) {
      onState({ stream: entry.stream, transport: 'local', error: null });
    } else if (entry.error) {
      onState({ stream: null, transport: 'error', error: entry.error });
    } else {
      onState({ stream: null, transport: 'connecting', error: null });
    }

    return () => {
      const cur = this.localSubs.get(key);
      if (!cur) return;
      cur.listeners.delete(onState);
      if (cur.listeners.size === 0) {
        if (cur.stream) {
          cur.stream.getTracks().forEach((t) => {
            try {
              t.stop();
            } catch {
              // Ignore
            }
          });
        }
        this.localSubs.delete(key);
      }
    };
  }

  private async openLocalEntry(entry: LocalRefEntry): Promise<void> {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      entry.error = '当前浏览器不支持采集设备';
      this.emitLocal(entry);
      return;
    }
    try {
      const useExact = entry.deviceId && entry.deviceId !== 'default';
      const constraints: MediaStreamConstraints =
        entry.kind === 'audioinput'
          ? {
              video: false,
              audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: false,
                ...(useExact ? { deviceId: { exact: entry.deviceId } } : {}),
              },
            }
          : {
              audio: false,
              video: useExact
                ? {
                    deviceId: { exact: entry.deviceId },
                    width: { ideal: 1280 },
                    height: { ideal: 720 },
                  }
                : { width: { ideal: 1280 }, height: { ideal: 720 } },
            };

      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      if (!this.localSubs.has(entry.key) || entry.listeners.size === 0) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      entry.stream = stream;
      entry.error = null;
      this.emitLocal(entry);
      void syncClient.publishLocalDevices();
    } catch (err) {
      if (!this.localSubs.has(entry.key)) return;
      entry.error = err instanceof Error ? err.message : '无法打开本机采集设备';
      this.emitLocal(entry);
    }
  }

  private emitLocal(entry: LocalRefEntry): void {
    const payload: StreamSubscriptionState = entry.stream
      ? { stream: entry.stream, transport: 'local', error: null }
      : entry.error
        ? { stream: null, transport: 'error', error: entry.error }
        : { stream: null, transport: 'connecting', error: null };
    for (const fn of entry.listeners) {
      try {
        fn(payload);
      } catch {
        // Ignore
      }
    }
  }

  private subscribeRemote(
    sourceClientId: string,
    deviceId: string,
    kind: 'videoinput' | 'audioinput',
    onState: (state: StreamSubscriptionState) => void
  ): () => void {
    const key = makeKey(sourceClientId, deviceId, kind);
    let sub = this.remoteSubs.get(key);
    if (!sub) {
      const health = syncClient.getPeerLinkHealth(sourceClientId);
      const preferRelay = !health.p2pConnected;
      sub = {
        key,
        sourceClientId,
        deviceId,
        kind,
        listeners: new Set(),
        mode: preferRelay ? 'server_relay' : 'connecting',
        error: null,
        rtcStream: null,
        rtcTrack: null,
        rtcTrackUnmutedAtMs: 0,
        relayCanvas: null,
        relayCanvasCtx: null,
        relayVideoStream: null,
        relayAudioCtx: null,
        relayAudioDest: null,
        relayAudioNextPlayTime: 0,
        relayImageDecoding: false,
        lastRelayFrameMs: 0,
        p2pHealthySinceMs: 0,
        lastIceRestartAtMs: 0,
        lastUnhealthyMs: 0,
      };
      this.remoteSubs.set(key, sub);
      syncClient.setPeerFastProbe(sourceClientId, true);
      syncClient.sendMediaSubscribe(sourceClientId, deviceId, kind, preferRelay);
      this.ensureWatchdog();
      if (preferRelay) {
        this.ensureRelaySink(sub);
      }
    }

    sub.listeners.add(onState);
    this.emitRemote(sub);

    return () => {
      const cur = this.remoteSubs.get(key);
      if (!cur) return;
      cur.listeners.delete(onState);
      if (cur.listeners.size === 0) {
        this.teardownRemoteSub(cur);
        this.remoteSubs.delete(key);
        syncClient.sendMediaUnsubscribe(sourceClientId, deviceId);
        // Disable fast ping probe if no remaining subs target this peer
        const stillNeedsPeer = Array.from(this.remoteSubs.values()).some(
          (s) => s.sourceClientId === sourceClientId
        );
        if (!stillNeedsPeer) {
          syncClient.setPeerFastProbe(sourceClientId, false);
        }
        if (this.remoteSubs.size === 0 && this.watchdogTimer !== null) {
          window.clearInterval(this.watchdogTimer);
          this.watchdogTimer = null;
        }
      }
    };
  }

  private ensureRelaySink(sub: RemoteSubEntry): void {
    if (sub.kind === 'videoinput') {
      if (!sub.relayCanvas && typeof document !== 'undefined') {
        const canvas = document.createElement('canvas');
        canvas.width = 640;
        canvas.height = 360;
        const ctx = canvas.getContext('2d');
        sub.relayCanvas = canvas;
        sub.relayCanvasCtx = ctx;
        if (ctx) {
          ctx.fillStyle = '#0F172A';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
        if (typeof canvas.captureStream === 'function') {
          sub.relayVideoStream = canvas.captureStream(15);
        }
      }
    } else {
      if (!sub.relayAudioCtx && typeof window !== 'undefined') {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        const dest = ctx.createMediaStreamDestination();
        sub.relayAudioCtx = ctx;
        sub.relayAudioDest = dest;
        sub.relayAudioNextPlayTime = ctx.currentTime + 0.04;
      }
    }
  }

  private getActiveRemoteStream(sub: RemoteSubEntry): MediaStream | null {
    if (sub.mode === 'webrtc' && sub.rtcStream) {
      return sub.rtcStream;
    }
    if (sub.mode === 'server_relay') {
      return sub.kind === 'videoinput'
        ? sub.relayVideoStream
        : sub.relayAudioDest?.stream || null;
    }
    return sub.rtcStream || (sub.kind === 'videoinput' ? sub.relayVideoStream : sub.relayAudioDest?.stream || null);
  }

  private emitRemote(sub: RemoteSubEntry): void {
    const payload: StreamSubscriptionState = {
      stream: this.getActiveRemoteStream(sub),
      transport: sub.mode,
      error: sub.error,
    };
    for (const fn of sub.listeners) {
      try {
        fn(payload);
      } catch {
        // Ignore
      }
    }
  }

  private teardownRemoteSub(sub: RemoteSubEntry): void {
    if (sub.relayVideoStream) {
      sub.relayVideoStream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // Ignore
        }
      });
      sub.relayVideoStream = null;
    }
    sub.relayCanvas = null;
    sub.relayCanvasCtx = null;
    if (sub.relayAudioCtx) {
      void sub.relayAudioCtx.close().catch(() => {});
      sub.relayAudioCtx = null;
      sub.relayAudioDest = null;
    }
    sub.rtcStream = null;
    sub.rtcTrack = null;
  }

  private handleSourceOffline(sourceClientId: string, deviceId: string): void {
    for (const sub of this.remoteSubs.values()) {
      if (sub.sourceClientId === sourceClientId && sub.deviceId === deviceId) {
        sub.error = '源终端已离线';
        sub.mode = 'error';
        sub.rtcStream = null;
        sub.rtcTrack = null;
        this.emitRemote(sub);
      }
    }
  }

  private handleRemoteTrack(ev: RemoteTrackEvent): void {
    const wantKind: 'videoinput' | 'audioinput' =
      ev.track.kind === 'audio' ? 'audioinput' : 'videoinput';
    const matching = Array.from(this.remoteSubs.values()).filter(
      (s) => s.sourceClientId === ev.peerId && s.kind === wantKind
    );
    if (matching.length === 0) return;

    const stream = ev.streams[0]
      ? new MediaStream([ev.track])
      : new MediaStream([ev.track]);

    for (const sub of matching) {
      sub.rtcTrack = ev.track;
      sub.rtcStream = stream;
      sub.error = null;
      sub.rtcTrackUnmutedAtMs = ev.track.muted ? 0 : Date.now();
      ev.track.onunmute = () => {
        sub.rtcTrackUnmutedAtMs = Date.now();
        sub.error = null;
      };
      ev.track.onmute = () => {
        sub.rtcTrackUnmutedAtMs = 0;
      };
      ev.track.onended = () => {
        if (sub.rtcTrack === ev.track) {
          sub.rtcTrack = null;
          sub.rtcStream = null;
          this.switchSubToRelay(sub);
        }
      };

      const health = syncClient.getPeerLinkHealth(sub.sourceClientId);
      if (health.p2pConnected && !ev.track.muted) {
        sub.p2pHealthySinceMs = Date.now();
        if (sub.mode === 'connecting') {
          sub.mode = 'webrtc';
          syncClient.sendMediaRelayControl(sub.sourceClientId, sub.deviceId, sub.kind, false);
        }
      }
      this.emitRemote(sub);
    }
  }

  private switchSubToRelay(sub: RemoteSubEntry): void {
    if (sub.mode === 'server_relay') return;
    sub.mode = 'server_relay';
    sub.p2pHealthySinceMs = 0;
    sub.error = null;
    this.ensureRelaySink(sub);
    syncClient.sendMediaRelayControl(sub.sourceClientId, sub.deviceId, sub.kind, true);
    this.emitRemote(sub);
  }

  private ensureWatchdog(): void {
    if (this.watchdogTimer !== null) return;
    this.watchdogTimer = window.setInterval(() => {
      const now = Date.now();
      for (const sub of this.remoteSubs.values()) {
        if (sub.mode === 'error') continue;
        const health = syncClient.getPeerLinkHealth(sub.sourceClientId);
        const trackAlive =
          Boolean(sub.rtcTrack) &&
          sub.rtcTrack!.readyState === 'live' &&
          !sub.rtcTrack!.muted;
        const pongFresh = health.lastPongAgeMs <= 460;
        const isP2pHealthy = health.p2pConnected && trackAlive && pongFresh;

        if (sub.mode === 'webrtc') {
          if (!isP2pHealthy) {
            if (sub.lastUnhealthyMs === 0) sub.lastUnhealthyMs = now;
            // Instant cutover: immediate on ICE disconnected/failed, <=450ms on silent drop
            const hardDrop =
              health.iceState === 'disconnected' ||
              health.iceState === 'failed' ||
              health.connState === 'failed' ||
              health.connState === 'disconnected' ||
              !trackAlive;
            if (hardDrop || now - sub.lastUnhealthyMs >= 430) {
              this.switchSubToRelay(sub);
              if (now - sub.lastIceRestartAtMs > 1800) {
                sub.lastIceRestartAtMs = now;
                syncClient.restartIceForPeer(sub.sourceClientId);
              }
            }
          } else {
            sub.lastUnhealthyMs = 0;
          }
        } else if (sub.mode === 'connecting') {
          if (isP2pHealthy) {
            sub.mode = 'webrtc';
            sub.p2pHealthySinceMs = now;
            syncClient.sendMediaRelayControl(sub.sourceClientId, sub.deviceId, sub.kind, false);
            this.emitRemote(sub);
          } else if (sub.lastUnhealthyMs === 0) {
            sub.lastUnhealthyMs = now;
          } else if (now - sub.lastUnhealthyMs >= 450) {
            this.switchSubToRelay(sub);
          }
        } else if (sub.mode === 'server_relay') {
          if (isP2pHealthy) {
            if (sub.p2pHealthySinceMs === 0) sub.p2pHealthySinceMs = now;
            // Return to zero-traffic P2P after 900ms sustained stability
            if (now - sub.p2pHealthySinceMs >= 900) {
              sub.mode = 'webrtc';
              sub.lastUnhealthyMs = 0;
              sub.error = null;
              syncClient.sendMediaRelayControl(sub.sourceClientId, sub.deviceId, sub.kind, false);
              this.emitRemote(sub);
            }
          } else {
            sub.p2pHealthySinceMs = 0;
            // Background P2P recovery attempt while relay carries media
            if (now - sub.lastIceRestartAtMs > 3000) {
              sub.lastIceRestartAtMs = now;
              syncClient.restartIceForPeer(sub.sourceClientId);
            }
          }
        }
      }
    }, 150);
  }

  private handleRelayFrame(ev: MediaRelayFrameEvent): void {
    const wantKind: 'videoinput' | 'audioinput' =
      ev.kind === 'audio' ? 'audioinput' : 'videoinput';
    const key = makeKey(ev.sourceClientId, ev.deviceId, wantKind);
    const sub = this.remoteSubs.get(key);
    if (!sub || sub.mode !== 'server_relay') return;

    sub.lastRelayFrameMs = Date.now();
    this.ensureRelaySink(sub);

    if (ev.kind === 'video') {
      if (sub.relayImageDecoding || !ev.data || !sub.relayCanvas || !sub.relayCanvasCtx) return;
      sub.relayImageDecoding = true;
      const img = new Image();
      img.onload = () => {
        if (sub.relayCanvas && sub.relayCanvasCtx) {
          if (
            img.naturalWidth > 0 &&
            img.naturalHeight > 0 &&
            (sub.relayCanvas.width !== img.naturalWidth ||
              sub.relayCanvas.height !== img.naturalHeight)
          ) {
            sub.relayCanvas.width = img.naturalWidth;
            sub.relayCanvas.height = img.naturalHeight;
          }
          sub.relayCanvasCtx.drawImage(img, 0, 0, sub.relayCanvas.width, sub.relayCanvas.height);
        }
        sub.relayImageDecoding = false;
      };
      img.onerror = () => {
        sub.relayImageDecoding = false;
      };
      img.src = ev.data;
    } else if (ev.kind === 'audio') {
      const ctx = sub.relayAudioCtx;
      const dest = sub.relayAudioDest;
      if (!ctx || !dest || !ev.data) return;
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }
      const samples = decodeInt16Base64ToFloat32(ev.data);
      if (!samples || samples.length === 0) return;
      const sampleRate = ev.sampleRate || 16000;
      const buffer = ctx.createBuffer(1, samples.length, sampleRate);
      buffer.copyToChannel(samples, 0);
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(dest);
      const now = ctx.currentTime;
      const startAt = Math.max(now + 0.015, sub.relayAudioNextPlayTime);
      // Prevent runaway latency accumulation if tab was backgrounded
      const clampedStart = startAt - now > 0.35 ? now + 0.03 : startAt;
      src.start(clampedStart);
      sub.relayAudioNextPlayTime = clampedStart + buffer.duration;
    }
  }

  // --- Producer API (On-Demand Capture & Zero-Idle-Cost Relay Sender) ---

  private async handleMediaDemand(ev: MediaDemandEvent): Promise<void> {
    if (!ev.active || ev.subscriberIds.length === 0) {
      this.stopProducer(ev.deviceId);
      return;
    }

    let prod = this.producers.get(ev.deviceId);
    if (!prod) {
      prod = (await this.startProducer(ev.deviceId, ev.kind)) || undefined;
      if (!prod) return;
    }

    const senderKey = makeSenderStreamKey(ev.deviceId, prod.kind);
    const nextSubs = new Set(ev.subscriberIds);

    // Attach track to any newly subscribed peer
    for (const peerId of nextSubs) {
      if (!prod.subscriberIds.has(peerId)) {
        void syncClient.attachStreamTrackToPeer(peerId, senderKey, prod.track, prod.stream);
      }
    }
    // Detach track from unsubscribed peers
    for (const oldPeerId of prod.subscriberIds) {
      if (!nextSubs.has(oldPeerId)) {
        syncClient.detachStreamTrackFromPeer(oldPeerId, senderKey);
      }
    }
    prod.subscriberIds = nextSubs;

    // Toggle relay sender strictly on demand (0 server traffic when relayActive === false)
    if (ev.relayActive && !prod.relayActive) {
      prod.relayActive = true;
      this.startProducerRelay(prod);
    } else if (!ev.relayActive && prod.relayActive) {
      prod.relayActive = false;
      this.stopProducerRelay(prod);
    }
  }

  private async startProducer(
    deviceId: string,
    kind: 'videoinput' | 'audioinput'
  ): Promise<ProducerEntry | null> {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      return null;
    }
    try {
      const useExact = deviceId && deviceId !== 'default';
      const constraints: MediaStreamConstraints =
        kind === 'audioinput'
          ? {
              video: false,
              audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: false,
                ...(useExact ? { deviceId: { exact: deviceId } } : {}),
              },
            }
          : {
              audio: false,
              video: useExact
                ? {
                    deviceId: { exact: deviceId },
                    width: { ideal: 1280 },
                    height: { ideal: 720 },
                  }
                : { width: { ideal: 1280 }, height: { ideal: 720 } },
            };

      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      const track = kind === 'audioinput' ? stream.getAudioTracks()[0] : stream.getVideoTracks()[0];
      if (!track) {
        stream.getTracks().forEach((t) => t.stop());
        return null;
      }

      // Pre-warm lightweight video canvas so instant relay switchover emits first frame in <20ms
      let videoEl: HTMLVideoElement | null = null;
      let canvas: HTMLCanvasElement | null = null;
      let canvasCtx: CanvasRenderingContext2D | null = null;
      if (kind === 'videoinput' && typeof document !== 'undefined') {
        videoEl = document.createElement('video');
        videoEl.muted = true;
        videoEl.playsInline = true;
        videoEl.srcObject = stream;
        void videoEl.play().catch(() => {});
        canvas = document.createElement('canvas');
        canvas.width = 640;
        canvas.height = 360;
        canvasCtx = canvas.getContext('2d');
      }

      const prod: ProducerEntry = {
        deviceId,
        kind,
        stream,
        track,
        subscriberIds: new Set(),
        relayActive: false,
        videoEl,
        canvas,
        canvasCtx,
        videoRelayTimer: null,
        audioCtx: null,
        audioProcessor: null,
        audioSource: null,
      };
      this.producers.set(deviceId, prod);
      void syncClient.publishLocalDevices();
      return prod;
    } catch {
      return null;
    }
  }

  private emitOneVideoRelayFrame(prod: ProducerEntry): void {
    const v = prod.videoEl;
    const c = prod.canvas;
    const ctx = prod.canvasCtx;
    if (!v || !c || !ctx || v.readyState < 2 || v.videoWidth === 0) return;
    const maxW = 640;
    const scale = v.videoWidth > maxW ? maxW / v.videoWidth : 1;
    const w = Math.max(160, Math.round(v.videoWidth * scale));
    const h = Math.max(90, Math.round(v.videoHeight * scale));
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    try {
      ctx.drawImage(v, 0, 0, w, h);
      const dataUrl = c.toDataURL('image/jpeg', 0.56);
      syncClient.sendMediaRelayFrame({
        deviceId: prod.deviceId,
        kind: 'video',
        data: dataUrl,
        width: w,
        height: h,
        ts: Date.now(),
      });
    } catch {
      // Ignore transient frame encode failure
    }
  }

  private startProducerRelay(prod: ProducerEntry): void {
    if (prod.kind === 'videoinput') {
      if (prod.videoRelayTimer !== null) return;
      // Immediate first keyframe for instant failover continuity
      this.emitOneVideoRelayFrame(prod);
      prod.videoRelayTimer = window.setInterval(() => {
        if (!prod.relayActive) return;
        this.emitOneVideoRelayFrame(prod);
      }, 85); // ~12 fps compact low-latency relay
    } else {
      if (prod.audioProcessor || typeof window === 'undefined') return;
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      try {
        const ctx = new AudioCtx();
        const src = ctx.createMediaStreamSource(prod.stream);
        const proc = ctx.createScriptProcessor(2048, 1, 1);
        proc.onaudioprocess = (ev) => {
          if (!prod.relayActive) return;
          const input = ev.inputBuffer.getChannelData(0);
          const b64 = downsampleTo16kInt16Base64(input, ctx.sampleRate);
          syncClient.sendMediaRelayFrame({
            deviceId: prod.deviceId,
            kind: 'audio',
            data: b64,
            sampleRate: 16000,
            ts: Date.now(),
          });
        };
        const muteGain = ctx.createGain();
        muteGain.gain.value = 0;
        src.connect(proc);
        proc.connect(muteGain);
        muteGain.connect(ctx.destination);
        prod.audioCtx = ctx;
        prod.audioSource = src;
        prod.audioProcessor = proc;
      } catch {
        // Ignore audio relay init error
      }
    }
  }

  private stopProducerRelay(prod: ProducerEntry): void {
    if (prod.videoRelayTimer !== null) {
      window.clearInterval(prod.videoRelayTimer);
      prod.videoRelayTimer = null;
    }
    if (prod.audioProcessor) {
      try {
        prod.audioProcessor.disconnect();
      } catch {
        // Ignore
      }
      prod.audioProcessor = null;
    }
    if (prod.audioSource) {
      try {
        prod.audioSource.disconnect();
      } catch {
        // Ignore
      }
      prod.audioSource = null;
    }
    if (prod.audioCtx) {
      void prod.audioCtx.close().catch(() => {});
      prod.audioCtx = null;
    }
  }

  private stopProducer(deviceId: string): void {
    const prod = this.producers.get(deviceId);
    if (!prod) return;
    this.stopProducerRelay(prod);
    const senderKey = makeSenderStreamKey(deviceId, prod.kind);
    syncClient.detachAllStreamTracksByPrefix(senderKey);
    if (prod.videoEl) {
      prod.videoEl.srcObject = null;
      prod.videoEl = null;
    }
    prod.stream.getTracks().forEach((t) => {
      try {
        t.stop();
      } catch {
        // Ignore
      }
    });
    this.producers.delete(deviceId);
  }
}

export const distributedMediaRouter = new DistributedMediaRouter();
