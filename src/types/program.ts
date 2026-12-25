export type ProgramType = 'video' | 'image' | 'ppt' | 'blank';

export type TransitionType = 'fade' | 'slide' | 'dissolve' | 'none';

export type FitMode = 'contain' | 'cover';

export type ProjectSnapshotTag = 'draft' | 'rehearsal' | 'live';

export type MediaAssetType = 'video' | 'image' | 'audio' | 'song';

export type AppMode = 'director' | 'screen' | 'remote';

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

export interface NodeComputeCapability {
  clientId: string;
  label: string;
  mode: AppMode;
  modelsLoaded: string[];
  canTranscode: boolean;
  activeTasks: number;
  cpuScore?: number;
}

export interface PeerInfo {
  clientId: string;
  mode: AppMode;
  label: string;
  connectedAt: string;
  capabilities?: NodeComputeCapability;
}

export type DistributedTaskType = 'align_offline' | 'transcode_compat';

export type DistributedTaskStatus =
  | 'pending'
  | 'transferring'
  | 'running'
  | 'completed'
  | 'failed'
  | 'canceled';

export type DistributedTaskTransport = 'webrtc' | 'server_relay' | 'local';

export interface DistributedTask {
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
    song?: LyricSong;
    mediaId?: string;
    fileName?: string;
    modelPresetId?: string;
    targetFormat?: string;
  };
  result?: {
    lines?: LyricLine[];
    usedModelName?: string;
    engine?: string;
    compatStoredName?: string;
    outputUrl?: string;
  };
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
  songId?: string;
  songData?: LyricSong;
  vocalMediaId?: string;
  vocalMediaName?: string;
  accompanimentMediaId?: string;
  accompanimentMediaName?: string;
  activeAudioTrack?: 'accompaniment' | 'vocal';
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
  | 'lyric'
  | 'asset';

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
  bgTransparent?: boolean;
  textStroke?: boolean;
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
  skipAlignment?: boolean;
}

export interface LyricLine {
  id: string;
  startSec: number;
  endSec: number;
  sectionLabel?: string;
  allowSkip?: boolean;
  skipAlignment?: boolean;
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
  bgTransparent?: boolean;
  textStroke?: boolean;
  accompanimentDisabled?: boolean;
  songSnapshot?: LyricSong;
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
  assetId?: string;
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
  customTrimmed?: boolean;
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
  if (asset.type === 'song') {
    const song = asset.songData;
    const isBottomBar = song?.stylePreset === 'bottom_bar';
    const dur = asset.duration || song?.durationSec || 180;
    return {
      id: createId('lyr'),
      name: asset.name,
      type: 'lyric',
      assetId: asset.id,
      mediaId: asset.mediaId,
      mediaName: asset.fileName,
      thumbnailDataUrl: asset.thumbnailDataUrl,
      x: isFullscreen ? 0 : isBottomBar ? 6 : 8,
      y: isFullscreen ? 0 : isBottomBar ? 74 : 18,
      width: isFullscreen ? 100 : isBottomBar ? 88 : 84,
      height: isFullscreen ? 100 : isBottomBar ? 20 : 64,
      opacity: 100,
      visible: true,
      locked: false,
      fitMode: defaults.fitMode,
      color:
        song?.colors?.bgTransparent !== false
          ? 'transparent'
          : song?.colors?.bg || defaults.bgColor,
      crop: createDefaultCropConfig(),
      lyricConfig: {
        songId: asset.songId || song?.id || '',
        stylePreset: song?.stylePreset || 'dual_line',
        fontSize: song?.fontSize || 42,
        colors: song?.colors ? { ...song.colors } : undefined,
        bgTransparent: song?.colors?.bgTransparent ?? true,
        textStroke: song?.colors?.textStroke ?? true,
        songSnapshot: song ? { ...song } : undefined,
      },
      naturalDuration: dur,
      startTime: 0,
      endTime: dur,
      loop: false,
      volume: defaults.volume,
      muted: false,
    };
  }

