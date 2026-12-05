import { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { GlobalDefaults, ProgramItem } from '../types/program';
import { getMediaObjectUrl } from '../services/mediaStore';

interface MediaStageProps {
  item: ProgramItem | null;
  defaults: GlobalDefaults;
  isPlaying: boolean;
  forceFallback?: boolean;
  transitionTrigger?: number;
  seekRequest?: { time: number; seq: number } | null;
  onTimeUpdate?: (currentTime: number, effectiveDuration: number) => void;
  onEnded?: () => void;
  onErrorFallback?: (reason: string) => void;
}

export function MediaStage({
  item,
  defaults,
  isPlaying,
  forceFallback = false,
  transitionTrigger = 0,
  seekRequest,
  onTimeUpdate,
  onEnded,
  onErrorFallback,
}: MediaStageProps) {
  const [primaryUrl, setPrimaryUrl] = useState<string | null>(null);
  const [fallbackUrl, setFallbackUrl] = useState<string | null>(null);
  const [primaryFailed, setPrimaryFailed] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    let cancelled = false;
    setPrimaryFailed(false);
    setPrimaryUrl(null);
    setFallbackUrl(null);

    if (!item) return;

    (async () => {
      if (item.mediaId) {
        const url = await getMediaObjectUrl(item.mediaId);
        if (!cancelled) {
          if (url) {
            setPrimaryUrl(url);
          } else if (item.type !== 'blank') {
            setPrimaryFailed(true);
            onErrorFallback?.('主素材缺失，已启用兜底');
          }
        }
      } else if (item.type !== 'blank') {
        if (!cancelled) {
          setPrimaryFailed(true);
        }
      }

      if (item.fallbackMediaId) {
        const fbUrl = await getMediaObjectUrl(item.fallbackMediaId);
        if (!cancelled && fbUrl) {
          setFallbackUrl(fbUrl);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [item?.id, item?.mediaId, item?.fallbackMediaId]);

  // Sync play/pause & volume
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !item || item.type !== 'video') return;
    v.volume = Math.max(0, Math.min(1, item.volume / 100));
    v.muted = item.muted;

    if (isPlaying) {
      v.play().catch(() => {
        // Autoplay restriction fallback
      });
    } else {
      v.pause();
    }
  }, [isPlaying, item?.id, item?.volume, item?.muted, primaryUrl]);

  // Handle seek request from studio scrub bar
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !seekRequest || !item || item.type !== 'video') return;
    const minT = Math.max(0, item.startTime || 0);
    const natural = v.duration && Number.isFinite(v.duration) ? v.duration : item.naturalDuration || item.duration;
    const maxT = item.endTime > minT ? Math.min(item.endTime, natural) : natural;
    const target = Math.max(minT, Math.min(maxT, seekRequest.time));
    v.currentTime = target;
  }, [seekRequest?.seq]);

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

  const useFallback = forceFallback || primaryFailed;
  const stageBg = useFallback ? item.fallbackBgColor || '#000000' : item.bgColor || defaults.bgColor;
  const objectFitClass = item.fitMode === 'cover' ? 'object-cover' : 'object-contain';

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

  return (
    <div
      className="relative w-full h-full overflow-hidden select-none"
      style={{ backgroundColor: stageBg }}
    >
      <AnimatePresence mode="wait">
        <motion.div
          key={stageKey}
          initial={variants.initial}
          animate={variants.animate}
          exit={variants.exit}
          transition={{ duration: transitionDur, ease: [0.16, 1, 0.3, 1] }}
          className="w-full h-full flex items-center justify-center"
        >
          {useFallback ? (
            fallbackUrl ? (
              <img
                src={fallbackUrl}
                alt={item.fallbackMediaName || item.name}
                className={`w-full h-full ${objectFitClass}`}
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
          ) : item.type === 'blank' ? (
            <div className="w-full h-full" style={{ backgroundColor: stageBg }} />
          ) : item.type === 'video' ? (
            primaryUrl ? (
              <video
                ref={videoRef}
                src={primaryUrl}
                playsInline
                className={`w-full h-full ${objectFitClass}`}
                onLoadedMetadata={(e) => {
                  const v = e.currentTarget;
                  const start = Math.max(0, item.startTime || 0);
                  if (start > 0 && v.currentTime < start) {
                    v.currentTime = start;
                  }
                  const natural = v.duration && Number.isFinite(v.duration) ? v.duration : item.duration;
                  const end = item.endTime > start ? Math.min(item.endTime, natural) : natural;
                  onTimeUpdate?.(v.currentTime, Math.max(0.1, end - start));
                  if (isPlaying) {
                    v.play().catch(() => {});
                  }
                }}
                onTimeUpdate={(e) => {
                  const v = e.currentTarget;
                  const start = Math.max(0, item.startTime || 0);
                  const natural = v.duration && Number.isFinite(v.duration) ? v.duration : item.duration;
                  const end = item.endTime > start ? Math.min(item.endTime, natural) : natural;
                  onTimeUpdate?.(v.currentTime, Math.max(0.1, end - start));

                  if (v.currentTime >= end - 0.08) {
                    if (item.loop) {
                      v.currentTime = start;
                      v.play().catch(() => {});
                    } else {
                      v.pause();
                      onEnded?.();
                    }
                  }
                }}
                onEnded={() => {
                  const v = videoRef.current;
                  if (item.loop && v) {
                    v.currentTime = Math.max(0, item.startTime || 0);
                    v.play().catch(() => {});
                  } else {
                    onEnded?.();
                  }
                }}
                onError={() => {
                  setPrimaryFailed(true);
                  onErrorFallback?.('视频解码失败，已切至备用');
                }}
              />
            ) : null
          ) : primaryUrl ? (
            <img
              src={primaryUrl}
              alt={item.name}
              className={`w-full h-full ${objectFitClass}`}
              onError={() => {
                setPrimaryFailed(true);
                onErrorFallback?.('图片加载失败，已切至备用');
              }}
            />
          ) : null}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}
