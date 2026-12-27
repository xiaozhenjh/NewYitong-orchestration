import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Code2,
  ExternalLink,
  FileUp,
  Film,
  Image as ImageIcon,
  Square,
} from 'lucide-react';
import {
  GlobalDefaults,
  HtmlExitAction,
  HtmlHostingMode,
  HtmlServiceRecord,
  MediaAsset,
  PptDeckData,
  ProgramItem,
  ProgramLayer,
  createId,
  createLayerFromAsset,
} from '../types/program';
import {
  ParsedPptSlide,
  buildInteractivePptCue,
  parsePptxToDeck,
  splitPptDeckToItems,
} from '../services/pptxParser';
import { ingestFileToAsset } from '../services/mediaLibraryStore';
import { saveMediaBlob } from '../services/mediaStore';
import { syncClient } from '../services/syncClient';
import { loadSavedServerUrl } from '../services/startupConfig';
import {
  getServerHtmlServiceEntryUrl,
  inspectHtmlZipBlob,
  listHtmlServicesOnServer,
  normalizeWebUrl,
  publishHtmlServiceToServer,
  stopHtmlServiceOnServer,
} from '../services/htmlBundleHelper';
import { sanitizeHtmlSlug } from '../services/htmlBridgeScript';

interface ImportPageProps {
  defaults: GlobalDefaults;
  onImportProgramItems: (newItems: ProgramItem[], summaryText: string) => void;
  onRegisterAssets?: (assets: MediaAsset[]) => void;
  onBackToStudio: () => void;
}

type PptImportMode = 'deck' | 'split';

interface PendingHtmlImport {
  kind: 'file' | 'zip' | 'url';
  file?: File;
  entryPath?: string;
}

