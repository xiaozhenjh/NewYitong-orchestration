import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Circle,
  Download,
  Monitor,
  Play,
  Smartphone,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import {
  PeerInfo,
  RecordingFormat,
  RecordingSession,
  formatTimecode,
} from '../types/program';
import { LocalRecorderSnapshot, screenRecorder } from '../services/screenRecorder';
import { syncClient } from '../services/syncClient';

interface RecordingsPageProps {
  peers: PeerInfo[];
  recordings: RecordingSession[];
  onBack: () => void;
  onShowToast: (msg: string) => void;
}

const LOCAL_TARGET_ID = '__local__';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDateTime(iso: string): string {
  try {
    const d = new Date(iso);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } catch {
    return iso;
  }
}

function getStatusLabel(status: RecordingSession['status']): string {
  switch (status) {
    case 'awaiting_consent':
      return '待确认';
    case 'recording':
      return '录制中';
    case 'uploading':
      return '上传中';
    case 'processing':
      return '导出中';
    case 'ready':
      return '可导出';
    case 'rejected':
      return '已取消';
    case 'failed':
      return '失败';
  }
}

export function RecordingsPage({
  peers,
  recordings,
  onBack,
  onShowToast,
}: RecordingsPageProps) {
  const [selectedTargetId, setSelectedTargetId] = useState<string>(LOCAL_TARGET_ID);
  const [format, setFormat] = useState<RecordingFormat>('mp4');
  const [qualityPreset, setQualityPreset] = useState<'standard' | 'high' | 'ultra'>('high');
  const [includeAudio, setIncludeAudio] = useState(true);
  const [localSnap, setLocalSnap] = useState<LocalRecorderSnapshot>(() =>
    screenRecorder.getSnapshot()
  );
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [starting, setStarting] = useState(false);

  const remoteTargets = useMemo(
    () => peers.filter((p) => p.mode === 'screen' || p.mode === 'remote'),
    [peers]
  );

  // Pick first connected big screen or remote automatically if available on mount
  useEffect(() => {
    void syncClient.fetchRecordings();
    const unsubLocal = screenRecorder.subscribe(setLocalSnap);
    const unsubErr = syncClient.subscribeRecordingError((err) => onShowToast(err));
    return () => {
      unsubLocal();
      unsubErr();
    };
  }, [onShowToast]);

  useEffect(() => {
    if (
      selectedTargetId !== LOCAL_TARGET_ID &&
      !remoteTargets.some((t) => t.clientId === selectedTargetId)
    ) {
      const preferred =
        remoteTargets.find((t) => t.mode === 'screen') || remoteTargets[0] || null;
      setSelectedTargetId(preferred ? preferred.clientId : LOCAL_TARGET_ID);
    }
  }, [remoteTargets, selectedTargetId]);

  useEffect(() => {
    if (selectedTargetId === LOCAL_TARGET_ID && remoteTargets.length > 0 && !localSnap.isRecording) {
      const preferred =
        remoteTargets.find((t) => t.mode === 'screen') || remoteTargets[0];
      if (preferred) setSelectedTargetId(preferred.clientId);
    }
  }, []);

  const activeSessions = useMemo(
    () =>
      recordings.filter(
        (r) =>
          r.status === 'awaiting_consent' ||
          r.status === 'recording' ||
          r.status === 'uploading' ||
          r.status === 'processing'
      ),
    [recordings]
  );

  const finishedRecordings = useMemo(
    () =>
      recordings.filter(
        (r) => r.status === 'ready' || r.status === 'rejected' || r.status === 'failed'
      ),
    [recordings]
  );

  useEffect(() => {
    if (activeSessions.length === 0) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [activeSessions.length]);

  const previewRec =
    finishedRecordings.find((r) => r.id === previewId && r.status === 'ready') || null;

  const selectedActiveSession = useMemo(() => {
    if (selectedTargetId === LOCAL_TARGET_ID) {
      return localSnap.activeSession;
    }
    return (
      activeSessions.find((s) => s.targetClientId === selectedTargetId) || null
    );
  }, [selectedTargetId, activeSessions, localSnap.activeSession]);

  const resolveQuality = (): { fps: 30 | 60; bitrateMbps: 2.5 | 6 | 10 } => {
    if (qualityPreset === 'standard') return { fps: 30, bitrateMbps: 2.5 };
    if (qualityPreset === 'ultra') return { fps: 60, bitrateMbps: 10 };
    return { fps: 30, bitrateMbps: 6 };
  };

  const handleStart = async () => {
    const { fps, bitrateMbps } = resolveQuality();
    if (selectedTargetId === LOCAL_TARGET_ID) {
      setStarting(true);
      const res = await screenRecorder.startLocalRecording({
        targetLabel: '本机窗口',
        format,
        fps,
        bitrateMbps,
        includeAudio,
      });
      setStarting(false);
      if (!res.ok) {
        onShowToast(res.error || '无法开始录制');
      } else {
        onShowToast('已开始录制');
      }
      return;
    }

    const ok = syncClient.requestRecording({
      targetClientId: selectedTargetId,
      format,
      fps,
      bitrateMbps,
      includeAudio,
    });
    if (!ok) {
      onShowToast('未连接到服务端');
    } else {
      const target = remoteTargets.find((t) => t.clientId === selectedTargetId);
      onShowToast(
        target?.recordingArmed ? '已开始录制目标画面' : '已向目标终端发送录制请求'
      );
    }
  };

  const handleStopSession = (session: RecordingSession) => {
    if (localSnap.activeSession?.id === session.id) {
      screenRecorder.stopCurrentRecording();
      onShowToast('正在保存录制视频');
      return;
    }
    syncClient.stopRecording(session.id);
    onShowToast(
      session.status === 'awaiting_consent' ? '已取消录制请求' : '正在停止并导出视频'
    );
  };

  const getElapsedSec = (rec: RecordingSession): number => {
    if (localSnap.activeSession?.id === rec.id) {
      return localSnap.elapsedSec;
    }
    if (rec.status === 'recording' && rec.recordingStartedAt) {
      const t = Date.parse(rec.recordingStartedAt);
      if (Number.isFinite(t)) {
        return Math.max(rec.durationSec, (nowMs - t) / 1000);
      }
    }
    return rec.durationSec;
  };

  const handleDownload = (rec: RecordingSession) => {
    const url = syncClient.getRecordingFileUrl(rec.id, true);
    const a = document.createElement('a');
    a.href = url;
    a.download = rec.fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const handleDelete = async (id: string) => {
    const ok = await syncClient.deleteRecording(id);
    setConfirmDeleteId(null);
    if (previewId === id) setPreviewId(null);
    onShowToast(ok ? '已删除录制文件' : '删除失败');
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden bg-[#F1F5F9] dark:bg-[#111418]">
      {/* Page Header */}
      <div className="h-12 px-4 bg-[#FFFFFF] dark:bg-[#181C22] border-b border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>返回</span>
          </button>
          <h1 className="text-sm font-semibold text-[#0F172A] dark:text-[#F3F4F6] truncate">
            屏幕录制
          </h1>
        </div>
        {activeSessions.length > 0 && (
          <span className="text-xs font-mono-tabular font-medium text-[#DC2626] whitespace-nowrap shrink-0">
            录制中 {activeSessions.length}
          </span>
        )}
      </div>

      {/* Main Content */}
      <div className="flex-1 min-h-0 overflow-y-auto p-4 lg:p-6">
        <div className="max-w-6xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Left: New Recording Controls */}
          <section className="lg:col-span-5 bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] rounded-lg p-4 space-y-4">
            <h2 className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
              录制目标
            </h2>

            <div className="space-y-2">
              {remoteTargets.map((peer) => {
                const selected = selectedTargetId === peer.clientId;
                const isRec = activeSessions.some((s) => s.targetClientId === peer.clientId);
                return (
                  <button
                    key={peer.clientId}
                    type="button"
                    onClick={() => setSelectedTargetId(peer.clientId)}
                    className={`w-full h-11 px-3 rounded-md border flex items-center justify-between gap-2 text-left cursor-pointer ${
                      selected
                        ? 'border-[#2563EB] bg-[#EFF6FF] dark:bg-[#1E293B]'
                        : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#111418] hover:border-[#94A3B8]'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      {peer.mode === 'screen' ? (
                        <Monitor className="w-4 h-4 shrink-0 text-[#2563EB]" />
                      ) : (
                        <Smartphone className="w-4 h-4 shrink-0 text-[#2563EB]" />
                      )}
                      <span className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] truncate">
                        {peer.label}
                      </span>
                    </span>
                    <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] whitespace-nowrap shrink-0">
                      {isRec
                        ? '录制中'
                        : peer.recordingArmed
                          ? '已就绪'
                          : peer.mode === 'screen'
                            ? '大屏幕'
                            : '遥控器'}
                    </span>
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => setSelectedTargetId(LOCAL_TARGET_ID)}
                className={`w-full h-11 px-3 rounded-md border flex items-center justify-between gap-2 text-left cursor-pointer ${
                  selectedTargetId === LOCAL_TARGET_ID
                    ? 'border-[#2563EB] bg-[#EFF6FF] dark:bg-[#1E293B]'
                    : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#111418] hover:border-[#94A3B8]'
                }`}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <Monitor className="w-4 h-4 shrink-0 text-[#64748B]" />
                  <span className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] truncate">
                    本机窗口
                  </span>
                </span>
                <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] whitespace-nowrap shrink-0">
                  本机采集
                </span>
              </button>
            </div>

            <div className="border-t border-[#E2E8F0] dark:border-[#2D3542] pt-4 space-y-3">
              <div>
                <label className="block text-xs text-[#475569] dark:text-[#94A3B8] mb-1.5">
                  导出格式
                </label>
                <div className="grid grid-cols-2 gap-1 p-1 rounded bg-[#F1F5F9] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542]">
                  {(['mp4', 'webm'] as const).map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      onClick={() => setFormat(fmt)}
                      className={`h-8 rounded text-xs font-medium uppercase whitespace-nowrap cursor-pointer ${
                        format === fmt
                          ? 'bg-[#2563EB] text-white'
                          : 'text-[#475569] dark:text-[#94A3B8]'
                      }`}
                    >
                      {fmt}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs text-[#475569] dark:text-[#94A3B8] mb-1.5">
                  画质帧率
                </label>
                <div className="grid grid-cols-3 gap-1 p-1 rounded bg-[#F1F5F9] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542]">
                  {(
                    [
                      { id: 'standard', label: '标清30' },
                      { id: 'high', label: '高清30' },
                      { id: 'ultra', label: '超清60' },
                    ] as const
                  ).map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => setQualityPreset(preset.id)}
                      className={`h-8 rounded text-xs font-medium whitespace-nowrap cursor-pointer ${
                        qualityPreset === preset.id
                          ? 'bg-[#2563EB] text-white'
                          : 'text-[#475569] dark:text-[#94A3B8]'
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              <label className="flex items-center justify-between gap-2 pt-1 cursor-pointer">
                <span className="text-xs text-[#0F172A] dark:text-[#F3F4F6]">
                  录制声音
                </span>
                <input
                  type="checkbox"
                  checked={includeAudio}
                  onChange={(e) => setIncludeAudio(e.target.checked)}
                  className="w-4 h-4 accent-[#2563EB]"
                />
              </label>
            </div>

            {selectedActiveSession ? (
              <button
                type="button"
                onClick={() => handleStopSession(selectedActiveSession)}
                className="w-full h-10 px-4 rounded-md bg-[#181C22] dark:bg-[#F3F4F6] text-white dark:text-[#0F172A] text-sm font-medium flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                <span>
                  {selectedActiveSession.status === 'awaiting_consent'
                    ? '取消请求'
                    : `停止录制 ${formatTimecode(getElapsedSec(selectedActiveSession))}`}
                </span>
              </button>
            ) : (
              <button
                type="button"
                disabled={starting}
                onClick={() => void handleStart()}
                className="w-full h-10 px-4 rounded-md bg-[#DC2626] hover:bg-[#B91C1C] disabled:opacity-40 text-white text-sm font-medium flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
              >
                <Circle className="w-3.5 h-3.5 fill-current" />
                <span>开始录制</span>
              </button>
            )}
          </section>

          {/* Right: Active Sessions + Preview + Saved Files */}
          <div className="lg:col-span-7 space-y-5">
            {activeSessions.length > 0 && (
              <section className="bg-[#FFFFFF] dark:bg-[#181C22] border border-[#DC2626] rounded-lg overflow-hidden">
                <div className="h-10 px-4 border-b border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#DC2626]">进行中</span>
                  <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                    {activeSessions.length}
                  </span>
                </div>
                <div className="divide-y divide-[#E2E8F0] dark:divide-[#2D3542]">
                  {activeSessions.map((rec) => (
                    <div
                      key={rec.id}
                      className="px-4 py-3 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] truncate">
                          {rec.targetLabel}
                        </div>
                        <div className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] mt-0.5">
                          {getStatusLabel(rec.status)} · {formatTimecode(getElapsedSec(rec))} ·{' '}
                          {formatBytes(
                            localSnap.activeSession?.id === rec.id
                              ? localSnap.uploadedBytes
                              : rec.sizeBytes
                          )}
                        </div>
                      </div>
                      {(rec.status === 'recording' || rec.status === 'awaiting_consent') && (
                        <button
                          type="button"
                          onClick={() => handleStopSession(rec)}
                          className="h-8 px-3 rounded bg-[#DC2626] hover:bg-[#B91C1C] text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <Square className="w-3 h-3 fill-current" />
                          <span>{rec.status === 'awaiting_consent' ? '取消' : '停止'}</span>
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            )}

            {previewRec && (
              <section className="bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] rounded-lg overflow-hidden">
                <div className="h-10 px-4 border-b border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-between gap-2">
                  <span className="text-xs font-medium truncate">{previewRec.fileName}</span>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleDownload(previewRec)}
                      className="h-7 px-2.5 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium flex items-center gap-1 whitespace-nowrap cursor-pointer"
                    >
                      <Download className="w-3 h-3" />
                      <span>导出视频</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setPreviewId(null)}
                      aria-label="关闭预览"
                      className="w-7 h-7 rounded flex items-center justify-center text-[#64748B] hover:bg-[#F1F5F9] dark:hover:bg-[#222832] cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
                <div className="bg-[#000000] aspect-video">
                  <video
                    key={previewRec.id}
                    src={syncClient.getRecordingFileUrl(previewRec.id, false)}
                    controls
                    autoPlay
                    className="w-full h-full object-contain"
                  />
                </div>
              </section>
            )}

            <section className="bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] rounded-lg overflow-hidden">
              <div className="h-10 px-4 border-b border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-between">
                <span className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
                  录制文件
                </span>
                <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                  {finishedRecordings.length}
                </span>
              </div>

              {finishedRecordings.length === 0 ? (
                <div className="py-12 text-center text-xs text-[#64748B] dark:text-[#94A3B8]">
                  暂无录制文件
                </div>
              ) : (
                <div className="divide-y divide-[#E2E8F0] dark:divide-[#2D3542]">
                  {finishedRecordings.map((rec) => {
                    const isReady = rec.status === 'ready';
                    const isConfirming = confirmDeleteId === rec.id;
                    return (
                      <div
                        key={rec.id}
                        className="px-4 py-3 flex flex-wrap items-center justify-between gap-3"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] truncate">
                            {isReady ? rec.fileName : rec.targetLabel}
                          </div>
                          <div className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] mt-0.5 truncate">
                            {isReady
                              ? `${rec.fileExt.toUpperCase()} · ${formatTimecode(rec.durationSec)} · ${formatBytes(rec.sizeBytes)} · ${formatDateTime(rec.startedAt)}`
                              : `${getStatusLabel(rec.status)}${rec.error ? ` · ${rec.error}` : ''} · ${formatDateTime(rec.startedAt)}`}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {isReady && (
                            <>
                              <button
                                type="button"
                                onClick={() => setPreviewId(rec.id)}
                                className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium flex items-center gap-1 whitespace-nowrap cursor-pointer"
                              >
                                <Play className="w-3 h-3" />
                                <span>预览</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDownload(rec)}
                                className="h-8 px-2.5 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium flex items-center gap-1 whitespace-nowrap cursor-pointer"
                              >
                                <Download className="w-3 h-3" />
                                <span>导出</span>
                              </button>
                            </>
                          )}
                          {isConfirming ? (
                            <button
                              type="button"
                              onClick={() => void handleDelete(rec.id)}
                              className="h-8 px-2.5 rounded bg-[#DC2626] text-white text-xs font-medium whitespace-nowrap cursor-pointer"
                            >
                              确认删除
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(rec.id)}
                              aria-label="删除"
                              className="w-8 h-8 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-[#64748B] hover:text-[#DC2626] flex items-center justify-center cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
