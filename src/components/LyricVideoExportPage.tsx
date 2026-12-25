import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Download,
  FolderPlus,
  ImagePlus,
  Pause,
  Play,
  RotateCcw,
  Square,
  Video,
  X,
} from 'lucide-react';
import {
  LyricColors,
  LyricSong,
  LyricStylePreset,
  MediaAsset,
  createId,
} from '../types/program';
import {
  formatLrcTimestamp,
} from '../services/lyricCodec';
import {
  AudioGraphHandle,
  connectSongAudioGraph,
  DecodedSongBuffers,
  decodeSongAudioBuffers,
  DualAudioMixMode,
  LineMeasureCacheEntry,
  LyricVideoAudioMode,
  LyricVideoExportHandle,
  LyricVideoExportProgress,
  LyricVideoExportResult,
  LyricVideoFps,
  LyricVideoResolution,
  renderLyricVideoFrame,
  RESOLUTION_SPECS,
  resolveAvailableAudioModes,
  startLyricVideoExport,
} from '../services/lyricVideoExporter';
import { extractVideoMetadata, saveMediaBlob } from '../services/mediaStore';

interface LyricVideoExportPageProps {
  song: LyricSong;
  onBack: () => void;
  onShowToast: (msg: string) => void;
  onRegisterAssets?: (assets: MediaAsset[]) => void;
}

const STYLE_OPTIONS: Array<{ id: LyricStylePreset; label: string }> = [
  { id: 'multi_scroll', label: '多行滚屏' },
  { id: 'dual_line', label: '双行提词' },
  { id: 'karaoke_center', label: '居中高亮' },
  { id: 'bottom_bar', label: '底部字幕' },
];

const RESOLUTION_OPTIONS: Array<{ id: LyricVideoResolution; label: string }> = [
  { id: '720p', label: '720P 横屏' },
  { id: '1080p', label: '1080P 横屏' },
  { id: 'portrait_1080p', label: '1080P 竖屏' },
];

const AUDIO_MODE_OPTIONS: Array<{ id: LyricVideoAudioMode; label: string }> = [
  { id: 'accompaniment', label: '伴奏' },
  { id: 'vocal', label: '原唱' },
  { id: 'dual', label: '二合一' },
];

