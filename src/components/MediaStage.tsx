import { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import Hls from 'hls.js';
import { CameraOff, Code2, Radio, Volume2 } from 'lucide-react';
import {
  GlobalDefaults,
  LyricSong,
  ProgramItem,
  ProgramLayer,
  createAccompanimentLayerIfNeeded,
  getEffectiveCueDuration,
  getLayerPlayEndTime,
  getLyricSongDurationSec,
  getProgramLayers,
  resolveLayerLyricSong,
  resolvePrimaryTimedLayer,
} from '../types/program';
import {
  fetchAndCacheCompatMedia,
  getMediaObjectUrl,
  getMediaRecord,
  getServerCompatMediaUrl,
  getServerHtmlBundleEntryUrl,
  getServerRawMediaUrl,
  isPreferCompat,
  markPreferCompat,
} from '../services/mediaStore';
import { subscribeLyricSongs } from '../services/lyricStore';
import {
  buildOfflineHtmlBundleSrcDoc,
  normalizeWebUrl,
} from '../services/htmlBundleHelper';
import { toneGenerator } from '../services/inputSourceStore';
import { LyricLayerView } from './LyricLayerView';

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
  lyricSyncMode?: 'live' | 'timeline';
  onTimeUpdate?: (currentTime: number, effectiveDuration: number) => void;
  onEnded?: () => void;
  onErrorFallback?: (reason: string) => void;
  onLayerMetadataDuration?: (layerId: string, naturalDuration: number) => void;
  // OBS Interactive Canvas Editing Props
  editable?: boolean;
  selectedLayerId?: string | null;
  onSelectLayer?: (layerId: string) => void;
  onCommitLayerRect?: (layerId: string, rect: LayerRect) => void;
  onLayerContextMenu?: (e: React.MouseEvent, layerId: string) => void;
  onDropFilesOnStage?: (files: FileList, xPct: number, yPct: number) => void;
  onDropAssetIdOnStage?: (assetId: string, xPct: number, yPct: number) => void;
  onDropInputSourceOnStage?: (sourceId: string, xPct: number, yPct: number) => void;
}

interface LayerRendererProps {
  layer: ProgramLayer;
  editable: boolean;
  isPlaying: boolean;
  isPrimaryTimeDriver: boolean;
  stageTimeSec: number;
  lyricSyncMode: 'live' | 'timeline';
  masterVolume: number;
  masterMuted: boolean;
  fitModeOverride: 'auto' | 'contain' | 'cover';
  mediaRefreshKey: number;
  unlockSeq: number;
  seekRequest?: { time: number; seq: number; layerId?: string } | null;
  onTimeUpdate?: (currentTime: number, effectiveDuration: number) => void;
  onPrimaryEnded?: () => void;
  onMediaError?: (reason: string) => void;
  onAutoplayBlocked?: (blocked: boolean) => void;
  onLayerMetadataDuration?: (layerId: string, naturalDuration: number) => void;
}

type VideoRecoveryStage = 'default' | 'server_raw' | 'server_compat' | 'failed';

function SmpteBarsPattern() {
  return (
    <div className="w-full h-full flex flex-col bg-[#131313] select-none pointer-events-none">
      {/* Upper 67%: 7 main color bars (75% amplitude) */}
      <div className="flex w-full" style={{ height: '67%' }}>
        <div className="flex-1 h-full" style={{ backgroundColor: '#C0C0C0' }} />
        <div className="flex-1 h-full" style={{ backgroundColor: '#C0C000' }} />
        <div className="flex-1 h-full" style={{ backgroundColor: '#00C0C0' }} />
        <div className="flex-1 h-full" style={{ backgroundColor: '#00C000' }} />
        <div className="flex-1 h-full" style={{ backgroundColor: '#C000C0' }} />
        <div className="flex-1 h-full" style={{ backgroundColor: '#C00000' }} />
        <div className="flex-1 h-full" style={{ backgroundColor: '#0000C0' }} />
      </div>
      {/* Middle 8%: Chroma phase reverse bars */}
      <div className="flex w-full" style={{ height: '8%' }}>
        <div className="flex-1 h-full" style={{ backgroundColor: '#0000C0' }} />
        <div className="flex-1 h-full" style={{ backgroundColor: '#131313' }} />
        <div className="flex-1 h-full" style={{ backgroundColor: '#C000C0' }} />
        <div className="flex-1 h-full" style={{ backgroundColor: '#131313' }} />
        <div className="flex-1 h-full" style={{ backgroundColor: '#00C0C0' }} />
        <div className="flex-1 h-full" style={{ backgroundColor: '#131313' }} />
        <div className="flex-1 h-full" style={{ backgroundColor: '#C0C0C0' }} />
      </div>
      {/* Bottom 25%: -I, 100% White, +Q, Black, PLUGE, Black */}
      <div className="flex w-full" style={{ height: '25%' }}>
        <div className="h-full" style={{ width: '17.85%', backgroundColor: '#00214C' }} />
        <div className="h-full" style={{ width: '17.85%', backgroundColor: '#FFFFFF' }} />
        <div className="h-full" style={{ width: '17.85%', backgroundColor: '#32006A' }} />
        <div className="h-full" style={{ width: '17.85%', backgroundColor: '#131313' }} />
        <div className="h-full flex" style={{ width: '14.3%' }}>
          <div className="flex-1 h-full" style={{ backgroundColor: '#090909' }} />
          <div className="flex-1 h-full" style={{ backgroundColor: '#131313' }} />
          <div className="flex-1 h-full" style={{ backgroundColor: '#1D1D1D' }} />
        </div>
        <div className="h-full" style={{ width: '14.3%', backgroundColor: '#131313' }} />
      </div>
    </div>
  );
}

