import {
  AlignmentEngineKind,
  LyricControlCommand,
  LyricFollowMode,
  LyricSong,
  LyricSyncSnapshot,
  ModelLifecycleStage,
  UnifiedAudioTarget,
} from '../types/program';
import {
  loadSavedFollowMicTarget,
  parseCompositeDeviceKey,
  saveFollowMicTarget,
} from './deviceRegistry';
import {
  StreamTransportState,
  distributedMediaRouter,
} from './distributedMediaRouter';
import { findActivePositionAtTime } from './lyricCodec';
import { publishLyricSnapshot } from './lyricStore';
import { normalizeServerUrl } from './startupConfig';
import { syncClient } from './syncClient';
import type {
  AlignmentWorkerResponse,
  ModelPresetId,
  ModelPurpose,
  ModelSourceKind,
} from '../workers/alignment.worker';

export interface ModelRuntimeStatus {
  stage: ModelLifecycleStage;
  progress: number;
  message: string;
  engine: AlignmentEngineKind;
  presetId: ModelPresetId | 'custom';
  modelName: string;
  cached: boolean;
  speedBps?: number;
}

export interface ModelPreferences {
  autoLoad: boolean;
  presetId: ModelPresetId;
}

export interface StateMachineTelemetry {
  mode: LyricFollowMode;
  playbackRate: number;
  virtualTimeSec: number;
  confidence: number;
  positionVariance: number;
  manualLockFallback: boolean;
  vadActive: boolean;
  rmsDb: number;
  engine: AlignmentEngineKind;
}

/**
 * Dual-threshold hysteresis + rate-clamped state machine for Accompaniment-Follows-Vocals.
 */
export class LyricFollowStateMachine {
  private mode: LyricFollowMode = 'fallback';
  private manualLockFallback = false;
  private playbackRate = 1.0;
  private targetRate = 1.0;
  private virtualTimeSec = 0;
  private confidence = 1.0;
  private positionVariance = 0;
  private anchorSeq = 0;
  private highConfStreak = 0;
  private lowConfStreak = 0;
  private lastTickMs = performance.now();

  private accompanimentTimeSec: number | null = null;
  private accompanimentUpdatedAtMs = 0;

  readonly minRate = 0.85;
  readonly maxRate = 1.18;
  readonly maxSlewPerSec = 0.28;
  readonly enterConfidenceThreshold = 0.66;
  readonly exitConfidenceThreshold = 0.42;
  readonly varianceJumpThreshold = 0.55;
  readonly enterStreakRequired = 2;
  readonly exitStreakRequired = 4;

  reset(timeSec = 0): void {
    this.virtualTimeSec = Math.max(0, timeSec);
    this.accompanimentTimeSec = Math.max(0, timeSec);
    this.accompanimentUpdatedAtMs = performance.now();
    this.playbackRate = 1.0;
    this.targetRate = 1.0;
    this.highConfStreak = 0;
    this.lowConfStreak = 0;
    this.lastTickMs = performance.now();
    this.anchorSeq += 1;
    if (!this.manualLockFallback) {
      this.mode = 'fallback';
    }
  }

  forceManualFallback(): void {
    this.manualLockFallback = true;
    this.mode = 'manual_fallback';
    this.targetRate = 1.0;
    this.playbackRate = 1.0;
    this.highConfStreak = 0;
    this.lowConfStreak = 0;
  }

  resumeFollow(): void {
    this.manualLockFallback = false;
    this.mode = 'fallback';
    this.highConfStreak = 0;
    this.lowConfStreak = 0;
  }

  jumpToSec(targetSec: number): void {
    this.virtualTimeSec = Math.max(0, targetSec);
    this.accompanimentTimeSec = Math.max(0, targetSec);
    this.accompanimentUpdatedAtMs = performance.now();
    this.playbackRate = 1.0;
    this.targetRate = 1.0;
    this.anchorSeq += 1;
    this.lastTickMs = performance.now();
  }

  syncAccompanimentTime(timeSec: number): void {
    if (!Number.isFinite(timeSec) || timeSec < 0) return;
    this.accompanimentTimeSec = timeSec;
    this.accompanimentUpdatedAtMs = performance.now();
    // In fallback or manual_fallback, smoothly pull lyric cursor back to pure accompaniment timeline
    if (this.mode !== 'following') {
      const diff = timeSec - this.virtualTimeSec;
      if (Math.abs(diff) > 0.35) {
        this.virtualTimeSec = timeSec;
        this.anchorSeq += 1;
      } else if (Math.abs(diff) > 0.03) {
        this.virtualTimeSec += diff * 0.45;
      }
      this.playbackRate = 1.0;
      this.targetRate = 1.0;
    }
  }

  advanceTime(dtSec: number, playing: boolean): number {
    if (playing && dtSec > 0 && dtSec < 1.5) {
      if (this.mode !== 'following') {
        this.playbackRate = 1.0;
        this.targetRate = 1.0;
        if (
          this.accompanimentTimeSec !== null &&
          performance.now() - this.accompanimentUpdatedAtMs < 600
        ) {
          this.virtualTimeSec += dtSec;
          const drift = this.accompanimentTimeSec - this.virtualTimeSec;
          if (Math.abs(drift) > 0.45) {
            this.virtualTimeSec = this.accompanimentTimeSec;
          } else {
            this.virtualTimeSec += drift * Math.min(1, dtSec * 4);
          }
        } else {
          this.virtualTimeSec += dtSec;
        }
      } else {
        // Following mode: lyric cursor tracks live vocal cadence while accompaniment remains at 1.0x
        const maxDelta = this.maxSlewPerSec * dtSec;
        const diff = this.targetRate - this.playbackRate;
        if (Math.abs(diff) <= maxDelta) {
          this.playbackRate = this.targetRate;
        } else {
          this.playbackRate += Math.sign(diff) * maxDelta;
        }
        this.playbackRate = Math.max(this.minRate, Math.min(this.maxRate, this.playbackRate));
        this.virtualTimeSec = Math.max(0, this.virtualTimeSec + dtSec * this.playbackRate);
      }
    }
    return this.virtualTimeSec;
  }