  if (asset.type === 'audio') {
    const dur = asset.duration && asset.duration > 0 ? asset.duration : 0;
    return {
      id: createId('lyr'),
      name: asset.name,
      type: 'audio',
      assetId: asset.id,
      mediaId: asset.mediaId,
      mediaName: asset.fileName,
      thumbnailDataUrl: asset.thumbnailDataUrl,
      x: 2,
      y: 90,
      width: 32,
      height: 7,
      opacity: 100,
      visible: true,
      locked: false,
      fitMode: defaults.fitMode,
      color: defaults.bgColor,
      crop: createDefaultCropConfig(),
      naturalDuration: dur > 0 ? dur : undefined,
      startTime: 0,
      endTime: dur,
      loop: false,
      volume: defaults.volume,
      muted: false,
    };
  }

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
  let resolvedType: LayerSourceType = source.type === 'asset' ? 'video' : source.type;
  if (source.type === 'asset') {
    if (source.lyricConfig) {
      resolvedType = 'lyric';
    } else if (source.mimeType?.startsWith('audio/')) {
      resolvedType = 'audio';
    } else if (source.mimeType?.startsWith('image/')) {
      resolvedType = 'image';
    } else {
      resolvedType = 'video';
    }
  }

  const isTimed = resolvedType === 'video' || resolvedType === 'audio' || resolvedType === 'lyric';
  const dur =
    resolvedType === 'lyric'
      ? source.duration || getLyricSongDurationSec(source.lyricConfig?.songSnapshot) || 0
      : isTimed
        ? source.duration || 0
        : defaults.imageStayDuration;
  const isText = resolvedType === 'text';
  const isAudio = resolvedType === 'audio';
  const isLyric = resolvedType === 'lyric';

  const defaultBox = isFullscreen
    ? { x: 0, y: 0, width: 100, height: 100 }
    : isText
      ? { x: 8, y: 80, width: 84, height: 14 }
      : isAudio
        ? { x: 2, y: 90, width: 32, height: 7 }
        : isLyric
          ? { x: 8, y: 18, width: 84, height: 64 }
          : { x: 15, y: 15, width: 50, height: 50 };

  return {
    id: createId('lyr'),
    name: source.name,
    type: resolvedType,
    sourceId: source.id,
    assetId: source.assetId,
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
      (source.type === 'lyric' || resolvedType === 'lyric') && source.lyricConfig
        ? {
            bgTransparent: true,
            textStroke: true,
            ...source.lyricConfig,
          }
        : undefined,
      naturalDuration: isTimed && dur > 0 ? dur : undefined,
      startTime: 0,
      endTime: isTimed && dur > 0 ? dur : 0,
      loop: false,
      volume: source.volume ?? defaults.volume,
      muted: source.muted ?? false,
    };
  }

export function createAccompanimentLayerIfNeeded(params: {
  existingLayers: ProgramLayer[];
  title: string;
  mediaId?: string;
  mediaName?: string;
  durationSec?: number;
  defaults: GlobalDefaults;
  assetId?: string;
  sourceId?: string;
  volume?: number;
  muted?: boolean;
}): ProgramLayer | null {
  const { existingLayers, mediaId } = params;
  if (!mediaId) return null;
  const alreadyPresent = existingLayers.some(
    (l) => l.type === 'audio' && l.mediaId === mediaId
  );
  if (alreadyPresent) return null;
  const dur = params.durationSec && params.durationSec > 0 ? params.durationSec : 0;
  return {
    id: createId('lyr'),
    name: `${params.title} 伴奏`,
    type: 'audio',
    sourceId: params.sourceId,
    assetId: params.assetId,
    mediaId,
    mediaName: params.mediaName || `${params.title} 伴奏`,
    x: 2,
    y: 90,
    width: 32,
    height: 7,
    opacity: 100,
    visible: true,
    locked: false,
    fitMode: params.defaults.fitMode,
    color: params.defaults.bgColor,
    crop: createDefaultCropConfig(),
    naturalDuration: dur > 0 ? dur : undefined,
    startTime: 0,
    endTime: dur,
    loop: false,
    volume: params.volume ?? params.defaults.volume,
    muted: params.muted ?? false,
  };
}

export function getLyricSongDurationSec(song: LyricSong | null | undefined): number {
  if (!song) return 0;
  const lines = song.lines || [];
  const lastEnd = lines.length > 0 ? lines[lines.length - 1].endSec : 0;
  return Math.max(song.durationSec || 0, lastEnd > 0 ? Math.ceil(lastEnd + 2) : 0);
}

