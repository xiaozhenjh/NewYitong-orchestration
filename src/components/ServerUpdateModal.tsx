import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpCircle,
  CheckCircle2,
  Download,
  FolderArchive,
  RefreshCw,
  RotateCcw,
  Upload,
} from 'lucide-react';
import {
  BackupMeta,
  CheckUpdateResult,
  SystemInfo,
  applyServerUpdate,
  checkServerUpdate,
  createServerBackup,
  getExportBundleUrl,
  getSystemInfo,
  rollbackServerBackup,
  saveUpdateConfig,
  uploadServerUpdatePackage,
} from '../services/systemService';
import { Modal } from './Modal';

interface ServerUpdateModalProps {
  open: boolean;
  serverUrl: string;
  onClose: () => void;
}

export function ServerUpdateModal({ open, serverUrl, onClose }: ServerUpdateModalProps) {
  const [loading, setLoading] = useState(false);
  const [systemInfo, setSystemInfo] = useState<SystemInfo | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<CheckUpdateResult | null>(null);
  const [updating, setUpdating] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [confirmRollbackId, setConfirmRollbackId] = useState<string | null>(null);

  // Settings form
  const [checkUrl, setCheckUrl] = useState('');
  const [autoCheck, setAutoCheck] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const pollTimerRef = useRef<number | null>(null);

  const loadInfo = async () => {
    if (!serverUrl) return;
    setLoading(true);
    setErrorMessage(null);
    try {
      const data = await getSystemInfo(serverUrl);
      setSystemInfo(data);
      setCheckUrl(data.updateConfig?.checkUrl || '');
      setAutoCheck(Boolean(data.updateConfig?.autoCheck));
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '获取系统信息失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      void loadInfo();
      setCheckResult(null);
      setStatusMessage(null);
      setErrorMessage(null);
      setConfirmRollbackId(null);
      setUploadProgress(null);
    } else {
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    }
  }, [open, serverUrl]);

  // Polling during update/restart
  const pollServerRestart = () => {
    let attempts = 0;
    const checkAlive = async () => {
      attempts += 1;
      try {
        const data = await getSystemInfo(serverUrl);
        if (data.ok) {
          setSystemInfo(data);
          setUpdating(false);
          setStatusMessage(`升级成功，服务端当前版本 v${data.version}`);
          return;
        }
      } catch {
        // Keep waiting
      }
      if (attempts < 25) {
        pollTimerRef.current = window.setTimeout(checkAlive, 1500);
      } else {
        setUpdating(false);
        setStatusMessage('服务端已重启，请刷新连接');
      }
    };
    pollTimerRef.current = window.setTimeout(checkAlive, 2000);
  };

  const handleCheckUpdate = async () => {
    setChecking(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await checkServerUpdate(serverUrl, checkUrl);
      setCheckResult(res);
      if (res.hasUpdate) {
        setStatusMessage(`检测到新版本 v${res.latestVersion}`);
      } else {
        setStatusMessage('当前已是最新版本');
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '检查更新失败');
    } finally {
      setChecking(false);
    }
  };

  const handleOnlineApply = async () => {
    if (!checkResult?.downloadUrl && !systemInfo?.updateConfig?.downloadUrl) return;
    const dlUrl = checkResult?.downloadUrl || systemInfo?.updateConfig?.downloadUrl || undefined;
    setUpdating(true);
    setErrorMessage(null);
    setStatusMessage('正在下载并部署更新包...');
    try {
      await applyServerUpdate(serverUrl, dlUrl);
      setStatusMessage('更新包已部署，服务正在重启...');
      pollServerRestart();
    } catch (err) {
      setUpdating(false);
      setErrorMessage(err instanceof Error ? err.message : '在线升级失败');
    }
  };

  const handleUploadPackage = async (file: File) => {
    setUpdating(true);
    setUploadProgress(0);
    setErrorMessage(null);
    setStatusMessage('正在上传升级包...');
    try {
      await uploadServerUpdatePackage(serverUrl, file, (pct) => {
        setUploadProgress(pct);
        if (pct >= 100) {
          setStatusMessage('上传完成，正在解压并应用更新...');
        }
      });
      setStatusMessage('升级包已应用，服务端正在重启...');
      setUploadProgress(null);
      pollServerRestart();
    } catch (err) {
      setUpdating(false);
      setUploadProgress(null);
      setErrorMessage(err instanceof Error ? err.message : '升级包上传失败');
    }
  };

  const handleCreateBackup = async () => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const backup = await createServerBackup(serverUrl);
      setStatusMessage(`已创建备份 ${backup.fileName}`);
      await loadInfo();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '备份创建失败');
    } finally {
      setLoading(false);
    }
  };

  const handleRollback = async (backupId: string) => {
    setUpdating(true);
    setErrorMessage(null);
    setStatusMessage(`正在恢复备份 ${backupId}...`);
    try {
      await rollbackServerBackup(serverUrl, backupId);
      setStatusMessage('备份已恢复，服务端正在重启...');
      setConfirmRollbackId(null);
      pollServerRestart();
    } catch (err) {
      setUpdating(false);
      setErrorMessage(err instanceof Error ? err.message : '恢复备份失败');
    }
  };

  const handleSaveConfig = async () => {
    setSavingConfig(true);
    setErrorMessage(null);
    try {
      await saveUpdateConfig(serverUrl, { checkUrl, autoCheck });
      setStatusMessage('更新配置已保存');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '保存配置失败');
    } finally {
      setSavingConfig(false);
    }
  };

  const formatUptime = (seconds: number) => {
    const d = Math.floor(seconds / 86400);
    const h = Math.floor((seconds % 86400) / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    if (d > 0) return `${d}天${h}时`;
    if (h > 0) return `${h}时${m}分`;
    return `${m}分`;
  };

  const formatFileSize = (bytes: number) => {
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
    return `${Math.round(bytes / 1024)}KB`;
  };

  const currentVersion = systemInfo?.version || '1.2.0';
  const latestVersion =
    checkResult?.latestVersion || systemInfo?.updateConfig?.latestVersion || null;
  const hasUpdate = Boolean(checkResult?.hasUpdate);

  return (
    <Modal open={open} title="服务端升级" onClose={onClose} maxWidthClass="max-w-2xl">
      <div className="p-5 space-y-4">
        {/* Hidden Package File Input */}
        <input
          ref={fileInputRef}
          type="file"
          accept=".zip"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void handleUploadPackage(f);
            e.target.value = '';
          }}
        />

        {/* Server Version & Runtime Summary Card */}
        <div className="p-4 rounded-md bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="text-xs text-[#64748B] dark:text-[#94A3B8]">当前版本</span>
              <span className="text-base font-bold font-mono-tabular text-[#0F172A] dark:text-[#F3F4F6]">
                v{currentVersion}
              </span>
            </div>

            {latestVersion && (
              <div className="flex items-center gap-2">
                <span className="text-xs text-[#64748B] dark:text-[#94A3B8]">最新发布</span>
                <span
                  className={`text-sm font-semibold font-mono-tabular ${
                    hasUpdate ? 'text-[#2563EB]' : 'text-[#16A34A]'
                  }`}
                >
                  v{latestVersion}
                </span>
              </div>
            )}
          </div>

          {systemInfo && (
            <div className="pt-2 border-t border-[#E2E8F0] dark:border-[#2D3542] grid grid-cols-3 gap-2 text-xs">
              <div>
                <span className="text-[#64748B] dark:text-[#94A3B8] mr-1.5">环境</span>
                <span className="font-mono-tabular text-[#0F172A] dark:text-[#F3F4F6]">
                  Node {systemInfo.nodeVersion}
                </span>
              </div>
              <div>
                <span className="text-[#64748B] dark:text-[#94A3B8] mr-1.5">系统</span>
                <span className="text-[#0F172A] dark:text-[#F3F4F6]">
                  {systemInfo.platform}
                </span>
              </div>
              <div>
                <span className="text-[#64748B] dark:text-[#94A3B8] mr-1.5">运行</span>
                <span className="font-mono-tabular text-[#0F172A] dark:text-[#F3F4F6]">
                  {formatUptime(systemInfo.uptime)}
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Feedback Messages */}
        {statusMessage && (
          <div className="px-3.5 py-2.5 rounded-md border border-[#2563EB] text-xs text-[#2563EB] bg-[#EFF6FF] dark:bg-[#1E293B] flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span className="truncate">{statusMessage}</span>
          </div>
        )}

        {errorMessage && (
          <div className="px-3.5 py-2.5 rounded-md border border-[#DC2626] text-xs text-[#DC2626] bg-[#FEF2F2] dark:bg-[#450A0A] flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span className="truncate">{errorMessage}</span>
          </div>
        )}

        {/* Progress Bar during Upload / Applying */}
        {updating && (
          <div className="space-y-1.5 p-3 rounded-md bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542]">
            <div className="flex items-center justify-between text-xs">
              <span className="text-[#0F172A] dark:text-[#F3F4F6]">部署进度</span>
              <span className="font-mono-tabular font-semibold text-[#2563EB]">
                {uploadProgress !== null ? `${uploadProgress}%` : '处理中...'}
              </span>
            </div>
            <div className="w-full h-2 bg-[#E2E8F0] dark:bg-[#222832] rounded overflow-hidden">
              <div
                className="h-full bg-[#2563EB] transition-all duration-200"
                style={{ width: `${uploadProgress !== null ? uploadProgress : 80}%` }}
              />
            </div>
          </div>
        )}

        {/* Action Controls */}
        <div className="space-y-2">
          <div className="text-xs font-semibold text-[#0F172A] dark:text-[#F3F4F6]">
            升级选项
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={checking || updating || loading}
              onClick={handleCheckUpdate}
              className="h-9 px-3 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
              <span>检查更新</span>
            </button>

            {hasUpdate && (
              <button
                type="button"
                disabled={updating}
                onClick={handleOnlineApply}
                className="h-9 px-3.5 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <ArrowUpCircle className="w-3.5 h-3.5" />
                <span>在线升级</span>
              </button>
            )}

            <button
              type="button"
              disabled={updating}
              onClick={() => fileInputRef.current?.click()}
              className="h-9 px-3 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>上传升级包</span>
            </button>

            <button
              type="button"
              disabled={updating || loading}
              onClick={handleCreateBackup}
              className="h-9 px-3 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <FolderArchive className="w-3.5 h-3.5" />
              <span>备份当前版本</span>
            </button>

            {serverUrl && (
              <a
                href={getExportBundleUrl(serverUrl)}
                download={`xinyitong-update-v${currentVersion}.zip`}
                className="h-9 px-3 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>导出安装包</span>
              </a>
            )}
          </div>
        </div>

        {/* Release Notes if update found */}
        {checkResult?.releaseNotes && hasUpdate && (
          <div className="p-3 rounded-md bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] space-y-1">
            <span className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] block">
              新版本说明
            </span>
            <p className="text-xs text-[#475569] dark:text-[#94A3B8] whitespace-pre-wrap">
              {checkResult.releaseNotes}
            </p>
          </div>
        )}

        {/* Backup & Rollback Section */}
        {systemInfo && systemInfo.backups.length > 0 && (
          <div className="space-y-2 pt-2 border-t border-[#E2E8F0] dark:border-[#2D3542]">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#0F172A] dark:text-[#F3F4F6]">
                历史备份
              </span>
              <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                {systemInfo.backups.length} 份
              </span>
            </div>

            <div className="max-h-36 overflow-y-auto divide-y divide-[#E2E8F0] dark:divide-[#2D3542] border border-[#E2E8F0] dark:border-[#2D3542] rounded-md">
              {systemInfo.backups.map((bk: BackupMeta) => {
                const isConfirming = confirmRollbackId === bk.id;
                return (
                  <div
                    key={bk.id}
                    className="px-3 py-2 flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0 flex items-center gap-2">
                      <span className="font-mono-tabular font-medium text-[#0F172A] dark:text-[#F3F4F6] truncate">
                        {bk.fileName}
                      </span>
                      <span className="font-mono-tabular text-[#64748B] dark:text-[#94A3B8] shrink-0">
                        {formatFileSize(bk.sizeBytes)}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {isConfirming ? (
                        <>
                          <button
                            type="button"
                            disabled={updating}
                            onClick={() => handleRollback(bk.id)}
                            className="h-7 px-2.5 rounded bg-[#DC2626] text-white text-xs font-medium whitespace-nowrap cursor-pointer"
                          >
                            确认恢复
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmRollbackId(null)}
                            className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-xs whitespace-nowrap cursor-pointer"
                          >
                            取消
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          disabled={updating}
                          onClick={() => setConfirmRollbackId(bk.id)}
                          className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-medium flex items-center gap-1 whitespace-nowrap cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>恢复</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Update Configuration Form */}
        <div className="space-y-2 pt-2 border-t border-[#E2E8F0] dark:border-[#2D3542]">
          <div className="text-xs font-semibold text-[#0F172A] dark:text-[#F3F4F6]">
            升级源配置
          </div>

          <div className="flex items-center gap-2">
            <input
              type="text"
              value={checkUrl}
              onChange={(e) => setCheckUrl(e.target.value)}
              placeholder="https://example.com/version.json"
              className="flex-1 h-9 px-3 rounded-md bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-mono-tabular focus:outline-none focus:border-[#2563EB]"
            />
            <button
              type="button"
              disabled={savingConfig}
              onClick={handleSaveConfig}
              className="h-9 px-3.5 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
            >
              保存
            </button>
          </div>

          <label className="flex items-center gap-2 text-xs text-[#475569] dark:text-[#94A3B8] cursor-pointer">
            <input
              type="checkbox"
              checked={autoCheck}
              onChange={(e) => setAutoCheck(e.target.checked)}
              className="w-4 h-4 accent-[#2563EB] rounded cursor-pointer"
            />
            <span>服务启动时自动检查更新</span>
          </label>
        </div>
      </div>
    </Modal>
  );
}