  ingestAlignmentTick(input: {
    matchedTimeSec: number;
    confidence: number;
    positionVariance: number;
    searchWindowSec: number;
  }): { mode: LyricFollowMode; targetRate: number } {
    const now = performance.now();
    this.lastTickMs = now;

    this.confidence = input.confidence;
    this.positionVariance = input.positionVariance;

    if (this.manualLockFallback) {
      this.mode = 'manual_fallback';
      this.targetRate = 1.0;
      this.playbackRate = 1.0;
      return { mode: this.mode, targetRate: 1.0 };
    }

    const offset = input.matchedTimeSec - this.virtualTimeSec;
    const inSearchWindow = Math.abs(offset) <= Math.max(1.2, input.searchWindowSec);
    const isDivergent =
      input.positionVariance > this.varianceJumpThreshold || !inSearchWindow;

    if (this.mode === 'fallback') {
      if (input.confidence >= this.enterConfidenceThreshold && !isDivergent) {
        this.highConfStreak += 1;
        if (this.highConfStreak >= this.enterStreakRequired) {
          this.mode = 'following';
          this.lowConfStreak = 0;
        }
      } else {
        this.highConfStreak = 0;
      }
      if (this.mode === 'fallback') {
        this.targetRate = 1.0;
        return { mode: this.mode, targetRate: this.targetRate };
      }
    }

    // In 'following' mode
    if (input.confidence < this.exitConfidenceThreshold || isDivergent) {
      this.lowConfStreak += 1;
      if (this.lowConfStreak >= this.exitStreakRequired || isDivergent) {
        this.mode = 'fallback';
        this.highConfStreak = 0;
        this.targetRate = 1.0;
        return { mode: this.mode, targetRate: this.targetRate };
      }
    } else {
      this.lowConfStreak = 0;
    }

    // Blend a fraction of large vocal leaps directly onto lyric cursor and fine-tune rate
    if (Math.abs(offset) > 0.35 && input.confidence >= 0.72) {
      this.virtualTimeSec = Math.max(0, this.virtualTimeSec + offset * 0.35);
    }

    // Distinguish 拖音 (hold / singer lagging cleanly with low variance) vs subtle chase
    if (offset < -0.1 && input.positionVariance <= 0.2) {
      const desired = Math.max(this.minRate, Math.min(0.94, 1.0 + offset * 0.24));
      this.targetRate = desired;
    } else if (offset > 0.1 && input.positionVariance <= 0.28) {
      const desired = Math.min(this.maxRate, Math.max(1.04, 1.0 + offset * 0.22));
      this.targetRate = desired;
    } else {
      const trim = 1.0 + offset * 0.14;
      this.targetRate = Math.max(this.minRate, Math.min(this.maxRate, trim));
    }

    return { mode: this.mode, targetRate: this.targetRate };
  }

  getSnapshot(): {
    mode: LyricFollowMode;
    playbackRate: number;
    virtualTimeSec: number;
    confidence: number;
    positionVariance: number;
    manualLockFallback: boolean;
    anchorSeq: number;
  } {
    return {
      mode: this.mode,
      playbackRate: Math.round(this.playbackRate * 1000) / 1000,
      virtualTimeSec: Math.round(this.virtualTimeSec * 1000) / 1000,
      confidence: Math.round(this.confidence * 1000) / 1000,
      positionVariance: Math.round(this.positionVariance * 1000) / 1000,
      manualLockFallback: this.manualLockFallback,
      anchorSeq: this.anchorSeq,
    };
  }
}

/**
 * Pure accompaniment playback controller: keeps backing track strictly unaltered at 1.0x speed
 * with zero WebAudio delay warping while providing clock readbacks for fallback anchoring.
 */
export class AccompanimentAudioController {
  private activeMedia: HTMLMediaElement | null = null;
  private lagMs = 120;

  attachMedia(el: HTMLMediaElement | null, lagMs = 120): void {
    this.activeMedia = el;
    this.lagMs = Math.max(0, Math.min(400, lagMs));
    if (!el) return;
    this.applyPreservesPitch(el);
    if (Math.abs(el.playbackRate - 1.0) > 0.001) {
      el.playbackRate = 1.0;
    }
  }

  private applyPreservesPitch(el: HTMLMediaElement): void {
    const ext = el as HTMLMediaElement & {
      preservesPitch?: boolean;
      mozPreservesPitch?: boolean;
      webkitPreservesPitch?: boolean;
    };
    if ('preservesPitch' in ext) ext.preservesPitch = true;
    if ('mozPreservesPitch' in ext) ext.mozPreservesPitch = true;
    if ('webkitPreservesPitch' in ext) ext.webkitPreservesPitch = true;
  }

  async resumeContext(): Promise<void> {
    // Native media playback requires no WebAudio DelayNode resume
  }

  setLagMs(lagMs: number): void {
    this.lagMs = Math.max(0, Math.min(400, lagMs));
  }

  getLagMs(): number {
    return this.lagMs;
  }

  setPlaybackRate(_rate: number): void {
    // Accompaniment remains strictly constant at 1.0x speed
    if (!this.activeMedia) return;
    if (Math.abs(this.activeMedia.playbackRate - 1.0) > 0.001) {
      this.activeMedia.playbackRate = 1.0;
    }
  }

  syncClockFromMedia(el: HTMLMediaElement | null): number | null {
    if (!el || !Number.isFinite(el.currentTime)) return null;
    return el.currentTime;
  }
}

