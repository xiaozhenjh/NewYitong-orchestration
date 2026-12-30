import { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Pause,
  Play,
  RotateCcw,
  ShieldAlert,
  SlidersHorizontal,
  Timer,
  Trash2,
} from 'lucide-react';
import {
  GlobalDefaults,
  LyricSong,
  ProgramItem,
  Project,
  RehearsalLogEntry,
  createId,
  formatTimecode,
  getEffectiveCueDuration,
  getProgramTypeLabel,
  hasTimedCueDriver,
  resolvePrimaryTimedLayer,
} from '../types/program';
import { subscribeLyricSongs } from '../services/lyricStore';
import { sharedLyricFollowEngine } from '../services/lyricFollowEngine';
import { warmProjectsMediaInBackground } from '../services/screenCacheManager';
import { MediaStage } from './MediaStage';

interface RehearsalPageProps {
  items: ProgramItem[];
  defaults: GlobalDefaults;
  initialIndex?: number;
  onBackToStudio: () => void;
}

export function RehearsalPage({
  items,
  defaults,
  initialIndex = 0,
  onBackToStudio,
}: RehearsalPageProps) {
  const [currentIndex, setCurrentIndex] = useState(() =>
    Math.max(0, Math.min(Math.max(0, items.length - 1), initialIndex))
  );
  const [isPlaying, setIsPlaying] = useState(false);
  const [autoAdvance, setAutoAdvance] = useState(true);
  const [globalFallback, setGlobalFallback] = useState(false);
  const [remainingSeconds, setRemainingSeconds] = useState<number>(0);
  const [logs, setLogs] = useState<RehearsalLogEntry[]>([]);
  const [lyricSongs, setLyricSongs] = useState<LyricSong[]>([]);

  const itemStartPerfRef = useRef<number>(Date.now());

  useEffect(() => subscribeLyricSongs(setLyricSongs), []);

  const itemsStamp = items.map((it) => it.id).join('|');
  useEffect(() => {
    if (items.length === 0) return;
    const controller = new AbortController();
    const virtualProject: Project = {
      id: 'rehearsal_warmup',
      name: '彩排方案',
      versionTag: 'rehearsal',
      notes: '',
      createdAt: '',
      updatedAt: '',
      defaults,
      items,
    };
    void warmProjectsMediaInBackground(
      [virtualProject],
      [],
      '',
      controller.signal,
      lyricSongs
    );
    return () => controller.abort();
  }, [itemsStamp, lyricSongs.length]);

  const currentItem: ProgramItem | null =
    items.length > 0 && currentIndex >= 0 && currentIndex < items.length
      ? items[currentIndex]
      : null;

  const hasTimedDriver = hasTimedCueDriver(currentItem);
  const primaryTimedDriver = resolvePrimaryTimedLayer(currentItem);

  // Rehearsal strictly follows pre-aligned lyric timestamps without mic follow interference
  useEffect(() => {
    if (sharedLyricFollowEngine.getFollowEnabled()) {
      void sharedLyricFollowEngine.setFollowEnabled(false);
    }
  }, []);

  const appendLog = (action: string, programName: string, elapsedSeconds?: number) => {
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const ss = String(now.getSeconds()).padStart(2, '0');
    const entry: RehearsalLogEntry = {
      id: createId('log'),
      timestamp: `${hh}:${mm}:${ss}`,
      action,
      programName,
      elapsedSeconds,
    };
    setLogs((prev) => [entry, ...prev].slice(0, 200));
  };

  useEffect(() => {
    if (items.length === 0) {
      setCurrentIndex(0);
      setIsPlaying(false);
      return;
    }
    if (currentIndex >= items.length) {
      setCurrentIndex(0);
    }
  }, [items.length]);

  useEffect(() => {
    itemStartPerfRef.current = Date.now();
    if (!currentItem) {
      setRemainingSeconds(0);
      return;
    }
    setRemainingSeconds(
      getEffectiveCueDuration(currentItem, lyricSongs, defaults.imageStayDuration)
    );
  }, [currentItem?.id, hasTimedDriver]);

  useEffect(() => {
    if (!currentItem || isPlaying) return;
    setRemainingSeconds(
      getEffectiveCueDuration(currentItem, lyricSongs, defaults.imageStayDuration)
    );
  }, [currentItem, lyricSongs, defaults.imageStayDuration, isPlaying]);

  const jumpToIndex = (nextIdx: number, reason: string) => {
    if (items.length === 0) return;
    const clamped = Math.max(0, Math.min(items.length - 1, nextIdx));
    const elapsed = Math.round((Date.now() - itemStartPerfRef.current) / 100) / 10;
    const target = items[clamped];
    setGlobalFallback(false);
    setCurrentIndex(clamped);
    appendLog(reason, target.name, elapsed);
  };

  const handleNext = () => {
    if (currentIndex < items.length - 1) {
      jumpToIndex(currentIndex + 1, '切入下一条');
    } else {
      setIsPlaying(false);
      appendLog('排练结束', currentItem?.name || '');
    }
  };

  const handlePrev = () => {
    if (currentIndex > 0) {
      jumpToIndex(currentIndex - 1, '返回上一条');
    }
  };

  // Auto countdown for image / ppt / blank items (skip cues configured with autoNext === false)
  useEffect(() => {
    if (
      !isPlaying ||
      !autoAdvance ||
      globalFallback ||
      !currentItem ||
      !currentItem.autoNext ||
      hasTimedDriver
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      setRemainingSeconds((prev) => {
        const next = Math.max(0, prev - 0.1);
        if (next <= 0.05) {
          window.clearInterval(timer);
          if (currentIndex < items.length - 1) {
            jumpToIndex(currentIndex + 1, '计时自动切换');
          } else {
            setIsPlaying(false);
            appendLog('排练结束', currentItem.name);
          }
          return 0;
        }
        return next;
      });
    }, 100);
    return () => window.clearInterval(timer);
  }, [
    isPlaying,
    autoAdvance,
    globalFallback,
    currentItem?.id,
    currentItem?.autoNext,
    currentItem?.duration,
    hasTimedDriver,
    currentIndex,
    items.length,
  ]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        e.preventDefault();
        setIsPlaying((p) => !p);
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault();
        handleNext();
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault();
        handlePrev();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        setIsPlaying(false);
        onBackToStudio();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const exportLogsCsv = () => {
    if (logs.length === 0) return;
    const header = '时间,动作,节目名称,停留耗时(秒)\n';
    const rows = logs
      .map(
        (l) =>
          `${l.timestamp},${l.action},"${l.programName.replace(/"/g, '""')}",${l.elapsedSeconds ?? ''}`
      )
      .join('\n');
    const blob = new Blob(['\ufeff' + header + rows], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `排练记录_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden pb-14 md:pb-0">
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[1fr_360px]">
        {/* Left: Simulation Stage & Transport */}
        <main className="flex flex-col min-h-0 bg-[#F1F5F9] dark:bg-[#111418] p-4 lg:p-5 overflow-y-auto">
          <div className="w-full max-w-5xl mx-auto flex items-center justify-between gap-3 mb-3 shrink-0">
            <div className="flex items-center gap-3 min-w-0">
              <span className="text-sm font-semibold text-[#0F172A] dark:text-[#F3F4F6] truncate">
                {currentItem ? currentItem.name : '暂无节目'}
              </span>
              {currentItem && (
                <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] whitespace-nowrap">
                  {String(currentIndex + 1).padStart(2, '0')} / {String(items.length).padStart(2, '0')}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <span className="text-sm font-mono-tabular font-semibold text-[#2563EB] whitespace-nowrap">
                {formatTimecode(remainingSeconds)}
              </span>
              <button
                type="button"
                onClick={() => {
                  setIsPlaying(false);
                  onBackToStudio();
                }}
                className="h-8 px-3 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#181C22] text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>返回编排</span>
              </button>
            </div>
          </div>

          <div className="w-full max-w-5xl mx-auto aspect-video bg-[#0A0C10] border border-[#E2E8F0] dark:border-[#2D3542] rounded-lg overflow-hidden shrink-0">
            <MediaStage
              item={currentItem}
              defaults={defaults}
              isPlaying={isPlaying}
              forceFallback={globalFallback}
              lyricSyncMode="timeline"
              onHtmlHostCommand={(cmd) => {
                switch (cmd.type) {
                  case 'play':
                    setIsPlaying(true);
                    break;
                  case 'pause':
                    setIsPlaying(false);
                    break;
                  case 'standby':
                    setIsPlaying(false);
                    onBackToStudio();
                    break;
                  case 'nextCue':
                    handleNext();
                    break;
                  case 'prevCue':
                    handlePrev();
                    break;
                  case 'goToCue': {
                    let targetIdx = -1;
                    if (typeof cmd.target === 'number') {
                      targetIdx = Math.max(0, Math.min(items.length - 1, cmd.target));
                    } else {
                      targetIdx = items.findIndex(
                        (x) => x.id === cmd.target || x.name === cmd.target
                      );
                    }
                    if (targetIdx >= 0) {
                      jumpToIndex(targetIdx, 'HTML 跳转');
                    }
                    break;
                  }
                  case 'exit':
                    if (cmd.action === 'next' && currentIndex < items.length - 1) {
                      handleNext();
                    } else {
                      setIsPlaying(false);
                      onBackToStudio();
                    }
                    break;
                  default:
                    break;
                }
              }}
              onTimeUpdate={(curr, effectiveDur) => {
                if (!currentItem || !hasTimedDriver) return;
                const start = primaryTimedDriver?.startTime || currentItem.startTime || 0;
                const passed = Math.max(0, curr - start);
                const resolvedDur =
                  effectiveDur > 0
                    ? effectiveDur
                    : getEffectiveCueDuration(currentItem, lyricSongs, defaults.imageStayDuration);
                setRemainingSeconds(Math.max(0, resolvedDur - passed));
              }}
              onEnded={() => {
                if (!currentItem) return;
                if (autoAdvance && currentItem.autoNext) {
                  handleNext();
                } else {
                  setIsPlaying(false);
                }
              }}
              onErrorFallback={(msg) => {
                appendLog(msg, currentItem?.name || '');
              }}
            />
          </div>

          {/* Transport Bar */}
          <div className="w-full max-w-5xl mx-auto mt-3 bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] rounded-lg p-3 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={currentIndex <= 0}
                onClick={handlePrev}
                className="h-9 px-3 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] disabled:opacity-40 text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
                <span>上一条</span>
              </button>

              <button
                type="button"
                disabled={!currentItem}
                onClick={() => {
                  const next = !isPlaying;
                  setIsPlaying(next);
                  if (currentItem) {
                    appendLog(next ? '开始播放' : '暂停排练', currentItem.name);
                  }
                }}
                className="h-9 px-4 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {isPlaying ? (
                  <>
                    <Pause className="w-3.5 h-3.5" />
                    <span>暂停</span>
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5" />
                    <span>播放</span>
                  </>
                )}
              </button>

              <button
                type="button"
                disabled={currentIndex >= items.length - 1}
                onClick={handleNext}
                className="h-9 px-3 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] disabled:opacity-40 text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span>下一条</span>
                <ChevronRight className="w-4 h-4" />
              </button>

              <button
                type="button"
                disabled={items.length === 0}
                onClick={() => {
                  setIsPlaying(false);
                  jumpToIndex(0, '回到首项');
                }}
                className="h-9 px-3 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] disabled:opacity-40 text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>回首项</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setAutoAdvance((a) => !a)}
                className={`h-9 px-3 rounded-md border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                  autoAdvance
                    ? 'border-[#2563EB] bg-[#2563EB] text-white'
                    : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-[#0F172A] dark:text-[#F3F4F6]'
                }`}
              >
                <Timer className="w-3.5 h-3.5" />
                <span>自动计时</span>
              </button>

              <button
                type="button"
                disabled={!currentItem}
                onClick={() => {
                  const next = !globalFallback;
                  setGlobalFallback(next);
                  if (currentItem) {
                    appendLog(next ? '切换兜底' : '恢复主画面', currentItem.name);
                  }
                }}
                className={`h-9 px-3 rounded-md border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                  globalFallback
                    ? 'border-[#D97706] bg-[#D97706] text-white'
                    : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-[#0F172A] dark:text-[#F3F4F6]'
                }`}
              >
                <ShieldAlert className="w-3.5 h-3.5" />
                <span>兜底画面</span>
              </button>
            </div>
          </div>

          {currentItem?.notes && (
            <div className="w-full max-w-5xl mx-auto mt-3 px-4 py-2.5 rounded-lg bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] text-xs text-[#475569] dark:text-[#94A3B8]">
              导播备注：{currentItem.notes}
            </div>
          )}
        </main>

        {/* Right: Quick Cue Jump & Rehearsal Log */}
        <aside className="flex flex-col min-h-0 border-l border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#181C22]">
          {/* Cue Jump List */}
          <div className="flex-1 min-h-0 flex flex-col border-b border-[#E2E8F0] dark:border-[#2D3542]">
            <div className="px-4 py-3 border-b border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-between shrink-0">
              <h3 className="text-xs font-semibold text-[#0F172A] dark:text-[#F3F4F6]">
                节目单
              </h3>
              <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                {items.length} 条
              </span>
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-[#E2E8F0] dark:divide-[#2D3542]">
              {items.map((it, idx) => {
                const active = idx === currentIndex;
                return (
                  <button
                    key={it.id}
                    type="button"
                    onClick={() => jumpToIndex(idx, '快速跳转')}
                    className={`w-full px-4 py-2.5 flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#EFF6FF] dark:bg-[#1E293B]'
                        : 'hover:bg-[#F8FAFC] dark:hover:bg-[#1F252E]'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className={`text-xs font-mono-tabular shrink-0 ${
                          active ? 'text-[#2563EB] font-semibold' : 'text-[#64748B]'
                        }`}
                      >
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                      <span className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] truncate">
                        {it.name}
                      </span>
                    </div>
                    <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] shrink-0">
                      {getProgramTypeLabel(it.type)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Rehearsal Log */}
          <div className="h-64 flex flex-col shrink-0">
            <div className="px-4 py-2.5 border-b border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-between shrink-0">
              <h3 className="text-xs font-semibold text-[#0F172A] dark:text-[#F3F4F6]">
                排练记录
              </h3>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={logs.length === 0}
                  onClick={exportLogsCsv}
                  className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] disabled:opacity-40 text-xs flex items-center gap-1 whitespace-nowrap cursor-pointer"
                >
                  <Download className="w-3 h-3" />
                  <span>导出</span>
                </button>
                <button
                  type="button"
                  disabled={logs.length === 0}
                  onClick={() => setLogs([])}
                  className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] disabled:opacity-40 text-xs flex items-center gap-1 whitespace-nowrap cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>清空</span>
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-[#E2E8F0] dark:divide-[#2D3542]">
              {logs.length === 0 ? (
                <div className="p-4 text-center text-xs text-[#64748B] dark:text-[#94A3B8]">
                  暂无记录
                </div>
              ) : (
                logs.map((log) => (
                  <div
                    key={log.id}
                    className="px-4 py-2 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0 flex items-center gap-2">
                      <span className="font-mono-tabular text-[#64748B] dark:text-[#94A3B8] shrink-0">
                        {log.timestamp}
                      </span>
                      <span className="text-[#2563EB] shrink-0">{log.action}</span>
                      <span className="text-[#0F172A] dark:text-[#F3F4F6] truncate">
                        {log.programName}
                      </span>
                    </div>
                    {log.elapsedSeconds !== undefined && (
                      <span className="font-mono-tabular text-[#64748B] dark:text-[#94A3B8] shrink-0">
                        {log.elapsedSeconds}s
                      </span>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