export function resolveLayerLyricSong(
  layer: ProgramLayer | null | undefined,
  songs: LyricSong[]
): LyricSong | null {
  if (!layer?.lyricConfig) return null;
  const sid = layer.lyricConfig.songId;
  if (sid) {
    const matched = songs.find((s) => s.id === sid);
    if (matched) return matched;
  }
  return layer.lyricConfig.songSnapshot || null;
}

export function resolveActiveCueLyricSong(
  item: ProgramItem | null | undefined,
  songs: LyricSong[]
): LyricSong | null {
  if (!item) return null;
  const layers = getProgramLayers(item);
  const lyricLayer =
    layers.find((l) => l.visible && l.type === 'lyric' && (l.lyricConfig?.songId || l.lyricConfig?.songSnapshot)) ||
    layers.find((l) => l.type === 'lyric' && (l.lyricConfig?.songId || l.lyricConfig?.songSnapshot));
  return resolveLayerLyricSong(lyricLayer, songs);
}

export function hasTimedCueDriver(item: ProgramItem | null | undefined): boolean {
  if (!item) return false;
  if (item.type === 'video') return true;
  return getProgramLayers(item).some(
    (l) => l.visible && (l.type === 'video' || l.type === 'audio' || l.type === 'lyric')
  );
}

export function resolvePrimaryTimedLayer(
  item: ProgramItem | null | undefined,
  preferredLayerId?: string | null
): ProgramLayer | null {
  if (!item) return null;
  const layers = getProgramLayers(item);
  const visibleTimed = layers.filter(
    (l) => l.visible && (l.type === 'video' || l.type === 'audio' || l.type === 'lyric')
  );
  if (visibleTimed.length === 0) return null;

  if (preferredLayerId) {
    const preferred = visibleTimed.find(
      (l) => l.id === preferredLayerId && (l.type === 'video' || l.type === 'audio')
    );
    if (preferred && !preferred.loop) return preferred;
  }

  const hasLyric = visibleTimed.some((l) => l.type === 'lyric');
  const nonLoopAudio = visibleTimed.find((l) => l.type === 'audio' && !l.loop);
  const nonLoopVideo = visibleTimed.find((l) => l.type === 'video' && !l.loop);
  const anyAudio = visibleTimed.find((l) => l.type === 'audio');
  const anyVideo = visibleTimed.find((l) => l.type === 'video');
  const anyLyric = visibleTimed.find((l) => l.type === 'lyric');

  // If lyrics are present alongside an audio track, audio governs song duration rather than a looping backdrop video
  if (hasLyric && nonLoopAudio) return nonLoopAudio;
  if (nonLoopVideo) return nonLoopVideo;
  if (nonLoopAudio) return nonLoopAudio;
  if (anyAudio) return anyAudio;
  if (anyVideo) return anyVideo;
  return anyLyric || null;
}

export function getLayerPlayEndTime(
  layer: ProgramLayer,
  naturalOverride?: number
): number {
  const start = Math.max(0, layer.startTime || 0);
  const natural =
    naturalOverride && Number.isFinite(naturalOverride) && naturalOverride > 0
      ? naturalOverride
      : layer.naturalDuration && layer.naturalDuration > 0
        ? layer.naturalDuration
        : 0;

  if (layer.customTrimmed && layer.endTime > start) {
    return natural > 0 ? Math.min(layer.endTime, natural) : layer.endTime;
  }

  // Respect explicit legacy trims where endTime was explicitly set significantly shorter than known naturalDuration
  if (
    natural > 0 &&
    layer.endTime > start &&
    layer.naturalDuration &&
    layer.naturalDuration > start + 1 &&
    layer.endTime < layer.naturalDuration - 0.5
  ) {
    return Math.min(layer.endTime, natural);
  }

  if (natural > 0) {
    return Math.max(natural, layer.endTime > start ? layer.endTime : 0);
  }
  return layer.endTime > start ? layer.endTime : 0;
}

