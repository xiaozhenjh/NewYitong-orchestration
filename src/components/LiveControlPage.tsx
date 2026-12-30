import { useEffect, useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Circle,
  Clock,
  Globe,
  Mic,
  MicOff,
  MonitorOff,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  SlidersHorizontal,
  Square,
  Sun,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  LiveControlState,
  LyricSong,
  LyricSyncSnapshot,
  Project,
  RecordingSession,
  ScreenRuntimeReport,
  StandbyConfig,
  formatTimecode,
  getEffectiveCueDuration,
  getPptSlideNotes,
  getProgramTypeLabel,
  resolveActiveCueLyricSong,
  resolvePrimaryTimedLayer,
} from '../types/program';
import {
  buildPptHyperlinkPatch,
  buildPptStepPatch,
  getCurrentPptCoords,
} from '../services/pptControl';
import {
  buildLivePatchFromHtmlCommand,
  extractActiveHtmlRemoteControls,
} from '../services/htmlBridgeHost';
import { syncClient, ConnectionStatus } from '../services/syncClient';
import { subscribeLyricSongs, subscribeLyricSyncSnapshot } from '../services/lyricStore';
import { sharedLyricFollowEngine } from '../services/lyricFollowEngine';
import { warmProjectsMediaInBackground } from '../services/screenCacheManager';
import { HtmlRemoteControlsDeck } from './HtmlRemoteControlsDeck';
import { MediaStage } from './MediaStage';
import { StandbyClockView } from './StandbyClockView';

interface LiveControlPageProps {
  project: Project;
  liveState: LiveControlState;
  standbyConfig: StandbyConfig;
  screenReport: ScreenRuntimeReport | null;
  connectionStatus: ConnectionStatus;
  rttMs: number | null;
  p2pReady: boolean;
  screenCount: number;
  mediaRefreshKey: number;
  onSendLivePatch: (patch: Partial<LiveControlState>) => void;
  onOpenStandbyModal: () => void;
  onOpenConnectionModal: () => void;
  onPushProjectSync: () => void;
  onBackToStudio: () => void;
  onOpenTerminalDevices?: () => void;
  activeRecordings?: RecordingSession[];
  onOpenRecordings?: () => void;
  onStopRecording?: (sessionId: string) => void;
}

