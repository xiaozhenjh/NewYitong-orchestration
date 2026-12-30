import {
  RecordingCommandEvent,
  RecordingFormat,
  RecordingSession,
} from '../types/program';
import { syncClient } from './syncClient';

export interface LocalRecorderSnapshot {
  isArmed: boolean;
  isRecording: boolean;
  activeSession: RecordingSession | null;
  pendingRequest: RecordingSession | null;
  elapsedSec: number;
  uploadedBytes: number;
  lastError: string | null;
}

type SnapshotListener = (snap: LocalRecorderSnapshot) => void;

function selectPreferredMimeType(format: RecordingFormat): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const mp4Candidates = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4;codecs=avc1.4D401F,mp4a.40.2',
    'video/mp4;codecs=avc1',
    'video/mp4',
  ];
  const webmCandidates = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ];

  const list =
    format === 'webm'
      ? [...webmCandidates, ...mp4Candidates]
      : [...mp4Candidates, ...webmCandidates];

  for (const mime of list) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    } catch {
      // Ignore unsupported codec errors
    }
  }
  return '';
}

function getDisplayMediaStream(
  fps: 30 | 60,
  includeAudio: boolean
): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getDisplayMedia) {
    return Promise.reject(new Error('当前浏览器不支持画面录制'));
  }

  const baseConstraints = {
    video: {
      frameRate: { ideal: fps, max: fps },
      width: { ideal: 1920 },
      height: { ideal: 1080 },
    },
    audio: includeAudio,
    preferCurrentTab: true,
    selfBrowserSurface: 'include',
    surfaceSwitching: 'include',
    systemAudio: includeAudio ? 'include' : 'exclude',
  } as DisplayMediaStreamOptions;

  return navigator.mediaDevices.getDisplayMedia(baseConstraints).catch((err) => {
    if (includeAudio) {
      const videoOnly = {
        video: {
          frameRate: { ideal: fps, max: fps },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: false,
        preferCurrentTab: true,
        selfBrowserSurface: 'include',
        surfaceSwitching: 'include',
      } as DisplayMediaStreamOptions;
      return navigator.mediaDevices.getDisplayMedia(videoOnly);
    }
    throw err;
  });
}

function formatCaptureError(err: unknown): string {
  if (!err) return '录制启动失败';
  const name = err instanceof Error ? err.name : '';
  const msg = err instanceof Error ? err.message : String(err);
  if (name === 'NotAllowedError') {
    if (/permission policy|disallowed/i.test(msg)) {
      return '当前窗口禁止画面采集，请在新标签页打开';
    }
    return '已取消画面授权';
  }
  if (name === 'NotSupportedError') {
    return '当前设备不支持屏幕录制';
  }
  if (name === 'AbortError') {
    return '已中止画面选择';
  }
  return msg || '录制启动失败';
}

function getUploadBaseUrl(): string {
  return syncClient.getServerUrl() || (typeof window !== 'undefined' ? window.location.origin : '');
}

class ScreenRecorderService {
  private armedStream: MediaStream | null = null;
  private ephemeralStream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private activeSession: RecordingSession | null = null;
  private pendingRequest: RecordingSession | null = null;
  private startedAtPerf = 0;
  private elapsedSec = 0;
  private uploadedBytes = 0;
  private lastError: string | null = null;
  private tickTimer: number | null = null;
  private uploadChain: Promise<void> = Promise.resolve();
  private stopping = false;
  private commandUnsub: (() => void) | null = null;
  private listeners = new Set<SnapshotListener>();

  bindRemoteCommands(): () => void {
    if (this.commandUnsub) return this.commandUnsub;
    this.commandUnsub = syncClient.subscribeRecordCommand((ev) => {
      this.handleRemoteCommand(ev);
    });
    return () => {
      this.commandUnsub?.();
      this.commandUnsub = null;
    };
  }

  getSnapshot(): LocalRecorderSnapshot {
    return {
      isArmed: Boolean(this.armedStream && this.armedStream.active),
      isRecording: Boolean(this.recorder && this.activeSession),
      activeSession: this.activeSession,
      pendingRequest: this.pendingRequest,
      elapsedSec: this.elapsedSec,
      uploadedBytes: this.uploadedBytes,
      lastError: this.lastError,
    };
  }

