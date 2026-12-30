import { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import Hls from 'hls.js';
import { CameraOff, Code2, LogOut, Mic, Radio, Volume2 } from 'lucide-react';
import {
  GlobalDefaults,
  HtmlHostCommand,
  LyricSong,
  PptHyperlinkAction,
  ProgramItem,
  ProgramLayer,
  buildPptStepBatches,
  createAccompanimentLayerIfNeeded,
  createId,
  getActivePptSlideLayers,
  getEffectiveCueDuration,
  getLayerPlayEndTime,
  getLyricSongDurationSec,
  getPptSlideByIndex,
  getPptSlideCount,
  getProgramLayers,
  isPptEmphasisEffect,
  isPptExitEffect,
  resolveLayerLyricSong,
  resolvePrimaryTimedLayer,
} from '../types/program';
import {
  fetchAndCacheCompatMedia,
  getCachedMediaObjectUrlSync,
  getMediaObjectUrl,
  getMediaRecord,
  getMediaServerBaseUrl,
  getServerCompatMediaUrl,
  getServerHtmlBundleEntryUrl,
  getServerRawMediaUrl,
  isPreferCompat,
  markPreferCompat,
} from '../services/mediaStore';
import { subscribeLyricSongs } from '../services/lyricStore';
import {
  buildLocalSingleHtmlSrcDoc,
  buildOfflineHtmlBundleSrcDoc,
  getPreloadedSingleHtmlSrcDocSync,
  getPreloadedZipSrcDocSync,
  getServerHtmlServiceEntryUrl,
  invalidateHtmlPreloadCache,
  isServerHtmlUrlWarmSync,
  isZipBlob,
  markServerHtmlUrlWarm,
  normalizeWebUrl,
} from '../services/htmlBundleHelper';
import {
  triggerActiveHtmlBeforeExit,
  useHtmlLayerBridgeHost,
} from '../services/htmlBridgeHost';
import { syncClient } from '../services/syncClient';
import { toneGenerator } from '../services/inputSourceStore';
import {
  StreamTransportState,
  distributedMediaRouter,
} from '../services/distributedMediaRouter';
import { applyElementSinkId } from '../services/deviceRegistry';
import { LyricLayerView } from './LyricLayerView';
import {
  ChartLayerView,
  RichTextView,
  ShapeLayerView,
  TableLayerView,
  formatGradientCss,
} from './UniversalLayerElements';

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
  audioOutputDeviceId?: string;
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
  // Universal inline editing & PPT playback props
  pptSlideIndex?: number;
  pptStepIndex?: number;
  onUpdateLayerInlineText?: (layerId: string, nextText: string) => void;
  onPptHyperlink?: (action: PptHyperlinkAction) => void;
  onPptStageClickAdvance?: () => void;
  onPptTelemetry?: (info: {
    slideIndex: number;
    totalSlides: number;
    stepIndex: number;
    totalSteps: number;
  }) => void;
  // HTML bridge & forced exit overlay props
  onHtmlHostCommand?: (cmd: HtmlHostCommand) => void;
  showForcedExitButton?: boolean;
}

interface LayerRendererProps {
  item: ProgramItem | null;
  layer: ProgramLayer;
  editable: boolean;
  inlineEditing?: boolean;
  scaleFactor: number;
  isPlaying: boolean;
  isPrimaryTimeDriver: boolean;
  stageTimeSec: number;
  lyricSyncMode: 'live' | 'timeline';
  masterVolume: number;
  masterMuted: boolean;
  brightness: number;
  blackout: boolean;
  audioOutputDeviceId?: string;
  fitModeOverride: 'auto' | 'contain' | 'cover';
  mediaRefreshKey: number;
  unlockSeq: number;
  seekRequest?: { time: number; seq: number; layerId?: string } | null;
  onTimeUpdate?: (currentTime: number, effectiveDuration: number) => void;
  onPrimaryEnded?: () => void;
  onMediaError?: (reason: string) => void;
  onAutoplayBlocked?: (blocked: boolean) => void;
  onLayerMetadataDuration?: (layerId: string, naturalDuration: number) => void;
  onCommitInlineText?: (nextText: string) => void;
  onCancelInlineText?: () => void;
  onPptHyperlink?: (action: PptHyperlinkAction) => void;
  onHtmlHostCommand?: (cmd: HtmlHostCommand) => void;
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

async function fetchWithTimeout(
  url: string,
  init: RequestInit | undefined,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    window.clearTimeout(timer);
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(label));
    }, timeoutMs);
    promise.then(
      (val) => {
        window.clearTimeout(timer);
        if (!settled) {
          settled = true;
          resolve(val);
        }
      },
      (err) => {
        window.clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(err);
        }
      }
    );
  });
}

