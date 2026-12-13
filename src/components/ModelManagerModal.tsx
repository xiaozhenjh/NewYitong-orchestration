import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  HardDrive,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  DOMESTIC_MODEL_PRESETS,
  ModelPresetId,
} from '../workers/alignment.worker';
import {
  ModelRuntimeStatus,
  sharedLyricFollowEngine,
} from '../services/lyricFollowEngine';
import {
  MODEL_PURPOSE_OPTIONS,
  ModelPurpose,
  ResumableUploadProgress,
  ServerPresetStatus,
  ServerStoredModel,
  deleteServerModel,
  fetchServerModelsStatus,
  formatBytes,
  formatSpeed,
  pullCustomMirrorModel,
  updateServerModelPurpose,
  uploadModelWithResume,
} from '../services/modelManagerService';
import { normalizeServerUrl } from '../services/startupConfig';
import { syncClient } from '../services/syncClient';
import { Modal } from './Modal';

export type ModelManagerTab = 'presets' | 'upload' | 'stored';

interface ModelManagerModalProps {
  open: boolean;
  initialTab?: ModelManagerTab;
  serverUrl: string;
  onClose: () => void;
  onShowToast?: (msg: string) => void;
}

export function ModelManagerModal({
  open,
  initialTab = 'presets',
  serverUrl,
  onClose,
  onShowToast,
}: ModelManagerModalProps) {
  const [activeTab, setActiveTab] = useState<ModelManagerTab>(initialTab);
  const [modelStatus, setModelStatus] = useState<ModelRuntimeStatus>(() =>
    sharedLyricFollowEngine.getModelStatus()
  );
  const [autoLoadModel, setAutoLoadModel] = useState<boolean>(
    () => sharedLyricFollowEngine.getModelPreferences().autoLoad
  );
  const [preferredPreset, setPreferredPreset] = useState<ModelPresetId>(
    () => sharedLyricFollowEngine.getModelPreferences().presetId
  );

  // Cache & Server state
  const [cachedFiles, setCachedFiles] = useState<string[]>(() =>
    sharedLyricFollowEngine.getCachedModelFiles()
  );
  const [cachedBytes, setCachedBytes] = useState<number>(0);
  const [ortWasmReady, setOrtWasmReady] = useState<boolean>(true);
  const [serverPresets, setServerPresets] = useState<ServerPresetStatus[]>([]);
  const [serverModels, setServerModels] = useState<ServerStoredModel[]>([]);
  const [loadingServer, setLoadingServer] = useState(false);

  // Resumable Upload state (requires explicit purpose selection)
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadPurpose, setUploadPurpose] = useState<ModelPurpose | ''>('');
  const [autoLoadAfterUpload, setAutoLoadAfterUpload] = useState(true);
  const [uploadState, setUploadState] = useState<'idle' | 'uploading' | 'paused' | 'done' | 'error'>(
    'idle'
  );
  const [uploadProg, setUploadProg] = useState<ResumableUploadProgress | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // Custom Mirror Pull state
  const [mirrorUrl, setMirrorUrl] = useState('');
  const [mirrorPurpose, setMirrorPurpose] = useState<ModelPurpose>('general');
  const [pullingMirror, setPullingMirror] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (open) {
      setActiveTab(initialTab);
      setAutoLoadModel(sharedLyricFollowEngine.getModelPreferences().autoLoad);
      setPreferredPreset(sharedLyricFollowEngine.getModelPreferences().presetId);
      sharedLyricFollowEngine.checkBrowserCache();
      void refreshServerStatus();
    }
  }, [open, initialTab, serverUrl]);

  useEffect(() => {
    const unsubModel = sharedLyricFollowEngine.subscribeModelStatus((ev) => setModelStatus(ev));
    const unsubCache = sharedLyricFollowEngine.subscribeCacheStatus((info) => {
      setCachedFiles(info.cachedFiles);
      setCachedBytes(info.totalBytes);
    });
    const unsubPull = syncClient.subscribeModelPullProgress((mp) => {
      setServerPresets((prev) =>
        prev.map((p) =>
          p.id === mp.presetId
            ? {
                ...p,
                status: mp.status,
                progress: mp.progress,
                downloadedBytes: mp.downloadedBytes,
                totalBytes: mp.totalBytes,
                downloaded: mp.status === 'downloaded',
                currentFile: mp.currentFile,
                error: mp.error,
              }
            : p
        )
      );
      if (mp.status === 'downloaded' || mp.status === 'error') {
        void refreshServerStatus();
      }
    });
    return () => {
      unsubModel();
      unsubCache();
      unsubPull();
    };
  }, [serverUrl]);

  const refreshServerStatus = async () => {
    const base = normalizeServerUrl(serverUrl);
    if (!base) return;
    setLoadingServer(true);
    try {
      const data = await fetchServerModelsStatus(base);
      if (data?.ok) {
        setOrtWasmReady(data.ortWasmReady);
        setServerPresets(data.presets || []);
        setServerModels(data.models || []);
      }
    } catch {
      // Server offline
    } finally {
      setLoadingServer(false);
    }
  };

  const handleSelectPreset = (presetId: ModelPresetId) => {
    setPreferredPreset(presetId);
    void sharedLyricFollowEngine.ensureAndLoadPreset(presetId, serverUrl);
  };

  const handleClearCache = async () => {
    const next = await sharedLyricFollowEngine.clearBrowserModelCache();
    setCachedFiles(next.cachedFiles);
    setCachedBytes(next.totalBytes);
    onShowToast?.('浏览器模型缓存已清理');
  };

  const handleStartUpload = async () => {
    if (!selectedFile) return;
    if (!uploadPurpose) {
      setUploadError('请先选择模型用途');
      return;
    }
    const base = normalizeServerUrl(serverUrl);
    if (!base) {
      setUploadError('请先连接本地服务端');
      return;
    }

    uploadAbortRef.current?.abort();
    const controller = new AbortController();
    uploadAbortRef.current = controller;

    setUploadState('uploading');
    setUploadError(null);

    try {
      const result = await uploadModelWithResume({
        file: selectedFile,
        purpose: uploadPurpose,
        serverUrl: base,
        signal: controller.signal,
        onProgress: (prog) => setUploadProg(prog),
      });

      setUploadState('done');
      await refreshServerStatus();
      onShowToast?.(`已上传 ${result.fileName}`);

      if (autoLoadAfterUpload && result.fileName.endsWith('.onnx') && uploadPurpose !== 'vocab') {
        sharedLyricFollowEngine.initModel({
          source: 'server',
          modelFileName: result.fileName,
          serverBaseUrl: base,
          purpose: result.purpose,
        });
      }
    } catch (err) {
      if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        setUploadState('paused');
        return;
      }
      setUploadState('error');
      setUploadError(err instanceof Error ? err.message : '上传失败');
    }
  };

  const handlePauseUpload = () => {
    uploadAbortRef.current?.abort();
    setUploadState('paused');
  };

  const handlePullMirror = async () => {
    const trimmed = mirrorUrl.trim();
    if (!trimmed) return;
    const base = normalizeServerUrl(serverUrl);
    if (!base) {
      onShowToast?.('请先连接服务端');
      return;
    }
    setPullingMirror(true);
    try {
      const res = await pullCustomMirrorModel({
        url: trimmed,
        purpose: mirrorPurpose,
        serverUrl: base,
      });
      await refreshServerStatus();
      setMirrorUrl('');
      onShowToast?.(`已拉取 ${res.fileName}`);
      if (res.fileName.endsWith('.onnx') && res.purpose !== 'vocab') {
        sharedLyricFollowEngine.initModel({
          source: 'server',
          modelFileName: res.fileName,
          serverBaseUrl: base,
          purpose: res.purpose,
        });
      }
    } catch (err) {
      onShowToast?.(err instanceof Error ? err.message : '拉取失败');
    } finally {
      setPullingMirror(false);
    }
  };

  const handleChangeStoredPurpose = async (fileName: string, nextPurpose: ModelPurpose) => {
    try {
      await updateServerModelPurpose(fileName, nextPurpose, serverUrl);
      setServerModels((prev) =>
        prev.map((m) => (m.fileName === fileName ? { ...m, purpose: nextPurpose } : m))
      );
      onShowToast?.('已更新模型用途');
    } catch (err) {
      onShowToast?.(err instanceof Error ? err.message : '更新失败');
    }
  };

  const handleDeleteStored = async (fileName: string) => {
    try {
      await deleteServerModel(fileName, serverUrl);
      setServerModels((prev) => prev.filter((m) => m.fileName !== fileName));
      await refreshServerStatus();
      onShowToast?.(`已删除 ${fileName}`);
    } catch (err) {
      onShowToast?.(err instanceof Error ? err.message : '删除失败');
    }
  };

  const handleLoadStored = (model: ServerStoredModel) => {
    const base = normalizeServerUrl(serverUrl);
    if (!base) return;
    sharedLyricFollowEngine.initModel({
      source: 'server',
      modelFileName: model.fileName,
      serverBaseUrl: base,
      purpose: model.purpose,
    });
  };

  const getPresetBadge = (preset: (typeof DOMESTIC_MODEL_PRESETS)[number]) => {
    if (modelStatus.presetId === preset.id) {
      if (modelStatus.stage === 'ready') return '使用中';
      if (modelStatus.stage === 'compiling') return `编译 ${modelStatus.progress}%`;
      if (modelStatus.stage === 'downloading') return `加载 ${modelStatus.progress}%`;
      if (modelStatus.stage === 'error') return '异常';
    }
    const srv = serverPresets.find((s) => s.id === preset.id);
    if (srv?.status === 'downloading') return `拉取 ${srv.progress}%`;
    const allCached = preset.files.every((f) => cachedFiles.includes(f.fileName));
    if (allCached) return '已缓存';
    if (srv?.downloaded) return '已就绪';
    return '未下载';
  };

  const isBusy = modelStatus.stage === 'downloading' || modelStatus.stage === 'compiling';
  const speedText = formatSpeed(modelStatus.speedBps);

  return (
    <Modal open={open} title="模型管理" onClose={onClose} maxWidthClass="max-w-3xl">
      <div className="flex flex-col">
        <input
          ref={fileInputRef}
          type="file"
          accept=".onnx,.json,.txt,.vocab,.bin"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) {
              setSelectedFile(f);
              setUploadState('idle');
              setUploadProg(null);
              setUploadError(null);
            }
            e.target.value = '';
          }}
        />

        {/* Active Runtime Summary Bar */}
        <div className="px-5 py-3.5 border-b border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#111418] space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              {modelStatus.stage === 'ready' ? (
                <CheckCircle2 className="w-4 h-4 text-[#16A34A] shrink-0" />
              ) : modelStatus.stage === 'error' ? (
                <AlertCircle className="w-4 h-4 text-[#DC2626] shrink-0" />
              ) : (
                <Loader2 className="w-4 h-4 text-[#2563EB] animate-spin shrink-0" />
              )}
              <span className="text-xs font-semibold text-[#0F172A] dark:text-[#F3F4F6] truncate">
                {modelStatus.stage === 'ready' ? modelStatus.modelName : modelStatus.message}
              </span>
              {!ortWasmReady && (
                <span className="text-xs text-[#DC2626] shrink-0">运行库缺失</span>
              )}
            </div>

            <div className="flex items-center gap-3 shrink-0 text-xs">
              <span className="font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                缓存 {formatBytes(cachedBytes)}
              </span>
              {cachedBytes > 0 && (
                <button
                  type="button"
                  onClick={() => void handleClearCache()}
                  className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-xs text-[#475569] dark:text-[#94A3B8] hover:text-[#DC2626] whitespace-nowrap cursor-pointer"
                >
                  清理缓存
                </button>
              )}
              <label className="flex items-center gap-1.5 text-xs text-[#475569] dark:text-[#94A3B8] cursor-pointer whitespace-nowrap">
                <input
                  type="checkbox"
                  checked={autoLoadModel}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setAutoLoadModel(checked);
                    sharedLyricFollowEngine.setModelPreferences({ autoLoad: checked });
                    if (checked) {
                      void sharedLyricFollowEngine.ensureAndLoadPreset(preferredPreset, serverUrl);
                    }
                  }}
                  className="accent-[#2563EB]"
                />
                <span>自动加载</span>
              </label>
            </div>
          </div>

          {isBusy && (
            <div className="space-y-1">
              <div className="h-2 w-full rounded bg-[#E2E8F0] dark:bg-[#222832] overflow-hidden">
                <div
                  className="h-full bg-[#2563EB] transition-all duration-150"
                  style={{ width: `${Math.max(3, modelStatus.progress)}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-[11px] font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                <span className="truncate">{modelStatus.message}</span>
                <span className="shrink-0">
                  {speedText ? `${speedText} · ` : ''}
                  {modelStatus.progress}%
                </span>
              </div>
            </div>
          )}

          {modelStatus.stage === 'error' && (
            <div className="flex items-center justify-between gap-2 text-xs text-[#DC2626]">
              <span className="truncate">{modelStatus.message}</span>
              <button
                type="button"
                onClick={() => handleSelectPreset(preferredPreset)}
                className="h-7 px-2.5 rounded border border-[#DC2626] text-xs whitespace-nowrap shrink-0 cursor-pointer"
              >
                重试
              </button>
            </div>
          )}
        </div>

        {/* Navigation Tabs */}
        <div className="px-5 pt-2 flex items-center justify-between gap-2 border-b border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#181C22]">
          <div className="flex items-center gap-1">
            {(
              [
                { id: 'presets', label: '预设模型' },
                { id: 'upload', label: '上传模型' },
                { id: 'stored', label: `已存模型 (${serverModels.length})` },
              ] as Array<{ id: ModelManagerTab; label: string }>
            ).map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`px-3.5 py-2 text-xs font-medium border-b-2 whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'border-[#2563EB] text-[#2563EB]'
                      : 'border-transparent text-[#64748B] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F3F4F6]'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            disabled={loadingServer}
            onClick={() => void refreshServerStatus()}
            className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-xs flex items-center gap-1.5 text-[#475569] dark:text-[#94A3B8] whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingServer ? 'animate-spin' : ''}`} />
            <span>刷新</span>
          </button>
        </div>

        {/* Tab 1: Presets */}
        {activeTab === 'presets' && (
          <div className="divide-y divide-[#E2E8F0] dark:divide-[#2D3542]">
            {DOMESTIC_MODEL_PRESETS.map((preset) => {
              const isActive = modelStatus.presetId === preset.id && modelStatus.stage === 'ready';
              const isLoadingThis =
                (modelStatus.presetId === preset.id && isBusy) ||
                serverPresets.find((s) => s.id === preset.id)?.status === 'downloading';
              const srv = serverPresets.find((s) => s.id === preset.id);
              const badge = getPresetBadge(preset);
              const roleLabel =
                preset.category === 'online'
                  ? '实时对齐'
                  : preset.category === 'offline'
                    ? '离线打轴'
                    : '轻量备选';

              return (
                <div
                  key={preset.id}
                  className={`px-5 py-3.5 flex items-center justify-between gap-4 ${
                    isActive ? 'bg-[#EFF6FF]/60 dark:bg-[#1E293B]/60' : ''
                  }`}
                >
                  <div className="min-w-0 flex items-center gap-3">
                    <span className="px-1.5 py-0.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-[11px] text-[#475569] dark:text-[#94A3B8] whitespace-nowrap shrink-0">
                      {roleLabel}
                    </span>
                    <span className="text-xs font-semibold text-[#0F172A] dark:text-[#F3F4F6] truncate">
                      {preset.label}
                    </span>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] whitespace-nowrap">
                      {preset.sizeLabel} · {badge}
                      {srv?.speedBps ? ` (${formatSpeed(srv.speedBps)})` : ''}
                    </span>
                    <button
                      type="button"
                      disabled={isLoadingThis || isActive}
                      onClick={() => handleSelectPreset(preset.id)}
                      className={`h-8 px-3 rounded text-xs font-medium whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                        isActive
                          ? 'bg-[#16A34A] text-white'
                          : 'bg-[#2563EB] hover:bg-[#1D4ED8] text-white'
                      }`}
                    >
                      {isActive ? '使用中' : isLoadingThis ? '加载中' : '加载'}
                    </button>
                  </div>
                </div>
              );
            })}

            <div
              className={`px-5 py-3.5 flex items-center justify-between gap-4 ${
                modelStatus.presetId === 'builtin' ? 'bg-[#EFF6FF]/60 dark:bg-[#1E293B]/60' : ''
              }`}
            >
              <div className="min-w-0 flex items-center gap-3">
                <span className="px-1.5 py-0.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-[11px] text-[#475569] dark:text-[#94A3B8] whitespace-nowrap shrink-0">
                  兜底引擎
                </span>
                <span className="text-xs font-semibold text-[#0F172A] dark:text-[#F3F4F6] truncate">
                  内置包络引擎
                </span>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] whitespace-nowrap">
                  零等待
                </span>
                <button
                  type="button"
                  disabled={modelStatus.presetId === 'builtin'}
                  onClick={() => handleSelectPreset('builtin')}
                  className={`h-8 px-3 rounded text-xs font-medium whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                    modelStatus.presetId === 'builtin'
                      ? 'bg-[#16A34A] text-white'
                      : 'border border-[#E2E8F0] dark:border-[#2D3542] text-[#0F172A] dark:text-[#F3F4F6]'
                  }`}
                >
                  {modelStatus.presetId === 'builtin' ? '使用中' : '切换'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Tab 2: Resumable Upload & Custom Mirror */}
        {activeTab === 'upload' && (
          <div className="p-5 space-y-5">
            {/* Local File Upload (Mandatory Purpose) */}
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#0F172A] dark:text-[#F3F4F6]">
                  上传本地模型
                </span>
                {selectedFile && (
                  <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] truncate">
                    {selectedFile.name} · {formatBytes(selectedFile.size)}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-[1fr_200px] gap-2.5">
                <button
                  type="button"
                  disabled={uploadState === 'uploading'}
                  onClick={() => fileInputRef.current?.click()}
                  className="h-9 px-3 rounded border border-dashed border-[#CBD5E1] dark:border-[#3B4454] bg-[#F8FAFC] dark:bg-[#111418] hover:border-[#2563EB] text-xs flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer disabled:opacity-50"
                >
                  <Upload className="w-3.5 h-3.5 text-[#2563EB]" />
                  <span className="truncate">
                    {selectedFile ? selectedFile.name : '选择 .onnx / .json / .txt 文件'}
                  </span>
                </button>

                <select
                  value={uploadPurpose}
                  disabled={uploadState === 'uploading'}
                  onChange={(e) => {
                    setUploadPurpose(e.target.value as ModelPurpose | '');
                    setUploadError(null);
                  }}
                  className={`h-9 px-3 rounded border text-xs bg-[#FFFFFF] dark:bg-[#111418] focus:outline-none focus:border-[#2563EB] ${
                    selectedFile && !uploadPurpose
                      ? 'border-[#2563EB] text-[#2563EB]'
                      : 'border-[#E2E8F0] dark:border-[#2D3542] text-[#0F172A] dark:text-[#F3F4F6]'
                  }`}
                >
                  <option value="">选择用途（必选）</option>
                  {MODEL_PURPOSE_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="flex items-center gap-1.5 text-xs text-[#475569] dark:text-[#94A3B8] cursor-pointer whitespace-nowrap">
                  <input
                    type="checkbox"
                    checked={autoLoadAfterUpload}
                    onChange={(e) => setAutoLoadAfterUpload(e.target.checked)}
                    className="accent-[#2563EB]"
                  />
                  <span>上传后立即加载</span>
                </label>

                <div className="flex items-center gap-2">
                  {uploadState === 'uploading' ? (
                    <button
                      type="button"
                      onClick={handlePauseUpload}
                      className="h-8 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      <Pause className="w-3.5 h-3.5" />
                      <span>暂停</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={!selectedFile || !uploadPurpose}
                      onClick={() => void handleStartUpload()}
                      className="h-8 px-3.5 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-45 text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      {uploadState === 'paused' ? (
                        <>
                          <Play className="w-3.5 h-3.5" />
                          <span>继续续传</span>
                        </>
                      ) : (
                        <>
                          <Upload className="w-3.5 h-3.5" />
                          <span>开始上传</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              </div>

              {uploadProg && (
                <div className="space-y-1 pt-1">
                  <div className="h-2 w-full rounded bg-[#E2E8F0] dark:bg-[#222832] overflow-hidden">
                    <div
                      className={`h-full transition-all duration-150 ${
                        uploadState === 'done' ? 'bg-[#16A34A]' : 'bg-[#2563EB]'
                      }`}
                      style={{ width: `${Math.max(2, uploadProg.percent)}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11px] font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                    <span>
                      {formatBytes(uploadProg.uploadedBytes)} / {formatBytes(uploadProg.totalBytes)}
                      {uploadProg.resumedFromBytes > 0 ? ' · 已断点续传' : ''}
                    </span>
                    <span>
                      {formatSpeed(uploadProg.speedBps)
                        ? `${formatSpeed(uploadProg.speedBps)} · `
                        : ''}
                      {uploadProg.percent}%
                    </span>
                  </div>
                </div>
              )}

              {uploadError && (
                <div className="text-xs text-[#DC2626] flex items-center gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{uploadError}</span>
                </div>
              )}
            </div>

            {/* Custom Domestic Mirror URL Pull */}
            <div className="pt-4 border-t border-[#E2E8F0] dark:border-[#2D3542] space-y-2.5">
              <div className="text-xs font-semibold text-[#0F172A] dark:text-[#F3F4F6]">
                镜像地址拉取
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-[1fr_140px_auto] gap-2">
                <input
                  type="text"
                  value={mirrorUrl}
                  onChange={(e) => setMirrorUrl(e.target.value)}
                  disabled={pullingMirror}
                  placeholder="魔搭或国内镜像 .onnx / vocab.json 地址"
                  className="h-9 px-3 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-mono-tabular focus:outline-none focus:border-[#2563EB]"
                />
                <select
                  value={mirrorPurpose}
                  disabled={pullingMirror}
                  onChange={(e) => setMirrorPurpose(e.target.value as ModelPurpose)}
                  className="h-9 px-2.5 rounded bg-[#FFFFFF] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs"
                >
                  {MODEL_PURPOSE_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={pullingMirror || !mirrorUrl.trim()}
                  onClick={() => void handlePullMirror()}
                  className="h-9 px-3.5 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-45 text-white text-xs font-medium flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{pullingMirror ? '拉取中' : '拉取'}</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Tab 3: Server Stored Models */}
        {activeTab === 'stored' && (
          <div className="divide-y divide-[#E2E8F0] dark:divide-[#2D3542]">
            {serverModels.length === 0 ? (
              <div className="py-12 px-5 text-center text-xs text-[#64748B] dark:text-[#94A3B8]">
                <HardDrive className="w-6 h-6 mx-auto mb-2 opacity-60" />
                <span>服务端暂无已存模型文件</span>
              </div>
            ) : (
              serverModels.map((model) => {
                const isOnnx = model.fileName.endsWith('.onnx');
                const isLoaded =
                  modelStatus.stage === 'ready' && modelStatus.modelName === model.fileName;
                const isBrowserCached = cachedFiles.includes(model.fileName);

                return (
                  <div
                    key={model.fileName}
                    className="px-5 py-3 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div className="min-w-0 flex items-center gap-2.5 flex-1">
                      <span className="text-xs font-mono-tabular font-medium text-[#0F172A] dark:text-[#F3F4F6] truncate">
                        {model.fileName}
                      </span>
                      <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] shrink-0">
                        {formatBytes(model.sizeBytes)}
                      </span>
                      {isBrowserCached && (
                        <span className="px-1.5 py-0.5 rounded border border-[#16A34A]/40 text-[10px] text-[#16A34A] whitespace-nowrap shrink-0">
                          已缓存
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <select
                        value={model.purpose || 'general'}
                        onChange={(e) =>
                          void handleChangeStoredPurpose(
                            model.fileName,
                            e.target.value as ModelPurpose
                          )
                        }
                        className="h-7 px-2 rounded bg-[#FFFFFF] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs"
                      >
                        {MODEL_PURPOSE_OPTIONS.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.label}
                          </option>
                        ))}
                      </select>

                      {isOnnx && (
                        <button
                          type="button"
                          disabled={isLoaded}
                          onClick={() => handleLoadStored(model)}
                          className={`h-7 px-2.5 rounded text-xs font-medium whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                            isLoaded
                              ? 'bg-[#16A34A] text-white'
                              : 'bg-[#2563EB] hover:bg-[#1D4ED8] text-white'
                          }`}
                        >
                          {isLoaded ? '使用中' : '加载'}
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => void handleDeleteStored(model.fileName)}
                        aria-label={`删除 ${model.fileName}`}
                        className="h-7 w-7 rounded border border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-center text-[#64748B] hover:text-[#DC2626] hover:border-[#DC2626] cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