export function ImportPage({
  defaults,
  onImportProgramItems,
  onRegisterAssets,
  onBackToStudio,
}: ImportPageProps) {
  const [importMode, setImportMode] = useState<PptImportMode>('deck');
  const [deck, setDeck] = useState<PptDeckData | null>(null);
  const [slides, setSlides] = useState<(ParsedPptSlide & { selected: boolean })[]>([]);
  const [extractedAssets, setExtractedAssets] = useState<MediaAsset[]>([]);
  const [firstThumb, setFirstThumb] = useState<string>('');
  const [parsing, setParsing] = useState(false);
  const [progress, setProgress] = useState({ pct: 0, message: '' });
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [sourceFileName, setSourceFileName] = useState<string>('');
  const [importingToProject, setImportingToProject] = useState(false);

  // HTML Import state
  const [pendingHtml, setPendingHtml] = useState<PendingHtmlImport | null>(null);
  const [htmlName, setHtmlName] = useState('');
  const [htmlUrl, setHtmlUrl] = useState('');
  const [htmlHostingMode, setHtmlHostingMode] = useState<HtmlHostingMode>('local');
  const [htmlSlug, setHtmlSlug] = useState('');
  const [htmlPort, setHtmlPort] = useState('');
  const [htmlEnableHooks, setHtmlEnableHooks] = useState(true);
  const [htmlInteractive, setHtmlInteractive] = useState(true);
  const [htmlForceExitButton, setHtmlForceExitButton] = useState(false);
  const [htmlExitAction, setHtmlExitAction] = useState<HtmlExitAction>('standby');
  const [htmlServices, setHtmlServices] = useState<HtmlServiceRecord[]>([]);

  const pptxInputRef = useRef<HTMLInputElement>(null);
  const htmlInputRef = useRef<HTMLInputElement>(null);
  const mediaBatchInputRef = useRef<HTMLInputElement>(null);

  const serverBase =
    loadSavedServerUrl() || (typeof window !== 'undefined' ? window.location.origin : '');

  const refreshHtmlServices = async () => {
    if (!serverBase) return;
    const list = await listHtmlServicesOnServer(serverBase);
    setHtmlServices(list);
  };

  useEffect(() => {
    void refreshHtmlServices();
  }, [serverBase]);

  const handlePptxFile = async (file: File) => {
    const lower = (file.name || '').toLowerCase();
    if (lower.endsWith('.ppt') && !lower.endsWith('.pptx')) {
      setErrorMsg('仅支持 .pptx 格式，不支持旧版二进制 .ppt 文件');
      return;
    }
    if (!lower.endsWith('.pptx')) {
      setErrorMsg('请选择 .pptx 格式文件');
      return;
    }

    setErrorMsg(null);
    setParsing(true);
    setProgress({ pct: 0, message: '准备解析' });
    setSourceFileName(file.name);
    setDeck(null);
    setSlides([]);
    setExtractedAssets([]);

    try {
      const result = await parsePptxToDeck(file, defaults, (pct, message) => {
        setProgress({ pct, message });
      });
      setDeck(result.deck);
      setExtractedAssets(result.assets);
      setFirstThumb(result.firstThumbnailDataUrl);
      setSlides(result.parsedSlides.map((s) => ({ ...s, selected: true })));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'PPTX 解析失败');
    } finally {
      setParsing(false);
    }
  };

  const handleHtmlFilePicked = async (file: File) => {
    setErrorMsg(null);
    const lower = (file.name || '').toLowerCase();
    if (lower.endsWith('.html') || lower.endsWith('.htm')) {
      const cleanName = file.name.replace(/\.[^.]+$/, '') || file.name;
      setPendingHtml({ kind: 'file', file });
      setHtmlName(cleanName);
      setHtmlSlug(sanitizeHtmlSlug(cleanName));
      return;
    }
    if (lower.endsWith('.zip')) {
      try {
        const inspected = await inspectHtmlZipBlob(file);
        const cleanName = file.name.replace(/\.zip$/i, '') || file.name;
        setPendingHtml({ kind: 'zip', file, entryPath: inspected.entryPath });
        setHtmlName(cleanName);
        setHtmlSlug(sanitizeHtmlSlug(cleanName));
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'HTML 压缩包内未找到入口网页');
      }
      return;
    }
    setErrorMsg('请选择 .html / .htm 或包含网页的 .zip 文件');
  };

  const handleConfirmHtmlImport = async () => {
    if (!pendingHtml) return;
    setErrorMsg(null);
    setImportingToProject(true);
    try {
      if (pendingHtml.kind === 'url') {
        const normalized = normalizeWebUrl(htmlUrl);
        if (!normalized) {
          setErrorMsg('请输入有效的 http:// 或 https:// 网页地址');
          return;
        }
        let hostLabel = normalized;
        try {
          hostLabel = new URL(normalized).hostname;
        } catch {
          hostLabel = normalized;
        }
        const cueName = htmlName.trim() || `网页 · ${hostLabel}`;
        const layer: ProgramLayer = {
          id: createId('lyr'),
          name: cueName,
          type: 'html',
          x: 0,
          y: 0,
          width: 100,
          height: 100,
          opacity: 100,
          visible: true,
          locked: false,
          volume: 0,
          muted: true,
          startTime: 0,
          endTime: 0,
          loop: false,
          color: defaults.bgColor,
          fitMode: defaults.fitMode,
          htmlConfig: {
            mode: 'url',
            url: normalized,
            scalePct: 100,
            interactive: htmlInteractive,
            enableHooks: htmlEnableHooks,
            forceExitButton: htmlForceExitButton,
            exitAction: htmlExitAction,
          },
        };
        const cue: ProgramItem = {
          id: createId('cue'),
          name: cueName,
          type: 'html',
          duration: defaults.imageStayDuration,
          startTime: 0,
          endTime: 0,
          loop: false,
          autoNext: false,
          volume: defaults.volume,
          muted: true,
          fitMode: defaults.fitMode,
          bgColor: defaults.bgColor,
          inheritGlobalTransition: true,
          transitionType: defaults.transitionType,
          transitionDuration: defaults.transitionDuration,
          fallbackBgColor: '#000000',
          notes: '',
          layers: [layer],
        };
        onImportProgramItems([cue], `已导入网页节目 ${cueName}`);
        setPendingHtml(null);
        setHtmlUrl('');
        return;
      }

      const file = pendingHtml.file;
      if (!file) return;
      const isZip = pendingHtml.kind === 'zip';
      const mediaId = createId(isZip ? 'htmzip' : 'html');
      const mimeType = isZip ? 'application/zip' : 'text/html; charset=utf-8';
      const typedBlob = new Blob([await file.arrayBuffer()], { type: mimeType });
      await saveMediaBlob(mediaId, typedBlob, file.name);
      void syncClient.syncRawMediaToServerAndPeers(mediaId, file.name, mimeType, typedBlob);

      const cueName =
        htmlName.trim() || file.name.replace(/\.[^.]+$/, '') || file.name;
      let resolvedHosting: HtmlHostingMode = htmlHostingMode;
      let resolvedSlug: string | undefined;
      let resolvedPort: number | undefined;
      let resolvedEntryPath = pendingHtml.entryPath;

      if (htmlHostingMode === 'server') {
        const parsedPort = htmlPort.trim() ? parseInt(htmlPort.trim(), 10) : 0;
        const slugCandidate = sanitizeHtmlSlug(htmlSlug || cueName) || mediaId;
        const res = await publishHtmlServiceToServer(serverBase, {
          mode: isZip ? 'zip' : 'file',
          bundleId: mediaId,
          fileName: file.name,
          name: cueName,
          slug: slugCandidate,
          port: Number.isFinite(parsedPort) ? parsedPort : 0,
          enableHooks: htmlEnableHooks,
          blob: typedBlob,
        });
        if (res.ok && res.service) {
          resolvedSlug = res.service.slug;
          resolvedPort = (res.service.port || 0) > 0 ? res.service.port : undefined;
          resolvedEntryPath = res.service.entryPath || resolvedEntryPath;
          void refreshHtmlServices();
        } else {
          resolvedHosting = 'local';
          setErrorMsg(res.error || '服务端 HTML 服务启动失败，已改为本地运行');
        }
      }

      const layer: ProgramLayer = {
        id: createId('lyr'),
        name: cueName,
        type: 'html',
        mediaId,
        mediaName: file.name,
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        opacity: 100,
        visible: true,
        locked: false,
        volume: 0,
        muted: true,
        startTime: 0,
        endTime: 0,
        loop: false,
        color: defaults.bgColor,
        fitMode: defaults.fitMode,
        htmlConfig: {
          mode: isZip ? 'zip' : 'file',
          bundleId: mediaId,
          entryPath: resolvedEntryPath,
          scalePct: 100,
          interactive: htmlInteractive,
          hostingMode: resolvedHosting,
          serviceSlug: resolvedSlug,
          servicePort: resolvedPort,
          enableHooks: htmlEnableHooks,
          forceExitButton: htmlForceExitButton,
          exitAction: htmlExitAction,
        },
      };

      const cue: ProgramItem = {
        id: createId('cue'),
        name: cueName,
        type: 'html',
        mediaId,
        mediaName: file.name,
        duration: defaults.imageStayDuration,
        startTime: 0,
        endTime: 0,
        loop: false,
        autoNext: false,
        volume: defaults.volume,
        muted: true,
        fitMode: defaults.fitMode,
        bgColor: defaults.bgColor,
        inheritGlobalTransition: true,
        transitionType: defaults.transitionType,
        transitionDuration: defaults.transitionDuration,
        fallbackBgColor: '#000000',
        notes: '',
        layers: [layer],
      };

      const hostSummary =
        resolvedHosting === 'server' && resolvedSlug
          ? `（/h/${resolvedSlug}/${resolvedPort ? ` · :${resolvedPort}` : ''}）`
          : '（本地运行）';
      onImportProgramItems([cue], `已导入网页 ${cueName}${hostSummary}`);
      setPendingHtml(null);
      setHtmlName('');
      setHtmlSlug('');
      setHtmlPort('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '导入 HTML 失败');
    } finally {
      setImportingToProject(false);
    }
  };

  const handleBatchMediaFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setErrorMsg(null);
    setImportingToProject(true);
    try {
      const registeredAssets: MediaAsset[] = [];
      const created: ProgramItem[] = [];
      for (const file of Array.from(files)) {
        const asset = await ingestFileToAsset(file);
        if (!asset) continue;
        registeredAssets.push(asset);

        const layer = createLayerFromAsset(asset, defaults, true);
        if (asset.type === 'video') {
          const rounded = asset.duration || 10;
          created.push({
            id: createId('cue'),
            name: asset.name,
            type: 'video',
            mediaId: asset.mediaId,
            mediaName: asset.fileName,
            thumbnailDataUrl: asset.thumbnailDataUrl,
            duration: rounded,
            naturalDuration: rounded,
            startTime: 0,
            endTime: rounded,
            loop: false,
            autoNext: true,
            volume: defaults.volume,
            muted: false,
            fitMode: defaults.fitMode,
            bgColor: defaults.bgColor,
            inheritGlobalTransition: true,
            transitionType: defaults.transitionType,
            transitionDuration: defaults.transitionDuration,
            fallbackBgColor: '#000000',
            notes: '',
            layers: [layer],
          });
        } else {
          created.push({
            id: createId('cue'),
            name: asset.name,
            type: 'image',
            mediaId: asset.mediaId,
            mediaName: asset.fileName,
            thumbnailDataUrl: asset.thumbnailDataUrl,
            duration: defaults.imageStayDuration,
            startTime: 0,
            endTime: 0,
            loop: false,
            autoNext: true,
            volume: defaults.volume,
            muted: false,
            fitMode: defaults.fitMode,
            bgColor: defaults.bgColor,
            inheritGlobalTransition: true,
            transitionType: defaults.transitionType,
            transitionDuration: defaults.transitionDuration,
            fallbackBgColor: '#000000',
            notes: '',
            layers: [layer],
          });
        }
      }
      if (registeredAssets.length > 0) {
        onRegisterAssets?.(registeredAssets);
      }
      if (created.length > 0) {
        onImportProgramItems(created, `已批量导入 ${created.length} 个媒体节目`);
      }
    } finally {
      setImportingToProject(false);
    }
  };

  const toggleSlide = (idx: number) => {
    setSlides((prev) =>
      prev.map((s) => (s.index === idx ? { ...s, selected: !s.selected } : s))
    );
  };

  const selectedIndices = slides.filter((s) => s.selected).map((s) => s.index);
  const selectedCount = selectedIndices.length;

  const handleConfirmPptImport = () => {
    if (!deck || selectedCount === 0) return;
    setImportingToProject(true);
    try {
      if (extractedAssets.length > 0) {
        onRegisterAssets?.(extractedAssets);
      }
      if (importMode === 'deck') {
        const filteredDeck: PptDeckData = {
          ...deck,
          slides: deck.slides.filter((_, idx) => selectedIndices.includes(idx)),
        };
        const cue = buildInteractivePptCue(
          filteredDeck,
          defaults,
          filteredDeck.slides[0]?.thumbnailDataUrl || firstThumb
        );
        onImportProgramItems([cue], `已导入交互式 PPT（共 ${filteredDeck.slides.length} 页）`);
      } else {
        const items = splitPptDeckToItems(deck, defaults, selectedIndices);
        onImportProgramItems(items, `已拆分为 ${items.length} 个独立 PPT 节目`);
      }
    } finally {
      setImportingToProject(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto p-4 lg:p-6 pb-20 md:pb-6">
      <div className="max-w-7xl mx-auto space-y-5">
        {/* Top Import Dropzones */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const f = e.dataTransfer.files?.[0];
              if (f) void handlePptxFile(f);
            }}
            className="bg-[#FFFFFF] dark:bg-[#181C22] border border-dashed border-[#CBD5E1] dark:border-[#334155] rounded-lg p-5 flex items-center justify-between gap-4"
          >
            <div>
              <h2 className="text-sm font-semibold text-[#0F172A] dark:text-[#F3F4F6]">
                导入 PPTX
              </h2>
            </div>
            <button
              type="button"
              disabled={parsing}
              onClick={() => pptxInputRef.current?.click()}
              className="h-10 px-4 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white text-sm font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileUp className="w-4 h-4 shrink-0" />
              <span>选择PPTX</span>
            </button>
            <input
              ref={pptxInputRef}
              type="file"
              accept=".pptx"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handlePptxFile(file);
                e.target.value = '';
              }}
            />
          </div>

          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const f = e.dataTransfer.files?.[0];
              if (f) void handleHtmlFilePicked(f);
            }}
            className="bg-[#FFFFFF] dark:bg-[#181C22] border border-dashed border-[#CBD5E1] dark:border-[#334155] rounded-lg p-5 flex items-center justify-between gap-4"
          >
            <div>
              <h2 className="text-sm font-semibold text-[#0F172A] dark:text-[#F3F4F6]">
                导入 HTML
              </h2>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={importingToProject}
                onClick={() => {
                  setPendingHtml({ kind: 'url' });
                  setHtmlName('');
                  setErrorMsg(null);
                }}
                className="h-10 px-3 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-sm font-medium text-[#0F172A] dark:text-[#F3F4F6] whitespace-nowrap shrink-0 cursor-pointer"
              >
                填链接
              </button>
              <button
                type="button"
                disabled={importingToProject}
                onClick={() => htmlInputRef.current?.click()}
                className="h-10 px-4 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white text-sm font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Code2 className="w-4 h-4 shrink-0" />
                <span>选网页</span>
              </button>
            </div>
            <input
              ref={htmlInputRef}
              type="file"
              accept=".html,.htm,.zip,text/html,application/zip"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleHtmlFilePicked(file);
                e.target.value = '';
              }}
            />
          </div>

          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              void handleBatchMediaFiles(e.dataTransfer.files);
            }}
            className="bg-[#FFFFFF] dark:bg-[#181C22] border border-dashed border-[#CBD5E1] dark:border-[#334155] rounded-lg p-5 flex items-center justify-between gap-4"
          >
            <div>
              <h2 className="text-sm font-semibold text-[#0F172A] dark:text-[#F3F4F6]">
                批量添加媒体
              </h2>
            </div>
            <button
              type="button"
              disabled={importingToProject}
              onClick={() => mediaBatchInputRef.current?.click()}
              className="h-10 px-4 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] hover:bg-[#E2E8F0] dark:hover:bg-[#2D3542] text-sm font-medium text-[#0F172A] dark:text-[#F3F4F6] flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Film className="w-4 h-4 shrink-0" />
              <ImageIcon className="w-4 h-4 shrink-0" />
              <span>批量选择</span>
            </button>
            <input
              ref={mediaBatchInputRef}
              type="file"
              accept="video/*,image/*"
              multiple
              className="hidden"
              onChange={(e) => {
                void handleBatchMediaFiles(e.target.files);
                e.target.value = '';
              }}
            />
          </div>
        </div>

        {errorMsg && (
          <div className="p-3 rounded-md bg-[#FEE2E2] dark:bg-[#450A0A] border border-[#FCA5A5] dark:border-[#991B1B] text-xs font-medium text-[#991B1B] dark:text-[#FECACA]">
            {errorMsg}
          </div>
        )}

        {/* Inline HTML Import Configuration */}
        {pendingHtml && (
          <div className="bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <Code2 className="w-4 h-4 text-[#2563EB] shrink-0" />
                <span className="text-sm font-semibold text-[#0F172A] dark:text-[#F3F4F6] truncate">
                  {pendingHtml.kind === 'url'
                    ? '导入外部网页'
                    : pendingHtml.file?.name || 'HTML 导入配置'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setPendingHtml(null)}
                className="h-8 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-medium whitespace-nowrap cursor-pointer"
              >
                取消
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1">
                  节目名称
                </label>
                <input
                  type="text"
                  value={htmlName}
                  onChange={(e) => setHtmlName(e.target.value)}
                  placeholder="例如：开幕互动大屏"
                  className="w-full h-9 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#111418] text-xs"
                />
              </div>

              {pendingHtml.kind === 'url' ? (
                <div>
                  <label className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1">
                    网页地址
                  </label>
                  <input
                    type="text"
                    value={htmlUrl}
                    onChange={(e) => setHtmlUrl(e.target.value)}
                    placeholder="https://example.com"
                    className="w-full h-9 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#111418] text-xs font-mono-tabular"
                  />
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1">
                    运行方式
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setHtmlHostingMode('local')}
                      className={`h-9 px-3 rounded border text-xs font-medium whitespace-nowrap cursor-pointer ${
                        htmlHostingMode === 'local'
                          ? 'bg-[#2563EB] border-[#2563EB] text-white'
                          : 'bg-[#F8FAFC] dark:bg-[#111418] border-[#E2E8F0] dark:border-[#2D3542]'
                      }`}
                    >
                      本地运行
                    </button>
                    <button
                      type="button"
                      onClick={() => setHtmlHostingMode('server')}
                      className={`h-9 px-3 rounded border text-xs font-medium whitespace-nowrap cursor-pointer ${
                        htmlHostingMode === 'server'
                          ? 'bg-[#2563EB] border-[#2563EB] text-white'
                          : 'bg-[#F8FAFC] dark:bg-[#111418] border-[#E2E8F0] dark:border-[#2D3542]'
                      }`}
                    >
                      开启服务端服务
                    </button>
                  </div>
                </div>
              )}
            </div>

            {pendingHtml.kind !== 'url' && htmlHostingMode === 'server' && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
                <div>
                  <label className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1">
                    挂载路径
                  </label>
                  <div className="flex items-center h-9 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#111418] overflow-hidden">
                    <span className="px-2.5 text-xs font-mono-tabular text-[#64748B] border-r border-[#E2E8F0] dark:border-[#2D3542]">
                      /h/
                    </span>
                    <input
                      type="text"
                      value={htmlSlug}
                      onChange={(e) => setHtmlSlug(e.target.value)}
                      placeholder="自动生成"
                      className="flex-1 min-w-0 h-full px-2.5 bg-transparent text-xs font-mono-tabular focus:outline-none"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1">
                    独立端口（可选）
                  </label>
                  <input
                    type="number"
                    min={1024}
                    max={65535}
                    value={htmlPort}
                    onChange={(e) => setHtmlPort(e.target.value)}
                    placeholder="留空不新开端口，如 8090"
                    className="w-full h-9 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#111418] text-xs font-mono-tabular"
                  />
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-[#E2E8F0] dark:border-[#2D3542]">
              <div className="flex flex-wrap items-center gap-4">
                <label className="flex items-center gap-2 text-xs text-[#0F172A] dark:text-[#F3F4F6] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={htmlEnableHooks}
                    onChange={(e) => setHtmlEnableHooks(e.target.checked)}
                    className="w-4 h-4 accent-[#2563EB]"
                  />
                  <span>注入交互钩子</span>
                </label>

                <label className="flex items-center gap-2 text-xs text-[#0F172A] dark:text-[#F3F4F6] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={htmlInteractive}
                    onChange={(e) => setHtmlInteractive(e.target.checked)}
                    className="w-4 h-4 accent-[#2563EB]"
                  />
                  <span>允许交互操作</span>
                </label>

                <label className="flex items-center gap-2 text-xs text-[#0F172A] dark:text-[#F3F4F6] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={htmlForceExitButton}
                    onChange={(e) => setHtmlForceExitButton(e.target.checked)}
                    className="w-4 h-4 accent-[#2563EB]"
                  />
                  <span>强制右上角退出按钮</span>
                </label>

                {htmlForceExitButton && (
                  <div className="inline-flex p-0.5 rounded bg-[#F1F5F9] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542]">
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

              <button
                type="button"
                disabled={importingToProject}
                onClick={() => void handleConfirmHtmlImport()}
                className="h-9 px-5 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
              >
                {importingToProject ? '导入中' : '导入节目'}
              </button>
            </div>
          </div>
        )}

        {/* Active Server HTML Services */}
        {htmlServices.length > 0 && (
          <div className="bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#0F172A] dark:text-[#F3F4F6]">
                已开启的服务端 HTML
              </span>
              <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                {htmlServices.length} 项
              </span>
            </div>
            <div className="divide-y divide-[#E2E8F0] dark:divide-[#2D3542]">
              {htmlServices.map((svc) => {
                const entryHref = getServerHtmlServiceEntryUrl(serverBase, svc.slug);
                return (
                  <div
                    key={svc.bundleId}
                    className="px-4 py-2.5 flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] truncate">
                        {svc.name}
                      </span>
                      <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] truncate">
                        /h/{svc.slug}/{(svc.port || 0) > 0 ? ` · :${svc.port}` : ''}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <a
                        href={entryHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-medium flex items-center gap-1 whitespace-nowrap"
                      >
                        <ExternalLink className="w-3 h-3 shrink-0" />
                        <span>打开</span>
                      </a>
                      <button
                        type="button"
                        onClick={async () => {
                          await stopHtmlServiceOnServer(serverBase, svc.bundleId);
                          void refreshHtmlServices();
                        }}
                        className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-medium text-[#DC2626] flex items-center gap-1 whitespace-nowrap cursor-pointer"
                      >
                        <Square className="w-3 h-3 shrink-0" />
                        <span>停止</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Parsing Progress */}
        {parsing && (
          <div className="bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] rounded-lg p-5 space-y-2.5">
            <div className="flex items-center justify-between text-xs font-medium">
              <span>{progress.message || `正在解析 ${sourceFileName}`}</span>
              <span className="font-mono-tabular">{progress.pct}%</span>
            </div>
            <div className="w-full h-2 bg-[#E2E8F0] dark:bg-[#222832] rounded overflow-hidden">
              <div
                className="h-full bg-[#2563EB] transition-all"
                style={{ width: `${Math.max(5, progress.pct)}%` }}
              />
            </div>
          </div>
        )}

        {/* Parsed Slide Preview Matrix */}
        {slides.length > 0 && !parsing && (
          <div className="bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] rounded-lg overflow-hidden">
            <div className="p-4 border-b border-[#E2E8F0] dark:border-[#2D3542] flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-sm font-semibold text-[#0F172A] dark:text-[#F3F4F6]">
                  {sourceFileName}
                </span>
                <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                  共 {slides.length} 页 · 已选 {selectedCount} 页
                </span>
                {extractedAssets.length > 0 && (
                  <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                    媒体 {extractedAssets.length}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {/* Dual Import Mode Switch */}
                <div className="inline-flex p-0.5 rounded-md bg-[#F1F5F9] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542]">
                  <button
                    type="button"
                    onClick={() => setImportMode('deck')}
                    className={`h-7 px-3 rounded text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                      importMode === 'deck'
                        ? 'bg-[#2563EB] text-white'
                        : 'text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F3F4F6]'
                    }`}
                  >
                    交互式PPT
                  </button>
                  <button
                    type="button"
                    onClick={() => setImportMode('split')}
                    className={`h-7 px-3 rounded text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                      importMode === 'split'
                        ? 'bg-[#2563EB] text-white'
                        : 'text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F3F4F6]'
                    }`}
                  >
                    拆分为节目
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() =>
                    setSlides((prev) => prev.map((s) => ({ ...s, selected: true })))
                  }
                  className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                >
                  全选
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setSlides((prev) => prev.map((s) => ({ ...s, selected: !s.selected })))
                  }
                  className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                >
                  反选
                </button>

                <button
                  type="button"
                  disabled={selectedCount === 0 || importingToProject}
                  onClick={handleConfirmPptImport}
                  className="h-8 px-4 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {importingToProject
                    ? '导入中'
                    : importMode === 'deck'
                      ? '导入PPT'
                      : `拆分 ${selectedCount} 页`}
                </button>
              </div>
            </div>

            <div className="p-4 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
              {slides.map((slide) => (
                <button
                  key={slide.id}
                  type="button"
                  onClick={() => toggleSlide(slide.index)}
                  className={`text-left rounded-md border overflow-hidden transition-colors cursor-pointer ${
                    slide.selected
                      ? 'border-[#2563EB] bg-[#EFF6FF] dark:bg-[#1E293B]'
                      : 'border-[#E2E8F0] dark:border-[#2D3542] opacity-60 hover:opacity-90'
                  }`}
                >
                  <div className="aspect-video bg-[#0A0C10] relative">
                    {slide.thumbnailDataUrl ? (
                      <img
                        src={slide.thumbnailDataUrl}
                        alt={slide.title}
                        className="w-full h-full object-contain"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-xs font-mono-tabular text-[#64748B]">
                        P{slide.index + 1}
                      </div>
                    )}
                    <div
                      className={`absolute top-2 right-2 w-5 h-5 rounded flex items-center justify-center border ${
                        slide.selected
                          ? 'bg-[#2563EB] border-[#2563EB] text-white'
                          : 'bg-black/60 border-white/50 text-transparent'
                      }`}
                    >
                      <Check className="w-3.5 h-3.5" />
                    </div>
                  </div>
                  <div className="px-2.5 py-2 flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] truncate">
                      {slide.title}
                    </span>
                    <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] shrink-0">
                      {slide.index + 1}
                    </span>
                  </div>
                  {(slide.stepCount > 0 || slide.notes || slide.mediaCount > 0) && (
                    <div className="px-2.5 pb-2 flex items-center gap-2 text-[11px] font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                      {slide.stepCount > 0 && <span>动画 {slide.stepCount}</span>}
                      {slide.mediaCount > 0 && <span>媒体 {slide.mediaCount}</span>}
                      {slide.notes && <span>备注</span>}
                    </div>
                  )}
                </button>
              ))}
            </div>
          </div>
        )}

        {slides.length === 0 && !parsing && (
          <div className="flex justify-end">
            <button
              type="button"
              onClick={onBackToStudio}
              className="h-9 px-4 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#181C22] text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] whitespace-nowrap cursor-pointer"
            >
              返回编排
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