function computeSongMaxSec(song: LyricSong): number {
  let maxEnd = Math.max(1, song.durationSec || 0);
  for (const line of song.lines) {
    for (const ch of line.chars) {
      if (Number.isFinite(ch.endSec) && ch.endSec > maxEnd) {
        maxEnd = ch.endSec;
      }
    }
  }
  return Math.max(1, Math.ceil(maxEnd));
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const PREVIEW_DEFAULT_COLORS: LyricColors = {
  upcoming: '#595959',
  active: '#FFFFFF',
  sung: '#FFFFFF',
  bg: '#000000',
  bgTransparent: false,
  textStroke: false,
};

export function LyricVideoExportPage({
  song,
  onBack,
  onShowToast,
  onRegisterAssets,
}: LyricVideoExportPageProps) {
  const audioAvail = useMemo(() => resolveAvailableAudioModes(song), [song]);
  const totalSongSec = useMemo(() => computeSongMaxSec(song), [song]);

  const [audioMode, setAudioMode] = useState<LyricVideoAudioMode | 'silent'>(
    audioAvail.defaultMode
  );
  const [dualMixMode, setDualMixMode] = useState<DualAudioMixMode>('mix');
  const [stylePreset, setStylePreset] = useState<LyricStylePreset>(
    song.stylePreset || 'multi_scroll'
  );
  const [resolution, setResolution] = useState<LyricVideoResolution>('1080p');
  const [fps, setFps] = useState<LyricVideoFps>(30);
  const [fontSize, setFontSize] = useState<number>(song.fontSize || 48);
  const [colors, setColors] = useState<LyricColors>({ ...PREVIEW_DEFAULT_COLORS });
  const [bgColor, setBgColor] = useState<string>(PREVIEW_DEFAULT_COLORS.bg);
  const [textStroke, setTextStroke] = useState<boolean>(false);
  const [bgImage, setBgImage] = useState<HTMLImageElement | null>(null);
  const [bgImageName, setBgImageName] = useState<string>('');
  const [bgDimOpacity, setBgDimOpacity] = useState<number>(0.42);

  const [rangeMode, setRangeMode] = useState<'full' | 'custom'>('full');
  const [customStartSec, setCustomStartSec] = useState<number>(0);
  const [customEndSec, setCustomEndSec] = useState<number>(Math.min(30, totalSongSec));

  const effectiveStartSec =
    rangeMode === 'full' ? 0 : Math.max(0, Math.min(totalSongSec - 1, customStartSec));
  const effectiveEndSec =
    rangeMode === 'full'
      ? totalSongSec
      : Math.max(effectiveStartSec + 1, Math.min(totalSongSec, customEndSec));

  // Preview playback state
  const [previewTimeSec, setPreviewTimeSec] = useState<number>(0);
  const [isPreviewPlaying, setIsPreviewPlaying] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);

  // Export state
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<LyricVideoExportProgress | null>(null);
  const [exportResult, setExportResult] = useState<LyricVideoExportResult | null>(null);
  const [exportDownloadUrl, setExportDownloadUrl] = useState<string | null>(null);
  const [savingAsset, setSavingAsset] = useState(false);
  const [savedToLibrary, setSavedToLibrary] = useState(false);

  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const measureCacheRef = useRef<Map<string, LineMeasureCacheEntry>>(new Map());
  const bgFileInputRef = useRef<HTMLInputElement | null>(null);
  const bgObjectUrlRef = useRef<string | null>(null);
  const exportHandleRef = useRef<LyricVideoExportHandle | null>(null);

  const previewAudioCtxRef = useRef<AudioContext | null>(null);
  const previewAudioGraphRef = useRef<AudioGraphHandle | null>(null);
  const previewBuffersRef = useRef<{
    key: string;
    buffers: DecodedSongBuffers;
  } | null>(null);
  const previewRafRef = useRef<number>(0);
  const previewStartCtxRef = useRef<number>(0);
  const previewStartPerfRef = useRef<number>(0);
  const previewStartOffsetRef = useRef<number>(0);

  const spec = RESOLUTION_SPECS[resolution];

  const stopPreviewPlayback = useCallback(() => {
    if (previewRafRef.current) {
      cancelAnimationFrame(previewRafRef.current);
      previewRafRef.current = 0;
    }
    if (previewAudioGraphRef.current) {
      previewAudioGraphRef.current.stop();
      previewAudioGraphRef.current = null;
    }
    setIsPreviewPlaying(false);
  }, []);

  const drawPreviewAt = useCallback(
    (timeSec: number) => {
      const canvas = previewCanvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      // Use crisp preview resolution matching aspect ratio
      const previewScale = spec.width >= spec.height ? 960 / spec.width : 540 / spec.width;
      const pw = Math.round(spec.width * previewScale);
      const ph = Math.round(spec.height * previewScale);
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      renderLyricVideoFrame(
        ctx,
        pw,
        ph,
        {
          lines: song.lines,
          stylePreset,
          colors,
          fontSize,
          bgColor,
          bgImage,
          bgDimOpacity,
          textStroke,
          timeSec,
        },
        measureCacheRef.current
      );
    },
    [song.lines, stylePreset, colors, fontSize, bgColor, bgImage, bgDimOpacity, textStroke, spec.width, spec.height]
  );

  // Sync preview frame whenever parameters or time change while idle
  useEffect(() => {
    if (!exporting) {
      drawPreviewAt(previewTimeSec);
    }
  }, [drawPreviewAt, previewTimeSec, exporting]);

  // Keep custom range clamped when song changes
  useEffect(() => {
    setCustomEndSec((prev) => Math.min(totalSongSec, Math.max(1, prev)));
  }, [totalSongSec]);

  // Clean up download URL, background image URL, audio context, and export task on unmount
  useEffect(() => {
    return () => {
      stopPreviewPlayback();
      if (exportHandleRef.current) {
        exportHandleRef.current.cancel();
        exportHandleRef.current = null;
      }
      if (previewAudioCtxRef.current) {
        void previewAudioCtxRef.current.close().catch(() => {});
        previewAudioCtxRef.current = null;
      }
      if (bgObjectUrlRef.current) {
        URL.revokeObjectURL(bgObjectUrlRef.current);
        bgObjectUrlRef.current = null;
      }
    };
  }, [stopPreviewPlayback]);

  useEffect(() => {
    return () => {
      if (exportDownloadUrl) {
        URL.revokeObjectURL(exportDownloadUrl);
      }
    };
  }, [exportDownloadUrl]);

  const handleTogglePreview = async () => {
    if (exporting) return;
    if (isPreviewPlaying) {
      stopPreviewPlayback();
      return;
    }

    const startFrom =
      previewTimeSec < effectiveStartSec || previewTimeSec >= effectiveEndSec - 0.1
        ? effectiveStartSec
        : previewTimeSec;

    if (audioMode === 'silent') {
      setIsPreviewPlaying(true);
      previewStartOffsetRef.current = startFrom;
      previewStartPerfRef.current = performance.now();
      const tick = () => {
        const elapsed = (performance.now() - previewStartPerfRef.current) / 1000;
        const nextSec = startFrom + elapsed;
        if (nextSec >= effectiveEndSec) {
          setPreviewTimeSec(effectiveEndSec);
          stopPreviewPlayback();
          return;
        }
        setPreviewTimeSec(nextSec);
        previewRafRef.current = requestAnimationFrame(tick);
      };
      previewRafRef.current = requestAnimationFrame(tick);
      return;
    }

    setPreviewLoading(true);
    try {
      const AudioCtxCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!previewAudioCtxRef.current) {
        previewAudioCtxRef.current = new AudioCtxCtor();
      }
      const ctx = previewAudioCtxRef.current;
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }

      const bufKey = `${song.mediaId || ''}|${song.vocalMediaId || ''}|${audioMode}`;
      let buffers: DecodedSongBuffers;
      if (previewBuffersRef.current?.key === bufKey) {
        buffers = previewBuffersRef.current.buffers;
      } else {
        buffers = await decodeSongAudioBuffers(song, audioMode, ctx);
        previewBuffersRef.current = { key: bufKey, buffers };
      }

      const remaining = Math.max(0.1, effectiveEndSec - startFrom);
      previewAudioGraphRef.current = connectSongAudioGraph(
        ctx,
        buffers,
        audioMode,
        dualMixMode,
        startFrom,
        remaining,
        ctx.destination
      );
      previewStartCtxRef.current = ctx.currentTime + 0.02;
      previewStartOffsetRef.current = startFrom;
      setIsPreviewPlaying(true);

      const tick = () => {
        const elapsed = Math.max(0, ctx.currentTime - previewStartCtxRef.current);
        const nextSec = startFrom + elapsed;
        if (nextSec >= effectiveEndSec) {
          setPreviewTimeSec(effectiveEndSec);
          stopPreviewPlayback();
          return;
        }
        setPreviewTimeSec(nextSec);
        previewRafRef.current = requestAnimationFrame(tick);
      };
      previewRafRef.current = requestAnimationFrame(tick);
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : '音轨读取失败');
    } finally {
      setPreviewLoading(false);
    }
  };

  // Stop preview when switching audio mix mode mid-play so graph stays accurate
  useEffect(() => {
    if (isPreviewPlaying) {
      stopPreviewPlayback();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioMode, dualMixMode]);

  const handlePickBackgroundImage = (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    if (bgObjectUrlRef.current) {
      URL.revokeObjectURL(bgObjectUrlRef.current);
    }
    const url = URL.createObjectURL(file);
    bgObjectUrlRef.current = url;
    const img = new Image();
    img.onload = () => {
      setBgImage(img);
      setBgImageName(file.name);
    };
    img.onerror = () => {
      onShowToast('背景图片读取失败');
      URL.revokeObjectURL(url);
      bgObjectUrlRef.current = null;
    };
    img.src = url;
  };

  const handleClearBackgroundImage = () => {
    if (bgObjectUrlRef.current) {
      URL.revokeObjectURL(bgObjectUrlRef.current);
      bgObjectUrlRef.current = null;
    }
    setBgImage(null);
    setBgImageName('');
  };

  const handleStartExport = async () => {
    if (exporting) return;
    stopPreviewPlayback();
    setExportResult(null);
    setSavedToLibrary(false);
    if (exportDownloadUrl) {
      URL.revokeObjectURL(exportDownloadUrl);
      setExportDownloadUrl(null);
    }
    setExporting(true);
    setExportProgress({
      phase: 'preparing',
      progress: 0,
      currentSec: effectiveStartSec,
      durationSec: Math.max(1, effectiveEndSec - effectiveStartSec),
    });

    const handle = startLyricVideoExport(
      {
        song,
        audioMode,
        dualMixMode,
        resolution,
        fps,
        stylePreset,
        colors,
        fontSize,
        bgColor,
        bgImage,
        bgDimOpacity,
        textStroke,
        startSec: effectiveStartSec,
        endSec: effectiveEndSec,
      },
      {
        onProgress: (p) => {
          setExportProgress(p);
          setPreviewTimeSec(p.currentSec);
        },
        onPreviewFrame: (srcCanvas) => {
          const dst = previewCanvasRef.current;
          if (!dst) return;
          const previewScale = spec.width >= spec.height ? 960 / spec.width : 540 / spec.width;
          const pw = Math.round(spec.width * previewScale);
          const ph = Math.round(spec.height * previewScale);
          if (dst.width !== pw || dst.height !== ph) {
            dst.width = pw;
            dst.height = ph;
          }
          const dctx = dst.getContext('2d');
          if (dctx) {
            dctx.drawImage(srcCanvas, 0, 0, pw, ph);
          }
        },
      }
    );

    exportHandleRef.current = handle;

    try {
      const result = await handle.promise;
      const url = URL.createObjectURL(result.blob);
      setExportResult(result);
      setExportDownloadUrl(url);
      onShowToast('视频生成完成');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '生成失败';
      if (msg !== '已取消') {
        onShowToast(msg);
      } else {
        onShowToast('已取消生成');
      }
    } finally {
      exportHandleRef.current = null;
      setExporting(false);
    }
  };

  const handleCancelExport = () => {
    if (exportHandleRef.current) {
      exportHandleRef.current.cancel();
    }
  };

  const audioSuffixLabel =
    audioMode === 'accompaniment'
      ? '伴奏'
      : audioMode === 'vocal'
        ? '原唱'
        : audioMode === 'dual'
          ? dualMixMode === 'lr'
            ? '左伴右唱'
            : '二合一'
          : '无音轨';

  const outputFileName = useMemo(() => {
    const cleanTitle = (song.title || '歌曲视频').replace(/[\\/:*?"<>|]/g, '_');
    const ext = exportResult?.extension || 'mp4';
    return `${cleanTitle}_${audioSuffixLabel}.${ext}`;
  }, [song.title, audioSuffixLabel, exportResult?.extension]);

  const handleDownload = () => {
    if (!exportDownloadUrl || !exportResult) return;
    const a = document.createElement('a');
    a.href = exportDownloadUrl;
    a.download = outputFileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const handleSaveToLibrary = async () => {
    if (!exportResult || !onRegisterAssets || savingAsset || savedToLibrary) return;
    setSavingAsset(true);
    try {
      const mediaId = createId('media');
      await saveMediaBlob(mediaId, exportResult.blob, outputFileName);
      const meta = await extractVideoMetadata(exportResult.blob);
      const asset: MediaAsset = {
        id: createId('asset'),
        mediaId,
        name: outputFileName.replace(/\.(mp4|webm)$/i, ''),
        fileName: outputFileName,
        type: 'video',
        mimeType: exportResult.mimeType || 'video/webm',
        sizeBytes: exportResult.sizeBytes,
        duration: meta.duration || exportResult.durationSec,
        thumbnailDataUrl: meta.thumbnailDataUrl,
        width: exportResult.width,
        height: exportResult.height,
        createdAt: new Date().toISOString(),
      };
      onRegisterAssets([asset]);
      setSavedToLibrary(true);
      onShowToast('已保存到素材库');
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSavingAsset(false);
    }
  };

  const aspectClass =
    resolution === 'portrait_1080p' ? 'aspect-[9/16] max-h-[60vh]' : 'aspect-video w-full';

  return (
    <div className="h-full flex flex-col bg-[#F1F5F9] dark:bg-[#111418] text-[#0F172A] dark:text-[#F3F4F6] overflow-hidden">
      <input
        ref={bgFileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          handlePickBackgroundImage(e.target.files);
          e.target.value = '';
        }}
      />

      {/* Header */}
      <header className="shrink-0 h-12 px-3 lg:px-5 bg-[#FFFFFF] dark:bg-[#181C22] border-b border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            disabled={exporting}
            onClick={() => {
              stopPreviewPlayback();
              onBack();
            }}
            className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] disabled:opacity-40 text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>返回</span>
          </button>
          <span className="text-sm font-semibold truncate">{song.title || '未命名曲目'}</span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {exporting ? (
            <button
              type="button"
              onClick={handleCancelExport}
              className="h-8 px-3 rounded border border-[#DC2626] text-[#DC2626] bg-[#FFFFFF] dark:bg-[#181C22] text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Square className="w-3 h-3" />
              <span>取消</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={song.lines.length === 0}
              onClick={() => void handleStartExport()}
              className="h-8 px-3.5 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Video className="w-3.5 h-3.5" />
              <span>生成视频</span>
            </button>
          )}
        </div>
      </header>

      {/* Main Layout */}
      <div className="flex-1 min-h-0 overflow-y-auto lg:overflow-hidden grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_340px]">
        {/* Left: Live Canvas Preview & Transport */}
        <section className="flex flex-col min-h-0 p-3 lg:p-5 gap-3 lg:overflow-y-auto">
          <div className="flex-1 min-h-[220px] flex items-center justify-center bg-[#0B0D11] border border-[#E2E8F0] dark:border-[#2D3542] rounded-lg overflow-hidden p-2">
            <canvas
              ref={previewCanvasRef}
              className={`${aspectClass} max-w-full object-contain block`}
            />
          </div>

          {/* Preview Transport */}
          <div className="bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] rounded-lg p-3 space-y-2.5 shrink-0">
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                disabled={exporting || previewLoading}
                onClick={() => void handleTogglePreview()}
                className="h-8 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] disabled:opacity-50 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {isPreviewPlaying ? (
                  <>
                    <Pause className="w-3.5 h-3.5" />
                    <span>暂停</span>
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5" />
                    <span>{previewLoading ? '加载中' : '试听'}</span>
                  </>
                )}
              </button>

              <input
                type="range"
                min={effectiveStartSec}
                max={effectiveEndSec}
                step={0.05}
                value={Math.max(effectiveStartSec, Math.min(effectiveEndSec, previewTimeSec))}
                disabled={exporting}
                onChange={(e) => {
                  const val = parseFloat(e.target.value);
                  if (isPreviewPlaying) stopPreviewPlayback();
                  setPreviewTimeSec(val);
                }}
                className="flex-1 min-w-0 accent-[#2563EB]"
              />

              <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] whitespace-nowrap shrink-0">
                {formatLrcTimestamp(previewTimeSec, 2)} / {formatLrcTimestamp(effectiveEndSec, 2)}
              </span>
            </div>

            {/* Export Progress Bar */}
            {exporting && exportProgress && (
              <div className="pt-2 border-t border-[#E2E8F0] dark:border-[#2D3542] space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium">
                    {exportProgress.phase === 'preparing'
                      ? '准备音轨'
                      : exportProgress.phase === 'finalizing'
                        ? '封装视频'
                        : '渲染录制中'}
                  </span>
                  <span className="font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                    {Math.round(exportProgress.progress)}%
                  </span>
                </div>
                <div className="h-2 w-full rounded bg-[#E2E8F0] dark:bg-[#2D3542] overflow-hidden">
                  <div
                    className="h-full bg-[#2563EB] transition-all duration-100"
                    style={{ width: `${Math.max(0, Math.min(100, exportProgress.progress))}%` }}
                  />
                </div>
              </div>
            )}

            {/* Completed Actions */}
            {!exporting && exportResult && exportDownloadUrl && (
              <div className="pt-2 border-t border-[#E2E8F0] dark:border-[#2D3542] flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-mono-tabular text-[#475569] dark:text-[#94A3B8] truncate">
                  {exportResult.width}×{exportResult.height} · {exportResult.extension.toUpperCase()} · {formatFileSize(exportResult.sizeBytes)}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {onRegisterAssets && (
                    <button
                      type="button"
                      disabled={savingAsset || savedToLibrary}
                      onClick={() => void handleSaveToLibrary()}
                      className="h-8 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] disabled:opacity-50 text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <FolderPlus className="w-3.5 h-3.5" />
                      <span>{savedToLibrary ? '已存素材库' : savingAsset ? '保存中' : '存入素材库'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleDownload}
                    className="h-8 px-3 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>下载视频</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleStartExport()}
                    className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>重生成</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Right: Settings Panel */}
        <aside className="bg-[#FFFFFF] dark:bg-[#181C22] border-t lg:border-t-0 lg:border-l border-[#E2E8F0] dark:border-[#2D3542] p-4 space-y-5 lg:overflow-y-auto shrink-0">
          {/* Audio Selection */}
          <div className="space-y-2">
            <div className="text-xs font-semibold">音频</div>
            {audioAvail.hasAccompaniment || audioAvail.hasVocal ? (
              <>
                <div className="grid grid-cols-3 gap-1.5">
                  {AUDIO_MODE_OPTIONS.map((opt) => {
                    const disabled =
                      exporting ||
                      (opt.id === 'accompaniment' && !audioAvail.hasAccompaniment) ||
                      (opt.id === 'vocal' && !audioAvail.hasVocal) ||
                      (opt.id === 'dual' && !audioAvail.canDual);
                    const active = audioMode === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={disabled}
                        onClick={() => setAudioMode(opt.id)}
                        className={`h-9 rounded border text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
                          active
                            ? 'border-[#2563EB] bg-[#2563EB] text-white'
                            : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>

                {audioMode === 'dual' && (
                  <div className="grid grid-cols-2 gap-1.5 pt-1">
                    <button
                      type="button"
                      disabled={exporting}
                      onClick={() => setDualMixMode('mix')}
                      className={`h-8 rounded border text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                        dualMixMode === 'mix'
                          ? 'border-[#2563EB] bg-[#EFF6FF] dark:bg-[#2563EB]/20 text-[#2563EB] dark:text-[#60A5FA]'
                          : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832]'
                      }`}
                    >
                      混合输出
                    </button>
                    <button
                      type="button"
                      disabled={exporting}
                      onClick={() => setDualMixMode('lr')}
                      className={`h-8 rounded border text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                        dualMixMode === 'lr'
                          ? 'border-[#2563EB] bg-[#EFF6FF] dark:bg-[#2563EB]/20 text-[#2563EB] dark:text-[#60A5FA]'
                          : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832]'
                      }`}
                    >
                      左伴右唱
                    </button>
                  </div>
                )}
              </>
            ) : (
              <div className="text-xs text-[#64748B] dark:text-[#94A3B8] py-1">
                未绑定音轨，将生成静音视频
              </div>
            )}
          </div>

          {/* Style Preset */}
          <div className="space-y-2">
            <div className="text-xs font-semibold">样式</div>
            <div className="grid grid-cols-2 gap-1.5">
              {STYLE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  disabled={exporting}
                  onClick={() => setStylePreset(opt.id)}
                  className={`h-9 rounded border text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                    stylePreset === opt.id
                      ? 'border-[#2563EB] bg-[#2563EB] text-white'
                      : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Resolution & FPS */}
          <div className="space-y-2">
            <div className="text-xs font-semibold">画面</div>
            <div className="grid grid-cols-3 gap-1.5">
              {RESOLUTION_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  disabled={exporting}
                  onClick={() => setResolution(opt.id)}
                  className={`h-8 rounded border text-[11px] font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                    resolution === opt.id
                      ? 'border-[#2563EB] bg-[#2563EB] text-white'
                      : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-1.5 pt-1">
              {([30, 60] as LyricVideoFps[]).map((f) => (
                <button
                  key={f}
                  type="button"
                  disabled={exporting}
                  onClick={() => setFps(f)}
                  className={`h-8 rounded border text-xs font-medium font-mono-tabular whitespace-nowrap shrink-0 cursor-pointer ${
                    fps === f
                      ? 'border-[#2563EB] bg-[#EFF6FF] dark:bg-[#2563EB]/20 text-[#2563EB] dark:text-[#60A5FA]'
                      : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832]'
                  }`}
                >
                  {f}fps
                </button>
              ))}
            </div>
          </div>

          {/* Range */}
          <div className="space-y-2">
            <div className="text-xs font-semibold">范围</div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={exporting}
                onClick={() => setRangeMode('full')}
                className={`h-8 rounded border text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  rangeMode === 'full'
                    ? 'border-[#2563EB] bg-[#2563EB] text-white'
                    : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832]'
                }`}
              >
                整首
              </button>
              <button
                type="button"
                disabled={exporting}
                onClick={() => setRangeMode('custom')}
                className={`h-8 rounded border text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  rangeMode === 'custom'
                    ? 'border-[#2563EB] bg-[#2563EB] text-white'
                    : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832]'
                }`}
              >
                片段
              </button>
            </div>
            {rangeMode === 'custom' && (
              <div className="grid grid-cols-2 gap-2 pt-1">
                <label className="space-y-1">
                  <span className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">起始秒</span>
                  <input
                    type="number"
                    min={0}
                    max={Math.max(0, totalSongSec - 1)}
                    step={1}
                    disabled={exporting}
                    value={customStartSec}
                    onChange={(e) => setCustomStartSec(Math.max(0, Number(e.target.value) || 0))}
                    className="w-full h-8 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#111418] text-xs font-mono-tabular"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">结束秒</span>
                  <input
                    type="number"
                    min={1}
                    max={totalSongSec}
                    step={1}
                    disabled={exporting}
                    value={customEndSec}
                    onChange={(e) => setCustomEndSec(Math.max(1, Number(e.target.value) || 1))}
                    className="w-full h-8 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#111418] text-xs font-mono-tabular"
                  />
                </label>
              </div>
            )}
          </div>

          {/* Background */}
          <div className="space-y-2">
            <div className="text-xs font-semibold">背景</div>
            <div className="flex items-center gap-2">
              <input
                type="color"
                value={bgColor}
                disabled={exporting}
                onChange={(e) => setBgColor(e.target.value)}
                className="w-9 h-8 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-transparent cursor-pointer shrink-0"
              />
              {['#000000', '#0F172A', '#FFFFFF'].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  disabled={exporting}
                  onClick={() => setBgColor(preset)}
                  className={`h-8 w-8 rounded border cursor-pointer shrink-0 ${
                    bgColor.toLowerCase() === preset.toLowerCase()
                      ? 'border-[#2563EB] ring-1 ring-[#2563EB]'
                      : 'border-[#CBD5E1] dark:border-[#475569]'
                  }`}
                  style={{ backgroundColor: preset }}
                  title={preset}
                />
              ))}
              <button
                type="button"
                disabled={exporting}
                onClick={() => bgFileInputRef.current?.click()}
                className="flex-1 h-8 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer"
              >
                <ImagePlus className="w-3.5 h-3.5" />
                <span>背景图</span>
              </button>
            </div>

            {bgImage && (
              <div className="space-y-2 pt-1">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="truncate text-[#64748B] dark:text-[#94A3B8]">{bgImageName}</span>
                  <button
                    type="button"
                    disabled={exporting}
                    onClick={handleClearBackgroundImage}
                    className="h-6 px-1.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] flex items-center gap-0.5 text-[11px] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                    <span>清除</span>
                  </button>
                </div>
                <label className="flex items-center gap-2">
                  <span className="text-[11px] text-[#64748B] dark:text-[#94A3B8] whitespace-nowrap shrink-0">
                    压暗
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={0.85}
                    step={0.05}
                    disabled={exporting}
                    value={bgDimOpacity}
                    onChange={(e) => setBgDimOpacity(parseFloat(e.target.value))}
                    className="flex-1 accent-[#2563EB]"
                  />
                  <span className="text-[11px] font-mono-tabular w-8 text-right shrink-0">
                    {Math.round(bgDimOpacity * 100)}%
                  </span>
                </label>
              </div>
            )}
          </div>

          {/* Colors */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold">文字颜色</span>
              <button
                type="button"
                disabled={exporting}
                onClick={() => {
                  setBgColor(PREVIEW_DEFAULT_COLORS.bg);
                  setColors({ ...PREVIEW_DEFAULT_COLORS });
                  setTextStroke(false);
                }}
                className="h-6 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-[11px] font-medium whitespace-nowrap shrink-0 cursor-pointer"
              >
                黑底白字
              </button>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <label className="space-y-1">
                <span className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">未唱</span>
                <input
                  type="color"
                  disabled={exporting}
                  value={colors.upcoming}
                  onChange={(e) => setColors((prev) => ({ ...prev, upcoming: e.target.value }))}
                  className="w-full h-8 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-transparent cursor-pointer"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">演唱中</span>
                <input
                  type="color"
                  disabled={exporting}
                  value={colors.active}
                  onChange={(e) => setColors((prev) => ({ ...prev, active: e.target.value }))}
                  className="w-full h-8 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-transparent cursor-pointer"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">已唱</span>
                <input
                  type="color"
                  disabled={exporting}
                  value={colors.sung}
                  onChange={(e) => setColors((prev) => ({ ...prev, sung: e.target.value }))}
                  className="w-full h-8 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-transparent cursor-pointer"
                />
              </label>
            </div>
          </div>

          {/* Font Size & Stroke */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold">字号</span>
              <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                {fontSize}
              </span>
            </div>
            <input
              type="range"
              min={24}
              max={88}
              step={2}
              disabled={exporting}
              value={fontSize}
              onChange={(e) => setFontSize(parseInt(e.target.value, 10))}
              className="w-full accent-[#2563EB]"
            />
            <label className="flex items-center gap-2 pt-1 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={textStroke}
                disabled={exporting}
                onChange={(e) => setTextStroke(e.target.checked)}
                className="accent-[#2563EB]"
              />
              <span className="text-xs">文字阴影</span>
            </label>
          </div>
        </aside>
      </div>
    </div>
  );
}