function LayerContent({
  item,
  layer,
  editable,
  inlineEditing = false,
  scaleFactor = 1,
  isPlaying,
  isPrimaryTimeDriver,
  stageTimeSec,
  lyricSyncMode,
  masterVolume,
  masterMuted,
  brightness,
  blackout,
  audioOutputDeviceId = '',
  fitModeOverride,
  mediaRefreshKey,
  unlockSeq,
  seekRequest,
  onTimeUpdate,
  onPrimaryEnded,
  onMediaError,
  onAutoplayBlocked,
  onLayerMetadataDuration,
  onCommitInlineText,
  onCancelInlineText,
  onPptHyperlink,
  onHtmlHostCommand,
}: LayerRendererProps) {
  const [urlState, setUrlState] = useState<{ mediaId?: string; url: string | null }>(() => ({
    mediaId: layer.mediaId,
    url: getCachedMediaObjectUrlSync(layer.mediaId),
  }));
  const url =
    layer.mediaId && urlState.mediaId === layer.mediaId
      ? urlState.url
      : getCachedMediaObjectUrlSync(layer.mediaId);
  const setUrl = (nextUrl: string | null) => {
    setUrlState({ mediaId: layer.mediaId, url: nextUrl });
  };
  const [stage, setStage] = useState<VideoRecoveryStage>('default');
  const [adapting, setAdapting] = useState(false);
  const [deviceError, setDeviceError] = useState<string | null>(null);
  const [deviceTransport, setDeviceTransport] = useState<StreamTransportState>('connecting');
  const [streamStatus, setStreamStatus] = useState<'connecting' | 'live' | 'error'>('connecting');
  const [streamErrorMsg, setStreamErrorMsg] = useState<string | null>(null);

  const htmlChannelIdRef = useRef<string>(createId('xyt'));

  const computePreloadedHtmlSync = (): { frameSrc: string | null; srcDoc: string | null } => {
    if (layer.type !== 'html') return { frameSrc: null, srcDoc: null };
    const cfg = layer.htmlConfig || { mode: 'url' as const };
    const enableHooks = cfg.enableHooks !== false;
    const channelId = htmlChannelIdRef.current;
    const serverBase =
      getMediaServerBaseUrl() || (typeof window !== 'undefined' ? window.location.origin : '');
    const hostingMode = cfg.hostingMode || 'local';
    const entryPath = cfg.entryPath || 'index.html';

    if (cfg.mode === 'url') {
      const normalized = normalizeWebUrl(cfg.url || '');
      if (!normalized) return { frameSrc: null, srcDoc: null };
      if (enableHooks) {
        try {
          const parsed = new URL(normalized);
          parsed.searchParams.set('xytChannel', channelId);
          return { frameSrc: parsed.toString(), srcDoc: null };
        } catch {
          return { frameSrc: normalized, srcDoc: null };
        }
      }
      return { frameSrc: normalized, srcDoc: null };
    }

    if (hostingMode === 'server' && cfg.serviceSlug && serverBase) {
      const probeUrl = getServerHtmlServiceEntryUrl(serverBase, cfg.serviceSlug);
      if (probeUrl && isServerHtmlUrlWarmSync(probeUrl)) {
        const svcEntry = getServerHtmlServiceEntryUrl(serverBase, cfg.serviceSlug, {
          channelId: enableHooks ? channelId : undefined,
        });
        if (svcEntry) return { frameSrc: svcEntry, srcDoc: null };
      }
    }

    const bundleId = cfg.bundleId || layer.mediaId;
    if (hostingMode === 'server' && bundleId) {
      const serverEntryUrl = getServerHtmlBundleEntryUrl(bundleId, entryPath);
      if (serverEntryUrl && isServerHtmlUrlWarmSync(serverEntryUrl)) {
        const sep = serverEntryUrl.includes('?') ? '&' : '?';
        const hookedUrl = enableHooks
          ? `${serverEntryUrl}${sep}xytHooks=1&xytChannel=${encodeURIComponent(channelId)}`
          : serverEntryUrl;
        return { frameSrc: hookedUrl, srcDoc: null };
      }
    }

    const candidateIds = Array.from(
      new Set([layer.mediaId, cfg.bundleId].filter((id): id is string => Boolean(id)))
    );
    const bridgeOpts = {
      channelId: enableHooks ? channelId : undefined,
      serverBaseUrl: serverBase,
      slug: cfg.serviceSlug,
      enableHooks,
    };

    if (bundleId) {
      const zipDoc = getPreloadedZipSrcDocSync(bundleId, entryPath, bridgeOpts);
      if (zipDoc) return { frameSrc: null, srcDoc: zipDoc };
    }
    for (const id of candidateIds) {
      const singleDoc = getPreloadedSingleHtmlSrcDocSync(id, bridgeOpts);
      if (singleDoc) return { frameSrc: null, srcDoc: singleDoc };
      const zipDoc = getPreloadedZipSrcDocSync(id, entryPath, bridgeOpts);
      if (zipDoc) return { frameSrc: null, srcDoc: zipDoc };
    }
    return { frameSrc: null, srcDoc: null };
  };

  const initialHtmlSync = computePreloadedHtmlSync();
  const [htmlFrameSrc, setHtmlFrameSrc] = useState<string | null>(initialHtmlSync.frameSrc);
  const [htmlSrcDoc, setHtmlSrcDoc] = useState<string | null>(initialHtmlSync.srcDoc);
  const [htmlError, setHtmlError] = useState<string | null>(null);
  const [htmlRetrySeq, setHtmlRetrySeq] = useState(0);
  const [htmlWaitingPeer, setHtmlWaitingPeer] = useState(false);

  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const deviceVideoRef = useRef<HTMLVideoElement>(null);
  const deviceAudioRef = useRef<HTMLAudioElement>(null);
  const streamVideoRef = useRef<HTMLVideoElement>(null);
  const htmlIframeRef = useRef<HTMLIFrameElement>(null);

  useHtmlLayerBridgeHost({
    enabled: layer.type === 'html',
    channelId: htmlChannelIdRef.current,
    iframeRef: htmlIframeRef,
    layer,
    item,
    isPlaying,
    masterVolume,
    masterMuted,
    brightness,
    blackout,
    fitModeOverride,
    onHtmlHostCommand,
  });

  // 1. Local file resolution (video / image / audio) - synchronous fast-path first
  useEffect(() => {
    let cancelled = false;
    setStage(layer.mediaId && isPreferCompat(layer.mediaId) ? 'server_compat' : 'default');
    setAdapting(false);
    if (
      layer.type !== 'video' &&
      layer.type !== 'image' &&
      layer.type !== 'audio'
    ) {
      setUrlState({ mediaId: layer.mediaId, url: null });
      return;
    }
    if (!layer.mediaId) {
      setUrlState({ mediaId: undefined, url: null });
      return;
    }

    const syncUrl = getCachedMediaObjectUrlSync(layer.mediaId);
    if (syncUrl) {
      setUrlState({ mediaId: layer.mediaId, url: syncUrl });
      return;
    }

    setUrlState({ mediaId: layer.mediaId, url: null });
    (async () => {
      const objUrl = await getMediaObjectUrl(layer.mediaId);
      if (!cancelled) {
        if (objUrl) {
          setUrlState({ mediaId: layer.mediaId, url: objUrl });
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
    } else if (layer.type === 'device' && layer.deviceConfig?.deviceKind === 'audioinput' && deviceAudioRef.current) {
      const da = deviceAudioRef.current;
      da.volume = effectiveVol;
      da.muted = isMuted;
      if (!isMuted && da.srcObject) {
        da.play().catch(() => {});
      }
    }
  }, [isPlaying, layer.id, layer.type, layer.deviceConfig?.deviceKind, layer.volume, layer.muted, masterVolume, masterMuted, url, unlockSeq]);

  // 2b. Apply selected speaker output device (setSinkId) for audio routing
  useEffect(() => {
    void applyElementSinkId(videoRef.current, audioOutputDeviceId);
    void applyElementSinkId(audioRef.current, audioOutputDeviceId);
    void applyElementSinkId(streamVideoRef.current, audioOutputDeviceId);
    void applyElementSinkId(deviceAudioRef.current, audioOutputDeviceId);
  }, [audioOutputDeviceId, url, layer.id, layer.type]);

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

  // 4. Unified local & remote device stream (videoinput / audioinput via distributedMediaRouter)
  useEffect(() => {
    if (layer.type !== 'device') return;
    const deviceKind = layer.deviceConfig?.deviceKind || 'videoinput';
    const deviceId = layer.deviceConfig?.deviceId || 'default';
    const ownerClientId = layer.deviceConfig?.ownerClientId;

    setDeviceError(null);
    setDeviceTransport('connecting');

    const unsub = distributedMediaRouter.subscribeStream(
      {
        ownerClientId,
        deviceId,
        kind: deviceKind,
      },
      (state) => {
        setDeviceTransport(state.transport);
        setDeviceError(state.error);
        if (deviceKind === 'audioinput') {
          const el = deviceAudioRef.current;
          if (el) {
            if (el.srcObject !== state.stream) {
              el.srcObject = state.stream;
            }
            const effectiveVol = Math.max(0, Math.min(1, (layer.volume / 100) * (masterVolume / 100)));
            const isMuted = layer.muted || masterMuted;
            el.volume = effectiveVol;
            el.muted = isMuted;
            if (state.stream) {
              el.play().catch(() => {});
            }
            void applyElementSinkId(el, audioOutputDeviceId);
          }
        } else {
          const el = deviceVideoRef.current;
          if (el) {
            if (el.srcObject !== state.stream) {
              el.srcObject = state.stream;
            }
            if (state.stream) {
              el.play().catch(() => {});
            }
          }
        }
      }
    );

    return () => {
      unsub();
      if (deviceVideoRef.current) {
        deviceVideoRef.current.srcObject = null;
      }
      if (deviceAudioRef.current) {
        deviceAudioRef.current.srcObject = null;
      }
    };
  }, [
    layer.id,
    layer.type,
    layer.deviceConfig?.deviceId,
    layer.deviceConfig?.deviceKind,
    layer.deviceConfig?.ownerClientId,
  ]);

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

  // 7. HTML File / ZIP Bundle / Web URL / Server Service resolution (bulletproof with timeouts & peer recovery)
  const htmlReadyRef = useRef(false);
  htmlReadyRef.current = Boolean(htmlFrameSrc || htmlSrcDoc !== null);

  useEffect(() => {
    if (layer.type !== 'html') return;
    const targetMediaId = layer.mediaId || '';
    const targetBundleId = layer.htmlConfig?.bundleId || '';
    if (!targetMediaId && !targetBundleId) return;
    return syncClient.subscribeMediaAvailable((arrivedId) => {
      if (
        !htmlReadyRef.current &&
        (arrivedId === targetMediaId || arrivedId === targetBundleId)
      ) {
        setHtmlRetrySeq((s) => s + 1);
      }
    });
  }, [layer.type, layer.mediaId, layer.htmlConfig?.bundleId]);

  useEffect(() => {
    if (layer.type !== 'html') return;
    let cancelled = false;
    let resolved = false;
    let revokeOfflineUrls: (() => void) | null = null;
    let peerWaitTimer: number | null = null;

    // Synchronous fast-path from preloaded memory cache (0ms render, no loading screen)
    if (htmlRetrySeq === 0) {
      const syncPreloaded = computePreloadedHtmlSync();
      if (syncPreloaded.frameSrc || syncPreloaded.srcDoc !== null) {
        setHtmlError(null);
        setHtmlWaitingPeer(false);
        setHtmlFrameSrc(syncPreloaded.frameSrc);
        setHtmlSrcDoc(syncPreloaded.srcDoc);
        return () => {
          cancelled = true;
        };
      }
    }

    setHtmlFrameSrc(null);
    setHtmlSrcDoc(null);
    setHtmlError(null);
    setHtmlWaitingPeer(false);

    const finishWithError = (msg: string) => {
      if (cancelled || resolved) return;
      resolved = true;
      setHtmlWaitingPeer(false);
      setHtmlError(msg);
    };

    const finishWithFrameSrc = (src: string) => {
      if (cancelled || resolved) return;
      resolved = true;
      setHtmlWaitingPeer(false);
      setHtmlFrameSrc(src);
    };

    const finishWithSrcDoc = (doc: string, revoke?: () => void) => {
      if (cancelled || resolved) {
        revoke?.();
        return;
      }
      resolved = true;
      if (revoke) revokeOfflineUrls = revoke;
      setHtmlWaitingPeer(false);
      setHtmlSrcDoc(doc);
    };

    // Hard safety watchdog: guarantee we never stay stuck on loading indefinitely
    const watchdogTimer = window.setTimeout(() => {
      finishWithError('网页素材加载超时');
    }, 15000);

    const cfg = layer.htmlConfig || { mode: 'url' as const };
    const enableHooks = cfg.enableHooks !== false;
    const channelId = htmlChannelIdRef.current;
    const serverBase =
      getMediaServerBaseUrl() || (typeof window !== 'undefined' ? window.location.origin : '');
    const hostingMode = cfg.hostingMode || 'local';
    const entryPath = cfg.entryPath || 'index.html';

    if (cfg.mode === 'url') {
      window.clearTimeout(watchdogTimer);
      const normalized = normalizeWebUrl(cfg.url || '');
      if (normalized) {
        if (enableHooks) {
          try {
            const parsed = new URL(normalized);
            parsed.searchParams.set('xytChannel', channelId);
            finishWithFrameSrc(parsed.toString());
          } catch {
            finishWithFrameSrc(normalized);
          }
        } else {
          finishWithFrameSrc(normalized);
        }
      } else {
        finishWithError('网页链接无效或未填写');
      }
      return () => {
        cancelled = true;
      };
    }

    const candidateIds = Array.from(
      new Set([layer.mediaId, cfg.bundleId].filter((id): id is string => Boolean(id)))
    );

    if (candidateIds.length === 0 && !cfg.serviceSlug) {
      window.clearTimeout(watchdogTimer);
      finishWithError(cfg.mode === 'zip' ? '缺少 HTML 压缩包标识' : '缺少 HTML 文件');
      return () => {
        cancelled = true;
      };
    }

    const tryProbeHead = async (probeUrl: string): Promise<boolean> => {
      if (isServerHtmlUrlWarmSync(probeUrl)) return true;
      try {
        const resp = await fetchWithTimeout(probeUrl, { method: 'HEAD', cache: 'no-store' }, 3500);
        if (resp.ok) {
          markServerHtmlUrlWarm(probeUrl);
          return true;
        }
        return false;
      } catch {
        return false;
      }
    };

    const tryFetchRemoteBlob = async (id: string): Promise<Blob | null> => {
      const remoteUrl = getServerRawMediaUrl(id);
      if (!remoteUrl) return null;
      try {
        const resp = await fetchWithTimeout(remoteUrl, { cache: 'no-store' }, 10000);
        if (!resp.ok) return null;
        const ct = (resp.headers.get('content-type') || '').toLowerCase();
        if (ct.includes('application/json')) return null;
        const b = await withTimeout(resp.blob(), 10000, '读取网页素材超时');
        if (!b || b.size === 0) return null;
        return b;
      } catch {
        return null;
      }
    };

    const tryServerService = async (): Promise<boolean> => {
      if (!cfg.serviceSlug || !serverBase) return false;
      const probeUrl = getServerHtmlServiceEntryUrl(serverBase, cfg.serviceSlug);
      const svcEntry = getServerHtmlServiceEntryUrl(serverBase, cfg.serviceSlug, {
        channelId: enableHooks ? channelId : undefined,
      });
      if (!probeUrl || !svcEntry) return false;
      const ok = await tryProbeHead(probeUrl);
      if (ok && !cancelled && !resolved) {
        finishWithFrameSrc(svcEntry);
        return true;
      }
      return false;
    };

    const tryServerBundle = async (): Promise<boolean> => {
      const bundleId = cfg.bundleId || layer.mediaId;
      if (!bundleId) return false;
      const serverEntryUrl = getServerHtmlBundleEntryUrl(bundleId, entryPath);
      if (!serverEntryUrl) return false;
      const ok = await tryProbeHead(serverEntryUrl);
      if (ok && !cancelled && !resolved) {
        const sep = serverEntryUrl.includes('?') ? '&' : '?';
        const hookedUrl = enableHooks
          ? `${serverEntryUrl}${sep}xytHooks=1&xytChannel=${encodeURIComponent(channelId)}`
          : serverEntryUrl;
        finishWithFrameSrc(hookedUrl);
        return true;
      }
      return false;
    };

    (async () => {
      try {
        // 1. Prefer hosted server service when configured for server mode
        if (hostingMode === 'server' && cfg.serviceSlug) {
          if (await tryServerService()) return;
          if (cancelled || resolved) return;
        }

        // 2. Prefer server extracted bundle when configured for server mode
        if (hostingMode === 'server' && (cfg.bundleId || layer.mediaId)) {
          if (await tryServerBundle()) return;
          if (cancelled || resolved) return;
        }

        // 3. Check local IndexedDB first (with timeout safety in mediaStore)
        let blob: Blob | null = null;
        let matchedId = candidateIds[0] || '';
        for (const id of candidateIds) {
          if (cancelled || resolved) return;
          const rec = await getMediaRecord(id);
          if (rec?.blob && rec.blob.size > 0) {
            blob = rec.blob;
            matchedId = id;
            break;
          }
        }

        // 4. Fallback to server raw media download
        if (!blob) {
          for (const id of candidateIds) {
            if (cancelled || resolved) return;
            const remoteBlob = await tryFetchRemoteBlob(id);
            if (remoteBlob) {
              blob = remoteBlob;
              matchedId = id;
              break;
            }
          }
        }

        // 5. Fallback to server service / bundle even if hostingMode is 'local'
        if (!blob && hostingMode !== 'server') {
          if (cfg.serviceSlug && (await tryServerService())) return;
          if (cancelled || resolved) return;
          if (await tryServerBundle()) return;
          if (cancelled || resolved) return;
        }

        if (cancelled || resolved) return;

        // 6. Render blob if found (auto-detect ZIP vs single HTML) and cache for instant repeat switches
        if (blob) {
          const looksLikeZip = cfg.mode === 'zip' || (await isZipBlob(blob));
          if (cancelled || resolved) return;
          if (looksLikeZip) {
            try {
              const bundleCacheId = cfg.bundleId || matchedId;
              const built = await withTimeout(
                buildOfflineHtmlBundleSrcDoc(
                  blob,
                  entryPath,
                  {
                    channelId: enableHooks ? channelId : undefined,
                    serverBaseUrl: serverBase,
                    slug: cfg.serviceSlug,
                    enableHooks,
                  },
                  bundleCacheId
                ),
                10000,
                '解析 HTML 压缩包超时'
              );
              finishWithSrcDoc(built.srcDoc, built.revokeUrls);
              return;
            } catch (zipErr) {
              // If it was mistakenly marked as zip but is plain HTML, fall through to text HTML
              if (cfg.mode === 'zip') {
                const textSample = await blob.slice(0, 256).text().catch(() => '');
                if (!/<\s*(!doctype|html|head|body|script|div)/i.test(textSample)) {
                  throw zipErr;
                }
              } else {
                throw zipErr;
              }
            }
          }

          const doc = await withTimeout(
            buildLocalSingleHtmlSrcDoc(
              blob,
              {
                channelId: enableHooks ? channelId : undefined,
                serverBaseUrl: serverBase,
                slug: cfg.serviceSlug,
                enableHooks,
              },
              matchedId
            ),
            8000,
            '解析 HTML 文件超时'
          );
          if (!doc || !doc.trim()) {
            throw new Error('HTML 文件内容为空');
          }
          finishWithSrcDoc(doc);
          return;
        }

        // 7. Ask connected Director/peer devices to upload the missing HTML asset
        const requestId = candidateIds[0];
        if (requestId) {
          setHtmlWaitingPeer(true);
          syncClient.requestMediaFromPeers(requestId, layer.mediaName || layer.name);
          peerWaitTimer = window.setTimeout(() => {
            finishWithError('未找到网页素材');
          }, 4500);
          return;
        }

        finishWithError('未找到网页素材');
      } catch (err) {
        finishWithError(err instanceof Error ? err.message : '加载网页素材失败');
      } finally {
        if (resolved) {
          window.clearTimeout(watchdogTimer);
        }
      }
    })();

    return () => {
      cancelled = true;
      window.clearTimeout(watchdogTimer);
      if (peerWaitTimer !== null) window.clearTimeout(peerWaitTimer);
      revokeOfflineUrls?.();
    };
  }, [
    layer.id,
    layer.type,
    layer.mediaId,
    layer.name,
    layer.mediaName,
    layer.htmlConfig?.mode,
    layer.htmlConfig?.url,
    layer.htmlConfig?.bundleId,
    layer.htmlConfig?.entryPath,
    layer.htmlConfig?.hostingMode,
    layer.htmlConfig?.serviceSlug,
    layer.htmlConfig?.enableHooks,
    layer.htmlConfig?.reloadSeq,
    mediaRefreshKey,
    htmlRetrySeq,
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
        <div className="w-full h-full bg-[#0B0E14] flex flex-col items-center justify-center gap-2 p-3 text-center">
          <Code2 className="w-5 h-5 text-[#94A3B8]" />
          <span className="text-xs font-medium text-[#E2E8F0]">{layer.name}</span>
          <span className="text-xs text-[#94A3B8]">{htmlError}</span>
          <button
            type="button"
            onClick={() => {
              if (layer.mediaId) invalidateHtmlPreloadCache(layer.mediaId);
              if (cfg.bundleId) invalidateHtmlPreloadCache(cfg.bundleId);
              setHtmlRetrySeq((s) => s + 1);
            }}
            className="mt-1 px-3 py-1 rounded bg-[#1E293B] hover:bg-[#334155] border border-[#334155] text-xs text-[#F8FAFC] whitespace-nowrap cursor-pointer"
          >
            重试
          </button>
        </div>
      );
    }

    if (!htmlFrameSrc && htmlSrcDoc === null) {
      return (
        <div className="w-full h-full bg-[#0B0E14] flex items-center justify-center text-xs text-[#94A3B8]">
          {htmlWaitingPeer ? '正在获取网页素材...' : '正在加载网页素材...'}
        </div>
      );
    }

    return (
      <div className="w-full h-full overflow-hidden relative bg-transparent">
        <iframe
          ref={htmlIframeRef}
          key={`${layer.id}_${cfg.reloadSeq || 0}_${htmlFrameSrc || (htmlSrcDoc ? 'doc' : '')}`}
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

  if (layer.type === 'shape') {
    return (
      <ShapeLayerView
        layer={layer}
        scaleFactor={scaleFactor}
        editable={editable}
        inlineEditing={inlineEditing}
        onCommitText={onCommitInlineText}
        onCancelText={onCancelInlineText}
        onHyperlink={onPptHyperlink}
      />
    );
  }

  if (layer.type === 'table' && layer.tableConfig) {
    return (
      <TableLayerView
        config={layer.tableConfig}
        scaleFactor={scaleFactor}
        editable={editable}
        onHyperlink={onPptHyperlink}
      />
    );
  }

  if (layer.type === 'chart' && layer.chartConfig) {
    return <ChartLayerView config={layer.chartConfig} scaleFactor={scaleFactor} />;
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
    const vertCls =
      cfg.verticalAlign === 'top'
        ? 'items-start'
        : cfg.verticalAlign === 'bottom'
          ? 'items-end'
          : 'items-center';
    const padPx = (cfg.paddingPx ?? 12) * Math.max(0.25, scaleFactor);

    if (inlineEditing) {
      return (
        <textarea
          autoFocus
          defaultValue={cfg.content || ''}
          onBlur={(e) => onCommitInlineText?.(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Escape') {
              onCancelInlineText?.();
            } else if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              onCommitInlineText?.(e.currentTarget.value);
            }
          }}
          onMouseDown={(e) => e.stopPropagation()}
          className="w-full h-full resize-none bg-black/50 outline-none border border-[#2563EB]"
          style={{
            color: cfg.color,
            fontSize: `${Math.max(12, Math.min(96, cfg.size * Math.max(0.25, scaleFactor)))}px`,
            textAlign: cfg.alignment || 'center',
            fontWeight: cfg.bold ? 700 : 400,
            padding: `${padPx}px`,
          }}
        />
      );
    }

    return (
      <div
        className={`w-full h-full flex overflow-hidden ${vertCls} ${
          cfg.scroll ? 'justify-start' : alignCls
        } ${editable ? 'pointer-events-none' : ''}`}
        style={{ backgroundColor: cfg.bgColor, padding: `0 ${padPx}px` }}
      >
        {cfg.richText && cfg.richText.length > 0 ? (
          <RichTextView
            paragraphs={cfg.richText}
            scaleFactor={scaleFactor}
            defaultColor={cfg.color}
            defaultFontSize={cfg.size}
            defaultAlign={cfg.alignment}
            defaultBold={cfg.bold}
            defaultItalic={cfg.italic}
            defaultUnderline={cfg.underline}
            defaultFontFamily={cfg.fontFamily}
            defaultLineHeight={cfg.lineHeight}
            editable={editable}
            onHyperlink={onPptHyperlink}
          />
        ) : (
          <div
            className={
              cfg.scroll
                ? 'animate-xyt-marquee font-semibold tracking-wide'
                : 'w-full leading-snug whitespace-pre-wrap break-words'
            }
            style={{
              color: cfg.color,
              fontSize: `${Math.max(10, Math.min(120, cfg.size * Math.max(0.25, scaleFactor)))}px`,
              fontWeight: cfg.bold === false ? 400 : 600,
              fontStyle: cfg.italic ? 'italic' : 'normal',
              textDecoration: cfg.underline ? 'underline' : 'none',
              fontFamily: cfg.fontFamily || undefined,
              lineHeight: cfg.lineHeight || 1.25,
            }}
          >
            {cfg.content || '双击输入文字'}
          </div>
        )}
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
            preload="auto"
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
    const isAudioDevice = layer.deviceConfig?.deviceKind === 'audioinput';
    if (isAudioDevice) {
      return (
        <div className="relative w-full h-full">
          <audio ref={deviceAudioRef} autoPlay playsInline className="hidden" />
          {editable && (
            <div className="w-full h-full bg-[#131720]/80 border border-[#2D3542] rounded flex items-center gap-1.5 px-2.5">
              <Mic className="w-3.5 h-3.5 text-[#2563EB] shrink-0" />
              <span className="text-[11px] font-medium text-[#E2E8F0] truncate">
                {layer.name}
              </span>
              {deviceTransport === 'server_relay' && (
                <span className="ml-auto text-[10px] text-[#F59E0B] shrink-0">中继</span>
              )}
              {deviceError && (
                <span className="ml-auto text-[10px] text-[#EF4444] truncate max-w-[45%]">
                  {deviceError}
                </span>
              )}
            </div>
          )}
        </div>
      );
    }

    return (
      <div className="relative w-full h-full bg-[#0A0C10]">
        <video
          ref={deviceVideoRef}
          autoPlay
          playsInline
          muted
          className={`w-full h-full ${objectFitClass} pointer-events-none`}
        />
        {!deviceError && deviceTransport === 'server_relay' && (
          <div className="absolute top-2 right-2 px-1.5 py-0.5 rounded bg-black/70 text-[10px] text-[#F59E0B] pointer-events-none">
            中继
          </div>
        )}
        {!deviceError && deviceTransport === 'connecting' && (
          <div className="absolute inset-0 bg-[#0B0E14]/85 flex flex-col items-center justify-center gap-1.5 p-3 text-center">
            <Radio className="w-5 h-5 text-[#2563EB]" />
            <span className="text-xs font-medium text-[#E2E8F0]">{layer.name}</span>
            <span className="text-xs text-[#94A3B8]">连接中...</span>
          </div>
        )}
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
            preload="auto"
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
  audioOutputDeviceId = '',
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
  pptSlideIndex = 0,
  pptStepIndex,
  onUpdateLayerInlineText,
  onPptHyperlink,
  onPptStageClickAdvance,
  onPptTelemetry,
  onHtmlHostCommand,
  showForcedExitButton = true,
}: MediaStageProps) {
  const [fallbackState, setFallbackState] = useState<{ mediaId?: string; url: string | null }>({
    mediaId: undefined,
    url: null,
  });
  const [pptBgState, setPptBgState] = useState<{ mediaId?: string; url: string | null }>({
    mediaId: undefined,
    url: null,
  });
  const [primaryFailed, setPrimaryFailed] = useState(false);
  const [stageTimeSec, setStageTimeSec] = useState(0);
  const [stageWidthPx, setStageWidthPx] = useState(1280);
  const [inlineEditLayerId, setInlineEditLayerId] = useState<string | null>(null);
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

  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect?.width;
      if (w && w > 0) setStageWidthPx(w);
    });
    ro.observe(el);
    setStageWidthPx(el.getBoundingClientRect().width || 1280);
    return () => ro.disconnect();
  }, []);

  // Reset inline edit & stage clock when active cue or slide changes
  useEffect(() => {
    setInlineEditLayerId(null);
  }, [item?.id, pptSlideIndex]);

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

  const isPptCue = item?.type === 'ppt';
  const pptTotalSlides = isPptCue ? getPptSlideCount(item) : 0;
  const safePptSlideIndex = isPptCue
    ? Math.max(0, Math.min(Math.max(0, pptTotalSlides - 1), pptSlideIndex))
    : 0;
  const activePptSlide = isPptCue ? getPptSlideByIndex(item, safePptSlideIndex) : null;
  const pptBgMediaId = activePptSlide?.bgMediaId || item?.pptMeta?.bgMediaId;

  const pptBgUrl =
    pptBgMediaId
      ? pptBgState.mediaId === pptBgMediaId
        ? pptBgState.url
        : getCachedMediaObjectUrlSync(pptBgMediaId)
      : null;

  useEffect(() => {
    let cancelled = false;
    if (!pptBgMediaId) {
      setPptBgState({ mediaId: undefined, url: null });
      return;
    }
    const syncUrl = getCachedMediaObjectUrlSync(pptBgMediaId);
    if (syncUrl) {
      setPptBgState({ mediaId: pptBgMediaId, url: syncUrl });
      return;
    }
    setPptBgState({ mediaId: pptBgMediaId, url: null });
    (async () => {
      const u = await getMediaObjectUrl(pptBgMediaId);
      if (!cancelled && u) setPptBgState({ mediaId: pptBgMediaId, url: u });
    })();
    return () => {
      cancelled = true;
    };
  }, [pptBgMediaId, mediaRefreshKey]);

  const rawLayersSnapshot = item
    ? isPptCue
      ? getActivePptSlideLayers(item, safePptSlideIndex)
      : getProgramLayers(item)
    : [];

  const pptStepBatches = isPptCue ? buildPptStepBatches(rawLayersSnapshot) : [];
  const pptTotalSteps = pptStepBatches.length;
  const activePptStep = pptStepIndex ?? 0;

  useEffect(() => {
    if (!isPptCue || !onPptTelemetry) return;
    onPptTelemetry({
      slideIndex: safePptSlideIndex,
      totalSlides: pptTotalSlides,
      stepIndex: activePptStep,
      totalSteps: pptTotalSteps,
    });
  }, [isPptCue, safePptSlideIndex, pptTotalSlides, activePptStep, pptTotalSteps]);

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

  const fallbackUrl =
    item?.fallbackMediaId
      ? fallbackState.mediaId === item.fallbackMediaId
        ? fallbackState.url
        : getCachedMediaObjectUrlSync(item.fallbackMediaId)
      : null;

  useEffect(() => {
    let cancelled = false;
    setPrimaryFailed(false);
    if (!item?.fallbackMediaId) {
      setFallbackState({ mediaId: undefined, url: null });
      return;
    }
    const syncUrl = getCachedMediaObjectUrlSync(item.fallbackMediaId);
    if (syncUrl) {
      setFallbackState({ mediaId: item.fallbackMediaId, url: syncUrl });
      return;
    }
    setFallbackState({ mediaId: item.fallbackMediaId, url: null });
    (async () => {
      const fbUrl = await getMediaObjectUrl(item.fallbackMediaId);
      if (!cancelled && fbUrl) {
        setFallbackState({ mediaId: item.fallbackMediaId, url: fbUrl });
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

  const pptTrans = isPptCue
    ? activePptSlide?.transition || item.pptMeta?.pptTransition
    : undefined;
  const transitionType = isPptCue && pptTrans
    ? pptTrans.type
    : item.inheritGlobalTransition
      ? defaults.transitionType
      : item.transitionType;
  const transitionDur =
    transitionType === 'none'
      ? 0
      : isPptCue && pptTrans
        ? Math.max(0.15, pptTrans.durationMs / 1000)
        : item.inheritGlobalTransition
          ? defaults.transitionDuration
          : item.transitionDuration;

  const layers = layersSnapshot;
  const useFallback = forceFallback || primaryFailed;
  const pptBgGradient = isPptCue
    ? formatGradientCss(activePptSlide?.bgGradient || item.pptMeta?.bgGradient)
    : undefined;
  const stageBg = useFallback
    ? item.fallbackBgColor || '#000000'
    : isPptCue
      ? activePptSlide?.bgColor || item.bgColor || '#0F172A'
      : item.bgColor || defaults.bgColor;

  const primaryVideoLayer = primaryDriverSnapshot;
  const scaleFactor = Math.max(0.18, stageWidthPx / 1280);
  const runPptAnimations = isPptCue && (!editable || pptStepIndex !== undefined);

  // Build per-layer animation state map from PPT step batches
  const pptLayerAnimState = new Map<
    string,
    {
      hidden: boolean;
      effect: string;
      durationSec: number;
      delaySec: number;
      triggeredAtStep: number;
    }
  >();
  if (runPptAnimations && pptStepBatches.length > 0) {
    for (const lyr of layers) {
      const anims = (lyr.pptBehavior?.animations || []).filter((a) => a.effect !== 'none');
      if (anims.length === 0) continue;
      const firstIsEntrance =
        !isPptExitEffect(anims[0].effect) && !isPptEmphasisEffect(anims[0].effect);
      let state = {
        hidden: firstIsEntrance,
        effect: anims[0].effect,
        durationSec: Math.max(0.1, anims[0].durationMs / 1000),
        delaySec: Math.max(0, anims[0].delayMs / 1000),
        triggeredAtStep: -1,
      };
      for (let bIdx = 0; bIdx < pptStepBatches.length; bIdx++) {
        const batchNum = bIdx + 1;
        if (batchNum > activePptStep) break;
        const hits = pptStepBatches[bIdx].filter((e) => e.layerId === lyr.id);
        for (const h of hits) {
          if (isPptExitEffect(h.anim.effect)) {
            state = {
              hidden: true,
              effect: h.anim.effect,
              durationSec: Math.max(0.15, h.anim.durationMs / 1000),
              delaySec: Math.max(0, h.anim.delayMs / 1000),
              triggeredAtStep: batchNum,
            };
          } else {
            state = {
              hidden: false,
              effect: h.anim.effect,
              durationSec: Math.max(0.1, h.anim.durationMs / 1000),
              delaySec: Math.max(0, h.anim.delayMs / 1000),
              triggeredAtStep: batchNum,
            };
          }
        }
      }
      pptLayerAnimState.set(lyr.id, state);
    }
  }

  const getMotionVariants = () => {
    switch (transitionType) {
      case 'slide':
      case 'push':
        return {
          initial: { opacity: 0, x: 48 },
          animate: { opacity: 1, x: 0 },
          exit: { opacity: 0, x: -48 },
        };
      case 'wipe':
        return {
          initial: { clipPath: 'inset(0 100% 0 0)', opacity: 1 },
          animate: { clipPath: 'inset(0 0% 0 0)', opacity: 1 },
          exit: { opacity: 0 },
        };
      case 'zoom':
        return {
          initial: { opacity: 0, scale: 0.9 },
          animate: { opacity: 1, scale: 1 },
          exit: { opacity: 0, scale: 1.04 },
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
  const stageKey = `${item.id}_${isPptCue ? safePptSlideIndex : 0}_${transitionTrigger}_${useFallback ? 'fb' : 'pri'}`;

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
        backgroundImage: !blackout && !useFallback && pptBgGradient ? pptBgGradient : undefined,
        filter: !blackout && brightness !== 100 ? `brightness(${brightness}%)` : undefined,
      }}
      onClick={() => {
        if (!editable && isPptCue && onPptStageClickAdvance) {
          onPptStageClickAdvance();
        }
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
      {(() => {
        const stageContent = (
          <>
            {!useFallback && pptBgUrl ? (
            <img
              src={pptBgUrl}
              alt=""
              className="absolute inset-0 w-full h-full object-cover pointer-events-none"
            />
          ) : null}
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
              style={{ backgroundColor: 'transparent' }}
            >
              <span className="text-xs text-[#64748B] dark:text-[#94A3B8]">
                空白画布 · 可点击上方按钮添加元素或拖入素材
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
              const isInlineEditing = editable && inlineEditLayerId === layer.id;
              const zIndex = isPptCue ? idx + 1 : layers.length - idx;

              const crop = layer.crop;
              const clipStyle =
                crop && (crop.top > 0 || crop.right > 0 || crop.bottom > 0 || crop.left > 0)
                  ? {
                      clipPath: `inset(${crop.top}% ${crop.right}% ${crop.bottom}% ${crop.left}%)`,
                    }
                  : undefined;

              // Universal transforms & border/shadow
              const transforms: string[] = [];
              if (layer.rotation) transforms.push(`rotate(${layer.rotation}deg)`);
              if (layer.flipH) transforms.push('scaleX(-1)');
              if (layer.flipV) transforms.push('scaleY(-1)');
              const transformCss = transforms.length > 0 ? transforms.join(' ') : undefined;
              const borderStyleCss: React.CSSProperties = {};
              if (layer.borderWidth && layer.borderWidth > 0 && layer.borderColor) {
                borderStyleCss.border = `${layer.borderWidth}px ${layer.borderStyle || 'solid'} ${layer.borderColor}`;
              }
              if (layer.borderRadius && layer.borderRadius > 0) {
                borderStyleCss.borderRadius = `${layer.borderRadius}px`;
              }
              if (layer.shadow) {
                borderStyleCss.boxShadow = layer.shadow;
              }

              const layerAnim = pptLayerAnimState.get(layer.id);
              const isAnimHidden = Boolean(layerAnim?.hidden);
              const hasLayerLink =
                !editable &&
                Boolean(layer.pptBehavior?.hlinkAction && layer.pptBehavior.hlinkAction.kind !== 'none');

              let animInitial: Record<string, number | string> = {};
              let animTarget: Record<string, number | string> = {};
              if (layerAnim) {
                if (layerAnim.hidden) {
                  animTarget = { opacity: 0 };
                  animInitial = { opacity: 0 };
                } else if (layerAnim.triggeredAtStep > 0) {
                  if (layerAnim.effect === 'appear') {
                    animInitial = { opacity: 0 };
                    animTarget = { opacity: Math.max(0, Math.min(1, layer.opacity / 100)) };
                  } else if (layerAnim.effect === 'fly_left') {
                    animInitial = { opacity: 0, x: -60 };
                    animTarget = { opacity: Math.max(0, Math.min(1, layer.opacity / 100)), x: 0 };
                  } else if (layerAnim.effect === 'fly_right') {
                    animInitial = { opacity: 0, x: 60 };
                    animTarget = { opacity: Math.max(0, Math.min(1, layer.opacity / 100)), x: 0 };
                  } else if (layerAnim.effect === 'fly_up') {
                    animInitial = { opacity: 0, y: 50 };
                    animTarget = { opacity: Math.max(0, Math.min(1, layer.opacity / 100)), y: 0 };
                  } else if (layerAnim.effect === 'fly_down') {
                    animInitial = { opacity: 0, y: -50 };
                    animTarget = { opacity: Math.max(0, Math.min(1, layer.opacity / 100)), y: 0 };
                  } else if (layerAnim.effect === 'zoom') {
                    animInitial = { opacity: 0, scale: 0.55 };
                    animTarget = { opacity: Math.max(0, Math.min(1, layer.opacity / 100)), scale: 1 };
                  } else if (layerAnim.effect === 'wipe') {
                    animInitial = { opacity: 1, clipPath: 'inset(0 100% 0 0)' };
                    animTarget = { opacity: Math.max(0, Math.min(1, layer.opacity / 100)), clipPath: 'inset(0 0% 0 0)' };
                  } else if (layerAnim.effect === 'pulse') {
                    animInitial = { scale: 1 };
                    animTarget = { scale: 1.06 };
                  } else if (layerAnim.effect === 'bounce') {
                    animInitial = { y: -18 };
                    animTarget = { y: 0 };
                  } else {
                    animInitial = { opacity: 0 };
                    animTarget = { opacity: Math.max(0, Math.min(1, layer.opacity / 100)) };
                  }
                }
              }

              const WrapperEl = (
                <div
                  key={layer.id}
                  style={{
                    left: `${rect.x}%`,
                    top: `${rect.y}%`,
                    width: `${rect.width}%`,
                    height: `${rect.height}%`,
                    opacity: layerAnim ? undefined : Math.max(0, Math.min(1, layer.opacity / 100)),
                    transform: transformCss,
                    zIndex,
                    pointerEvents: isAnimHidden ? 'none' : undefined,
                  }}
                  onMouseDown={(e) => {
                    if (!editable || e.button !== 0 || isInlineEditing) return;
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
                  onDoubleClick={(e) => {
                    if (!editable || layer.locked) return;
                    if (layer.type === 'text' || layer.type === 'shape') {
                      e.stopPropagation();
                      onSelectLayer?.(layer.id);
                      setInlineEditLayerId(layer.id);
                    }
                  }}
                  onClick={(e) => {
                    if (hasLayerLink && layer.pptBehavior?.hlinkAction) {
                      e.stopPropagation();
                      onPptHyperlink?.(layer.pptBehavior.hlinkAction);
                    }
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
                      : hasLayerLink
                        ? 'cursor-pointer'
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
                  <motion.div
                    key={`${layer.id}_st_${layerAnim?.triggeredAtStep ?? 0}_${isAnimHidden ? 'h' : 'v'}`}
                    initial={layerAnim ? animInitial : false}
                    animate={
                      layerAnim
                        ? animTarget
                        : { opacity: Math.max(0, Math.min(1, layer.opacity / 100)) }
                    }
                    transition={
                      layerAnim
                        ? {
                            duration: layerAnim.effect === 'appear' ? 0.01 : layerAnim.durationSec,
                            delay: layerAnim.delaySec,
                            ease: [0.16, 1, 0.3, 1],
                          }
                        : { duration: 0 }
                    }
                    className="w-full h-full overflow-hidden"
                    style={{ ...clipStyle, ...borderStyleCss }}
                  >
                    <LayerContent
                      item={item}
                      layer={layer}
                      editable={editable && layer.id !== implicitAccompanimentLayer?.id}
                      inlineEditing={isInlineEditing}
                      scaleFactor={scaleFactor}
                      isPlaying={isPlaying}
                      isPrimaryTimeDriver={primaryVideoLayer?.id === layer.id}
                      stageTimeSec={stageTimeSec}
                      lyricSyncMode={lyricSyncMode}
                      masterVolume={masterVolume}
                      masterMuted={masterMuted || previewMuted || blackout}
                      brightness={brightness}
                      blackout={blackout}
                      audioOutputDeviceId={audioOutputDeviceId}
                      fitModeOverride={fitModeOverride}
                      mediaRefreshKey={mediaRefreshKey}
                      unlockSeq={unlockSeq}
                      seekRequest={seekRequest}
                      onCommitInlineText={(txt) => {
                        setInlineEditLayerId(null);
                        onUpdateLayerInlineText?.(layer.id, txt);
                      }}
                      onCancelInlineText={() => setInlineEditLayerId(null)}
                      onPptHyperlink={onPptHyperlink}
                      onHtmlHostCommand={onHtmlHostCommand}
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
                  </motion.div>
                  {renderHandles(layer, rect)}
                </div>
              );
              return WrapperEl;
            })
          )}
          </>
        );

        if (transitionType === 'none' || transitionDur <= 0) {
          return (
            <div key={stageKey} className="relative w-full h-full">
              {stageContent}
            </div>
          );
        }

        return (
          <AnimatePresence mode="sync" initial={false}>
            <motion.div
              key={stageKey}
              initial={variants.initial}
              animate={variants.animate}
              exit={variants.exit}
              transition={{ duration: transitionDur, ease: [0.16, 1, 0.3, 1] }}
              className="absolute inset-0 w-full h-full"
            >
              {stageContent}
            </motion.div>
          </AnimatePresence>
        );
      })()}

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

      {(() => {
        const forcedExitLayer =
          !editable && showForcedExitButton && !useFallback && !blackout
            ? layers.find((l) => l.visible && l.type === 'html' && l.htmlConfig?.forceExitButton)
            : undefined;
        if (!forcedExitLayer) return null;
        const exitAction = forcedExitLayer.htmlConfig?.exitAction || 'standby';
        return (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              if (forcedExitLayer.htmlConfig?.enableHooks !== false) {
                triggerActiveHtmlBeforeExit(exitAction);
              } else {
                onHtmlHostCommand?.({ type: 'exit', action: exitAction });
              }
            }}
            className="absolute top-3 right-3 z-30 h-8 px-3 rounded-md bg-[#0F1318]/90 hover:bg-[#1E293B] border border-[#334155] text-[#F8FAFC] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer shadow-lg transition-colors"
          >
            <LogOut className="w-3.5 h-3.5 shrink-0" />
            <span>{exitAction === 'next' ? '下一节目' : '退出'}</span>
          </button>
        );
      })()}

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