function LayerContent({
  layer,
  editable,
  isPlaying,
  isPrimaryTimeDriver,
  stageTimeSec,
  lyricSyncMode,
  masterVolume,
  masterMuted,
  fitModeOverride,
  mediaRefreshKey,
  unlockSeq,
  seekRequest,
  onTimeUpdate,
  onPrimaryEnded,
  onMediaError,
  onAutoplayBlocked,
  onLayerMetadataDuration,
}: LayerRendererProps) {
  const [url, setUrl] = useState<string | null>(null);
  const [stage, setStage] = useState<VideoRecoveryStage>('default');
  const [adapting, setAdapting] = useState(false);
  const [deviceError, setDeviceError] = useState<string | null>(null);
  const [streamStatus, setStreamStatus] = useState<'connecting' | 'live' | 'error'>('connecting');
  const [streamErrorMsg, setStreamErrorMsg] = useState<string | null>(null);
  const [htmlFrameSrc, setHtmlFrameSrc] = useState<string | null>(null);
  const [htmlSrcDoc, setHtmlSrcDoc] = useState<string | null>(null);
  const [htmlError, setHtmlError] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const deviceVideoRef = useRef<HTMLVideoElement>(null);
  const streamVideoRef = useRef<HTMLVideoElement>(null);

  // 1. Local file resolution (video / image / audio)
  useEffect(() => {
    let cancelled = false;
    setUrl(null);
    setStage('default');
    setAdapting(false);
    if (
      layer.type !== 'video' &&
      layer.type !== 'image' &&
      layer.type !== 'audio'
    ) {
      return;
    }
    if (!layer.mediaId) return;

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

  // 2. Sync volume, mute & playback state for video/audio/stream
  useEffect(() => {
    const effectiveVol = Math.max(0, Math.min(1, (layer.volume / 100) * (masterVolume / 100)));
    const isMuted = layer.muted || masterMuted;

    if (layer.type === 'video' && videoRef.current) {
      const v = videoRef.current;
      v.volume = effectiveVol;
      v.muted = isMuted;
      if (isPlaying) {
        if (stageTimeSec > 0.3 && Math.abs(v.currentTime - stageTimeSec) > 0.8 && v.readyState >= 1) {
          try {
            v.currentTime = stageTimeSec;
          } catch {
            // Ignore seek failure
          }
        }
        v.play()
          .then(() => {
            onAutoplayBlocked?.(false);
          })
          .catch((err) => {
            if (err && (err as { name?: string }).name === 'NotAllowedError') {
              onAutoplayBlocked?.(true);
            }
          });
      } else {
        v.pause();
        onAutoplayBlocked?.(false);
      }
    } else if (layer.type === 'audio' && audioRef.current) {
      const a = audioRef.current;
      a.volume = effectiveVol;
      a.muted = isMuted;
      if (isPlaying) {
        if (stageTimeSec > 0.3 && Math.abs(a.currentTime - stageTimeSec) > 0.8 && a.readyState >= 1) {
          try {
            a.currentTime = stageTimeSec;
          } catch {
            // Ignore seek failure
          }
        }
        a.play()
          .then(() => {
            onAutoplayBlocked?.(false);
          })
          .catch((err) => {
            if (err && (err as { name?: string }).name === 'NotAllowedError') {
              onAutoplayBlocked?.(true);
            }
          });
      } else {
        a.pause();
        onAutoplayBlocked?.(false);
      }
    } else if (layer.type === 'stream' && streamVideoRef.current) {
      const s = streamVideoRef.current;
      s.volume = effectiveVol;
      s.muted = isMuted;
    }
  }, [isPlaying, layer.id, layer.type, layer.volume, layer.muted, masterVolume, masterMuted, url, unlockSeq]);

  // 3. Seek synchronization for video / audio
  useEffect(() => {
    if (!seekRequest) return;
    if (seekRequest.layerId && seekRequest.layerId !== layer.id) return;
    if (!seekRequest.layerId && !isPrimaryTimeDriver) return;

    const el = layer.type === 'video' ? videoRef.current : layer.type === 'audio' ? audioRef.current : null;
    if (!el) return;

    const minT = Math.max(0, layer.startTime || 0);
    const natural =
      el.duration && Number.isFinite(el.duration)
        ? el.duration
        : layer.naturalDuration || 0;
    const rawEnd = getLayerPlayEndTime(layer, natural > 0 ? natural : undefined);
    const maxT = rawEnd > minT ? rawEnd : Math.max(minT + 1, seekRequest.time + 1);
    try {
      el.currentTime = Math.max(minT, Math.min(Math.max(0, maxT - 0.05), seekRequest.time));
    } catch {
      // Ignore seek before metadata ready
    }
  }, [seekRequest?.seq]);

  // 4. Device / Capture Card Stream
  useEffect(() => {
    if (layer.type !== 'device') return;
    let cancelled = false;
    let activeStream: MediaStream | null = null;
    setDeviceError(null);

    const deviceId = layer.deviceConfig?.deviceId;
    if (!navigator.mediaDevices?.getUserMedia) {
      setDeviceError('当前浏览器不支持采集设备接入');
      return;
    }

    (async () => {
      try {
        const constraints: MediaStreamConstraints = {
          video: deviceId
            ? { deviceId: { exact: deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 } }
            : { width: { ideal: 1920 }, height: { ideal: 1080 } },
          audio: false,
        };
        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        activeStream = stream;
        if (deviceVideoRef.current) {
          deviceVideoRef.current.srcObject = stream;
          deviceVideoRef.current.play().catch(() => {});
        }
      } catch (err) {
        if (!cancelled) {
          setDeviceError(err instanceof Error ? err.message : '无法打开采集设备');
        }
      }
    })();

    return () => {
      cancelled = true;
      if (activeStream) {
        activeStream.getTracks().forEach((t) => t.stop());
      }
      if (deviceVideoRef.current) {
        deviceVideoRef.current.srcObject = null;
      }
    };
  }, [layer.id, layer.type, layer.deviceConfig?.deviceId]);

  // 5. Network Stream (HLS / WebRTC WHEP / Direct HTTP)
  useEffect(() => {
    if (layer.type !== 'stream') return;
    const streamUrl = layer.streamConfig?.url?.trim();
    const protocol = layer.streamConfig?.protocol || 'hls';
    const videoEl = streamVideoRef.current;

    if (!streamUrl || !videoEl) {
      setStreamStatus('error');
      setStreamErrorMsg('未填写流地址');
      return;
    }

    let cancelled = false;
    let hlsInstance: Hls | null = null;
    let pc: RTCPeerConnection | null = null;
    setStreamStatus('connecting');
    setStreamErrorMsg(null);

    const isHlsUrl = protocol === 'hls' || streamUrl.toLowerCase().includes('.m3u8');
    const isWebRtcUrl = protocol === 'webrtc' || streamUrl.toLowerCase().includes('whep');

    if (isWebRtcUrl) {
      (async () => {
        try {
          pc = new RTCPeerConnection({
            iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
          });
          pc.addTransceiver('video', { direction: 'recvonly' });
          pc.addTransceiver('audio', { direction: 'recvonly' });
          pc.ontrack = (ev) => {
            if (!cancelled && videoEl && ev.streams[0]) {
              videoEl.srcObject = ev.streams[0];
              videoEl.play().catch(() => {});
              setStreamStatus('live');
            }
          };
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          const resp = await fetch(streamUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/sdp' },
            body: offer.sdp,
          });
          if (!resp.ok) {
            throw new Error(`信令服务器响应 HTTP ${resp.status}`);
          }
          const answerSdp = await resp.text();
          if (!cancelled) {
            await pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });
          }
        } catch (err) {
          if (!cancelled) {
            setStreamStatus('error');
            setStreamErrorMsg(err instanceof Error ? err.message : 'WebRTC 拉流失败');
          }
        }
      })();
    } else if (isHlsUrl && Hls.isSupported()) {
      hlsInstance = new Hls({
        enableWorker: true,
        lowLatencyMode: true,
      });
      hlsInstance.loadSource(streamUrl);
      hlsInstance.attachMedia(videoEl);
      hlsInstance.on(Hls.Events.MANIFEST_PARSED, () => {
        if (!cancelled) {
          setStreamStatus('live');
          videoEl.play().catch(() => {});
        }
      });
      hlsInstance.on(Hls.Events.ERROR, (_evt, data) => {
        if (data.fatal && !cancelled) {
          setStreamStatus('error');
          setStreamErrorMsg(`HLS 流异常: ${data.details || '无法连接'}`);
        }
      });
    } else {
      // Native HLS (Safari) or direct HTTP stream
      videoEl.src = streamUrl;
      videoEl.onloadeddata = () => {
        if (!cancelled) {
          setStreamStatus('live');
          videoEl.play().catch(() => {});
        }
      };
      videoEl.onerror = () => {
        if (!cancelled) {
          setStreamStatus('error');
          setStreamErrorMsg('流地址无法直接解码或存在跨域限制');
        }
      };
    }

    return () => {
      cancelled = true;
      if (hlsInstance) {
        hlsInstance.destroy();
      }
      if (pc) {
        pc.close();
      }
      if (videoEl) {
        videoEl.srcObject = null;
        videoEl.removeAttribute('src');
      }
    };
  }, [layer.id, layer.type, layer.streamConfig?.url, layer.streamConfig?.protocol]);

  // 6. SMPTE 1kHz Test Pattern Tone Control
  useEffect(() => {
    if (layer.type !== 'testpattern') return;
    const enableTone = Boolean(layer.testPatternConfig?.enableTone);
    const freq = layer.testPatternConfig?.frequency || 1000;
    const isMuted = layer.muted || masterMuted;
    const effectiveVolPct = Math.round((layer.volume / 100) * masterVolume);

    if (isPlaying && enableTone && !isMuted && effectiveVolPct > 0) {
      if (toneGenerator.isActive()) {
        toneGenerator.setVolume(effectiveVolPct);
      } else {
        toneGenerator.start(freq, effectiveVolPct);
      }
    } else {
      toneGenerator.stop();
    }

    return () => {
      toneGenerator.stop();
    };
  }, [
    layer.id,
    layer.type,
    layer.testPatternConfig?.enableTone,
    layer.testPatternConfig?.frequency,
    layer.volume,
    layer.muted,
    masterVolume,
    masterMuted,
    isPlaying,
  ]);

  // 7. HTML File / ZIP Bundle / Web URL resolution
  useEffect(() => {
    if (layer.type !== 'html') return;
    let cancelled = false;
    let revokeOfflineUrls: (() => void) | null = null;
    setHtmlFrameSrc(null);
    setHtmlSrcDoc(null);
    setHtmlError(null);

    const cfg = layer.htmlConfig || { mode: 'url' as const };

    if (cfg.mode === 'url') {
      const normalized = normalizeWebUrl(cfg.url || '');
      if (normalized) {
        setHtmlFrameSrc(normalized);
      } else {
        setHtmlError('网页链接无效或未填写');
      }
      return;
    }

    if (cfg.mode === 'file') {
      if (!layer.mediaId) {
        setHtmlError('缺少 HTML 文件');
        return;
      }
      (async () => {
        const objUrl = await getMediaObjectUrl(layer.mediaId);
        if (!cancelled) {
          if (objUrl) {
            setHtmlFrameSrc(objUrl);
          } else {
            setHtmlError(`HTML 素材未就绪：${layer.name}`);
          }
        }
      })();
      return () => {
        cancelled = true;
      };
    }

    // cfg.mode === 'zip'
    const bundleId = cfg.bundleId || layer.mediaId;
    const entryPath = cfg.entryPath || 'index.html';
    if (!bundleId) {
      setHtmlError('缺少 HTML 压缩包标识');
      return;
    }

    (async () => {
      const serverEntryUrl = getServerHtmlBundleEntryUrl(bundleId, entryPath);
      if (serverEntryUrl) {
        try {
          const checkResp = await fetch(serverEntryUrl, { method: 'HEAD' });
          if (checkResp.ok && !cancelled) {
            setHtmlFrameSrc(serverEntryUrl);
            return;
          }
        } catch {
          // Server unreachable or offline, fallback to IndexedDB ZIP extraction
        }
      }

      if (cancelled) return;
      try {
        const rec = await getMediaRecord(layer.mediaId || bundleId);
        if (!rec?.blob) {
          if (!cancelled) {
            setHtmlError('离线 ZIP 网页包尚未缓存');
          }
          return;
        }
        const built = await buildOfflineHtmlBundleSrcDoc(rec.blob, entryPath);
        if (cancelled) {
          built.revokeUrls();
          return;
        }
        revokeOfflineUrls = built.revokeUrls;
        setHtmlSrcDoc(built.srcDoc);
      } catch (err) {
        if (!cancelled) {
          setHtmlError(err instanceof Error ? err.message : '解析 HTML 压缩包失败');
        }
      }
    })();

    return () => {
      cancelled = true;
      revokeOfflineUrls?.();
    };
  }, [
    layer.id,
    layer.type,
    layer.mediaId,
    layer.htmlConfig?.mode,
    layer.htmlConfig?.url,
    layer.htmlConfig?.bundleId,
    layer.htmlConfig?.entryPath,
    mediaRefreshKey,
  ]);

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

  if (layer.type === 'testpattern') {
    return <SmpteBarsPattern />;
  }

  if (layer.type === 'lyric') {
    return (
      <LyricLayerView
        layer={layer}
        isPlaying={isPlaying}
        stageTimeSec={stageTimeSec}
        seekSeq={seekRequest?.seq ?? 0}
        lyricSyncMode={lyricSyncMode}
      />
    );
  }

  if (layer.type === 'html') {
    const cfg = layer.htmlConfig || { mode: 'url' as const, scalePct: 100, interactive: true };
    const scale = Math.max(0.25, Math.min(2, (cfg.scalePct ?? 100) / 100));
    const invPct = 100 / scale;
    const allowInteract = !editable && cfg.interactive !== false;

    if (htmlError) {
      return (
        <div className="w-full h-full bg-[#0B0E14] flex flex-col items-center justify-center gap-1.5 p-3 text-center">
          <Code2 className="w-5 h-5 text-[#94A3B8]" />
          <span className="text-xs font-medium text-[#E2E8F0]">{layer.name}</span>
          <span className="text-xs text-[#94A3B8]">{htmlError}</span>
        </div>
      );
    }

    if (!htmlFrameSrc && htmlSrcDoc === null) {
      return (
        <div className="w-full h-full bg-[#0B0E14] flex items-center justify-center text-xs text-[#94A3B8]">
          正在加载网页素材...
        </div>
      );
    }

    return (
      <div className="w-full h-full overflow-hidden relative bg-transparent">
        <iframe
          key={`${layer.id}_${cfg.reloadSeq || 0}_${htmlFrameSrc || 'doc'}`}
          title={layer.name}
          src={htmlFrameSrc || undefined}
          srcDoc={!htmlFrameSrc && htmlSrcDoc !== null ? htmlSrcDoc : undefined}
          allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
          className={allowInteract ? 'pointer-events-auto' : 'pointer-events-none'}
          style={{
            width: `${invPct}%`,
            height: `${invPct}%`,
            transform: scale !== 1 ? `scale(${scale})` : undefined,
            transformOrigin: 'top left',
            border: 0,
            backgroundColor: 'transparent',
          }}
        />
      </div>
    );
  }

  if (layer.type === 'text') {
    const cfg = layer.textConfig || {
      content: layer.name,
      color: '#FFFFFF',
      bgColor: 'rgba(15, 23, 42, 0.88)',
      size: 28,
      scroll: false,
      alignment: 'center' as const,
    };
    const alignCls =
      cfg.alignment === 'left'
        ? 'justify-start text-left'
        : cfg.alignment === 'right'
          ? 'justify-end text-right'
          : 'justify-center text-center';

    return (
      <div
        className={`w-full h-full flex items-center px-4 overflow-hidden pointer-events-none ${
          cfg.scroll ? 'justify-start' : alignCls
        }`}
        style={{ backgroundColor: cfg.bgColor }}
      >
        <div
          className={cfg.scroll ? 'animate-xyt-marquee font-semibold tracking-wide' : 'w-full font-semibold leading-snug'}
          style={{
            color: cfg.color,
            fontSize: `${Math.max(12, Math.min(96, cfg.size))}px`,
          }}
        >
          {cfg.content || '新艺通字幕条'}
        </div>
      </div>
    );
  }

  if (layer.type === 'audio') {
    return (
      <div className="w-full h-full flex items-end justify-start pointer-events-none">
        {url && (
          <audio
            ref={audioRef}
            src={url}
            preload={isPlaying ? 'auto' : 'metadata'}
            onLoadedMetadata={(e) => {
              const a = e.currentTarget;
              const natural =
                a.duration && Number.isFinite(a.duration) && a.duration > 0
                  ? a.duration
                  : layer.naturalDuration || 0;
              if (natural > 0) {
                onLayerMetadataDuration?.(layer.id, Math.round(natural * 10) / 10);
              }
              const start = Math.max(
                0,
                Math.min(layer.startTime || 0, Math.max(0, (natural || 10) - 0.1))
              );
              const syncPos = stageTimeSec > start + 0.3 && natural > stageTimeSec ? stageTimeSec : start;
              if (syncPos > 0 && Math.abs(a.currentTime - syncPos) > 0.25) {
                try {
                  a.currentTime = syncPos;
                } catch {
                  // Ignore
                }
              }
              const end = getLayerPlayEndTime(layer, natural > 0 ? natural : undefined);
              if (isPrimaryTimeDriver && end > start) {
                onTimeUpdate?.(a.currentTime, Math.max(0.1, end - start));
              }
              if (isPlaying) {
                a.play()
                  .then(() => {
                    onAutoplayBlocked?.(false);
                  })
                  .catch((err) => {
                    if (err && (err as { name?: string }).name === 'NotAllowedError') {
                      onAutoplayBlocked?.(true);
                    }
                  });
              }
            }}
            onTimeUpdate={(e) => {
              const a = e.currentTarget;
              const start = Math.max(0, layer.startTime || 0);
              const natural =
                a.duration && Number.isFinite(a.duration) && a.duration > 0
                  ? a.duration
                  : layer.naturalDuration || 0;
              const end = getLayerPlayEndTime(layer, natural > 0 ? natural : undefined);
              const effectiveEnd = end > start ? end : natural > start ? natural : 0;
              if (isPrimaryTimeDriver) {
                onTimeUpdate?.(
                  a.currentTime,
                  effectiveEnd > start ? Math.max(0.1, effectiveEnd - start) : 0
                );
              }
              if (effectiveEnd > start && a.currentTime >= effectiveEnd - 0.08) {
                if (layer.loop) {
                  a.currentTime = start;
                  a.play().catch(() => {});
                } else {
                  a.pause();
                  if (isPrimaryTimeDriver) {
                    onPrimaryEnded?.();
                  }
                }
              }
            }}
            onEnded={() => {
              const a = audioRef.current;
              if (layer.loop && a) {
                a.currentTime = Math.max(0, layer.startTime || 0);
                a.play().catch(() => {});
              } else if (isPrimaryTimeDriver) {
                onPrimaryEnded?.();
              }
            }}
            onError={() => onMediaError?.(`音频加载失败：${layer.name}`)}
          />
        )}
        {editable && (
          <div className="w-full h-full bg-[#131720]/75 border border-[#2D3542] rounded flex items-center gap-1.5 px-2.5">
            <Volume2 className="w-3.5 h-3.5 text-[#2563EB] shrink-0" />
            <span className="text-[11px] font-medium text-[#E2E8F0] truncate">
              {layer.name}
            </span>
          </div>
        )}
      </div>
    );
  }

  if (layer.type === 'device') {
    return (
      <div className="relative w-full h-full bg-[#0A0C10]">
        <video
          ref={deviceVideoRef}
          autoPlay
          playsInline
          muted
          className={`w-full h-full ${objectFitClass} pointer-events-none`}
        />
        {deviceError && (
          <div className="absolute inset-0 bg-[#0B0E14] flex flex-col items-center justify-center gap-1.5 p-3 text-center">
            <CameraOff className="w-5 h-5 text-[#94A3B8]" />
            <span className="text-xs font-medium text-[#E2E8F0]">{layer.name}</span>
            <span className="text-xs text-[#94A3B8]">{deviceError}</span>
          </div>
        )}
      </div>
    );
  }

  if (layer.type === 'stream') {
    return (
      <div className="relative w-full h-full bg-[#0A0C10]">
        <video
          ref={streamVideoRef}
          autoPlay
          playsInline
          className={`w-full h-full ${objectFitClass} pointer-events-none`}
        />
        {streamStatus !== 'live' && (
          <div className="absolute inset-0 bg-[#0B0E14]/90 flex flex-col items-center justify-center gap-1.5 p-3 text-center">
            <Radio className="w-5 h-5 text-[#2563EB]" />
            <span className="text-xs font-medium text-[#E2E8F0]">{layer.name}</span>
            <span className="text-xs text-[#94A3B8]">
              {streamStatus === 'connecting'
                ? '正在建立网络流连接...'
                : streamErrorMsg || '网络流信号断开'}
            </span>
          </div>
        )}
      </div>
    );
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
                v.duration && Number.isFinite(v.duration) && v.duration > 0
                  ? v.duration
                  : layer.naturalDuration || 0;
              if (natural > 0) {
                onLayerMetadataDuration?.(layer.id, Math.round(natural * 10) / 10);
              }
              const start = Math.max(
                0,
                Math.min(layer.startTime || 0, Math.max(0, (natural || 10) - 0.1))
              );
              const syncPos = stageTimeSec > start + 0.3 && natural > stageTimeSec ? stageTimeSec : start;
              if (syncPos > 0 && Math.abs(v.currentTime - syncPos) > 0.25) {
                try {
                  v.currentTime = syncPos;
                } catch {
                  // Ignore seek errors on early metadata
                }
              }
              const end = getLayerPlayEndTime(layer, natural > 0 ? natural : undefined);
              if (isPrimaryTimeDriver && end > start) {
                onTimeUpdate?.(v.currentTime, Math.max(0.1, end - start));
              }
              if (isPlaying) {
                v.play()
                  .then(() => {
                    onAutoplayBlocked?.(false);
                  })
                  .catch((err) => {
                    if (err && (err as { name?: string }).name === 'NotAllowedError') {
                      onAutoplayBlocked?.(true);
                    }
                  });
              }
            }}
            onTimeUpdate={(e) => {
              const v = e.currentTarget;
              const start = Math.max(0, layer.startTime || 0);
              const natural =
                v.duration && Number.isFinite(v.duration) && v.duration > 0
                  ? v.duration
                  : layer.naturalDuration || 0;
              const end = getLayerPlayEndTime(layer, natural > 0 ? natural : undefined);
              const effectiveEnd = end > start ? end : natural > start ? natural : 0;
              if (isPrimaryTimeDriver) {
                onTimeUpdate?.(
                  v.currentTime,
                  effectiveEnd > start ? Math.max(0.1, effectiveEnd - start) : 0
                );
              }
              if (effectiveEnd > start && v.currentTime >= effectiveEnd - 0.08) {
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
  lyricSyncMode = 'timeline',
  onTimeUpdate,
  onEnded,
  onErrorFallback,
  onLayerMetadataDuration,
  editable = false,
  selectedLayerId = null,
  onSelectLayer,
  onCommitLayerRect,
  onLayerContextMenu,
  onDropFilesOnStage,
  onDropAssetIdOnStage,
  onDropInputSourceOnStage,
}: MediaStageProps) {
  const [fallbackUrl, setFallbackUrl] = useState<string | null>(null);
  const [primaryFailed, setPrimaryFailed] = useState(false);
  const [stageTimeSec, setStageTimeSec] = useState(0);
  const [lyricSongs, setLyricSongs] = useState<LyricSong[]>([]);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [unlockSeq, setUnlockSeq] = useState(0);
  const stageTimeRef = useRef(0);
  const lastMediaUpdateMsRef = useRef(0);

  useEffect(() => subscribeLyricSongs(setLyricSongs), []);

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

  // Reset stage clock when active cue changes
  useEffect(() => {
    const startSec = item?.startTime && item.startTime > 0 ? item.startTime : 0;
    stageTimeRef.current = startSec;
    lastMediaUpdateMsRef.current = 0;
    setAutoplayBlocked(false);
    setStageTimeSec(startSec);
  }, [item?.id]);

  // Snap stage clock immediately when scrub/seek occurs (works even while paused)
  useEffect(() => {
    if (!seekRequest) return;
    const t = Math.max(0, seekRequest.time);
    stageTimeRef.current = t;
    setStageTimeSec(t);
  }, [seekRequest?.seq]);

  const rawLayersSnapshot = item ? getProgramLayers(item) : [];
  // Build implicit accompaniment layer when cue has a bound lyric song with audio but no explicit audio layer yet
  const implicitAccompanimentLayer = (() => {
    if (!item) return null;
    const hasExplicitAudio = rawLayersSnapshot.some((l) => l.type === 'audio');
    if (hasExplicitAudio) return null;
    const lyricLyr = rawLayersSnapshot.find((l) => l.visible && l.type === 'lyric');
    if (!lyricLyr || lyricLyr.lyricConfig?.accompanimentDisabled) return null;
    const resolvedSong = resolveLayerLyricSong(lyricLyr, lyricSongs);
    const accomMediaId = resolvedSong?.mediaId || lyricLyr.mediaId;
    if (!accomMediaId) return null;
    const dur = getLyricSongDurationSec(resolvedSong) || lyricLyr.naturalDuration || 0;
    return createAccompanimentLayerIfNeeded({
      existingLayers: rawLayersSnapshot,
      title: resolvedSong?.title || lyricLyr.name,
      mediaId: accomMediaId,
      mediaName: resolvedSong?.mediaName || lyricLyr.mediaName,
      durationSec: dur,
      defaults,
      volume: defaults.volume,
      muted: false,
    });
  })();

  const layersSnapshot = implicitAccompanimentLayer
    ? [...rawLayersSnapshot, implicitAccompanimentLayer]
    : rawLayersSnapshot;

  const primaryDriverSnapshot = resolvePrimaryTimedLayer(
    item ? { ...item, layers: layersSnapshot } : null,
    selectedLayerId
  );
  const hasMediaElementDriver = Boolean(
    primaryDriverSnapshot &&
      (primaryDriverSnapshot.type === 'video' || primaryDriverSnapshot.type === 'audio') &&
      Boolean(primaryDriverSnapshot.mediaId)
  );
  const lyricDriverLayer = layersSnapshot.find((l) => l.visible && l.type === 'lyric') || null;
  const resolvedCueDuration = item
    ? getEffectiveCueDuration(
        { ...item, layers: layersSnapshot },
        lyricSongs,
        defaults.imageStayDuration
      )
    : 0;

  // Resilient stage clock:
  // - Drives lyric-only cues directly.
  // - Also acts as live watchdog fallback whenever a video/audio driver is missing URL, blocked by browser autoplay, or stalled!
  useEffect(() => {
    if (!item || (!lyricDriverLayer && hasMediaElementDriver)) return;
    const dur = Math.max(1, resolvedCueDuration);
    if (!hasMediaElementDriver) {
      onTimeUpdate?.(stageTimeRef.current, dur);
    }
    if (!isPlaying) return;

    let lastMs = performance.now();
    let lastEmitMs = 0;
    const timer = window.setInterval(() => {
      const now = performance.now();
      const dt = Math.min(0.25, Math.max(0, (now - lastMs) / 1000));
      lastMs = now;

      // If an audio/video driver updated stageTime recently (< 450ms ago), let it own the clock
      if (hasMediaElementDriver && now - lastMediaUpdateMsRef.current < 450) {
        return;
      }

      let nextT = stageTimeRef.current + dt;
      if (nextT >= dur) {
        if (item.loop || lyricDriverLayer?.loop) {
          nextT = 0;
        } else {
          stageTimeRef.current = dur;
          setStageTimeSec(dur);
          onTimeUpdate?.(dur, dur);
          onEnded?.();
          window.clearInterval(timer);
          return;
        }
      }
      stageTimeRef.current = nextT;
      setStageTimeSec(nextT);
      if (now - lastEmitMs >= 100) {
        lastEmitMs = now;
        onTimeUpdate?.(nextT, dur);
      }
    }, 50);

    return () => window.clearInterval(timer);
  }, [
    item?.id,
    hasMediaElementDriver,
    lyricDriverLayer?.id,
    resolvedCueDuration,
    isPlaying,
  ]);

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

  const layers = layersSnapshot;
  const useFallback = forceFallback || primaryFailed;
  const stageBg = useFallback ? item.fallbackBgColor || '#000000' : item.bgColor || defaults.bgColor;

  const primaryVideoLayer = primaryDriverSnapshot;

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

        // Check if an input source was dragged from input pool
        const sourceId = e.dataTransfer.getData('application/x-xinyitong-input');
        if (sourceId && onDropInputSourceOnStage) {
          onDropInputSourceOnStage(sourceId, Math.round(xPct), Math.round(yPct));
          return;
        }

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

              const crop = layer.crop;
              const clipStyle =
                crop && (crop.top > 0 || crop.right > 0 || crop.bottom > 0 || crop.left > 0)
                  ? {
                      clipPath: `inset(${crop.top}% ${crop.right}% ${crop.bottom}% ${crop.left}%)`,
                    }
                  : undefined;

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
                  <div className="w-full h-full overflow-hidden" style={clipStyle}>
                    <LayerContent
                      layer={layer}
                      editable={editable && layer.id !== implicitAccompanimentLayer?.id}
                      isPlaying={isPlaying}
                      isPrimaryTimeDriver={primaryVideoLayer?.id === layer.id}
                      stageTimeSec={stageTimeSec}
                      lyricSyncMode={lyricSyncMode}
                      masterVolume={masterVolume}
                      masterMuted={masterMuted || previewMuted || blackout}
                      fitModeOverride={fitModeOverride}
                      mediaRefreshKey={mediaRefreshKey}
                      unlockSeq={unlockSeq}
                      seekRequest={seekRequest}
                      onTimeUpdate={(t, dur) => {
                        lastMediaUpdateMsRef.current = performance.now();
                        stageTimeRef.current = t;
                        setStageTimeSec(t);
                        const reportedDur =
                          dur > 0 ? dur : resolvedCueDuration > 0 ? resolvedCueDuration : item.duration;
                        onTimeUpdate?.(t, reportedDur);
                      }}
                      onPrimaryEnded={onEnded}
                      onAutoplayBlocked={(blocked) => setAutoplayBlocked(blocked)}
                      onLayerMetadataDuration={onLayerMetadataDuration}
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

      {autoplayBlocked && isPlaying && !(masterMuted || previewMuted || blackout) && (
        <div className="absolute bottom-4 right-4 z-40">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setAutoplayBlocked(false);
              setUnlockSeq((s) => s + 1);
            }}
            className="h-9 px-3.5 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium flex items-center gap-1.5 shadow-lg whitespace-nowrap cursor-pointer"
          >
            <Volume2 className="w-4 h-4 shrink-0" />
            <span>点击恢复声音</span>
          </button>
        </div>
      )}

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
