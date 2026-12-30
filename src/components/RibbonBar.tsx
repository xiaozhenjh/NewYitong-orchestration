import { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpCircle,
  Bluetooth,
  Check,
  ChevronDown,
  ChevronRight,
  Circle,
  Clock,
  Copy,
  Cpu,
  FilePlus,
  FileUp,
  Film,
  FolderOpen,
  Globe,
  Image as ImageIcon,
  Layers,
  Monitor,
  Moon,
  Play,
  Radio,
  Redo2,
  Save,
  ShieldAlert,
  SlidersHorizontal,
  Smartphone,
  Square,
  Sun,
  Trash2,
  Undo2,
} from 'lucide-react';
import {
  AppMode,
  GlobalDefaults,
  ProjectSnapshotTag,
  TransitionType,
} from '../types/program';
import { ThemeMode } from '../services/projectStore';
import { ConnectionStatus } from '../services/syncClient';
import { BluetoothLinkState } from '../services/bluetoothTransport';

export type RibbonTab = 'home' | 'insert' | 'transition' | 'show';

interface RibbonBarProps {
  activeProjectName: string | null;
  activeSubPage?: 'studio' | 'lyrics' | 'tasks';
  onSwitchSubPage?: (page: 'studio' | 'lyrics' | 'tasks') => void;
  activeTaskCount?: number;
  theme: ThemeMode;
  onToggleTheme: () => void;
  // File Menu actions
  onNewProjectModal: () => void;
  onManageProjectsModal: () => void;
  onQuickSave: () => void;
  onSaveSnapshot: (tag: ProjectSnapshotTag) => void;
  onExportProject: () => void;
  onTriggerImportConfig: () => void;
  onOpenDefaultsModal: () => void;
  // Studio Quick / Ribbon actions (only when project open)
  hasSelection: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  canUndo: boolean;
  canRedo: boolean;
  itemCount: number;
  multiSelectMode: boolean;
  selectedCount: number;
  defaults: GlobalDefaults;
  onUndo: () => void;
  onRedo: () => void;
  onAddVideo: () => void;
  onAddImage: () => void;
  onAddBlank: () => void;
  onOpenImportModal: () => void;
  onOpenMediaLibrary: () => void;
  onOpenInputSourcePanel?: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onToggleMultiSelect: () => void;
  onOpenBatchModal: () => void;
  onClearAll: () => void;
  onUpdateDefaults: (next: GlobalDefaults) => void;
  onApplyDefaultsAll: () => void;
  onSimulateTransition: () => void;
  onToggleFallbackTest: () => void;
  onStartRehearsalFromStart: () => void;
  onStartRehearsalFromCurrent: () => void;
  // Sync, Multi-Mode & Live Screen controls
  currentMode?: AppMode;
  connectionStatus: ConnectionStatus;
  rttMs: number | null;
  bluetoothState?: BluetoothLinkState;
  screenCount: number;
  onOpenConnectionModal: () => void;
  onSwitchMode: (mode: AppMode) => void;
  onOpenStandbyModal: () => void;
  isLiveBroadcasting?: boolean;
  onStartLiveBroadcast: () => void;
  onPushScreenStandby: () => void;
  onOpenModelManagerModal?: () => void;
  onOpenServerUpdateModal?: () => void;
  onOpenTerminalDevices?: () => void;
  activeRecordingCount?: number;
  onOpenRecordings?: () => void;
}

