export type ProgramType = 'video' | 'image' | 'ppt' | 'html' | 'blank';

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
  pptState?: PptLiveState;
}

export interface PptLiveState {
  cueId: string;
  slideIndex: number;
  stepIndex: number;
  jumpSeq: number;
  history?: number[];
  updatedBy: AppMode;
}

export interface ScreenRuntimeReport {
  clientId: string;
  label?: string;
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
  audioMuted?: boolean;
  audioOutputDeviceId?: string;
  audioOutputLabel?: string;
  pptSlideIndex?: number;
  pptTotalSlides?: number;
  pptStepIndex?: number;
  pptTotalSteps?: number;
  updatedAt: string;
}

export type UnifiedDeviceKind = 'videoinput' | 'audioinput' | 'audiooutput';

export interface TerminalDeviceInfo {
  deviceId: string;
  kind: UnifiedDeviceKind;
  label: string;
  groupId?: string;
  permissionGranted: boolean;
  isDefault?: boolean;
}

export interface TerminalDeviceSnapshot {
  clientId: string;
  label: string;
  mode: AppMode;
  devices: TerminalDeviceInfo[];
  supportsSetSinkId: boolean;
  videoPermission: 'granted' | 'prompt' | 'denied' | 'unknown';
  audioPermission: 'granted' | 'prompt' | 'denied' | 'unknown';
  updatedAt: string;
}

export interface ScreenAudioRoute {
  clientId: string;
  muted: boolean;
  outputDeviceId: string;
  outputLabel?: string;
  updatedAt: string;
}

export interface UnifiedAudioTarget {
  ownerClientId: string;
  ownerLabel?: string;
  deviceId: string;
  deviceLabel?: string;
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
  deviceSnapshot?: TerminalDeviceSnapshot;
  audioRoute?: ScreenAudioRoute;
  recordingArmed?: boolean;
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
  | 'shape'
  | 'table'
  | 'chart'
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
export type HtmlHostingMode = 'local' | 'server';
export type HtmlExitAction = 'standby' | 'next';

export interface HtmlSourceConfig {
  mode: HtmlSourceMode;
  url?: string;
  bundleId?: string;
  entryPath?: string;
  scalePct?: number; // 25 - 200, default 100
  interactive?: boolean;
  reloadSeq?: number;
  // Enhanced hosting, bridge hooks & forced exit overlay
  hostingMode?: HtmlHostingMode;
  serviceSlug?: string;
  servicePort?: number;
  enableHooks?: boolean;
  forceExitButton?: boolean;
  exitAction?: HtmlExitAction;
}

export interface HtmlServiceRecord {
  serviceId: string;
  slug: string;
  name: string;
  mode: 'file' | 'zip';
  bundleId: string;
  entryPath: string;
  port?: number;
  enableHooks: boolean;
  enabled: boolean;
  mountPath: string;
  portActive?: boolean;
  portError?: string;
  createdAt: string;
  updatedAt: string;
}

export type HtmlHostCommand =
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'standby' }
  | { type: 'nextCue' }
  | { type: 'prevCue' }
  | { type: 'goToCue'; target: number | string }
  | { type: 'seek'; seconds: number }
  | { type: 'pptNext' }
  | { type: 'pptPrev' }
  | { type: 'pptGoToSlide'; slide: number }
  | { type: 'setVolume'; volume: number }
  | { type: 'setMuted'; muted: boolean }
  | { type: 'setBrightness'; brightness: number }
  | { type: 'setBlackout'; blackout: boolean }
  | { type: 'setFallback'; active: boolean }
  | { type: 'setFitMode'; fitMode: 'auto' | 'contain' | 'cover' }
  | { type: 'exit'; action?: HtmlExitAction };

export type HtmlRemoteControlVariant = 'default' | 'primary' | 'danger' | 'success';
export type HtmlRemoteControlType =
  | 'button'
  | 'toggle'
  | 'slider'
  | 'stepper'
  | 'select'
  | 'text'
  | 'color';

export interface HtmlRemoteControlOption {
  value: string;
  label: string;
}

export interface HtmlRemoteControlButton {
  id: string;
  type?: HtmlRemoteControlType;
  label: string;
  variant?: HtmlRemoteControlVariant;
  active?: boolean;
  disabled?: boolean;
  value?: unknown;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  options?: HtmlRemoteControlOption[];
  placeholder?: string;
  submitLabel?: string;
  maxLength?: number;
  presets?: string[];
}