function downsampleTo16k(input: Float32Array, inSampleRate: number): Float32Array {
  if (inSampleRate === 16000) return input;
  const ratio = inSampleRate / 16000;
  const outLen = Math.max(1, Math.floor(input.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const srcIdx = Math.min(input.length - 1, Math.floor(i * ratio));
    out[i] = input[srcIdx];
  }
  return out;
}

export async function decodeAudioTo16kMono(blob: Blob): Promise<{
  pcm: Float32Array;
  sampleRate: number;
  durationSec: number;
}> {
  const arr = await blob.arrayBuffer();
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  let ctx: AudioContext;
  try {
    ctx = new AudioCtx({ sampleRate: 16000 });
  } catch {
    ctx = new AudioCtx();
  }
  try {
    const audioBuf = await ctx.decodeAudioData(arr.slice(0));
    const len = audioBuf.length;
    const channels = audioBuf.numberOfChannels;
    const mono = new Float32Array(len);
    for (let ch = 0; ch < channels; ch++) {
      const chData = audioBuf.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        mono[i] += chData[i] / channels;
      }
    }
    const pcm16k = audioBuf.sampleRate === 16000 ? mono : downsampleTo16k(mono, audioBuf.sampleRate);
    return {
      pcm: pcm16k,
      sampleRate: 16000,
      durationSec: audioBuf.duration,
    };
  } finally {
    void ctx.close().catch(() => {});
  }
}

export class LiveLyricFollowEngine {
  private worker: Worker | null = null;
  private stateMachine = new LyricFollowStateMachine();
  private audioCtrl = new AccompanimentAudioController();
  private song: LyricSong | null = null;
  private playing = false;
  private followEnabled = false;
  private micDeviceId = '';
  private micTarget: UnifiedAudioTarget | null = loadSavedFollowMicTarget();
  private micTransport: StreamTransportState | 'idle' = 'idle';
  private micError: string | null = null;
  private micUnsub: (() => void) | null = null;
  private micSourceNode: MediaStreamAudioSourceNode | null = null;
  private micGainNode: GainNode | null = null;
  private micStateListeners = new Set<
    (info: {
      target: UnifiedAudioTarget | null;
      transport: StreamTransportState | 'idle';
      error: string | null;
    }) => void
  >();
  private rafId: number | null = null;
  private tickTimerId: number | null = null;
  private liveInferTimerId: number | null = null;
  private lastRafMs = 0;
  private mediaEl: HTMLMediaElement | null = null;

  // Mic capture ring buffer (last 2.5s @ 16kHz = 40,000 samples)
  private micStream: MediaStream | null = null;
  private micAudioCtx: AudioContext | null = null;
  private micProcessor: ScriptProcessorNode | null = null;
  private readonly ringSize = 16000 * 2.5;
  private ringBuffer = new Float32Array(this.ringSize);
  private ringWritePos = 0;

  private lastWorkerMeta: {
    vadActive: boolean;
    rmsDb: number;
    engine: AlignmentEngineKind;
  } = {
    vadActive: false,
    rmsDb: -90,
    engine: 'builtin',
  };

  private modelStatusState: ModelRuntimeStatus = {
    stage: 'ready',
    progress: 100,
    message: '内置包络引擎',
    engine: 'builtin',
    presetId: 'builtin',
    modelName: '内置包络引擎',
    cached: true,
  };

