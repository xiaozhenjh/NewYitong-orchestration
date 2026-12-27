import { useEffect, useState } from 'react';
import {
  ArrowUpCircle,
  Bluetooth,
  Check,
  CheckCircle2,
  Copy,
  Globe,
  Monitor,
  Radio,
  RefreshCw,
  SlidersHorizontal,
  Smartphone,
  X,
  XCircle,
} from 'lucide-react';
import { AppMode, PeerInfo } from '../types/program';
import { ConnectionStatus, syncClient, testServerConnection } from '../services/syncClient';
import { BluetoothLinkState } from '../services/bluetoothTransport';
import { normalizeServerUrl } from '../services/startupConfig';

interface ConnectionModalProps {
  open: boolean;
  serverUrl: string;
  connectionStatus: ConnectionStatus;
  rttMs: number | null;
  p2pReady: boolean;
  bluetoothState?: BluetoothLinkState;
  peers: PeerInfo[];
  currentMode: AppMode;
  onClose: () => void;
  onSaveServerUrl: (url: string) => void;
  onSwitchMode: (mode: AppMode) => void;
  onOpenServerUpdateModal?: () => void;
  onOpenTerminalDevices?: () => void;
}

type ConnectionTab = 'peers' | 'server' | 'bluetooth';

export function ConnectionModal({
  open,
  serverUrl,
  connectionStatus,
  rttMs,
  p2pReady,
  bluetoothState: externalBtState,
  peers,
  currentMode,
  onClose,
  onSaveServerUrl,
  onSwitchMode,
  onOpenServerUpdateModal,
  onOpenTerminalDevices,
}: ConnectionModalProps) {
  const [activeTab, setActiveTab] = useState<ConnectionTab>('peers');
  const [inputUrl, setInputUrl] = useState(serverUrl);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [copiedLink, setCopiedLink] = useState<'screen' | 'remote' | null>(null);

  const [localBtState, setLocalBtState] = useState<BluetoothLinkState>(() =>
    syncClient.getBluetoothState()
  );
  const [serverBtPorts, setServerBtPorts] = useState<string[]>([]);
  const [serverBtConnectedPort, setServerBtConnectedPort] = useState<string | null>(null);
  const [selectedServerBtPort, setSelectedServerBtPort] = useState('');
  const [serverBtBusy, setServerBtBusy] = useState(false);
  const [serverBtError, setServerBtError] = useState<string | null>(null);
  const [hostAdvStatus, setHostAdvStatus] = useState<{
    active: boolean;
    bleActive?: boolean;
    rfcommActive?: boolean;
    supported: boolean;
    supportReason: string | null;
    localName: string;
    connectedClients: number;
    error: string | null;
  } | null>(null);
  const [hostAdvError, setHostAdvError] = useState<string | null>(null);
  const [hostAdvBusy, setHostAdvBusy] = useState(false);
  const [, setP2pTick] = useState(0);

  const btState = externalBtState || localBtState;
  const currentClientId = syncClient.getClientId();

  useEffect(() => {
    return syncClient.subscribeBluetoothState(setLocalBtState);
  }, []);

  useEffect(() => {
    return syncClient.subscribeP2pChange(() => {
      setP2pTick((v) => v + 1);
    });
  }, []);

  const refreshServerBluetoothStatus = (targetServerUrl: string) => {
    const base = normalizeServerUrl(targetServerUrl);
    if (!base) return;
    fetch(`${base}/api/bluetooth/status`)
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          data: {
            connected?: boolean;
            portPath?: string | null;
            availablePorts?: string[];
            advertising?: {
              active: boolean;
              bleActive?: boolean;
              rfcommActive?: boolean;
              supported: boolean;
              supportReason: string | null;
              localName: string;
              connectedClients: number;
              error: string | null;
            };
          } | null
        ) => {
          if (!data) return;
          const ports = Array.isArray(data.availablePorts) ? data.availablePorts : [];
          setServerBtPorts(ports);
          setServerBtConnectedPort(data.connected ? data.portPath || null : null);
          if (ports.length > 0 && !selectedServerBtPort) {
            setSelectedServerBtPort(ports[0]);
          }
          if (data.advertising) {
            setHostAdvStatus(data.advertising);
          }
        }
      )
      .catch(() => {});
  };

  useEffect(() => {
    if (open) {
      setInputUrl(serverUrl);
      setTestResult(null);
      setHostAdvError(null);
      setServerBtError(null);
      refreshServerBluetoothStatus(serverUrl);
    }
  }, [open, serverUrl]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleTest = async () => {
    const clean = normalizeServerUrl(inputUrl);
    if (!clean) {
      setTestResult({ ok: false, message: '请输入有效的服务器 IP 或域名' });
      return;
    }
    setInputUrl(clean);
    setTesting(true);
    setTestResult(null);
    try {
      const res = await testServerConnection(clean);
      if (res.ok) {
        setTestResult({
          ok: true,
          message: `延迟 ${res.rttMs}ms · 导播 ${res.directorsCount} · 大屏 ${res.screensCount} · 遥控 ${res.remotesCount}`,
        });
      } else {
        setTestResult({ ok: false, message: res.error || '连接失败' });
      }
    } finally {
      setTesting(false);
    }
  };

  const handleSave = () => {
    const clean = normalizeServerUrl(inputUrl);
    onSaveServerUrl(clean);
    onClose();
  };

  const handleCopyLink = async (type: 'screen' | 'remote', url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedLink(type);
      window.setTimeout(() => setCopiedLink(null), 1500);
    } catch {
      // Fallback
    }
  };

  const screenDirectUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/?mode=screen${
          serverUrl ? `&server=${encodeURIComponent(serverUrl)}` : ''
        }`
      : '';

  const remoteDirectUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/?mode=remote${
          serverUrl ? `&server=${encodeURIComponent(serverUrl)}` : ''
        }`
      : '';

  const getDeviceIcon = (mode: AppMode) => {
    if (mode === 'screen') return <Monitor className="w-4 h-4 text-[#2563EB] shrink-0" />;
    if (mode === 'remote') return <Smartphone className="w-4 h-4 text-[#16A34A] shrink-0" />;
    return <SlidersHorizontal className="w-4 h-4 text-[#7C3AED] shrink-0" />;
  };

  const getDeviceModeName = (mode: AppMode) => {
    if (mode === 'screen') return '大屏幕端';
    if (mode === 'remote') return '遥控器端';
    return '导播控制台';
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/60"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="连接设置"
        className="w-full max-h-[85vh] sm:max-h-[88vh] sm:max-w-xl rounded-t-2xl sm:rounded-xl bg-[#FFFFFF] dark:bg-[#181C22] border-t sm:border border-[#E2E8F0] dark:border-[#2D3542] flex flex-col shadow-2xl overflow-hidden"
      >
        {/* Mobile Pull Indicator */}
        <div className="w-9 h-1 bg-[#CBD5E1] dark:bg-[#475569] rounded-full mx-auto my-2 sm:hidden shrink-0" />

        {/* Modal Header */}
        <div className="h-12 px-5 border-b border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-[#0F172A] dark:text-[#F3F4F6]">
              连接设置
            </h2>
            <div className="flex items-center gap-1.5 pl-2 border-l border-[#E2E8F0] dark:border-[#2D3542]">
              <span
                className={`w-2 h-2 rounded-full ${
                  connectionStatus === 'connected' ? 'bg-[#16A34A]' : 'bg-[#DC2626]'
                }`}
              />
              <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                {connectionStatus === 'connected'
                  ? `已连接${rttMs !== null ? ` ${rttMs}ms` : ''}`
                  : '未连接'}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="w-8 h-8 rounded flex items-center justify-center text-[#64748B] dark:text-[#94A3B8] hover:bg-[#F1F5F9] dark:hover:bg-[#222832] hover:text-[#0F172A] dark:hover:text-[#F3F4F6] cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Segmented Tabs */}
        <div className="p-3 sm:px-5 pb-2 shrink-0">
          <div className="grid grid-cols-3 p-1 rounded-lg bg-[#F1F5F9] dark:bg-[#222832] text-xs font-medium">
            <button
              type="button"
              onClick={() => setActiveTab('peers')}
              className={`h-8 rounded-md transition-colors whitespace-nowrap shrink-0 flex items-center justify-center gap-1.5 cursor-pointer ${
                activeTab === 'peers'
                  ? 'bg-[#FFFFFF] dark:bg-[#111418] text-[#0F172A] dark:text-[#F3F4F6] shadow-sm font-semibold'
                  : 'text-[#64748B] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F3F4F6]'
              }`}
            >
              <span>设备列表</span>
              <span className="font-mono-tabular text-[11px] px-1.5 py-0.2 rounded bg-[#E2E8F0] dark:bg-[#2D3542]">
                {peers.length}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('server')}
              className={`h-8 rounded-md transition-colors whitespace-nowrap shrink-0 flex items-center justify-center gap-1.5 cursor-pointer ${
                activeTab === 'server'
                  ? 'bg-[#FFFFFF] dark:bg-[#111418] text-[#0F172A] dark:text-[#F3F4F6] shadow-sm font-semibold'
                  : 'text-[#64748B] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F3F4F6]'
              }`}
            >
              <Globe className="w-3.5 h-3.5 shrink-0" />
              <span>服务配置</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('bluetooth')}
              className={`h-8 rounded-md transition-colors whitespace-nowrap shrink-0 flex items-center justify-center gap-1.5 cursor-pointer ${
                activeTab === 'bluetooth'
                  ? 'bg-[#FFFFFF] dark:bg-[#111418] text-[#0F172A] dark:text-[#F3F4F6] shadow-sm font-semibold'
                  : 'text-[#64748B] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F3F4F6]'
              }`}
            >
              <Bluetooth className="w-3.5 h-3.5 shrink-0" />
              <span>蓝牙直连</span>
            </button>
          </div>
        </div>

        {/* Tab Contents */}
        <div className="flex-1 overflow-y-auto p-4 sm:px-5 space-y-4">
          {activeTab === 'peers' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between text-xs text-[#64748B] dark:text-[#94A3B8] px-1">
                <span>在线终端设备</span>
                <span className="font-mono-tabular">
                  {p2pReady ? '直连网状就绪' : '标准中继链路'}
                </span>
              </div>

              <div className="space-y-2">
                {peers.map((p) => {
                  const isSelf = p.clientId === currentClientId;
                  const p2pStatus = syncClient.getP2pPeerStatus(p.clientId);

                  return (
                    <div
                      key={p.clientId}
                      className={`p-3 rounded-lg border flex items-center justify-between gap-3 ${
                        isSelf
                          ? 'border-[#BFDBFE] dark:border-[#1E3A8A] bg-[#EFF6FF] dark:bg-[#1E293B]/50'
                          : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#111418]'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-8 h-8 rounded-md bg-white dark:bg-[#222832] border border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-center shrink-0">
                          {getDeviceIcon(p.mode)}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-semibold text-[#0F172A] dark:text-[#F3F4F6] truncate">
                              {p.label || getDeviceModeName(p.mode)}
                            </span>
                            {isSelf && (
                              <span className="text-[11px] font-medium px-1.5 rounded bg-[#DBEAFE] dark:bg-[#1E3A8A] text-[#1D4ED8] dark:text-[#93C5FD] shrink-0">
                                本机
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] font-mono-tabular truncate">
                            {getDeviceModeName(p.mode)} · {p.clientId.slice(0, 8)}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {isSelf ? (
                          <span className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8]">
                            当前会话
                          </span>
                        ) : p2pStatus === 'connected' ? (
                          <>
                            <span className="text-xs font-medium text-[#16A34A] flex items-center gap-1">
                              <span className="w-1.5 h-1.5 rounded-full bg-[#16A34A]" />
                              <span>直连</span>
                            </span>
                            <button
                              type="button"
                              onClick={() => void syncClient.connectP2pPeer(p.clientId)}
                              className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] hover:bg-[#F1F5F9] cursor-pointer whitespace-nowrap shrink-0"
                            >
                              重新直连
                            </button>
                          </>
                        ) : p2pStatus === 'connecting' ? (
                          <>
                            <span className="text-xs font-medium text-[#D97706] flex items-center gap-1">
                              <RefreshCw className="w-3 h-3 animate-spin shrink-0" />
                              <span>握手</span>
                            </span>
                            <button
                              type="button"
                              disabled
                              className="h-7 px-2.5 rounded border border-[#FDE68A] dark:border-[#78350F] text-[#D97706] text-xs font-medium whitespace-nowrap shrink-0 opacity-80"
                            >
                              连接中
                            </button>
                          </>
                        ) : (
                          <>
                            <span className="text-xs text-[#64748B] dark:text-[#94A3B8]">
                              中继
                            </span>
                            <button
                              type="button"
                              onClick={() => void syncClient.connectP2pPeer(p.clientId)}
                              className="h-7 px-3 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              发起直连
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}

                {peers.length <= 1 && (
                  <div className="p-6 rounded-lg border border-dashed border-[#CBD5E1] dark:border-[#334155] text-center space-y-1">
                    <p className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6]">
                      暂无其他在线设备
                    </p>
                    <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
                      在手机或大屏端打开服务地址后，即可在此处发起 P2P 直连
                    </p>
                  </div>
                )}
              </div>

              {(onOpenTerminalDevices || (onOpenServerUpdateModal && connectionStatus === 'connected')) && (
                <div className="pt-2 flex items-center justify-end gap-2">
                  {onOpenTerminalDevices && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenTerminalDevices();
                      }}
                      className="h-8 px-3 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Monitor className="w-3.5 h-3.5 text-[#2563EB]" />
                      <span>终端设备</span>
                    </button>
                  )}
                  {onOpenServerUpdateModal && connectionStatus === 'connected' && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenServerUpdateModal();
                      }}
                      className="h-8 px-3 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <ArrowUpCircle className="w-3.5 h-3.5 text-[#2563EB]" />
                      <span>服务端更新</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {activeTab === 'server' && (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] block">
                  服务端地址
                </label>
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <Globe className="w-3.5 h-3.5 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={inputUrl}
                      onChange={(e) => setInputUrl(e.target.value)}
                      placeholder="192.168.1.120:3000 或 https://show.example.com"
                      className="w-full h-9 pl-8 pr-3 rounded-md bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-mono-tabular focus:outline-none focus:border-[#2563EB]"
                    />
                  </div>
                  {typeof window !== 'undefined' && /^https?:\/\//i.test(window.location.origin) && (
                    <button
                      type="button"
                      onClick={() => setInputUrl(window.location.origin)}
                      className="h-9 px-3 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      当前主机
                    </button>
                  )}
                </div>
              </div>

              {testResult && (
                <div
                  className={`px-3 py-2 rounded-md border text-xs flex items-center gap-2 ${
                    testResult.ok
                      ? 'border-[#16A34A] text-[#16A34A] bg-[#F0FDF4] dark:bg-[#052E16]'
                      : 'border-[#DC2626] text-[#DC2626] bg-[#FEF2F2] dark:bg-[#450A0A]'
                  }`}
                >
                  {testResult.ok ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                  ) : (
                    <XCircle className="w-4 h-4 shrink-0" />
                  )}
                  <span className="truncate">{testResult.message}</span>
                </div>
              )}

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={testing}
                  onClick={handleTest}
                  className="h-9 px-3.5 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${testing ? 'animate-spin' : ''}`} />
                  <span>测试连接</span>
                </button>
                <button
                  type="button"
                  onClick={handleSave}
                  className="h-9 px-4 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                >
                  保存重连
                </button>
              </div>

              <div className="pt-3 border-t border-[#E2E8F0] dark:border-[#2D3542] space-y-2">
                <span className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] block">
                  终端角色切换
                </span>
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      onSwitchMode('director');
                      onClose();
                    }}
                    className={`h-9 px-2 rounded-md border text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                      currentMode === 'director'
                        ? 'bg-[#2563EB] border-[#2563EB] text-white'
                        : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832]'
                    }`}
                  >
                    导播模式
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onSwitchMode('screen');
                      onClose();
                    }}
                    className={`h-9 px-2 rounded-md border text-xs font-medium flex items-center justify-center gap-1 whitespace-nowrap shrink-0 cursor-pointer ${
                      currentMode === 'screen'
                        ? 'bg-[#2563EB] border-[#2563EB] text-white'
                        : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832]'
                    }`}
                  >
                    <Monitor className="w-3.5 h-3.5 shrink-0" />
                    <span>大屏幕</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onSwitchMode('remote');
                      onClose();
                    }}
                    className={`h-9 px-2 rounded-md border text-xs font-medium flex items-center justify-center gap-1 whitespace-nowrap shrink-0 cursor-pointer ${
                      currentMode === 'remote'
                        ? 'bg-[#2563EB] border-[#2563EB] text-white'
                        : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832]'
                    }`}
                  >
                    <Smartphone className="w-3.5 h-3.5 shrink-0" />
                    <span>遥控器</span>
                  </button>
                </div>
              </div>

              {(screenDirectUrl || remoteDirectUrl) && (
                <div className="pt-3 border-t border-[#E2E8F0] dark:border-[#2D3542] space-y-2">
                  <span className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] block">
                    终端快速直达链接
                  </span>
                  {remoteDirectUrl && (
                    <div className="p-2.5 rounded-md bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span className="text-[11px] text-[#64748B] dark:text-[#94A3B8] block">
                          遥控器链接
                        </span>
                        <span className="text-xs font-mono-tabular text-[#0F172A] dark:text-[#F3F4F6] truncate block">
                          {remoteDirectUrl}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleCopyLink('remote', remoteDirectUrl)}
                        className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] text-xs flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        {copiedLink === 'remote' ? (
                          <>
                            <Check className="w-3 h-3 text-[#16A34A]" />
                            <span>已复制</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3 text-[#64748B]" />
                            <span>复制</span>
                          </>
                        )}
                      </button>
                    </div>
                  )}

                  {screenDirectUrl && (
                    <div className="p-2.5 rounded-md bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span className="text-[11px] text-[#64748B] dark:text-[#94A3B8] block">
                          大屏幕链接
                        </span>
                        <span className="text-xs font-mono-tabular text-[#0F172A] dark:text-[#F3F4F6] truncate block">
                          {screenDirectUrl}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleCopyLink('screen', screenDirectUrl)}
                        className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] text-xs flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        {copiedLink === 'screen' ? (
                          <>
                            <Check className="w-3 h-3 text-[#16A34A]" />
                            <span>已复制</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3 text-[#64748B]" />
                            <span>复制</span>
                          </>
                        )}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {activeTab === 'bluetooth' && (
            <div className="space-y-4">
              <div className="p-3 rounded-lg border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#111418] space-y-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-[#64748B] dark:text-[#94A3B8]">当前蓝牙连接</span>
                  <span className="font-mono-tabular font-medium text-[#0F172A] dark:text-[#F3F4F6]">
                    {btState.status === 'connected'
                      ? `${btState.deviceName || '已连接'}${btState.rttMs !== null ? ` (${btState.rttMs}ms)` : ''}`
                      : btState.status === 'connecting'
                        ? '正在配对'
                        : '未连接'}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  {btState.status === 'connected' ? (
                    <button
                      type="button"
                      onClick={() => void syncClient.disconnectBluetooth()}
                      className="h-9 px-3 rounded-md border border-[#DC2626] text-[#DC2626] bg-[#FEF2F2] dark:bg-[#450A0A]/40 text-xs font-medium flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Bluetooth className="w-3.5 h-3.5 shrink-0" />
                      <span>断开连接</span>
                    </button>
                  ) : btState.status === 'connecting' ? (
                    <button
                      type="button"
                      onClick={() => void syncClient.disconnectBluetooth()}
                      className="flex-1 h-9 px-3 rounded-md border border-[#D97706] text-[#D97706] bg-[#FFFBEB] dark:bg-[#451A03]/40 text-xs font-medium flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
                      <span>取消配对</span>
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => void syncClient.connectBluetoothBle()}
                        className="flex-1 h-9 px-3 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] text-xs font-medium flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Bluetooth className="w-3.5 h-3.5 text-[#2563EB] shrink-0" />
                        <span>连接 BLE</span>
                      </button>
                      {btState.capabilities.spp && (
                        <button
                          type="button"
                          onClick={() => void syncClient.connectBluetoothSpp()}
                          className="flex-1 h-9 px-3 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] text-xs font-medium flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <Bluetooth className="w-3.5 h-3.5 text-[#2563EB] shrink-0" />
                          <span>蓝牙串口</span>
                        </button>
                      )}
                    </>
                  )}
                </div>

                {btState.error && (
                  <div className="px-2.5 py-2 rounded border border-[#DC2626] bg-[#FEF2F2] dark:bg-[#450A0A] text-xs leading-relaxed text-[#DC2626]">
                    {btState.error}
                  </div>
                )}
              </div>

              {hostAdvStatus && (
                <div className="p-3 rounded-lg border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#111418] space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Radio
                        className={`w-3.5 h-3.5 shrink-0 ${
                          hostAdvStatus.active ? 'text-[#16A34A]' : 'text-[#64748B]'
                        }`}
                      />
                      <span className="text-xs font-mono-tabular truncate text-[#0F172A] dark:text-[#F3F4F6]">
                        {hostAdvStatus.active
                          ? `广播中 · ${hostAdvStatus.localName}${
                              hostAdvStatus.bleActive && hostAdvStatus.rfcommActive
                                ? ' (BLE/SPP)'
                                : hostAdvStatus.rfcommActive
                                  ? ' (SPP)'
                                  : ' (BLE)'
                            }${hostAdvStatus.connectedClients > 0 ? ` · ${hostAdvStatus.connectedClients}台` : ''}`
                          : hostAdvStatus.supported
                            ? '主机广播未开启'
                            : '主机未检测到蓝牙硬件'}
                      </span>
                    </div>

                    <button
                      type="button"
                      disabled={hostAdvBusy || (!hostAdvStatus.active && !hostAdvStatus.supported)}
                      onClick={async () => {
                        const base = normalizeServerUrl(serverUrl);
                        if (!base) return;
                        setHostAdvBusy(true);
                        setHostAdvError(null);
                        try {
                          const endpoint = hostAdvStatus.active
                            ? `${base}/api/bluetooth/advertise/stop`
                            : `${base}/api/bluetooth/advertise/start`;
                          const resp = await fetch(endpoint, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ localName: 'XinYiTong' }),
                          });
                          const data = (await resp.json()) as {
                            ok?: boolean;
                            error?: string;
                            advertising?: typeof hostAdvStatus;
                          };
                          if (data.advertising) {
                            setHostAdvStatus(data.advertising);
                          }
                          if (!resp.ok || data.ok === false) {
                            setHostAdvError(data.error || '操作失败');
                          }
                        } catch {
                          setHostAdvError('无法连接服务端发起蓝牙广播');
                        } finally {
                          setHostAdvBusy(false);
                        }
                      }}
                      className={`h-7 px-2.5 rounded border text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                        hostAdvStatus.active
                          ? 'border-[#DC2626] text-[#DC2626] bg-[#FEF2F2] dark:bg-[#450A0A]/40'
                          : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] text-[#0F172A] dark:text-[#F3F4F6]'
                      }`}
                    >
                      {hostAdvBusy ? '处理中' : hostAdvStatus.active ? '停止广播' : '开启广播'}
                    </button>
                  </div>

                  {(hostAdvError || hostAdvStatus.error) && (
                    <div className="px-2.5 py-2 rounded border border-[#DC2626] bg-[#FEF2F2] dark:bg-[#450A0A] text-xs leading-relaxed text-[#DC2626]">
                      {hostAdvError || hostAdvStatus.error}
                    </div>
                  )}
                </div>
              )}

              {(serverBtConnectedPort || serverBtPorts.length > 0) && (
                <div className="p-3 rounded-lg border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#111418] space-y-2">
                  <span className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] block">
                    主机系统串口
                  </span>
                  <div className="flex items-center gap-2">
                    <select
                      value={serverBtConnectedPort || selectedServerBtPort}
                      disabled={Boolean(serverBtConnectedPort) || serverBtBusy}
                      onChange={(e) => setSelectedServerBtPort(e.target.value)}
                      className="flex-1 h-8 px-2 rounded bg-white dark:bg-[#222832] border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-mono-tabular"
                    >
                      {serverBtPorts.map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={serverBtBusy}
                      onClick={async () => {
                        const base = normalizeServerUrl(serverUrl);
                        if (!base) return;
                        setServerBtBusy(true);
                        setServerBtError(null);
                        try {
                          if (serverBtConnectedPort) {
                            await fetch(`${base}/api/bluetooth/disconnect`, { method: 'POST' });
                            setServerBtConnectedPort(null);
                          } else if (selectedServerBtPort) {
                            const resp = await fetch(`${base}/api/bluetooth/connect`, {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({ portPath: selectedServerBtPort }),
                            });
                            const data = (await resp.json()) as {
                              ok?: boolean;
                              portPath?: string;
                              error?: string;
                            };
                            if (data.ok) {
                              setServerBtConnectedPort(data.portPath || selectedServerBtPort);
                            } else {
                              setServerBtError(data.error || '打开主机串口失败');
                            }
                          }
                        } catch {
                          setServerBtError('无法连接服务端打开串口');
                        } finally {
                          setServerBtBusy(false);
                        }
                      }}
                      className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] text-xs whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {serverBtConnectedPort ? '断开串口' : '连接串口'}
                    </button>
                  </div>
                  {serverBtError && (
                    <div className="px-2.5 py-1.5 rounded border border-[#DC2626] bg-[#FEF2F2] dark:bg-[#450A0A] text-xs text-[#DC2626]">
                      {serverBtError}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
