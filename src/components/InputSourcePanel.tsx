import { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Code2,
  Film,
  FolderArchive,
  Globe,
  Grid,
  Image as ImageIcon,
  Mic,
  Monitor,
  MonitorPlay,
  Music,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Trash2,
  Type,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import {
  HtmlExitAction,
  HtmlHostingMode,
  HtmlSourceMode,
  InputSource,
  InputSourceType,
  MediaAsset,
  MediaAssetType,
  PeerInfo,
  TerminalDeviceInfo,
  UnifiedAudioTarget,
  createDefaultCropConfig,
  createId,
  formatDurationCompact,
  getInputSourceTypeLabel,
} from '../types/program';
import {
  DiscoveredMediaDevice,
  addInputSource,
  deleteInputSource,
  enumerateVideoAndAudioDevices,
} from '../services/inputSourceStore';
import { saveMediaBlob } from '../services/mediaStore';
import {
  inspectHtmlZipBlob,
  normalizeWebUrl,
  publishHtmlServiceToServer,
} from '../services/htmlBundleHelper';
import { sanitizeHtmlSlug } from '../services/htmlBridgeScript';
import { loadSavedServerUrl } from '../services/startupConfig';
import { syncClient } from '../services/syncClient';
import { ingestFileToAsset } from '../services/mediaLibraryStore';
import { requestLocalMediaPermissions } from '../services/deviceRegistry';
import { sharedLyricFollowEngine } from '../services/lyricFollowEngine';

interface InputSourcePanelProps {
  open: boolean;
  sources: InputSource[];
  assets?: MediaAsset[];
  peers?: PeerInfo[];
  hasActiveProgram: boolean;
  onClose: () => void;
  onAddSourceAsLayer: (source: InputSource) => void;
  onCreateProgramFromSource: (source: InputSource) => void;
  onUploadToLibrary?: (files: FileList) => Promise<void>;
  onOpenTerminalDevices?: () => void;
}

type PanelMode = 'pool' | 'devices' | 'create';
type PoolFilter = 'all' | 'asset' | 'media' | 'device' | 'stream' | 'text' | 'html' | 'testpattern';
type CreateSourceKind = 'asset' | 'file' | 'device' | 'stream' | 'text' | 'html' | 'testpattern';

function getMediaFileDuration(file: File, isAudio: boolean): Promise<number> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const el = document.createElement(isAudio ? 'audio' : 'video');
    el.preload = 'metadata';
    const done = (val: number) => {
      URL.revokeObjectURL(url);
      resolve(val);
    };
    el.onloadedmetadata = () => {
      const d = Number.isFinite(el.duration) && el.duration > 0 ? Math.round(el.duration * 10) / 10 : 10;
      done(d);
    };
    el.onerror = () => done(10);
    el.src = url;
  });
}

function getSourceIcon(type: InputSourceType) {
  switch (type) {
    case 'asset':
      return <FolderArchive className="w-4 h-4 text-[#2563EB] shrink-0" />;
    case 'video':
      return <Film className="w-4 h-4 text-[#2563EB] shrink-0" />;
    case 'audio':
      return <Music className="w-4 h-4 text-[#16A34A] shrink-0" />;
    case 'device':
      return <Camera className="w-4 h-4 text-[#D97706] shrink-0" />;
    case 'stream':
      return <Radio className="w-4 h-4 text-[#2563EB] shrink-0" />;
    case 'text':
      return <Type className="w-4 h-4 text-[#64748B] dark:text-[#94A3B8] shrink-0" />;
    case 'testpattern':
      return <Grid className="w-4 h-4 text-[#64748B] dark:text-[#94A3B8] shrink-0" />;
    case 'color':
      return <MonitorPlay className="w-4 h-4 text-[#64748B] dark:text-[#94A3B8] shrink-0" />;
    case 'html':
      return <Code2 className="w-4 h-4 text-[#2563EB] shrink-0" />;
    case 'lyric':
      return <Music className="w-4 h-4 text-[#06B6D4] shrink-0" />;
  }
}