export interface HtmlRemoteControlsGroup {
  scopeKey: string;
  cueId?: string | null;
  layerId?: string | null;
  sourceSig?: string;
  title?: string;
  controls: HtmlRemoteControlButton[];
  updatedAt: number;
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
  deviceKind?: 'videoinput' | 'audioinput';
  ownerClientId?: string;
  ownerLabel?: string;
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

export type ShapePresetKind =
  | 'rect'
  | 'roundRect'
  | 'ellipse'
  | 'triangle'
  | 'rtTriangle'
  | 'diamond'
  | 'pentagon'
  | 'hexagon'
  | 'star5'
  | 'rightArrow'
  | 'leftArrow'
  | 'upArrow'
  | 'downArrow'
  | 'callout'
  | 'line'
  | 'custom';

export interface RichTextRun {
  text: string;
  color?: string;
  fontSize?: number; // px relative to 1280px stage width
  fontFamily?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  baseline?: number; // >0 superscript, <0 subscript
  hlinkAction?: PptHyperlinkAction;
}

export interface RichTextParagraph {
  runs: RichTextRun[];
  align?: 'left' | 'center' | 'right' | 'justify';
  bullet?: string;
  lineHeight?: number;
  spaceBefore?: number;
  spaceAfter?: number;
  level?: number;
}

export interface ShapeGradientStop {
  pos: number; // 0-100
  color: string;
  alpha?: number; // 0-1
}

export interface ShapeConfig {
  preset: ShapePresetKind;
  svgPath?: string; // normalized to viewBox 0 0 pathW pathH
  pathW?: number;
  pathH?: number;
  fillColor?: string;
  fillOpacity?: number; // 0-1
  fillGradient?: {
    type: 'linear' | 'radial';
    angleDeg: number;
    stops: ShapeGradientStop[];
  };
  strokeColor?: string;
  strokeWidth?: number; // px at 1280px stage width
  strokeDash?: 'solid' | 'dash' | 'dot';
  arrowStart?: boolean;
  arrowEnd?: boolean;
  shadow?: string;
  roundRadius?: number; // 0-50 (%)
  text?: string;
  textColor?: string;
  fontSize?: number;
  fontWeight?: 'normal' | 'bold';
  fontStyle?: 'normal' | 'italic';
  textAlign?: 'left' | 'center' | 'right';
  verticalAlign?: 'top' | 'middle' | 'bottom';
  paddingPx?: number;
  richText?: RichTextParagraph[];
}

export interface TableCellData {
  text: string;
  richText?: RichTextParagraph[];
  fillColor?: string;
  textColor?: string;
  fontSize?: number;
  bold?: boolean;
  align?: 'left' | 'center' | 'right';
  colSpan?: number;
  rowSpan?: number;
  hidden?: boolean;
  borderColor?: string;
  borderWidth?: number;
}

export interface TableConfig {
  rows: TableCellData[][];
  colWidths?: number[]; // percentage summing to 100
  rowHeights?: number[]; // percentage summing to 100
  headerRow?: boolean;
  borderColor?: string;
  borderWidth?: number;
  defaultFontSize?: number;
}

export type ChartKind = 'col' | 'bar' | 'line' | 'pie' | 'doughnut' | 'area';

export interface ChartSeries {
  name: string;
  color: string;
  values: number[];
}

export interface ChartConfig {
  kind: ChartKind;
  title?: string;
  categories: string[];
  series: ChartSeries[];
  showLegend?: boolean;
  textColor?: string;
  bgColor?: string;
}

// --- PPT-Only Animation, Hyperlink & Deck Types ---
export type PptAnimationEffect =
  | 'none'
  | 'appear'
  | 'fade'
  | 'fly_left'
  | 'fly_right'
  | 'fly_up'
  | 'fly_down'
  | 'wipe'
  | 'zoom'
  | 'pulse'
  | 'bounce'
  | 'fade_out'
  | 'fly_out';

export type PptAnimationTrigger = 'onClick' | 'withPrevious' | 'afterPrevious';

export interface PptAnimationDef {
  id: string;
  effect: PptAnimationEffect;
  trigger: PptAnimationTrigger;
  durationMs: number;
  delayMs: number;
  order: number;
  paragraphIndex?: number;
}

export type PptHyperlinkKind =
  | 'none'
  | 'slide'
  | 'next'
  | 'prev'
  | 'first'
  | 'last'
  | 'last_viewed'
  | 'end_show'
  | 'url';

export interface PptHyperlinkAction {
  kind: PptHyperlinkKind;
  targetSlideNumber?: number; // 1-based original slide number
  url?: string;
}

export interface PptLayerBehavior {
  spid?: string;
  animations?: PptAnimationDef[];
  hlinkAction?: PptHyperlinkAction;
}

export type PptTransitionType = 'none' | 'fade' | 'push' | 'wipe' | 'zoom' | 'dissolve';

export interface PptSlideTransition {
  type: PptTransitionType;
  durationMs: number;
}

export interface PptSlideData {
  id: string;
  originalSlideNumber: number; // 1-based
  title: string;
  bgColor: string;
  bgGradient?: {
    type: 'linear' | 'radial';
    angleDeg: number;
    stops: ShapeGradientStop[];
  };
  bgMediaId?: string;
  transition?: PptSlideTransition;
  notes: string;
  layers: ProgramLayer[];
  thumbnailDataUrl?: string;
}

export interface PptDeckData {
  deckGroupId: string;
  sourceFileName: string;
  widthEmu: number;
  heightEmu: number;
  aspectRatio: number; // width / height
  slides: PptSlideData[];
}

export interface PptSplitMeta {
  deckGroupId: string;
  originalSlideNumber: number; // 1-based
  totalSlides: number;
  sourceFileName: string;
  notes: string;
  bgGradient?: {
    type: 'linear' | 'radial';
    angleDeg: number;
    stops: ShapeGradientStop[];
  };
  bgMediaId?: string;
  pptTransition?: PptSlideTransition;
  aspectRatio?: number;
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
  // Universal transforms & styling (available on ALL normal & PPT cues)
  rotation?: number; // degrees
  flipH?: boolean;
  flipV?: boolean;
  borderColor?: string;
  borderWidth?: number;
  borderRadius?: number;
  borderStyle?: 'solid' | 'dashed' | 'dotted';
  shadow?: string;
  // Signal-specific properties
  deviceConfig?: {
    deviceId?: string;
    deviceLabel?: string;
    deviceKind?: 'videoinput' | 'audioinput';
    ownerClientId?: string;
    ownerLabel?: string;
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
    verticalAlign?: 'top' | 'middle' | 'bottom';
    bold?: boolean;
    italic?: boolean;
    underline?: boolean;
    fontFamily?: string;
    lineHeight?: number;
    paddingPx?: number;
    richText?: RichTextParagraph[];
  };
  shapeConfig?: ShapeConfig;
  tableConfig?: TableConfig;
  chartConfig?: ChartConfig;
  testPatternConfig?: {
    standard?: 'smpte';
    enableTone: boolean;
    frequency: number;
  };
  htmlConfig?: HtmlSourceConfig;
  lyricConfig?: LyricLayerConfig;
  // PPT-only behavior (animations & click actions; only used/edited on PPT cues)
  pptBehavior?: PptLayerBehavior;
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
  // PPT-only extensions (present strictly on type === 'ppt' cues)
  pptDeck?: PptDeckData;
  pptMeta?: PptSplitMeta;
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

export function getPptSlideCount(item: ProgramItem | null | undefined): number {
  if (!item || item.type !== 'ppt') return 0;
  if (item.pptDeck && item.pptDeck.slides.length > 0) return item.pptDeck.slides.length;
  return 1;
}

export function getPptSlideByIndex(
  item: ProgramItem | null | undefined,
  slideIndex = 0
): PptSlideData | null {
  if (!item || item.type !== 'ppt' || !item.pptDeck || item.pptDeck.slides.length === 0) {
    return null;
  }
  const safe = Math.max(0, Math.min(item.pptDeck.slides.length - 1, slideIndex));
  return item.pptDeck.slides[safe];
}

export function getActivePptSlideLayers(
  item: ProgramItem,
  slideIndex = 0
): ProgramLayer[] {
  const slide = getPptSlideByIndex(item, slideIndex);
  if (slide) return slide.layers;
  return item.layers || [];
}

export function getPptSlideNotes(
  item: ProgramItem | null | undefined,
  slideIndex = 0
): string {
  if (!item || item.type !== 'ppt') return '';
  const slide = getPptSlideByIndex(item, slideIndex);
  if (slide) return slide.notes || '';
  return item.pptMeta?.notes || item.notes || '';
}

export interface PptStepEntry {
  layerId: string;
  anim: PptAnimationDef;
}

export function buildPptStepBatches(layers: ProgramLayer[]): PptStepEntry[][] {
  const flat: PptStepEntry[] = [];
  for (const lyr of layers) {
    const anims = lyr.pptBehavior?.animations;
    if (!anims || anims.length === 0) continue;
    for (const anim of anims) {
      if (anim.effect === 'none') continue;
      flat.push({ layerId: lyr.id, anim });
    }
  }
  flat.sort((a, b) => a.anim.order - b.anim.order);
  const batches: PptStepEntry[][] = [];
  for (const entry of flat) {
    if (batches.length === 0 || entry.anim.trigger === 'onClick') {
      batches.push([entry]);
    } else {
      batches[batches.length - 1].push(entry);
    }
  }
  return batches;
}

export function compilePptStepCount(layers: ProgramLayer[]): number {
  return buildPptStepBatches(layers).length;
}

export function isPptExitEffect(effect: PptAnimationEffect): boolean {
  return effect === 'fade_out' || effect === 'fly_out';
}

export function isPptEmphasisEffect(effect: PptAnimationEffect): boolean {
  return effect === 'pulse' || effect === 'bounce';
}

export function findSplitPptCueIndex(
  items: ProgramItem[],
  deckGroupId: string,
  targetSlideNumber: number
): number {
  if (!deckGroupId) return -1;
  return items.findIndex(
    (it) =>
      it.type === 'ppt' &&
      it.pptMeta?.deckGroupId === deckGroupId &&
      it.pptMeta.originalSlideNumber === targetSlideNumber
  );
}

export function getProgramLayers(item: ProgramItem): ProgramLayer[] {
  if (item.type === 'ppt' && item.pptDeck && item.pptDeck.slides.length > 0) {
    return item.pptDeck.slides[0].layers;
  }
  if (item.layers && item.layers.length > 0) {
    return item.layers;
  }
  if (item.type === 'blank' || item.type === 'ppt' || item.type === 'html') {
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

export function createUniversalTextLayer(defaults: GlobalDefaults): ProgramLayer {
  return {
    id: createId('txt'),
    name: '文字',
    type: 'text',
    x: 20,
    y: 40,
    width: 60,
    height: 18,
    opacity: 100,
    visible: true,
    locked: false,
    fitMode: defaults.fitMode,
    color: 'transparent',
    rotation: 0,
    textConfig: {
      content: '双击输入文字',
      color: '#FFFFFF',
      bgColor: 'transparent',
      size: 42,
      scroll: false,
      alignment: 'center',
      verticalAlign: 'middle',
      bold: true,
      lineHeight: 1.25,
    },
    startTime: 0,
    endTime: 0,
    loop: false,
    volume: defaults.volume,
    muted: false,
  };
}

export function createUniversalShapeLayer(
  preset: ShapePresetKind,
  defaults: GlobalDefaults
): ProgramLayer {
  const isLine = preset === 'line';
  const labelMap: Record<ShapePresetKind, string> = {
    rect: '矩形',
    roundRect: '圆角矩形',
    ellipse: '圆形',
    triangle: '三角形',
    rtTriangle: '直角三角',
    diamond: '菱形',
    pentagon: '五边形',
    hexagon: '六边形',
    star5: '星形',
    rightArrow: '右箭头',
    leftArrow: '左箭头',
    upArrow: '上箭头',
    downArrow: '下箭头',
    callout: '标注框',
    line: '直线',
    custom: '图形',
  };
  return {
    id: createId('shp'),
    name: labelMap[preset] || '图形',
    type: 'shape',
    x: isLine ? 25 : 35,
    y: isLine ? 48 : 30,
    width: isLine ? 50 : 28,
    height: isLine ? 4 : 32,
    opacity: 100,
    visible: true,
    locked: false,
    fitMode: defaults.fitMode,
    color: 'transparent',
    rotation: 0,
    shapeConfig: {
      preset,
      fillColor: isLine ? 'transparent' : '#2563EB',
      fillOpacity: 1,
      strokeColor: '#FFFFFF',
      strokeWidth: isLine ? 4 : 2,
      strokeDash: 'solid',
      arrowEnd: isLine ? false : undefined,
      roundRadius: preset === 'roundRect' ? 12 : 0,
      text: '',
      textColor: '#FFFFFF',
      fontSize: 28,
      fontWeight: 'bold',
      textAlign: 'center',
      verticalAlign: 'middle',
    },
    startTime: 0,
    endTime: 0,
    loop: false,
    volume: defaults.volume,
    muted: false,
  };
}

export function createUniversalTableLayer(defaults: GlobalDefaults): ProgramLayer {
  return {
    id: createId('tbl'),
    name: '表格',
    type: 'table',
    x: 15,
    y: 25,
    width: 70,
    height: 45,
    opacity: 100,
    visible: true,
    locked: false,
    fitMode: defaults.fitMode,
    color: 'transparent',
    rotation: 0,
    tableConfig: {
      headerRow: true,
      borderColor: '#475569',
      borderWidth: 1,
      defaultFontSize: 20,
      colWidths: [34, 33, 33],
      rowHeights: [34, 33, 33],
      rows: [
        [
          { text: '项目', fillColor: '#1E3A8A', textColor: '#FFFFFF', bold: true, align: 'center' },
          { text: '指标', fillColor: '#1E3A8A', textColor: '#FFFFFF', bold: true, align: 'center' },
          { text: '备注', fillColor: '#1E3A8A', textColor: '#FFFFFF', bold: true, align: 'center' },
        ],
        [
          { text: '内容 A', fillColor: '#1E293B', textColor: '#F8FAFC', align: 'center' },
          { text: '100', fillColor: '#1E293B', textColor: '#F8FAFC', align: 'center' },
          { text: '正常', fillColor: '#1E293B', textColor: '#F8FAFC', align: 'center' },
        ],
        [
          { text: '内容 B', fillColor: '#0F172A', textColor: '#F8FAFC', align: 'center' },
          { text: '200', fillColor: '#0F172A', textColor: '#F8FAFC', align: 'center' },
          { text: '待确认', fillColor: '#0F172A', textColor: '#F8FAFC', align: 'center' },
        ],
      ],
    },
    startTime: 0,
    endTime: 0,
    loop: false,
    volume: defaults.volume,
    muted: false,
  };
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
    const dur = asset.duration || song?.durationSec || 180;
    return {
      id: createId('lyr'),
      name: asset.name,
      type: 'lyric',
      assetId: asset.id,
      mediaId: asset.mediaId,
      mediaName: asset.fileName,
      thumbnailDataUrl: asset.thumbnailDataUrl,
      x: isFullscreen ? 0 : 8,
      y: isFullscreen ? 0 : 18,
      width: isFullscreen ? 100 : 84,
      height: isFullscreen ? 100 : 64,
      opacity: 100,
      visible: true,
      locked: false,
      fitMode: defaults.fitMode,
      color: 'transparent',
      crop: createDefaultCropConfig(),
      lyricConfig: {
        songId: asset.songId || song?.id || '',
        stylePreset: 'multi_scroll',
        fontSize: song?.fontSize || 42,
        bgTransparent: true,
        textStroke: true,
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
        ? {
            deviceId: source.deviceId,
            deviceLabel: source.deviceLabel,
            deviceKind: source.deviceKind,
            ownerClientId: source.ownerClientId,
            ownerLabel: source.ownerLabel,
          }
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
            hostingMode: source.htmlConfig.hostingMode ?? 'local',
            enableHooks: source.htmlConfig.enableHooks ?? true,
            forceExitButton: source.htmlConfig.forceExitButton ?? false,
            exitAction: source.htmlConfig.exitAction ?? 'standby',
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
    const hasHtml = nextLayers.some((l) => l.type === 'html');
    nextBase.type = hasVisualOrTimed ? 'video' : hasHtml ? 'html' : 'image';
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
          const syncedFontSize =
            !lyr.lyricConfig.fontSize ||
            (prevSnapshot?.fontSize && lyr.lyricConfig.fontSize === prevSnapshot.fontSize)
              ? song.fontSize
              : lyr.lyricConfig.fontSize;
          updatedLayers[i] = {
            ...lyr,
            name: lyr.name.startsWith('歌词 ·') ? `歌词 · ${song.title}` : lyr.name,
            mediaId: song.mediaId,
            mediaName: song.mediaName,
            naturalDuration: songDur > 0 ? songDur : lyr.naturalDuration,
            endTime: nextEndTime,
            lyricConfig: {
              ...lyr.lyricConfig,
              fontSize: syncedFontSize,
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
    case 'html':
      return '网页';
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
    case 'shape':
      return '矢量图形';
    case 'table':
      return '表格';
    case 'chart':
      return '图表';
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

export type RecordingStatus =
  | 'awaiting_consent'
  | 'recording'
  | 'uploading'
  | 'processing'
  | 'ready'
  | 'rejected'
  | 'failed';

export type RecordingFormat = 'auto' | 'mp4' | 'webm';

export interface RecordingSession {
  id: string;
  targetClientId: string;
  targetMode: AppMode;
  targetLabel: string;
  requestedByClientId: string;
  requestedByLabel: string;
  format: RecordingFormat;
  fps: 30 | 60;
  bitrateMbps: 2.5 | 6 | 10;
  includeAudio: boolean;
  status: RecordingStatus;
  startedAt: string;
  recordingStartedAt?: string;
  stoppedAt?: string;
  durationSec: number;
  sizeBytes: number;
  mimeType: string;
  rawMimeType?: string;
  fileName: string;
  fileExt: 'mp4' | 'webm';
  fileUrl?: string;
  error?: string;
  updatedAt: string;
}

export interface RecordingCommandEvent {
  action: 'start' | 'stop' | 'cancel';
  session: RecordingSession;
}

