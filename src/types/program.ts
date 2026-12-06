export type ProgramType = 'video' | 'image' | 'ppt' | 'blank';

export type TransitionType = 'fade' | 'slide' | 'dissolve' | 'none';

export type FitMode = 'contain' | 'cover';

export type ProjectSnapshotTag = 'draft' | 'rehearsal' | 'live';

export type MediaAssetType = 'video' | 'image';

export type AppMode = 'director' | 'screen';

export type StandbyClockStyle = 'modern' | 'minimal' | 'dual';

export interface StandbyConfig {
  bgColor: string;
  textColor: string;
  clockStyle: StandbyClockStyle;
  showSeconds: boolean;
  showDate: boolean;
  promptText: string;
}

export interface LiveControlState {
  status: 'standby' | 'playing' | 'paused';
  projectId: string | null;
  cueIndex: number;
  cueId: string | null;
  masterVolume: number;
  muted: boolean;
  brightness: number; // 20 - 150 (%)
  fitModeOverride: 'auto' | 'contain' | 'cover';
  blackout: boolean;
  fallbackActive: boolean;
  seekTime?: number;
  seekSeq?: number;
  updatedBy: AppMode;
  updatedAt: string;
  revision: number;
}

export interface ScreenRuntimeReport {
  clientId: string;
  projectId: string | null;
  cueIndex: number;
  cueId: string | null;
  status: 'standby' | 'playing' | 'paused';
  currentSec: number;
  effectiveDuration: number;
  preloadStatus: 'idle' | 'downloading' | 'ready' | 'error';
  preloadProgress: number;
  preloadReadyCount: number;
  preloadTotalCount: number;
  preloadCurrentFile?: string;
  updatedAt: string;
}

export interface PeerInfo {
  clientId: string;
  mode: AppMode;
  label: string;
  connectedAt: string;
}

export const DEFAULT_STANDBY_CONFIG: StandbyConfig = {
  bgColor: '#0B0E14',
  textColor: '#F8FAFC',
  clockStyle: 'modern',
  showSeconds: true,
  showDate: true,
  promptText: '等待演播开始',
};

export const DEFAULT_LIVE_CONTROL_STATE: LiveControlState = {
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
  updatedAt: new Date(0).toISOString(),
  revision: 0,
};

export interface MediaAsset {
  id: string;
  name: string;
  type: MediaAssetType;
  mediaId: string;
  fileName: string;
  mimeType?: string;
  sizeBytes?: number;
  thumbnailDataUrl?: string;
  duration?: number;
  width?: number;
  height?: number;
  createdAt: string;
}

export type LayerSourceType =
  | 'video'
  | 'image'
  | 'color'
  | 'audio'
  | 'device'
  | 'stream'
  | 'text'
  | 'testpattern'
  | 'html'
  | 'lyric';

export type InputSourceType =
  | 'video'
  | 'audio'
  | 'device'
  | 'stream'
  | 'text'
  | 'testpattern'
  | 'color'
  | 'html'
  | 'lyric';

export type LyricStylePreset =
  | 'dual_line'
  | 'karaoke_center'
  | 'bottom_bar'
  | 'multi_scroll';

export interface LyricColors {
  upcoming: string;
  active: string;
  sung: string;
  bg: string;
}

export interface LyricCharNode {
  id: string;
  text: string;
  startSec: number;
  endSec: number;
  minRate: number;
  maxRate: number;
  allowSkip: boolean;
  searchWindowSec: number;
  pronunciation?: string;
  held?: boolean;
}

export interface LyricLine {
  id: string;
  startSec: number;
  endSec: number;
  sectionLabel?: string;
  allowSkip?: boolean;
  chars: LyricCharNode[];
}

export interface LyricSong {
  id: string;
  title: string;
  artist?: string;
  mediaId?: string;
  mediaName?: string;
  vocalMediaId?: string;
  vocalMediaName?: string;
  activeAudioTrack?: 'accompaniment' | 'vocal';
  durationSec: number;
  stylePreset: LyricStylePreset;
  fontSize: number;
  colors: LyricColors;
  playbackLagMs: number;
  lines: LyricLine[];
  updatedAt: string;
}

