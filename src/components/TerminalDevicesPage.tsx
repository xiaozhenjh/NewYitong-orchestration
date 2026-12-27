import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Camera,
  Check,
  Edit3,
  Eye,
  HardDriveDownload,
  Mic,
  Monitor,
  Plus,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Speaker,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  AppMode,
  InputSource,
  PeerInfo,
  ScreenAudioRoute,
  ScreenRuntimeReport,
  TerminalDeviceInfo,
  UnifiedAudioTarget,
  createDefaultCropConfig,
  createId,
} from '../types/program';
import { requestLocalMediaPermissions } from '../services/deviceRegistry';
import { addInputSource } from '../services/inputSourceStore';
import { sharedLyricFollowEngine } from '../services/lyricFollowEngine';
import { syncClient } from '../services/syncClient';

interface TerminalDevicesPageProps {
  peers: PeerInfo[];
  hasActiveProgram: boolean;
  onBack: () => void;
  onAddSourceAsLayer?: (source: InputSource) => void;
  onShowToast: (msg: string) => void;
}

function getModeText(mode: AppMode): string {
  if (mode === 'screen') return '大屏';
  if (mode === 'remote') return '遥控';
  return '导播';
}

function getModeIcon(mode: AppMode) {
  if (mode === 'screen') return <Monitor className="w-4 h-4 text-[#2563EB] shrink-0" />;
  if (mode === 'remote') return <Smartphone className="w-4 h-4 text-[#16A34A] shrink-0" />;
  return <SlidersHorizontal className="w-4 h-4 text-[#475569] dark:text-[#94A3B8] shrink-0" />;
}