  private modelPrefs: ModelPreferences = (() => {
    try {
      const raw =
        typeof localStorage !== 'undefined'
          ? localStorage.getItem('xinyitong_lyric_model_pref_v1')
          : null;
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<ModelPreferences>;
        return {
          autoLoad: parsed.autoLoad === true,
          presetId:
            parsed.presetId === 'qwen3-aligner-q4' ||
            parsed.presetId === 'whisperx-wav2vec2-zh' ||
            parsed.presetId === 'wenet-ctc-zh' ||
            parsed.presetId === 'silero-vad-v5' ||
            parsed.presetId === 'builtin'
              ? parsed.presetId
              : 'qwen3-aligner-q4',
        };
      }
    } catch {
      // Ignore storage read failure
    }
    return { autoLoad: false, presetId: 'qwen3-aligner-q4' };
  })();

  private bootstrapStarted = false;
  private presetLoadSeq = 0;
  private cachedModelFiles = new Set<string>();
  private cacheListeners = new Set<
    (info: { cachedFiles: string[]; wasmCached: boolean; totalBytes: number }) => void
  >();
  private capabilityListeners = new Set<(presets: ModelPresetId[]) => void>();
  private cacheResolveQueue: Array<
    (info: { cachedFiles: string[]; wasmCached: boolean; totalBytes: number }) => void
  > = [];

  private telemetryListeners = new Set<(t: StateMachineTelemetry) => void>();
  private modelListeners = new Set<(ev: ModelRuntimeStatus) => void>();
  private offlineListeners = new Map<
    string,
    {
      onProgress?: (p: number, msg?: string) => void;
      resolve: (res: { lines: LyricSong['lines']; usedModelName: string; engine: AlignmentEngineKind }) => void;
      reject: (err: Error) => void;
    }
  >();
  private commandUnsub: (() => void) | null = null;

  constructor() {
    if (typeof Worker !== 'undefined') {
      this.ensureWorker();
    }
    this.commandUnsub = syncClient.subscribeLyricCommands((cmd) => {
      this.handleExternalCommand(cmd);
    });
  }

  private notifyCapabilityChange(): void {
    const presets = this.getAvailableModelPresets();
    for (const fn of this.capabilityListeners) {
      try {
        fn(presets);
      } catch {
        // Ignore listener errors
      }
    }
  }

  private updateModelStatus(next: ModelRuntimeStatus): void {
    const prevStage = this.modelStatusState.stage;
    const prevPreset = this.modelStatusState.presetId;
    this.modelStatusState = next;
    for (const fn of this.modelListeners) {
      fn(next);
    }
    if (next.stage !== prevStage || next.presetId !== prevPreset) {
      this.notifyCapabilityChange();
    }
  }

  getModelStatus(): ModelRuntimeStatus {
    return this.modelStatusState;
  }

  getModelPreferences(): ModelPreferences {
    return { ...this.modelPrefs };
  }

  setModelPreferences(patch: Partial<ModelPreferences>): ModelPreferences {
    this.modelPrefs = { ...this.modelPrefs, ...patch };
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('xinyitong_lyric_model_pref_v1', JSON.stringify(this.modelPrefs));
      }
    } catch {
      // Ignore storage write error
    }
    return { ...this.modelPrefs };
  }

  getCachedModelFiles(): string[] {
    return Array.from(this.cachedModelFiles);
  }

  getAvailableModelPresets(): ModelPresetId[] {
    const presetFiles: Record<Exclude<ModelPresetId, 'builtin'>, string[]> = {
      'qwen3-aligner-q4': ['qwen3-aligner-q4.onnx', 'qwen3-aligner-vocab.json'],
      'whisperx-wav2vec2-zh': ['whisperx-wav2vec2-zh.onnx', 'whisperx-wav2vec2-vocab.json'],
      'silero-vad-v5': ['silero-vad-v5.onnx'],
      'wenet-ctc-zh': [
        'wenet-ctc-encoder.int8.onnx',
        'wenet-ctc-head.int8.onnx',
        'wenet-ctc-tokens.txt',
      ],
    };

    const available = new Set<ModelPresetId>();
    const activePreset = this.modelStatusState.presetId;
    if (
      this.modelStatusState.stage === 'ready' &&
      activePreset &&
      activePreset !== 'builtin' &&
      activePreset !== 'custom'
    ) {
      available.add(activePreset);
    }

    (Object.keys(presetFiles) as Array<Exclude<ModelPresetId, 'builtin'>>).forEach((presetId) => {
      const files = presetFiles[presetId];
      // Consider cached when primary ONNX file is cached in browser storage
      if (files[0] && this.cachedModelFiles.has(files[0])) {
        available.add(presetId);
      }
    });

    return Array.from(available);
  }

  hasLocalPreset(presetId: ModelPresetId): boolean {
    if (presetId === 'builtin') return true;
    return this.getAvailableModelPresets().includes(presetId);
  }

  loadLocalPresetIfCached(presetId: ModelPresetId, serverUrl?: string): boolean {
    if (presetId === 'builtin') {
      if (this.modelStatusState.presetId !== 'builtin' || this.modelStatusState.stage !== 'ready') {
        this.initModel({ source: 'builtin', presetId: 'builtin' });
      }
      return true;
    }
    if (this.modelStatusState.stage === 'ready' && this.modelStatusState.presetId === presetId) {
      return true;
    }
    if (!this.hasLocalPreset(presetId)) {
      return false;
    }
    this.initModel({
      source: 'preset',
      presetId,
      serverBaseUrl: normalizeServerUrl(serverUrl || ''),
    });
    return true;
  }

  subscribeCapabilityChange(fn: (presets: ModelPresetId[]) => void): () => void {
    this.capabilityListeners.add(fn);
    return () => {
      this.capabilityListeners.delete(fn);
    };
  }

  checkBrowserCache(): void {
    const w = this.ensureWorker();
    if (!w) return;
    w.postMessage({ type: 'check_cache' });
  }

  clearBrowserModelCache(): Promise<{ cachedFiles: string[]; wasmCached: boolean; totalBytes: number }> {
    const w = this.ensureWorker();
    if (!w) {
      return Promise.resolve({ cachedFiles: [], wasmCached: false, totalBytes: 0 });
    }
    return new Promise((resolve) => {
      this.cacheResolveQueue.push(resolve);
      w.postMessage({ type: 'clear_cache' });
    });
  }

  subscribeCacheStatus(
    fn: (info: { cachedFiles: string[]; wasmCached: boolean; totalBytes: number }) => void
  ): () => void {
    this.cacheListeners.add(fn);
    return () => {
      this.cacheListeners.delete(fn);
    };
  }

  private ensureWorker(): Worker | null {
    if (this.worker) return this.worker;
    if (typeof Worker === 'undefined') return null;
    this.worker = new Worker(new URL('../workers/alignment.worker.ts', import.meta.url), {
      type: 'module',
    });
    this.worker.onmessage = (ev: MessageEvent<AlignmentWorkerResponse>) => {
      const msg = ev.data;
      if (msg.type === 'cache_status') {
        this.cachedModelFiles = new Set(msg.cachedFiles);
        const info = {
          cachedFiles: msg.cachedFiles,
          wasmCached: msg.wasmCached,
          totalBytes: msg.totalBytes || 0,
        };
        for (const fn of this.cacheListeners) {
          fn(info);
        }
        this.notifyCapabilityChange();
        while (this.cacheResolveQueue.length > 0) {
          const resFn = this.cacheResolveQueue.shift();
          resFn?.(info);
        }
      } else if (msg.type === 'model_progress') {
        this.updateModelStatus({
          ...this.modelStatusState,
          stage: msg.stage,
          progress: msg.progress,
          message: msg.message,
          engine: msg.engine,
          speedBps: msg.speedBps,
        });
      } else if (msg.type === 'model_ready') {
        this.lastWorkerMeta.engine = msg.engine;
        this.updateModelStatus({
          stage: 'ready',
          progress: 100,
          message: msg.modelName,
          engine: msg.engine,
          presetId: msg.presetId,
          modelName: msg.modelName,
          cached: msg.cached,
          speedBps: undefined,
        });
        this.checkBrowserCache();
      } else if (msg.type === 'model_error') {
        this.lastWorkerMeta.engine = 'builtin';
        this.updateModelStatus({
          ...this.modelStatusState,
          stage: 'error',
          progress: 0,
          message: msg.error,
          engine: 'builtin',
          cached: false,
          speedBps: undefined,
        });
      } else if (msg.type === 'offline_progress') {
        this.offlineListeners.get(msg.jobId)?.onProgress?.(msg.progress, msg.message);
      } else if (msg.type === 'offline_result') {
        const job = this.offlineListeners.get(msg.jobId);
        if (job) {
          this.offlineListeners.delete(msg.jobId);
          job.resolve({
            lines: msg.lines,
            usedModelName: msg.usedModelName,
            engine: msg.engine,
          });
        }
      } else if (msg.type === 'live_result') {
        this.lastWorkerMeta = {
          vadActive: msg.vadActive,
          rmsDb: msg.rmsDb,
          engine: msg.engine,
        };
        if (this.followEnabled) {
          const snap = this.stateMachine.getSnapshot();
          const pos = this.song
            ? findActivePositionAtTime(this.song.lines, snap.virtualTimeSec)
            : { lineIndex: 0, charIndex: 0 };
          const activeChar =
            this.song?.lines[pos.lineIndex]?.chars[Math.max(0, pos.charIndex)];
          const searchWindowSec = activeChar?.searchWindowSec ?? 2.5;
          this.stateMachine.ingestAlignmentTick({
            matchedTimeSec: msg.matchedTimeSec,
            confidence: msg.confidence,
            positionVariance: msg.positionVariance,
            searchWindowSec,
          });
        }
      }
    };
    return this.worker;
  }

  subscribeTelemetry(fn: (t: StateMachineTelemetry) => void): () => void {
    this.telemetryListeners.add(fn);
    return () => {
      this.telemetryListeners.delete(fn);
    };
  }

  subscribeModelStatus(fn: (ev: ModelRuntimeStatus) => void): () => void {
    this.modelListeners.add(fn);
    fn(this.modelStatusState);
    return () => {
      this.modelListeners.delete(fn);
    };
  }

  setSong(song: LyricSong | null): void {
    const prevId = this.song?.id ?? null;
    this.song = song;
    if (song) {
      this.audioCtrl.setLagMs(song.playbackLagMs);
      if (song.id !== prevId) {
        this.stateMachine.reset(0);
      }
    }
  }

  getFollowEnabled(): boolean {
    return this.followEnabled;
  }

  reportAccompanimentTime(timeSec: number, playing?: boolean): void {
    this.stateMachine.syncAccompanimentTime(timeSec);
    if (typeof playing === 'boolean' && playing !== this.playing) {
      this.playing = playing;
      if (playing) {
        this.startLoop();
      } else {
        this.stopLoop();
        this.broadcastTick();
      }
    }
  }

  syncPerformanceContext(song: LyricSong | null, playing: boolean, accompanimentSec: number): void {
    const songChanged = (song?.id ?? null) !== (this.song?.id ?? null);
    this.song = song;
    if (!song) {
      if (this.playing) {
        this.playing = false;
        this.stopLoop();
      }
      return;
    }
    this.audioCtrl.setLagMs(song.playbackLagMs);
    if (songChanged) {
      this.stateMachine.reset(Math.max(0, accompanimentSec));
    } else {
      this.stateMachine.syncAccompanimentTime(Math.max(0, accompanimentSec));
    }
    if (playing !== this.playing) {
      this.playing = playing;
      if (playing) {
        this.startLoop();
      } else {
        this.stopLoop();
      }
    }
    this.broadcastTick();
  }

  bindMediaElement(el: HTMLMediaElement | null): void {
    this.mediaEl = el;
    this.audioCtrl.attachMedia(el, this.song?.playbackLagMs ?? 120);
  }

  setLagMs(lagMs: number): void {
    if (this.song) {
      this.song = { ...this.song, playbackLagMs: lagMs };
    }
    this.audioCtrl.setLagMs(lagMs);
    this.broadcastTick();
  }

  getTimeSec(): number {
    return this.stateMachine.getSnapshot().virtualTimeSec;
  }

  seekTo(timeSec: number): void {
    this.stateMachine.jumpToSec(timeSec);
    if (this.mediaEl && Number.isFinite(timeSec)) {
      try {
        this.mediaEl.currentTime = Math.max(0, timeSec);
      } catch {
        // Ignore seek error
      }
    }
    this.broadcastTick();
  }

  setPlaying(playing: boolean): void {
    this.playing = playing;
    if (playing) {
      void this.audioCtrl.resumeContext();
      if (this.mediaEl) {
        try {
          if (Math.abs(this.mediaEl.currentTime - this.getTimeSec()) > 0.25) {
            this.mediaEl.currentTime = this.getTimeSec();
          }
          void this.mediaEl.play().catch(() => {});
        } catch {
          // Ignore
        }
      }
      this.startLoop();
    } else {
      if (this.mediaEl) {
        try {
          this.mediaEl.pause();
        } catch {
          // Ignore
        }
      }
      this.stopLoop();
    }
    this.broadcastTick();
  }

  private emitMicState(): void {
    const info = {
      target: this.micTarget,
      transport: this.micTransport,
      error: this.micError,
    };
    for (const fn of this.micStateListeners) {
      try {
        fn(info);
      } catch {
        // Ignore
      }
    }
  }

  getFollowMicTarget(): UnifiedAudioTarget | null {
    return this.micTarget;
  }

  getFollowMicTransport(): StreamTransportState | 'idle' {
    return this.micTransport;
  }

  subscribeFollowMicState(
    listener: (info: {
      target: UnifiedAudioTarget | null;
      transport: StreamTransportState | 'idle';
      error: string | null;
    }) => void
  ): () => void {
    this.micStateListeners.add(listener);
    listener({
      target: this.micTarget,
      transport: this.micTransport,
      error: this.micError,
    });
    return () => {
      this.micStateListeners.delete(listener);
    };
  }

  private normalizeMicTarget(
    micSpec?: string | UnifiedAudioTarget | null
  ): UnifiedAudioTarget | null {
    if (!micSpec) return this.micTarget;
    if (typeof micSpec === 'string') {
      const trimmed = micSpec.trim();
      if (!trimmed) return this.micTarget;
      const parsed = parseCompositeDeviceKey(trimmed);
      return {
        ownerClientId: parsed.ownerClientId || syncClient.getClientId(),
        deviceId: parsed.deviceId,
      };
    }
    return micSpec;
  }

  setFollowMicTarget(target: UnifiedAudioTarget | null): void {
    this.micTarget = target;
    this.micDeviceId = target?.deviceId || '';
    saveFollowMicTarget(target);
    this.emitMicState();
    if (this.followEnabled) {
      this.stopMicCapture();
      void this.startMicCapture();
    }
  }

  async setFollowEnabled(
    enabled: boolean,
    micSpec: string | UnifiedAudioTarget | null = ''
  ): Promise<void> {
    this.followEnabled = enabled;
    const resolved = this.normalizeMicTarget(micSpec);
    if (resolved) {
      this.micTarget = resolved;
      this.micDeviceId = resolved.deviceId;
      saveFollowMicTarget(resolved);
    } else if (typeof micSpec === 'string' && micSpec.trim()) {
      this.micDeviceId = micSpec.trim();
    }
    if (enabled) {
      this.stateMachine.resumeFollow();
      await this.startMicCapture();
      this.startLiveWorkerLoop();
    } else {
      this.stateMachine.forceManualFallback();
      this.audioCtrl.setPlaybackRate(1.0);
      this.stopLiveWorkerLoop();
      this.stopMicCapture();
    }
    this.emitMicState();
    this.broadcastTick();
  }

  forceFallback(): void {
    this.stateMachine.forceManualFallback();
    this.audioCtrl.setPlaybackRate(1.0);
    this.broadcastTick();
  }

  resumeFollow(): void {
    this.stateMachine.resumeFollow();
    if (!this.followEnabled) {
      this.followEnabled = true;
      void this.startMicCapture().then(() => this.startLiveWorkerLoop());
    }
    this.broadcastTick();
  }

  initModel(params: {
    source: ModelSourceKind;
    presetId?: ModelPresetId;
    modelFileName?: string;
    serverBaseUrl?: string;
    mirrorUrl?: string;
    purpose?: ModelPurpose;
  }): void {
    const w = this.ensureWorker();
    if (!w) return;
    if (params.source === 'builtin' || params.presetId === 'builtin') {
      this.setModelPreferences({ presetId: 'builtin' });
    } else if (params.presetId) {
      this.setModelPreferences({ presetId: params.presetId });
      this.updateModelStatus({
        ...this.modelStatusState,
        stage: 'downloading',
        progress: 4,
        message: '准备加载模型...',
        presetId: params.presetId,
      });
    } else {
      this.updateModelStatus({
        ...this.modelStatusState,
        stage: 'downloading',
        progress: 4,
        message: `准备加载 ${params.modelFileName || '自定义模型'}...`,
        presetId: 'custom',
      });
    }
    w.postMessage({
      type: 'init_model',
      source: params.source,
      presetId: params.presetId,
      modelFileName: params.modelFileName,
      serverBaseUrl: params.serverBaseUrl,
      mirrorUrl: params.mirrorUrl,
      purpose: params.purpose,
    });
  }

  async ensureAndLoadPreset(presetId: ModelPresetId, serverUrl?: string): Promise<void> {
    const seq = ++this.presetLoadSeq;
    this.setModelPreferences({ presetId });
    if (presetId === 'builtin') {
      this.initModel({ source: 'builtin', presetId: 'builtin' });
      return;
    }

    const base =
      normalizeServerUrl(serverUrl || '') ||
      (typeof window !== 'undefined' && /^https?:\/\//i.test(window.location.origin)
        ? normalizeServerUrl(window.location.origin)
        : '');

    const targetEngine: AlignmentEngineKind =
      presetId === 'qwen3-aligner-q4'
        ? 'qwen3_aligner'
        : presetId === 'whisperx-wav2vec2-zh'
          ? 'whisperx_wav2vec2'
          : presetId === 'wenet-ctc-zh'
            ? 'wenet_ctc'
            : presetId === 'silero-vad-v5'
              ? 'silero_vad'
              : 'builtin';

    if (base) {
      let serverReachable = false;
      try {
        const statusResp = await fetch(`${base}/api/models/status`);
        if (seq !== this.presetLoadSeq) return;
        if (statusResp.ok) {
          serverReachable = true;
          const stData = (await statusResp.json()) as {
            ok?: boolean;
            presets?: Array<{
              id: string;
              downloaded: boolean;
              status: string;
              progress: number;
              error?: string;
            }>;
          };
          const presetInfo = stData.presets?.find((p) => p.id === presetId);
          if (presetInfo && !presetInfo.downloaded) {
            const label =
              presetId === 'qwen3-aligner-q4'
                ? 'Qwen3 实时对齐模型'
                : presetId === 'whisperx-wav2vec2-zh'
                  ? 'WhisperX 打轴模型'
                  : presetId === 'wenet-ctc-zh'
                    ? 'WeNet CTC'
                    : 'Silero VAD';
            this.updateModelStatus({
              stage: 'downloading',
              progress: Math.max(2, presetInfo.progress || 2),
              message: `从国内源下载 ${label}...`,
              engine: targetEngine,
              presetId,
              modelName: presetId,
              cached: false,
            });

            const pullResp = await fetch(`${base}/api/models/pull-preset`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ presetId }),
            });
            if (!pullResp.ok) {
              const errJson = (await pullResp.json().catch(() => ({}))) as { error?: string };
              throw new Error(`服务端拉取失败: ${errJson.error || `HTTP ${pullResp.status}`}`);
            }

            // Poll until server download finishes; abort only on 100s progress stall or 25min max
            const pollStartedAt = Date.now();
            let lastAdvanceAt = Date.now();
            let lastBytes = -1;
            let consecutiveErrors = 0;

            while (seq === this.presetLoadSeq && Date.now() - pollStartedAt < 25 * 60 * 1000) {
              await new Promise((r) => setTimeout(r, 700));
              if (seq !== this.presetLoadSeq) return;

              let checkResp: Response;
              try {
                checkResp = await fetch(`${base}/api/models/status`);
              } catch {
                consecutiveErrors += 1;
                if (consecutiveErrors >= 5) {
                  throw new Error('服务端拉取失败: 状态轮询连接中断');
                }
                continue;
              }

              if (!checkResp.ok) {
                consecutiveErrors += 1;
                if (consecutiveErrors >= 5) {
                  throw new Error(`服务端拉取失败: 状态检查 HTTP ${checkResp.status}`);
                }
                continue;
              }
              consecutiveErrors = 0;

              const checkData = (await checkResp.json()) as {
                presets?: Array<{
                  id: string;
                  downloaded: boolean;
                  status: string;
                  progress: number;
                  downloadedBytes: number;
                  totalBytes: number;
                  speedBps?: number;
                  error?: string;
                }>;
              };
              const cur = checkData.presets?.find((p) => p.id === presetId);
              if (!cur) break;
              if (cur.downloaded || cur.status === 'downloaded') {
                break;
              }
              if (cur.status === 'error') {
                throw new Error(`服务端拉取失败: ${cur.error || '镜像节点下载异常'}`);
              }

              if (cur.downloadedBytes > lastBytes) {
                lastBytes = cur.downloadedBytes;
                lastAdvanceAt = Date.now();
              } else if (Date.now() - lastAdvanceAt > 100 * 1000) {
                throw new Error('服务端拉取失败: 下载长时间无进展，请重试');
              }

              const dlMb = (cur.downloadedBytes / (1024 * 1024)).toFixed(1);
              const totMb = (cur.totalBytes / (1024 * 1024)).toFixed(1);
              this.updateModelStatus({
                stage: 'downloading',
                progress: Math.min(95, cur.progress || 5),
                message: `服务端拉取中 ${dlMb}/${totMb} MB`,
                engine: targetEngine,
                presetId,
                modelName: presetId,
                cached: false,
                speedBps: cur.speedBps,
              });
            }

            if (seq !== this.presetLoadSeq) return;
          }
        }
      } catch (err) {
        if (seq !== this.presetLoadSeq) return;
        const msg = err instanceof Error ? err.message : '服务端拉取失败';
        if (serverReachable || msg.startsWith('服务端拉取失败')) {
          this.updateModelStatus({
            stage: 'error',
            progress: 0,
            message: msg,
            engine: 'builtin',
            presetId,
            modelName: presetId,
            cached: false,
          });
          return;
        }
        // Only fall through to browser mirror fetch if the local server itself is unreachable
      }
    }

    if (seq !== this.presetLoadSeq) return;
    this.initModel({
      source: 'preset',
      presetId,
      serverBaseUrl: base,
    });
  }

  autoBootstrapModel(serverUrl?: string): void {
    if (this.bootstrapStarted) return;
    this.bootstrapStarted = true;
    this.checkBrowserCache();
    const prefs = this.getModelPreferences();
    if (!prefs.autoLoad || prefs.presetId === 'builtin') return;
    if (this.modelStatusState.stage === 'ready' && this.modelStatusState.presetId === prefs.presetId) {
      return;
    }
    void this.ensureAndLoadPreset(prefs.presetId, serverUrl);
  }

  async runOfflineAlignment(
    blob: Blob,
    song: LyricSong,
    onProgress?: (pct: number, msg?: string) => void
  ): Promise<{ lines: LyricSong['lines']; usedModelName: string; engine: AlignmentEngineKind }> {
    const w = this.ensureWorker();
    if (!w) {
      return { lines: song.lines, usedModelName: '内置包络引擎', engine: 'builtin' };
    }
    onProgress?.(4, '解码原唱人声音频...');
    const decoded = await decodeAudioTo16kMono(blob);
    const jobId = `job_${Date.now().toString(36)}`;
    return new Promise((resolve, reject) => {
      this.offlineListeners.set(jobId, { onProgress, resolve, reject });
      w.postMessage(
        {
          type: 'align_offline',
          jobId,
          pcm: decoded.pcm,
          sampleRate: decoded.sampleRate,
          lines: song.lines,
          durationSec: Math.max(song.durationSec, decoded.durationSec),
        },
        [decoded.pcm.buffer]
      );
    });
  }

  private handleExternalCommand(cmd: LyricControlCommand): void {
    if (cmd.command === 'force_fallback') {
      this.forceFallback();
    } else if (cmd.command === 'resume_follow') {
      this.resumeFollow();
    } else if (cmd.command === 'reset_clock') {
      this.seekTo(0);
    } else if (cmd.command === 'anchor_jump') {
      if (typeof cmd.targetSec === 'number') {
        this.seekTo(cmd.targetSec);
      } else if (typeof cmd.lineIndex === 'number' && this.song?.lines[cmd.lineIndex]) {
        this.seekTo(this.song.lines[cmd.lineIndex].startSec);
      }
    }
  }

  private startLoop(): void {
    if (this.rafId !== null) return;
    this.lastRafMs = performance.now();
    const step = (now: number) => {
      const dt = Math.min(0.2, Math.max(0, (now - this.lastRafMs) / 1000));
      this.lastRafMs = now;

      if (this.playing) {
        if (this.mediaEl && Number.isFinite(this.mediaEl.currentTime)) {
          this.stateMachine.syncAccompanimentTime(this.mediaEl.currentTime);
        }
        const nextT = this.stateMachine.advanceTime(dt, true);
        this.audioCtrl.setPlaybackRate(1.0);
        if (this.song && !this.mediaEl && nextT >= this.song.durationSec + 2) {
          this.setPlaying(false);
          return;
        }
      }
      this.rafId = requestAnimationFrame(step);
    };
    this.rafId = requestAnimationFrame(step);

    if (this.tickTimerId === null) {
      this.tickTimerId = window.setInterval(() => {
        this.broadcastTick();
      }, 50);
    }
  }

  private stopLoop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.tickTimerId !== null) {
      window.clearInterval(this.tickTimerId);
      this.tickTimerId = null;
    }
  }

  private attachStreamToRingBuffer(stream: MediaStream): void {
    if (this.micStream === stream && this.micAudioCtx) return;
    this.detachAudioGraph();
    this.micStream = stream;
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      this.micAudioCtx = ctx;
      const src = ctx.createMediaStreamSource(stream);
      const proc = ctx.createScriptProcessor(2048, 1, 1);
      const muteGain = ctx.createGain();
      muteGain.gain.value = 0;

      this.micSourceNode = src;
      this.micProcessor = proc;
      this.micGainNode = muteGain;

      proc.onaudioprocess = (ev) => {
        const input = ev.inputBuffer.getChannelData(0);
        const down = downsampleTo16k(input, ctx.sampleRate);
        for (let i = 0; i < down.length; i++) {
          this.ringBuffer[this.ringWritePos] = down[i];
          this.ringWritePos = (this.ringWritePos + 1) % this.ringSize;
        }
      };

      src.connect(proc);
      proc.connect(muteGain);
      muteGain.connect(ctx.destination);
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }
    } catch {
      // Ignore AudioContext init error
    }
  }

  private detachAudioGraph(): void {
    if (this.micSourceNode) {
      try {
        this.micSourceNode.disconnect();
      } catch {
        // Ignore
      }
      this.micSourceNode = null;
    }
    if (this.micProcessor) {
      try {
        this.micProcessor.disconnect();
      } catch {
        // Ignore
      }
      this.micProcessor = null;
    }
    if (this.micGainNode) {
      try {
        this.micGainNode.disconnect();
      } catch {
        // Ignore
      }
      this.micGainNode = null;
    }
    if (this.micAudioCtx) {
      void this.micAudioCtx.close().catch(() => {});
      this.micAudioCtx = null;
    }
    this.micStream = null;
  }

  private async startMicCapture(): Promise<void> {
    if (this.micUnsub) return;
    const ownerClientId = this.micTarget?.ownerClientId || syncClient.getClientId();
    const deviceId = this.micTarget?.deviceId || this.micDeviceId || 'default';
    this.micTransport = 'connecting';
    this.micError = null;
    this.emitMicState();

    this.micUnsub = distributedMediaRouter.subscribeStream(
      {
        ownerClientId,
        deviceId,
        kind: 'audioinput',
      },
      (state) => {
        this.micTransport = state.transport;
        this.micError = state.error;
        if (state.stream) {
          this.attachStreamToRingBuffer(state.stream);
        } else if (state.transport === 'error') {
          this.detachAudioGraph();
        }
        this.emitMicState();
      }
    );
  }

  private stopMicCapture(): void {
    if (this.micUnsub) {
      this.micUnsub();
      this.micUnsub = null;
    }
    this.detachAudioGraph();
    this.micTransport = 'idle';
    this.micError = null;
    this.emitMicState();
  }

  private startLiveWorkerLoop(): void {
    if (this.liveInferTimerId !== null) return;
    this.liveInferTimerId = window.setInterval(() => {
      if (!this.playing || !this.followEnabled || !this.song) return;
      const w = this.ensureWorker();
      if (!w) return;
      // Copy contiguous chronological slice from ring buffer
      const copy = new Float32Array(this.ringSize);
      const firstLen = this.ringSize - this.ringWritePos;
      copy.set(this.ringBuffer.subarray(this.ringWritePos), 0);
      copy.set(this.ringBuffer.subarray(0, this.ringWritePos), firstLen);

      const snap = this.stateMachine.getSnapshot();
      const pos = findActivePositionAtTime(this.song.lines, snap.virtualTimeSec);
      const activeChar = this.song.lines[pos.lineIndex]?.chars[Math.max(0, pos.charIndex)];
      const searchWindowSec = activeChar?.searchWindowSec ?? 2.5;

      w.postMessage(
        {
          type: 'align_live',
          pcmWindow: copy,
          sampleRate: 16000,
          expectedTimeSec: snap.virtualTimeSec,
          searchWindowSec,
          lines: this.song.lines,
        },
        [copy.buffer]
      );
    }, 65);
  }

  private stopLiveWorkerLoop(): void {
    if (this.liveInferTimerId !== null) {
      window.clearInterval(this.liveInferTimerId);
      this.liveInferTimerId = null;
    }
  }

  private broadcastTick(): void {
    const snap = this.stateMachine.getSnapshot();
    const pos = this.song
      ? findActivePositionAtTime(this.song.lines, snap.virtualTimeSec)
      : { lineIndex: -1, charIndex: -1 };

    const fullSnapshot: LyricSyncSnapshot = {
      songId: this.song?.id ?? null,
      playing: this.playing,
      mode: snap.mode,
      virtualTimeSec: snap.virtualTimeSec,
      playbackRate: snap.playbackRate,
      playbackLagMs: this.song?.playbackLagMs ?? 120,
      activeLineIndex: pos.lineIndex,
      activeCharIndex: pos.charIndex,
      confidence: snap.confidence,
      positionVariance: snap.positionVariance,
      manualLockFallback: snap.manualLockFallback,
      anchorSeq: snap.anchorSeq,
      sentAtMs: Date.now(),
    };

    publishLyricSnapshot(fullSnapshot);

    const telemetry: StateMachineTelemetry = {
      mode: snap.mode,
      playbackRate: snap.playbackRate,
      virtualTimeSec: snap.virtualTimeSec,
      confidence: snap.confidence,
      positionVariance: snap.positionVariance,
      manualLockFallback: snap.manualLockFallback,
      vadActive: this.lastWorkerMeta.vadActive,
      rmsDb: this.lastWorkerMeta.rmsDb,
      engine: this.lastWorkerMeta.engine,
    };
    for (const fn of this.telemetryListeners) {
      fn(telemetry);
    }
  }

  dispose(): void {
    this.stopLoop();
    this.stopLiveWorkerLoop();
    this.stopMicCapture();
    if (this.commandUnsub) {
      this.commandUnsub();
      this.commandUnsub = null;
    }
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}

export const sharedLyricFollowEngine = new LiveLyricFollowEngine();