export type ModelLifecycleStage =
  | 'not_downloaded'
  | 'downloading'
  | 'cached_not_loaded'
  | 'compiling'
  | 'ready'
  | 'error';

export type AlignmentEngineKind =
  | 'builtin'
  | 'qwen3_aligner'
  | 'whisperx_wav2vec2'
  | 'silero_vad'
  | 'wenet_ctc'
  | 'custom_onnx';

export type LyricFollowMode = 'following' | 'fallback' | 'manual_fallback';

export interface LyricSyncSnapshot {
  songId: string | null;
  playing: boolean;
  mode: LyricFollowMode;
  virtualTimeSec: number;
  playbackRate: number;
  playbackLagMs: number;
  activeLineIndex: number;
  activeCharIndex: number;
  confidence: number;
  positionVariance: number;
  manualLockFallback: boolean;
  anchorSeq: number;
  sentAtMs: number;
}

export type LyricControlCommandType =
  | 'force_fallback'
  | 'resume_follow'
  | 'anchor_jump'
  | 'reset_clock';

export interface LyricControlCommand {
  command: LyricControlCommandType;
  targetSec?: number;
  lineIndex?: number;
  seq: number;
  issuedBy: AppMode;
}

export interface LyricLayerConfig {
  songId: string;
  stylePreset?: LyricStylePreset;
  fontSize?: number;
  colors?: Partial<LyricColors>;
}

export type HtmlSourceMode = 'file' | 'zip' | 'url';

export interface HtmlSourceConfig {
  mode: HtmlSourceMode;
  url?: string;
  bundleId?: string;
  entryPath?: string;
  scalePct?: number; // 25 - 200, default 100
  interactive?: boolean;
  reloadSeq?: number;
}

export interface LayerCropConfig {
  top: number; // 0 - 45 (%)
  right: number; // 0 - 45 (%)
  bottom: number; // 0 - 45 (%)
  left: number; // 0 - 45 (%)
}

export interface InputSource {
  id: string;
  name: string;
  type: InputSourceType;
  mediaId?: string;
  fileName?: string;
  mimeType?: string;
  thumbnailDataUrl?: string;
  duration?: number;
  deviceId?: string;
  deviceLabel?: string;
  streamUrl?: string;
  streamProtocol?: 'hls' | 'webrtc' | 'http';
  textContent?: string;
  textColor?: string;
  textBgColor?: string;
  textSize?: number;
  textScroll?: boolean;
  textAlignment?: 'left' | 'center' | 'right';
  testAudioTone?: boolean;
  testAudioFrequency?: number;
  htmlConfig?: HtmlSourceConfig;
  lyricConfig?: LyricLayerConfig;
  color?: string;
  volume: number; // 0 - 100
  muted: boolean;
  crop?: LayerCropConfig;
  createdAt: string;
}

export interface ProgramLayer {
  id: string;
  name: string;
  type: LayerSourceType;
  sourceId?: string;
  assetId?: string;
  mediaId?: string;
  mediaName?: string;
  thumbnailDataUrl?: string;
  // Normalized stage coordinates in percentage (0 - 100)
  x: number;
  y: number;
  width: number;
  height: number;
  opacity: number; // 0 - 100
  visible: boolean;
  locked: boolean;
  fitMode: FitMode;
  color: string;
  crop?: LayerCropConfig;
  // Signal-specific properties
  deviceConfig?: {
    deviceId?: string;
    deviceLabel?: string;
  };
  streamConfig?: {
    url: string;
    protocol: 'hls' | 'webrtc' | 'http';
  };
  textConfig?: {
    content: string;
    color: string;
    bgColor: string;
    size: number;
    scroll: boolean;
    alignment: 'left' | 'center' | 'right';
  };
  testPatternConfig?: {
    standard?: 'smpte';
    enableTone: boolean;
    frequency: number;
  };
  htmlConfig?: HtmlSourceConfig;
  lyricConfig?: LyricLayerConfig;
  // Video/audio playback properties
  naturalDuration?: number;
  startTime: number;
  endTime: number;
  loop: boolean;
  volume: number; // 0 - 100
  muted: boolean;
}

