import { useEffect, useState } from 'react';
import { ArrowUpCircle, CheckCircle2, Globe, Monitor, RefreshCw, XCircle } from 'lucide-react';
import { AppMode, PeerInfo } from '../types/program';
import { ConnectionStatus, testServerConnection } from '../services/syncClient';
import { normalizeServerUrl } from '../services/startupConfig';
import { Modal } from './Modal';

interface ConnectionModalProps {
  open: boolean;
  serverUrl: string;
  connectionStatus: ConnectionStatus;
  rttMs: number | null;
  p2pReady: boolean;
  peers: PeerInfo[];
  currentMode: AppMode;
  onClose: () => void;
  onSaveServerUrl: (url: string) => void;
  onSwitchMode: (mode: AppMode) => void;
  onOpenServerUpdateModal?: () => void;
}

export function ConnectionModal({
  open,
  serverUrl,
  connectionStatus,
  rttMs,
  p2pReady,
  peers,
  currentMode,
  onClose,
  onSaveServerUrl,
  onSwitchMode,
  onOpenServerUpdateModal,
}: ConnectionModalProps) {
  const [inputUrl, setInputUrl] = useState(serverUrl);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  useEffect(() => {
    if (open) {
      setInputUrl(serverUrl);
      setTestResult(null);
    }
  }, [open, serverUrl]);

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
          message: `连接成功 · 延迟 ${res.rttMs}ms · 导播端 ${res.directorsCount} · 大屏 ${res.screensCount}`,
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

  const screenDirectUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/?mode=screen${
          serverUrl ? `&server=${encodeURIComponent(serverUrl)}` : ''
        }`
      : '';

  return (
    <Modal open={open} title="服务器连接" onClose={onClose} maxWidthClass="max-w-lg">
      <div className="p-5 space-y-4">
        <div className="p-3 rounded-md bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] space-y-1.5 text-xs">
          <div className="flex items-center justify-between">
            <span className="text-[#64748B] dark:text-[#94A3B8]">连接状态</span>
            <span className="font-mono-tabular font-medium text-[#0F172A] dark:text-[#F3F4F6]">
              {connectionStatus === 'connected'
                ? `已连接${rttMs !== null ? ` · ${rttMs}ms` : ''}`
                : connectionStatus === 'connecting'
                  ? '连接中'
                  : '未连接'}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[#64748B] dark:text-[#94A3B8]">P2P 直连通道</span>
            <span className="font-mono-tabular text-[#0F172A] dark:text-[#F3F4F6]">
              {p2pReady ? '已就绪' : '标准信道'}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[#64748B] dark:text-[#94A3B8]">在线终端</span>
            <div className="flex items-center gap-2">
              <span className="font-mono-tabular text-[#0F172A] dark:text-[#F3F4F6]">
                {peers.length} 台
              </span>
              {onOpenServerUpdateModal && connectionStatus === 'connected' && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenServerUpdateModal();
                  }}
                  className="h-6 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] text-xs flex items-center gap-1 whitespace-nowrap cursor-pointer"
                >
                  <ArrowUpCircle className="w-3 h-3 text-[#2563EB]" />
                  <span>升级</span>
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] block">
            服务端 IP 或域名地址
          </label>
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Globe className="w-3.5 h-3.5 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={inputUrl}
                onChange={(e) => setInputUrl(e.target.value)}
                placeholder="例如 192.168.1.120:3000 或 https://show.example.com"
                className="w-full h-9 pl-8 pr-3 rounded-md bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-mono-tabular focus:outline-none focus:border-[#2563EB]"
              />
            </div>
            {typeof window !== 'undefined' && /^https?:\/\//i.test(window.location.origin) && (
              <button
                type="button"
                onClick={() => setInputUrl(window.location.origin)}
                className="h-9 px-2.5 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs whitespace-nowrap shrink-0 cursor-pointer"
              >
                当前地址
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

        <div className="pt-1 border-t border-[#E2E8F0] dark:border-[#2D3542] space-y-2">
          <div className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6]">
            工作模式切换
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => {
                onSwitchMode('director');
                onClose();
              }}
              className={`h-9 px-3 rounded-md border text-xs font-medium whitespace-nowrap cursor-pointer ${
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
              className={`h-9 px-3 rounded-md border text-xs font-medium flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer ${
                currentMode === 'screen'
                  ? 'bg-[#2563EB] border-[#2563EB] text-white'
                  : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832]'
              }`}
            >
              <Monitor className="w-3.5 h-3.5" />
              <span>大屏幕模式</span>
            </button>
          </div>
        </div>

        {screenDirectUrl && (
          <div className="p-3 rounded-md bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] space-y-1">
            <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">
              大屏幕直达链接
            </div>
            <div className="text-[11px] font-mono-tabular text-[#0F172A] dark:text-[#F3F4F6] break-all select-all">
              {screenDirectUrl}
            </div>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-2">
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
            保存并重连
          </button>
        </div>
      </div>
    </Modal>
  );
}