  subscribe(listener: SnapshotListener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) listener(snap);
  }

  private startTick(): void {
    this.stopTick();
    this.tickTimer = window.setInterval(() => {
      if (!this.activeSession) return;
      this.elapsedSec = Math.max(0, (performance.now() - this.startedAtPerf) / 1000);
      this.emit();
    }, 500);
  }

  private stopTick(): void {
    if (this.tickTimer !== null) {
      window.clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  private attachTrackEnded(stream: MediaStream, isArmedStream: boolean): void {
    for (const track of stream.getVideoTracks()) {
      track.addEventListener('ended', () => {
        if (isArmedStream && this.armedStream === stream) {
          this.armedStream = null;
          syncClient.setRecordingArmed(false);
        }
        if (!isArmedStream && this.ephemeralStream === stream) {
          this.ephemeralStream = null;
        }
        if (this.recorder && this.activeSession) {
          void this.stopCurrentRecording();
        } else {
          this.emit();
        }
      });
    }
  }

  async armCapture(includeAudio = true): Promise<{ ok: boolean; error?: string }> {
    if (this.armedStream && this.armedStream.active) {
      syncClient.setRecordingArmed(true);
      return { ok: true };
    }
    try {
      const stream = await getDisplayMediaStream(30, includeAudio);
      this.armedStream = stream;
      this.lastError = null;
      this.attachTrackEnded(stream, true);
      syncClient.setRecordingArmed(true);
      this.emit();
      return { ok: true };
    } catch (err) {
      const msg = formatCaptureError(err);
      this.lastError = msg;
      this.emit();
      return { ok: false, error: msg };
    }
  }

  disarmCapture(): void {
    if (this.armedStream) {
      for (const t of this.armedStream.getTracks()) t.stop();
      this.armedStream = null;
    }
    syncClient.setRecordingArmed(false);
    this.emit();
  }

  private handleRemoteCommand(ev: RecordingCommandEvent): void {
    if (ev.action === 'cancel') {
      if (this.pendingRequest?.id === ev.session.id) {
        this.pendingRequest = null;
        this.emit();
      }
      return;
    }

    if (ev.action === 'stop') {
      if (this.activeSession?.id === ev.session.id) {
        void this.stopCurrentRecording();
      } else if (this.pendingRequest?.id === ev.session.id) {
        this.pendingRequest = null;
        this.emit();
      }
      return;
    }

    if (ev.action === 'start') {
      if (this.recorder && this.activeSession) {
        syncClient.reportRecordingError(ev.session.id, '本机正在录制中');
        return;
      }
      if (this.armedStream && this.armedStream.active) {
        void this.beginWithStream(ev.session, this.armedStream, false, false);
      } else {
        this.pendingRequest = ev.session;
        this.lastError = null;
        this.emit();
      }
    }
  }

  async approvePendingRequest(): Promise<{ ok: boolean; error?: string }> {
    const req = this.pendingRequest;
    if (!req) return { ok: false, error: '无待处理请求' };
    this.pendingRequest = null;
    this.emit();
    try {
      const stream =
        this.armedStream && this.armedStream.active
          ? this.armedStream
          : await getDisplayMediaStream(req.fps, req.includeAudio);
      const isEphemeral = stream !== this.armedStream;
      if (isEphemeral) {
        this.ephemeralStream = stream;
        this.attachTrackEnded(stream, false);
      }
      return await this.beginWithStream(req, stream, isEphemeral, false);
    } catch (err) {
      const msg = formatCaptureError(err);
      this.lastError = msg;
      syncClient.rejectRecording(req.id, msg);
      this.emit();
      return { ok: false, error: msg };
    }
  }

  rejectPendingRequest(): void {
    const req = this.pendingRequest;
    if (!req) return;
    this.pendingRequest = null;
    syncClient.rejectRecording(req.id, '终端已拒绝');
    this.emit();
  }

  async startLocalRecording(params: {
    targetLabel?: string;
    format: RecordingFormat;
    fps: 30 | 60;
    bitrateMbps: 2.5 | 6 | 10;
    includeAudio: boolean;
  }): Promise<{ ok: boolean; session?: RecordingSession; error?: string }> {
    if (this.recorder && this.activeSession) {
      return { ok: false, error: '本机正在录制中' };
    }
    try {
      const stream = await getDisplayMediaStream(params.fps, params.includeAudio);
      this.ephemeralStream = stream;
      this.attachTrackEnded(stream, false);
      const mimeType = selectPreferredMimeType(params.format);
      const base = getUploadBaseUrl();
      const resp = await fetch(`${base}/api/recordings/local/init`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: syncClient.getClientId(),
          targetLabel: params.targetLabel || '本机窗口',
          format: params.format,
          fps: params.fps,
          bitrateMbps: params.bitrateMbps,
          includeAudio: params.includeAudio,
          rawMimeType: mimeType || 'video/webm',
        }),
      });
      if (!resp.ok) {
        for (const t of stream.getTracks()) t.stop();
        this.ephemeralStream = null;
        return { ok: false, error: '创建录制会话失败' };
      }
      const data = (await resp.json()) as { recording?: RecordingSession };
      if (!data.recording) {
        for (const t of stream.getTracks()) t.stop();
        this.ephemeralStream = null;
        return { ok: false, error: '服务端返回无效' };
      }
      const res = await this.beginWithStream(data.recording, stream, true, true);
      if (!res.ok) return res;
      return { ok: true, session: data.recording };
    } catch (err) {
      const msg = formatCaptureError(err);
      this.lastError = msg;
      this.emit();
      return { ok: false, error: msg };
    }
  }

  private async beginWithStream(
    session: RecordingSession,
    stream: MediaStream,
    stopStreamOnFinish: boolean,
    alreadyInitialized: boolean
  ): Promise<{ ok: boolean; error?: string }> {
    if (typeof MediaRecorder === 'undefined') {
      const msg = '当前浏览器不支持 MediaRecorder';
      syncClient.reportRecordingError(session.id, msg);
      if (stopStreamOnFinish) {
        for (const t of stream.getTracks()) t.stop();
      }
      return { ok: false, error: msg };
    }

    const mimeType = selectPreferredMimeType(session.format);
    const base = getUploadBaseUrl();

    if (!alreadyInitialized) {
      try {
        const initResp = await fetch(`${base}/api/recordings/${encodeURIComponent(session.id)}/init`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rawMimeType: mimeType || 'video/webm' }),
        });
        if (!initResp.ok) {
          throw new Error('初始化服务端录制文件失败');
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : '连接服务端失败';
        syncClient.reportRecordingError(session.id, msg);
        if (stopStreamOnFinish) {
          for (const t of stream.getTracks()) t.stop();
        }
        return { ok: false, error: msg };
      }
    }

    const options: MediaRecorderOptions = {
      videoBitsPerSecond: Math.round(session.bitrateMbps * 1_000_000),
      ...(session.includeAudio ? { audioBitsPerSecond: 128_000 } : {}),
    };
    if (mimeType) options.mimeType = mimeType;

    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(stream, options);
    } catch {
      recorder = new MediaRecorder(stream);
    }

    this.recorder = recorder;
    this.activeSession = {
      ...session,
      status: 'recording',
      rawMimeType: recorder.mimeType || mimeType || 'video/webm',
    };
    this.startedAtPerf = performance.now();
    this.elapsedSec = 0;
    this.uploadedBytes = 0;
    this.lastError = null;
    this.stopping = false;
    this.uploadChain = Promise.resolve();

    const sessionId = session.id;
    const rawMime = recorder.mimeType || mimeType || 'video/webm';

    recorder.ondataavailable = (e: BlobEvent) => {
      if (!e.data || e.data.size === 0) return;
      const chunk = e.data;
      const durationSec = Math.max(0, (performance.now() - this.startedAtPerf) / 1000);
      this.uploadChain = this.uploadChain.then(async () => {
        try {
          const r = await fetch(
            `${base}/api/recordings/${encodeURIComponent(sessionId)}/chunk`,
            {
              method: 'PUT',
              headers: {
                'Content-Type': 'application/octet-stream',
                'X-Duration-Sec': durationSec.toFixed(2),
              },
              body: chunk,
            }
          );
          if (r.ok) {
            this.uploadedBytes += chunk.size;
            this.emit();
          }
        } catch {
          // Ignore single chunk network hiccup; finalization still handles uploaded bytes
        }
      });
    };

    recorder.onstop = () => {
      const finalDuration = Math.max(0, (performance.now() - this.startedAtPerf) / 1000);
      this.stopTick();
      const chainToFlush = this.uploadChain;
      this.recorder = null;
      this.activeSession = null;
      if (stopStreamOnFinish) {
        for (const t of stream.getTracks()) t.stop();
        if (this.ephemeralStream === stream) this.ephemeralStream = null;
      }
      this.emit();

      void chainToFlush.then(async () => {
        try {
          await fetch(`${base}/api/recordings/${encodeURIComponent(sessionId)}/complete`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              durationSec: finalDuration,
              rawMimeType: rawMime,
            }),
          });
        } catch {
          syncClient.reportRecordingError(sessionId, '上传完成确认失败');
        }
      });
    };

    recorder.onerror = () => {
      this.lastError = '录制过程中发生错误';
      syncClient.reportRecordingError(sessionId, this.lastError);
      void this.stopCurrentRecording();
    };

    try {
      recorder.start(1500);
      this.startTick();
      this.emit();
      return { ok: true };
    } catch (err) {
      const msg = formatCaptureError(err);
      this.recorder = null;
      this.activeSession = null;
      this.lastError = msg;
      syncClient.reportRecordingError(sessionId, msg);
      if (stopStreamOnFinish) {
        for (const t of stream.getTracks()) t.stop();
      }
      this.emit();
      return { ok: false, error: msg };
    }
  }

  stopCurrentRecording(): void {
    if (!this.recorder || this.stopping) return;
    this.stopping = true;
    try {
      if (this.recorder.state !== 'inactive') {
        this.recorder.stop();
      }
    } catch {
      this.stopping = false;
    }
  }
}

export const screenRecorder = new ScreenRecorderService();
