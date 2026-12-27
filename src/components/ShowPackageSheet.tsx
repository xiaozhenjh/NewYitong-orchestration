import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  Package,
  Upload,
  X,
} from 'lucide-react';
import { InputSource, LyricSong, MediaAsset, Project, StandbyConfig } from '../types/program';
import {
  ParsedShowPackage,
  ShowDependencySummary,
  ShowExportResult,
  ShowImportResult,
  ShowPackageMode,
  ShowPackageProgress,
  executeShowPackageImport,
  exportShowPackage,
  formatPackageBytes,
  inspectProjectPackageDependencies,
  inspectShowPackageFile,
} from '../services/showPackage';

interface ShowPackageSheetProps {
  open: boolean;
  mode: 'export' | 'import';
  exportProject: Project | null;
  importFile: File | null;
  allAssets: MediaAsset[];
  allSongs: LyricSong[];
  allSources: InputSource[];
  standbyConfig: StandbyConfig;
  appVersion: string;
  serverUrl: string;
  onClose: () => void;
  onImportCommitted: (result: ShowImportResult) => void;
  onOpenImportedProject: (projectId: string) => void;
}

export function ShowPackageSheet({
  open,
  mode,
  exportProject,
  importFile,
  allAssets,
  allSongs,
  allSources,
  standbyConfig,
  appVersion,
  serverUrl,
  onClose,
  onImportCommitted,
  onOpenImportedProject,
}: ShowPackageSheetProps) {
  const [packageMode, setPackageMode] = useState<ShowPackageMode>('full');
  const [depsSummary, setDepsSummary] = useState<ShowDependencySummary | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<ShowPackageProgress | null>(null);
  const [exportResult, setExportResult] = useState<ShowExportResult | null>(null);
  const [parsedImport, setParsedImport] = useState<ParsedShowPackage | null>(null);
  const [importResult, setImportResult] = useState<ShowImportResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const runSeqRef = useRef(0);
  const onImportCommittedRef = useRef(onImportCommitted);
  onImportCommittedRef.current = onImportCommitted;

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !running) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, running, onClose]);

  // Reset & initialize on open
  useEffect(() => {
    if (!open) return;
    const seq = ++runSeqRef.current;
    setErrorMsg(null);
    setProgress(null);
    setExportResult(null);
    setImportResult(null);
    setParsedImport(null);
    setDepsSummary(null);

    if (mode === 'export' && exportProject) {
      setPackageMode('full');
      setInspecting(true);
      void inspectProjectPackageDependencies(
        exportProject,
        allAssets,
        allSongs,
        allSources,
        serverUrl
      )
        .then((summary) => {
          if (runSeqRef.current === seq) {
            setDepsSummary(summary);
          }
        })
        .catch(() => {
          // Non-fatal preview fallback
        })
        .finally(() => {
          if (runSeqRef.current === seq) {
            setInspecting(false);
          }
        });
    } else if (mode === 'import' && importFile) {
      setInspecting(true);
      setRunning(true);
      void (async () => {
        try {
          const parsed = await inspectShowPackageFile(importFile);
          if (runSeqRef.current !== seq) return;
          setParsedImport(parsed);
          setInspecting(false);

          const res = await executeShowPackageImport({
            parsed,
            currentAssets: allAssets,
            currentSongs: allSongs,
            currentSources: allSources,
            serverUrl,
            onProgress: (p) => {
              if (runSeqRef.current === seq) {
                setProgress(p);
              }
            },
          });
          if (runSeqRef.current !== seq) return;
          setImportResult(res);
          onImportCommittedRef.current(res);
        } catch (err) {
          if (runSeqRef.current === seq) {
            setErrorMsg(err instanceof Error ? err.message : '方案包处理失败');
          }
        } finally {
          if (runSeqRef.current === seq) {
            setInspecting(false);
            setRunning(false);
          }
        }
      })();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mode, exportProject?.id, importFile]);

  const handleStartExport = async () => {
    if (!exportProject || running) return;
    const seq = ++runSeqRef.current;
    setErrorMsg(null);
    setExportResult(null);
    setRunning(true);
    setProgress({ stage: '准备导出', current: 0, total: 1, percent: 2 });

    try {
      const res = await exportShowPackage({
        project: exportProject,
        mode: packageMode,
        allAssets,
        allSongs,
        allSources,
        standbyConfig,
        appVersion,
        serverUrl,
        onProgress: (p) => {
          if (runSeqRef.current === seq) {
            setProgress(p);
          }
        },
      });
      if (runSeqRef.current === seq) {
        setExportResult(res);
      }
    } catch (err) {
      if (runSeqRef.current === seq) {
        setErrorMsg(err instanceof Error ? err.message : '导出方案包失败');
      }
    } finally {
      if (runSeqRef.current === seq) {
        setRunning(false);
      }
    }
  };

  if (!open) return null;

  const title = mode === 'export' ? '导出方案' : '导入方案';
  const serverOrigin = serverUrl
    ? serverUrl.replace(/\/+$/, '')
    : typeof window !== 'undefined'
      ? window.location.origin
      : '';

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center sm:justify-center sm:p-4 bg-black/60"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !running) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="w-full sm:max-w-lg max-h-[82vh] sm:max-h-[86vh] flex flex-col bg-[#FFFFFF] dark:bg-[#181C22] border-t sm:border border-[#E2E8F0] dark:border-[#2D3542] rounded-t-xl sm:rounded-lg overflow-hidden"
      >
        {/* Mobile half-sheet drag indicator */}
        <div className="sm:hidden flex justify-center pt-2.5 pb-1 shrink-0">
          <div className="w-10 h-1 rounded bg-[#CBD5E1] dark:bg-[#334155]" />
        </div>

        {/* Header */}
        <div className="h-12 px-5 border-b border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            {mode === 'export' ? (
              <Download className="w-4 h-4 text-[#2563EB] shrink-0" />
            ) : (
              <Upload className="w-4 h-4 text-[#2563EB] shrink-0" />
            )}
            <h2 className="text-sm font-semibold text-[#0F172A] dark:text-[#F3F4F6] truncate">
              {title}
            </h2>
          </div>

          <button
            type="button"
            disabled={running}
            onClick={onClose}
            aria-label="关闭"
            className="w-8 h-8 rounded flex items-center justify-center text-[#64748B] dark:text-[#94A3B8] hover:bg-[#F1F5F9] dark:hover:bg-[#222832] hover:text-[#0F172A] dark:hover:text-[#F3F4F6] disabled:opacity-40 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {mode === 'export' && exportProject && (
            <>
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm font-semibold text-[#0F172A] dark:text-[#F3F4F6] truncate">
                  {exportProject.name}
                </span>
                <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] shrink-0">
                  .show
                </span>
              </div>

              {/* Segmented mode selector */}
              <div className="grid grid-cols-2 gap-1.5 p-1 bg-[#F1F5F9] dark:bg-[#111418] rounded-md border border-[#E2E8F0] dark:border-[#2D3542]">
                <button
                  type="button"
                  disabled={running}
                  onClick={() => setPackageMode('full')}
                  className={`h-9 px-3 rounded text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    packageMode === 'full'
                      ? 'bg-[#2563EB] text-white'
                      : 'text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F3F4F6]'
                  }`}
                >
                  完整包
                </button>
                <button
                  type="button"
                  disabled={running}
                  onClick={() => setPackageMode('lite')}
                  className={`h-9 px-3 rounded text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    packageMode === 'lite'
                      ? 'bg-[#2563EB] text-white'
                      : 'text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F3F4F6]'
                  }`}
                >
                  轻量包
                </button>
              </div>

              {/* Dependency summary table */}
              <div className="border-t border-b border-[#E2E8F0] dark:border-[#2D3542] divide-y divide-[#E2E8F0] dark:divide-[#2D3542] text-xs">
                <div className="py-2.5 flex items-center justify-between gap-4">
                  <span className="text-[#64748B] dark:text-[#94A3B8]">节目条目</span>
                  <span className="font-mono-tabular font-medium text-[#0F172A] dark:text-[#F3F4F6]">
                    {inspecting ? '--' : `${depsSummary?.counts.cues ?? exportProject.items.length} 条`}
                  </span>
                </div>
                <div className="py-2.5 flex items-center justify-between gap-4">
                  <span className="text-[#64748B] dark:text-[#94A3B8]">关联媒体</span>
                  <span className="font-mono-tabular font-medium text-[#0F172A] dark:text-[#F3F4F6]">
                    {inspecting ? '--' : `${depsSummary?.counts.mediaAssets ?? 0} 项`}
                  </span>
                </div>
                <div className="py-2.5 flex items-center justify-between gap-4">
                  <span className="text-[#64748B] dark:text-[#94A3B8]">歌词曲目</span>
                  <span className="font-mono-tabular font-medium text-[#0F172A] dark:text-[#F3F4F6]">
                    {inspecting ? '--' : `${depsSummary?.counts.lyrics ?? 0} 首`}
                  </span>
                </div>
                <div className="py-2.5 flex items-center justify-between gap-4">
                  <span className="text-[#64748B] dark:text-[#94A3B8]">网页托管</span>
                  <span className="font-mono-tabular font-medium text-[#0F172A] dark:text-[#F3F4F6]">
                    {inspecting ? '--' : `${depsSummary?.counts.htmlServices ?? 0} 项`}
                  </span>
                </div>
                <div className="py-2.5 flex items-center justify-between gap-4">
                  <span className="text-[#64748B] dark:text-[#94A3B8]">
                    {packageMode === 'full' ? '预估媒体体积' : '打包范围'}
                  </span>
                  <span className="font-mono-tabular font-medium text-[#0F172A] dark:text-[#F3F4F6]">
                    {packageMode === 'full'
                      ? inspecting
                        ? '计算中'
                        : formatPackageBytes(depsSummary?.estimatedBytes || 0)
                      : '仅结构索引'}
                  </span>
                </div>
              </div>

              {/* Progress */}
              {running && progress && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-3 text-xs">
                    <span className="text-[#475569] dark:text-[#94A3B8] truncate">
                      {progress.stage}
                    </span>
                    <span className="font-mono-tabular text-[#0F172A] dark:text-[#F3F4F6] shrink-0">
                      {progress.percent}%
                    </span>
                  </div>
                  <div className="h-1.5 w-full bg-[#E2E8F0] dark:bg-[#2D3542] rounded-sm overflow-hidden">
                    <div
                      className="h-full bg-[#2563EB] transition-[width] duration-150"
                      style={{ width: `${Math.max(4, progress.percent)}%` }}
                    />
                  </div>
                </div>
              )}

              {/* Export Success */}
              {exportResult && !running && (
                <div className="p-3 rounded-md bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] space-y-1.5">
                  <div className="flex items-center gap-2 text-xs font-medium text-[#16A34A]">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span className="truncate">{exportResult.fileName}</span>
                  </div>
                  <div className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] flex flex-wrap items-center gap-2">
                    <span>{formatPackageBytes(exportResult.totalBytes)}</span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {exportResult.mode === 'full'
                        ? `已打包 ${exportResult.packedAssetCount} 项媒体`
                        : '轻量配置包'}
                    </span>
                    {exportResult.missingAssetCount > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-[#D97706]">
                          缺省 {exportResult.missingAssetCount} 项
                        </span>
                      </>
                    )}
                  </div>
                </div>
              )}
            </>
          )}

          {mode === 'import' && (
            <>
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 min-w-0">
                  <Package className="w-4 h-4 text-[#64748B] dark:text-[#94A3B8] shrink-0" />
                  <span className="text-sm font-semibold text-[#0F172A] dark:text-[#F3F4F6] truncate">
                    {parsedImport?.project.name || importFile?.name || '方案包'}
                  </span>
                </div>
                {parsedImport && (
                  <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] shrink-0">
                    {parsedImport.manifest.packageMode === 'lite' ? '轻量包' : '完整包'} ·{' '}
                    {formatPackageBytes(parsedImport.fileSizeBytes)}
                  </span>
                )}
              </div>

              {(inspecting || running) && (
                <div className="space-y-2.5 py-2">
                  <div className="flex items-center justify-between gap-3 text-xs">
                    <span className="flex items-center gap-2 text-[#475569] dark:text-[#94A3B8] truncate">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#2563EB] shrink-0" />
                      <span className="truncate">{progress?.stage || '解析方案包...'}</span>
                    </span>
                    <span className="font-mono-tabular text-[#0F172A] dark:text-[#F3F4F6] shrink-0">
                      {progress?.percent ?? 5}%
                    </span>
                  </div>
                  <div className="h-1.5 w-full bg-[#E2E8F0] dark:bg-[#2D3542] rounded-sm overflow-hidden">
                    <div
                      className="h-full bg-[#2563EB] transition-[width] duration-150"
                      style={{ width: `${Math.max(5, progress?.percent ?? 5)}%` }}
                    />
                  </div>
                </div>
              )}

              {importResult && !running && (
                <div className="space-y-4">
                  <div className="border-t border-b border-[#E2E8F0] dark:border-[#2D3542] divide-y divide-[#E2E8F0] dark:divide-[#2D3542] text-xs">
                    <div className="py-2.5 flex items-center justify-between gap-4">
                      <span className="text-[#64748B] dark:text-[#94A3B8]">恢复节目</span>
                      <span className="font-mono-tabular font-medium text-[#0F172A] dark:text-[#F3F4F6]">
                        {importResult.project.items.length} 条
                      </span>
                    </div>
                    <div className="py-2.5 flex items-center justify-between gap-4">
                      <span className="text-[#64748B] dark:text-[#94A3B8]">新增写入</span>
                      <span className="font-mono-tabular font-medium text-[#0F172A] dark:text-[#F3F4F6]">
                        {importResult.restoredLocalCount} 项
                      </span>
                    </div>
                    <div className="py-2.5 flex items-center justify-between gap-4">
                      <span className="text-[#64748B] dark:text-[#94A3B8]">指纹去重</span>
                      <span className="font-mono-tabular font-medium text-[#16A34A]">
                        复用 {importResult.dedupSkippedCount} 项
                      </span>
                    </div>
                    <div className="py-2.5 flex items-center justify-between gap-4">
                      <span className="text-[#64748B] dark:text-[#94A3B8]">服务端同步</span>
                      <span className="font-mono-tabular font-medium text-[#0F172A] dark:text-[#F3F4F6]">
                        已上传 {importResult.uploadedServerCount} 项
                      </span>
                    </div>
                  </div>

                  {importResult.htmlServiceResults.length > 0 && (
                    <div className="space-y-2">
                      <div className="text-xs font-medium text-[#475569] dark:text-[#94A3B8]">
                        网页服务还原
                      </div>
                      <div className="border border-[#E2E8F0] dark:border-[#2D3542] rounded-md divide-y divide-[#E2E8F0] dark:divide-[#2D3542] text-xs">
                        {importResult.htmlServiceResults.map((svc) => (
                          <div
                            key={svc.bundleId}
                            className="px-3 py-2 flex items-center justify-between gap-3"
                          >
                            <div className="min-w-0">
                              <div className="font-medium text-[#0F172A] dark:text-[#F3F4F6] truncate">
                                {svc.name}
                              </div>
                              <div className="font-mono-tabular text-[#64748B] dark:text-[#94A3B8] truncate">
                                {svc.mountPath}
                                {svc.requestedPort
                                  ? svc.portActive
                                    ? ` · :${svc.requestedPort}`
                                    : ` · 端口 ${svc.requestedPort} 已降级`
                                  : ''}
                              </div>
                            </div>
                            {svc.ok && serverOrigin ? (
                              <a
                                href={`${serverOrigin}${svc.mountPath}`}
                                target="_blank"
                                rel="noreferrer"
                                className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] hover:bg-[#F1F5F9] dark:hover:bg-[#222832] text-[#2563EB] flex items-center gap-1 whitespace-nowrap shrink-0"
                              >
                                <ExternalLink className="w-3 h-3" />
                                <span>访问</span>
                              </a>
                            ) : (
                              <span className="text-[#DC2626] shrink-0">
                                {svc.error || '失败'}
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {importResult.missingAssets.length > 0 && (
                    <div className="p-3 rounded-md border border-[#F59E0B]/40 bg-[#FFFBEB] dark:bg-[#292013] space-y-1.5 text-xs">
                      <div className="flex items-center gap-1.5 font-medium text-[#D97706]">
                        <AlertTriangle className="w-4 h-4 shrink-0" />
                        <span>缺省媒体 {importResult.missingAssets.length} 项</span>
                      </div>
                      <div className="text-[#92400E] dark:text-[#FCD34D] font-mono-tabular truncate">
                        {importResult.missingAssets.map((m) => m.fileName).join(' · ')}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {errorMsg && (
            <div className="p-3 rounded-md border border-[#DC2626]/40 bg-[#FEF2F2] dark:bg-[#2A1515] text-xs text-[#DC2626] flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span className="break-all">{errorMsg}</span>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-5 py-3.5 border-t border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-end gap-2.5 shrink-0">
          {mode === 'export' ? (
            <>
              <button
                type="button"
                disabled={running}
                onClick={onClose}
                className="h-9 px-4 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] hover:bg-[#F1F5F9] dark:hover:bg-[#2D3542] text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {exportResult ? '完成' : '取消'}
              </button>
              <button
                type="button"
                disabled={running || inspecting}
                onClick={() => void handleStartExport()}
                className="h-9 px-4 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {running ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                <span>{running ? '打包中' : exportResult ? '重新导出' : '开始导出'}</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={running}
                onClick={onClose}
                className="h-9 px-4 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] hover:bg-[#F1F5F9] dark:hover:bg-[#2D3542] text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
              >
                关闭
              </button>
              {importResult && (
                <button
                  type="button"
                  onClick={() => onOpenImportedProject(importResult.project.id)}
                  className="h-9 px-4 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                >
                  进入编排
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
