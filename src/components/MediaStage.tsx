import { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  GlobalDefaults,
  ProgramItem,
  ProgramLayer,
  getProgramLayers,
} from '../types/program';
import {
  fetchAndCacheCompatMedia,
  getMediaObjectUrl,
  getServerCompatMediaUrl,
  getServerRawMediaUrl,
  isPreferCompat,
  markPreferCompat,
} from '../services/mediaStore';

export interface LayerRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

interface MediaStageProps {
  item: ProgramItem | null;
  defaults: GlobalDefaults;
  isPlaying: boolean;
  forceFallback?: boolean;
  transitionTrigger?: number;
  seekRequest?: { time: number; seq: number; layerId?: string } | null;
  masterVolume?: number;
  masterMuted?: boolean;
  brightness?: number;
  fitModeOverride?: 'auto' | 'contain' | 'cover';
  blackout?: boolean;
  previewMuted?: boolean;
  mediaRefreshKey?: number;
  onTimeUpdate?: (currentTime: number, effectiveDuration: number) => void;
  onEnded?: () => void;
  onErrorFallback?: (reason: string) => void;
  // OBS Interactive Canvas Editing Props
  editable?: boolean;
  selectedLayerId?: string | null;
  onSelectLayer?: (layerId: string) => void;
  onCommitLayerRect?: (layerId: string, rect: LayerRect) => void;
  onLayerContextMenu?: (e: React.MouseEvent, layerId: string) => void;
  onDropFilesOnStage?: (files: FileList, xPct: number, yPct: number) => void;
  onDropAssetIdOnStage?: (assetId: string, xPct: number, yPct: number) => void;
}

interface LayerRendererProps {
  layer: ProgramLayer;
  isPlaying: boolean;
  isPrimaryTimeDriver: boolean;
  masterVolume: number;
  masterMuted: boolean;
  fitModeOverride: 'auto' | 'contain' | 'cover';
  mediaRefreshKey: number;
  seekRequest?: { time: number; seq: number; layerId?: string } | null;
  onTimeUpdate?: (currentTime: number, effectiveDuration: number) => void;
  onPrimaryEnded?: () => void;
  onMediaError?: (reason: string) => void;
}

type VideoRecoveryStage = 'default' | 'server_raw' | 'server_compat' | 'failed';

