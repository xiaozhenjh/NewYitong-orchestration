export type ProgramType = 'video' | 'image' | 'ppt' | 'blank';

export type TransitionType = 'fade' | 'slide' | 'dissolve' | 'none';

export type FitMode = 'contain' | 'cover';

export type ProjectSnapshotTag = 'draft' | 'rehearsal' | 'live';

export type AppPage = 'projects' | 'studio' | 'import' | 'rehearsal' | 'defaults';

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