export function RibbonBar({
  activeProjectName,
  activeSubPage = 'studio',
  onSwitchSubPage,
  activeTaskCount = 0,
  theme,
  onToggleTheme,
  onNewProjectModal,
  onManageProjectsModal,
  onQuickSave,
  onSaveSnapshot,
  onExportProject,
  onTriggerImportConfig,
  onOpenDefaultsModal,
  hasSelection,
  canMoveUp,
  canMoveDown,
  canUndo,
  canRedo,
  itemCount,
  multiSelectMode,
  selectedCount,
  defaults,
  onUndo,
  onRedo,
  onAddVideo,
  onAddImage,
  onAddBlank,
  onOpenImportModal,
  onOpenMediaLibrary,
  onOpenInputSourcePanel,
  onMoveUp,
  onMoveDown,
  onDuplicate,
  onDelete,
  onToggleMultiSelect,
  onOpenBatchModal,
  onClearAll,
  onUpdateDefaults,
  onApplyDefaultsAll,
  onSimulateTransition,
  onToggleFallbackTest,
  onStartRehearsalFromStart,
  onStartRehearsalFromCurrent,
  currentMode = 'director',
  connectionStatus,
  rttMs,
  bluetoothState,
  screenCount,
  onOpenConnectionModal,
  onSwitchMode,
  onOpenStandbyModal,
  isLiveBroadcasting = false,
  onStartLiveBroadcast,
  onPushScreenStandby,
  onOpenModelManagerModal,
  onOpenServerUpdateModal,
  onOpenTerminalDevices,
  activeRecordingCount = 0,
  onOpenRecordings,
}: RibbonBarProps) {
  const [activeTab, setActiveTab] = useState<RibbonTab>('home');
  const [fileMenuOpen, setFileMenuOpen] = useState(false);
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [snapshotSubOpen, setSnapshotSubOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const fileMenuRef = useRef<HTMLDivElement>(null);
  const modeMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!fileMenuOpen) {
      setSnapshotSubOpen(false);
      return;
    }
    const onDown = (e: MouseEvent) => {
      if (fileMenuRef.current && !fileMenuRef.current.contains(e.target as Node)) {
        setFileMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFileMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [fileMenuOpen]);

  useEffect(() => {
    if (!modeMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (modeMenuRef.current && !modeMenuRef.current.contains(e.target as Node)) {
        setModeMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setModeMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [modeMenuOpen]);

  return (
    <header className="shrink-0 bg-[#FFFFFF] dark:bg-[#181C22] border-b border-[#E2E8F0] dark:border-[#2D3542] select-none">
      {/* Row 1: Office Title Bar + File Menu + Quick Access */}
      <div className="h-11 px-3 lg:px-4 flex items-center justify-between gap-4 border-b border-[#E2E8F0] dark:border-[#2D3542]">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-sm font-bold tracking-tight text-[#0F172A] dark:text-[#F3F4F6] whitespace-nowrap shrink-0 pr-1">
            新艺通
          </span>

          {/* File Dropdown Menu */}
          <div className="relative" ref={fileMenuRef}>
            <button
              type="button"
              onClick={() => setFileMenuOpen((o) => !o)}
              className={`h-7 px-2.5 rounded text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer ${
                fileMenuOpen
                  ? 'bg-[#2563EB] text-white'
                  : 'bg-[#F1F5F9] dark:bg-[#222832] text-[#0F172A] dark:text-[#F3F4F6] hover:bg-[#E2E8F0] dark:hover:bg-[#2D3542]'
              }`}
            >
              <span>文件</span>
              <ChevronDown className="w-3 h-3" />
            </button>

            {fileMenuOpen && (
              <div className="absolute left-0 top-full mt-1 z-50 w-52 py-1 bg-[#FFFFFF] dark:bg-[#1F252E] border border-[#E2E8F0] dark:border-[#2D3542] rounded-md">
                <button
                  type="button"
                  onClick={() => {
                    setFileMenuOpen(false);
                    onNewProjectModal();
                  }}
                  className="w-full px-3 py-2 text-xs text-left flex items-center gap-2.5 hover:bg-[#EFF6FF] dark:hover:bg-[#2563EB] hover:text-[#2563EB] dark:hover:text-white whitespace-nowrap cursor-pointer"
                >
                  <FilePlus className="w-3.5 h-3.5" />
                  <span>新建方案...</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setFileMenuOpen(false);
                    onManageProjectsModal();
                  }}
                  className="w-full px-3 py-2 text-xs text-left flex items-center gap-2.5 hover:bg-[#EFF6FF] dark:hover:bg-[#2563EB] hover:text-[#2563EB] dark:hover:text-white whitespace-nowrap cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>打开方案...</span>
                </button>

                <div className="my-1 border-t border-[#E2E8F0] dark:border-[#2D3542]" />

                <button
                  type="button"
                  disabled={!activeProjectName}
                  onClick={() => {
                    setFileMenuOpen(false);
                    onQuickSave();
                  }}
                  className="w-full px-3 py-2 text-xs text-left flex items-center justify-between gap-2 disabled:opacity-40 hover:bg-[#EFF6FF] dark:hover:bg-[#2563EB] hover:text-[#2563EB] dark:hover:text-white whitespace-nowrap cursor-pointer"
                >
                  <span className="flex items-center gap-2.5">
                    <Save className="w-3.5 h-3.5" />
                    <span>保存</span>
                  </span>
                  <span className="text-[11px] font-mono-tabular opacity-60">Ctrl+S</span>
                </button>

                {/* Secondary Submenu: Save As Snapshot */}
                <div
                  className="relative"
                  onMouseEnter={() => activeProjectName && setSnapshotSubOpen(true)}
                  onMouseLeave={() => setSnapshotSubOpen(false)}
                >
                  <button
                    type="button"
                    disabled={!activeProjectName}
                    onClick={() => setSnapshotSubOpen((s) => !s)}
                    className="w-full px-3 py-2 text-xs text-left flex items-center justify-between gap-2 disabled:opacity-40 hover:bg-[#EFF6FF] dark:hover:bg-[#2563EB] hover:text-[#2563EB] dark:hover:text-white whitespace-nowrap cursor-pointer"
                  >
                    <span className="flex items-center gap-2.5">
                      <Copy className="w-3.5 h-3.5" />
                      <span>另存快照</span>
                    </span>
                    <ChevronRight className="w-3.5 h-3.5 opacity-70" />
                  </button>

                  {snapshotSubOpen && activeProjectName && (
                    <div className="absolute left-full top-0 ml-0.5 w-36 py-1 bg-[#FFFFFF] dark:bg-[#1F252E] border border-[#E2E8F0] dark:border-[#2D3542] rounded-md">
                      <button
                        type="button"
                        onClick={() => {
                          setFileMenuOpen(false);
                          onSaveSnapshot('rehearsal');
                        }}
                        className="w-full px-3 py-2 text-xs text-left hover:bg-[#EFF6FF] dark:hover:bg-[#2563EB] hover:text-[#2563EB] dark:hover:text-white whitespace-nowrap cursor-pointer"
                      >
                        另存彩排版
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setFileMenuOpen(false);
                          onSaveSnapshot('live');
                        }}
                        className="w-full px-3 py-2 text-xs text-left hover:bg-[#EFF6FF] dark:hover:bg-[#2563EB] hover:text-[#2563EB] dark:hover:text-white whitespace-nowrap cursor-pointer"
                      >
                        另存正式版
                      </button>
                    </div>
                  )}
                </div>

                <div className="my-1 border-t border-[#E2E8F0] dark:border-[#2D3542]" />

                <button
                  type="button"
                  onClick={() => {
                    setFileMenuOpen(false);
                    onOpenMediaLibrary();
                  }}
                  className="w-full px-3 py-2 text-xs text-left flex items-center gap-2.5 hover:bg-[#EFF6FF] dark:hover:bg-[#2563EB] hover:text-[#2563EB] dark:hover:text-white whitespace-nowrap cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>素材库...</span>
                </button>

                {onOpenTerminalDevices && (
                  <button
                    type="button"
                    onClick={() => {
                      setFileMenuOpen(false);
                      onOpenTerminalDevices();
                    }}
                    className="w-full px-3 py-2 text-xs text-left flex items-center gap-2.5 hover:bg-[#EFF6FF] dark:hover:bg-[#2563EB] hover:text-[#2563EB] dark:hover:text-white whitespace-nowrap cursor-pointer"
                  >
                    <Monitor className="w-3.5 h-3.5" />
                    <span>终端设备...</span>
                  </button>
                )}

                {onOpenRecordings && (
                  <button
                    type="button"
                    onClick={() => {
                      setFileMenuOpen(false);
                      onOpenRecordings();
                    }}
                    className="w-full px-3 py-2 text-xs text-left flex items-center gap-2.5 hover:bg-[#EFF6FF] dark:hover:bg-[#2563EB] hover:text-[#2563EB] dark:hover:text-white whitespace-nowrap cursor-pointer"
                  >
                    <Circle
                      className={`w-3.5 h-3.5 ${
                        activeRecordingCount > 0 ? 'text-[#DC2626] fill-[#DC2626]' : ''
                      }`}
                    />
                    <span>{activeRecordingCount > 0 ? `屏幕录制 · ${activeRecordingCount}` : '屏幕录制...'}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setFileMenuOpen(false);
                    onTriggerImportConfig();
                  }}
                  className="w-full px-3 py-2 text-xs text-left flex items-center gap-2.5 hover:bg-[#EFF6FF] dark:hover:bg-[#2563EB] hover:text-[#2563EB] dark:hover:text-white whitespace-nowrap cursor-pointer"
                >
                  <FileUp className="w-3.5 h-3.5" />
                  <span>导入方案...</span>
                </button>

                <button
                  type="button"
                  disabled={!activeProjectName}
                  onClick={() => {
                    setFileMenuOpen(false);
                    onExportProject();
                  }}
                  className="w-full px-3 py-2 text-xs text-left flex items-center gap-2.5 disabled:opacity-40 hover:bg-[#EFF6FF] dark:hover:bg-[#2563EB] hover:text-[#2563EB] dark:hover:text-white whitespace-nowrap cursor-pointer"
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>导出方案...</span>
                </button>

                <div className="my-1 border-t border-[#E2E8F0] dark:border-[#2D3542]" />

                <button
                  type="button"
                  onClick={() => {
                    setFileMenuOpen(false);
                    onOpenModelManagerModal?.();
                  }}
                  className="w-full px-3 py-2 text-xs text-left flex items-center gap-2.5 hover:bg-[#EFF6FF] dark:hover:bg-[#2563EB] hover:text-[#2563EB] dark:hover:text-white whitespace-nowrap cursor-pointer"
                >
                  <Cpu className="w-3.5 h-3.5" />
                  <span>模型管理...</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setFileMenuOpen(false);
                    onOpenServerUpdateModal?.();
                  }}
                  className="w-full px-3 py-2 text-xs text-left flex items-center gap-2.5 hover:bg-[#EFF6FF] dark:hover:bg-[#2563EB] hover:text-[#2563EB] dark:hover:text-white whitespace-nowrap cursor-pointer"
                >
                  <ArrowUpCircle className="w-3.5 h-3.5" />
                  <span>服务端升级...</span>
                </button>

                {activeProjectName && (
                  <>
                    <div className="my-1 border-t border-[#E2E8F0] dark:border-[#2D3542]" />
                    <button
                      type="button"
                      onClick={() => {
                        setFileMenuOpen(false);
                        onOpenDefaultsModal();
                      }}
                      className="w-full px-3 py-2 text-xs text-left flex items-center gap-2.5 hover:bg-[#EFF6FF] dark:hover:bg-[#2563EB] hover:text-[#2563EB] dark:hover:text-white whitespace-nowrap cursor-pointer"
                    >
                      <SlidersHorizontal className="w-3.5 h-3.5" />
                      <span>默认模板设置...</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          {/* Quick Access Toolbar (Save, Undo, Redo) */}
          {activeProjectName && (
            <div className="hidden sm:flex items-center gap-0.5 pl-1 border-l border-[#E2E8F0] dark:border-[#2D3542]">
              <button
                type="button"
                onClick={onQuickSave}
                title="保存 (Ctrl+S)"
                className="w-7 h-7 rounded flex items-center justify-center text-[#475569] dark:text-[#94A3B8] hover:bg-[#F1F5F9] dark:hover:bg-[#222832] hover:text-[#0F172A] dark:hover:text-[#F3F4F6] cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={!canUndo}
                onClick={onUndo}
                title="撤销 (Ctrl+Z)"
                className="w-7 h-7 rounded flex items-center justify-center text-[#475569] dark:text-[#94A3B8] disabled:opacity-35 hover:bg-[#F1F5F9] dark:hover:bg-[#222832] hover:text-[#0F172A] dark:hover:text-[#F3F4F6] cursor-pointer"
              >
                <Undo2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={!canRedo}
                onClick={onRedo}
                title="重做 (Ctrl+Y)"
                className="w-7 h-7 rounded flex items-center justify-center text-[#475569] dark:text-[#94A3B8] disabled:opacity-35 hover:bg-[#F1F5F9] dark:hover:bg-[#222832] hover:text-[#0F172A] dark:hover:text-[#F3F4F6] cursor-pointer"
              >
                <Redo2 className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {activeProjectName && (
            <span className="text-xs text-[#64748B] dark:text-[#94A3B8] truncate max-w-[160px] md:max-w-[280px] pl-1">
              {activeProjectName}
            </span>
          )}
        </div>

        {/* Right: Subpage Switcher, Connection, Mode Switch, Live Broadcast & Theme */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {onSwitchSubPage && (
            <>
              <button
                type="button"
                onClick={() =>
                  onSwitchSubPage(activeSubPage === 'lyrics' ? 'studio' : 'lyrics')
                }
                className={`h-7 px-2.5 rounded border text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  activeSubPage === 'lyrics'
                    ? 'border-[#2563EB] bg-[#2563EB] text-white'
                    : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-[#0F172A] dark:text-[#F3F4F6]'
                }`}
              >
                {activeSubPage === 'lyrics' ? '返回编排' : '词轴'}
              </button>
              <button
                type="button"
                onClick={() =>
                  onSwitchSubPage(activeSubPage === 'tasks' ? 'studio' : 'tasks')
                }
                className={`h-7 px-2.5 rounded border text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  activeSubPage === 'tasks'
                    ? 'border-[#2563EB] bg-[#2563EB] text-white'
                    : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-[#0F172A] dark:text-[#F3F4F6]'
                }`}
              >
                {activeTaskCount > 0 ? `后台任务 · ${activeTaskCount}` : '后台任务'}
              </button>
              {onOpenRecordings && activeRecordingCount > 0 && (
                <button
                  type="button"
                  onClick={onOpenRecordings}
                  className="h-7 px-2.5 rounded bg-[#DC2626] hover:bg-[#B91C1C] text-white text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Circle className="w-2.5 h-2.5 fill-current" />
                  <span>录制中</span>
                </button>
              )}
            </>
          )}
          <button
            type="button"
            onClick={onOpenConnectionModal}
            title="连接设置"
            className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-[#0F172A] dark:text-[#F3F4F6] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {bluetoothState?.status === 'connected' && connectionStatus !== 'connected' ? (
              <Bluetooth className="w-3.5 h-3.5 text-[#2563EB]" />
            ) : (
              <Globe className="w-3.5 h-3.5" />
            )}
            <span className="font-mono-tabular">
              {connectionStatus === 'connected'
                ? `${rttMs ?? 1}ms`
                : bluetoothState?.status === 'connected'
                  ? '蓝牙'
                  : connectionStatus === 'connecting'
                    ? '连接中'
                    : '未连接'}
            </span>
          </button>

          <div ref={modeMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setModeMenuOpen((v) => !v)}
              title="切换工作模式"
              className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-[#0F172A] dark:text-[#F3F4F6] text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Monitor className="w-3.5 h-3.5 shrink-0" />
              <span>模式</span>
              <ChevronDown className="w-3 h-3 text-[#64748B] shrink-0" />
            </button>

            {modeMenuOpen && (
              <div className="absolute right-0 top-full mt-1 w-36 bg-[#FFFFFF] dark:bg-[#1F242D] border border-[#E2E8F0] dark:border-[#2D3542] rounded-lg shadow-lg py-1 z-50">
                <button
                  type="button"
                  onClick={() => {
                    setModeMenuOpen(false);
                    onSwitchMode('director');
                  }}
                  className={`w-full px-3 py-2 text-xs text-left flex items-center justify-between gap-2 whitespace-nowrap cursor-pointer ${
                    currentMode === 'director'
                      ? 'bg-[#EFF6FF] dark:bg-[#2563EB]/20 text-[#2563EB] font-medium'
                      : 'hover:bg-[#EFF6FF] dark:hover:bg-[#2563EB] hover:text-[#2563EB] dark:hover:text-white'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
                    <span>导播模式</span>
                  </span>
                  {currentMode === 'director' && <Check className="w-3.5 h-3.5 shrink-0" />}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setModeMenuOpen(false);
                    onSwitchMode('screen');
                  }}
                  className={`w-full px-3 py-2 text-xs text-left flex items-center justify-between gap-2 whitespace-nowrap cursor-pointer ${
                    currentMode === 'screen'
                      ? 'bg-[#EFF6FF] dark:bg-[#2563EB]/20 text-[#2563EB] font-medium'
                      : 'hover:bg-[#EFF6FF] dark:hover:bg-[#2563EB] hover:text-[#2563EB] dark:hover:text-white'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <Monitor className="w-3.5 h-3.5 shrink-0" />
                    <span>大屏幕模式</span>
                  </span>
                  {currentMode === 'screen' && <Check className="w-3.5 h-3.5 shrink-0" />}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setModeMenuOpen(false);
                    onSwitchMode('remote');
                  }}
                  className={`w-full px-3 py-2 text-xs text-left flex items-center justify-between gap-2 whitespace-nowrap cursor-pointer ${
                    currentMode === 'remote'
                      ? 'bg-[#EFF6FF] dark:bg-[#2563EB]/20 text-[#2563EB] font-medium'
                      : 'hover:bg-[#EFF6FF] dark:hover:bg-[#2563EB] hover:text-[#2563EB] dark:hover:text-white'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <Smartphone className="w-3.5 h-3.5 shrink-0" />
                    <span>遥控器模式</span>
                  </span>
                  {currentMode === 'remote' && <Check className="w-3.5 h-3.5 shrink-0" />}
                </button>
              </div>
            )}
          </div>

          {(activeProjectName || isLiveBroadcasting) && (
            <button
              type="button"
              disabled={!isLiveBroadcasting && itemCount === 0}
              onClick={onStartLiveBroadcast}
              className={`h-7 px-3 rounded text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 ${
                isLiveBroadcasting
                  ? 'bg-[#16A34A] hover:bg-[#15803D]'
                  : 'bg-[#2563EB] hover:bg-[#1D4ED8]'
              }`}
            >
              <Radio className="w-3.5 h-3.5" />
              <span>{isLiveBroadcasting ? '回到演播' : '开始演播'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={onToggleTheme}
            title={theme === 'dark' ? '浅色' : '深色'}
            className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-[#0F172A] dark:text-[#F3F4F6] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">{theme === 'dark' ? '浅色' : '深色'}</span>
          </button>
        </div>
      </div>

      {/* Row 2 & 3: Office Ribbon Tabs + Contextual Toolbar (only when project open) */}
      {activeProjectName && (
        <div className="bg-[#F8FAFC] dark:bg-[#14181F]">
          {/* Ribbon Tab Strip */}
          <div className="px-3 lg:px-4 pt-1 flex items-center gap-1 border-b border-[#E2E8F0] dark:border-[#2D3542]">
            {(
              [
                { id: 'home', label: '开始' },
                { id: 'insert', label: '插入' },
                { id: 'transition', label: '切换' },
                { id: 'show', label: '放映' },
              ] as { id: RibbonTab; label: string }[]
            ).map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`px-3.5 py-1.5 text-xs font-medium rounded-t border-t border-x transition-colors whitespace-nowrap shrink-0 cursor-pointer -mb-px ${
                    active
                      ? 'bg-[#FFFFFF] dark:bg-[#181C22] border-[#E2E8F0] dark:border-[#2D3542] text-[#2563EB]'
                      : 'border-transparent text-[#64748B] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F3F4F6]'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* Ribbon Toolbar Content */}
          <div className="h-11 px-3 lg:px-4 bg-[#FFFFFF] dark:bg-[#181C22] flex items-center gap-2 overflow-x-auto">
            {activeTab === 'home' && (
              <>
                <button
                  type="button"
                  disabled={!canUndo}
                  onClick={onUndo}
                  className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] disabled:opacity-40 text-xs flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Undo2 className="w-3.5 h-3.5" />
                  <span>撤销</span>
                </button>
                <button
                  type="button"
                  disabled={!canRedo}
                  onClick={onRedo}
                  className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] disabled:opacity-40 text-xs flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Redo2 className="w-3.5 h-3.5" />
                  <span>重做</span>
                </button>

                <div className="h-5 w-px bg-[#E2E8F0] dark:bg-[#2D3542] shrink-0" />

                <button
                  type="button"
                  disabled={!canMoveUp}
                  onClick={onMoveUp}
                  className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] disabled:opacity-40 text-xs flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                  <span>上移</span>
                </button>
                <button
                  type="button"
                  disabled={!canMoveDown}
                  onClick={onMoveDown}
                  className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] disabled:opacity-40 text-xs flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <ArrowDown className="w-3.5 h-3.5" />
                  <span>下移</span>
                </button>
                <button
                  type="button"
                  disabled={!hasSelection}
                  onClick={onDuplicate}
                  className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] disabled:opacity-40 text-xs flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>复制</span>
                </button>
                <button
                  type="button"
                  disabled={!hasSelection}
                  onClick={onDelete}
                  className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] disabled:opacity-40 hover:border-[#DC2626] hover:text-[#DC2626] text-xs flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>删除</span>
                </button>

                <div className="h-5 w-px bg-[#E2E8F0] dark:bg-[#2D3542] shrink-0" />

                <button
                  type="button"
                  onClick={onToggleMultiSelect}
                  className={`h-7 px-2.5 rounded text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                    multiSelectMode
                      ? 'bg-[#2563EB] text-white'
                      : 'border border-[#E2E8F0] dark:border-[#2D3542] text-[#0F172A] dark:text-[#F3F4F6]'
                  }`}
                >
                  多选
                </button>

                {multiSelectMode && (
                  <button
                    type="button"
                    disabled={selectedCount === 0}
                    onClick={onOpenBatchModal}
                    className="h-7 px-2.5 rounded bg-[#2563EB] disabled:opacity-40 text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    批量设置 ({selectedCount})
                  </button>
                )}

                {confirmClear ? (
                  <button
                    type="button"
                    onClick={() => {
                      onClearAll();
                      setConfirmClear(false);
                    }}
                    className="h-7 px-2.5 rounded bg-[#DC2626] text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    确认清空
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={itemCount === 0}
                    onClick={() => setConfirmClear(true)}
                    onMouseLeave={() => setConfirmClear(false)}
                    className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] disabled:opacity-40 text-xs text-[#64748B] dark:text-[#94A3B8] hover:text-[#DC2626] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    清空列表
                  </button>
                )}
              </>
            )}

            {activeTab === 'insert' && (
              <>
                <button
                  type="button"
                  onClick={onAddVideo}
                  className="h-7 px-3 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Film className="w-3.5 h-3.5" />
                  <span>添加视频</span>
                </button>
                <button
                  type="button"
                  onClick={onAddImage}
                  className="h-7 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <ImageIcon className="w-3.5 h-3.5" />
                  <span>添加图片</span>
                </button>
                <button
                  type="button"
                  onClick={onAddBlank}
                  className="h-7 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Square className="w-3.5 h-3.5" />
                  <span>空白页</span>
                </button>

                <div className="h-5 w-px bg-[#E2E8F0] dark:bg-[#2D3542] shrink-0" />

                <button
                  type="button"
                  onClick={onOpenMediaLibrary}
                  className="h-7 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>素材库...</span>
                </button>

                {onOpenInputSourcePanel && (
                  <button
                    type="button"
                    onClick={onOpenInputSourcePanel}
                    className="h-7 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Radio className="w-3.5 h-3.5" />
                    <span>输入源...</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={onOpenImportModal}
                  className="h-7 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <FileUp className="w-3.5 h-3.5" />
                  <span>导入 PPTX...</span>
                </button>
              </>
            )}

            {activeTab === 'transition' && (
              <>
                <span className="text-xs text-[#64748B] dark:text-[#94A3B8] whitespace-nowrap shrink-0">
                  默认转场
                </span>
                <select
                  value={defaults.transitionType}
                  onChange={(e) =>
                    onUpdateDefaults({
                      ...defaults,
                      transitionType: e.target.value as TransitionType,
                    })
                  }
                  className="h-7 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs shrink-0"
                >
                  <option value="fade">淡入淡出</option>
                  <option value="slide">水平滑动</option>
                  <option value="dissolve">交叉溶解</option>
                  <option value="none">直接切换</option>
                </select>

                <span className="text-xs text-[#64748B] dark:text-[#94A3B8] whitespace-nowrap shrink-0">
                  时长
                </span>
                {[0.5, 1, 2].map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    onClick={() => onUpdateDefaults({ ...defaults, transitionDuration: sec })}
                    className={`h-7 px-2.5 rounded text-xs font-mono-tabular whitespace-nowrap shrink-0 cursor-pointer ${
                      defaults.transitionDuration === sec
                        ? 'bg-[#2563EB] text-white'
                        : 'border border-[#E2E8F0] dark:border-[#2D3542] text-[#475569] dark:text-[#94A3B8]'
                    }`}
                  >
                    {sec}s
                  </button>
                ))}

                <div className="h-5 w-px bg-[#E2E8F0] dark:bg-[#2D3542] shrink-0" />

                <button
                  type="button"
                  disabled={itemCount === 0}
                  onClick={onApplyDefaultsAll}
                  className="h-7 px-3 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                >
                  应用到全部
                </button>

                <button
                  type="button"
                  onClick={onOpenDefaultsModal}
                  className="h-7 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>模板设置...</span>
                </button>
              </>
            )}

            {activeTab === 'show' && (
              <>
                <button
                  type="button"
                  disabled={!isLiveBroadcasting && itemCount === 0}
                  onClick={onStartLiveBroadcast}
                  className={`h-7 px-3 rounded text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 ${
                    isLiveBroadcasting
                      ? 'bg-[#16A34A] hover:bg-[#15803D]'
                      : 'bg-[#2563EB] hover:bg-[#1D4ED8]'
                  }`}
                >
                  <Radio className="w-3.5 h-3.5" />
                  <span>{isLiveBroadcasting ? '回到演播' : '开始演播'}</span>
                </button>
                <button
                  type="button"
                  onClick={onPushScreenStandby}
                  className="h-7 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Clock className="w-3.5 h-3.5" />
                  <span>大屏待机</span>
                </button>
                <button
                  type="button"
                  onClick={onOpenStandbyModal}
                  className="h-7 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>待机配置...</span>
                </button>
                {onOpenRecordings && (
                  <button
                    type="button"
                    onClick={onOpenRecordings}
                    className={`h-7 px-3 rounded border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                      activeRecordingCount > 0
                        ? 'border-[#DC2626] bg-[#DC2626] text-white'
                        : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832]'
                    }`}
                  >
                    <Circle
                      className={`w-3 h-3 ${
                        activeRecordingCount > 0 ? 'fill-current' : 'text-[#DC2626]'
                      }`}
                    />
                    <span>{activeRecordingCount > 0 ? `录制中 ${activeRecordingCount}` : '录制'}</span>
                  </button>
                )}
                <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] whitespace-nowrap shrink-0">
                  大屏 {screenCount} 台
                </span>

                <div className="h-5 w-px bg-[#E2E8F0] dark:bg-[#2D3542] shrink-0" />

                <button
                  type="button"
                  disabled={itemCount === 0}
                  onClick={onStartRehearsalFromStart}
                  className="h-7 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] disabled:opacity-40 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>本地排练</span>
                </button>
                <button
                  type="button"
                  disabled={!hasSelection}
                  onClick={onStartRehearsalFromCurrent}
                  className="h-7 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] disabled:opacity-40 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>从当前排练</span>
                </button>
                <button
                  type="button"
                  disabled={!hasSelection}
                  onClick={onSimulateTransition}
                  className="h-7 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] disabled:opacity-40 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>模拟切入</span>
                </button>
                <button
                  type="button"
                  disabled={!hasSelection}
                  onClick={onToggleFallbackTest}
                  className="h-7 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] disabled:opacity-40 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <ShieldAlert className="w-3.5 h-3.5" />
                  <span>兜底测试</span>
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </header>
  );
}