function LayerContent({
  layer,
  isPlaying,
  isPrimaryTimeDriver,
  masterVolume,
  masterMuted,
  fitModeOverride,
  mediaRefreshKey,
  seekRequest,
  onTimeUpdate,
  onPrimaryEnded,
  onMediaError,
}: LayerRendererProps) {
  const [url, setUrl] = useState<string | null>(null);
  const [stage, setStage] = useState<VideoRecoveryStage>('default');
  const [adapting, setAdapting] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    let cancelled = false;
    setUrl(null);
    setStage('default');
    setAdapting(false);
    if (layer.type === 'color' || !layer.mediaId) return;

    (async () => {
      const objUrl = await getMediaObjectUrl(layer.mediaId);
      if (!cancelled) {
        if (objUrl) {
          setUrl(objUrl);
          if (layer.mediaId && isPreferCompat(layer.mediaId)) {
            setStage('server_compat');
          }
        } else {
          onMediaError?.(`素材缺失：${layer.name}`);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [layer.id, layer.mediaId, layer.type, mediaRefreshKey]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v || layer.type !== 'video') return;
    const effectiveVol = (layer.volume / 100) * (masterVolume / 100);
    v.volume = Math.max(0, Math.min(1, effectiveVol));
    v.muted = layer.muted || masterMuted;

    if (isPlaying) {
      v.play().catch(() => {});
    } else {
      v.pause();
    }
  }, [isPlaying, layer.id, layer.volume, layer.muted, masterVolume, masterMuted, url]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v || !seekRequest || layer.type !== 'video') return;
    if (seekRequest.layerId && seekRequest.layerId !== layer.id) return;
    if (!seekRequest.layerId && !isPrimaryTimeDriver) return;

    const minT = Math.max(0, layer.startTime || 0);
    const natural =
      v.duration && Number.isFinite(v.duration)
        ? v.duration
        : layer.naturalDuration || 10;
    const maxT = layer.endTime > minT ? Math.min(layer.endTime, natural) : natural;
    try {
      v.currentTime = Math.max(minT, Math.min(Math.max(0, maxT - 0.05), seekRequest.time));
    } catch {
      // Ignore seek before metadata ready
    }
  }, [seekRequest?.seq]);

  const handleVideoDecodeError = async (videoEl: HTMLVideoElement) => {
    if (adapting || stage === 'failed') return;
    const mediaId = layer.mediaId;
    const errCode = videoEl.error?.code;

    if (!mediaId) {
      setStage('failed');
      onMediaError?.(`视频解码失败：${layer.name}`);
      return;
    }

    const rawServerUrl = getServerRawMediaUrl(mediaId);
    const compatServerUrl = getServerCompatMediaUrl(mediaId);

    const isCodecOrFormatError =
      errCode === MediaError.MEDIA_ERR_DECODE ||
      errCode === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED;

    if (stage === 'default' && !isCodecOrFormatError && rawServerUrl && url !== rawServerUrl) {
      setStage('server_raw');
      setUrl(rawServerUrl);
      return;
    }

    if ((stage === 'default' || stage === 'server_raw') && compatServerUrl) {
      setStage('server_compat');
      setAdapting(true);
      setUrl(null);
      try {
        const cachedCompatUrl = await fetchAndCacheCompatMedia(
          mediaId,
          layer.mediaName || layer.name
        );
        if (cachedCompatUrl) {
          setAdapting(false);
          setUrl(cachedCompatUrl);
          return;
        }
      } catch {
        // Fall back to direct streaming compat URL
      }
      setAdapting(false);
      setUrl(compatServerUrl);
      return;
    }

    setAdapting(false);
    setStage('failed');
    onMediaError?.(`视频解码失败：${layer.name}`);
  };

  const resolvedFit = fitModeOverride === 'auto' ? layer.fitMode : fitModeOverride;
  const objectFitClass = resolvedFit === 'cover' ? 'object-cover' : 'object-contain';

  if (layer.type === 'color') {
    return <div className="w-full h-full" style={{ backgroundColor: layer.color }} />;
  }

  if (layer.type === 'video') {
    if (!url && !adapting) return null;
    return (
      <div className="relative w-full h-full">
        {url && (
          <video
            key={`${layer.id}_${stage}`}
            ref={videoRef}
            src={url}
            playsInline
            preload={isPlaying ? 'auto' : 'metadata'}
            className={`w-full h-full ${objectFitClass} pointer-events-none`}
            onLoadedMetadata={(e) => {
              const v = e.currentTarget;
              setAdapting(false);
              if (stage === 'server_compat' && layer.mediaId) {
                markPreferCompat(layer.mediaId);
              }
              const natural =
                v.duration && Number.isFinite(v.duration)
                  ? v.duration
                  : layer.naturalDuration || 10;
              const start = Math.max(0, Math.min(layer.startTime || 0, Math.max(0, natural - 0.1)));
              if (start > 0 && v.currentTime < start) {
                try {
                  v.currentTime = start;
                } catch {
                  // Ignore seek errors on early metadata
                }
              }
              const end = layer.endTime > start ? Math.min(layer.endTime, natural) : natural;
              if (isPrimaryTimeDriver) {
                onTimeUpdate?.(v.currentTime, Math.max(0.1, end - start));
              }
              if (isPlaying) {
                v.play().catch(() => {});
              }
            }}
            onTimeUpdate={(e) => {
              const v = e.currentTarget;
              const start = Math.max(0, layer.startTime || 0);
              const natural =
                v.duration && Number.isFinite(v.duration)
                  ? v.duration
                  : layer.naturalDuration || 10;
              const end = layer.endTime > start ? Math.min(layer.endTime, natural) : natural;
              if (isPrimaryTimeDriver) {
                onTimeUpdate?.(v.currentTime, Math.max(0.1, end - start));
              }
              if (v.currentTime >= end - 0.08) {
                if (layer.loop) {
                  v.currentTime = start;
                  v.play().catch(() => {});
                } else {
                  v.pause();
                  if (isPrimaryTimeDriver) {
                    onPrimaryEnded?.();
                  }
                }
              }
            }}
            onEnded={() => {
              const v = videoRef.current;
              if (layer.loop && v) {
                v.currentTime = Math.max(0, layer.startTime || 0);
                v.play().catch(() => {});
              } else if (isPrimaryTimeDriver) {
                onPrimaryEnded?.();
              }
            }}
            onError={(e) => {
              void handleVideoDecodeError(e.currentTarget);
            }}
          />
        )}
        {adapting && (
          <div className="absolute inset-0 bg-[#0A0C10]/80 flex items-center justify-center text-xs text-[#94A3B8]">
            正在适配视频编码...
          </div>
        )}
      </div>
    );
  }

  if (!url) return null;
  return (
    <img
      src={url}
      alt={layer.name}
      draggable={false}
      className={`w-full h-full ${objectFitClass} pointer-events-none`}
      onError={() => onMediaError?.(`图片加载失败：${layer.name}`)}
    />
  );
}