export function TerminalDevicesPage({
  peers,
  hasActiveProgram,
  onBack,
  onAddSourceAsLayer,
  onShowToast,
}: TerminalDevicesPageProps) {
  const selfId = syncClient.getClientId();
  const [selectedClientId, setSelectedClientId] = useState<string>(() => {
    const firstScreen = peers.find((p) => p.mode === 'screen');
    return firstScreen?.clientId || selfId || peers[0]?.clientId || '';
  });
  const [mobileShowDetail, setMobileShowDetail] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [, setP2pTick] = useState(0);

  const [screenReports, setScreenReports] = useState<Record<string, ScreenRuntimeReport>>(() =>
    syncClient.getScreenReports()
  );
  const [audioRoutes, setAudioRoutes] = useState<Record<string, ScreenAudioRoute>>(() =>
    syncClient.getScreenAudioRoutes()
  );
  const [followMicTarget, setFollowMicTarget] = useState<UnifiedAudioTarget | null>(() =>
    sharedLyricFollowEngine.getFollowMicTarget()
  );

  useEffect(() => {
    const unsubRep = syncClient.subscribeScreenReports(setScreenReports);
    const unsubRoute = syncClient.subscribeScreenAudioRoutes(setAudioRoutes);
    const unsubP2p = syncClient.subscribeP2pChange(() => setP2pTick((v) => v + 1));
    const unsubMic = sharedLyricFollowEngine.subscribeFollowMicState((info) => {
      setFollowMicTarget(info.target);
    });
    return () => {
      unsubRep();
      unsubRoute();
      unsubP2p();
      unsubMic();
    };
  }, []);

  const orderedPeers = useMemo(() => {
    const list = peers.slice();
    const order = (p: PeerInfo) => {
      if (p.mode === 'screen') return 0;
      if (p.clientId === selfId) return 1;
      if (p.mode === 'director') return 2;
      return 3;
    };
    list.sort((a, b) => order(a) - order(b));
    return list;
  }, [peers, selfId]);

  const screenPeers = useMemo(
    () => orderedPeers.filter((p) => p.mode === 'screen'),
    [orderedPeers]
  );

  useEffect(() => {
    if (!orderedPeers.some((p) => p.clientId === selectedClientId)) {
      const next = orderedPeers[0]?.clientId || '';
      setSelectedClientId(next);
    }
  }, [orderedPeers, selectedClientId]);

  const selectedPeer = orderedPeers.find((p) => p.clientId === selectedClientId) || null;
  const isSelf = selectedPeer?.clientId === selfId;
  const selectedSnapshot = selectedPeer?.deviceSnapshot;
  const selectedReport = selectedPeer ? screenReports[selectedPeer.clientId] : undefined;
  const selectedRoute = selectedPeer ? audioRoutes[selectedPeer.clientId] : undefined;

  const videoInputs = (selectedSnapshot?.devices || []).filter((d) => d.kind === 'videoinput');
  const audioInputs = (selectedSnapshot?.devices || []).filter((d) => d.kind === 'audioinput');
  const audioOutputs = (selectedSnapshot?.devices || []).filter((d) => d.kind === 'audiooutput');

  const handleRefreshAll = async () => {
    setRefreshing(true);
    try {
      await syncClient.publishLocalDevices();
      onShowToast('已刷新全端设备列表');
    } finally {
      setRefreshing(false);
    }
  };

  const handleStartRename = () => {
    if (!selectedPeer) return;
    setNameDraft(selectedPeer.label);
    setEditingName(true);
  };

  const handleSaveRename = () => {
    if (!selectedPeer) return;
    const clean = nameDraft.trim();
    if (!clean) {
      setEditingName(false);
      return;
    }
    syncClient.renameNode(selectedPeer.clientId, clean);
    setEditingName(false);
    onShowToast(`已重命名为 ${clean}`);
  };

  const handleIdentify = (peer: PeerInfo) => {
    const idx = Math.max(1, screenPeers.findIndex((p) => p.clientId === peer.clientId) + 1);
    syncClient.identifyScreen(peer.clientId, peer.label, idx);
    onShowToast(`已向 ${peer.label} 发送识别提示`);
  };

  const handleProbePermissions = async (peer: PeerInfo) => {
    if (peer.clientId === selfId) {
      const res = await requestLocalMediaPermissions('both');
      await syncClient.publishLocalDevices();
      onShowToast(res.ok ? '已获取本机采集权限' : `授权失败: ${res.error || '未允许'}`);
    } else {
      syncClient.probeRemoteDevices(peer.clientId, 'both');
      onShowToast(`已向 ${peer.label} 发送授权请求`);
    }
  };

  const buildInputSourceFromDevice = (peer: PeerInfo, dev: TerminalDeviceInfo): InputSource => ({
    id: createId('src'),
    name: `${peer.label} · ${dev.label}`,
    type: 'device',
    deviceId: dev.deviceId,
    deviceLabel: dev.label,
    deviceKind: dev.kind === 'audioinput' ? 'audioinput' : 'videoinput',
    ownerClientId: peer.clientId,
    ownerLabel: peer.label,
    volume: 85,
    muted: false,
    crop: createDefaultCropConfig(),
    createdAt: new Date().toISOString(),
  });

  const handleAddToPool = (peer: PeerInfo, dev: TerminalDeviceInfo) => {
    const src = buildInputSourceFromDevice(peer, dev);
    addInputSource(src);
    onShowToast(`已加入输入源: ${src.name}`);
  };

  const handleAddToStage = (peer: PeerInfo, dev: TerminalDeviceInfo) => {
    if (!onAddSourceAsLayer) return;
    const src = buildInputSourceFromDevice(peer, dev);
    addInputSource(src);
    onAddSourceAsLayer(src);
    onShowToast(`已置入舞台: ${src.name}`);
  };

  const handleSetFollowMic = (peer: PeerInfo, dev: TerminalDeviceInfo) => {
    sharedLyricFollowEngine.setFollowMicTarget({
      ownerClientId: peer.clientId,
      ownerLabel: peer.label,
      deviceId: dev.deviceId,
      deviceLabel: dev.label,
    });
    onShowToast(`已设为打轴拾音: ${peer.label} · ${dev.label}`);
  };

  const handleSoloScreenAudio = (targetScreenId: string) => {
    for (const sp of screenPeers) {
      syncClient.setScreenAudioRoute(sp.clientId, {
        muted: sp.clientId !== targetScreenId,
      });
    }
    onShowToast('已开启单屏独奏出声');
  };

  const handleTriggerPrecache = (targetId?: string) => {
    syncClient.triggerScreenPrecache(targetId);
    onShowToast(targetId ? '已推送缓存同步指令' : '已向全部大屏发送预缓存指令');
  };

  const selectedScreenIdx = selectedPeer
    ? Math.max(0, screenPeers.findIndex((p) => p.clientId === selectedPeer.clientId))
    : -1;

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden bg-[#F1F5F9] dark:bg-[#111418]">
      {/* Page Header */}
      <div className="h-12 px-4 bg-[#FFFFFF] dark:bg-[#181C22] border-b border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => {
              if (mobileShowDetail) {
                setMobileShowDetail(false);
              } else {
                onBack();
              }
            }}
            className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
            <span>{mobileShowDetail ? '返回列表' : '返回'}</span>
          </button>
          <h1 className="text-sm font-semibold text-[#0F172A] dark:text-[#F3F4F6] truncate">
            终端设备
          </h1>
          <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] whitespace-nowrap shrink-0">
            在线 {orderedPeers.length}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void handleRefreshAll()}
            className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${refreshing ? 'animate-spin' : ''}`} />
            <span>刷新</span>
          </button>
          <button
            type="button"
            disabled={screenPeers.length === 0}
            onClick={() => handleTriggerPrecache()}
            className="h-8 px-3 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <HardDriveDownload className="w-3.5 h-3.5 shrink-0" />
            <span>同步缓存</span>
          </button>
        </div>
      </div>

      {/* Main Split Workspace */}
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[320px_1fr] overflow-hidden">
        {/* Left: Online Terminals List */}
        <aside
          className={`min-h-0 overflow-y-auto border-r border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#181C22] ${
            mobileShowDetail ? 'hidden lg:block' : 'block'
          }`}
        >
          <div className="divide-y divide-[#E2E8F0] dark:divide-[#2D3542]">
            {orderedPeers.map((peer) => {
              const peerIsSelf = peer.clientId === selfId;
              const selected = peer.clientId === selectedClientId;
              const p2pState = syncClient.getP2pPeerStatus(peer.clientId);
              const report = screenReports[peer.clientId];
              const route = audioRoutes[peer.clientId];
              const vCount = (peer.deviceSnapshot?.devices || []).filter(
                (d) => d.kind === 'videoinput'
              ).length;
              const aCount = (peer.deviceSnapshot?.devices || []).filter(
                (d) => d.kind === 'audioinput'
              ).length;

              return (
                <button
                  key={peer.clientId}
                  type="button"
                  onClick={() => {
                    setSelectedClientId(peer.clientId);
                    setEditingName(false);
                    setMobileShowDetail(true);
                  }}
                  className={`w-full px-4 py-3 text-left flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                    selected
                      ? 'bg-[#EFF6FF] dark:bg-[#1E293B]'
                      : 'hover:bg-[#F8FAFC] dark:hover:bg-[#222832]'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-8 h-8 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#111418] flex items-center justify-center shrink-0">
                      {getModeIcon(peer.mode)}
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#0F172A] dark:text-[#F3F4F6] truncate">
                        {peer.label}
                      </div>
                      <div className="text-[11px] font-mono-tabular text-[#64748B] dark:text-[#94A3B8] truncate">
                        {getModeText(peer.mode)} · {peerIsSelf ? '本机' : p2pState === 'connected' ? '直连' : p2pState === 'connecting' ? '握手' : '中继'} · 视{vCount}/音{aCount}
                      </div>
                    </div>
                  </div>

                  {peer.mode === 'screen' && (
                    <div className="text-right shrink-0">
                      <div className="text-[11px] font-mono-tabular text-[#0F172A] dark:text-[#F3F4F6]">
                        {report ? `${report.preloadProgress}%` : '--'}
                      </div>
                      <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                        {route?.muted ? '静音' : '出声'}
                      </div>
                    </div>
                  )}
                </button>
              );
            })}

            {orderedPeers.length === 0 && (
              <div className="p-8 text-center text-xs text-[#64748B] dark:text-[#94A3B8]">
                暂无在线终端
              </div>
            )}
          </div>
        </aside>

        {/* Right: Selected Terminal Detail */}
        <main
          className={`min-h-0 overflow-y-auto p-4 lg:p-6 space-y-5 ${
            mobileShowDetail ? 'block' : 'hidden lg:block'
          }`}
        >
          {!selectedPeer ? (
            <div className="h-64 rounded-lg border border-dashed border-[#CBD5E1] dark:border-[#334155] flex items-center justify-center text-xs text-[#64748B] dark:text-[#94A3B8]">
              请选择左侧终端
            </div>
          ) : (
            <>
              {/* Terminal Identity & Primary Actions */}
              <section className="p-4 rounded-lg bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#111418] flex items-center justify-center shrink-0">
                    {getModeIcon(selectedPeer.mode)}
                  </div>
                  <div className="min-w-0 flex-1">
                    {editingName ? (
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={nameDraft}
                          autoFocus
                          maxLength={48}
                          onChange={(e) => setNameDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') handleSaveRename();
                            if (e.key === 'Escape') setEditingName(false);
                          }}
                          className="h-8 px-2.5 rounded border border-[#2563EB] bg-[#F8FAFC] dark:bg-[#111418] text-xs font-semibold min-w-0 flex-1 max-w-[220px] focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={handleSaveRename}
                          className="h-8 px-2.5 rounded bg-[#2563EB] text-white text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>保存</span>
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2 min-w-0">
                        <h2 className="text-sm font-semibold text-[#0F172A] dark:text-[#F3F4F6] truncate">
                          {selectedPeer.label}
                        </h2>
                        <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] shrink-0">
                          {getModeText(selectedPeer.mode)} · {selectedPeer.clientId.slice(0, 8)}
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex items-center flex-wrap gap-2 shrink-0">
                  {!editingName && (
                    <button
                      type="button"
                      onClick={handleStartRename}
                      className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>改名</span>
                    </button>
                  )}
                  {selectedPeer.mode === 'screen' && (
                    <button
                      type="button"
                      onClick={() => handleIdentify(selectedPeer)}
                      className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>识别屏幕</span>
                    </button>
                  )}
                  {!isSelf && (
                    <button
                      type="button"
                      onClick={() => {
                        void syncClient.connectP2pPeer(selectedPeer.clientId);
                        onShowToast('已发起直连协商');
                      }}
                      className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      发起直连
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleProbePermissions(selectedPeer)}
                    className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>{isSelf ? '获取权限' : '请求授权'}</span>
                  </button>
                </div>
              </section>

              {/* Screen Audio Routing & Cache Progress */}
              {selectedPeer.mode === 'screen' && (
                <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="p-4 rounded-lg bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-xs font-semibold text-[#0F172A] dark:text-[#F3F4F6]">
                        音频路由
                      </h3>
                      <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                        {selectedRoute?.muted ? '已静音' : '出声中'}
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          syncClient.setScreenAudioRoute(selectedPeer.clientId, {
                            muted: !(selectedRoute?.muted ?? false),
                          })
                        }
                        className={`h-8 px-3 rounded text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                          selectedRoute?.muted
                            ? 'border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-[#0F172A] dark:text-[#F3F4F6]'
                            : 'bg-[#2563EB] text-white'
                        }`}
                      >
                        {selectedRoute?.muted ? (
                          <VolumeX className="w-3.5 h-3.5" />
                        ) : (
                          <Volume2 className="w-3.5 h-3.5" />
                        )}
                        <span>{selectedRoute?.muted ? '开启出声' : '设为静音'}</span>
                      </button>

                      {screenPeers.length > 1 && (
                        <button
                          type="button"
                          onClick={() => handleSoloScreenAudio(selectedPeer.clientId)}
                          className="h-8 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          单屏独奏
                        </button>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-[11px] text-[#64748B] dark:text-[#94A3B8] flex items-center gap-1">
                        <Speaker className="w-3 h-3" />
                        <span>扬声器输出</span>
                      </label>
                      {selectedSnapshot?.supportsSetSinkId && audioOutputs.length > 0 ? (
                        <select
                          value={selectedRoute?.outputDeviceId || ''}
                          onChange={(e) => {
                            const id = e.target.value;
                            const outDev = audioOutputs.find((d) => d.deviceId === id);
                            syncClient.setScreenAudioRoute(selectedPeer.clientId, {
                              outputDeviceId: id,
                              outputLabel: outDev?.label || '系统默认扬声器',
                            });
                            onShowToast('已更新大屏扬声器输出');
                          }}
                          className="w-full h-8 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs"
                        >
                          <option value="">系统默认扬声器</option>
                          {audioOutputs.map((d) => (
                            <option key={d.deviceId} value={d.deviceId}>
                              {d.label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <div className="text-xs text-[#64748B] dark:text-[#94A3B8]">
                          {selectedSnapshot?.supportsSetSinkId ? '未枚举到外接输出' : '当前内核使用系统默认输出'}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="p-4 rounded-lg bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-xs font-semibold text-[#0F172A] dark:text-[#F3F4F6]">
                        素材缓存
                      </h3>
                      <span className="text-xs font-mono-tabular text-[#0F172A] dark:text-[#F3F4F6]">
                        {selectedReport
                          ? `${selectedReport.preloadReadyCount}/${selectedReport.preloadTotalCount} · ${selectedReport.preloadProgress}%`
                          : '待上报'}
                      </span>
                    </div>

                    <div className="w-full h-2 rounded bg-[#E2E8F0] dark:bg-[#2D3542] overflow-hidden">
                      <div
                        className={`h-full transition-all ${
                          selectedReport?.preloadStatus === 'ready'
                            ? 'bg-[#16A34A]'
                            : selectedReport?.preloadStatus === 'error'
                              ? 'bg-[#DC2626]'
                              : 'bg-[#2563EB]'
                        }`}
                        style={{ width: `${selectedReport?.preloadProgress ?? 0}%` }}
                      />
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-mono-tabular text-[#64748B] dark:text-[#94A3B8] truncate">
                        {selectedReport?.preloadCurrentFile ||
                          (selectedReport?.preloadStatus === 'ready'
                            ? '全部就绪'
                            : `大屏 ${selectedScreenIdx + 1}`)}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleTriggerPrecache(selectedPeer.clientId)}
                        className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        重推缓存
                      </button>
                    </div>
                  </div>
                </section>
              )}

              {/* Video Inputs */}
              <section className="rounded-lg bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] overflow-hidden">
                <div className="px-4 py-3 border-b border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-[#0F172A] dark:text-[#F3F4F6] flex items-center gap-1.5">
                    <Camera className="w-3.5 h-3.5 text-[#D97706]" />
                    <span>视频输入</span>
                  </h3>
                  <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                    {videoInputs.length}
                  </span>
                </div>
                <div className="divide-y divide-[#E2E8F0] dark:divide-[#2D3542]">
                  {videoInputs.map((dev) => (
                    <div
                      key={dev.deviceId}
                      className="px-4 py-2.5 flex items-center justify-between gap-3"
                    >
                      <span className="text-xs text-[#0F172A] dark:text-[#F3F4F6] truncate min-w-0">
                        {dev.label}
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleAddToPool(selectedPeer, dev)}
                          className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <Plus className="w-3 h-3" />
                          <span>加入信号</span>
                        </button>
                        {hasActiveProgram && onAddSourceAsLayer && (
                          <button
                            type="button"
                            onClick={() => handleAddToStage(selectedPeer, dev)}
                            className="h-7 px-2.5 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            置入舞台
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                  {videoInputs.length === 0 && (
                    <div className="px-4 py-5 text-xs text-[#64748B] dark:text-[#94A3B8] text-center">
                      未发现摄像头或采集卡
                    </div>
                  )}
                </div>
              </section>

              {/* Audio Inputs (Unified for Stage & Real-Time Lyric Alignment) */}
              <section className="rounded-lg bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] overflow-hidden">
                <div className="px-4 py-3 border-b border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-[#0F172A] dark:text-[#F3F4F6] flex items-center gap-1.5">
                    <Mic className="w-3.5 h-3.5 text-[#16A34A]" />
                    <span>音频输入</span>
                  </h3>
                  <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                    {audioInputs.length}
                  </span>
                </div>
                <div className="divide-y divide-[#E2E8F0] dark:divide-[#2D3542]">
                  {audioInputs.map((dev) => {
                    const isFollowActive =
                      followMicTarget?.ownerClientId === selectedPeer.clientId &&
                      followMicTarget?.deviceId === dev.deviceId;
                    return (
                      <div
                        key={dev.deviceId}
                        className="px-4 py-2.5 flex items-center justify-between gap-3"
                      >
                        <span className="text-xs text-[#0F172A] dark:text-[#F3F4F6] truncate min-w-0">
                          {dev.label}
                        </span>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleSetFollowMic(selectedPeer, dev)}
                            className={`h-7 px-2.5 rounded text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                              isFollowActive
                                ? 'bg-[#16A34A] text-white'
                                : 'border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-[#0F172A] dark:text-[#F3F4F6]'
                            }`}
                          >
                            {isFollowActive ? '当前打轴' : '设为打轴'}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleAddToPool(selectedPeer, dev)}
                            className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            <Plus className="w-3 h-3" />
                            <span>加入信号</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                  {audioInputs.length === 0 && (
                    <div className="px-4 py-5 text-xs text-[#64748B] dark:text-[#94A3B8] text-center">
                      未发现麦克风或音频输入
                    </div>
                  )}
                </div>
              </section>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
