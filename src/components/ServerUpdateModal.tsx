import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpCircle,
  Check,
  CheckCircle2,
  Download,
  FolderArchive,
  Loader2,
  RefreshCw,
  RotateCcw,
  Upload,
} from 'lucide-react';
import {
  BackupMeta,
  CheckUpdateResult,
  SystemInfo,
  UpdateProgress,
  UpdateStageStatus,
  applyServerUpdate,
  checkServerUpdate,
  createServerBackup,
  getExportBundleUrl,
  getSystemInfo,
  getUpdateProgress,
  rollbackServerBackup,
  saveUpdateConfig,
  uploadServerUpdatePackage,
} from '../services/systemService';
import { syncClient } from '../services/syncClient';
import { Modal } from './Modal';

interface ServerUpdateModalProps {
  open: boolean;
  serverUrl: string;
  onClose: () => void;
}

const UPGRADE_STEPS: Array<{ key: string; label: string; stages: UpdateStageStatus[] }> = [
  { key: 'download', label: '获取包', stages: ['checking', 'downloading'] },
  { key: 'backup', label: '安全备份', stages: ['backing_up'] },
  { key: 'extract', label: '解压校验', stages: ['extracting'] },
  { key: 'build', label: '依赖编译', stages: ['installing', 'building'] },
  { key: 'restart', label: '重启生效', stages: ['ready', 'restarting'] },
];

function getStepIndex(status: UpdateStageStatus): number {
  for (let i = 0; i < UPGRADE_STEPS.length; i++) {
    if (UPGRADE_STEPS[i].stages.includes(status)) return i;
  }
  return -1;
}

function formatBytesText(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 KB';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function compareSemverClient(v1: string, v2: string): number {
  const parse = (v: string) =>
    v
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((n) => parseInt(n, 10) || 0);
  const p1 = parse(v1);
  const p2 = parse(v2);
  for (let i = 0; i < Math.max(p1.length, p2.length); i++) {
    const n1 = p1[i] ?? 0;
    const n2 = p2[i] ?? 0;
    if (n1 > n2) return 1;
    if (n1 < n2) return -1;
  }
  return 0;
}