const SNAP_THRESHOLD = 1.6;

function snapValue(val: number, targets: number[]): { value: number; snapped: number | null } {
  for (const t of targets) {
    if (Math.abs(val - t) <= SNAP_THRESHOLD) {
      return { value: t, snapped: t };
    }
  }
  return { value: val, snapped: null };
}

export function MediaStage({
  item,
  defaults,
  isPlaying,
  forceFallback = false,
  transitionTrigger = 0,
  seekRequest,
  masterVolume = 100,
  masterMuted = false,
  brightness = 100,
  fitModeOverride = 'auto',
  blackout = false,
  previewMuted = false,
  mediaRefreshKey = 0,
  onTimeUpdate,
  onEnded,
  onErrorFallback,
  editable = false,
  selectedLayerId = null,
  onSelectLayer,
  onCommitLayerRect,
  onLayerContextMenu,
  onDropFilesOnStage,
  onDropAssetIdOnStage,
}: MediaStageProps) {
  const [fallbackUrl, setFallbackUrl] = useState<string | null>(null);
  const [primaryFailed, setPrimaryFailed] = useState(false);

  // Interactive OBS transform state
  const stageRef = useRef<HTMLDivElement>(null);
  const [activeDrag, setActiveDrag] = useState<{
    layerId: string;
    mode: 'move' | ResizeHandle;
    startClientX: number;
    startClientY: number;
    originRect: LayerRect;
    currentRect: LayerRect;
    aspectRatio: number;
  } | null>(null);

  const [snapGuides, setSnapGuides] = useState<{ x: number | null; y: number | null }>({
    x: null,
    y: null,
  });

  useEffect(() => {
    let cancelled = false;
    setPrimaryFailed(false);
    setFallbackUrl(null);
    if (!item?.fallbackMediaId) return;

    (async () => {
      const fbUrl = await getMediaObjectUrl(item.fallbackMediaId);
      if (!cancelled && fbUrl) {
        setFallbackUrl(fbUrl);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [item?.id, item?.fallbackMediaId]);

  // Pointer move & release for OBS transformation
  useEffect(() => {
    if (!activeDrag) return;

    const onMouseMove = (e: MouseEvent) => {
      const box = stageRef.current?.getBoundingClientRect();
      if (!box || box.width <= 0 || box.height <= 0) return;

      const dxPct = ((e.clientX - activeDrag.startClientX) / box.width) * 100;
      const dyPct = ((e.clientY - activeDrag.startClientY) / box.height) * 100;
      const o = activeDrag.originRect;
      let next: LayerRect = { ...o };
      let guideX: number | null = null;
      let guideY: number | null = null;

      if (activeDrag.mode === 'move') {
        let nx = o.x + dxPct;
        let ny = o.y + dyPct;

        // Snap targets: canvas boundaries & center
        const snapLeft = snapValue(nx, [0]);
        const snapCenterX = snapValue(nx + o.width / 2, [50]);
        const snapRight = snapValue(nx + o.width, [100]);
        if (snapLeft.snapped !== null) {
          nx = snapLeft.value;
          guideX = snapLeft.snapped;
        } else if (snapCenterX.snapped !== null) {
          nx = snapCenterX.value - o.width / 2;
          guideX = snapCenterX.snapped;
        } else if (snapRight.snapped !== null) {
          nx = snapRight.value - o.width;
          guideX = snapRight.snapped;
        }

        const snapTop = snapValue(ny, [0]);
        const snapCenterY = snapValue(ny + o.height / 2, [50]);
        const snapBottom = snapValue(ny + o.height, [100]);
        if (snapTop.snapped !== null) {
          ny = snapTop.value;
          guideY = snapTop.snapped;
        } else if (snapCenterY.snapped !== null) {
          ny = snapCenterY.value - o.height / 2;
          guideY = snapCenterY.snapped;
        } else if (snapBottom.snapped !== null) {
          ny = snapBottom.value - o.height;
          guideY = snapBottom.snapped;
        }

        next = {
          x: Math.round(nx * 10) / 10,
          y: Math.round(ny * 10) / 10,
          width: o.width,
          height: o.height,
        };
      } else {
        const mode = activeDrag.mode;
        let left = o.x;
        let top = o.y;
        let right = o.x + o.width;
        let bottom = o.y + o.height;

        if (mode.includes('w')) left = Math.min(right - 4, o.x + dxPct);
        if (mode.includes('e')) right = Math.max(left + 4, o.x + o.width + dxPct);
        if (mode.includes('n')) top = Math.min(bottom - 4, o.y + dyPct);
        if (mode.includes('s')) bottom = Math.max(top + 4, o.y + o.height + dyPct);

        let w = right - left;
        let h = bottom - top;

        // Shift key to preserve original aspect ratio
        if (e.shiftKey && activeDrag.aspectRatio > 0) {
          if (mode === 'e' || mode === 'w') {
            h = w / activeDrag.aspectRatio;
            bottom = top + h;
          } else if (mode === 'n' || mode === 's') {
            w = h * activeDrag.aspectRatio;
            right = left + w;
          } else {
            // Diagonal corner handles
            const currentRatio = w / h;
            if (currentRatio > activeDrag.aspectRatio) {
              w = h * activeDrag.aspectRatio;
              if (mode.includes('w')) left = right - w;
              else right = left + w;
            } else {
              h = w / activeDrag.aspectRatio;
              if (mode.includes('n')) top = bottom - h;
              else bottom = top + h;
            }
          }
        }

        next = {
          x: Math.round(left * 10) / 10,
          y: Math.round(top * 10) / 10,
          width: Math.round(w * 10) / 10,
          height: Math.round(h * 10) / 10,
        };
      }

      setSnapGuides({ x: guideX, y: guideY });
      setActiveDrag((prev) => (prev ? { ...prev, currentRect: next } : null));
    };

    const onMouseUp = () => {
      onCommitLayerRect?.(activeDrag.layerId, activeDrag.currentRect);
      setActiveDrag(null);
      setSnapGuides({ x: null, y: null });
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, [activeDrag, onCommitLayerRect]);

  if (!item) {
    return (
      <div className="w-full h-full bg-[#0A0C10] flex items-center justify-center text-sm text-[#64748B]">
        未选择节目
      </div>
    );
  }

  const transitionType = item.inheritGlobalTransition
    ? defaults.transitionType
    : item.transitionType;
  const transitionDur =
    transitionType === 'none'
      ? 0
      : item.inheritGlobalTransition
        ? defaults.transitionDuration
        : item.transitionDuration;

  const layers = getProgramLayers(item);
  const useFallback = forceFallback || primaryFailed;
  const stageBg = useFallback ? item.fallbackBgColor || '#000000' : item.bgColor || defaults.bgColor;

  const primaryVideoLayer =
    layers.find((l) => l.visible && l.type === 'video' && l.id === selectedLayerId) ||
    layers.find((l) => l.visible && l.type === 'video') ||
    null;

  const getMotionVariants = () => {
    switch (transitionType) {
      case 'slide':
        return {
          initial: { opacity: 0, x: 48 },
          animate: { opacity: 1, x: 0 },
          exit: { opacity: 0, x: -48 },
        };
      case 'dissolve':
        return {
          initial: { opacity: 0, scale: 1.02 },
          animate: { opacity: 1, scale: 1 },
          exit: { opacity: 0, scale: 0.99 },
        };
      case 'fade':
        return {
          initial: { opacity: 0 },
          animate: { opacity: 1 },
          exit: { opacity: 0 },
        };
      case 'none':
      default:
        return {
          initial: { opacity: 1 },
          animate: { opacity: 1 },
          exit: { opacity: 1 },
        };
    }
  };

  const variants = getMotionVariants();
  const stageKey = `${item.id}_${transitionTrigger}_${useFallback ? 'fb' : 'pri'}`;

  const renderHandles = (layer: ProgramLayer, rect: LayerRect) => {
    if (!editable || layer.id !== selectedLayerId || layer.locked || useFallback) return null;
    const handles: { id: ResizeHandle; cls: string }[] = [
      { id: 'nw', cls: '-top-1.5 -left-1.5 cursor-nwse-resize' },
      { id: 'n', cls: '-top-1.5 left-1/2 -translate-x-1/2 cursor-ns-resize' },
      { id: 'ne', cls: '-top-1.5 -right-1.5 cursor-nesw-resize' },
      { id: 'e', cls: 'top-1/2 -translate-y-1/2 -right-1.5 cursor-ew-resize' },
      { id: 'se', cls: '-bottom-1.5 -right-1.5 cursor-nwse-resize' },
      { id: 's', cls: '-bottom-1.5 left-1/2 -translate-x-1/2 cursor-ns-resize' },
      { id: 'sw', cls: '-bottom-1.5 -left-1.5 cursor-nesw-resize' },
      { id: 'w', cls: 'top-1/2 -translate-y-1/2 -left-1.5 cursor-ew-resize' },
    ];
    return handles.map((h) => (
      <div
        key={h.id}
        onMouseDown={(e) => {
          e.stopPropagation();
          e.preventDefault();
          setActiveDrag({
            layerId: layer.id,
            mode: h.id,
            startClientX: e.clientX,
            startClientY: e.clientY,
            originRect: rect,
            currentRect: rect,
            aspectRatio: rect.height > 0 ? rect.width / rect.height : 1,
          });
        }}
        className={`absolute w-3 h-3 bg-[#FFFFFF] border-2 border-[#2563EB] rounded-xs z-20 ${h.cls}`}
      />
    ));
  };

  return (
    <div
      ref={stageRef}
      className="relative w-full h-full overflow-hidden select-none"
      style={{
        backgroundColor: blackout ? '#000000' : stageBg,
        filter: !blackout && brightness !== 100 ? `brightness(${brightness}%)` : undefined,
      }}
      onDragOver={(e) => {
        if (editable) {
          e.preventDefault();
        }
      }}
      onDrop={(e) => {
        if (!editable || !stageRef.current) return;
        e.preventDefault();
        const box = stageRef.current.getBoundingClientRect();
        const xPct = Math.max(0, Math.min(80, ((e.clientX - box.left) / box.width) * 100));
        const yPct = Math.max(0, Math.min(80, ((e.clientY - box.top) / box.height) * 100));

        // Check if an asset was dragged from internal asset picker
        const assetId = e.dataTransfer.getData('application/x-xinyitong-asset');
        if (assetId && onDropAssetIdOnStage) {
          onDropAssetIdOnStage(assetId, Math.round(xPct), Math.round(yPct));
          return;
        }

        // Check if files were dropped from external OS desktop
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0 && onDropFilesOnStage) {
          onDropFilesOnStage(e.dataTransfer.files, Math.round(xPct), Math.round(yPct));
        }
      }}
    >
      <AnimatePresence mode="wait">
        <motion.div
          key={stageKey}
          initial={variants.initial}
          animate={variants.animate}
          exit={variants.exit}
          transition={{ duration: transitionDur, ease: [0.16, 1, 0.3, 1] }}
          className="relative w-full h-full"
        >
          {useFallback ? (
            fallbackUrl ? (
              <img
                src={fallbackUrl}
                alt={item.fallbackMediaName || item.name}
                className="w-full h-full object-contain"
              />
            ) : (
              <div
                className="w-full h-full flex flex-col items-center justify-center px-6 text-center"
                style={{ backgroundColor: item.fallbackBgColor || '#0B0D11' }}
              >
                <span className="text-xs text-[#94A3B8] font-mono-tabular">
                  备用兜底画面
                </span>
                <span className="text-sm font-medium text-[#E2E8F0] mt-1">
                  {item.name}
                </span>
              </div>
            )
          ) : layers.length === 0 ? (
            <div
              className="w-full h-full flex flex-col items-center justify-center p-6 text-center"
              style={{ backgroundColor: stageBg }}
            >
              <span className="text-xs text-[#64748B] dark:text-[#94A3B8]">
                空白画布 · 可从素材库挑选或拖入素材
              </span>
            </div>
          ) : (
            layers.map((layer, idx) => {
              if (!layer.visible) return null;
              const isDraggingThis = activeDrag?.layerId === layer.id;
              const rect: LayerRect = isDraggingThis
                ? activeDrag.currentRect
                : {
                    x: layer.x,
                    y: layer.y,
                    width: layer.width,
                    height: layer.height,
                  };
              const isSelected = editable && layer.id === selectedLayerId;
              const zIndex = layers.length - idx;

              return (
                <div
                  key={layer.id}
                  style={{
                    left: `${rect.x}%`,
                    top: `${rect.y}%`,
                    width: `${rect.width}%`,
                    height: `${rect.height}%`,
                    opacity: Math.max(0, Math.min(1, layer.opacity / 100)),
                    zIndex,
                  }}
                  onMouseDown={(e) => {
                    if (!editable || e.button !== 0) return;
                    e.stopPropagation();
                    onSelectLayer?.(layer.id);
                    if (layer.locked) return;
                    setActiveDrag({
                      layerId: layer.id,
                      mode: 'move',
                      startClientX: e.clientX,
                      startClientY: e.clientY,
                      originRect: rect,
                      currentRect: rect,
                      aspectRatio: rect.height > 0 ? rect.width / rect.height : 1,
                    });
                  }}
                  onContextMenu={(e) => {
                    if (!editable || !onLayerContextMenu) return;
                    e.preventDefault();
                    e.stopPropagation();
                    onSelectLayer?.(layer.id);
                    onLayerContextMenu(e, layer.id);
                  }}
                  className={`absolute ${
                    editable
                      ? layer.locked
                        ? 'cursor-not-allowed'
                        : 'cursor-move'
                      : ''
                  } ${
                    isSelected
                      ? layer.locked
                        ? 'ring-2 ring-[#D97706]'
                        : 'ring-2 ring-[#2563EB]'
                      : editable
                        ? 'hover:ring-1 hover:ring-[#2563EB]/60'
                        : ''
                  }`}
                >
                  <div className="w-full h-full overflow-hidden">
                    <LayerContent
                      layer={layer}
                      isPlaying={isPlaying}
                      isPrimaryTimeDriver={primaryVideoLayer?.id === layer.id}
                      masterVolume={masterVolume}
                      masterMuted={masterMuted || previewMuted || blackout}
                      fitModeOverride={fitModeOverride}
                      mediaRefreshKey={mediaRefreshKey}
                      seekRequest={seekRequest}
                      onTimeUpdate={onTimeUpdate}
                      onPrimaryEnded={onEnded}
                      onMediaError={(msg) => {
                        if (layers.length <= 1) {
                          setPrimaryFailed(true);
                        }
                        onErrorFallback?.(msg);
                      }}
                    />
                  </div>
                  {renderHandles(layer, rect)}
                </div>
              );
            })
          )}
        </motion.div>
      </AnimatePresence>

      {blackout && (
        <div className="absolute inset-0 bg-[#000000] z-40 pointer-events-none" />
      )}

      {/* Snap Alignment Guides */}
      {editable && snapGuides.x !== null && (
        <div
          className="absolute top-0 bottom-0 w-px bg-[#2563EB] pointer-events-none z-30"
          style={{ left: `${snapGuides.x}%` }}
        />
      )}
      {editable && snapGuides.y !== null && (
        <div
          className="absolute left-0 right-0 h-px bg-[#2563EB] pointer-events-none z-30"
          style={{ top: `${snapGuides.y}%` }}
        />
      )}
    </div>
  );
}