export interface GlobalDefaults {
  transitionType: TransitionType;
  transitionDuration: number;
  imageStayDuration: number;
  volume: number;
  fitMode: FitMode;
  bgColor: string;
}

export interface ProgramItem {
  id: string;
  name: string;
  type: ProgramType;
  mediaId?: string;
  mediaName?: string;
  thumbnailDataUrl?: string;
  duration: number;
  naturalDuration?: number;
  startTime: number;
  endTime: number;
  loop: boolean;
  autoNext: boolean;
  volume: number;
  muted: boolean;
  fitMode: FitMode;
  bgColor: string;
  inheritGlobalTransition: boolean;
  transitionType: TransitionType;
  transitionDuration: number;
  fallbackMediaId?: string;
  fallbackMediaName?: string;
  fallbackBgColor: string;
  notes: string;
  layers?: ProgramLayer[];
}

export interface Project {
  id: string;
  name: string;
  notes: string;
  versionTag: ProjectSnapshotTag;
  createdAt: string;
  updatedAt: string;
  defaults: GlobalDefaults;
  items: ProgramItem[];
}

export interface RehearsalLogEntry {
  id: string;
  timestamp: string;
  action: string;
  programName: string;
  elapsedSeconds?: number;
}

export const DEFAULT_GLOBAL_SETTINGS: GlobalDefaults = {
  transitionType: 'fade',
  transitionDuration: 1.0,
  imageStayDuration: 6,
  volume: 85,
  fitMode: 'contain',
  bgColor: '#000000',
};

