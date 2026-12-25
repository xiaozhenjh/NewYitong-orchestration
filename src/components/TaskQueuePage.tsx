import { useMemo, useState } from 'react';
import {
  ArrowLeft,
  Cpu,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import {
  DistributedTask,
  DistributedTaskStatus,
  PeerInfo,
} from '../types/program';
import { syncClient } from '../services/syncClient';

interface TaskQueuePageProps {
  tasks: DistributedTask[];
  peers: PeerInfo[];
  onBack: () => void;
  onOpenModelManager?: () => void;
  onShowToast?: (msg: string) => void;
}

type TaskFilter = 'all' | 'active' | 'pending' | 'completed' | 'failed';
type MobileTab = 'tasks' | 'nodes';

const MODEL_LABEL_MAP: Record<string, string> = {
  'qwen3-aligner-q4': 'Qwen3',
  'whisperx-wav2vec2-zh': 'WhisperX',
  'silero-vad-v5': 'Silero VAD',
  'wenet-ctc-zh': 'WeNet CTC',
  builtin: '内置引擎',
};

function getModeLabel(mode: string): string {
  if (mode === 'screen') return '大屏';
  if (mode === 'remote') return '遥控';
  return '导播';
}

function getTaskTypeLabel(type: DistributedTask['type']): string {
  if (type === 'transcode_compat') return '格式转换';
  return '原唱打轴';
}

function getTransportLabel(transport: DistributedTask['transport']): string {
  if (transport === 'webrtc') return 'P2P';
  if (transport === 'server_relay') return '中继';
  return '本机';
}

function getStatusLabel(status: DistributedTaskStatus): string {
  if (status === 'pending') return '排队中';
  if (status === 'transferring') return '传输中';
  if (status === 'running') return '执行中';
  if (status === 'completed') return '已完成';
  if (status === 'canceled') return '已取消';
  return '异常';
}

function getStatusTextColor(status: DistributedTaskStatus): string {
  if (status === 'completed') return 'text-[#16A34A]';
  if (status === 'failed') return 'text-[#DC2626]';
  if (status === 'running' || status === 'transferring') return 'text-[#2563EB]';
  return 'text-[#64748B] dark:text-[#94A3B8]';
}

function getProgressBarColor(status: DistributedTaskStatus): string {
  if (status === 'completed') return 'bg-[#16A34A]';
  if (status === 'failed') return 'bg-[#DC2626]';
  if (status === 'canceled') return 'bg-[#64748B]';
  return 'bg-[#2563EB]';
}

function formatNodeName(
  nodeId: string | null | undefined,
  peers: PeerInfo[],
  myId: string
): string {
  if (!nodeId) return '待分配';
  if (nodeId === myId) return '本机';
  const peer = peers.find((p) => p.clientId === nodeId);
  if (peer) return peer.capabilities?.label || peer.label || getModeLabel(peer.mode);
  return nodeId.slice(0, 6);
}

export function TaskQueuePage({
  tasks,
  peers,
  onBack,
  onOpenModelManager,
  onShowToast,
}: TaskQueuePageProps) {
  const [filter, setFilter] = useState<TaskFilter>('all');
  const [mobileTab, setMobileTab] = useState<MobileTab>('tasks');
  const myId = syncClient.getClientId();

  const counts = useMemo(() => {
    let active = 0;
    let pending = 0;
    let completed = 0;
    let failed = 0;
    for (const t of tasks) {
      if (t.status === 'running' || t.status === 'transferring') active += 1;
      else if (t.status === 'pending') pending += 1;
      else if (t.status === 'completed') completed += 1;
      else if (t.status === 'failed' || t.status === 'canceled') failed += 1;
    }
    return { total: tasks.length, active, pending, completed, failed };
  }, [tasks]);

  const filteredTasks = useMemo(() => {
    if (filter === 'all') return tasks;
    if (filter === 'active') {
      return tasks.filter((t) => t.status === 'running' || t.status === 'transferring');
    }
    if (filter === 'pending') return tasks.filter((t) => t.status === 'pending');
    if (filter === 'completed') return tasks.filter((t) => t.status === 'completed');
    return tasks.filter((t) => t.status === 'failed' || t.status === 'canceled');
  }, [tasks, filter]);

  const filterOptions: Array<{ id: TaskFilter; label: string; count: number }> = [
    { id: 'all', label: '全部', count: counts.total },
    { id: 'active', label: '进行中', count: counts.active },
    { id: 'pending', label: '排队中', count: counts.pending },
    { id: 'completed', label: '已完成', count: counts.completed },
    { id: 'failed', label: '异常', count: counts.failed },
  ];

  const handleClearHistory = () => {
    syncClient.clearTaskHistory();
    onShowToast?.('已清理历史任务');
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden bg-[#F8FAFC] dark:bg-[#111418]">
      {/* Top Action Bar */}
      <div className="h-12 px-3 sm:px-5 bg-[#FFFFFF] dark:bg-[#181C22] border-b border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer hover:border-[#2563EB]"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>返回</span>
          </button>
          <h1 className="text-sm font-semibold text-[#0F172A] dark:text-[#F3F4F6] whitespace-nowrap">
            后台任务
          </h1>
          <span className="hidden sm:inline text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] whitespace-nowrap">
            {counts.active} 进行 · {peers.length} 节点
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {onOpenModelManager && (
            <button
              type="button"
              onClick={onOpenModelManager}
              className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer hover:border-[#2563EB]"
            >
              <Cpu className="w-3.5 h-3.5" />
              <span>模型管理</span>
            </button>
          )}
          <button
            type="button"
            disabled={counts.completed + counts.failed === 0}
            onClick={handleClearHistory}
            className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] disabled:opacity-40 text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer hover:border-[#DC2626] hover:text-[#DC2626]"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>清理历史</span>
          </button>
        </div>
      </div>

      {/* Mobile Segmented Tab Bar */}
      <div className="lg:hidden grid grid-cols-2 border-b border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#181C22] shrink-0">
        <button
          type="button"
          onClick={() => setMobileTab('tasks')}
          className={`h-10 text-xs font-medium border-b-2 whitespace-nowrap cursor-pointer ${
            mobileTab === 'tasks'
              ? 'border-[#2563EB] text-[#2563EB]'
              : 'border-transparent text-[#64748B] dark:text-[#94A3B8]'
          }`}
        >
          任务队列 ({counts.total})
        </button>
        <button
          type="button"
          onClick={() => setMobileTab('nodes')}
          className={`h-10 text-xs font-medium border-b-2 whitespace-nowrap cursor-pointer ${
            mobileTab === 'nodes'
              ? 'border-[#2563EB] text-[#2563EB]'
              : 'border-transparent text-[#64748B] dark:text-[#94A3B8]'
          }`}
        >
          计算节点 ({peers.length})
        </button>
      </div>

      {/* Main Content */}
      <div className="flex-1 min-h-0 overflow-hidden grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_360px]">
        {/* Left: Task Queue */}
        <section
          className={`${
            mobileTab === 'tasks' ? 'flex' : 'hidden lg:flex'
          } flex-col min-h-0 overflow-hidden lg:border-r border-[#E2E8F0] dark:border-[#2D3542]`}
        >
          {/* Filter Bar */}
          <div className="px-3 sm:px-5 py-2.5 bg-[#FFFFFF] dark:bg-[#181C22] border-b border-[#E2E8F0] dark:border-[#2D3542] flex items-center gap-1.5 overflow-x-auto shrink-0">
            {filterOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setFilter(opt.id)}
                className={`h-7 px-2.5 rounded border text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  filter === opt.id
                    ? 'border-[#2563EB] bg-[#2563EB] text-white'
                    : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-[#0F172A] dark:text-[#F3F4F6] hover:border-[#2563EB]'
                }`}
              >
                {opt.label}
                <span className="ml-1 font-mono-tabular opacity-80">{opt.count}</span>
              </button>
            ))}
          </div>

          {/* Task Rows */}
          <div className="flex-1 overflow-y-auto p-3 sm:p-5">
            {filteredTasks.length === 0 ? (
              <div className="h-full min-h-[220px] flex flex-col items-center justify-center gap-3 text-center">
                <p className="text-sm text-[#64748B] dark:text-[#94A3B8]">暂无任务</p>
                {filter !== 'all' && (
                  <button
                    type="button"
                    onClick={() => setFilter('all')}
                    className="h-8 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#181C22] text-xs font-medium whitespace-nowrap cursor-pointer"
                  >
                    查看全部
                  </button>
                )}
              </div>
            ) : (
              <div className="bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] rounded-md divide-y divide-[#E2E8F0] dark:divide-[#2D3542]">
                {filteredTasks.map((task) => {
                  const canCancel =
                    task.status === 'pending' ||
                    task.status === 'transferring' ||
                    task.status === 'running';
                  const canRetry = task.status === 'failed' || task.status === 'canceled';
                  const pct = Math.max(0, Math.min(100, Math.round(task.progress || 0)));
                  const initiator = formatNodeName(task.initiatorClientId, peers, myId);
                  const assignee = formatNodeName(task.assignedNodeId, peers, myId);

                  return (
                    <div key={task.id} className="p-3 sm:p-4 space-y-2.5">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 space-y-1">
                          <div className="text-sm font-medium text-[#0F172A] dark:text-[#F3F4F6] truncate">
                            {task.title}
                          </div>
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#64748B] dark:text-[#94A3B8]">
                            <span>{getTaskTypeLabel(task.type)}</span>
                            <span aria-hidden="true">·</span>
                            <span>
                              {initiator} → {assignee}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{getTransportLabel(task.transport)}</span>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <span
                            className={`text-xs font-medium whitespace-nowrap ${getStatusTextColor(task.status)}`}
                          >
                            {getStatusLabel(task.status)}
                          </span>
                          <span className="text-xs font-mono-tabular text-[#0F172A] dark:text-[#F3F4F6] w-9 text-right">
                            {pct}%
                          </span>
                          {canCancel && (
                            <button
                              type="button"
                              onClick={() => syncClient.cancelTask(task.id)}
                              className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] hover:border-[#DC2626] hover:text-[#DC2626] text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              <X className="w-3 h-3" />
                              <span>取消</span>
                            </button>
                          )}
                          {canRetry && (
                            <button
                              type="button"
                              onClick={() => syncClient.retryTask(task.id)}
                              className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] hover:border-[#2563EB] hover:text-[#2563EB] text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              <RotateCcw className="w-3 h-3" />
                              <span>重试</span>
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="h-1.5 w-full rounded bg-[#E2E8F0] dark:bg-[#222832] overflow-hidden">
                        <div
                          className={`h-full transition-all duration-150 ${getProgressBarColor(task.status)}`}
                          style={{ width: `${task.status === 'completed' ? 100 : Math.max(pct, canCancel ? 2 : 0)}%` }}
                        />
                      </div>

                      {(task.error || task.stageMessage) && (
                        <div
                          className={`text-xs truncate ${
                            task.error
                              ? 'text-[#DC2626]'
                              : 'text-[#64748B] dark:text-[#94A3B8]'
                          }`}
                        >
                          {task.error || task.stageMessage}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* Right: Compute Nodes */}
        <aside
          className={`${
            mobileTab === 'nodes' ? 'flex' : 'hidden lg:flex'
          } flex-col min-h-0 overflow-hidden bg-[#FFFFFF] dark:bg-[#181C22]`}
        >
          <div className="px-4 py-3 border-b border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-between gap-2 shrink-0">
            <h2 className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8] whitespace-nowrap">
              计算节点
            </h2>
            <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
              {peers.length}
            </span>
          </div>

          <div className="flex-1 overflow-y-auto p-3 sm:p-4 space-y-2.5">
            {peers.length === 0 ? (
              <div className="py-12 text-center text-xs text-[#64748B] dark:text-[#94A3B8]">
                暂无在线节点
              </div>
            ) : (
              peers.map((peer) => {
                const isSelf = peer.clientId === myId;
                const cap = peer.capabilities;
                const models = (cap?.modelsLoaded || []).filter(Boolean);
                const modelText =
                  models.length > 0
                    ? models.map((m) => MODEL_LABEL_MAP[m] || m).join(' · ')
                    : '内置引擎';
                const p2pState = syncClient.getP2pPeerStatus(peer.clientId);

                return (
                  <div
                    key={peer.clientId}
                    className="p-3 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#111418] space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-sm font-medium text-[#0F172A] dark:text-[#F3F4F6] truncate">
                        {cap?.label || peer.label || getModeLabel(peer.mode)}
                        {isSelf ? ' · 本机' : ''}
                      </div>
                      <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] shrink-0">
                        {getModeLabel(peer.mode)}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
                      <div className="text-[#64748B] dark:text-[#94A3B8]">对齐模型</div>
                      <div className="text-right text-[#0F172A] dark:text-[#F3F4F6] truncate">
                        {modelText}
                      </div>

                      <div className="text-[#64748B] dark:text-[#94A3B8]">格式转换</div>
                      <div className="text-right text-[#0F172A] dark:text-[#F3F4F6]">
                        {cap?.canTranscode ? '支持' : '不支持'}
                      </div>

                      <div className="text-[#64748B] dark:text-[#94A3B8]">传输通道</div>
                      <div className="text-right text-[#0F172A] dark:text-[#F3F4F6]">
                        {isSelf ? '本机' : p2pState === 'connected' ? 'P2P' : '中继'}
                      </div>

                      <div className="text-[#64748B] dark:text-[#94A3B8]">运行任务</div>
                      <div className="text-right font-mono-tabular text-[#0F172A] dark:text-[#F3F4F6]">
                        {cap?.activeTasks ?? 0}
                      </div>
                    </div>

                    {isSelf && onOpenModelManager && (
                      <div className="pt-1">
                        <button
                          type="button"
                          onClick={onOpenModelManager}
                          className="w-full h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#181C22] hover:border-[#2563EB] text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] whitespace-nowrap cursor-pointer"
                        >
                          管理模型
                        </button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