export function InputSourcePanel({
  open,
  sources,
  assets = [],
  peers = [],
  hasActiveProgram,
  onClose,
  onAddSourceAsLayer,
  onCreateProgramFromSource,
  onUploadToLibrary,
  onOpenTerminalDevices,
}: InputSourcePanelProps) {
  const [mode, setMode] = useState<PanelMode>('pool');
  const [filter, setFilter] = useState<PoolFilter>('all');
  const [createKind, setCreateKind] = useState<CreateSourceKind>('asset');
  const [deviceKindFilter, setDeviceKindFilter] = useState<'all' | 'videoinput' | 'audioinput'>('all');
  const [followMicTarget, setFollowMicTarget] = useState<UnifiedAudioTarget | null>(() =>
    sharedLyricFollowEngine.getFollowMicTarget()
  );
  const [deviceTabNotice, setDeviceTabNotice] = useState<string | null>(null);

  // Media Library browsing state in create mode
  const [assetSearch, setAssetSearch] = useState('');
  const [assetFilter, setAssetFilter] = useState<'all' | MediaAssetType>('all');
  const [uploadingAsset, setUploadingAsset] = useState(false);
  const libraryFileInputRef = useRef<HTMLInputElement>(null);

  // File upload state
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploadingFile, setUploadingFile] = useState(false);

  // Device capture state
  const [devices, setDevices] = useState<DiscoveredMediaDevice[]>([]);
  const [scanningDevices, setScanningDevices] = useState(false);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [deviceSourceName, setDeviceSourceName] = useState('');
  const devicePreviewRef = useRef<HTMLVideoElement>(null);

  // Stream state
  const [streamName, setStreamName] = useState('');
  const [streamUrl, setStreamUrl] = useState('');
  const [streamProtocol, setStreamProtocol] = useState<'hls' | 'webrtc' | 'http'>('hls');

  // Text caption state
  const [textName, setTextName] = useState('');
  const [textContent, setTextContent] = useState('现场导播字幕测试');
  const [textColor, setTextColor] = useState('#FFFFFF');
  const [textBgColor, setTextBgColor] = useState('#0F172A');
  const [textBgOpaque, setTextBgOpaque] = useState(true);
  const [textSize, setTextSize] = useState(32);
  const [textScroll, setTextScroll] = useState(false);
  const [textAlignment, setTextAlignment] = useState<'left' | 'center' | 'right'>('center');

  // Test pattern state
  const [testName, setTestName] = useState('SMPTE 校色条');
  const [testToneEnabled, setTestToneEnabled] = useState(true);

  // HTML / Web state
  const [htmlSubMode, setHtmlSubMode] = useState<HtmlSourceMode>('url');
  const [htmlName, setHtmlName] = useState('');
  const [htmlUrl, setHtmlUrl] = useState('');
  const [htmlScalePct, setHtmlScalePct] = useState(100);
  const [htmlInteractive, setHtmlInteractive] = useState(true);
  const [htmlHostingMode, setHtmlHostingMode] = useState<HtmlHostingMode>('local');
  const [htmlServiceSlug, setHtmlServiceSlug] = useState('');
  const [htmlServicePort, setHtmlServicePort] = useState('');
  const [htmlEnableHooks, setHtmlEnableHooks] = useState(true);
  const [htmlForceExitButton, setHtmlForceExitButton] = useState(false);
  const [htmlExitAction, setHtmlExitAction] = useState<HtmlExitAction>('standby');
  const [uploadingHtml, setUploadingHtml] = useState(false);
  const htmlFileInputRef = useRef<HTMLInputElement>(null);
  const htmlZipInputRef = useRef<HTMLInputElement>(null);

  // Shared volume state for new source
  const [sourceVolume, setSourceVolume] = useState(85);
  const [formNotice, setFormNotice] = useState<string | null>(null);

  const scanHardwareDevices = async () => {
    setScanningDevices(true);
    setFormNotice(null);
    try {
      const res = await enumerateVideoAndAudioDevices();
      setDevices(res.videoInputs);
      if (res.videoInputs.length > 0 && !selectedDeviceId) {
        setSelectedDeviceId(res.videoInputs[0].deviceId);
        if (!deviceSourceName) {
          setDeviceSourceName(res.videoInputs[0].label);
        }
      } else if (res.videoInputs.length === 0) {
        setFormNotice('未检测到可用的摄像头或视频采集卡');
      }
    } finally {
      setScanningDevices(false);
    }
  };

  useEffect(() => {
    return sharedLyricFollowEngine.subscribeFollowMicState((info) => {
      setFollowMicTarget(info.target);
    });
  }, []);

  useEffect(() => {
    if (!open || mode !== 'devices') return;
    setDeviceTabNotice(null);
    void syncClient.publishLocalDevices();
    void scanHardwareDevices();
  }, [open, mode]);

  useEffect(() => {
    if (!open || mode !== 'create' || createKind !== 'device') return;
    void scanHardwareDevices();
  }, [open, mode, createKind]);

  // Live camera preview in create mode
  useEffect(() => {
    if (!open || mode !== 'create' || createKind !== 'device' || !selectedDeviceId) {
      return;
    }
    let cancelled = false;
    let activeStream: MediaStream | null = null;
    if (!navigator.mediaDevices?.getUserMedia) return;

    (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { deviceId: { exact: selectedDeviceId } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        activeStream = stream;
        if (devicePreviewRef.current) {
          devicePreviewRef.current.srcObject = stream;
          devicePreviewRef.current.play().catch(() => {});
        }
      } catch {
        // Ignore preview error
      }
    })();

    return () => {
      cancelled = true;
      if (activeStream) {
        activeStream.getTracks().forEach((t) => t.stop());
      }
      if (devicePreviewRef.current) {
        devicePreviewRef.current.srcObject = null;
      }
    };
  }, [open, mode, createKind, selectedDeviceId]);

  if (!open) return null;

  const filteredSources = sources.filter((s) => {
    if (filter === 'all') return true;
    if (filter === 'asset') return s.type === 'asset' || Boolean(s.assetId);
    if (filter === 'media') return s.type === 'video' || s.type === 'audio';
    return s.type === filter;
  });

  const filteredAssets = assets.filter((a) => {
    if (assetFilter !== 'all' && a.type !== assetFilter) return false;
    const q = assetSearch.trim().toLowerCase();
    if (!q) return true;
    return a.name.toLowerCase().includes(q) || a.fileName.toLowerCase().includes(q);
  });

  const handleAddAssetAsInputSource = (asset: MediaAsset, action?: 'layer' | 'program') => {
    const existing = sources.find((s) => s.assetId === asset.id);
    let targetSource = existing;
    if (!targetSource) {
      targetSource = addInputSource({
        name: asset.name,
        type: 'asset',
        assetId: asset.id,
        mediaId: asset.mediaId,
        fileName: asset.fileName,
        mimeType: asset.mimeType,
        thumbnailDataUrl: asset.thumbnailDataUrl,
        duration: asset.duration,
        lyricConfig:
          asset.type === 'song'
            ? {
                songId: asset.songId || asset.songData?.id || '',
                stylePreset: 'multi_scroll',
                fontSize: asset.songData?.fontSize || 42,
                bgTransparent: true,
                textStroke: true,
              }
            : undefined,
        volume: 85,
        muted: false,
        crop: createDefaultCropConfig(),
      });
    }

    if (action === 'layer' && hasActiveProgram) {
      onAddSourceAsLayer(targetSource);
      onClose();
    } else if (action === 'program') {
      onCreateProgramFromSource(targetSource);
      onClose();
    } else {
      setMode('pool');
      setFilter('all');
    }
  };

  const handleLibraryUploadFromPanel = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploadingAsset(true);
    setFormNotice(null);
    try {
      if (onUploadToLibrary) {
        await onUploadToLibrary(files);
      } else {
        for (const file of Array.from(files)) {
          await ingestFileToAsset(file);
        }
      }
    } catch (err) {
      setFormNotice(err instanceof Error ? err.message : '上传素材失败');
    } finally {
      setUploadingAsset(false);
    }
  };

  const handleLocalFileUpload = async (files: FileList | null, insertImmediately: boolean) => {
    if (!files || files.length === 0) return;
    setUploadingFile(true);
    setFormNotice(null);
    try {
      for (const file of Array.from(files)) {
        const isAudio =
          file.type.startsWith('audio/') ||
          /\.(mp3|wav|aac|m4a|flac|opus|oga)$/i.test(file.name);
        const mediaId = createId('med');
        const duration = await getMediaFileDuration(file, isAudio);
        await saveMediaBlob(mediaId, file, file.name);
        void syncClient.syncRawMediaToServerAndPeers(
          mediaId,
          file.name,
          file.type || (isAudio ? 'audio/mpeg' : 'video/mp4'),
          file
        );

        const cleanName = file.name.replace(/\.[^.]+$/, '') || file.name;
        const created = addInputSource({
          name: cleanName,
          type: isAudio ? 'audio' : 'video',
          mediaId,
          fileName: file.name,
          mimeType: file.type,
          duration,
          volume: sourceVolume,
          muted: false,
          crop: createDefaultCropConfig(),
        });

        if (insertImmediately && hasActiveProgram) {
          onAddSourceAsLayer(created);
        }
      }
      setMode('pool');
      if (insertImmediately && hasActiveProgram) {
        onClose();
      }
    } catch (err) {
      setFormNotice(err instanceof Error ? err.message : '导入文件失败');
    } finally {
      setUploadingFile(false);
    }
  };

  const handleHtmlSingleFileUpload = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    setUploadingHtml(true);
    setFormNotice(null);
    try {
      const mediaId = createId('html');
      const typedBlob = new Blob([await file.arrayBuffer()], {
        type: 'text/html; charset=utf-8',
      });
      await saveMediaBlob(mediaId, typedBlob, file.name);
      void syncClient.syncRawMediaToServerAndPeers(
        mediaId,
        file.name,
        'text/html; charset=utf-8',
        typedBlob
      );

      const cleanName = htmlName.trim() || file.name.replace(/\.[^.]+$/, '') || file.name;
      let resolvedHosting: HtmlHostingMode = htmlHostingMode;
      let resolvedSlug: string | undefined;
      let resolvedPort: number | undefined;

      if (htmlHostingMode === 'server') {
        const serverBase =
          loadSavedServerUrl() ||
          (typeof window !== 'undefined' ? window.location.origin : '');
        const parsedPort = htmlServicePort.trim() ? parseInt(htmlServicePort.trim(), 10) : 0;
        const slugCandidate = sanitizeHtmlSlug(htmlServiceSlug || cleanName) || mediaId;
        const res = await publishHtmlServiceToServer(serverBase, {
          mode: 'file',
          bundleId: mediaId,
          fileName: file.name,
          name: cleanName,
          slug: slugCandidate,
          port: Number.isFinite(parsedPort) ? parsedPort : 0,
          enableHooks: htmlEnableHooks,
          blob: typedBlob,
        });
        if (res.ok && res.service) {
          resolvedSlug = res.service.slug;
          resolvedPort = (res.service.port || 0) > 0 ? res.service.port : undefined;
        } else {
          resolvedHosting = 'local';
          setFormNotice(res.error || '服务端 HTML 服务启动失败，已改为本地运行');
        }
      }

      addInputSource({
        name: cleanName,
        type: 'html',
        mediaId,
        fileName: file.name,
        mimeType: 'text/html; charset=utf-8',
        htmlConfig: {
          mode: 'file',
          bundleId: mediaId,
          scalePct: htmlScalePct,
          interactive: htmlInteractive,
          hostingMode: resolvedHosting,
          serviceSlug: resolvedSlug,
          servicePort: resolvedPort,
          enableHooks: htmlEnableHooks,
          forceExitButton: htmlForceExitButton,
          exitAction: htmlExitAction,
        },
        volume: 0,
        muted: true,
        crop: createDefaultCropConfig(),
      });
      setHtmlName('');
      setHtmlServiceSlug('');
      setHtmlServicePort('');
      setMode('pool');
    } catch (err) {
      setFormNotice(err instanceof Error ? err.message : '导入 HTML 文件失败');
    } finally {
      setUploadingHtml(false);
    }
  };

  const handleHtmlZipUpload = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    setUploadingHtml(true);
    setFormNotice(null);
    try {
      const inspected = await inspectHtmlZipBlob(file);
      const bundleId = createId('htmzip');
      const zipBlob = new Blob([await file.arrayBuffer()], { type: 'application/zip' });
      await saveMediaBlob(bundleId, zipBlob, file.name);

      const serverBase =
        loadSavedServerUrl() ||
        (typeof window !== 'undefined' ? window.location.origin : '');
      const cleanName = htmlName.trim() || file.name.replace(/\.zip$/i, '') || file.name;

      let resolvedHosting: HtmlHostingMode = htmlHostingMode;
      let resolvedSlug: string | undefined;
      let resolvedPort: number | undefined;
      let resolvedEntryPath = inspected.entryPath;

      if (htmlHostingMode === 'server') {
        const parsedPort = htmlServicePort.trim() ? parseInt(htmlServicePort.trim(), 10) : 0;
        const slugCandidate = sanitizeHtmlSlug(htmlServiceSlug || cleanName) || bundleId;
        const res = await publishHtmlServiceToServer(serverBase, {
          mode: 'zip',
          bundleId,
          fileName: file.name,
          name: cleanName,
          slug: slugCandidate,
          port: Number.isFinite(parsedPort) ? parsedPort : 0,
          enableHooks: htmlEnableHooks,
          blob: zipBlob,
        });
        if (res.ok && res.service) {
          resolvedSlug = res.service.slug;
          resolvedPort = (res.service.port || 0) > 0 ? res.service.port : undefined;
          resolvedEntryPath = res.service.entryPath || resolvedEntryPath;
        } else {
          resolvedHosting = 'local';
          setFormNotice(res.error || '服务端 HTML 服务启动失败，已改为本地运行');
        }
      }

      void syncClient.syncRawMediaToServerAndPeers(
        bundleId,
        file.name,
        'application/zip',
        zipBlob
      );

      addInputSource({
        name: cleanName,
        type: 'html',
        mediaId: bundleId,
        fileName: file.name,
        mimeType: 'application/zip',
        htmlConfig: {
          mode: 'zip',
          bundleId,
          entryPath: resolvedEntryPath,
          scalePct: htmlScalePct,
          interactive: htmlInteractive,
          hostingMode: resolvedHosting,
          serviceSlug: resolvedSlug,
          servicePort: resolvedPort,
          enableHooks: htmlEnableHooks,
          forceExitButton: htmlForceExitButton,
          exitAction: htmlExitAction,
        },
        volume: 0,
        muted: true,
        crop: createDefaultCropConfig(),
      });
      setHtmlName('');
      setHtmlServiceSlug('');
      setHtmlServicePort('');
      setMode('pool');
    } catch (err) {
      setFormNotice(err instanceof Error ? err.message : '解包 HTML 压缩包失败');
    } finally {
      setUploadingHtml(false);
    }
  };

  const handleCreateOtherSource = (insertImmediately: boolean) => {
    setFormNotice(null);
    let created: InputSource | null = null;

    if (createKind === 'device') {
      if (!selectedDeviceId) {
        setFormNotice('请先选择摄像头或采集卡设备');
        return;
      }
      const dev = devices.find((d) => d.deviceId === selectedDeviceId);
      created = addInputSource({
        name: deviceSourceName.trim() || dev?.label || '视频采集输入',
        type: 'device',
        deviceId: selectedDeviceId,
        deviceLabel: dev?.label,
        volume: sourceVolume,
        muted: true,
        crop: createDefaultCropConfig(),
      });
    } else if (createKind === 'stream') {
      const trimmedUrl = streamUrl.trim();
      if (!trimmedUrl) {
        setFormNotice('请输入网络流地址');
        return;
      }
      created = addInputSource({
        name: streamName.trim() || `网络流 (${streamProtocol.toUpperCase()})`,
        type: 'stream',
        streamUrl: trimmedUrl,
        streamProtocol,
        volume: sourceVolume,
        muted: false,
        crop: createDefaultCropConfig(),
      });
    } else if (createKind === 'text') {
      if (!textContent.trim()) {
        setFormNotice('请输入字幕内容');
        return;
      }
      const bg = textBgOpaque ? textBgColor : 'transparent';
      created = addInputSource({
        name: textName.trim() || textContent.trim().slice(0, 14),
        type: 'text',
        textContent: textContent.trim(),
        textColor,
        textBgColor: bg,
        textSize,
        textScroll,
        textAlignment,
        volume: 0,
        muted: true,
        crop: createDefaultCropConfig(),
      });
    } else if (createKind === 'html') {
      const normalized = normalizeWebUrl(htmlUrl);
      if (!normalized) {
        setFormNotice('请输入有效的 http:// 或 https:// 网页地址');
        return;
      }
      let hostLabel = normalized;
      try {
        hostLabel = new URL(normalized).hostname;
      } catch {
        hostLabel = normalized;
      }
      created = addInputSource({
        name: htmlName.trim() || `网页 · ${hostLabel}`,
        type: 'html',
        htmlConfig: {
          mode: 'url',
          url: normalized,
          scalePct: htmlScalePct,
          interactive: htmlInteractive,
          enableHooks: htmlEnableHooks,
          forceExitButton: htmlForceExitButton,
          exitAction: htmlExitAction,
        },
        volume: 0,
        muted: true,
        crop: createDefaultCropConfig(),
      });
      setHtmlName('');
      setHtmlUrl('');
    } else if (createKind === 'testpattern') {
      created = addInputSource({
        name: testName.trim() || 'SMPTE 校色条',
        type: 'testpattern',
        testAudioTone: testToneEnabled,
        testAudioFrequency: 1000,
        volume: sourceVolume,
        muted: !testToneEnabled,
        crop: createDefaultCropConfig(),
      });
    }

    if (created) {
      if (insertImmediately && hasActiveProgram) {
        onAddSourceAsLayer(created);
        onClose();
      } else {
        setMode('pool');
      }
    }
  };

  const isLegacyStreamUrl =
    streamUrl.trim().toLowerCase().startsWith('rtmp://') ||
    streamUrl.trim().toLowerCase().startsWith('rtsp://');

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 sm:p-4 select-none"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full sm:max-w-3xl max-h-[82vh] flex flex-col bg-[#FFFFFF] dark:bg-[#181C22] border-t sm:border border-[#E2E8F0] dark:border-[#2D3542] rounded-t-2xl sm:rounded-lg overflow-hidden shadow-2xl">
        {/* Mobile Pull Bar */}
        <div className="sm:hidden pt-2 pb-1 flex justify-center">
          <div className="w-10 h-1 bg-[#CBD5E1] dark:bg-[#475569] rounded-full" />
        </div>

        {/* Header */}
        <div className="h-12 px-4 sm:px-5 border-b border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <span className="text-sm font-semibold text-[#0F172A] dark:text-[#F3F4F6] whitespace-nowrap">
              输入源池
            </span>
            <div className="flex items-center p-0.5 rounded bg-[#F1F5F9] dark:bg-[#0F1318] border border-[#E2E8F0] dark:border-[#2D3542]">
              <button
                type="button"
                onClick={() => {
                  setMode('pool');
                  setFormNotice(null);
                }}
                className={`h-6 px-2.5 rounded text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  mode === 'pool'
                    ? 'bg-[#FFFFFF] dark:bg-[#222832] text-[#0F172A] dark:text-[#F3F4F6]'
                    : 'text-[#64748B] dark:text-[#94A3B8]'
                }`}
              >
                全部信号 ({sources.length})
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('devices');
                  setFormNotice(null);
                  setDeviceTabNotice(null);
                }}
                className={`h-6 px-2.5 rounded text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer ${
                  mode === 'devices'
                    ? 'bg-[#FFFFFF] dark:bg-[#222832] text-[#0F172A] dark:text-[#F3F4F6]'
                    : 'text-[#64748B] dark:text-[#94A3B8]'
                }`}
              >
                <Camera className="w-3 h-3 shrink-0" />
                <span>设备</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('create');
                  if (createKind === 'device') setCreateKind('asset');
                  setFormNotice(null);
                }}
                className={`h-6 px-2.5 rounded text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer ${
                  mode === 'create'
                    ? 'bg-[#2563EB] text-white'
                    : 'text-[#64748B] dark:text-[#94A3B8]'
                }`}
              >
                <Plus className="w-3 h-3 shrink-0" />
                <span>新增输入</span>
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="w-8 h-8 rounded flex items-center justify-center text-[#64748B] dark:text-[#94A3B8] hover:bg-[#F1F5F9] dark:hover:bg-[#222832] cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {mode === 'devices' ? (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <div className="px-4 py-2.5 border-b border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-between gap-2 shrink-0 flex-wrap">
              <div className="flex items-center gap-1">
                {(
                  [
                    { id: 'all', label: '全部' },
                    { id: 'videoinput', label: '视频' },
                    { id: 'audioinput', label: '音频' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setDeviceKindFilter(item.id)}
                    className={`h-7 px-2.5 rounded text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                      deviceKindFilter === item.id
                        ? 'bg-[#2563EB] text-white'
                        : 'bg-[#F8FAFC] dark:bg-[#222832] border border-[#E2E8F0] dark:border-[#2D3542] text-[#475569] dark:text-[#94A3B8]'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={scanningDevices}
                  onClick={async () => {
                    await syncClient.publishLocalDevices();
                    await scanHardwareDevices();
                  }}
                  className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3 h-3 ${scanningDevices ? 'animate-spin' : ''}`} />
                  <span>刷新</span>
                </button>
                {onOpenTerminalDevices && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenTerminalDevices();
                    }}
                    className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Monitor className="w-3 h-3" />
                    <span>终端管理</span>
                  </button>
                )}
              </div>
            </div>

            {deviceTabNotice && (
              <div className="mx-4 mt-3 px-3 py-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#111418] text-xs text-[#0F172A] dark:text-[#F3F4F6]">
                {deviceTabNotice}
              </div>
            )}

            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              {(() => {
                const selfId = syncClient.getClientId();
                const selfLabel = syncClient.getNodeDisplayName();
                const peerGroups: Array<{
                  clientId: string;
                  label: string;
                  mode: string;
                  isSelf: boolean;
                  devices: TerminalDeviceInfo[];
                }> = [];

                const localSnap = syncClient.getLocalDeviceSnapshot();
                const seenPeers = new Set<string>();

                // Ensure self is always listed first even offline
                const selfDevices: TerminalDeviceInfo[] = (localSnap?.devices || []).filter(
                  (d) => d.kind === 'videoinput' || d.kind === 'audioinput'
                );
                if (selfDevices.length === 0 && devices.length > 0) {
                  for (const d of devices) {
                    selfDevices.push({
                      deviceId: d.deviceId,
                      kind: d.kind === 'audioinput' ? 'audioinput' : 'videoinput',
                      label: d.label,
                      permissionGranted: true,
                    });
                  }
                }
                seenPeers.add(selfId);
                peerGroups.push({
                  clientId: selfId,
                  label: selfLabel,
                  mode: 'director',
                  isSelf: true,
                  devices: selfDevices,
                });

                for (const p of peers) {
                  if (seenPeers.has(p.clientId)) continue;
                  seenPeers.add(p.clientId);
                  peerGroups.push({
                    clientId: p.clientId,
                    label: p.label,
                    mode: p.mode,
                    isSelf: false,
                    devices: (p.deviceSnapshot?.devices || []).filter(
                      (d) => d.kind === 'videoinput' || d.kind === 'audioinput'
                    ),
                  });
                }

                const buildSrc = (
                  ownerClientId: string,
                  ownerLabel: string,
                  dev: TerminalDeviceInfo
                ): InputSource => ({
                  id: createId('src'),
                  name: `${ownerLabel} · ${dev.label}`,
                  type: 'device',
                  deviceId: dev.deviceId,
                  deviceLabel: dev.label,
                  deviceKind: dev.kind === 'audioinput' ? 'audioinput' : 'videoinput',
                  ownerClientId,
                  ownerLabel,
                  volume: 85,
                  muted: false,
                  crop: createDefaultCropConfig(),
                  createdAt: new Date().toISOString(),
                });

                return peerGroups.map((group) => {
                  const visibleDevs = group.devices.filter((d) =>
                    deviceKindFilter === 'all' ? true : d.kind === deviceKindFilter
                  );
                  return (
                    <div
                      key={group.clientId}
                      className="rounded-lg border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#111418] overflow-hidden"
                    >
                      <div className="px-3.5 py-2.5 bg-[#F8FAFC] dark:bg-[#181C22] border-b border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-xs font-semibold text-[#0F172A] dark:text-[#F3F4F6] truncate">
                            {group.label}
                          </span>
                          <span className="text-[11px] font-mono-tabular text-[#64748B] dark:text-[#94A3B8] shrink-0">
                            {group.isSelf
                              ? '本机'
                              : group.mode === 'screen'
                                ? '大屏'
                                : group.mode === 'remote'
                                  ? '遥控'
                                  : '导播'}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            if (group.isSelf) {
                              const res = await requestLocalMediaPermissions('both');
                              await syncClient.publishLocalDevices();
                              await scanHardwareDevices();
                              setDeviceTabNotice(
                                res.ok ? '已更新本机设备权限' : `授权失败: ${res.error || '未允许'}`
                              );
                            } else {
                              syncClient.probeRemoteDevices(group.clientId, 'both');
                              setDeviceTabNotice(`已向 ${group.label} 发送授权请求`);
                            }
                          }}
                          className="h-6 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] text-[11px] font-medium whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          {group.isSelf ? '授权' : '请求授权'}
                        </button>
                      </div>

                      <div className="divide-y divide-[#E2E8F0] dark:divide-[#2D3542]">
                        {visibleDevs.map((dev) => {
                          const isAudio = dev.kind === 'audioinput';
                          const isFollowActive =
                            isAudio &&
                            followMicTarget?.ownerClientId === group.clientId &&
                            followMicTarget?.deviceId === dev.deviceId;
                          return (
                            <div
                              key={`${group.clientId}::${dev.deviceId}`}
                              className="px-3.5 py-2.5 flex items-center justify-between gap-2"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                {isAudio ? (
                                  <Mic className="w-3.5 h-3.5 text-[#16A34A] shrink-0" />
                                ) : (
                                  <Camera className="w-3.5 h-3.5 text-[#D97706] shrink-0" />
                                )}
                                <span className="text-xs text-[#0F172A] dark:text-[#F3F4F6] truncate">
                                  {dev.label}
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                {isAudio && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      sharedLyricFollowEngine.setFollowMicTarget({
                                        ownerClientId: group.clientId,
                                        ownerLabel: group.label,
                                        deviceId: dev.deviceId,
                                        deviceLabel: dev.label,
                                      });
                                      setDeviceTabNotice(`已设为打轴拾音: ${group.label} · ${dev.label}`);
                                    }}
                                    className={`h-7 px-2 rounded text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                                      isFollowActive
                                        ? 'bg-[#16A34A] text-white'
                                        : 'border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-[#0F172A] dark:text-[#F3F4F6]'
                                    }`}
                                  >
                                    {isFollowActive ? '打轴中' : '打轴'}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => {
                                    const created = addInputSource(
                                      buildSrc(group.clientId, group.label, dev)
                                    );
                                    setDeviceTabNotice(`已加入信号池: ${created.name}`);
                                  }}
                                  className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                                >
                                  加入信号
                                </button>
                                {hasActiveProgram && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const created = addInputSource(
                                        buildSrc(group.clientId, group.label, dev)
                                      );
                                      onAddSourceAsLayer(created);
                                      onClose();
                                    }}
                                    className="h-7 px-2 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                                  >
                                    置入
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                        {visibleDevs.length === 0 && (
                          <div className="px-3.5 py-3 text-xs text-[#64748B] dark:text-[#94A3B8]">
                            暂无匹配设备
                          </div>
                        )}
                      </div>
                    </div>
                  );
                });
              })()}
            </div>
          </div>
        ) : mode === 'pool' ? (
          <>
            {/* Filter Tabs */}
            <div className="px-4 sm:px-5 py-2.5 border-b border-[#E2E8F0] dark:border-[#2D3542] flex items-center gap-1.5 overflow-x-auto shrink-0">
              {(
                [
                  { id: 'all', label: '全部' },
                  { id: 'asset', label: '素材库' },
                  { id: 'media', label: '音视频' },
                  { id: 'device', label: '采集设备' },
                  { id: 'stream', label: '网络流' },
                  { id: 'text', label: '图文字幕' },
                  { id: 'html', label: '网页' },
                  { id: 'testpattern', label: '测试彩条' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={`h-7 px-2.5 rounded text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                    filter === tab.id
                      ? 'bg-[#2563EB] text-white'
                      : 'bg-[#F8FAFC] dark:bg-[#222832] text-[#475569] dark:text-[#94A3B8] border border-[#E2E8F0] dark:border-[#2D3542]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* Source Pool List */}
            <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-2">
              {filteredSources.length === 0 ? (
                <div className="py-14 flex flex-col items-center justify-center text-center gap-3">
                  <span className="text-xs text-[#64748B] dark:text-[#94A3B8]">
                    当前分类暂无输入源
                  </span>
                  <button
                    type="button"
                    onClick={() => setMode('create')}
                    className="h-8 px-3 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium whitespace-nowrap cursor-pointer"
                  >
                    添加输入源
                  </button>
                </div>
              ) : (
                filteredSources.map((src) => (
                  <div
                    key={src.id}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData('application/x-xinyitong-input', src.id);
                    }}
                    className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#131720] hover:border-[#2563EB] transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-8 h-8 rounded bg-[#FFFFFF] dark:bg-[#1E232B] border border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-center shrink-0">
                        {getSourceIcon(src.type)}
                      </div>
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-[#0F172A] dark:text-[#F3F4F6] truncate">
                          {src.name}
                        </div>
                        <div className="text-xs text-[#64748B] dark:text-[#94A3B8] truncate">
                          {getInputSourceTypeLabel(src.type)}
                          {src.assetId ? ' · 素材库' : ''}
                          {src.streamUrl ? ` · ${src.streamUrl}` : ''}
                          {src.deviceLabel ? ` · ${src.deviceLabel}` : ''}
                          {src.htmlConfig?.url ? ` · ${src.htmlConfig.url}` : ''}
                          {src.htmlConfig?.entryPath ? ` · ${src.htmlConfig.entryPath}` : ''}
                          {src.lyricConfig ? ` · 歌曲同步` : ''}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {hasActiveProgram && (
                        <button
                          type="button"
                          onClick={() => {
                            onAddSourceAsLayer(src);
                            onClose();
                          }}
                          className="h-7 px-2.5 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          置入
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          onCreateProgramFromSource(src);
                          onClose();
                        }}
                        className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] text-[#0F172A] dark:text-[#F3F4F6] text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        新建
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteInputSource(src.id)}
                        aria-label="删除输入源"
                        className="w-7 h-7 rounded flex items-center justify-center text-[#64748B] hover:text-[#DC2626] hover:bg-[#FEE2E2] dark:hover:bg-[#7F1D1D]/30 cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </>
        ) : (
          /* Create Source Form */
          <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
            {/* Kind Selector */}
            <div className="grid grid-cols-4 sm:grid-cols-7 gap-1.5">
              {(
                [
                  { id: 'asset', label: '素材库', icon: FolderArchive },
                  { id: 'file', label: '本地文件', icon: Upload },
                  { id: 'stream', label: '网络流', icon: Radio },
                  { id: 'text', label: '图文字幕', icon: Type },
                  { id: 'html', label: '网页', icon: Globe },
                  { id: 'testpattern', label: '测试彩条', icon: Grid },
                ] as const
              ).map((kind) => {
                const Icon = kind.icon;
                const active = createKind === kind.id;
                return (
                  <button
                    key={kind.id}
                    type="button"
                    onClick={() => {
                      setCreateKind(kind.id);
                      setFormNotice(null);
                    }}
                    className={`h-9 px-1 rounded border text-xs font-medium flex items-center justify-center gap-1 whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? 'bg-[#2563EB] border-[#2563EB] text-white'
                        : 'bg-[#F8FAFC] dark:bg-[#222832] border-[#E2E8F0] dark:border-[#2D3542] text-[#475569] dark:text-[#94A3B8]'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span>{kind.label}</span>
                  </button>
                );
              })}
            </div>

            {formNotice && (
              <div className="px-3 py-2 rounded border border-[#D97706] bg-[#FEF3C7] dark:bg-[#78350F]/30 text-xs text-[#92400E] dark:text-[#FCD34D]">
                {formNotice}
              </div>
            )}

            {/* 0. Media Library Assets */}
            {createKind === 'asset' && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 p-2 rounded-md bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542]">
                  <div className="flex items-center gap-1 overflow-x-auto">
                    {(
                      [
                        { id: 'all', label: '全部' },
                        { id: 'video', label: '视频' },
                        { id: 'image', label: '图片' },
                        { id: 'audio', label: '音频' },
                        { id: 'song', label: '歌曲组合' },
                      ] as { id: 'all' | MediaAssetType; label: string }[]
                    ).map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setAssetFilter(t.id)}
                        className={`h-7 px-2.5 rounded text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                          assetFilter === t.id
                            ? 'bg-[#2563EB] text-white'
                            : 'bg-[#FFFFFF] dark:bg-[#1E293B] text-[#475569] dark:text-[#94A3B8] border border-[#E2E8F0] dark:border-[#2D3542]'
                        }`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>

                  <div className="flex items-center gap-2 w-full sm:w-auto">
                    <div className="relative flex-1 sm:w-44">
                      <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={assetSearch}
                        onChange={(e) => setAssetSearch(e.target.value)}
                        placeholder="搜索素材..."
                        className="w-full h-7 pl-8 pr-2 rounded bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] text-xs focus:outline-none focus:border-[#2563EB]"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={uploadingAsset}
                      onClick={() => libraryFileInputRef.current?.click()}
                      className="h-7 px-2.5 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Upload className="w-3 h-3" />
                      <span>{uploadingAsset ? '上传中' : '上传'}</span>
                    </button>
                    <input
                      ref={libraryFileInputRef}
                      type="file"
                      accept="video/*,audio/*,image/*"
                      multiple
                      className="hidden"
                      onChange={(e) => {
                        void handleLibraryUploadFromPanel(e.target.files);
                        e.target.value = '';
                      }}
                    />
                  </div>
                </div>

                {filteredAssets.length === 0 ? (
                  <div className="py-12 border border-dashed border-[#CBD5E1] dark:border-[#334155] rounded-md text-center">
                    <p className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6]">
                      {assets.length === 0 ? '素材库暂无素材' : '无匹配素材'}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1">
                    {filteredAssets.map((asset) => {
                      const isLinkedAsInput = sources.some((s) => s.assetId === asset.id);
                      return (
                        <div
                          key={asset.id}
                          className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 px-3 py-2 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#111418] hover:border-[#2563EB] transition-colors"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="w-9 h-9 rounded bg-[#0A0C10] flex items-center justify-center overflow-hidden shrink-0">
                              {asset.thumbnailDataUrl ? (
                                <img
                                  src={asset.thumbnailDataUrl}
                                  alt={asset.name}
                                  className="w-full h-full object-cover"
                                />
                              ) : asset.type === 'song' ? (
                                <Music className="w-4 h-4 text-[#2563EB]" />
                              ) : asset.type === 'audio' ? (
                                <Music className="w-4 h-4 text-[#16A34A]" />
                              ) : asset.type === 'video' ? (
                                <Film className="w-4 h-4 text-[#2563EB]" />
                              ) : (
                                <ImageIcon className="w-4 h-4 text-[#D97706]" />
                              )}
                            </div>
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-[#0F172A] dark:text-[#F3F4F6] truncate">
                                {asset.name}
                              </div>
                              <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] flex items-center gap-2 truncate">
                                <span className="text-[#2563EB]">
                                  {asset.type === 'song'
                                    ? '歌曲组合'
                                    : asset.type === 'audio'
                                    ? '音频'
                                    : asset.type === 'image'
                                    ? '图片'
                                    : '视频'}
                                </span>
                                {asset.duration && asset.duration > 0 && (
                                  <span>{formatDurationCompact(asset.duration)}</span>
                                )}
                                {isLinkedAsInput && (
                                  <span className="text-[#16A34A]">已添加</span>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center justify-end gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleAddAssetAsInputSource(asset)}
                              className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#1E232B] hover:border-[#2563EB] text-[#0F172A] dark:text-[#F3F4F6] text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              添加信号
                            </button>
                            {hasActiveProgram && (
                              <button
                                type="button"
                                onClick={() => handleAddAssetAsInputSource(asset, 'layer')}
                                className="h-7 px-2.5 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                              >
                                置入
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleAddAssetAsInputSource(asset, 'program')}
                              className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#1E232B] text-[#0F172A] dark:text-[#F3F4F6] text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              新建
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* 1. Local Video / Audio */}
            {createKind === 'file' && (
              <div className="space-y-4">
                <div className="p-6 rounded-md border border-dashed border-[#CBD5E1] dark:border-[#334155] bg-[#F8FAFC] dark:bg-[#131720] flex flex-col items-center justify-center gap-3 text-center">
                  <Film className="w-7 h-7 text-[#2563EB]" />
                  <div className="text-xs text-[#475569] dark:text-[#94A3B8]">
                    支持本地视频 (.mp4/.mov/.webm) 与音频 (.mp3/.wav/.aac/.flac) 文件
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={uploadingFile}
                      onClick={() => fileInputRef.current?.click()}
                      className="h-8 px-4 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white text-xs font-medium whitespace-nowrap cursor-pointer"
                    >
                      {uploadingFile ? '导入处理中...' : '选取文件导入'}
                    </button>
                  </div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="video/*,audio/*"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                      void handleLocalFileUpload(e.target.files, false);
                      e.target.value = '';
                    }}
                  />
                </div>
              </div>
            )}

            {/* 2. Camera / Capture Card */}
            {createKind === 'device' && (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-medium text-[#475569] dark:text-[#94A3B8]">
                    视频采集设备
                  </label>
                  <button
                    type="button"
                    disabled={scanningDevices}
                    onClick={() => void scanHardwareDevices()}
                    className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-medium flex items-center gap-1 whitespace-nowrap cursor-pointer"
                  >
                    <RefreshCw className={`w-3 h-3 ${scanningDevices ? 'animate-spin' : ''}`} />
                    <span>刷新设备</span>
                  </button>
                </div>

                <select
                  value={selectedDeviceId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setSelectedDeviceId(id);
                    const found = devices.find((d) => d.deviceId === id);
                    if (found) setDeviceSourceName(found.label);
                  }}
                  className="w-full h-9 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#0F1318] text-xs text-[#0F172A] dark:text-[#F3F4F6]"
                >
                  {devices.length === 0 ? (
                    <option value="">请授权摄像头或连接采集卡后刷新</option>
                  ) : (
                    devices.map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label}
                      </option>
                    ))
                  )}
                </select>

                <div>
                  <label className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1">
                    输入源名称
                  </label>
                  <input
                    type="text"
                    value={deviceSourceName}
                    onChange={(e) => setDeviceSourceName(e.target.value)}
                    placeholder="例如：主舞台 1号机位 / HDMI 采集卡"
                    className="w-full h-9 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#0F1318] text-xs"
                  />
                </div>

                {selectedDeviceId && (
                  <div className="aspect-video max-h-44 w-full bg-[#0A0C10] rounded border border-[#2D3542] overflow-hidden">
                    <video
                      ref={devicePreviewRef}
                      autoPlay
                      playsInline
                      muted
                      className="w-full h-full object-contain"
                    />
                  </div>
                )}
              </div>
            )}

            {/* 3. Network Stream */}
            {createKind === 'stream' && (
              <div className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1">
                      流名称
                    </label>
                    <input
                      type="text"
                      value={streamName}
                      onChange={(e) => setStreamName(e.target.value)}
                      placeholder="例如：分会场直播流"
                      className="w-full h-9 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#0F1318] text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1">
                      播放协议
                    </label>
                    <select
                      value={streamProtocol}
                      onChange={(e) =>
                        setStreamProtocol(e.target.value as 'hls' | 'webrtc' | 'http')
                      }
                      className="w-full h-9 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#0F1318] text-xs"
                    >
                      <option value="hls">HLS (.m3u8)</option>
                      <option value="webrtc">WebRTC (WHEP)</option>
                      <option value="http">HTTP 直连视频流</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1">
                    流媒体地址 URL
                  </label>
                  <input
                    type="text"
                    value={streamUrl}
                    onChange={(e) => setStreamUrl(e.target.value)}
                    placeholder="https://example.com/live/stream.m3u8 或 http://192.168.1.50:8889/cam/whep"
                    className="w-full h-9 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#0F1318] text-xs font-mono-tabular"
                  />
                  {isLegacyStreamUrl && (
                    <div className="mt-1.5 text-xs text-[#D97706]">
                      提示：浏览器端直解优先支持标准 HLS (.m3u8) 与 WebRTC 流；若原地址为 RTMP/RTSP，请填入媒体网关转发后的 HLS 或 WHEP 地址。
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* 4. Text Caption */}
            {createKind === 'text' && (
              <div className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1">
                      源名称
                    </label>
                    <input
                      type="text"
                      value={textName}
                      onChange={(e) => setTextName(e.target.value)}
                      placeholder="例如：嘉宾介绍条"
                      className="w-full h-9 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#0F1318] text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1">
                      字号大小 ({textSize}px)
                    </label>
                    <input
                      type="range"
                      min={14}
                      max={72}
                      value={textSize}
                      onChange={(e) => setTextSize(Number(e.target.value))}
                      className="w-full accent-[#2563EB] mt-2"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1">
                    字幕内容
                  </label>
                  <input
                    type="text"
                    value={textContent}
                    onChange={(e) => setTextContent(e.target.value)}
                    placeholder="输入屏幕叠加展示文字..."
                    className="w-full h-9 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#0F1318] text-xs"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-4">
                  <label className="flex items-center gap-2 text-xs">
                    <span>字色</span>
                    <input
                      type="color"
                      value={textColor}
                      onChange={(e) => setTextColor(e.target.value)}
                      className="w-7 h-7 rounded border border-[#E2E8F0] dark:border-[#2D3542] cursor-pointer"
                    />
                  </label>
                  <label className="flex items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={textBgOpaque}
                      onChange={(e) => setTextBgOpaque(e.target.checked)}
                      className="accent-[#2563EB]"
                    />
                    <span>底板色</span>
                    {textBgOpaque && (
                      <input
                        type="color"
                        value={textBgColor}
                        onChange={(e) => setTextBgColor(e.target.value)}
                        className="w-7 h-7 rounded border border-[#E2E8F0] dark:border-[#2D3542] cursor-pointer"
                      />
                    )}
                  </label>
                  <label className="flex items-center gap-2 text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      checked={textScroll}
                      onChange={(e) => setTextScroll(e.target.checked)}
                      className="accent-[#2563EB]"
                    />
                    <span>横向跑马灯滚动</span>
                  </label>
                  <div className="flex items-center gap-1 ml-auto">
                    {(['left', 'center', 'right'] as const).map((a) => (
                      <button
                        key={a}
                        type="button"
                        onClick={() => setTextAlignment(a)}
                        className={`h-7 px-2 rounded text-xs whitespace-nowrap cursor-pointer ${
                          textAlignment === a
                            ? 'bg-[#2563EB] text-white'
                            : 'border border-[#E2E8F0] dark:border-[#2D3542]'
                        }`}
                      >
                        {a === 'left' ? '居左' : a === 'center' ? '居中' : '居右'}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* 5. HTML / ZIP Bundle / Web URL */}
            {createKind === 'html' && (
              <div className="space-y-3">
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { id: 'url', label: '网页链接' },
                      { id: 'file', label: '单页 HTML' },
                      { id: 'zip', label: 'ZIP 网页包' },
                    ] as const
                  ).map((sub) => (
                    <button
                      key={sub.id}
                      type="button"
                      onClick={() => {
                        setHtmlSubMode(sub.id);
                        setFormNotice(null);
                      }}
                      className={`h-8 px-2 rounded border text-xs font-medium whitespace-nowrap cursor-pointer ${
                        htmlSubMode === sub.id
                          ? 'bg-[#2563EB] border-[#2563EB] text-white'
                          : 'bg-[#F8FAFC] dark:bg-[#222832] border-[#E2E8F0] dark:border-[#2D3542] text-[#475569] dark:text-[#94A3B8]'
                      }`}
                    >
                      {sub.label}
                    </button>
                  ))}
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1">
                    显示名称
                  </label>
                  <input
                    type="text"
                    value={htmlName}
                    onChange={(e) => setHtmlName(e.target.value)}
                    placeholder="例如：实时数据看板 / 活动倒计时"
                    className="w-full h-9 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#0F1318] text-xs"
                  />
                </div>

                {htmlSubMode === 'url' && (
                  <div>
                    <label className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1">
                      网页链接地址
                    </label>
                    <input
                      type="text"
                      value={htmlUrl}
                      onChange={(e) => setHtmlUrl(e.target.value)}
                      placeholder="https://example.com/screen"
                      className="w-full h-9 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#0F1318] text-xs font-mono-tabular"
                    />
                  </div>
                )}

                {htmlSubMode === 'file' && (
                  <div className="p-5 rounded-md border border-dashed border-[#CBD5E1] dark:border-[#334155] bg-[#F8FAFC] dark:bg-[#131720] flex flex-col items-center justify-center gap-2.5 text-center">
                    <Code2 className="w-6 h-6 text-[#2563EB]" />
                    <div className="text-xs text-[#475569] dark:text-[#94A3B8]">
                      选取单个 .html / .htm 网页文件导入
                    </div>
                    <button
                      type="button"
                      disabled={uploadingHtml}
                      onClick={() => htmlFileInputRef.current?.click()}
                      className="h-8 px-4 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white text-xs font-medium whitespace-nowrap cursor-pointer"
                    >
                      {uploadingHtml ? '处理中...' : '选取 HTML 文件'}
                    </button>
                    <input
                      ref={htmlFileInputRef}
                      type="file"
                      accept=".html,.htm,text/html"
                      className="hidden"
                      onChange={(e) => {
                        void handleHtmlSingleFileUpload(e.target.files);
                        e.target.value = '';
                      }}
                    />
                  </div>
                )}

                {htmlSubMode === 'zip' && (
                  <div className="p-5 rounded-md border border-dashed border-[#CBD5E1] dark:border-[#334155] bg-[#F8FAFC] dark:bg-[#131720] flex flex-col items-center justify-center gap-2.5 text-center">
                    <Code2 className="w-6 h-6 text-[#2563EB]" />
                    <div className="text-xs text-[#475569] dark:text-[#94A3B8]">
                      选取包含 index.html、CSS、JS 的打包 .zip 压缩包
                    </div>
                    <button
                      type="button"
                      disabled={uploadingHtml}
                      onClick={() => htmlZipInputRef.current?.click()}
                      className="h-8 px-4 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white text-xs font-medium whitespace-nowrap cursor-pointer"
                    >
                      {uploadingHtml ? '解包导入中...' : '选取 ZIP 压缩包'}
                    </button>
                    <input
                      ref={htmlZipInputRef}
                      type="file"
                      accept=".zip,application/zip,application/x-zip-compressed"
                      className="hidden"
                      onChange={(e) => {
                        void handleHtmlZipUpload(e.target.files);
                        e.target.value = '';
                      }}
                    />
                  </div>
                )}

                {htmlSubMode !== 'url' && (
                  <div className="p-3 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#111418] space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6]">
                        运行方式
                      </span>
                      <div className="inline-flex p-0.5 rounded bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542]">
                        <button
                          type="button"
                          onClick={() => setHtmlHostingMode('local')}
                          className={`h-7 px-2.5 rounded text-xs font-medium whitespace-nowrap cursor-pointer ${
                            htmlHostingMode === 'local'
                              ? 'bg-[#2563EB] text-white'
                              : 'text-[#64748B] dark:text-[#94A3B8]'
                          }`}
                        >
                          本地运行
                        </button>
                        <button
                          type="button"
                          onClick={() => setHtmlHostingMode('server')}
                          className={`h-7 px-2.5 rounded text-xs font-medium whitespace-nowrap cursor-pointer ${
                            htmlHostingMode === 'server'
                              ? 'bg-[#2563EB] text-white'
                              : 'text-[#64748B] dark:text-[#94A3B8]'
                          }`}
                        >
                          服务端服务
                        </button>
                      </div>
                    </div>

                    {htmlHostingMode === 'server' && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div>
                          <label className="block text-xs text-[#64748B] dark:text-[#94A3B8] mb-1">
                            挂载路径
                          </label>
                          <div className="flex items-center h-8 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#181C22] overflow-hidden">
                            <span className="px-2 text-xs font-mono-tabular text-[#64748B] border-r border-[#E2E8F0] dark:border-[#2D3542]">
                              /h/
                            </span>
                            <input
                              type="text"
                              value={htmlServiceSlug}
                              onChange={(e) => setHtmlServiceSlug(e.target.value)}
                              placeholder="自动生成"
                              className="flex-1 min-w-0 h-full px-2 bg-transparent text-xs font-mono-tabular focus:outline-none"
                            />
                          </div>
                        </div>
                        <div>
                          <label className="block text-xs text-[#64748B] dark:text-[#94A3B8] mb-1">
                            独立端口（可选）
                          </label>
                          <input
                            type="number"
                            min={1024}
                            max={65535}
                            value={htmlServicePort}
                            onChange={(e) => setHtmlServicePort(e.target.value)}
                            placeholder="留空不新开端口"
                            className="w-full h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#181C22] text-xs font-mono-tabular focus:outline-none"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-[#475569] dark:text-[#94A3B8]">页面缩放</span>
                      <span className="font-mono-tabular">{htmlScalePct}%</span>
                    </div>
                    <input
                      type="range"
                      min={25}
                      max={200}
                      step={5}
                      value={htmlScalePct}
                      onChange={(e) => setHtmlScalePct(Number(e.target.value))}
                      className="w-full accent-[#2563EB]"
                    />
                  </div>
                  <div className="space-y-2">
                    <label className="flex items-center gap-2 text-xs text-[#0F172A] dark:text-[#F3F4F6] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={htmlInteractive}
                        onChange={(e) => setHtmlInteractive(e.target.checked)}
                        className="accent-[#2563EB]"
                      />
                      <span>允许交互操作</span>
                    </label>
                    <label className="flex items-center gap-2 text-xs text-[#0F172A] dark:text-[#F3F4F6] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={htmlEnableHooks}
                        onChange={(e) => setHtmlEnableHooks(e.target.checked)}
                        className="accent-[#2563EB]"
                      />
                      <span>注入交互钩子</span>
                    </label>
                  </div>
                </div>

                <div className="p-3 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#111418] flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-2 text-xs text-[#0F172A] dark:text-[#F3F4F6] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={htmlForceExitButton}
                      onChange={(e) => setHtmlForceExitButton(e.target.checked)}
                      className="accent-[#2563EB]"
                    />
                    <span>强制右上角退出按钮</span>
                  </label>
                  {htmlForceExitButton && (
                    <div className="inline-flex p-0.5 rounded bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542]">
                      <button
                        type="button"
                        onClick={() => setHtmlExitAction('standby')}
                        className={`h-7 px-2.5 rounded text-xs font-medium whitespace-nowrap cursor-pointer ${
                          htmlExitAction === 'standby'
                            ? 'bg-[#2563EB] text-white'
                            : 'text-[#64748B] dark:text-[#94A3B8]'
                        }`}
                      >
                        退回待机
                      </button>
                      <button
                        type="button"
                        onClick={() => setHtmlExitAction('next')}
                        className={`h-7 px-2.5 rounded text-xs font-medium whitespace-nowrap cursor-pointer ${
                          htmlExitAction === 'next'
                            ? 'bg-[#2563EB] text-white'
                            : 'text-[#64748B] dark:text-[#94A3B8]'
                        }`}
                      >
                        下一节目
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* 6. SMPTE Color Bars */}
            {createKind === 'testpattern' && (
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1">
                    测试源名称
                  </label>
                  <input
                    type="text"
                    value={testName}
                    onChange={(e) => setTestName(e.target.value)}
                    className="w-full h-9 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#0F1318] text-xs"
                  />
                </div>
                <div className="h-24 w-full rounded border border-[#2D3542] overflow-hidden flex flex-col">
                  <div className="flex flex-1">
                    <div className="flex-1 bg-[#C0C0C0]" />
                    <div className="flex-1 bg-[#C0C000]" />
                    <div className="flex-1 bg-[#00C0C0]" />
                    <div className="flex-1 bg-[#00C000]" />
                    <div className="flex-1 bg-[#C000C0]" />
                    <div className="flex-1 bg-[#C00000]" />
                    <div className="flex-1 bg-[#0000C0]" />
                  </div>
                  <div className="h-3 flex">
                    <div className="flex-1 bg-[#00214C]" />
                    <div className="flex-1 bg-[#FFFFFF]" />
                    <div className="flex-1 bg-[#32006A]" />
                    <div className="flex-1 bg-[#131313]" />
                  </div>
                </div>
                <label className="flex items-center gap-2 text-xs text-[#0F172A] dark:text-[#F3F4F6] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={testToneEnabled}
                    onChange={(e) => setTestToneEnabled(e.target.checked)}
                    className="accent-[#2563EB]"
                  />
                  <span>放映测试图时输出 1kHz 标准校音正弦波 (-20 dBFS)</span>
                </label>
              </div>
            )}

            {/* Common Default Volume for audio-capable sources */}
            {createKind !== 'text' && createKind !== 'file' && createKind !== 'html' && (
              <div className="pt-2 border-t border-[#E2E8F0] dark:border-[#2D3542] flex items-center gap-3">
                <Volume2 className="w-4 h-4 text-[#64748B] shrink-0" />
                <span className="text-xs text-[#475569] dark:text-[#94A3B8] whitespace-nowrap">
                  初始音量 {sourceVolume}%
                </span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={sourceVolume}
                  onChange={(e) => setSourceVolume(Number(e.target.value))}
                  className="flex-1 accent-[#2563EB]"
                />
              </div>
            )}

            {createKind !== 'file' && !(createKind === 'html' && htmlSubMode !== 'url') && (
              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => handleCreateOtherSource(false)}
                  className="h-8 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-medium whitespace-nowrap cursor-pointer"
                >
                  存入源池
                </button>
                {hasActiveProgram && (
                  <button
                    type="button"
                    onClick={() => handleCreateOtherSource(true)}
                    className="h-8 px-4 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium whitespace-nowrap cursor-pointer"
                  >
                    保存并置入节目
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
