import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bluetooth,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Circle,
  Clock,
  EyeOff,
  FolderOpen,
  Globe,
  Minus,
  Monitor,
  Moon,
  Pause,
  Play,
  Plus,
  Search,
  ShieldAlert,
  SkipBack,
  SlidersHorizontal,
  Smartphone,
  Sun,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  AppMode,
  LiveControlState,
  LyricSong,
  LyricSyncSnapshot,
  Project,
  ScreenRuntimeReport,
  formatTimecode,
  getEffectiveCueDuration,
  getPptSlideNotes,
  getProgramTypeLabel,
  resolveActiveCueLyricSong,
} from '../types/program';
import {
  buildPptStepPatch,
  getCurrentPptCoords,
} from '../services/pptControl';
import { extractActiveHtmlRemoteControls } from '../services/htmlBridgeHost';
import { HtmlRemoteControlsDeck } from './HtmlRemoteControlsDeck';
import { ThemeMode } from '../services/projectStore';
import { findActivePositionAtTime } from '../services/lyricCodec';
import { subscribeLyricSongs, subscribeLyricSyncSnapshot } from '../services/lyricStore';
import { ConnectionStatus, syncClient } from '../services/syncClient';
import { BluetoothLinkState } from '../services/bluetoothTransport';
import { LocalRecorderSnapshot, screenRecorder } from '../services/screenRecorder';

interface RemoteControlPageProps {
  projects: Project[];
  activeProjectId: string | null;
  liveState: LiveControlState;
  screenReport: ScreenRuntimeReport | null;
  connectionStatus: ConnectionStatus;
  rttMs: number | null;
  p2pReady: boolean;
  rtcPeerCount: number;
  bluetoothState?: BluetoothLinkState;
  screenCount: number;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onSelectProjectId: (projectId: string) => void;
  onSendLivePatch: (patch: Partial<LiveControlState>) => void;
  onSwitchMode: (mode: AppMode) => void;
  onOpenConnectionModal: () => void;
}

