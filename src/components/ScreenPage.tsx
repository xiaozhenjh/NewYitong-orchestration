import { useEffect, useRef, useState } from 'react';
import {
  Bluetooth,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Circle,
  Clock,
  Download,
  FolderOpen,
  Globe,
  List,
  LogOut,
  Maximize2,
  Minimize2,
  Monitor,
  Pause,
  Play,
  SlidersHorizontal,
  Smartphone,
  X,
} from 'lucide-react';
import { returnToLauncher, useOsEnvironment } from '../services/osBridge';
import {
  AppMode,
  LiveControlState,
  LyricSong,
  MediaAsset,
  Project,
  ScreenAudioRoute,
  ScreenRuntimeReport,
  StandbyConfig,
  formatTimecode,
  getEffectiveCueDuration,
  getProgramTypeLabel,
  hasTimedCueDriver,
  resolvePrimaryTimedLayer,
} from '../types/program';
import {
  buildPptHyperlinkPatch,
  buildPptStepPatch,
  getCurrentPptCoords,
} from '../services/pptControl';
import { buildLivePatchFromHtmlCommand } from '../services/htmlBridgeHost';
import { subscribeLyricSongs } from '../services/lyricStore';
import {
  MediaPreloadProgress,
  preloadAllProjectsMedia,
} from '../services/screenCacheManager';
import {
  ConnectionStatus,
  IdentifyEvent,
  ProbeDevicesEvent,
  syncClient,
} from '../services/syncClient';
import { requestLocalMediaPermissions } from '../services/deviceRegistry';
import { BluetoothLinkState } from '../services/bluetoothTransport';
import { LocalRecorderSnapshot, screenRecorder } from '../services/screenRecorder';
import { MediaStage } from './MediaStage';
import { StandbyClockView } from './StandbyClockView';

interface ScreenPageProps {
  clientId: string;
  projects: Project[];
  assets: MediaAsset[];
  standbyConfig: StandbyConfig;
  liveState: LiveControlState;
  serverUrl: string;
  connectionStatus: ConnectionStatus;
  rttMs: number | null;
  bluetoothState?: BluetoothLinkState;
  mediaRefreshKey: number;
  burstNotice: string | null;
  onSendLivePatch: (patch: Partial<LiveControlState>) => void;
  onReportRuntime: (report: ScreenRuntimeReport) => void;
  onSwitchMode: (mode: AppMode) => void;
  onOpenConnectionModal: () => void;
}