export function LiveControlPage({
  project,
  liveState,
  standbyConfig,
  screenReport,
  connectionStatus,
  rttMs,
  p2pReady,
  screenCount,
  mediaRefreshKey,
  onSendLivePatch,
  onOpenStandbyModal,
  onOpenConnectionModal,
  onPushProjectSync,
  onBackToStudio,
  onOpenTerminalDevices,
  activeRecordings = [],
  onOpenRecordings,
  onStopRecording,
}: LiveControlPageProps) {
  const items = project.items;
  const currentIdx =
    items.length > 0 ? Math.max(0, Math.min(items.length - 1, liveState.cueIndex)) : 0;
  const currentCue = items[currentIdx] || null;
  const nextCue = currentIdx + 1 < items.length ? items[currentIdx + 1] : null;

  const isStandby = liveState.status === 'standby' || !currentCue;
  const isPlaying = liveState.status === 'playing';

  const jumpToCue = (idx: number) => {
    const target = items[idx];
    if (!target) return;
    onSendLivePatch({
      projectId: project.id,
      cueIndex: idx,
      cueId: target.id,
      status: 'playing',
      blackout: false,
      fallbackActive: false,
    });
  };

  const handlePrev = () => {
    if (currentIdx > 0) jumpToCue(currentIdx - 1);
  };

  const handleNext = () => {
    if (currentIdx < items.length - 1) jumpToCue(currentIdx + 1);
  };

  const [lyricSongs, setLyricSongs] = useState<LyricSong[]>([]);
  const [localPgmSec, setLocalPgmSec] = useState(0);
  const [localPgmDur, setLocalPgmDur] = useState(0);
  const [pptDirOpen, setPptDirOpen] = useState(false);
  const [recNowMs, setRecNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    if (activeRecordings.length === 0) return;
    const timer = window.setInterval(() => setRecNowMs(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [activeRecordings.length]);

  const primaryActiveRec = activeRecordings[0] || null;
  const primaryActiveRecElapsed = (() => {
    if (!primaryActiveRec) return 0;
    if (primaryActiveRec.status === 'recording' && primaryActiveRec.recordingStartedAt) {
      const start = Date.parse(primaryActiveRec.recordingStartedAt);
      if (Number.isFinite(start)) {
        return Math.max(primaryActiveRec.durationSec, (recNowMs - start) / 1000);
      }
    }
    return primaryActiveRec.durationSec;
  })();

  const isCurrentPpt = currentCue?.type === 'ppt';
  const pptCoords = getCurrentPptCoords(currentCue, liveState);
  const activePptNotes = isCurrentPpt
    ? getPptSlideNotes(currentCue, pptCoords.slideIndex)
    : '';

  useEffect(() => {
    setLocalPgmSec(0);
    setLocalPgmDur(0);
    setPptDirOpen(false);
  }, [currentCue?.id]);

  const hasMatchingScreenReport = Boolean(
    screenReport &&
      screenReport.projectId === project.id &&
      screenReport.cueId === currentCue?.id
  );
  const pgmCurrentSec = hasMatchingScreenReport ? screenReport!.currentSec : localPgmSec;
  const pgmDur =
    hasMatchingScreenReport && screenReport!.effectiveDuration > 0
      ? screenReport!.effectiveDuration
      : localPgmDur > 0
        ? localPgmDur
        : getEffectiveCueDuration(currentCue, lyricSongs, project.defaults.imageStayDuration);
  const pgmRemain = Math.max(0, pgmDur - pgmCurrentSec);

  const [lyricSnap, setLyricSnap] = useState<LyricSyncSnapshot | null>(null);
  const [followEnabled, setFollowEnabled] = useState<boolean>(() =>
    sharedLyricFollowEngine.getFollowEnabled()
  );
  const [liveEngineLabel, setLiveEngineLabel] = useState<string>('Qwen3');
  const [cmdSeq, setCmdSeq] = useState(1);
  const [htmlSharedState, setHtmlSharedState] = useState<Record<string, unknown>>(() =>
    syncClient.getHtmlSharedState()
  );

  useEffect(() => {
    sharedLyricFollowEngine.autoBootstrapModel();
    const unsubSongs = subscribeLyricSongs(setLyricSongs);
    const unsubSnap = subscribeLyricSyncSnapshot((snap) => {
      setLyricSnap(snap);
      setFollowEnabled(sharedLyricFollowEngine.getFollowEnabled());
    });
    const unsubModel = sharedLyricFollowEngine.subscribeModelStatus((ev) => {
      if (ev.engine === 'qwen3_aligner' || ev.modelName.includes('Qwen3')) {
        setLiveEngineLabel('Qwen3');
      } else if (ev.engine === 'silero_vad' || ev.modelName.includes('Silero')) {
        setLiveEngineLabel('Silero');
      } else if (ev.engine === 'wenet_ctc' || ev.modelName.includes('WeNet')) {
        setLiveEngineLabel('WeNet');
      } else {
        setLiveEngineLabel('内置');
      }
    });
    const unsubShared = syncClient.subscribeHtmlSharedState(setHtmlSharedState);
    return () => {
      unsubSongs();
      unsubSnap();
      unsubModel();
      unsubShared();
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void warmProjectsMediaInBackground(
      [project],
      [],
      '',
      controller.signal,
      lyricSongs
    );
    return () => controller.abort();
  }, [project.id, project.updatedAt, lyricSongs.length, mediaRefreshKey]);

  const activeLyricSong = resolveActiveCueLyricSong(isStandby ? null : currentCue, lyricSongs);

  useEffect(() => {
    sharedLyricFollowEngine.syncPerformanceContext(
      activeLyricSong,
      isPlaying && !isStandby && !liveState.blackout,
      pgmCurrentSec
    );
  }, [activeLyricSong?.id, isPlaying, isStandby, liveState.blackout, pgmCurrentSec]);

  const sectionAnchors = activeLyricSong
    ? activeLyricSong.lines
        .map((line, index) => ({ line, index }))
        .filter((x) => Boolean(x.line.sectionLabel))
    : [];

  const issueLyricCommand = (
    command: 'force_fallback' | 'resume_follow' | 'anchor_jump' | 'reset_clock',
    extra?: { targetSec?: number; lineIndex?: number }
  ) => {
    const seq = cmdSeq + 1;
    setCmdSeq(seq);
    syncClient.sendLyricCommand({
      command,
      targetSec: extra?.targetSec,
      lineIndex: extra?.lineIndex,
      seq,
      issuedBy: 'director',
    });
    if (command === 'reset_clock') {
      onSendLivePatch({ seekTime: 0, seekSeq: Date.now() });
    } else if (command === 'anchor_jump' && typeof extra?.targetSec === 'number') {
      onSendLivePatch({ seekTime: extra.targetSec, seekSeq: Date.now() });
    }
    setFollowEnabled(sharedLyricFollowEngine.getFollowEnabled());
  };

  const toggleMicFollow = () => {
    const next = !followEnabled;
    setFollowEnabled(next);
    void sharedLyricFollowEngine.setFollowEnabled(next);
  };

  const htmlControlGroups = useMemo(
    () => extractActiveHtmlRemoteControls(htmlSharedState, isStandby ? null : currentCue, isStandby),
    [htmlSharedState, isStandby, currentCue]
  );

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden bg-[#F1F5F9] dark:bg-[#111418]">
      {/* Live Control Top Bar */}
      <div className="h-12 px-4 bg-[#FFFFFF] dark:bg-[#181C22] border-b border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <span className="text-sm font-semibold text-[#0F172A] dark:text-[#F3F4F6] truncate">
            {project.name}
          </span>
          {onOpenTerminalDevices ? (
            <button
              type="button"
              onClick={onOpenTerminalDevices}
              className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-mono-tabular text-[#0F172A] dark:text-[#F3F4F6] hover:border-[#2563EB] whitespace-nowrap shrink-0 cursor-pointer"
            >
              大屏 {screenCount} 台
            </button>
          ) : (
            <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] whitespace-nowrap shrink-0">
              大屏 {screenCount} 台
            </span>
          )}
          <button
            type="button"
            onClick={onOpenConnectionModal}
            className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-mono-tabular flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Globe className="w-3 h-3" />
            <span>
              {connectionStatus === 'connected'
                ? `${p2pReady ? '直连 ' : ''}${rttMs ?? 1}ms`
                : '未连接'}
            </span>
          </button>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenStandbyModal}
            className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Clock className="w-3.5 h-3.5" />
            <span>待机设置</span>
          </button>

          <button
            type="button"
            onClick={onPushProjectSync}
            className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>同步方案</span>
          </button>

          {onOpenRecordings && (
            <button
              type="button"
              onClick={onOpenRecordings}
              className={`h-8 px-2.5 rounded border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                primaryActiveRec
                  ? 'border-[#DC2626] bg-[#DC2626] hover:bg-[#B91C1C] text-white'
                  : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832]'
              }`}
            >
              <Circle
                className={`w-3 h-3 ${primaryActiveRec ? 'fill-current' : 'text-[#DC2626]'}`}
              />
              <span className={primaryActiveRec ? 'font-mono-tabular' : ''}>
                {primaryActiveRec ? formatTimecode(primaryActiveRecElapsed) : '录制'}
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={onBackToStudio}
            className="h-8 px-3 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>返回编排</span>
          </button>
        </div>
      </div>

      {primaryActiveRec && (
        <div className="h-9 px-4 bg-[#DC2626] text-white flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2 min-w-0 text-xs font-medium">
            <Circle className="w-2.5 h-2.5 fill-current shrink-0" />
            <span className="truncate">
              {primaryActiveRec.targetLabel} ·{' '}
              {primaryActiveRec.status === 'awaiting_consent'
                ? '等待目标终端允许'
                : primaryActiveRec.status === 'uploading'
                  ? '正在上传'
                  : primaryActiveRec.status === 'processing'
                    ? '正在导出视频'
                    : `录制中 ${formatTimecode(primaryActiveRecElapsed)}`}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {onOpenRecordings && (
              <button
                type="button"
                onClick={onOpenRecordings}
                className="h-6 px-2 rounded bg-white/15 hover:bg-white/25 text-xs font-medium whitespace-nowrap cursor-pointer"
              >
                详情
              </button>
            )}
            {onStopRecording &&
              (primaryActiveRec.status === 'recording' ||
                primaryActiveRec.status === 'awaiting_consent') && (
                <button
                  type="button"
                  onClick={() => onStopRecording(primaryActiveRec.id)}
                  className="h-6 px-2 rounded bg-white text-[#DC2626] text-xs font-medium flex items-center gap-1 whitespace-nowrap cursor-pointer"
                >
                  <Square className="w-2.5 h-2.5 fill-current" />
                  <span>{primaryActiveRec.status === 'awaiting_consent' ? '取消' : '停止'}</span>
                </button>
              )}
          </div>
        </div>
      )}

      {/* Main Content: Monitors + Remote Deck + Cue List */}
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[1fr_320px] overflow-hidden">
        <div className="flex flex-col min-h-0 overflow-y-auto p-4 space-y-4">
          {/* Dual Monitors: PVW & PGM */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* PVW Monitor (Next Cue) */}
            <div className="bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] rounded-lg p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-xs font-semibold text-[#16A34A] shrink-0">预监</span>
                  <span className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] truncate">
                    {nextCue ? `${String(currentIdx + 2).padStart(2, '0')} · ${nextCue.name}` : '已到末项'}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={!nextCue}
                  onClick={handleNext}
                  className="h-7 px-2.5 rounded bg-[#16A34A] hover:bg-[#15803D] disabled:opacity-40 text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                >
                  切入此项
                </button>
              </div>
              <div className="aspect-video bg-[#0A0C10] rounded border border-[#E2E8F0] dark:border-[#2D3542] overflow-hidden">
                {nextCue ? (
                  <MediaStage
                    item={nextCue}
                    defaults={project.defaults}
                    isPlaying={false}
                    previewMuted
                    showForcedExitButton={false}
                    mediaRefreshKey={mediaRefreshKey}
                    lyricSyncMode="timeline"
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-xs text-[#64748B]">
                    无下一项节目
                  </div>
                )}
              </div>
            </div>

            {/* PGM Monitor (Big Screen Output Mirror) */}
            <div className="bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] rounded-lg p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-xs font-semibold text-[#DC2626] shrink-0">实播</span>
                  <span className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] truncate">
                    {isStandby
                      ? '待机画面'
                      : `${String(currentIdx + 1).padStart(2, '0')} · ${currentCue.name}`}
                  </span>
                </div>
                <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] shrink-0">
                  {isStandby ? '待机' : `剩余 ${formatTimecode(pgmRemain)}`}
                </span>
              </div>
              <div className="aspect-video bg-[#0A0C10] rounded border border-[#E2E8F0] dark:border-[#2D3542] overflow-hidden">
                {isStandby ? (
                  <StandbyClockView config={standbyConfig} compact />
                ) : (
                  <MediaStage
                    item={currentCue}
                    defaults={project.defaults}
                    isPlaying={isPlaying}
                    forceFallback={liveState.fallbackActive}
                    seekRequest={
                      liveState.seekTime !== undefined && liveState.seekSeq !== undefined
                        ? { time: liveState.seekTime, seq: liveState.seekSeq }
                        : null
                    }
                    brightness={liveState.brightness}
                    fitModeOverride={liveState.fitModeOverride}
                    blackout={liveState.blackout}
                    previewMuted
                    mediaRefreshKey={mediaRefreshKey}
                    lyricSyncMode="live"
                    pptSlideIndex={pptCoords.slideIndex}
                    pptStepIndex={pptCoords.stepIndex}
                    onPptHyperlink={(action) => {
                      const res = buildPptHyperlinkPatch({
                        items,
                        cueIndex: currentIdx,
                        liveState,
                        action,
                        updatedBy: 'director',
                      });
                      if (res.patch) onSendLivePatch(res.patch);
                    }}
                    onHtmlHostCommand={(cmd) => {
                      const patch = buildLivePatchFromHtmlCommand({
                        cmd,
                        items,
                        cueIndex: currentIdx,
                        projectId: project.id,
                        liveState,
                        updatedBy: 'director',
                      });
                      if (patch) onSendLivePatch(patch);
                    }}
                    onTimeUpdate={(curr, dur) => {
                      const driver = resolvePrimaryTimedLayer(currentCue);
                      const start = driver?.startTime || currentCue.startTime || 0;
                      setLocalPgmSec(Math.max(0, curr - start));
                      if (dur > 0) setLocalPgmDur(dur);
                    }}
                  />
                )}
              </div>
            </div>
          </div>

          {/* PPT-ONLY Live Presenter Deck (hidden on normal cues) */}
          {!isStandby && isCurrentPpt && currentCue && (
            <div className="bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] rounded-lg p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const patch = buildPptStepPatch({
                        items,
                        cueIndex: currentIdx,
                        liveState,
                        direction: 'prev',
                        updatedBy: 'director',
                      });
                      if (patch) onSendLivePatch(patch);
                    }}
                    className="h-9 px-3 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium flex items-center gap-1 whitespace-nowrap cursor-pointer"
                  >
                    <ChevronLeft className="w-4 h-4" />
                    <span>上一步</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const patch = buildPptStepPatch({
                        items,
                        cueIndex: currentIdx,
                        liveState,
                        direction: 'next',
                        updatedBy: 'director',
                      });
                      if (patch) onSendLivePatch(patch);
                    }}
                    className="h-9 px-4 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium flex items-center gap-1 whitespace-nowrap cursor-pointer"
                  >
                    <span>下一步</span>
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>

                <div className="flex items-center gap-3">
                  <span className="text-xs font-mono-tabular text-[#0F172A] dark:text-[#F3F4F6]">
                    第 {String(pptCoords.slideIndex + 1).padStart(2, '0')} / {String(pptCoords.totalSlides).padStart(2, '0')} 页
                    {pptCoords.totalSteps > 0 ? ` · 步 ${pptCoords.stepIndex}/${pptCoords.totalSteps}` : ''}
                  </span>
                  {pptCoords.isDeck && currentCue.pptDeck && (
                    <button
                      type="button"
                      onClick={() => setPptDirOpen((v) => !v)}
                      className="h-8 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium whitespace-nowrap cursor-pointer"
                    >
                      目录跳转
                    </button>
                  )}
                </div>
              </div>

              {pptDirOpen && pptCoords.isDeck && currentCue.pptDeck && (
                <div className="grid grid-cols-3 sm:grid-cols-5 md:grid-cols-6 gap-2 pt-2 border-t border-[#E2E8F0] dark:border-[#2D3542]">
                  {currentCue.pptDeck.slides.map((s, idx) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => {
                        onSendLivePatch({
                          pptState: {
                            cueId: currentCue.id,
                            slideIndex: idx,
                            stepIndex: 0,
                            jumpSeq: (liveState.pptState?.jumpSeq || 0) + 1,
                            history: [
                              ...(liveState.pptState?.history || []).slice(-19),
                              pptCoords.slideIndex,
                            ],
                            updatedBy: 'director',
                          },
                        });
                        setPptDirOpen(false);
                      }}
                      className={`rounded border overflow-hidden cursor-pointer ${
                        idx === pptCoords.slideIndex
                          ? 'border-[#2563EB] ring-1 ring-[#2563EB]'
                          : 'border-[#E2E8F0] dark:border-[#2D3542]'
                      }`}
                    >
                      <div className="aspect-video bg-[#0A0C10]">
                        {s.thumbnailDataUrl ? (
                          <img src={s.thumbnailDataUrl} alt={s.title} className="w-full h-full object-contain" />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-[10px] font-mono-tabular text-[#64748B]">
                            {idx + 1}
                          </div>
                        )}
                      </div>
                      <div className="px-1 py-0.5 text-[10px] font-mono-tabular text-center truncate">
                        {idx + 1}
                      </div>
                    </button>
                  ))}
                </div>
              )}

              {activePptNotes && (
                <div className="pt-2 border-t border-[#E2E8F0] dark:border-[#2D3542] text-xs text-[#475569] dark:text-[#CBD5E1] whitespace-pre-wrap max-h-28 overflow-y-auto">
                  {activePptNotes}
                </div>
              )}
            </div>
          )}

          {/* Big Screen Preload Progress Bar if active */}
          {screenReport && screenReport.preloadStatus === 'downloading' && (
            <div className="bg-[#FFFFFF] dark:bg-[#181C22] border border-[#2563EB] rounded-lg p-3 flex items-center justify-between gap-4">
              <span className="text-xs text-[#0F172A] dark:text-[#F3F4F6] truncate">
                大屏正在缓存素材：{screenReport.preloadCurrentFile || ''} ({screenReport.preloadReadyCount}/{screenReport.preloadTotalCount})
              </span>
              <span className="text-xs font-mono-tabular font-semibold text-[#2563EB] shrink-0">
                {screenReport.preloadProgress}%
              </span>
            </div>
          )}

          {/* Remote Control Deck */}
          <div className="bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] rounded-lg p-4 space-y-4">
            {/* Transport & Emergency Row */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={currentIdx <= 0}
                  onClick={handlePrev}
                  className="h-9 px-3 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] disabled:opacity-40 text-xs font-medium flex items-center gap-1 whitespace-nowrap cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                  <span>上一条</span>
                </button>

                <button
                  type="button"
                  disabled={!currentCue}
                  onClick={() =>
                    onSendLivePatch({
                      projectId: project.id,
                      cueIndex: currentIdx,
                      cueId: currentCue?.id || null,
                      status: isPlaying ? 'paused' : 'playing',
                      blackout: false,
                    })
                  }
                  className="h-9 px-4 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                  <span>{isPlaying ? '暂停' : '开始演播'}</span>
                </button>

                <button
                  type="button"
                  disabled={currentIdx >= items.length - 1}
                  onClick={handleNext}
                  className="h-9 px-3 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] disabled:opacity-40 text-xs font-medium flex items-center gap-1 whitespace-nowrap cursor-pointer"
                >
                  <span>下一条</span>
                  <ChevronRight className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  disabled={items.length === 0}
                  onClick={() => jumpToCue(0)}
                  className="h-9 px-3 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] disabled:opacity-40 text-xs font-medium flex items-center gap-1 whitespace-nowrap cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>回首项</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    onSendLivePatch({ blackout: !liveState.blackout })
                  }
                  className={`h-9 px-3 rounded-md border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
                    liveState.blackout
                      ? 'bg-[#DC2626] border-[#DC2626] text-white'
                      : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832]'
                  }`}
                >
                  <MonitorOff className="w-3.5 h-3.5" />
                  <span>黑屏</span>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    onSendLivePatch({ fallbackActive: !liveState.fallbackActive })
                  }
                  className={`h-9 px-3 rounded-md border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
                    liveState.fallbackActive
                      ? 'bg-[#D97706] border-[#D97706] text-white'
                      : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832]'
                  }`}
                >
                  <ShieldAlert className="w-3.5 h-3.5" />
                  <span>备用画面</span>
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
                  className={`h-9 px-3 rounded-md border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
                    isStandby
                      ? 'bg-[#2563EB] border-[#2563EB] text-white'
                      : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832]'
                  }`}
                >
                  <Clock className="w-3.5 h-3.5" />
                  <span>待机时钟</span>
                </button>
              </div>
            </div>

            {/* Audio, Brightness & Fit Sliders */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-3 border-t border-[#E2E8F0] dark:border-[#2D3542]">
              {/* Master Volume */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-[#0F172A] dark:text-[#F3F4F6]">
                    大屏音量
                  </span>
                  <span className="font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                    {liveState.muted ? '静音' : `${liveState.masterVolume}%`}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onSendLivePatch({ muted: !liveState.muted })}
                    className="w-8 h-8 rounded border border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-center shrink-0 cursor-pointer"
                    aria-label="静音切换"
                  >
                    {liveState.muted ? (
                      <VolumeX className="w-3.5 h-3.5 text-[#DC2626]" />
                    ) : (
                      <Volume2 className="w-3.5 h-3.5" />
                    )}
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={liveState.masterVolume}
                    onChange={(e) =>
                      onSendLivePatch({
                        masterVolume: Number(e.target.value),
                        muted: false,
                      })
                    }
                    className="flex-1 accent-[#2563EB]"
                  />
                </div>
              </div>

              {/* Brightness */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-[#0F172A] dark:text-[#F3F4F6]">
                    画面亮度
                  </span>
                  <button
                    type="button"
                    onClick={() => onSendLivePatch({ brightness: 100 })}
                    className="font-mono-tabular text-[#2563EB] cursor-pointer"
                    title="重置为100%"
                  >
                    {liveState.brightness}%
                  </button>
                </div>
                <div className="flex items-center gap-2">
                  <Sun className="w-4 h-4 text-[#64748B] shrink-0" />
                  <input
                    type="range"
                    min={20}
                    max={150}
                    value={liveState.brightness}
                    onChange={(e) =>
                      onSendLivePatch({ brightness: Number(e.target.value) })
                    }
                    className="flex-1 accent-[#2563EB]"
                  />
                </div>
              </div>

              {/* Fit Mode Override */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-[#0F172A] dark:text-[#F3F4F6]">
                    画幅比例
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1">
                  {(
                    [
                      { id: 'auto', label: '跟随节目' },
                      { id: 'contain', label: '保持比例' },
                      { id: 'cover', label: '全屏拉伸' },
                    ] as { id: 'auto' | 'contain' | 'cover'; label: string }[]
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onSendLivePatch({ fitModeOverride: opt.id })}
                      className={`h-8 px-1.5 rounded border text-xs font-medium whitespace-nowrap cursor-pointer ${
                        liveState.fitModeOverride === opt.id
                          ? 'bg-[#2563EB] border-[#2563EB] text-white'
                          : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Lyric Follow Live Fallback & Anchor Controls (>=44px touch targets) */}
            {activeLyricSong && (
              <div className="pt-3 border-t border-[#E2E8F0] dark:border-[#2D3542] space-y-2.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-[#0F172A] dark:text-[#F3F4F6] truncate">
                    词轴控制 · {activeLyricSong.title}
                  </span>
                  <span className="font-mono-tabular text-[#64748B] dark:text-[#94A3B8] whitespace-nowrap shrink-0">
                    {liveEngineLabel} ·{' '}
                    {lyricSnap?.mode === 'following'
                      ? '跟随中'
                      : lyricSnap?.mode === 'manual_fallback'
                        ? '锁定原速'
                        : '原速'}
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <button
                    type="button"
                    onClick={toggleMicFollow}
                    className={`min-h-[44px] px-3 rounded-md border text-xs font-medium flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                      followEnabled
                        ? 'bg-[#16A34A] border-[#16A34A] text-white'
                        : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832]'
                    }`}
                  >
                    {followEnabled ? (
                      <Mic className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <MicOff className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span>{followEnabled ? '跟唱已开' : '开启跟唱'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => issueLyricCommand('force_fallback')}
                    className="min-h-[44px] px-3 rounded-md bg-[#DC2626] hover:bg-[#B91C1C] text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    强制回退
                  </button>
                  <button
                    type="button"
                    onClick={() => issueLyricCommand('resume_follow')}
                    className="min-h-[44px] px-3 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    恢复跟随
                  </button>
                  <button
                    type="button"
                    onClick={() => issueLyricCommand('reset_clock')}
                    className="min-h-[44px] px-3 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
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
                        className="min-h-[44px] px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        {line.sectionLabel}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <HtmlRemoteControlsDeck groups={htmlControlGroups} issuedBy="director" variant="section" />
          </div>
        </div>

        {/* Right Column: Live Cue Switch List */}
        <aside className="flex flex-col min-h-0 border-t lg:border-t-0 lg:border-l border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#181C22]">
          <div className="h-11 px-4 border-b border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-between shrink-0">
            <span className="text-xs font-semibold text-[#0F172A] dark:text-[#F3F4F6]">
              演出节目单
            </span>
            <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
              {items.length} 条
            </span>
          </div>
          <div className="flex-1 overflow-y-auto divide-y divide-[#E2E8F0] dark:divide-[#2D3542]">
            {items.map((it, idx) => {
              const isCurrent = !isStandby && idx === currentIdx;
              const isNext = idx === currentIdx + 1;
              return (
                <button
                  key={it.id}
                  type="button"
                  onClick={() => jumpToCue(idx)}
                  className={`w-full px-4 py-2.5 flex items-center justify-between gap-2 text-left cursor-pointer ${
                    isCurrent
                      ? 'bg-[#EFF6FF] dark:bg-[#1E293B]'
                      : 'hover:bg-[#F8FAFC] dark:hover:bg-[#1F252E]'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`text-xs font-mono-tabular shrink-0 ${
                        isCurrent
                          ? 'text-[#DC2626] font-semibold'
                          : isNext
                            ? 'text-[#16A34A] font-semibold'
                            : 'text-[#64748B]'
                      }`}
                    >
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                    <span className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] truncate">
                      {it.name}
                    </span>
                  </div>
                  <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] shrink-0">
                    {isCurrent ? '实播' : isNext ? '预监' : getProgramTypeLabel(it.type)}
                  </span>
                </button>
              );
            })}
          </div>
        </aside>
      </div>
    </div>
  );
}