export function getEffectiveCueDuration(
  item: ProgramItem | null | undefined,
  songs: LyricSong[] = [],
  fallbackStayDuration = 6
): number {
  if (!item) return 0;
  const layers = getProgramLayers(item);
  const hasVisibleLyric = layers.some((l) => l.visible && l.type === 'lyric');

  let bestTimedSpan = 0;
  for (const l of layers) {
    if (!l.visible) continue;
    if (l.type === 'lyric') {
      const song = resolveLayerLyricSong(l, songs);
      const songDur = getLyricSongDurationSec(song);
      const end = Math.max(
        songDur,
        l.endTime > l.startTime ? l.endTime : l.naturalDuration || 0
      );
      if (end > l.startTime) {
        bestTimedSpan = Math.max(bestTimedSpan, end - l.startTime);
      }
    } else if (l.type === 'audio' || l.type === 'video') {
      // Skip looping background video duration if there is a lyric or audio driver
      if (l.type === 'video' && l.loop && (hasVisibleLyric || layers.some((o) => o.visible && o.type === 'audio'))) {
        continue;
      }
      const end = getLayerPlayEndTime(l);
      if (end > l.startTime) {
        bestTimedSpan = Math.max(bestTimedSpan, end - l.startTime);
      }
    }
  }

  if (bestTimedSpan > 0) {
    return Math.max(1, Math.round(bestTimedSpan * 10) / 10);
  }

  if (hasVisibleLyric) {
    return Math.max(1, item.duration || fallbackStayDuration || 30);
  }

  if (item.type === 'video') {
    const end = item.endTime > item.startTime ? item.endTime : item.naturalDuration || item.duration;
    return Math.max(0.5, Math.round((end - item.startTime) * 10) / 10);
  }

  return Math.max(1, item.duration || fallbackStayDuration);
}

export function syncCueItemWithLayers(
  item: ProgramItem,
  nextLayers: ProgramLayer[],
  songs: LyricSong[] = [],
  defaults?: GlobalDefaults
): ProgramItem {
  const nextBase: ProgramItem = {
    ...item,
    layers: nextLayers,
  };
  const primary = nextLayers[0];
  if (primary?.thumbnailDataUrl && !item.thumbnailDataUrl) {
    nextBase.thumbnailDataUrl = primary.thumbnailDataUrl;
  }

  const hasTimed = hasTimedCueDriver(nextBase);
  if (item.type === 'blank' && nextLayers.length > 0) {
    const hasVisualOrTimed = nextLayers.some(
      (l) => l.type === 'video' || l.type === 'audio' || l.type === 'lyric'
    );
    nextBase.type = hasVisualOrTimed ? 'video' : 'image';
  }

  if (hasTimed) {
    const effDur = getEffectiveCueDuration(
      nextBase,
      songs,
      defaults?.imageStayDuration || item.duration || 6
    );
    const driver = resolvePrimaryTimedLayer(nextBase);
    const roundedDur = Math.max(1, Math.round(effDur * 10) / 10);
    nextBase.duration = roundedDur;
    nextBase.naturalDuration = roundedDur;
    nextBase.startTime = driver ? driver.startTime : 0;
    nextBase.endTime = driver ? Math.max(roundedDur, getLayerPlayEndTime(driver)) : roundedDur;
    if (nextBase.type === 'blank') {
      nextBase.type = 'video';
    }
  } else if (nextBase.type === 'video' && nextLayers.length > 0 && !nextLayers.some((l) => l.type === 'video' || l.type === 'audio')) {
    nextBase.type = 'image';
    nextBase.duration = defaults?.imageStayDuration || item.duration || 6;
    nextBase.naturalDuration = undefined;
    nextBase.startTime = 0;
    nextBase.endTime = 0;
  }

  return nextBase;
}