export function ServerUpdateModal({ open, serverUrl, onClose }: ServerUpdateModalProps) {
  const [loading, setLoading] = useState(false);
  const [systemInfo, setSystemInfo] = useState<SystemInfo | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<CheckUpdateResult | null>(null);

  const [updating, setUpdating] = useState(false);
  const [upgradeDone, setUpgradeDone] = useState(false);
  const [liveProgress, setLiveProgress] = useState<UpdateProgress | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [confirmRollbackId, setConfirmRollbackId] = useState<string | null>(null);

  // Source URL & Direct ZIP URL inputs
  const [checkUrl, setCheckUrl] = useState('');
  const [directZipUrl, setDirectZipUrl] = useState('');
  const [autoCheck, setAutoCheck] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const pollTimerRef = useRef<number | null>(null);
  const reconnectingRef = useRef(false);
  const prevStartedAtRef = useRef<string>('');
  const mountedRef = useRef(true);

  const stopPolling = () => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    reconnectingRef.current = false;
  };

  const loadInfo = async () => {
    if (!serverUrl) return;
    setLoading(true);
    setErrorMessage(null);
    try {
      const data = await getSystemInfo(serverUrl);
      if (!mountedRef.current) return;
      setSystemInfo(data);
      prevStartedAtRef.current = data.startedAt;
      setCheckUrl(data.updateConfig?.checkUrl || '');
      if (data.updateConfig?.downloadUrl && !directZipUrl) {
        setDirectZipUrl(data.updateConfig.downloadUrl);
      }
      setAutoCheck(Boolean(data.updateConfig?.autoCheck));

      // Resume live tracking if an upgrade is already running on the server
      if (
        data.updateProgress &&
        data.updateProgress.status !== 'idle' &&
        data.updateProgress.status !== 'error'
      ) {
        setUpdating(true);
        setLiveProgress(data.updateProgress);
        startProgressPolling(data.startedAt);
      }
    } catch (err) {
      if (mountedRef.current) {
        setErrorMessage(err instanceof Error ? err.message : '获取系统信息失败');
      }
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  };

  const pollServerReconnect = (baselineStartedAt: string, attempt = 0) => {
    if (!mountedRef.current) return;
    reconnectingRef.current = true;

    const checkAlive = async () => {
      if (!mountedRef.current) return;
      try {
        const data = await getSystemInfo(serverUrl);
        const restarted =
          (baselineStartedAt && data.startedAt !== baselineStartedAt) ||
          data.updateProgress?.status === 'idle';

        if (data.ok && restarted) {
          stopPolling();
          setSystemInfo(data);
          prevStartedAtRef.current = data.startedAt;
          setUpdating(false);
          setUpgradeDone(true);
          setLiveProgress({
            status: 'ready',
            progress: 100,
            message: `升级已完成，当前运行版本 v${data.version}`,
            targetVersion: data.version,
          });
          setStatusMessage(`服务已重启生效，当前版本 v${data.version}`);
          return;
        }
      } catch {
        // Server is restarting and port is briefly unavailable
      }

      if (attempt < 45) {
        setLiveProgress((prev) => ({
          status: 'restarting',
          progress: Math.min(99, Math.max(96, prev?.progress || 96)),
          message: `服务端正在重启，等待恢复连接 (${attempt + 1}/45)...`,
          targetVersion: prev?.targetVersion,
        }));
        pollTimerRef.current = window.setTimeout(
          () => pollServerReconnect(baselineStartedAt, attempt + 1),
          1000
        );
      } else {
        stopPolling();
        setUpdating(false);
        setErrorMessage('等待服务端重启超时，请检查服务进程后点击刷新');
      }
    };

    pollTimerRef.current = window.setTimeout(checkAlive, 900);
  };

  const startProgressPolling = (baselineStartedAt: string) => {
    stopPolling();
    let seenRestart = false;

    const tick = async () => {
      if (!mountedRef.current || reconnectingRef.current) return;
      try {
        const res = await getUpdateProgress(serverUrl);
        if (!mountedRef.current) return;
        const prog = res.updateProgress;
        setLiveProgress(prog);

        if (prog.status === 'error') {
          stopPolling();
          setUpdating(false);
          setErrorMessage(prog.error || prog.message || '升级过程中出现错误');
          return;
        }

        if (prog.status === 'restarting' || prog.status === 'ready') {
          seenRestart = true;
          pollServerReconnect(baselineStartedAt, 0);
          return;
        }

        if (
          baselineStartedAt &&
          res.startedAt !== baselineStartedAt &&
          prog.status === 'idle'
        ) {
          stopPolling();
          await loadInfo();
          setUpdating(false);
          setUpgradeDone(true);
          setStatusMessage(`升级完成，当前版本 v${res.version}`);
          return;
        }

        if (prog.status === 'idle' && !res.isUpdateRunning) {
          if (seenRestart) {
            stopPolling();
            await loadInfo();
            setUpdating(false);
            setUpgradeDone(true);
            return;
          }
        }
      } catch {
        // Request failed while server exited for restart -> switch to reconnect loop
        pollServerReconnect(baselineStartedAt, 0);
        return;
      }

      pollTimerRef.current = window.setTimeout(tick, 450);
    };

    pollTimerRef.current = window.setTimeout(tick, 400);
  };

  useEffect(() => {
    mountedRef.current = true;
    const unsubscribe = syncClient.subscribeUpdateProgress((prog) => {
      if (!mountedRef.current) return;
      setLiveProgress(prog);
      if (prog.status === 'error') {
        stopPolling();
        setUpdating(false);
        setErrorMessage(prog.error || prog.message || '升级失败');
      } else if (prog.status === 'restarting' && !reconnectingRef.current) {
        pollServerReconnect(prevStartedAtRef.current, 0);
      }
    });
    return () => {
      mountedRef.current = false;
      unsubscribe();
      stopPolling();
    };
  }, [serverUrl]);

  useEffect(() => {
    if (open) {
      setCheckResult(null);
      setStatusMessage(null);
      setErrorMessage(null);
      setConfirmRollbackId(null);
      setUpgradeDone(false);
      void loadInfo();
    } else {
      stopPolling();
    }
  }, [open, serverUrl]);

  const handleCheckUpdate = async () => {
    const trimmed = checkUrl.trim();
    if (!trimmed) {
      setErrorMessage('请先填写检查源地址（version.json 或 GitHub 仓库链接）');
      return;
    }
    setChecking(true);
    setErrorMessage(null);
    setStatusMessage(null);
    setUpgradeDone(false);
    try {
      const res = await checkServerUpdate(serverUrl, trimmed);
      setCheckResult(res);
      if (res.downloadUrl) {
        setDirectZipUrl(res.downloadUrl);
      }
      if (res.directPackage) {
        setStatusMessage('已识别更新包地址，点击“在线升级”即可开始部署');
      } else if (res.hasUpdate) {
        setStatusMessage(
          res.downloadUrl
            ? `检测到新版本 v${res.latestVersion}`
            : `检测到新版本 v${res.latestVersion}，但清单未提供下载地址，请在下方填入直链或上传ZIP`
        );
      } else {
        setStatusMessage(`当前已是最新版本 v${res.currentVersion}`);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '检查更新失败');
    } finally {
      setChecking(false);
    }
  };

  const handleOnlineApply = async (overrideUrl?: string) => {
    const dlUrl = (
      overrideUrl ||
      directZipUrl ||
      checkResult?.downloadUrl ||
      systemInfo?.updateConfig?.downloadUrl ||
      ''
    ).trim();

    if (!dlUrl) {
      setErrorMessage('请提供有效的升级包 ZIP 下载地址或 GitHub 仓库链接');
      return;
    }

    const baselineStartedAt = systemInfo?.startedAt || prevStartedAtRef.current;
    prevStartedAtRef.current = baselineStartedAt;

    setUpdating(true);
    setUpgradeDone(false);
    setErrorMessage(null);
    setStatusMessage(null);
    setLiveProgress({
      status: 'downloading',
      progress: 3,
      message: '正在发起在线升级任务...',
      targetVersion: checkResult?.latestVersion || undefined,
    });

    try {
      await applyServerUpdate(serverUrl, dlUrl, checkResult?.latestVersion);
      startProgressPolling(baselineStartedAt);
    } catch (err) {
      stopPolling();
      setUpdating(false);
      setLiveProgress(null);
      setErrorMessage(err instanceof Error ? err.message : '启动在线升级失败');
    }
  };

  const handleUploadPackage = async (file: File) => {
    const baselineStartedAt = systemInfo?.startedAt || prevStartedAtRef.current;
    prevStartedAtRef.current = baselineStartedAt;

    setUpdating(true);
    setUpgradeDone(false);
    setErrorMessage(null);
    setStatusMessage(null);
    setLiveProgress({
      status: 'downloading',
      progress: 2,
      message: `正在上传升级包 (${formatBytesText(file.size)})...`,
      downloadedBytes: 0,
      totalBytes: file.size,
    });

    try {
      await uploadServerUpdatePackage(serverUrl, file, (pct, loaded, total) => {
        const mappedPct = Math.max(2, Math.min(45, Math.round(pct * 0.45)));
        setLiveProgress({
          status: 'downloading',
          progress: mappedPct,
          message:
            pct >= 100
              ? '上传完成，正在备份并校验升级包...'
              : `正在上传升级包 (${formatBytesText(loaded)} / ${formatBytesText(total)})...`,
          downloadedBytes: loaded,
          totalBytes: total,
        });
      });
      startProgressPolling(baselineStartedAt);
    } catch (err) {
      stopPolling();
      setUpdating(false);
      setLiveProgress(null);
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
    const baselineStartedAt = systemInfo?.startedAt || prevStartedAtRef.current;
    prevStartedAtRef.current = baselineStartedAt;

    setUpdating(true);
    setUpgradeDone(false);
    setErrorMessage(null);
    setStatusMessage(null);
    setConfirmRollbackId(null);
    setLiveProgress({
      status: 'extracting',
      progress: 50,
      message: `正在恢复历史备份 ${backupId}...`,
    });

    try {
      await rollbackServerBackup(serverUrl, backupId);
      startProgressPolling(baselineStartedAt);
    } catch (err) {
      stopPolling();
      setUpdating(false);
      setLiveProgress(null);
      setErrorMessage(err instanceof Error ? err.message : '恢复备份失败');
    }
  };

  const handleSaveConfig = async () => {
    setSavingConfig(true);
    setErrorMessage(null);
    try {
      await saveUpdateConfig(serverUrl, { checkUrl: checkUrl.trim(), autoCheck });
      setStatusMessage('更新源配置已保存');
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

  const currentVersion = systemInfo?.version || '1.3.24';
  const latestVersion =
    checkResult?.latestVersion || systemInfo?.updateConfig?.latestVersion || null;
  const hasUpdate = Boolean(
    checkResult?.hasUpdate ||
      (latestVersion && compareSemverClient(latestVersion, currentVersion) > 0)
  );
  const effectiveReleaseNotes =
    checkResult?.releaseNotes || systemInfo?.updateConfig?.releaseNotes || '';
  const canOnlineUpgrade = Boolean(
    (directZipUrl || checkResult?.downloadUrl || systemInfo?.updateConfig?.downloadUrl || '').trim()
  );
  const activeStepIdx = liveProgress ? getStepIndex(liveProgress.status) : -1;
  const displayPct = liveProgress?.progress ?? 0;

  return (
    <Modal open={open} title="服务端升级" onClose={onClose} maxWidthClass="max-w-2xl">
      <div className="p-5 space-y-4">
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

        {/* Current Runtime Summary */}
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
                <span className="text-xs text-[#64748B] dark:text-[#94A3B8]">目标版本</span>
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

        {/* Live Step-by-Step Upgrade Progress Card */}
        {(updating || upgradeDone) && liveProgress && (
          <div className="p-4 rounded-md bg-[#F8FAFC] dark:bg-[#111418] border border-[#2563EB]/40 space-y-3">
            {/* Step Milestones */}
            <div className="grid grid-cols-5 gap-1.5">
              {UPGRADE_STEPS.map((step, idx) => {
                const isDone = upgradeDone || (activeStepIdx > idx && activeStepIdx !== -1);
                const isActive = !upgradeDone && activeStepIdx === idx;
                return (
                  <div key={step.key} className="space-y-1">
                    <div
                      className={`h-1.5 rounded-sm transition-colors ${
                        isDone
                          ? 'bg-[#16A34A]'
                          : isActive
                            ? 'bg-[#2563EB]'
                            : 'bg-[#E2E8F0] dark:bg-[#222832]'
                      }`}
                    />
                    <div className="flex items-center justify-center gap-1 text-[11px]">
                      {isDone ? (
                        <Check className="w-3 h-3 text-[#16A34A] shrink-0" />
                      ) : isActive ? (
                        <Loader2 className="w-3 h-3 text-[#2563EB] animate-spin shrink-0" />
                      ) : null}
                      <span
                        className={`whitespace-nowrap ${
                          isDone
                            ? 'text-[#16A34A] font-medium'
                            : isActive
                              ? 'text-[#2563EB] font-semibold'
                              : 'text-[#64748B] dark:text-[#94A3B8]'
                        }`}
                      >
                        {step.label}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Live Stage Message & Numeric Percentage */}
            <div className="flex items-center justify-between gap-3 text-xs pt-1">
              <div className="flex items-center gap-2 min-w-0">
                {upgradeDone ? (
                  <CheckCircle2 className="w-4 h-4 text-[#16A34A] shrink-0" />
                ) : (
                  <Loader2 className="w-4 h-4 text-[#2563EB] animate-spin shrink-0" />
                )}
                <span className="font-medium text-[#0F172A] dark:text-[#F3F4F6] truncate">
                  {liveProgress.message}
                </span>
              </div>
              <span
                className={`font-mono-tabular font-bold shrink-0 ${
                  upgradeDone ? 'text-[#16A34A]' : 'text-[#2563EB]'
                }`}
              >
                {displayPct}%
              </span>
            </div>

            {/* Progress Bar */}
            <div className="w-full h-2.5 bg-[#E2E8F0] dark:bg-[#222832] rounded overflow-hidden">
              <div
                className={`h-full transition-all duration-200 ${
                  upgradeDone ? 'bg-[#16A34A]' : 'bg-[#2563EB]'
                }`}
                style={{ width: `${Math.max(2, displayPct)}%` }}
              />
            </div>

            {upgradeDone && (
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => window.location.reload()}
                  className="h-8 px-3 rounded-md bg-[#16A34A] text-white text-xs font-medium whitespace-nowrap cursor-pointer"
                >
                  刷新页面
                </button>
              </div>
            )}
          </div>
        )}

        {/* Feedback Messages */}
        {statusMessage && !updating && !upgradeDone && (
          <div className="px-3.5 py-2.5 rounded-md border border-[#2563EB] text-xs text-[#2563EB] bg-[#EFF6FF] dark:bg-[#1E293B] flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span className="truncate">{statusMessage}</span>
          </div>
        )}

        {errorMessage && (
          <div className="px-3.5 py-2.5 rounded-md border border-[#DC2626] text-xs text-[#DC2626] bg-[#FEF2F2] dark:bg-[#450A0A] flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="break-words">{errorMessage}</span>
          </div>
        )}

        {/* Action Controls */}
        <div className="space-y-2">
          <div className="text-xs font-semibold text-[#0F172A] dark:text-[#F3F4F6]">
            操作
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={checking || updating || loading}
              onClick={handleCheckUpdate}
              className="h-9 px-3 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
              <span>检查更新</span>
            </button>

            {canOnlineUpgrade && (
              <button
                type="button"
                disabled={updating}
                onClick={() => void handleOnlineApply()}
                className="h-9 px-3.5 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
              >
                <ArrowUpCircle className="w-3.5 h-3.5" />
                <span>在线升级</span>
              </button>
            )}

            <button
              type="button"
              disabled={updating}
              onClick={() => fileInputRef.current?.click()}
              className="h-9 px-3 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>上传升级包</span>
            </button>

            <button
              type="button"
              disabled={updating || loading}
              onClick={handleCreateBackup}
              className="h-9 px-3 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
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

        {/* Direct Package URL Upgrade */}
        <div className="space-y-1.5 pt-2 border-t border-[#E2E8F0] dark:border-[#2D3542]">
          <div className="text-xs font-semibold text-[#0F172A] dark:text-[#F3F4F6]">
            升级包直链
          </div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={directZipUrl}
              onChange={(e) => setDirectZipUrl(e.target.value)}
              disabled={updating}
              placeholder="输入 .zip 升级包地址或 GitHub 仓库地址"
              className="flex-1 h-9 px-3 rounded-md bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-mono-tabular focus:outline-none focus:border-[#2563EB] disabled:opacity-60"
            />
            <button
              type="button"
              disabled={updating || !directZipUrl.trim()}
              onClick={() => void handleOnlineApply(directZipUrl)}
              className="h-9 px-3.5 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              直链升级
            </button>
          </div>
        </div>

        {/* Release Notes if update found */}
        {effectiveReleaseNotes && (hasUpdate || checkResult?.directPackage) && (
          <div className="p-3 rounded-md bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] space-y-1">
            <span className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] block">
              版本说明
            </span>
            <p className="text-xs text-[#475569] dark:text-[#94A3B8] whitespace-pre-wrap">
              {effectiveReleaseNotes}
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
                        {formatBytesText(bk.sizeBytes)}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {isConfirming ? (
                        <>
                          <button
                            type="button"
                            disabled={updating}
                            onClick={() => handleRollback(bk.id)}
                            className="h-7 px-2.5 rounded bg-[#DC2626] text-white text-xs font-medium whitespace-nowrap cursor-pointer disabled:opacity-50"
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
                          className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-medium flex items-center gap-1 whitespace-nowrap cursor-pointer disabled:opacity-50"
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
            更新源地址
          </div>

          <div className="flex items-center gap-2">
            <input
              type="text"
              value={checkUrl}
              onChange={(e) => setCheckUrl(e.target.value)}
              disabled={updating}
              placeholder="输入 version.json 清单地址或 GitHub 仓库地址"
              className="flex-1 h-9 px-3 rounded-md bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-mono-tabular focus:outline-none focus:border-[#2563EB] disabled:opacity-60"
            />
            <button
              type="button"
              disabled={savingConfig || updating}
              onClick={handleSaveConfig}
              className="h-9 px-3.5 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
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
            <span>启动时自动检查</span>
          </label>
        </div>
      </div>
    </Modal>
  );
}
