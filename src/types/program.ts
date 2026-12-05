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

export type LayerSourceType = 'video' | 'image' | 'color';

export interface ProgramLayer {
  id: string;
  name: string;
  type: LayerSourceType;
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
  // Video playback properties for video source layers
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
    naturalDuration: asset.type === 'video' ? dur : undefined,
    startTime: 0,
    endTime: asset.type === 'video' ? dur : 0,
    loop: false,
    volume: defaults.volume,
    muted: false,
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