export function syncProjectsWithLyricSongs(
  projects: Project[],
  songs: LyricSong[],
  _mediaAssets?: MediaAsset[]
): Project[] {
  if (projects.length === 0 || songs.length === 0) return projects;
  const songMap = new Map(songs.map((s) => [s.id, s]));
  let anyProjectChanged = false;

  const nextProjects = projects.map((proj) => {
    let projChanged = false;
    const nextItems = proj.items.map((item) => {
      const layers = getProgramLayers(item);
      const hasBoundLyric = layers.some(
        (l) => l.type === 'lyric' && l.lyricConfig?.songId && songMap.has(l.lyricConfig.songId)
      );
      if (!hasBoundLyric) return item;

      let itemChanged = false;
      let updatedLayers = [...layers];

      for (let i = 0; i < updatedLayers.length; i++) {
        const lyr = updatedLayers[i];
        if (lyr.type !== 'lyric' || !lyr.lyricConfig?.songId) continue;
        const song = songMap.get(lyr.lyricConfig.songId);
        if (!song) continue;

        const songDur = getLyricSongDurationSec(song);
        const prevSnapshot = lyr.lyricConfig.songSnapshot;
        const snapshotStale =
          !prevSnapshot ||
          prevSnapshot.updatedAt !== song.updatedAt ||
          prevSnapshot.mediaId !== song.mediaId ||
          prevSnapshot.durationSec !== song.durationSec ||
          prevSnapshot.lines.length !== song.lines.length;

        const nextEndTime = lyr.customTrimmed
          ? lyr.endTime
          : Math.max(songDur, lyr.endTime || 0);

        if (
          snapshotStale ||
          lyr.mediaId !== song.mediaId ||
          (songDur > 0 && Math.abs((lyr.naturalDuration || 0) - songDur) > 0.5)
        ) {
          itemChanged = true;
          updatedLayers[i] = {
            ...lyr,
            name: lyr.name.startsWith('歌词 ·') ? `歌词 · ${song.title}` : lyr.name,
            mediaId: song.mediaId,
            mediaName: song.mediaName,
            naturalDuration: songDur > 0 ? songDur : lyr.naturalDuration,
            endTime: nextEndTime,
            lyricConfig: {
              ...lyr.lyricConfig,
              songSnapshot: { ...song },
            },
          };
        }

        // Sync or attach paired accompaniment track if song has audio and user didn't disable it
        if (song.mediaId && !lyr.lyricConfig.accompanimentDisabled) {
          const prevMediaId = prevSnapshot?.mediaId || lyr.mediaId;
          const existingAudioIdx = updatedLayers.findIndex(
            (a) =>
              a.type === 'audio' &&
              (a.mediaId === song.mediaId ||
                (prevMediaId && a.mediaId === prevMediaId) ||
                a.name === `${song.title} 伴奏` ||
                (prevSnapshot?.title && a.name === `${prevSnapshot.title} 伴奏`))
          );

          if (existingAudioIdx >= 0) {
            const audioLyr = updatedLayers[existingAudioIdx];
            const nextAudioEnd = audioLyr.customTrimmed
              ? audioLyr.endTime
              : Math.max(songDur, audioLyr.naturalDuration || 0);
            if (
              audioLyr.mediaId !== song.mediaId ||
              (songDur > 0 && Math.abs((audioLyr.naturalDuration || 0) - songDur) > 0.5)
            ) {
              itemChanged = true;
              updatedLayers[existingAudioIdx] = {
                ...audioLyr,
                name: `${song.title} 伴奏`,
                mediaId: song.mediaId,
                mediaName: song.mediaName || `${song.title} 伴奏`,
                naturalDuration: songDur > 0 ? songDur : audioLyr.naturalDuration,
                endTime: nextAudioEnd,
              };
            }
          } else {
            const newAccom = createAccompanimentLayerIfNeeded({
              existingLayers: updatedLayers,
              title: song.title,
              mediaId: song.mediaId,
              mediaName: song.mediaName,
              durationSec: songDur,
              defaults: proj.defaults,
            });
            if (newAccom) {
              itemChanged = true;
              updatedLayers.splice(i + 1, 0, newAccom);
            }
          }
        }
      }

      const synced = syncCueItemWithLayers(item, updatedLayers, songs, proj.defaults);
      if (
        itemChanged ||
        synced.duration !== item.duration ||
        synced.endTime !== item.endTime ||
        synced.type !== item.type
      ) {
        projChanged = true;
        return synced;
      }
      return item;
    });

    if (projChanged) {
      anyProjectChanged = true;
      return {
        ...proj,
        items: nextItems,
        updatedAt: new Date().toISOString(),
      };
    }
    return proj;
  });

  return anyProjectChanged ? nextProjects : projects;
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
    case 'asset':
      return '素材库';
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