export function createId(prefix = 'id'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function getProgramLayers(item: ProgramItem): ProgramLayer[] {
  if (item.layers && item.layers.length > 0) {
    return item.layers;
  }
  if (item.type === 'blank') {
    return [];
  }
  return [
    {
      id: `${item.id}_base`,
      name: item.name,
      type: item.type === 'video' ? 'video' : 'image',
      mediaId: item.mediaId,
      mediaName: item.mediaName,
      thumbnailDataUrl: item.thumbnailDataUrl,
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      opacity: 100,
      visible: true,
      locked: false,
      fitMode: item.fitMode,
      color: item.bgColor,
      naturalDuration: item.naturalDuration ?? item.duration,
      startTime: item.startTime,
      endTime: item.endTime,
      loop: item.loop,
      volume: item.volume,
      muted: item.muted,
    },
  ];
}

export function createDefaultCropConfig(): LayerCropConfig {
  return { top: 0, right: 0, bottom: 0, left: 0 };
}

export function createLayerFromAsset(
  asset: MediaAsset,
  defaults: GlobalDefaults,
  isFullscreen = false
): ProgramLayer {
  const dur = asset.duration ?? defaults.imageStayDuration;
  return {
    id: createId('lyr'),
    name: asset.name,
    type: asset.type,
    assetId: asset.id,
    mediaId: asset.mediaId,
    mediaName: asset.fileName,
    thumbnailDataUrl: asset.thumbnailDataUrl,
    x: isFullscreen ? 0 : 15,
    y: isFullscreen ? 0 : 15,
    width: isFullscreen ? 100 : 50,
    height: isFullscreen ? 100 : 50,
    opacity: 100,
    visible: true,
    locked: false,
    fitMode: defaults.fitMode,
    color: defaults.bgColor,
    crop: createDefaultCropConfig(),
    naturalDuration: asset.type === 'video' ? dur : undefined,
    startTime: 0,
    endTime: asset.type === 'video' ? dur : 0,
    loop: false,
    volume: defaults.volume,
    muted: false,
  };
}

export function createLayerFromInputSource(
  source: InputSource,
  defaults: GlobalDefaults,
  isFullscreen = false
): ProgramLayer {
  const isTimed = source.type === 'video' || source.type === 'audio';
  const dur = source.duration ?? (isTimed ? 10 : defaults.imageStayDuration);
  const isText = source.type === 'text';
  const isAudio = source.type === 'audio';

  const defaultBox = isFullscreen
    ? { x: 0, y: 0, width: 100, height: 100 }
    : isText
      ? { x: 8, y: 80, width: 84, height: 14 }
      : isAudio
        ? { x: 20, y: 42, width: 60, height: 12 }
        : { x: 15, y: 15, width: 50, height: 50 };

  return {
    id: createId('lyr'),
    name: source.name,
    type: source.type,
    sourceId: source.id,
    mediaId: source.mediaId,
    mediaName: source.fileName,
    thumbnailDataUrl: source.thumbnailDataUrl,
    x: defaultBox.x,
    y: defaultBox.y,
    width: defaultBox.width,
    height: defaultBox.height,
    opacity: 100,
    visible: true,
    locked: false,
    fitMode: defaults.fitMode,
    color: source.color || defaults.bgColor,
    crop: source.crop ? { ...source.crop } : createDefaultCropConfig(),
    deviceConfig:
      source.type === 'device'
        ? { deviceId: source.deviceId, deviceLabel: source.deviceLabel }
        : undefined,
    streamConfig:
      source.type === 'stream'
        ? {
            url: source.streamUrl || '',
            protocol: source.streamProtocol || 'hls',
          }
        : undefined,
    textConfig:
      source.type === 'text'
        ? {
            content: source.textContent || '导播字幕',
            color: source.textColor || '#FFFFFF',
            bgColor: source.textBgColor || 'rgba(15, 23, 42, 0.88)',
            size: source.textSize || 28,
            scroll: Boolean(source.textScroll),
            alignment: source.textAlignment || 'center',
          }
        : undefined,
    testPatternConfig:
      source.type === 'testpattern'
        ? {
            enableTone: source.testAudioTone ?? true,
            frequency: source.testAudioFrequency || 1000,
          }
        : undefined,
    htmlConfig:
      source.type === 'html' && source.htmlConfig
        ? {
            ...source.htmlConfig,
            scalePct: source.htmlConfig.scalePct ?? 100,
            interactive: source.htmlConfig.interactive ?? true,
          }
        : undefined,
    lyricConfig:
      source.type === 'lyric' && source.lyricConfig
        ? {
            ...source.lyricConfig,
          }
        : undefined,
    naturalDuration: isTimed ? dur : undefined,
    startTime: 0,
    endTime: isTimed ? dur : 0,
    loop: false,
    volume: source.volume ?? defaults.volume,
    muted: source.muted ?? false,
  };
}

export function formatTimecode(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const tenths = Math.floor((safe % 1) * 10);
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  return tenths > 0 ? `${mm}:${ss}.${tenths}` : `${mm}:${ss}`;
}

export function formatDurationCompact(seconds: number): string {
  const safe = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function getProgramTypeLabel(type: ProgramType): string {
  switch (type) {
    case 'video':
      return '视频';
    case 'image':
      return '图片';
    case 'ppt':
      return '幻灯片';
    case 'blank':
      return '空白页';
  }
}

export function getInputSourceTypeLabel(type: InputSourceType): string {
  switch (type) {
    case 'video':
      return '本地视频';
    case 'audio':
      return '本地音频';
    case 'device':
      return '相机采集';
    case 'stream':
      return '网络流';
    case 'text':
      return '图文字幕';
    case 'testpattern':
      return '校色条';
    case 'color':
      return '纯色底图';
    case 'html':
      return 'HTML网页';
    case 'lyric':
      return '歌词同步';
  }
}

export function getLayerSourceTypeLabel(type: LayerSourceType): string {
  switch (type) {
    case 'video':
      return '视频图层';
    case 'image':
      return '图片图层';
    case 'color':
      return '纯色底板';
    case 'audio':
      return '音频通道';
    case 'device':
      return '采集设备';
    case 'stream':
      return '网络流';
    case 'text':
      return '图文字幕';
    case 'testpattern':
      return '校色条';
    case 'html':
      return 'HTML网页';
    case 'lyric':
      return '歌词图层';
  }
}

export function getTransitionLabel(type: TransitionType): string {
  switch (type) {
    case 'fade':
      return '淡入淡出';
    case 'slide':
      return '水平滑动';
    case 'dissolve':
      return '交叉溶解';
    case 'none':
      return '直接切换';
  }
}

export function getSnapshotTagLabel(tag: ProjectSnapshotTag): string {
  switch (tag) {
    case 'draft':
      return '标准';
    case 'rehearsal':
      return '彩排版';
    case 'live':
      return '正式版';
  }
}
