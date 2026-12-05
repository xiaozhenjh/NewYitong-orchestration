import { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Film,
  Image as ImageIcon,
  Layers,
  Pause,
  Play,
  Plus,
  Redo2,
  Repeat,
  RotateCcw,
  ShieldAlert,
  Square,
  Trash2,
  Undo2,
  Upload,
  Volume2,
  VolumeX,
  GripVertical,
} from 'lucide-react';
import {
  FitMode,
  GlobalDefaults,
  ProgramItem,
  TransitionType,
  createId,
  formatDurationCompact,
  formatTimecode,
  getProgramTypeLabel,
  getTransitionLabel,
} from '../types/program';
import {
  createImageThumbnail,
  extractVideoMetadata,
  saveMediaBlob,
} from '../services/mediaStore';
import { MediaStage } from './MediaStage';

interface StudioPageProps {
  items: ProgramItem[];
  defaults: GlobalDefaults;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onCommitItems: (nextItems: ProgramItem[]) => void;
  onOpenImportPage: () => void;
  onOpenRehearsalPage: () => void;
}

type MobilePane = 'list' | 'preview' | 'inspector';

export function StudioPage({
  items,
  defaults,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onCommitItems,
  onOpenImportPage,
  onOpenRehearsalPage,
}: StudioPageProps) {
  const [selectedId, setSelectedId] = useState<string | null>(items[0]?.id || null);
  const [multiSelectMode, setMultiSelectMode] = useState(false);
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [confirmClear, setConfirmClear] = useState(false);

  // Batch edit bar controls
  const [batchTransition, setBatchTransition] = useState<TransitionType>(defaults.transitionType);
  const [batchTransitionDur, setBatchTransitionDur] = useState<number>(defaults.transitionDuration);
  const [batchVolume, setBatchVolume] = useState<number>(defaults.volume);

  // Drag reorder state
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dropTargetIndex, setDropTargetIndex] = useState<number | null>(null);

  // Isolated Preview State (Never mutates items)
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [previewLoopTest, setPreviewLoopTest] = useState(false);
  const [previewFallbackTest, setPreviewFallbackTest] = useState(false);
  const [previewTransitionSeq, setPreviewTransitionSeq] = useState(0);
  const [previewCurrentSec, setPreviewCurrentSec] = useState(0);
  const [previewEffectiveDur, setPreviewEffectiveDur] = useState(0);
  const [seekReq, setSeekReq] = useState<{ time: number; seq: number } | null>(null);
  const [previewNotice, setPreviewNotice] = useState<string | null>(null);

  // Mobile pane switcher
  const [mobilePane, setMobilePane] = useState<MobilePane>('list');

  // Hidden file inputs
  const videoInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const rebindInputRef = useRef<HTMLInputElement>(null);
  const fallbackInputRef = useRef<HTMLInputElement>(null);
  const insertAfterRef = useRef<number | null>(null);

  // Keep selectedId valid when items change
  useEffect(() => {
    if (items.length === 0) {
      setSelectedId(null);
      return;
    }
    if (!selectedId || !items.some((it) => it.id === selectedId)) {
      setSelectedId(items[0].id);
    }
  }, [items, selectedId]);

  const selectedIndex = items.findIndex((it) => it.id === selectedId);
  const selectedItem = selectedIndex >= 0 ? items[selectedIndex] : null;

  // Reset transient preview state on cue selection change
  useEffect(() => {
    setPreviewPlaying(false);
    setPreviewFallbackTest(false);
    setPreviewNotice(null);
    if (selectedItem) {
      if (selectedItem.type === 'video') {
        const start = selectedItem.startTime || 0;
        const natural = selectedItem.naturalDuration || selectedItem.duration;
        const end = selectedItem.endTime > start ? selectedItem.endTime : natural;
        setPreviewCurrentSec(start);
        setPreviewEffectiveDur(Math.max(0.1, end - start));
      } else {
        setPreviewCurrentSec(0);
        setPreviewEffectiveDur(selectedItem.duration);
      }
    }
  }, [selectedItem?.id]);

  // Image / PPT / Blank timer in isolated preview
  useEffect(() => {
    if (!previewPlaying || !selectedItem || selectedItem.type === 'video') return;
    const dur = Math.max(1, selectedItem.duration);
    const interval = window.setInterval(() => {
      setPreviewCurrentSec((prev) => {
        const next = prev + 0.1;
        if (next >= dur) {
          if (previewLoopTest) {
            setPreviewTransitionSeq((s) => s + 1);
            return 0;
          }
          setPreviewPlaying(false);
          return dur;
        }
        return next;
      });
    }, 100);
    return () => window.clearInterval(interval);
  }, [previewPlaying, selectedItem?.id, selectedItem?.type, selectedItem?.duration, previewLoopTest]);

  // Desktop Keyboard Shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        if (e.shiftKey) {
          e.preventDefault();
          if (canRedo) onRedo();
        } else {
          e.preventDefault();
          if (canUndo) onUndo();
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        if (canRedo) onRedo();
        return;
      }

      if (isInput) return;

      if (e.code === 'Space') {
        e.preventDefault();
        if (selectedItem) {
          setPreviewPlaying((p) => !p);
        }
      } else if (e.key === 'ArrowUp' && items.length > 0) {
        e.preventDefault();
        const nextIdx = Math.max(0, selectedIndex - 1);
        setSelectedId(items[nextIdx].id);
      } else if (e.key === 'ArrowDown' && items.length > 0) {
        e.preventDefault();
        const nextIdx = Math.min(items.length - 1, selectedIndex + 1);
        setSelectedId(items[nextIdx].id);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canUndo, canRedo, onUndo, onRedo, items, selectedIndex, selectedItem]);

  const insertItemsAtTarget = (newItems: ProgramItem[]) => {
    if (newItems.length === 0) return;
    const next = [...items];
    const insertIdx =
      insertAfterRef.current !== null
        ? Math.min(next.length, insertAfterRef.current + 1)
        : next.length;
    insertAfterRef.current = null;
    next.splice(insertIdx, 0, ...newItems);
    onCommitItems(next);
    setSelectedId(newItems[0].id);
  };

  const handleAddVideos = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const created: ProgramItem[] = [];
    for (const file of Array.from(files)) {
      const mediaId = createId('vid');
      await saveMediaBlob(mediaId, file, file.name);
      const { duration, thumbnailDataUrl } = await extractVideoMetadata(file);
      const roundedDur = Math.round(duration * 10) / 10;
      created.push({
        id: createId('cue'),
        name: file.name.replace(/\.[^.]+$/, ''),
        type: 'video',
        mediaId,
        mediaName: file.name,
        thumbnailDataUrl,
        duration: roundedDur,
        naturalDuration: roundedDur,
        startTime: 0,
        endTime: roundedDur,
        loop: false,
        autoNext: true,
        volume: defaults.volume,
        muted: false,
        fitMode: defaults.fitMode,
        bgColor: defaults.bgColor,
        inheritGlobalTransition: true,
        transitionType: defaults.transitionType,
        transitionDuration: defaults.transitionDuration,
        fallbackBgColor: '#000000',
        notes: '',
      });
    }
    insertItemsAtTarget(created);
  };

  const handleAddImages = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const created: ProgramItem[] = [];
    for (const file of Array.from(files)) {
      const mediaId = createId('img');
      await saveMediaBlob(mediaId, file, file.name);
      const thumbnailDataUrl = await createImageThumbnail(file);
      created.push({
        id: createId('cue'),
        name: file.name.replace(/\.[^.]+$/, ''),
        type: 'image',
        mediaId,
        mediaName: file.name,
        thumbnailDataUrl,
        duration: defaults.imageStayDuration,
        startTime: 0,
        endTime: 0,
        loop: false,
        autoNext: true,
        volume: defaults.volume,
        muted: false,
        fitMode: defaults.fitMode,
        bgColor: defaults.bgColor,
        inheritGlobalTransition: true,
        transitionType: defaults.transitionType,
        transitionDuration: defaults.transitionDuration,
        fallbackBgColor: '#000000',
        notes: '',
      });
    }
    insertItemsAtTarget(created);
  };

  const handleAddBlank = () => {
    const blankItem: ProgramItem = {
      id: createId('cue'),
      name: `空白兜底 ${items.length + 1}`,
      type: 'blank',
      duration: defaults.imageStayDuration,
      startTime: 0,
      endTime: 0,
      loop: false,
      autoNext: true,
      volume: defaults.volume,
      muted: false,
      fitMode: defaults.fitMode,
      bgColor: defaults.bgColor,
      inheritGlobalTransition: true,
      transitionType: defaults.transitionType,
      transitionDuration: defaults.transitionDuration,
      fallbackBgColor: defaults.bgColor,
      notes: '',
    };
    insertItemsAtTarget([blankItem]);
  };

  const handleMoveItem = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (index < 0 || target < 0 || target >= items.length) return;
    const next = [...items];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    onCommitItems(next);
  };

  const handleDuplicateItem = (index: number) => {
    if (index < 0 || index >= items.length) return;
    const src = items[index];
    const copy: ProgramItem = {
      ...src,
      id: createId('cue'),
      name: `${src.name} 副本`,
    };
    const next = [...items];
    next.splice(index + 1, 0, copy);
    onCommitItems(next);
    setSelectedId(copy.id);
  };

  const handleDeleteItem = (index: number) => {
    if (index < 0 || index >= items.length) return;
    const removedId = items[index].id;
    const next = items.filter((_, i) => i !== index);
    onCommitItems(next);
    setCheckedIds((prev) => prev.filter((id) => id !== removedId));
    if (next.length > 0) {
      const nextSel = next[Math.min(index, next.length - 1)];
      setSelectedId(nextSel.id);
    } else {
      setSelectedId(null);
    }
  };

  const updateSelectedItem = (patch: Partial<ProgramItem>) => {
    if (!selectedItem) return;
    const next = items.map((it) => (it.id === selectedItem.id ? { ...it, ...patch } : it));
    onCommitItems(next);
  };

  const handleRebindMedia = async (file: File) => {
    if (!selectedItem) return;
    const isVid = file.type.startsWith('video/');
    const mediaId = createId(isVid ? 'vid' : 'img');
    await saveMediaBlob(mediaId, file, file.name);
    if (isVid) {
      const { duration, thumbnailDataUrl } = await extractVideoMetadata(file);
      const roundedDur = Math.round(duration * 10) / 10;
      updateSelectedItem({
        type: 'video',
        mediaId,
        mediaName: file.name,
        thumbnailDataUrl,
        duration: roundedDur,
        naturalDuration: roundedDur,
        startTime: 0,
        endTime: roundedDur,
      });
    } else {
      const thumbnailDataUrl = await createImageThumbnail(file);
      updateSelectedItem({
        type: selectedItem.type === 'ppt' ? 'ppt' : 'image',
        mediaId,
        mediaName: file.name,
        thumbnailDataUrl,
      });
    }
  };

  const handleBindFallbackMedia = async (file: File) => {
    if (!selectedItem) return;
    const fbId = createId('fb');
    await saveMediaBlob(fbId, file, file.name);
    updateSelectedItem({
      fallbackMediaId: fbId,
      fallbackMediaName: file.name,
    });
  };

  // Batch operations
  const toggleCheck = (id: string) => {
    setCheckedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleBatchDelete = () => {
    if (checkedIds.length === 0) return;
    const set = new Set(checkedIds);
    const next = items.filter((it) => !set.has(it.id));
    onCommitItems(next);
    setCheckedIds([]);
  };

  const handleBatchApplyTransition = () => {
    if (checkedIds.length === 0) return;
    const set = new Set(checkedIds);
    const next = items.map((it) =>
      set.has(it.id)
        ? {
            ...it,
            inheritGlobalTransition: false,
            transitionType: batchTransition,
            transitionDuration: batchTransitionDur,
          }
        : it
    );
    onCommitItems(next);
  };

  const handleBatchApplyVolume = () => {
    if (checkedIds.length === 0) return;
    const set = new Set(checkedIds);
    const next = items.map((it) =>
      set.has(it.id) ? { ...it, volume: batchVolume } : it
    );
    onCommitItems(next);
  };

  const renderThumbnail = (item: ProgramItem) => {
    if (item.thumbnailDataUrl) {
      return (
        <img
          src={item.thumbnailDataUrl}
          alt={item.name}
          className="w-14 h-8 rounded object-cover bg-[#0B0D11] shrink-0"
        />
      );
    }
    return (
      <div
        className="w-14 h-8 rounded border border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-center shrink-0"
        style={{ backgroundColor: item.type === 'blank' ? item.bgColor : '#1E293B' }}
      >
        {item.type === 'video' ? (
          <Film className="w-3.5 h-3.5 text-[#94A3B8]" />
        ) : item.type === 'image' || item.type === 'ppt' ? (
          <ImageIcon className="w-3.5 h-3.5 text-[#94A3B8]" />
        ) : (
          <Square className="w-3.5 h-3.5 text-[#94A3B8]" />
        )}
      </div>
    );
  };

  const computeDisplayDuration = (item: ProgramItem) => {
    if (item.type === 'video') {
      const end = item.endTime > 0 ? item.endTime : item.naturalDuration || item.duration;
      return formatDurationCompact(Math.max(0, end - item.startTime));
    }
    return `${item.duration}s`;
  };

  const activeTransitionType = selectedItem
    ? selectedItem.inheritGlobalTransition
      ? defaults.transitionType
      : selectedItem.transitionType
    : defaults.transitionType;

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden pb-14 md:pb-0">
      {/* Mobile Sub-Pane Switcher */}
      <div className="lg:hidden shrink-0 border-b border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#181C22] px-3 py-2 grid grid-cols-3 gap-1.5">
        {(
          [
            { id: 'list', label: '列表' },
            { id: 'preview', label: '预览' },
            { id: 'inspector', label: '参数' },
          ] as { id: MobilePane; label: string }[]
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setMobilePane(tab.id)}
            className={`h-9 rounded text-xs font-medium whitespace-nowrap shrink-0 ${
              mobilePane === tab.id
                ? 'bg-[#2563EB] text-white'
                : 'bg-[#F1F5F9] dark:bg-[#222832] text-[#475569] dark:text-[#94A3B8]'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Hidden File Pickers */}
      <input
        ref={videoInputRef}
        type="file"
        accept="video/*"
        multiple
        className="hidden"
        onChange={(e) => {
          void handleAddVideos(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          void handleAddImages(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={rebindInputRef}
        type="file"
        accept="video/*,image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleRebindMedia(f);
          e.target.value = '';
        }}
      />
      <input
        ref={fallbackInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleBindFallbackMedia(f);
          e.target.value = '';
        }}
      />

      {/* 3-Column Workstation Grid */}
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[360px_1fr_340px]">
        {/* LEFT COLUMN: Cue List */}
        <aside
          className={`${
            mobilePane === 'list' ? 'flex' : 'hidden lg:flex'
          } flex-col min-h-0 border-r border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#181C22]`}
        >
          {/* Add Material Toolbar */}
          <div className="p-3 border-b border-[#E2E8F0] dark:border-[#2D3542] space-y-2 shrink-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => {
                  insertAfterRef.current = null;
                  videoInputRef.current?.click();
                }}
                className="h-8 px-2.5 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>视频</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  insertAfterRef.current = null;
                  imageInputRef.current?.click();
                }}
                className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] hover:bg-[#E2E8F0] dark:hover:bg-[#2D3542] text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>图片</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  insertAfterRef.current = null;
                  handleAddBlank();
                }}
                className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] hover:bg-[#E2E8F0] dark:hover:bg-[#2D3542] text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] whitespace-nowrap shrink-0 cursor-pointer"
              >
                空白页
              </button>

              <button
                type="button"
                onClick={onOpenImportPage}
                className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] hover:bg-[#E2E8F0] dark:hover:bg-[#2D3542] text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] whitespace-nowrap shrink-0 cursor-pointer"
              >
                导入PPT
              </button>
            </div>

            <div className="flex items-center justify-between gap-1.5">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={!canUndo}
                  onClick={onUndo}
                  title="撤销 (Ctrl+Z)"
                  className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] disabled:opacity-40 text-xs text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F3F4F6] flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Undo2 className="w-3.5 h-3.5" />
                  <span>撤销</span>
                </button>
                <button
                  type="button"
                  disabled={!canRedo}
                  onClick={onRedo}
                  title="重做 (Ctrl+Y)"
                  className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] disabled:opacity-40 text-xs text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F3F4F6] flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Redo2 className="w-3.5 h-3.5" />
                  <span>重做</span>
                </button>
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    setMultiSelectMode((m) => !m);
                    setCheckedIds([]);
                  }}
                  className={`h-7 px-2 rounded text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                    multiSelectMode
                      ? 'bg-[#2563EB] text-white'
                      : 'border border-[#E2E8F0] dark:border-[#2D3542] text-[#475569] dark:text-[#94A3B8]'
                  }`}
                >
                  多选
                </button>

                {confirmClear ? (
                  <button
                    type="button"
                    onClick={() => {
                      onCommitItems([]);
                      setConfirmClear(false);
                    }}
                    className="h-7 px-2 rounded bg-[#DC2626] text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    确认清空
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={items.length === 0}
                    onClick={() => setConfirmClear(true)}
                    onMouseLeave={() => setConfirmClear(false)}
                    className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] disabled:opacity-40 text-xs text-[#64748B] dark:text-[#94A3B8] hover:text-[#DC2626] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    清空
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Batch Edit Bar */}
          {multiSelectMode && (
            <div className="p-3 border-b border-[#E2E8F0] dark:border-[#2D3542] bg-[#F1F5F9] dark:bg-[#111418] space-y-2 shrink-0">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setCheckedIds(
                        checkedIds.length === items.length ? [] : items.map((i) => i.id)
                      )
                    }
                    className="h-7 px-2 rounded border border-[#CBD5E1] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {checkedIds.length === items.length ? '取消全选' : '全选'}
                  </button>
                  <span className="text-xs font-mono-tabular text-[#475569] dark:text-[#94A3B8]">
                    已选 {checkedIds.length}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={checkedIds.length === 0}
                  onClick={handleBatchDelete}
                  className="h-7 px-2.5 rounded bg-[#DC2626] disabled:opacity-40 text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                >
                  批量删除
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <select
                  value={batchTransition}
                  onChange={(e) => setBatchTransition(e.target.value as TransitionType)}
                  className="h-7 px-2 rounded bg-[#FFFFFF] dark:bg-[#222832] border border-[#CBD5E1] dark:border-[#2D3542] text-xs flex-1 min-w-0"
                >
                  <option value="fade">淡入淡出</option>
                  <option value="slide">水平滑动</option>
                  <option value="dissolve">交叉溶解</option>
                  <option value="none">直接切换</option>
                </select>
                <input
                  type="number"
                  min={0}
                  max={5}
                  step={0.5}
                  value={batchTransitionDur}
                  onChange={(e) => setBatchTransitionDur(Number(e.target.value) || 0)}
                  className="h-7 w-14 px-2 rounded bg-[#FFFFFF] dark:bg-[#222832] border border-[#CBD5E1] dark:border-[#2D3542] text-xs font-mono-tabular"
                />
                <button
                  type="button"
                  disabled={checkedIds.length === 0}
                  onClick={handleBatchApplyTransition}
                  className="h-7 px-2.5 rounded bg-[#2563EB] disabled:opacity-40 text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                >
                  改转场
                </button>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-xs text-[#475569] dark:text-[#94A3B8] whitespace-nowrap">
                  音量
                </span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={batchVolume}
                  onChange={(e) => setBatchVolume(Number(e.target.value))}
                  className="flex-1 accent-[#2563EB]"
                />
                <span className="text-xs font-mono-tabular w-8 text-right">{batchVolume}</span>
                <button
                  type="button"
                  disabled={checkedIds.length === 0}
                  onClick={handleBatchApplyVolume}
                  className="h-7 px-2.5 rounded bg-[#2563EB] disabled:opacity-40 text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                >
                  改音量
                </button>
              </div>
            </div>
          )}

          {/* Selected Cue Quick Actions */}
          {selectedItem && !multiSelectMode && (
            <div className="px-3 py-2 border-b border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#14181F] flex items-center justify-between gap-1 shrink-0">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={selectedIndex <= 0}
                  onClick={() => handleMoveItem(selectedIndex, -1)}
                  title="上移"
                  className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] disabled:opacity-40 text-xs flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <ArrowUp className="w-3 h-3" />
                  <span>上移</span>
                </button>
                <button
                  type="button"
                  disabled={selectedIndex < 0 || selectedIndex >= items.length - 1}
                  onClick={() => handleMoveItem(selectedIndex, 1)}
                  title="下移"
                  className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] disabled:opacity-40 text-xs flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <ArrowDown className="w-3 h-3" />
                  <span>下移</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    insertAfterRef.current = selectedIndex;
                    videoInputRef.current?.click();
                  }}
                  title="在此项后插入视频"
                  className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] text-xs whitespace-nowrap shrink-0 cursor-pointer"
                >
                  插入
                </button>
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => handleDuplicateItem(selectedIndex)}
                  title="复制"
                  className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] text-xs flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Copy className="w-3 h-3" />
                  <span>复制</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleDeleteItem(selectedIndex)}
                  title="删除"
                  className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] hover:border-[#DC2626] hover:text-[#DC2626] text-xs flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>删除</span>
                </button>
              </div>
            </div>
          )}

          {/* Cue List Items */}
          <div className="flex-1 overflow-y-auto divide-y divide-[#E2E8F0] dark:divide-[#2D3542]">
            {items.length === 0 ? (
              <div className="py-16 px-4 text-center">
                <p className="text-sm font-medium text-[#0F172A] dark:text-[#F3F4F6]">
                  节目列表为空
                </p>
                <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-1">
                  请从上方添加视频、图片或导入 PPT
                </p>
              </div>
            ) : (
              items.map((item, idx) => {
                const isSelected = item.id === selectedId;
                const isChecked = checkedIds.includes(item.id);
                const isDropTarget = dropTargetIndex === idx && dragIndex !== idx;

                return (
                  <div
                    key={item.id}
                    draggable={!multiSelectMode}
                    onDragStart={() => setDragIndex(idx)}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDropTargetIndex(idx);
                    }}
                    onDragLeave={() => {
                      if (dropTargetIndex === idx) setDropTargetIndex(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (dragIndex !== null && dragIndex !== idx) {
                        const next = [...items];
                        const [moved] = next.splice(dragIndex, 1);
                        next.splice(idx, 0, moved);
                        onCommitItems(next);
                      }
                      setDragIndex(null);
                      setDropTargetIndex(null);
                    }}
                    onDragEnd={() => {
                      setDragIndex(null);
                      setDropTargetIndex(null);
                    }}
                    onClick={() => {
                      if (multiSelectMode) {
                        toggleCheck(item.id);
                      } else {
                        setSelectedId(item.id);
                      }
                    }}
                    className={`px-3 py-2.5 flex items-center gap-2.5 cursor-pointer transition-colors ${
                      isDropTarget ? 'border-t-2 border-t-[#2563EB]' : ''
                    } ${
                      isSelected && !multiSelectMode
                        ? 'bg-[#EFF6FF] dark:bg-[#1E293B]'
                        : 'hover:bg-[#F8FAFC] dark:hover:bg-[#1F252E]'
                    }`}
                  >
                    {multiSelectMode ? (
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => toggleCheck(item.id)}
                        onClick={(e) => e.stopPropagation()}
                        className="w-4 h-4 accent-[#2563EB] shrink-0"
                      />
                    ) : (
                      <GripVertical className="w-3.5 h-3.5 text-[#94A3B8] shrink-0 cursor-grab" />
                    )}

                    <span
                      className={`w-5 text-xs font-mono-tabular shrink-0 ${
                        isSelected
                          ? 'text-[#2563EB] font-semibold'
                          : 'text-[#64748B] dark:text-[#94A3B8]'
                      }`}
                    >
                      {String(idx + 1).padStart(2, '0')}
                    </span>

                    {renderThumbnail(item)}

                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium text-[#0F172A] dark:text-[#F3F4F6] truncate">
                        {item.name}
                      </div>
                      <div className="text-xs text-[#64748B] dark:text-[#94A3B8] font-mono-tabular flex items-center gap-1.5">
                        <span>{getProgramTypeLabel(item.type)}</span>
                        <span aria-hidden="true">·</span>
                        <span>{computeDisplayDuration(item)}</span>
                        {item.notes ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>有备注</span>
                          </>
                        ) : null}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </aside>

        {/* CENTER COLUMN: Isolated Preview Window */}
        <main
          className={`${
            mobilePane === 'preview' ? 'flex' : 'hidden lg:flex'
          } flex-col min-h-0 bg-[#F1F5F9] dark:bg-[#111418] p-4 lg:p-5 overflow-y-auto`}
        >
          <div className="flex items-center justify-between gap-3 mb-3 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-sm font-semibold text-[#0F172A] dark:text-[#F3F4F6] truncate">
                {selectedItem ? selectedItem.name : '编排预览'}
              </span>
              {selectedItem && (
                <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] whitespace-nowrap">
                  {getTransitionLabel(activeTransitionType)}
                </span>
              )}
            </div>

            <button
              type="button"
              disabled={items.length === 0}
              onClick={onOpenRehearsalPage}
              className="h-8 px-3 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              <span>排练模拟</span>
            </button>
          </div>

          {/* 16:9 Stage Container */}
          <div className="w-full max-w-4xl mx-auto aspect-video bg-[#0A0C10] border border-[#E2E8F0] dark:border-[#2D3542] rounded-lg overflow-hidden shrink-0">
            <MediaStage
              item={selectedItem}
              defaults={defaults}
              isPlaying={previewPlaying}
              forceFallback={previewFallbackTest}
              transitionTrigger={previewTransitionSeq}
              seekRequest={seekReq}
              onTimeUpdate={(curr, dur) => {
                setPreviewCurrentSec(curr);
                setPreviewEffectiveDur(dur);
              }}
              onEnded={() => setPreviewPlaying(false)}
              onErrorFallback={(msg) => setPreviewNotice(msg)}
            />
          </div>

          {/* Preview Transport & Scrubbing */}
          <div className="w-full max-w-4xl mx-auto mt-3 bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] rounded-lg p-3 space-y-3 shrink-0">
            {selectedItem && (
              <div className="flex items-center gap-3">
                <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] w-14 shrink-0">
                  {formatTimecode(
                    selectedItem.type === 'video'
                      ? Math.max(0, previewCurrentSec - selectedItem.startTime)
                      : previewCurrentSec
                  )}
                </span>
                <input
                  type="range"
                  min={selectedItem.type === 'video' ? selectedItem.startTime : 0}
                  max={
                    selectedItem.type === 'video'
                      ? Math.max(
                          selectedItem.startTime + 0.1,
                          selectedItem.endTime > 0
                            ? selectedItem.endTime
                            : selectedItem.naturalDuration || selectedItem.duration
                        )
                      : Math.max(1, selectedItem.duration)
                  }
                  step={0.1}
                  value={previewCurrentSec}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    setPreviewCurrentSec(val);
                    if (selectedItem.type === 'video') {
                      setSeekReq((prev) => ({ time: val, seq: (prev?.seq || 0) + 1 }));
                    }
                  }}
                  className="flex-1 accent-[#2563EB]"
                />
                <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] w-14 text-right shrink-0">
                  {formatTimecode(previewEffectiveDur)}
                </span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={!selectedItem}
                  onClick={() => setPreviewPlaying((p) => !p)}
                  className="h-9 px-3.5 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {previewPlaying ? (
                    <>
                      <Pause className="w-3.5 h-3.5" />
                      <span>暂停</span>
                    </>
                  ) : (
                    <>
                      <Play className="w-3.5 h-3.5" />
                      <span>播放</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  disabled={!selectedItem}
                  onClick={() => {
                    setPreviewPlaying(false);
                    const resetT =
                      selectedItem?.type === 'video' ? selectedItem.startTime : 0;
                    setPreviewCurrentSec(resetT);
                    if (selectedItem?.type === 'video') {
                      setSeekReq((prev) => ({ time: resetT, seq: (prev?.seq || 0) + 1 }));
                    }
                  }}
                  className="h-9 px-3 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] disabled:opacity-40 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>复位</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={!selectedItem}
                  onClick={() => setPreviewLoopTest((l) => !l)}
                  className={`h-9 px-3 rounded-md border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                    previewLoopTest
                      ? 'border-[#2563EB] bg-[#2563EB] text-white'
                      : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-[#0F172A] dark:text-[#F3F4F6]'
                  }`}
                >
                  <Repeat className="w-3.5 h-3.5" />
                  <span>循环试播</span>
                </button>

                <button
                  type="button"
                  disabled={!selectedItem}
                  onClick={() => setPreviewTransitionSeq((s) => s + 1)}
                  className="h-9 px-3 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] disabled:opacity-40 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>模拟切入</span>
                </button>

                <button
                  type="button"
                  disabled={!selectedItem}
                  onClick={() => setPreviewFallbackTest((f) => !f)}
                  className={`h-9 px-3 rounded-md border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                    previewFallbackTest
                      ? 'border-[#D97706] bg-[#D97706] text-white'
                      : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-[#0F172A] dark:text-[#F3F4F6]'
                  }`}
                >
                  <ShieldAlert className="w-3.5 h-3.5" />
                  <span>兜底测试</span>
                </button>
              </div>
            </div>

            {previewNotice && (
              <div className="text-xs text-[#D97706] font-medium">{previewNotice}</div>
            )}
          </div>
        </main>

        {/* RIGHT COLUMN: Inspector Panel */}
        <aside
          className={`${
            mobilePane === 'inspector' ? 'flex' : 'hidden lg:flex'
          } flex-col min-h-0 border-l border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#181C22] overflow-y-auto`}
        >
          {!selectedItem ? (
            <div className="p-6 text-center text-sm text-[#64748B] dark:text-[#94A3B8]">
              选中节目以配置参数
            </div>
          ) : (
            <div className="divide-y divide-[#E2E8F0] dark:divide-[#2D3542]">
              {/* Basic Info */}
              <div className="p-4 space-y-3">
                <h3 className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
                  基础信息
                </h3>
                <div>
                  <label className="block text-xs text-[#475569] dark:text-[#94A3B8] mb-1">
                    节目名称
                  </label>
                  <input
                    type="text"
                    value={selectedItem.name}
                    onChange={(e) => updateSelectedItem({ name: e.target.value })}
                    className="w-full h-9 px-2.5 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-sm focus:outline-none focus:border-[#2563EB]"
                  />
                </div>

                {selectedItem.type !== 'blank' && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-[#64748B] dark:text-[#94A3B8] truncate">
                      {selectedItem.mediaName || '未关联本地素材'}
                    </span>
                    <button
                      type="button"
                      onClick={() => rebindInputRef.current?.click()}
                      className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Upload className="w-3 h-3" />
                      <span>替换素材</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Type-specific Playback Parameters */}
              {selectedItem.type === 'video' ? (
                <div className="p-4 space-y-3">
                  <h3 className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
                    视频参数
                  </h3>

                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-xs text-[#475569] dark:text-[#94A3B8] mb-1">
                        起始秒数
                      </label>
                      <input
                        type="number"
                        min={0}
                        step={0.5}
                        max={
                          selectedItem.endTime > 0
                            ? Math.max(0, selectedItem.endTime - 0.5)
                            : undefined
                        }
                        value={selectedItem.startTime}
                        onChange={(e) =>
                          updateSelectedItem({
                            startTime: Math.max(0, Number(e.target.value) || 0),
                          })
                        }
                        className="w-full h-8 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-mono-tabular"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[#475569] dark:text-[#94A3B8] mb-1">
                        结束秒数
                      </label>
                      <input
                        type="number"
                        min={selectedItem.startTime + 0.5}
                        step={0.5}
                        max={selectedItem.naturalDuration || undefined}
                        value={selectedItem.endTime}
                        onChange={(e) =>
                          updateSelectedItem({
                            endTime: Math.max(
                              selectedItem.startTime + 0.5,
                              Number(e.target.value) || 0
                            ),
                          })
                        }
                        className="w-full h-8 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-mono-tabular"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-[#0F172A] dark:text-[#F3F4F6]">循环播放</span>
                    <input
                      type="checkbox"
                      checked={selectedItem.loop}
                      onChange={(e) => updateSelectedItem({ loop: e.target.checked })}
                      className="w-4 h-4 accent-[#2563EB]"
                    />
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-[#0F172A] dark:text-[#F3F4F6]">
                      播完切下条
                    </span>
                    <input
                      type="checkbox"
                      checked={selectedItem.autoNext}
                      onChange={(e) => updateSelectedItem({ autoNext: e.target.checked })}
                      className="w-4 h-4 accent-[#2563EB]"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-[#475569] dark:text-[#94A3B8]">
                        音量
                      </span>
                      <button
                        type="button"
                        onClick={() => updateSelectedItem({ muted: !selectedItem.muted })}
                        className="text-xs text-[#475569] dark:text-[#94A3B8] hover:text-[#2563EB] flex items-center gap-1 whitespace-nowrap cursor-pointer"
                      >
                        {selectedItem.muted ? (
                          <>
                            <VolumeX className="w-3.5 h-3.5 text-[#DC2626]" />
                            <span>已静音</span>
                          </>
                        ) : (
                          <>
                            <Volume2 className="w-3.5 h-3.5" />
                            <span className="font-mono-tabular">{selectedItem.volume}%</span>
                          </>
                        )}
                      </button>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      disabled={selectedItem.muted}
                      value={selectedItem.volume}
                      onChange={(e) => updateSelectedItem({ volume: Number(e.target.value) })}
                      className="w-full accent-[#2563EB]"
                    />
                  </div>
                </div>
              ) : (
                <div className="p-4 space-y-3">
                  <h3 className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
                    画面参数
                  </h3>

                  <div>
                    <label className="block text-xs text-[#475569] dark:text-[#94A3B8] mb-1">
                      停留时长（秒）
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={3600}
                      step={1}
                      value={selectedItem.duration}
                      onChange={(e) =>
                        updateSelectedItem({ duration: Math.max(1, Number(e.target.value) || 1) })
                      }
                      className="w-full h-8 px-2.5 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-mono-tabular"
                    />
                  </div>

                  {selectedItem.type !== 'blank' && (
                    <div>
                      <label className="block text-xs text-[#475569] dark:text-[#94A3B8] mb-1">
                        缩放模式
                      </label>
                      <div className="grid grid-cols-2 gap-1.5">
                        {(
                          [
                            { id: 'contain', label: '保持比例' },
                            { id: 'cover', label: '拉伸填充' },
                          ] as { id: FitMode; label: string }[]
                        ).map((mode) => (
                          <button
                            key={mode.id}
                            type="button"
                            onClick={() => updateSelectedItem({ fitMode: mode.id })}
                            className={`h-8 rounded text-xs font-medium whitespace-nowrap cursor-pointer ${
                              selectedItem.fitMode === mode.id
                                ? 'bg-[#2563EB] text-white'
                                : 'bg-[#F1F5F9] dark:bg-[#222832] text-[#475569] dark:text-[#94A3B8]'
                            }`}
                          >
                            {mode.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-[#475569] dark:text-[#94A3B8]">背景填充色</span>
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        value={selectedItem.bgColor}
                        onChange={(e) => updateSelectedItem({ bgColor: e.target.value })}
                        className="w-7 h-7 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-transparent cursor-pointer"
                      />
                      <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                        {selectedItem.bgColor}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {/* Transition Settings */}
              <div className="p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
                    转场效果
                  </h3>
                  <label className="flex items-center gap-1.5 text-xs text-[#475569] dark:text-[#94A3B8] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={selectedItem.inheritGlobalTransition}
                      onChange={(e) =>
                        updateSelectedItem({ inheritGlobalTransition: e.target.checked })
                      }
                      className="w-3.5 h-3.5 accent-[#2563EB]"
                    />
                    <span>继承模板</span>
                  </label>
                </div>

                {!selectedItem.inheritGlobalTransition && (
                  <div className="space-y-2.5">
                    <select
                      value={selectedItem.transitionType}
                      onChange={(e) =>
                        updateSelectedItem({ transitionType: e.target.value as TransitionType })
                      }
                      className="w-full h-8 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs"
                    >
                      <option value="fade">淡入淡出</option>
                      <option value="slide">水平滑动</option>
                      <option value="dissolve">交叉溶解</option>
                      <option value="none">直接切换</option>
                    </select>

                    <div className="flex items-center gap-1.5">
                      {[0.5, 1, 2].map((sec) => (
                        <button
                          key={sec}
                          type="button"
                          onClick={() => updateSelectedItem({ transitionDuration: sec })}
                          className={`h-7 flex-1 rounded text-xs font-mono-tabular whitespace-nowrap cursor-pointer ${
                            selectedItem.transitionDuration === sec
                              ? 'bg-[#2563EB] text-white'
                              : 'bg-[#F1F5F9] dark:bg-[#222832] text-[#475569] dark:text-[#94A3B8]'
                          }`}
                        >
                          {sec}s
                        </button>
                      ))}
                      <input
                        type="number"
                        min={0}
                        max={5}
                        step={0.1}
                        value={selectedItem.transitionDuration}
                        onChange={(e) =>
                          updateSelectedItem({
                            transitionDuration: Math.max(0, Number(e.target.value) || 0),
                          })
                        }
                        className="h-7 w-16 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-mono-tabular"
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Fallback Backup Asset */}
              <div className="p-4 space-y-2.5">
                <h3 className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
                  备用兜底
                </h3>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-[#64748B] dark:text-[#94A3B8] truncate">
                    {selectedItem.fallbackMediaName || '纯色兜底画面'}
                  </span>
                  <button
                    type="button"
                    onClick={() => fallbackInputRef.current?.click()}
                    className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    选择图片
                  </button>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-[#475569] dark:text-[#94A3B8]">兜底纯色</span>
                  <input
                    type="color"
                    value={selectedItem.fallbackBgColor}
                    onChange={(e) => updateSelectedItem({ fallbackBgColor: e.target.value })}
                    className="w-7 h-7 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-transparent cursor-pointer"
                  />
                </div>
              </div>

              {/* Director Notes */}
              <div className="p-4 space-y-2">
                <h3 className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
                  导播备注
                </h3>
                <textarea
                  rows={3}
                  value={selectedItem.notes}
                  onChange={(e) => updateSelectedItem({ notes: e.target.value })}
                  placeholder="例如：主持人话音落再切下一条"
                  className="w-full p-2.5 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs text-[#0F172A] dark:text-[#F3F4F6] placeholder-[#94A3B8] focus:outline-none focus:border-[#2563EB] resize-none"
                />
              </div>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