export function RemoteControlPage({
  projects,
  activeProjectId,
  liveState,
  screenReport,
  connectionStatus,
  rttMs,
  p2pReady,
  rtcPeerCount,
  bluetoothState,
  screenCount,
  theme,
  onToggleTheme,
  onSelectProjectId,
  onSendLivePatch,
  onSwitchMode,
  onOpenConnectionModal,
}: RemoteControlPageProps) {
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [projectSheetOpen, setProjectSheetOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [pptDirSheetOpen, setPptDirSheetOpen] = useState(false);

  // Smooth local slider values while dragging
  const [draftVolume, setDraftVolume] = useState<number | null>(null);
  const [draftBrightness, setDraftBrightness] = useState<number | null>(null);
  const [lyricSongs, setLyricSongs] = useState<LyricSong[]>([]);
  const [lyricSnap, setLyricSnap] = useState<LyricSyncSnapshot | null>(null);
  const [lyricCmdSeq, setLyricCmdSeq] = useState(1);
  const [htmlSharedState, setHtmlSharedState] = useState<Record<string, unknown>>(() =>
    syncClient.getHtmlSharedState()
  );
  const [recSnap, setRecSnap] = useState<LocalRecorderSnapshot>(() =>
    screenRecorder.getSnapshot()
  );
  const sliderSendTsRef = useRef<number>(0);

  const modeMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const unsubSongs = subscribeLyricSongs(setLyricSongs);
    const unsubSnap = subscribeLyricSyncSnapshot(setLyricSnap);
    const unsubShared = syncClient.subscribeHtmlSharedState(setHtmlSharedState);
    const unsubRec = screenRecorder.subscribe(setRecSnap);
    return () => {
      unsubSongs();
      unsubSnap();
      unsubShared();
      unsubRec();
    };
  }, []);

  useEffect(() => {
    if (!modeMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (modeMenuRef.current && !modeMenuRef.current.contains(e.target as Node)) {
        setModeMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setModeMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [modeMenuOpen]);

  const activeProject =
    projects.find((p) => p.id === (liveState.projectId || activeProjectId)) ||
    projects[0] ||
    null;

  const items = activeProject?.items || [];
  const safeCueIndex =
    items.length > 0 ? Math.max(0, Math.min(items.length - 1, liveState.cueIndex)) : 0;
  const currentItem = items[safeCueIndex] || null;

  const isStandby = liveState.status === 'standby' || !activeProject || !currentItem;
  const isPlaying = !isStandby && liveState.status === 'playing' && !liveState.blackout;

  const effectiveDuration =
    screenReport &&
    screenReport.projectId === activeProject?.id &&
    screenReport.cueIndex === safeCueIndex &&
    screenReport.effectiveDuration > 0
      ? screenReport.effectiveDuration
      : currentItem
        ? getEffectiveCueDuration(
            currentItem,
            lyricSongs,
            activeProject?.defaults.imageStayDuration || 6
          )
        : 0;

  const currentSec =
    screenReport &&
    screenReport.projectId === activeProject?.id &&
    screenReport.cueIndex === safeCueIndex
      ? Math.min(effectiveDuration, Math.max(0, screenReport.currentSec))
      : 0;

  const progressPct =
    !isStandby && effectiveDuration > 0
      ? Math.min(100, Math.max(0, (currentSec / effectiveDuration) * 100))
      : 0;

  const volumeValue = draftVolume !== null ? draftVolume : liveState.masterVolume;
  const brightnessValue = draftBrightness !== null ? draftBrightness : liveState.brightness;

  const statusText = liveState.blackout
    ? '黑屏'
    : liveState.fallbackActive
      ? '备用'
      : isStandby
        ? '待机'
        : isPlaying
          ? '放映中'
          : '已暂停';

  const jumpToCue = (idx: number) => {
    const target = items[idx];
    if (!target || !activeProject) return;
    onSendLivePatch({
      status: 'playing',
      projectId: activeProject.id,
      cueIndex: idx,
      cueId: target.id,
      blackout: false,
      fallbackActive: false,
    });
  };

  const togglePlayPause = () => {
    if (!activeProject || items.length === 0) return;
    if (isPlaying) {
      onSendLivePatch({ status: 'paused' });
    } else {
      onSendLivePatch({
        status: 'playing',
        projectId: activeProject.id,
        cueIndex: safeCueIndex,
        cueId: currentItem?.id || null,
        blackout: false,
      });
    }
  };

  const handleVolumeChange = (nextVal: number, immediate = false) => {
    const clamped = Math.max(0, Math.min(100, Math.round(nextVal)));
    setDraftVolume(immediate ? null : clamped);
    const now = performance.now();
    if (immediate || now - sliderSendTsRef.current >= 70) {
      sliderSendTsRef.current = now;
      onSendLivePatch({
        masterVolume: clamped,
        ...(clamped > 0 && liveState.muted ? { muted: false } : {}),
      });
    }
  };

  const handleBrightnessChange = (nextVal: number, immediate = false) => {
    const clamped = Math.max(20, Math.min(150, Math.round(nextVal)));
    setDraftBrightness(immediate ? null : clamped);
    const now = performance.now();
    if (immediate || now - sliderSendTsRef.current >= 70) {
      sliderSendTsRef.current = now;
      onSendLivePatch({ brightness: clamped });
    }
  };

  const filteredItems = items
    .map((item, idx) => ({ item, idx }))
    .filter(({ item }) =>
      !searchQuery.trim()
        ? true
        : item.name.toLowerCase().includes(searchQuery.trim().toLowerCase())
    );

  const activeLyricSong = resolveActiveCueLyricSong(isStandby ? null : currentItem, lyricSongs);
  const lyricDisplayTimeSec =
    activeLyricSong &&
    lyricSnap &&
    lyricSnap.songId === activeLyricSong.id &&
    lyricSnap.mode === 'following'
      ? lyricSnap.virtualTimeSec
      : currentSec;
  const activeLyricPos = activeLyricSong
    ? findActivePositionAtTime(activeLyricSong.lines, lyricDisplayTimeSec)
    : { lineIndex: -1, charIndex: -1 };
  const getLineText = (line?: LyricSong['lines'][number]) =>
    line ? line.chars.map((c) => c.text).join('') : '';
  const currentLyricLine =
    activeLyricSong && activeLyricPos.lineIndex >= 0
      ? getLineText(activeLyricSong.lines[activeLyricPos.lineIndex])
      : getLineText(activeLyricSong?.lines[0]);
  const nextLyricLine =
    activeLyricSong && activeLyricPos.lineIndex >= 0
      ? getLineText(activeLyricSong.lines[activeLyricPos.lineIndex + 1])
      : getLineText(activeLyricSong?.lines[1]);
  const sectionAnchors = activeLyricSong
    ? activeLyricSong.lines
        .map((line, index) => ({ line, index }))
        .filter((x) => Boolean(x.line.sectionLabel))
    : [];

  const issueLyricCommand = (
    command: 'force_fallback' | 'resume_follow' | 'anchor_jump' | 'reset_clock',
    extra?: { targetSec?: number; lineIndex?: number }
  ) => {
    const seq = lyricCmdSeq + 1;
    setLyricCmdSeq(seq);
    syncClient.sendLyricCommand({
      command,
      targetSec: extra?.targetSec,
      lineIndex: extra?.lineIndex,
      seq,
      issuedBy: 'remote',
    });
    if (command === 'reset_clock') {
      onSendLivePatch({ seekTime: 0, seekSeq: Date.now() });
    } else if (command === 'anchor_jump' && typeof extra?.targetSec === 'number') {
      onSendLivePatch({ seekTime: extra.targetSec, seekSeq: Date.now() });
    }
  };

  const htmlControlGroups = useMemo(
    () => extractActiveHtmlRemoteControls(htmlSharedState, isStandby ? null : currentItem, isStandby),
    [htmlSharedState, isStandby, currentItem]
  );

  return (
    <div className="min-h-[100dvh] w-full flex flex-col bg-[#F1F5F9] dark:bg-[#0F1216] text-[#0F172A] dark:text-[#F3F4F6] select-none">
      {/* Compact Sticky Top Bar */}
      <header className="sticky top-0 z-30 h-12 px-3 sm:px-5 bg-[#FFFFFF]/95 dark:bg-[#181C22]/95 backdrop-blur-md border-b border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-between gap-2 shrink-0">
        <button
          type="button"
          onClick={() => setProjectSheetOpen(true)}
          className="min-h-[40px] px-2 -ml-1 rounded-lg flex items-center gap-1.5 text-left min-w-0 hover:bg-[#F1F5F9] dark:hover:bg-[#222832] cursor-pointer"
        >
          <FolderOpen className="w-4 h-4 text-[#2563EB] shrink-0" />
          <span className="text-sm font-semibold truncate">
            {activeProject ? activeProject.name : '选择方案'}
          </span>
          <ChevronDown className="w-3.5 h-3.5 text-[#64748B] dark:text-[#94A3B8] shrink-0" />
        </button>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onOpenConnectionModal}
            className="h-9 px-2.5 rounded-lg border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {bluetoothState?.status === 'connected' && connectionStatus !== 'connected' ? (
              <Bluetooth className="w-3.5 h-3.5 text-[#2563EB] shrink-0" />
            ) : (
              <Globe
                className={`w-3.5 h-3.5 shrink-0 ${
                  connectionStatus === 'connected'
                    ? p2pReady
                      ? 'text-[#16A34A]'
                      : 'text-[#2563EB]'
                    : 'text-[#DC2626]'
                }`}
              />
            )}
            <span className="font-mono-tabular">
              {connectionStatus === 'connected'
                ? p2pReady
                  ? `P2P·${rtcPeerCount}`
                  : `${rttMs ?? 1}ms`
                : bluetoothState?.status === 'connected'
                  ? bluetoothState.rttMs !== null
                    ? `BT·${bluetoothState.rttMs}ms`
                    : '蓝牙'
                  : connectionStatus === 'connecting'
                    ? '连接中'
                    : '离线'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (recSnap.isRecording) {
                screenRecorder.stopCurrentRecording();
              } else if (recSnap.isArmed) {
                screenRecorder.disarmCapture();
              } else {
                void screenRecorder.armCapture(true);
              }
            }}
            className={`h-9 px-2.5 rounded-lg border text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer ${
              recSnap.isRecording
                ? 'border-[#DC2626] bg-[#DC2626] text-white'
                : recSnap.isArmed
                  ? 'border-[#16A34A] bg-[#16A34A] text-white'
                  : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832]'
            }`}
          >
            <Circle
              className={`w-3 h-3 shrink-0 ${
                recSnap.isRecording || recSnap.isArmed ? 'fill-current' : 'text-[#DC2626]'
              }`}
            />
            <span className={recSnap.isRecording ? 'font-mono-tabular' : ''}>
              {recSnap.isRecording
                ? formatTimecode(recSnap.elapsedSec)
                : recSnap.isArmed
                  ? '已授权'
                  : '录屏'}
            </span>
          </button>

          <div ref={modeMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setModeMenuOpen((v) => !v)}
              className="h-9 px-2.5 rounded-lg border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Smartphone className="w-3.5 h-3.5 text-[#2563EB] shrink-0" />
              <span>模式</span>
              <ChevronDown className="w-3 h-3 text-[#64748B] shrink-0" />
            </button>

            {modeMenuOpen && (
              <div className="absolute right-0 top-full mt-1.5 w-36 bg-[#FFFFFF] dark:bg-[#1F242D] border border-[#E2E8F0] dark:border-[#2D3542] rounded-xl shadow-lg py-1 z-50">
                <button
                  type="button"
                  onClick={() => {
                    setModeMenuOpen(false);
                    onSwitchMode('director');
                  }}
                  className="w-full h-10 px-3 text-xs text-left flex items-center justify-between gap-2 hover:bg-[#EFF6FF] dark:hover:bg-[#2563EB] hover:text-[#2563EB] dark:hover:text-white whitespace-nowrap cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
                    <span>导播模式</span>
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setModeMenuOpen(false);
                    onSwitchMode('screen');
                  }}
                  className="w-full h-10 px-3 text-xs text-left flex items-center justify-between gap-2 hover:bg-[#EFF6FF] dark:hover:bg-[#2563EB] hover:text-[#2563EB] dark:hover:text-white whitespace-nowrap cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    <Monitor className="w-3.5 h-3.5 shrink-0" />
                    <span>大屏幕模式</span>
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setModeMenuOpen(false);
                    onSwitchMode('remote');
                  }}
                  className="w-full h-10 px-3 text-xs text-left font-medium flex items-center justify-between gap-2 bg-[#EFF6FF] dark:bg-[#2563EB]/20 text-[#2563EB] whitespace-nowrap cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    <Smartphone className="w-3.5 h-3.5 shrink-0" />
                    <span>遥控器模式</span>
                  </span>
                  <Check className="w-3.5 h-3.5 shrink-0" />
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={theme === 'dark' ? '浅色' : '深色'}
            className="w-9 h-9 rounded-lg border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] flex items-center justify-center shrink-0 cursor-pointer"
          >
            {theme === 'dark' ? (
              <Sun className="w-4 h-4" />
            ) : (
              <Moon className="w-4 h-4" />
            )}
          </button>
        </div>
      </header>

      {/* Main Responsive Content */}
      <main className="flex-1 w-full max-w-6xl mx-auto p-3 sm:p-5 lg:grid lg:grid-cols-12 lg:gap-5 flex flex-col gap-3">
        {/* Left / Top Control Deck */}
        <div className="lg:col-span-5 flex flex-col gap-3">
          {/* Now Playing Status Block */}
          <section className="rounded-xl bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span
                className={`font-semibold whitespace-nowrap ${
                  liveState.blackout || liveState.fallbackActive
                    ? 'text-[#DC2626]'
                    : isPlaying
                      ? 'text-[#16A34A]'
                      : isStandby
                        ? 'text-[#64748B] dark:text-[#94A3B8]'
                        : 'text-[#2563EB]'
                }`}
              >
                {statusText}
              </span>
              <span className="font-mono-tabular text-[#64748B] dark:text-[#94A3B8] whitespace-nowrap">
                {screenCount > 0 ? `大屏 ${screenCount}` : '无大屏'} ·{' '}
                {isStandby
                  ? '00:00 / 00:00'
                  : `${formatTimecode(currentSec)} / ${formatTimecode(effectiveDuration)}`}
              </span>
            </div>

            <div className="text-base sm:text-lg font-semibold truncate text-[#0F172A] dark:text-[#F3F4F6]">
              {isStandby
                ? '待机画面'
                : `${String(safeCueIndex + 1).padStart(2, '0')} · ${currentItem?.name || ''}`}
            </div>

            <div className="w-full h-1.5 bg-[#E2E8F0] dark:bg-[#2D3542] rounded-xs overflow-hidden">
              <div
                className="h-full bg-[#2563EB] transition-all duration-200"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </section>

          {/* Primary Transport & Quick Switch */}
          <section className="rounded-xl bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] p-3 space-y-2.5">
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                disabled={!activeProject || safeCueIndex <= 0}
                onClick={() => jumpToCue(Math.max(0, safeCueIndex - 1))}
                className="min-h-[48px] px-2 rounded-xl border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] active:scale-[0.98] disabled:opacity-40 text-sm font-medium flex items-center justify-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4 shrink-0" />
                <span>上一条</span>
              </button>

              <button
                type="button"
                disabled={!activeProject || items.length === 0}
                onClick={togglePlayPause}
                className="min-h-[48px] px-2 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] active:scale-[0.98] disabled:opacity-40 text-white text-sm font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {isPlaying ? (
                  <Pause className="w-4 h-4 shrink-0" />
                ) : (
                  <Play className="w-4 h-4 shrink-0" />
                )}
                <span>{isPlaying ? '暂停' : '放映'}</span>
              </button>

              <button
                type="button"
                disabled={!activeProject || safeCueIndex >= items.length - 1}
                onClick={() => jumpToCue(Math.min(items.length - 1, safeCueIndex + 1))}
                className="min-h-[48px] px-2 rounded-xl border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] active:scale-[0.98] disabled:opacity-40 text-sm font-medium flex items-center justify-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span>下一条</span>
                <ChevronRight className="w-4 h-4 shrink-0" />
              </button>
            </div>

            <div className="grid grid-cols-4 gap-2">
              <button
                type="button"
                disabled={!activeProject || items.length === 0}
                onClick={() => jumpToCue(0)}
                className="min-h-[44px] px-1.5 rounded-lg border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] active:scale-[0.98] disabled:opacity-40 text-xs font-medium flex items-center justify-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <SkipBack className="w-3.5 h-3.5 shrink-0" />
                <span>首条</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  onSendLivePatch({
                    status: 'standby',
                    blackout: false,
                    fallbackActive: false,
                  })
                }
                className={`min-h-[44px] px-1.5 rounded-lg border active:scale-[0.98] text-xs font-medium flex items-center justify-center gap-1 whitespace-nowrap shrink-0 cursor-pointer ${
                  isStandby && !liveState.blackout
                    ? 'bg-[#2563EB] border-[#2563EB] text-white'
                    : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832]'
                }`}
              >
                <Clock className="w-3.5 h-3.5 shrink-0" />
                <span>待机</span>
              </button>

              <button
                type="button"
                onClick={() => onSendLivePatch({ blackout: !liveState.blackout })}
                className={`min-h-[44px] px-1.5 rounded-lg border active:scale-[0.98] text-xs font-medium flex items-center justify-center gap-1 whitespace-nowrap shrink-0 cursor-pointer ${
                  liveState.blackout
                    ? 'bg-[#DC2626] border-[#DC2626] text-white'
                    : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832]'
                }`}
              >
                <EyeOff className="w-3.5 h-3.5 shrink-0" />
                <span>黑屏</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  onSendLivePatch({ fallbackActive: !liveState.fallbackActive })
                }
                className={`min-h-[44px] px-1.5 rounded-lg border active:scale-[0.98] text-xs font-medium flex items-center justify-center gap-1 whitespace-nowrap shrink-0 cursor-pointer ${
                  liveState.fallbackActive
                    ? 'bg-[#D97706] border-[#D97706] text-white'
                    : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832]'
                }`}
              >
                <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                <span>备用</span>
              </button>
            </div>
          </section>

          {/* PPT-ONLY Mobile Presenter Remote Deck */}
          {!isStandby && currentItem?.type === 'ppt' && (() => {
            const pptCoords = getCurrentPptCoords(currentItem, liveState);
            const notes = getPptSlideNotes(currentItem, pptCoords.slideIndex);
            return (
              <section className="rounded-xl bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-mono-tabular font-semibold text-[#0F172A] dark:text-[#F3F4F6]">
                    PPT {pptCoords.slideIndex + 1}/{pptCoords.totalSlides}
                    {pptCoords.totalSteps > 0 ? ` · 步 ${pptCoords.stepIndex}/${pptCoords.totalSteps}` : ''}
                  </span>
                  {pptCoords.isDeck && currentItem.pptDeck && (
                    <button
                      type="button"
                      onClick={() => setPptDirSheetOpen(true)}
                      className="h-7 px-2.5 rounded-lg border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium whitespace-nowrap cursor-pointer"
                    >
                      目录跳转
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const patch = buildPptStepPatch({
                        items,
                        cueIndex: safeCueIndex,
                        liveState,
                        direction: 'prev',
                        updatedBy: 'remote',
                      });
                      if (patch) onSendLivePatch(patch);
                    }}
                    className="min-h-[48px] px-2 rounded-xl border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] active:scale-[0.98] text-sm font-medium flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer"
                  >
                    <ChevronLeft className="w-4 h-4 shrink-0" />
                    <span>上一步</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const patch = buildPptStepPatch({
                        items,
                        cueIndex: safeCueIndex,
                        liveState,
                        direction: 'next',
                        updatedBy: 'remote',
                      });
                      if (patch) onSendLivePatch(patch);
                    }}
                    className="min-h-[48px] px-2 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] active:scale-[0.98] text-white text-sm font-semibold flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer"
                  >
                    <span>下一步</span>
                    <ChevronRight className="w-4 h-4 shrink-0" />
                  </button>
                </div>

                {notes && (
                  <div className="pt-2 border-t border-[#E2E8F0] dark:border-[#2D3542] text-xs text-[#475569] dark:text-[#CBD5E1] whitespace-pre-wrap max-h-32 overflow-y-auto leading-relaxed">
                    {notes}
                  </div>
                )}

                {pptDirSheetOpen && pptCoords.isDeck && currentItem.pptDeck && (
                  <div
                    className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55"
                    onMouseDown={(e) => {
                      if (e.target === e.currentTarget) setPptDirSheetOpen(false);
                    }}
                  >
                    <div className="w-full sm:max-w-lg max-h-[70vh] flex flex-col bg-[#FFFFFF] dark:bg-[#181C22] border-t sm:border border-[#E2E8F0] dark:border-[#2D3542] rounded-t-xl sm:rounded-lg overflow-hidden">
                      <div className="h-12 px-4 border-b border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-between">
                        <span className="text-sm font-semibold">目录跳转</span>
                        <button
                          type="button"
                          onClick={() => setPptDirSheetOpen(false)}
                          className="w-8 h-8 rounded flex items-center justify-center cursor-pointer"
                          aria-label="关闭"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                      <div className="p-3 overflow-y-auto grid grid-cols-3 gap-2">
                        {currentItem.pptDeck.slides.map((s, idx) => (
                          <button
                            key={s.id}
                            type="button"
                            onClick={() => {
                              onSendLivePatch({
                                pptState: {
                                  cueId: currentItem.id,
                                  slideIndex: idx,
                                  stepIndex: 0,
                                  jumpSeq: (liveState.pptState?.jumpSeq || 0) + 1,
                                  history: [
                                    ...(liveState.pptState?.history || []).slice(-19),
                                    pptCoords.slideIndex,
                                  ],
                                  updatedBy: 'remote',
                                },
                              });
                              setPptDirSheetOpen(false);
                            }}
                            className={`rounded border overflow-hidden cursor-pointer ${
                              idx === pptCoords.slideIndex
                                ? 'border-[#2563EB] ring-1 ring-[#2563EB]'
                                : 'border-[#E2E8F0] dark:border-[#2D3542]'
                            }`}
                          >
                            <div className="aspect-video bg-[#0A0C10]">
                              {s.thumbnailDataUrl ? (
                                <img
                                  src={s.thumbnailDataUrl}
                                  alt={s.title}
                                  className="w-full h-full object-contain"
                                />
                              ) : (
                                <div className="w-full h-full flex items-center justify-center text-xs font-mono-tabular text-[#64748B]">
                                  {idx + 1}
                                </div>
                              )}
                            </div>
                            <div className="px-1 py-1 text-[11px] font-mono-tabular text-center truncate">
                              {idx + 1}
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </section>
            );
          })()}

          {/* Volume & Brightness Sliders */}
          <section className="rounded-xl bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] p-4 space-y-4">
            {/* Master Volume */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  {liveState.muted ? (
                    <VolumeX className="w-4 h-4 text-[#DC2626] shrink-0" />
                  ) : (
                    <Volume2 className="w-4 h-4 text-[#2563EB] shrink-0" />
                  )}
                  <span className="text-xs font-medium">音量</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-mono-tabular font-semibold w-10 text-right">
                    {liveState.muted ? '静音' : `${volumeValue}%`}
                  </span>
                  <button
                    type="button"
                    onClick={() => onSendLivePatch({ muted: !liveState.muted })}
                    className={`h-8 px-2.5 rounded-lg border text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                      liveState.muted
                        ? 'bg-[#DC2626] border-[#DC2626] text-white'
                        : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832]'
                    }`}
                  >
                    {liveState.muted ? '取消静音' : '静音'}
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  aria-label="减小音量"
                  onClick={() => handleVolumeChange(volumeValue - 5, true)}
                  className="w-11 h-11 rounded-lg border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] flex items-center justify-center shrink-0 active:scale-95 cursor-pointer"
                >
                  <Minus className="w-4 h-4" />
                </button>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={volumeValue}
                  onChange={(e) => handleVolumeChange(Number(e.target.value), false)}
                  onMouseUp={(e) =>
                    handleVolumeChange(Number((e.target as HTMLInputElement).value), true)
                  }
                  onTouchEnd={(e) =>
                    handleVolumeChange(Number((e.target as HTMLInputElement).value), true)
                  }
                  className="flex-1 h-11 accent-[#2563EB] cursor-pointer"
                />
                <button
                  type="button"
                  aria-label="增大音量"
                  onClick={() => handleVolumeChange(volumeValue + 5, true)}
                  className="w-11 h-11 rounded-lg border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] flex items-center justify-center shrink-0 active:scale-95 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Screen Brightness */}
            <div className="space-y-1.5 pt-2 border-t border-[#E2E8F0] dark:border-[#2D3542]">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Sun className="w-4 h-4 text-[#2563EB] shrink-0" />
                  <span className="text-xs font-medium">亮度</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-mono-tabular font-semibold w-10 text-right">
                    {brightnessValue}%
                  </span>
                  <button
                    type="button"
                    onClick={() => handleBrightnessChange(100, true)}
                    className="h-8 px-2.5 rounded-lg border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    还原
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  aria-label="降低亮度"
                  onClick={() => handleBrightnessChange(brightnessValue - 5, true)}
                  className="w-11 h-11 rounded-lg border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] flex items-center justify-center shrink-0 active:scale-95 cursor-pointer"
                >
                  <Minus className="w-4 h-4" />
                </button>
                <input
                  type="range"
                  min={20}
                  max={150}
                  step={5}
                  value={brightnessValue}
                  onChange={(e) => handleBrightnessChange(Number(e.target.value), false)}
                  onMouseUp={(e) =>
                    handleBrightnessChange(Number((e.target as HTMLInputElement).value), true)
                  }
                  onTouchEnd={(e) =>
                    handleBrightnessChange(Number((e.target as HTMLInputElement).value), true)
                  }
                  className="flex-1 h-11 accent-[#2563EB] cursor-pointer"
                />
                <button
                  type="button"
                  aria-label="提高亮度"
                  onClick={() => handleBrightnessChange(brightnessValue + 5, true)}
                  className="w-11 h-11 rounded-lg border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] flex items-center justify-center shrink-0 active:scale-95 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                </button>
              </div>
            </div>
          </section>

          {activeLyricSong && (
            <section className="rounded-xl bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] p-4 space-y-3">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-[#0F172A] dark:text-[#F3F4F6] truncate">
                  {activeLyricSong.title}
                </span>
                <span className="font-mono-tabular text-[#64748B] dark:text-[#94A3B8] whitespace-nowrap shrink-0">
                  {lyricSnap?.songId === activeLyricSong.id && lyricSnap?.mode === 'following'
                    ? '跟随中'
                    : lyricSnap?.songId === activeLyricSong.id &&
                        lyricSnap?.mode === 'manual_fallback'
                      ? '锁定原速'
                      : '原速'}
                </span>
              </div>

              {(currentLyricLine || nextLyricLine) && (
                <div className="rounded-lg bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] px-3 py-2 space-y-1">
                  {currentLyricLine && (
                    <div className="text-sm font-medium text-[#0F172A] dark:text-[#F3F4F6] truncate">
                      {currentLyricLine}
                    </div>
                  )}
                  {nextLyricLine && (
                    <div className="text-xs text-[#64748B] dark:text-[#94A3B8] truncate">
                      {nextLyricLine}
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => issueLyricCommand('force_fallback')}
                  className="min-h-[44px] px-2 rounded-lg bg-[#DC2626] hover:bg-[#B91C1C] text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                >
                  强制回退
                </button>
                <button
                  type="button"
                  onClick={() => issueLyricCommand('resume_follow')}
                  className="min-h-[44px] px-2 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                >
                  恢复跟随
                </button>
                <button
                  type="button"
                  onClick={() => issueLyricCommand('reset_clock')}
                  className="min-h-[44px] px-2 rounded-lg border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                >
                  重置时钟
                </button>
              </div>

              {sectionAnchors.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {sectionAnchors.map(({ line, index }) => (
                    <button
                      key={line.id}
                      type="button"
                      onClick={() =>
                        issueLyricCommand('anchor_jump', {
                          targetSec: line.startSec,
                          lineIndex: index,
                        })
                      }
                      className="min-h-[44px] px-3 rounded-lg border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {line.sectionLabel}
                    </button>
                  ))}
                </div>
              )}
            </section>
          )}

          <HtmlRemoteControlsDeck groups={htmlControlGroups} issuedBy="remote" variant="card" />
        </div>

        {/* Right / Bottom Cue Jump List */}
        <section className="lg:col-span-7 rounded-xl bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] flex flex-col overflow-hidden lg:max-h-[calc(100dvh-5.5rem)]">
          <div className="h-12 px-4 border-b border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-sm font-semibold whitespace-nowrap">节目单</span>
              <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] whitespace-nowrap">
                {items.length} 条
              </span>
            </div>

            {items.length > 6 && (
              <button
                type="button"
                onClick={() => {
                  setSearchOpen((v) => !v);
                  setSearchQuery('');
                }}
                aria-label="查找节目"
                className="w-9 h-9 rounded-lg flex items-center justify-center text-[#64748B] hover:bg-[#F1F5F9] dark:hover:bg-[#222832] cursor-pointer"
              >
                {searchOpen ? <X className="w-4 h-4" /> : <Search className="w-4 h-4" />}
              </button>
            )}
          </div>

          {searchOpen && (
            <div className="px-3 py-2 border-b border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#111418]">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="输入节目名称"
                className="w-full h-9 px-3 rounded-lg bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] text-xs focus:outline-none focus:border-[#2563EB]"
              />
            </div>
          )}

          <div className="flex-1 overflow-y-auto divide-y divide-[#E2E8F0] dark:divide-[#2D3542]">
            {!activeProject ? (
              <div className="py-12 px-4 text-center text-xs text-[#64748B] dark:text-[#94A3B8]">
                暂无可用方案
              </div>
            ) : filteredItems.length === 0 ? (
              <div className="py-12 px-4 text-center text-xs text-[#64748B] dark:text-[#94A3B8]">
                无匹配节目
              </div>
            ) : (
              filteredItems.map(({ item, idx }) => {
                const isActive = !isStandby && idx === safeCueIndex;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => jumpToCue(idx)}
                    className={`w-full min-h-[52px] px-4 py-2.5 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                      isActive
                        ? 'bg-[#EFF6FF] dark:bg-[#1E293B]'
                        : 'hover:bg-[#F8FAFC] dark:hover:bg-[#222832] active:bg-[#EFF6FF] dark:active:bg-[#1E293B]'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className={`text-xs font-mono-tabular w-6 shrink-0 ${
                          isActive
                            ? 'text-[#2563EB] font-semibold'
                            : 'text-[#64748B] dark:text-[#94A3B8]'
                        }`}
                      >
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                      <span className="text-sm font-medium truncate">{item.name}</span>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-xs text-[#64748B] dark:text-[#94A3B8] whitespace-nowrap">
                        {getProgramTypeLabel(item.type)}
                      </span>
                      <span
                        className={`text-xs font-mono-tabular whitespace-nowrap ${
                          isActive
                            ? 'text-[#2563EB] font-semibold'
                            : 'text-[#64748B] dark:text-[#94A3B8]'
                        }`}
                      >
                        {isActive
                          ? '当前'
                          : formatTimecode(
                              getEffectiveCueDuration(
                                item,
                                lyricSongs,
                                activeProject?.defaults.imageStayDuration || 6
                              )
                            )}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </section>
      </main>

      {/* Mobile Half-Screen / Desktop Centered Project Sheet */}
      {projectSheetOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-xs p-0 sm:p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setProjectSheetOpen(false);
          }}
        >
          <div className="w-full sm:max-w-md max-h-[65dvh] flex flex-col bg-[#FFFFFF] dark:bg-[#181C22] border-t sm:border border-[#E2E8F0] dark:border-[#2D3542] rounded-t-2xl sm:rounded-xl overflow-hidden">
            <div className="h-12 px-4 border-b border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-between shrink-0">
              <span className="text-sm font-semibold">切换方案</span>
              <button
                type="button"
                onClick={() => setProjectSheetOpen(false)}
                aria-label="关闭"
                className="w-9 h-9 rounded-lg flex items-center justify-center text-[#64748B] hover:bg-[#F1F5F9] dark:hover:bg-[#222832] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-[#E2E8F0] dark:divide-[#2D3542]">
              {projects.length === 0 ? (
                <div className="py-12 text-center text-xs text-[#64748B] dark:text-[#94A3B8]">
                  服务端暂无方案
                </div>
              ) : (
                projects.map((p) => {
                  const selected = activeProject?.id === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        onSelectProjectId(p.id);
                        onSendLivePatch({
                          projectId: p.id,
                          cueIndex: 0,
                          cueId: p.items[0]?.id || null,
                        });
                        setProjectSheetOpen(false);
                      }}
                      className={`w-full min-h-[52px] px-4 py-3 flex items-center justify-between gap-3 text-left cursor-pointer ${
                        selected
                          ? 'bg-[#EFF6FF] dark:bg-[#1E293B]'
                          : 'hover:bg-[#F8FAFC] dark:hover:bg-[#222832]'
                      }`}
                    >
                      <span className="text-sm font-medium truncate">{p.name}</span>
                      <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] whitespace-nowrap shrink-0">
                        {p.items.length} 条
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