export function ScreenPage({
  clientId,
  projects,
  assets,
  standbyConfig,
  liveState,
  serverUrl,
  connectionStatus,
  rttMs,
  bluetoothState,
  mediaRefreshKey,
  burstNotice,
  onSendLivePatch,
  onReportRuntime,
  onSwitchMode,
  onOpenConnectionModal,
}: ScreenPageProps) {
  const [dockVisible, setDockVisible] = useState(false);
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [drawerPanel, setDrawerPanel] = useState<'none' | 'projects' | 'cues'>('none');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [hideDownloadOverlay, setHideDownloadOverlay] = useState(false);

  const { inOs } = useOsEnvironment();

  const [preloadInfo, setPreloadInfo] = useState<MediaPreloadProgress>({
    status: 'idle',
    progressPct: 100,
    readyCount: 0,
    totalCount: 0,
    currentFileName: '',
    totalBytes: 0,
    loadedBytes: 0,
  });

  const [currentSec, setCurrentSec] = useState(0);
  const [effectiveDur, setEffectiveDur] = useState(0);
  const [remainingImageSec, setRemainingImageSec] = useState(0);
  const [lyricSongs, setLyricSongs] = useState<LyricSong[]>([]);
  const [precacheSeq, setPrecacheSeq] = useState(0);
  const [localAudioRoute, setLocalAudioRoute] = useState<ScreenAudioRoute | null>(() =>
    syncClient.getLocalAudioRoute()
  );
  const [identifyBanner, setIdentifyBanner] = useState<IdentifyEvent | null>(null);
  const [probePrompt, setProbePrompt] = useState<ProbeDevicesEvent | null>(null);
  const [probeBusy, setProbeBusy] = useState(false);
  const [recSnap, setRecSnap] = useState<LocalRecorderSnapshot>(() =>
    screenRecorder.getSnapshot()
  );
  const [externalUrlNotice, setExternalUrlNotice] = useState<string | null>(null);
  const [pptTelemetry, setPptTelemetry] = useState<{
    slideIndex: number;
    totalSlides: number;
    stepIndex: number;
    totalSteps: number;
  } | null>(null);

  const hideTimerRef = useRef<number | null>(null);
  const identifyTimerRef = useRef<number | null>(null);
  const reportThrottleRef = useRef<number>(0);

  useEffect(() => subscribeLyricSongs(setLyricSongs), []);
  useEffect(() => screenRecorder.subscribe(setRecSnap), []);

  useEffect(() => {
    const unsubRoute = syncClient.subscribeLocalAudioRoute((route) => {
      setLocalAudioRoute(route);
    });
    const unsubIdentify = syncClient.subscribeIdentify((ev) => {
      setIdentifyBanner(ev);
      if (identifyTimerRef.current !== null) {
        window.clearTimeout(identifyTimerRef.current);
      }
      identifyTimerRef.current = window.setTimeout(() => {
        setIdentifyBanner(null);
      }, Math.max(1500, ev.durationMs || 4000));
    });
    const unsubPrecache = syncClient.subscribePrecacheTrigger(() => {
      setPrecacheSeq((s) => s + 1);
    });
    const unsubProbe = syncClient.subscribeProbeDevices((ev) => {
      setProbePrompt(ev);
    });
    return () => {
      unsubRoute();
      unsubIdentify();
      unsubPrecache();
      unsubProbe();
      if (identifyTimerRef.current !== null) {
        window.clearTimeout(identifyTimerRef.current);
      }
    };
  }, []);

  const activeProject =
    projects.find((p) => p.id === liveState.projectId) || projects[0] || null;
  const items = activeProject?.items || [];
  const safeCueIndex =
    items.length > 0 ? Math.max(0, Math.min(items.length - 1, liveState.cueIndex)) : 0;
  const currentItem = items[safeCueIndex] || null;
  const hasTimedStageDriver = hasTimedCueDriver(currentItem);
  const primaryTimedDriver = resolvePrimaryTimedLayer(currentItem);

  const isStandby = liveState.status === 'standby' || !activeProject || !currentItem;
  const isPlaying = !isStandby && liveState.status === 'playing';

  // Wake dock on mouse move / touch
  const wakeDock = () => {
    setDockVisible(true);
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
    }
    hideTimerRef.current = window.setTimeout(() => {
      if (drawerPanel === 'none' && !modeMenuOpen) {
        setDockVisible(false);
      }
    }, 3200);
  };

  useEffect(() => {
    return () => {
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
      }
    };
  }, []);

  // Track browser fullscreen state
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const projectsStamp = projects.map((p) => `${p.id}:${p.updatedAt}`).join('|');

  // Auto-download and warm all projects' media (active project prioritized with progress overlay)
  useEffect(() => {
    if (projects.length === 0) {
      setPreloadInfo({
        status: 'ready',
        progressPct: 100,
        readyCount: 0,
        totalCount: 0,
        currentFileName: '',
        totalBytes: 0,
        loadedBytes: 0,
      });
      return;
    }

    const controller = new AbortController();
    setHideDownloadOverlay(false);

    void preloadAllProjectsMedia(
      projects,
      activeProject?.id || null,
      assets,
      serverUrl,
      (info) => {
        setPreloadInfo(info);
      },
      controller.signal,
      lyricSongs
    );

    return () => {
      controller.abort();
    };
  }, [
    activeProject?.id,
    projectsStamp,
    assets.length,
    lyricSongs.length,
    serverUrl,
    mediaRefreshKey,
    precacheSeq,
  ]);

  // Reset image/stage timer when current cue changes
  useEffect(() => {
    setCurrentSec(0);
    if (!currentItem) {
      setRemainingImageSec(0);
      setEffectiveDur(0);
      return;
    }
    const resolvedDur = getEffectiveCueDuration(
      currentItem,
      lyricSongs,
      activeProject?.defaults.imageStayDuration || 6
    );
    setEffectiveDur(resolvedDur);
    if (!hasTimedStageDriver) {
      setRemainingImageSec(resolvedDur);
    }
  }, [currentItem?.id, hasTimedStageDriver]);

  // Reconcile effective duration if lyric song metadata updates while cue is loaded
  useEffect(() => {
    if (!currentItem) return;
    const resolvedDur = getEffectiveCueDuration(
      currentItem,
      lyricSongs,
      activeProject?.defaults.imageStayDuration || 6
    );
    if (resolvedDur > 0 && Math.abs(effectiveDur - resolvedDur) > 0.25 && currentSec < 0.2) {
      setEffectiveDur(resolvedDur);
    }
  }, [currentItem, lyricSongs, activeProject?.defaults.imageStayDuration]);

  // Image/slide/blank auto-advance countdown (disabled for PPT cues and manual cues with autoNext === false)
  useEffect(() => {
    if (
      !isPlaying ||
      !currentItem ||
      currentItem.type === 'ppt' ||
      !currentItem.autoNext ||
      hasTimedStageDriver ||
      liveState.blackout
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      setRemainingImageSec((prev) => {
        const next = Math.max(0, prev - 0.2);
        const elapsed = Math.max(0, currentItem.duration - next);
        setCurrentSec(elapsed);
        if (next <= 0.1) {
          window.clearInterval(timer);
          if (currentItem.autoNext && safeCueIndex < items.length - 1) {
            const nextItem = items[safeCueIndex + 1];
            onSendLivePatch({
              status: 'playing',
              projectId: activeProject?.id || null,
              cueIndex: safeCueIndex + 1,
              cueId: nextItem?.id || null,
            });
          } else {
            onSendLivePatch({ status: 'paused' });
          }
          return 0;
        }
        return next;
      });
    }, 200);
    return () => window.clearInterval(timer);
  }, [
    isPlaying,
    currentItem?.id,
    currentItem?.autoNext,
    currentItem?.duration,
    hasTimedStageDriver,
    safeCueIndex,
    items.length,
    liveState.blackout,
  ]);

  // Report live runtime telemetry back to Director
  useEffect(() => {
    const nowMs = Date.now();
    if (nowMs - reportThrottleRef.current < 350 && preloadInfo.status !== 'downloading') {
      return;
    }
    reportThrottleRef.current = nowMs;
    onReportRuntime({
      clientId,
      projectId: activeProject?.id || null,
      cueIndex: safeCueIndex,
      cueId: currentItem?.id || null,
      status: isStandby ? 'standby' : liveState.status,
      currentSec,
      effectiveDuration: effectiveDur,
      preloadStatus: preloadInfo.status,
      preloadProgress: preloadInfo.progressPct,
      preloadReadyCount: preloadInfo.readyCount,
      preloadTotalCount: preloadInfo.totalCount,
      preloadCurrentFile: preloadInfo.currentFileName,
      audioMuted: Boolean(localAudioRoute?.muted),
      audioOutputDeviceId: localAudioRoute?.outputDeviceId || '',
      audioOutputLabel: localAudioRoute?.outputLabel || '',
      pptSlideIndex: pptTelemetry?.slideIndex,
      pptTotalSlides: pptTelemetry?.totalSlides,
      pptStepIndex: pptTelemetry?.stepIndex,
      pptTotalSteps: pptTelemetry?.totalSteps,
      updatedAt: new Date().toISOString(),
    });
  }, [
    clientId,
    activeProject?.id,
    safeCueIndex,
    currentItem?.id,
    isStandby,
    liveState.status,
    Math.floor(currentSec * 4),
    effectiveDur,
    preloadInfo.status,
    preloadInfo.progressPct,
    preloadInfo.readyCount,
    localAudioRoute?.muted,
    localAudioRoute?.outputDeviceId,
    localAudioRoute?.outputLabel,
    pptTelemetry?.slideIndex,
    pptTelemetry?.stepIndex,
  ]);

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  };

  const handleSelectProject = (project: Project) => {
    const firstCue = project.items[0] || null;
    onSendLivePatch({
      projectId: project.id,
      cueIndex: 0,
      cueId: firstCue?.id || null,
      status: liveState.status === 'standby' ? 'standby' : 'playing',
      blackout: false,
      fallbackActive: false,
    });
    setDrawerPanel('cues');
  };

  const handleJumpCue = (idx: number) => {
    const target = items[idx];
    if (!target || !activeProject) return;
    onSendLivePatch({
      projectId: activeProject.id,
      cueIndex: idx,
      cueId: target.id,
      status: 'playing',
      blackout: false,
      fallbackActive: false,
    });
    setDrawerPanel('none');
  };

  const seekRequest =
    liveState.seekTime !== undefined && liveState.seekSeq !== undefined
      ? { time: liveState.seekTime, seq: liveState.seekSeq }
      : null;

  return (
    <div
      className="relative w-screen h-screen overflow-hidden bg-[#000000] select-none"
      onMouseMove={wakeDock}
      onClick={wakeDock}
    >
      {/* Main Output Canvas */}
      {isStandby ? (
        <StandbyClockView config={standbyConfig} />
      ) : (
        <MediaStage
          item={currentItem}
          defaults={activeProject.defaults}
          isPlaying={isPlaying}
          forceFallback={liveState.fallbackActive}
          seekRequest={seekRequest}
          masterVolume={liveState.masterVolume}
          masterMuted={liveState.muted || Boolean(localAudioRoute?.muted)}
          audioOutputDeviceId={localAudioRoute?.outputDeviceId || ''}
          brightness={liveState.brightness}
          fitModeOverride={liveState.fitModeOverride}
          blackout={liveState.blackout}
          mediaRefreshKey={mediaRefreshKey}
          lyricSyncMode="live"
          pptSlideIndex={getCurrentPptCoords(currentItem, liveState).slideIndex}
          pptStepIndex={getCurrentPptCoords(currentItem, liveState).stepIndex}
          onPptTelemetry={(info) => setPptTelemetry(info)}
          onPptHyperlink={(action) => {
            const res = buildPptHyperlinkPatch({
              items,
              cueIndex: safeCueIndex,
              liveState,
              action,
              updatedBy: 'screen',
            });
            if (res.externalUrl) {
              setExternalUrlNotice(res.externalUrl);
            } else if (res.patch) {
              onSendLivePatch(res.patch);
            }
          }}
          onPptStageClickAdvance={() => {
            const patch = buildPptStepPatch({
              items,
              cueIndex: safeCueIndex,
              liveState,
              direction: 'next',
              updatedBy: 'screen',
            });
            if (patch) onSendLivePatch(patch);
          }}
          onHtmlHostCommand={(cmd) => {
            const patch = buildLivePatchFromHtmlCommand({
              cmd,
              items,
              cueIndex: safeCueIndex,
              projectId: activeProject.id,
              liveState,
              updatedBy: 'screen',
            });
            if (patch) onSendLivePatch(patch);
          }}
          onTimeUpdate={(curr, dur) => {
            if (!currentItem || !hasTimedStageDriver) return;
            const start = primaryTimedDriver?.startTime || currentItem.startTime || 0;
            setCurrentSec(Math.max(0, curr - start));
            if (dur > 0) {
              setEffectiveDur(dur);
            }
          }}
          onEnded={() => {
            if (!currentItem) return;
            if (currentItem.autoNext && safeCueIndex < items.length - 1) {
              const nextItem = items[safeCueIndex + 1];
              onSendLivePatch({
                status: 'playing',
                projectId: activeProject.id,
                cueIndex: safeCueIndex + 1,
                cueId: nextItem?.id || null,
              });
            } else {
              onSendLivePatch({ status: 'paused' });
            }
          }}
        />
      )}

      {/* Non-blocking External URL Notice (triggered by PPT hyperlink) */}
      {externalUrlNotice && (
        <div className="absolute top-4 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-md bg-[#181C22] border border-[#2563EB] text-[#F3F4F6] flex items-center gap-3 max-w-[90vw]">
          <span className="text-xs truncate">外链：{externalUrlNotice}</span>
          <a
            href={externalUrlNotice}
            target="_blank"
            rel="noopener noreferrer"
            className="h-7 px-3 rounded bg-[#2563EB] text-white text-xs font-medium flex items-center whitespace-nowrap shrink-0"
            onClick={() => setExternalUrlNotice(null)}
          >
            打开
          </a>
          <button
            type="button"
            onClick={() => setExternalUrlNotice(null)}
            className="h-7 px-2.5 rounded border border-[#2D3542] text-xs whitespace-nowrap shrink-0 cursor-pointer"
          >
            关闭
          </button>
        </div>
      )}

      {/* Pre-Show Media Download & Offline Verification Overlay */}
      {preloadInfo.status === 'downloading' && !hideDownloadOverlay && (
        isPlaying ? (
          <div className="absolute top-4 left-4 z-30 w-72 bg-[#181C22]/95 border border-[#2D3542] rounded-lg p-3 space-y-2 text-[#F3F4F6]">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="truncate font-medium">
                缓存中：{preloadInfo.currentFileName || '素材'}
              </span>
              <span className="font-mono-tabular text-[#2563EB] shrink-0">
                {preloadInfo.progressPct}%
              </span>
            </div>
            <div className="w-full h-1.5 bg-[#111418] rounded-xs overflow-hidden">
              <div
                className="h-full bg-[#2563EB] transition-all duration-150"
                style={{ width: `${preloadInfo.progressPct}%` }}
              />
            </div>
          </div>
        ) : (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-[#0B0E14]/90 p-6">
            <div className="w-full max-w-md bg-[#181C22] border border-[#2D3542] rounded-lg p-6 space-y-4 text-[#F3F4F6]">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 min-w-0">
                  <Download className="w-4 h-4 text-[#2563EB] shrink-0" />
                  <span className="text-sm font-semibold truncate">
                    {activeProject?.name || '方案素材缓存'}
                  </span>
                </div>
                <span className="text-sm font-mono-tabular font-semibold text-[#2563EB] shrink-0">
                  {preloadInfo.progressPct}%
                </span>
              </div>

              <div className="w-full h-2 bg-[#111418] rounded-xs overflow-hidden border border-[#2D3542]">
                <div
                  className="h-full bg-[#2563EB] transition-all duration-150"
                  style={{ width: `${preloadInfo.progressPct}%` }}
                />
              </div>

              <div className="flex items-center justify-between gap-3 text-xs text-[#94A3B8]">
                <span className="truncate">
                  正在下载：{preloadInfo.currentFileName || '素材文件'}
                </span>
                <span className="font-mono-tabular shrink-0">
                  {preloadInfo.readyCount} / {preloadInfo.totalCount}
                </span>
              </div>

              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  onClick={() => setHideDownloadOverlay(true)}
                  className="h-8 px-3 rounded border border-[#2D3542] bg-[#222832] text-xs text-[#F3F4F6] whitespace-nowrap cursor-pointer"
                >
                  后台缓存
                </button>
              </div>
            </div>
          </div>
        )
      )}

      {/* Burst P2P Media Ready Toast */}
      {burstNotice && (
        <div className="absolute bottom-4 right-4 z-40 px-3.5 py-2 rounded-md bg-[#181C22] border border-[#16A34A] text-xs text-[#F3F4F6] flex items-center gap-2">
          <CheckCircle2 className="w-3.5 h-3.5 text-[#16A34A] shrink-0" />
          <span className="whitespace-nowrap">{burstNotice}</span>
        </div>
      )}

      {/* Remote Device Authorization Request */}
      {probePrompt && (
        <div className="absolute top-4 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-md bg-[#181C22] border border-[#2563EB] text-[#F3F4F6] flex items-center gap-3">
          <span className="text-xs whitespace-nowrap">
            导播端请求采集权限
          </span>
          <button
            type="button"
            disabled={probeBusy}
            onClick={async () => {
              setProbeBusy(true);
              try {
                await requestLocalMediaPermissions(probePrompt.kind);
                await syncClient.publishLocalDevices();
              } finally {
                setProbeBusy(false);
                setProbePrompt(null);
              }
            }}
            className="h-7 px-3 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
          >
            允许采集
          </button>
          <button
            type="button"
            onClick={() => setProbePrompt(null)}
            className="h-7 px-2.5 rounded border border-[#2D3542] bg-[#222832] text-xs whitespace-nowrap shrink-0 cursor-pointer"
          >
            暂不
          </button>
        </div>
      )}

      {/* High-Contrast Screen Identify Flash Overlay */}
      {identifyBanner && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-[#000000]/80 pointer-events-none">
          <div className="px-10 py-8 border-4 border-[#FFFFFF] bg-[#000000] text-[#FFFFFF] text-center space-y-2">
            <div className="text-sm tracking-[0.25em] font-semibold">屏幕识别</div>
            <div className="text-6xl font-mono-tabular font-bold leading-none">
              {identifyBanner.indexNumber ?? 1}
            </div>
            <div className="text-2xl font-semibold max-w-[70vw] truncate">
              {identifyBanner.label || '大屏幕'}
            </div>
          </div>
        </div>
      )}

      {/* Project / Cue Picker Overlay Panel */}
      {drawerPanel !== 'none' && (
        <div
          className="absolute inset-0 z-40 flex items-end sm:items-center justify-center bg-black/55 p-0 sm:p-6"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setDrawerPanel('none');
          }}
        >
          <div className="w-full sm:max-w-lg max-h-[70vh] flex flex-col bg-[#181C22] border-t sm:border border-[#2D3542] rounded-t-xl sm:rounded-lg text-[#F3F4F6] overflow-hidden">
            <div className="h-12 px-4 border-b border-[#2D3542] flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setDrawerPanel('projects')}
                  className={`h-7 px-2.5 rounded text-xs font-medium whitespace-nowrap cursor-pointer ${
                    drawerPanel === 'projects'
                      ? 'bg-[#2563EB] text-white'
                      : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  全部方案
                </button>
                <button
                  type="button"
                  disabled={!activeProject}
                  onClick={() => setDrawerPanel('cues')}
                  className={`h-7 px-2.5 rounded text-xs font-medium disabled:opacity-40 whitespace-nowrap cursor-pointer ${
                    drawerPanel === 'cues'
                      ? 'bg-[#2563EB] text-white'
                      : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  当前节目单
                </button>
              </div>
              <button
                type="button"
                onClick={() => setDrawerPanel('none')}
                className="w-8 h-8 rounded flex items-center justify-center text-[#94A3B8] hover:bg-[#222832] cursor-pointer"
                aria-label="关闭"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-[#2D3542]">
              {drawerPanel === 'projects' ? (
                projects.length === 0 ? (
                  <div className="py-12 text-center text-xs text-[#94A3B8]">
                    服务端暂无方案
                  </div>
                ) : (
                  projects.map((p) => {
                    const selected = activeProject?.id === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => handleSelectProject(p)}
                        className={`w-full px-4 py-3 flex items-center justify-between gap-3 text-left cursor-pointer ${
                          selected ? 'bg-[#1E293B]' : 'hover:bg-[#1F252E]'
                        }`}
                      >
                        <span className="text-sm font-medium truncate">{p.name}</span>
                        <span className="text-xs font-mono-tabular text-[#94A3B8] shrink-0">
                          {p.items.length} 条
                        </span>
                      </button>
                    );
                  })
                )
              ) : items.length === 0 ? (
                <div className="py-12 text-center text-xs text-[#94A3B8]">
                  该方案暂无节目
                </div>
              ) : (
                items.map((it, idx) => {
                  const active = !isStandby && idx === safeCueIndex;
                  return (
                    <button
                      key={it.id}
                      type="button"
                      onClick={() => handleJumpCue(idx)}
                      className={`w-full px-4 py-2.5 flex items-center justify-between gap-3 text-left cursor-pointer ${
                        active ? 'bg-[#1E293B]' : 'hover:bg-[#1F252E]'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className={`text-xs font-mono-tabular shrink-0 ${
                            active ? 'text-[#2563EB] font-semibold' : 'text-[#94A3B8]'
                          }`}
                        >
                          {String(idx + 1).padStart(2, '0')}
                        </span>
                        <span className="text-xs font-medium truncate">{it.name}</span>
                      </div>
                      <span className="text-xs font-mono-tabular text-[#94A3B8] shrink-0">
                        {getProgramTypeLabel(it.type)}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Mode Switch Popover Above Dock */}
      {modeMenuOpen && (
        <div
          className="absolute inset-0 z-40"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setModeMenuOpen(false);
          }}
        >
          <div className="absolute bottom-16 right-4 sm:right-auto sm:left-1/2 sm:translate-x-32 w-40 bg-[#181C22] border border-[#2D3542] rounded-lg shadow-xl py-1 text-[#F3F4F6]">
            <button
              type="button"
              onClick={() => {
                setModeMenuOpen(false);
                onSwitchMode('director');
              }}
              className="w-full px-3 py-2 text-xs text-left flex items-center gap-2 hover:bg-[#2563EB] whitespace-nowrap cursor-pointer"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
              <span>导播模式</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setModeMenuOpen(false);
                onSwitchMode('screen');
              }}
              className="w-full px-3 py-2 text-xs text-left flex items-center justify-between gap-2 bg-[#2563EB]/20 text-[#60A5FA] font-medium whitespace-nowrap cursor-pointer"
            >
              <span className="flex items-center gap-2">
                <Monitor className="w-3.5 h-3.5 shrink-0" />
                <span>大屏幕模式</span>
              </span>
              <Check className="w-3.5 h-3.5 shrink-0" />
            </button>
            <button
              type="button"
              onClick={() => {
                setModeMenuOpen(false);
                onSwitchMode('remote');
              }}
              className="w-full px-3 py-2 text-xs text-left flex items-center gap-2 hover:bg-[#2563EB] whitespace-nowrap cursor-pointer"
            >
              <Smartphone className="w-3.5 h-3.5 shrink-0" />
              <span>遥控器模式</span>
            </button>
            {inOs && (
              <>
                <div className="h-px bg-[#2D3542] my-1" />
                <button
                  type="button"
                  onClick={() => {
                    setModeMenuOpen(false);
                    void returnToLauncher();
                  }}
                  className="w-full px-3 py-2 text-xs text-left flex items-center gap-2 hover:bg-[#2563EB] whitespace-nowrap cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5 shrink-0" />
                  <span>返回启动台</span>
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Auto-Hiding Bottom Control Dock */}
      <div
        className={`absolute inset-x-0 bottom-4 z-30 flex justify-center px-4 transition-opacity duration-200 ${
          dockVisible || drawerPanel !== 'none' || modeMenuOpen
            ? 'opacity-100 pointer-events-auto'
            : 'opacity-0 pointer-events-none'
        }`}
      >
        <div className="max-w-full overflow-x-auto bg-[#181C22]/95 border border-[#2D3542] rounded-lg px-3 py-2 flex items-center gap-2 text-[#F3F4F6]">
          <button
            type="button"
            onClick={() => setDrawerPanel('projects')}
            className="h-8 px-3 rounded bg-[#222832] hover:bg-[#2D3542] border border-[#2D3542] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span>{activeProject ? activeProject.name : '选方案'}</span>
          </button>

          <button
            type="button"
            disabled={!activeProject}
            onClick={() => setDrawerPanel('cues')}
            className="h-8 px-2.5 rounded bg-[#222832] hover:bg-[#2D3542] border border-[#2D3542] disabled:opacity-40 text-xs flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <List className="w-3.5 h-3.5" />
            <span>节目</span>
          </button>

          <div className="h-5 w-px bg-[#2D3542] shrink-0" />

          <button
            type="button"
            disabled={!activeProject || safeCueIndex <= 0}
            onClick={() => {
              const prevIdx = Math.max(0, safeCueIndex - 1);
              onSendLivePatch({
                projectId: activeProject?.id || null,
                cueIndex: prevIdx,
                cueId: items[prevIdx]?.id || null,
                status: 'playing',
              });
            }}
            className="h-8 px-2.5 rounded bg-[#222832] border border-[#2D3542] disabled:opacity-40 text-xs flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            <span>上一条</span>
          </button>

          <button
            type="button"
            disabled={!activeProject || items.length === 0}
            onClick={() => {
              if (isStandby || liveState.status === 'paused') {
                onSendLivePatch({
                  projectId: activeProject?.id || null,
                  cueIndex: safeCueIndex,
                  cueId: items[safeCueIndex]?.id || null,
                  status: 'playing',
                  blackout: false,
                });
              } else {
                onSendLivePatch({ status: 'paused' });
              }
            }}
            className="h-8 px-3.5 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            <span>{isPlaying ? '暂停' : '放映'}</span>
          </button>

          <button
            type="button"
            disabled={!activeProject || safeCueIndex >= items.length - 1}
            onClick={() => {
              const nextIdx = Math.min(items.length - 1, safeCueIndex + 1);
              onSendLivePatch({
                projectId: activeProject?.id || null,
                cueIndex: nextIdx,
                cueId: items[nextIdx]?.id || null,
                status: 'playing',
              });
            }}
            className="h-8 px-2.5 rounded bg-[#222832] border border-[#2D3542] disabled:opacity-40 text-xs flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <span>下一条</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => onSendLivePatch({ status: 'standby', blackout: false })}
            className={`h-8 px-2.5 rounded border text-xs flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer ${
              isStandby
                ? 'bg-[#2563EB] border-[#2563EB] text-white'
                : 'bg-[#222832] border-[#2D3542]'
            }`}
          >
            <Clock className="w-3.5 h-3.5" />
            <span>待机</span>
          </button>

          {!isStandby && (
            <span className="text-xs font-mono-tabular text-[#94A3B8] px-1 whitespace-nowrap shrink-0">
              {formatTimecode(currentSec)} / {formatTimecode(effectiveDur)}
            </span>
          )}

          <div className="h-5 w-px bg-[#2D3542] shrink-0" />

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
            className={`h-8 px-2.5 rounded border text-xs flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer ${
              recSnap.isRecording
                ? 'bg-[#DC2626] border-[#DC2626] text-white'
                : recSnap.isArmed
                  ? 'bg-[#16A34A] border-[#16A34A] text-white'
                  : 'bg-[#222832] border-[#2D3542]'
            }`}
          >
            <Circle
              className={`w-3 h-3 ${
                recSnap.isRecording || recSnap.isArmed ? 'fill-current' : 'text-[#DC2626]'
              }`}
            />
            <span>
              {recSnap.isRecording
                ? `停止 ${formatTimecode(recSnap.elapsedSec)}`
                : recSnap.isArmed
                  ? '已授权'
                  : '允许录屏'}
            </span>
          </button>

          {inOs ? (
            <button
              type="button"
              onClick={() => {
                void returnToLauncher();
              }}
              className="h-8 px-2.5 rounded bg-[#222832] hover:bg-[#2D3542] border border-[#2D3542] text-xs flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
              title="返回启动台"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>退出</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={toggleFullscreen}
              className="h-8 px-2.5 rounded bg-[#222832] border border-[#2D3542] text-xs flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isFullscreen ? (
                <Minimize2 className="w-3.5 h-3.5" />
              ) : (
                <Maximize2 className="w-3.5 h-3.5" />
              )}
              <span>{isFullscreen ? '退出全屏' : '全屏'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={onOpenConnectionModal}
            className="h-8 px-2.5 rounded bg-[#222832] border border-[#2D3542] text-xs flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {bluetoothState?.status === 'connected' && connectionStatus !== 'connected' ? (
              <Bluetooth className="w-3.5 h-3.5 text-[#60A5FA]" />
            ) : (
              <Globe className="w-3.5 h-3.5" />
            )}
            <span className="font-mono-tabular">
              {connectionStatus === 'connected'
                ? `${rttMs ?? 1}ms`
                : bluetoothState?.status === 'connected'
                  ? '蓝牙'
                  : connectionStatus === 'connecting'
                    ? '连接中'
                    : '离线'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setModeMenuOpen((v) => !v)}
            className="h-8 px-2.5 rounded bg-[#222832] hover:bg-[#2D3542] border border-[#2D3542] text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>模式</span>
            <ChevronDown className="w-3 h-3" />
          </button>
        </div>
      </div>
    </div>
  );
}
