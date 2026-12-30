import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  Camera,
  Code2,
  Eye,
  EyeOff,
  Film,
  FolderOpen,
  Grid,
  GripVertical,
  Image as ImageIcon,
  Layers,
  Lock,
  Music,
  Pause,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Repeat,
  RotateCcw,
  ShieldAlert,
  Sliders,
  Square,
  Trash2,
  Type,
  Unlock,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  ChevronLeft,
  ChevronRight,
  FlipHorizontal,
  FlipVertical,
  Split,
  Table2,
} from 'lucide-react';
import {
  FitMode,
  GlobalDefaults,
  LyricSong,
  MediaAsset,
  PptAnimationDef,
  PptAnimationEffect,
  PptAnimationTrigger,
  PptHyperlinkAction,
  PptHyperlinkKind,
  PptTransitionType,
  ProgramItem,
  ProgramLayer,
  ShapePresetKind,
  TableCellData,
  TransitionType,
  buildPptStepBatches,
  createAccompanimentLayerIfNeeded,
  createDefaultCropConfig,
  createId,
  createLayerFromAsset,
  createUniversalShapeLayer,
  createUniversalTableLayer,
  createUniversalTextLayer,
  formatDurationCompact,
  formatTimecode,
  getActivePptSlideLayers,
  getEffectiveCueDuration,
  getLayerPlayEndTime,
  getLayerSourceTypeLabel,
  getLyricSongDurationSec,
  getPptSlideByIndex,
  getPptSlideCount,
  getPptSlideNotes,
  getProgramLayers,
  getProgramTypeLabel,
  getTransitionLabel,
  hasTimedCueDriver,
  resolvePrimaryTimedLayer,
  syncCueItemWithLayers,
} from '../types/program';
import { splitPptDeckToItems } from '../services/pptxParser';
import { ingestFileToAsset } from '../services/mediaLibraryStore';
import {
  DiscoveredMediaDevice,
  enumerateVideoAndAudioDevices,
} from '../services/inputSourceStore';
import { subscribeLyricSongs } from '../services/lyricStore';
import { MediaStage } from './MediaStage';
import { ContextMenu, ContextMenuItem } from './ContextMenu';
import { getMediaRecord, saveMediaBlob } from '../services/mediaStore';
import { loadSavedServerUrl } from '../services/startupConfig';
import {
  getServerHtmlServiceEntryUrl,
  publishHtmlServiceToServer,
  stopHtmlServiceOnServer,
  updateHtmlServiceConfigOnServer,
} from '../services/htmlBundleHelper';
import { sanitizeHtmlSlug } from '../services/htmlBridgeScript';
import { syncClient } from '../services/syncClient';
import { PeerInfo } from '../types/program';
import {
  makeCompositeDeviceKey,
  parseCompositeDeviceKey,
} from '../services/deviceRegistry';

export interface StudioHandle {
  triggerAddVideo: (insertAtIndex?: number) => void;
  triggerAddImage: (insertAtIndex?: number) => void;
  triggerAddBlank: (insertAtIndex?: number) => void;
  triggerMoveUp: () => void;
  triggerMoveDown: () => void;
  triggerDuplicate: () => void;
  triggerDelete: () => void;
  triggerSimulateTransition: () => void;
  triggerToggleFallbackTest: () => void;
}

interface StudioPageProps {
  items: ProgramItem[];
  defaults: GlobalDefaults;
  selectedId: string | null;
  onSelectId: (id: string | null) => void;
  multiSelectMode: boolean;
  checkedIds: string[];
  onToggleCheckId: (id: string) => void;
  onToggleMultiSelect: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onCommitItems: (nextItems: ProgramItem[]) => void;
  onRegisterAssets: (assets: MediaAsset[]) => void;
  onOpenImportModal: (insertAtIndex?: number) => void;
  onOpenMediaLibrary: () => void;
  onOpenInputSourcePanel: () => void;
  onOpenAssetPicker: (targetMode: 'add_layers' | 'create_cue', insertAtIndex?: number) => void;
  onDropAssetOnStage: (assetId: string, xPct: number, yPct: number) => void;
  onDropInputSourceOnStage: (sourceId: string, xPct: number, yPct: number) => void;
  onStartRehearsalAt: (index: number) => void;
  onOpenBatchModal: () => void;
}

type MobilePane = 'list' | 'preview' | 'inspector';
type InspectorTab = 'layer' | 'program';

export const StudioPage = forwardRef<StudioHandle, StudioPageProps>(function StudioPage(
  {
    items,
    defaults,
    selectedId,
    onSelectId,
    multiSelectMode,
    checkedIds,
    onToggleCheckId,
    onToggleMultiSelect,
    canUndo,
    canRedo,
    onUndo,
    onRedo,
    onCommitItems,
    onRegisterAssets,
    onOpenImportModal,
    onOpenMediaLibrary,
    onOpenInputSourcePanel,
    onOpenAssetPicker,
    onDropAssetOnStage,
    onDropInputSourceOnStage,
    onStartRehearsalAt,
    onOpenBatchModal,
  },
  ref
) {
  // Drag reorder state for cues & layers
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dropTargetIndex, setDropTargetIndex] = useState<number | null>(null);
  const [dragLayerIndex, setDragLayerIndex] = useState<number | null>(null);
  const [dropLayerIndex, setDropLayerIndex] = useState<number | null>(null);

  // Layer selection & Inspector tab
  const [selectedLayerId, setSelectedLayerId] = useState<string | null>(null);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('layer');

  // Context menu state (cue list or OBS layer)
  const [ctxMenu, setCtxMenu] = useState<
    | { kind: 'cue'; x: number; y: number; targetIndex: number | null }
    | { kind: 'layer'; x: number; y: number; layerId: string }
    | null
  >(null);

  // Available hardware video devices for quick hot-swapping in inspector
  const [inspectorDevices, setInspectorDevices] = useState<DiscoveredMediaDevice[]>([]);
  const [peers, setPeers] = useState<PeerInfo[]>(() => syncClient.getPeers());
  const [lyricSongs, setLyricSongs] = useState<LyricSong[]>([]);

  useEffect(() => subscribeLyricSongs(setLyricSongs), []);
  useEffect(() => syncClient.subscribePeers(setPeers), []);

  // Isolated Preview State
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [previewLoopTest, setPreviewLoopTest] = useState(false);
  const [previewFallbackTest, setPreviewFallbackTest] = useState(false);
  const [previewTransitionSeq, setPreviewTransitionSeq] = useState(0);
  const [previewCurrentSec, setPreviewCurrentSec] = useState(0);
  const [previewEffectiveDur, setPreviewEffectiveDur] = useState(0);
  const [seekReq, setSeekReq] = useState<{ time: number; seq: number; layerId?: string } | null>(
    null
  );
  const [previewNotice, setPreviewNotice] = useState<string | null>(null);

  // Mobile pane switcher
  const [mobilePane, setMobilePane] = useState<MobilePane>('list');

  // Hidden file pickers
  const videoInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const elementImageInputRef = useRef<HTMLInputElement>(null);
  const fallbackInputRef = useRef<HTMLInputElement>(null);
  const insertAtRef = useRef<number | null>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);

  // Universal shape menu & PPT-only studio navigation state
  const [shapeMenuOpen, setShapeMenuOpen] = useState(false);
  const [activePptSlideIndex, setActivePptSlideIndex] = useState(0);
  const [previewPptStepIndex, setPreviewPptStepIndex] = useState<number | undefined>(undefined);
  const [htmlSvcSlug, setHtmlSvcSlug] = useState('');
  const [htmlSvcPort, setHtmlSvcPort] = useState('');
  const [htmlSvcBusy, setHtmlSvcBusy] = useState(false);
  const [htmlSvcNotice, setHtmlSvcNotice] = useState<string | null>(null);

  const selectedIndex = items.findIndex((it) => it.id === selectedId);
  const selectedItem = selectedIndex >= 0 ? items[selectedIndex] : null;
  const isSelectedPpt = selectedItem?.type === 'ppt';
  const isSelectedDeckPpt = Boolean(
    isSelectedPpt && selectedItem?.pptDeck && selectedItem.pptDeck.slides.length > 0
  );
  const pptSlideCount = isSelectedPpt ? getPptSlideCount(selectedItem) : 0;
  const safePptSlideIdx = isSelectedDeckPpt
    ? Math.max(0, Math.min(Math.max(0, pptSlideCount - 1), activePptSlideIndex))
    : 0;
  const activePptSlide = isSelectedDeckPpt
    ? getPptSlideByIndex(selectedItem, safePptSlideIdx)
    : null;
  const activeLayers = selectedItem
    ? isSelectedDeckPpt
      ? getActivePptSlideLayers(selectedItem, safePptSlideIdx)
      : getProgramLayers(selectedItem)
    : [];
  const selectedLayer =
    activeLayers.find((l) => l.id === selectedLayerId) || activeLayers[0] || null;
  const activePptStepTotal = isSelectedPpt ? buildPptStepBatches(activeLayers).length : 0;

  // Keep selectedLayerId synced with selectedItem & active slide
  useEffect(() => {
    if (!selectedItem) {
      setSelectedLayerId(null);
      return;
    }
    if (activeLayers.length === 0) {
      setSelectedLayerId(null);
      setInspectorTab('program');
      return;
    }
    if (!selectedLayerId || !activeLayers.some((l) => l.id === selectedLayerId)) {
      setSelectedLayerId(activeLayers[0].id);
    }
  }, [selectedItem?.id, safePptSlideIdx, activeLayers.length]);

  // Sync HTML service inspector inputs with active HTML layer
  useEffect(() => {
    setHtmlSvcNotice(null);
    if (selectedLayer?.type === 'html') {
      setHtmlSvcSlug(selectedLayer.htmlConfig?.serviceSlug || '');
      setHtmlSvcPort(
        selectedLayer.htmlConfig?.servicePort && selectedLayer.htmlConfig.servicePort > 0
          ? String(selectedLayer.htmlConfig.servicePort)
          : ''
      );
    } else {
      setHtmlSvcSlug('');
      setHtmlSvcPort('');
    }
  }, [selectedLayer?.id]);

  // Reset transient preview state on cue selection change
  useEffect(() => {
    setPreviewPlaying(false);
    setPreviewFallbackTest(false);
    setPreviewNotice(null);
    setActivePptSlideIndex(0);
    setPreviewPptStepIndex(undefined);
    setShapeMenuOpen(false);
    if (selectedItem) {
      const driver = resolvePrimaryTimedLayer(selectedItem);
      const effDur = getEffectiveCueDuration(selectedItem, lyricSongs, defaults.imageStayDuration);
      if (driver) {
        const start = driver.startTime || 0;
        setPreviewCurrentSec(start);
        setPreviewEffectiveDur(Math.max(0.1, effDur));
      } else {
        setPreviewCurrentSec(0);
        setPreviewEffectiveDur(effDur);
      }
    }
  }, [selectedItem?.id]);

  // Keep effective preview duration updated when linked song/layers change while idle
  useEffect(() => {
    if (!selectedItem || previewPlaying) return;
    const effDur = getEffectiveCueDuration(selectedItem, lyricSongs, defaults.imageStayDuration);
    if (effDur > 0 && Math.abs(previewEffectiveDur - effDur) > 0.25) {
      setPreviewEffectiveDur(effDur);
    }
  }, [selectedItem, lyricSongs, defaults.imageStayDuration, previewPlaying]);

  // Non-timed (image/ppt/blank/text) timer in isolated preview
  useEffect(() => {
    if (!previewPlaying || !selectedItem) return;
    if (hasTimedCueDriver(selectedItem)) return;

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
  }, [previewPlaying, selectedItem?.id, selectedItem?.duration, previewLoopTest, activeLayers.length]);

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

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
        if (inspectorTab === 'layer' && selectedLayer) {
          e.preventDefault();
          duplicateLayer(selectedLayer.id);
          return;
        }
      }

      if (e.code === 'Space') {
        e.preventDefault();
        if (selectedItem) {
          setPreviewPlaying((p) => !p);
        }
      } else if (inspectorTab === 'layer' && selectedLayer && !selectedLayer.locked) {
        const step = e.shiftKey ? 2.5 : 0.5;
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          updateLayer(selectedLayer.id, { x: Math.round((selectedLayer.x - step) * 10) / 10 });
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          updateLayer(selectedLayer.id, { x: Math.round((selectedLayer.x + step) * 10) / 10 });
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          updateLayer(selectedLayer.id, { y: Math.round((selectedLayer.y - step) * 10) / 10 });
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          updateLayer(selectedLayer.id, { y: Math.round((selectedLayer.y + step) * 10) / 10 });
        } else if (e.key === 'Delete') {
          e.preventDefault();
          removeLayer(selectedLayer.id);
        }
      } else {
        if (e.key === 'ArrowUp' && items.length > 0) {
          e.preventDefault();
          const nextIdx = Math.max(0, selectedIndex - 1);
          onSelectId(items[nextIdx].id);
        } else if (e.key === 'ArrowDown' && items.length > 0) {
          e.preventDefault();
          const nextIdx = Math.min(items.length - 1, selectedIndex + 1);
          onSelectId(items[nextIdx].id);
        } else if (e.key === 'Delete' && selectedIndex >= 0) {
          e.preventDefault();
          handleDeleteItem(selectedIndex);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    canUndo,
    canRedo,
    onUndo,
    onRedo,
    items,
    selectedIndex,
    selectedItem,
    inspectorTab,
    selectedLayer,
  ]);

  const insertItemsAt = (newItems: ProgramItem[], explicitIdx?: number | null) => {
    if (newItems.length === 0) return;
    const next = [...items];
    const targetIdx =
      explicitIdx !== undefined && explicitIdx !== null
        ? Math.max(0, Math.min(next.length, explicitIdx))
        : next.length;
    next.splice(targetIdx, 0, ...newItems);
    onCommitItems(next);
    onSelectId(newItems[0].id);
  };

  const assetToProgramItem = (asset: MediaAsset): ProgramItem => {
    const isTimed = asset.type === 'video' || asset.type === 'audio' || asset.type === 'song';
    const dur = isTimed
      ? asset.duration || asset.songData?.durationSec || 180
      : defaults.imageStayDuration;
    const layer = createLayerFromAsset(asset, defaults, true);
    const layers: ProgramLayer[] = [layer];
    if (asset.type === 'song') {
      const accom = createAccompanimentLayerIfNeeded({
        existingLayers: layers,
        title: asset.name,
        mediaId: asset.accompanimentMediaId || asset.mediaId,
        mediaName: asset.accompanimentMediaName || asset.fileName,
        durationSec: dur,
        defaults,
        assetId: asset.id,
      });
      if (accom) layers.push(accom);
    }
    const baseItem: ProgramItem = {
      id: createId('cue'),
      name: asset.name,
      type: asset.type === 'image' ? 'image' : 'video',
      mediaId: asset.mediaId,
      mediaName: asset.fileName,
      thumbnailDataUrl: asset.thumbnailDataUrl,
      duration: dur,
      naturalDuration: isTimed ? dur : undefined,
      startTime: 0,
      endTime: isTimed ? dur : 0,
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
      layers,
    };
    return syncCueItemWithLayers(baseItem, layers, lyricSongs, defaults);
  };

  const handleAddFilesAsCues = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const idx = insertAtRef.current;
    insertAtRef.current = null;
    const assets: MediaAsset[] = [];
    for (const f of Array.from(files)) {
      const a = await ingestFileToAsset(f);
      if (a) assets.push(a);
    }
    if (assets.length === 0) return;
    onRegisterAssets(assets);
    const created = assets.map(assetToProgramItem);
    insertItemsAt(created, idx);
  };

  const handleDropFilesOnStage = async (
    files: FileList,
    xPct: number,
    yPct: number
  ) => {
    if (!selectedItem) return;
    const assets: MediaAsset[] = [];
    for (const f of Array.from(files)) {
      const a = await ingestFileToAsset(f);
      if (a) assets.push(a);
    }
    if (assets.length === 0) return;
    onRegisterAssets(assets);

    const existingLayers = getProgramLayers(selectedItem);
    const newLayers: ProgramLayer[] = [];
    assets.forEach((asset, i) => {
      const isEmptyCanvas = existingLayers.length === 0 && i === 0;
      const layer = createLayerFromAsset(asset, defaults, isEmptyCanvas);
      if (!isEmptyCanvas) {
        layer.x = Math.min(70, xPct + i * 3);
        layer.y = Math.min(70, yPct + i * 3);
        layer.width = 40;
        layer.height = 40;
      }
      newLayers.push(layer);
      if (asset.type === 'song') {
        const accom = createAccompanimentLayerIfNeeded({
          existingLayers: [...newLayers, ...existingLayers],
          title: asset.name,
          mediaId: asset.accompanimentMediaId || asset.mediaId,
          mediaName: asset.accompanimentMediaName || asset.fileName,
          durationSec: asset.duration || asset.songData?.durationSec,
          defaults,
          assetId: asset.id,
        });
        if (accom) newLayers.push(accom);
      }
    });

    const combined = [...newLayers, ...existingLayers];
    commitLayersForSelected(combined);
    setSelectedLayerId(newLayers[0].id);
    setInspectorTab('layer');
  };

  const handleAddBlank = (insertAtIndex?: number) => {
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
      layers: [],
    };
    insertItemsAt([blankItem], insertAtIndex);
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
    const copiedLayers = getProgramLayers(src).map((l) => ({
      ...l,
      id: createId('lyr'),
    }));
    const copy: ProgramItem = {
      ...src,
      id: createId('cue'),
      name: `${src.name} 副本`,
      layers: copiedLayers,
    };
    const next = [...items];
    next.splice(index + 1, 0, copy);
    onCommitItems(next);
    onSelectId(copy.id);
  };

  const handleDeleteItem = (index: number) => {
    if (index < 0 || index >= items.length) return;
    const next = items.filter((_, i) => i !== index);
    onCommitItems(next);
    if (next.length > 0) {
      const nextSel = next[Math.min(index, next.length - 1)];
      onSelectId(nextSel.id);
    } else {
      onSelectId(null);
    }
  };

  useImperativeHandle(ref, () => ({
    triggerAddVideo: (idx?: number) => {
      insertAtRef.current = idx ?? null;
      videoInputRef.current?.click();
    },
    triggerAddImage: (idx?: number) => {
      insertAtRef.current = idx ?? null;
      imageInputRef.current?.click();
    },
    triggerAddBlank: (idx?: number) => handleAddBlank(idx),
    triggerMoveUp: () => handleMoveItem(selectedIndex, -1),
    triggerMoveDown: () => handleMoveItem(selectedIndex, 1),
    triggerDuplicate: () => handleDuplicateItem(selectedIndex),
    triggerDelete: () => handleDeleteItem(selectedIndex),
    triggerSimulateTransition: () => setPreviewTransitionSeq((s) => s + 1),
    triggerToggleFallbackTest: () => setPreviewFallbackTest((f) => !f),
  }));

  const updateSelectedItem = (patch: Partial<ProgramItem>) => {
    if (!selectedItem) return;
    const next = items.map((it) => (it.id === selectedItem.id ? { ...it, ...patch } : it));
    onCommitItems(next);
  };

  const commitLayersForSelected = (nextLayers: ProgramLayer[]) => {
    if (!selectedItem) return;
    if (selectedItem.type === 'ppt' && selectedItem.pptDeck && selectedItem.pptDeck.slides.length > 0) {
      const nextSlides = selectedItem.pptDeck.slides.map((s, idx) =>
        idx === safePptSlideIdx ? { ...s, layers: nextLayers } : s
      );
      updateSelectedItem({
        pptDeck: { ...selectedItem.pptDeck, slides: nextSlides },
      });
      return;
    }
    if (selectedItem.type === 'ppt') {
      updateSelectedItem({ layers: nextLayers });
      return;
    }
    const synced = syncCueItemWithLayers(selectedItem, nextLayers, lyricSongs, defaults);
    if (!synced.thumbnailDataUrl && nextLayers.length > 0) {
      const thumb = nextLayers.find((l) => l.thumbnailDataUrl)?.thumbnailDataUrl;
      if (thumb) synced.thumbnailDataUrl = thumb;
    }
    updateSelectedItem(synced);
  };

  const getEditableLayersForSelected = (): ProgramLayer[] => {
    if (!selectedItem) return [];
    if (selectedItem.type === 'ppt' && selectedItem.pptDeck && selectedItem.pptDeck.slides.length > 0) {
      return getActivePptSlideLayers(selectedItem, safePptSlideIdx);
    }
    return getProgramLayers(selectedItem);
  };

  const updateActivePptSlideMeta = (patch: {
    notes?: string;
    bgColor?: string;
    transition?: { type: PptTransitionType; durationMs: number };
  }) => {
    if (!selectedItem || selectedItem.type !== 'ppt') return;
    if (selectedItem.pptDeck && selectedItem.pptDeck.slides.length > 0) {
      const nextSlides = selectedItem.pptDeck.slides.map((s, idx) =>
        idx === safePptSlideIdx
          ? {
              ...s,
              ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
              ...(patch.bgColor !== undefined ? { bgColor: patch.bgColor } : {}),
              ...(patch.transition !== undefined ? { transition: patch.transition } : {}),
            }
          : s
      );
      updateSelectedItem({
        notes: safePptSlideIdx === 0 && patch.notes !== undefined ? patch.notes : selectedItem.notes,
        pptDeck: { ...selectedItem.pptDeck, slides: nextSlides },
      });
    } else {
      updateSelectedItem({
        ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
        ...(patch.bgColor !== undefined ? { bgColor: patch.bgColor } : {}),
        pptMeta: selectedItem.pptMeta
          ? {
              ...selectedItem.pptMeta,
              ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
              ...(patch.transition !== undefined ? { pptTransition: patch.transition } : {}),
            }
          : undefined,
      });
    }
  };

  const handleLayerMetadataDuration = (layerId: string, naturalDuration: number) => {
    if (!selectedItem || !Number.isFinite(naturalDuration) || naturalDuration <= 0) return;
    const current = getEditableLayersForSelected();
    const target = current.find((l) => l.id === layerId);
    if (!target) return;
    const nextEnd =
      target.customTrimmed && target.endTime > target.startTime
        ? Math.min(target.endTime, naturalDuration)
        : naturalDuration;
    if (
      Math.abs((target.naturalDuration || 0) - naturalDuration) <= 0.3 &&
      Math.abs((target.endTime || 0) - nextEnd) <= 0.3
    ) {
      return;
    }
    const nextLayers = current.map((l) =>
      l.id === layerId ? { ...l, naturalDuration, endTime: nextEnd } : l
    );
    commitLayersForSelected(nextLayers);
  };

  const updateLayer = (layerId: string, patch: Partial<ProgramLayer>) => {
    if (!selectedItem) return;
    const current = getEditableLayersForSelected();
    const nextLayers = current.map((l) => (l.id === layerId ? { ...l, ...patch } : l));
    commitLayersForSelected(nextLayers);
  };

  const handleUpdateLayerInlineText = (layerId: string, nextText: string) => {
    if (!selectedItem) return;
    const current = getEditableLayersForSelected();
    const target = current.find((l) => l.id === layerId);
    if (!target) return;
    if (target.type === 'text') {
      updateLayer(layerId, {
        name: nextText.trim() ? nextText.trim().slice(0, 18) : target.name,
        textConfig: {
          content: nextText,
          color: target.textConfig?.color || '#FFFFFF',
          bgColor: target.textConfig?.bgColor || 'transparent',
          size: target.textConfig?.size || 42,
          scroll: target.textConfig?.scroll ?? false,
          alignment: target.textConfig?.alignment || 'center',
          verticalAlign: target.textConfig?.verticalAlign || 'middle',
          bold: target.textConfig?.bold,
          italic: target.textConfig?.italic,
          underline: target.textConfig?.underline,
          fontFamily: target.textConfig?.fontFamily,
          lineHeight: target.textConfig?.lineHeight,
          paddingPx: target.textConfig?.paddingPx,
          richText: undefined,
        },
      });
    } else if (target.type === 'shape') {
      updateLayer(layerId, {
        name: nextText.trim() ? nextText.trim().slice(0, 18) : target.name,
        shapeConfig: {
          ...(target.shapeConfig || { preset: 'rect' }),
          text: nextText,
          richText: undefined,
        },
      });
    }
  };

  const appendUniversalLayer = (layer: ProgramLayer) => {
    if (!selectedItem) return;
    const existing = getEditableLayersForSelected();
    const next = selectedItem.type === 'ppt' ? [...existing, layer] : [layer, ...existing];
    commitLayersForSelected(next);
    setSelectedLayerId(layer.id);
    setInspectorTab('layer');
  };

  const addElementImageFiles = async (files: FileList | null) => {
    if (!selectedItem || !files || files.length === 0) return;
    const assets: MediaAsset[] = [];
    for (const f of Array.from(files)) {
      const a = await ingestFileToAsset(f);
      if (a) assets.push(a);
    }
    if (assets.length === 0) return;
    onRegisterAssets(assets);
    const existing = getEditableLayersForSelected();
    const added = assets.map((asset, i) => {
      const l = createLayerFromAsset(asset, defaults, false);
      l.x = 20 + i * 3;
      l.y = 20 + i * 3;
      l.width = 40;
      l.height = 40;
      return l;
    });
    const next = selectedItem.type === 'ppt' ? [...existing, ...added] : [...added, ...existing];
    commitLayersForSelected(next);
    setSelectedLayerId(added[0].id);
    setInspectorTab('layer');
  };

  const handleSplitCurrentPptDeck = () => {
    if (!selectedItem || !selectedItem.pptDeck || selectedIndex < 0) return;
    const splitItems = splitPptDeckToItems(selectedItem.pptDeck, defaults);
    if (splitItems.length === 0) return;
    const next = [...items];
    next.splice(selectedIndex, 1, ...splitItems);
    onCommitItems(next);
    onSelectId(splitItems[0].id);
    setActivePptSlideIndex(0);
    setPreviewPptStepIndex(undefined);
    setPreviewNotice(`已拆分为 ${splitItems.length} 个独立 PPT 节目`);
  };

  const addColorBlockLayer = () => {
    if (!selectedItem) return;
    const existing = getEditableLayersForSelected();
    const newLayer: ProgramLayer = {
      id: createId('lyr'),
      name: `色块 ${existing.length + 1}`,
      type: 'color',
      x: existing.length === 0 ? 0 : 20,
      y: existing.length === 0 ? 0 : 20,
      width: existing.length === 0 ? 100 : 40,
      height: existing.length === 0 ? 100 : 40,
      opacity: 100,
      visible: true,
      locked: false,
      fitMode: 'contain',
      color: '#1E293B',
      startTime: 0,
      endTime: 0,
      loop: false,
      volume: 85,
      muted: false,
    };
    const next = selectedItem.type === 'ppt' ? [...existing, newLayer] : [newLayer, ...existing];
    commitLayersForSelected(next);
    setSelectedLayerId(newLayer.id);
    setInspectorTab('layer');
  };

  const moveLayerOrder = (layerId: string, mode: 'up' | 'down' | 'top' | 'bottom') => {
    if (!selectedItem) return;
    const list = [...getEditableLayersForSelected()];
    const idx = list.findIndex((l) => l.id === layerId);
    if (idx < 0) return;
    const [target] = list.splice(idx, 1);
    if (mode === 'top') list.unshift(target);
    else if (mode === 'bottom') list.push(target);
    else if (mode === 'up') list.splice(Math.max(0, idx - 1), 0, target);
    else list.splice(Math.min(list.length, idx + 1), 0, target);
    commitLayersForSelected(list);
  };

  const duplicateLayer = (layerId: string) => {
    if (!selectedItem) return;
    const list = [...getEditableLayersForSelected()];
    const idx = list.findIndex((l) => l.id === layerId);
    if (idx < 0) return;
    const src = list[idx];
    const copy: ProgramLayer = {
      ...src,
      id: createId('lyr'),
      name: `${src.name} 副本`,
      x: Math.min(80, src.x + 4),
      y: Math.min(80, src.y + 4),
    };
    list.splice(idx, 0, copy);
    commitLayersForSelected(list);
    setSelectedLayerId(copy.id);
  };

  const removeLayer = (layerId: string) => {
    if (!selectedItem) return;
    const current = getEditableLayersForSelected();
    const removed = current.find((l) => l.id === layerId);
    let list = current.filter((l) => l.id !== layerId);
    if (removed?.type === 'audio') {
      list = list.map((l) => {
        if (l.type !== 'lyric' || !l.lyricConfig) return l;
        const bound = lyricSongs.find((s) => s.id === l.lyricConfig?.songId) || l.lyricConfig.songSnapshot;
        const matchesRemovedAudio =
          (removed.mediaId && (l.mediaId === removed.mediaId || bound?.mediaId === removed.mediaId)) ||
          (bound?.title && removed.name === `${bound.title} 伴奏`);
        if (!matchesRemovedAudio) return l;
        return {
          ...l,
          lyricConfig: {
            ...l.lyricConfig,
            accompanimentDisabled: true,
          },
        };
      });
    }
    commitLayersForSelected(list);
    setSelectedLayerId(list[0]?.id || null);
  };

  const applyLayerPreset = (
    layerId: string,
    preset: 'full' | 'center' | 'left' | 'right' | 'pip'
  ) => {
    switch (preset) {
      case 'full':
        updateLayer(layerId, { x: 0, y: 0, width: 100, height: 100 });
        break;
      case 'center':
        updateLayer(layerId, { x: 15, y: 15, width: 70, height: 70 });
        break;
      case 'left':
        updateLayer(layerId, { x: 0, y: 0, width: 50, height: 100 });
        break;
      case 'right':
        updateLayer(layerId, { x: 50, y: 0, width: 50, height: 100 });
        break;
      case 'pip':
        updateLayer(layerId, { x: 66, y: 62, width: 30, height: 30 });
        break;
    }
  };

  const handleBindFallbackMedia = async (file: File) => {
    if (!selectedItem) return;
    const fbId = createId('fb');
    await saveMediaBlob(fbId, file, file.name);
    void syncClient.syncRawMediaToServerAndPeers(
      fbId,
      file.name,
      file.type || 'application/octet-stream',
      file
    );
    updateSelectedItem({
      fallbackMediaId: fbId,
      fallbackMediaName: file.name,
    });
  };

  const buildCueContextMenu = (idx: number | null): ContextMenuItem[] => {
    if (idx === null || idx < 0 || idx >= items.length) {
      return [
        {
          id: 'open-lib',
          label: '从素材库添加...',
          onClick: onOpenMediaLibrary,
        },
        {
          id: 'add-video',
          label: '上传视频...',
          onClick: () => {
            insertAtRef.current = null;
            videoInputRef.current?.click();
          },
        },
        {
          id: 'add-image',
          label: '上传图片...',
          onClick: () => {
            insertAtRef.current = null;
            imageInputRef.current?.click();
          },
        },
        {
          id: 'add-blank',
          label: '新建空白页',
          onClick: () => handleAddBlank(),
        },
        {
          id: 'import-pptx',
          label: '导入 PPTX...',
          onClick: () => onOpenImportModal(),
        },
        { id: 'div-1', divider: true },
        {
          id: 'toggle-multi',
          label: multiSelectMode ? '退出多选' : '开启多选模式',
          onClick: onToggleMultiSelect,
        },
      ];
    }

    const item = items[idx];
    return [
      {
        id: 'rehearse-here',
        label: '从此处排练',
        onClick: () => onStartRehearsalAt(idx),
      },
      {
        id: 'sim-transition',
        label: '模拟切入预览',
        onClick: () => {
          onSelectId(item.id);
          setPreviewTransitionSeq((s) => s + 1);
        },
      },
      { id: 'div-a', divider: true },
      {
        id: 'insert-before',
        label: '在上方插入',
        children: [
          {
            id: 'ins-b-vid',
            label: '视频...',
            onClick: () => {
              insertAtRef.current = idx;
              videoInputRef.current?.click();
            },
          },
          {
            id: 'ins-b-img',
            label: '图片...',
            onClick: () => {
              insertAtRef.current = idx;
              imageInputRef.current?.click();
            },
          },
          {
            id: 'ins-b-blank',
            label: '空白页',
            onClick: () => handleAddBlank(idx),
          },
          {
            id: 'ins-b-pptx',
            label: '导入 PPTX...',
            onClick: () => onOpenImportModal(idx),
          },
        ],
      },
      {
        id: 'insert-after',
        label: '在下方插入',
        children: [
          {
            id: 'ins-a-vid',
            label: '视频...',
            onClick: () => {
              insertAtRef.current = idx + 1;
              videoInputRef.current?.click();
            },
          },
          {
            id: 'ins-a-img',
            label: '图片...',
            onClick: () => {
              insertAtRef.current = idx + 1;
              imageInputRef.current?.click();
            },
          },
          {
            id: 'ins-a-blank',
            label: '空白页',
            onClick: () => handleAddBlank(idx + 1),
          },
          {
            id: 'ins-a-pptx',
            label: '导入 PPTX...',
            onClick: () => onOpenImportModal(idx + 1),
          },
        ],
      },
      { id: 'div-b', divider: true },
      {
        id: 'move-up',
        label: '上移一项',
        disabled: idx <= 0,
        onClick: () => handleMoveItem(idx, -1),
      },
      {
        id: 'move-down',
        label: '下移一项',
        disabled: idx >= items.length - 1,
        onClick: () => handleMoveItem(idx, 1),
      },
      {
        id: 'duplicate',
        label: '复制节目',
        onClick: () => handleDuplicateItem(idx),
      },
      {
        id: 'rename',
        label: '编辑参数',
        onClick: () => {
          onSelectId(item.id);
          setInspectorTab('program');
          setMobilePane('inspector');
          window.setTimeout(() => {
            nameInputRef.current?.focus();
            nameInputRef.current?.select();
          }, 40);
        },
      },
      {
        id: 'toggle-auto-next',
        label: item.autoNext ? '设为不自动切换' : '设为播完自动切换',
        onClick: () =>
          onCommitItems(
            items.map((it, i) =>
              i === idx ? { ...it, autoNext: !item.autoNext } : it
            )
          ),
      },
      { id: 'div-c', divider: true },
      {
        id: 'delete',
        label: '删除',
        shortcut: 'Del',
        danger: true,
        onClick: () => handleDeleteItem(idx),
      },
    ];
  };

  const buildLayerContextMenu = (layerId: string): ContextMenuItem[] => {
    const layerIdx = activeLayers.findIndex((l) => l.id === layerId);
    const layer = layerIdx >= 0 ? activeLayers[layerIdx] : null;
    if (!layer) return [];

    return [
      {
        id: 'lyr-layout',
        label: '画布布局',
        children: [
          {
            id: 'preset-full',
            label: '铺满全屏',
            onClick: () => applyLayerPreset(layerId, 'full'),
          },
          {
            id: 'preset-center',
            label: '居中缩放',
            onClick: () => applyLayerPreset(layerId, 'center'),
          },
          {
            id: 'preset-left',
            label: '左半屏',
            onClick: () => applyLayerPreset(layerId, 'left'),
          },
          {
            id: 'preset-right',
            label: '右半屏',
            onClick: () => applyLayerPreset(layerId, 'right'),
          },
          {
            id: 'preset-pip',
            label: '右下角画中画',
            onClick: () => applyLayerPreset(layerId, 'pip'),
          },
        ],
      },
      {
        id: 'lyr-order',
        label: '图层层级',
        children: [
          {
            id: 'ord-top',
            label: '置于顶层',
            disabled: layerIdx <= 0,
            onClick: () => moveLayerOrder(layerId, 'top'),
          },
          {
            id: 'ord-up',
            label: '上移一层',
            disabled: layerIdx <= 0,
            onClick: () => moveLayerOrder(layerId, 'up'),
          },
          {
            id: 'ord-down',
            label: '下移一层',
            disabled: layerIdx >= activeLayers.length - 1,
            onClick: () => moveLayerOrder(layerId, 'down'),
          },
          {
            id: 'ord-bot',
            label: '置于底层',
            disabled: layerIdx >= activeLayers.length - 1,
            onClick: () => moveLayerOrder(layerId, 'bottom'),
          },
        ],
      },
      { id: 'div-l1', divider: true },
      {
        id: 'lyr-vis',
        label: layer.visible ? '隐藏图层' : '显示图层',
        onClick: () => updateLayer(layerId, { visible: !layer.visible }),
      },
      {
        id: 'lyr-lock',
        label: layer.locked ? '解锁位置' : '锁定位置',
        onClick: () => updateLayer(layerId, { locked: !layer.locked }),
      },
      {
        id: 'lyr-dup',
        label: '复制图层',
        onClick: () => duplicateLayer(layerId),
      },
      { id: 'div-l2', divider: true },
      {
        id: 'lyr-del',
        label: '移除图层',
        danger: true,
        onClick: () => removeLayer(layerId),
      },
    ];
  };

  const renderThumbnail = (item: ProgramItem) => {
    if (item.thumbnailDataUrl) {
      return (
        <img
          src={item.thumbnailDataUrl}
          alt={item.name}
          className="w-12 h-7 rounded object-cover bg-[#0B0D11] shrink-0"
        />
      );
    }
    return (
      <div
        className="w-12 h-7 rounded border border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-center shrink-0"
        style={{ backgroundColor: item.type === 'blank' ? item.bgColor : '#1E293B' }}
      >
        {item.type === 'video' ? (
          <Film className="w-3.5 h-3.5 text-[#94A3B8]" />
        ) : item.type === 'image' || item.type === 'ppt' ? (
          <ImageIcon className="w-3.5 h-3.5 text-[#94A3B8]" />
        ) : item.type === 'html' ? (
          <Code2 className="w-3.5 h-3.5 text-[#2563EB]" />
        ) : (
          <Square className="w-3.5 h-3.5 text-[#94A3B8]" />
        )}
      </div>
    );
  };

  const computeDisplayDuration = (item: ProgramItem) => {
    if (hasTimedCueDriver(item)) {
      return formatDurationCompact(
        getEffectiveCueDuration(item, lyricSongs, defaults.imageStayDuration)
      );
    }
    return `${item.duration}s`;
  };

  const activeTransitionType = selectedItem
    ? selectedItem.inheritGlobalTransition
      ? defaults.transitionType
      : selectedItem.transitionType
    : defaults.transitionType;

  const selectedHasTimedDriver = selectedItem ? hasTimedCueDriver(selectedItem) : false;

  const primaryVideoLayer =
    activeLayers.find(
      (l) => l.visible && (l.type === 'video' || l.type === 'audio') && l.id === selectedLayerId
    ) ||
    resolvePrimaryTimedLayer(selectedItem, selectedLayerId) ||
    null;

  const primaryTimedLayer =
    resolvePrimaryTimedLayer(selectedItem, selectedLayerId) ||
    activeLayers.find((l) => l.visible && l.type === 'lyric') ||
    null;

  const sliderEffectiveDuration = selectedItem
    ? Math.max(
        1,
        previewEffectiveDur > 0
          ? previewEffectiveDur
          : getEffectiveCueDuration(selectedItem, lyricSongs, defaults.imageStayDuration)
      )
    : 1;

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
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
          void handleAddFilesAsCues(e.target.files);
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
          void handleAddFilesAsCues(e.target.files);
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

      {/* 3-Column OBS-inspired Studio Workstation */}
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[340px_1fr_320px]">
        {/* LEFT COLUMN: Stacked Cues (Scenes) + Layers (Sources) */}
        <aside
          className={`${
            mobilePane === 'list' ? 'flex' : 'hidden lg:flex'
          } flex-col min-h-0 border-r border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#181C22]`}
        >
          {/* TOP HALF: Cue / Scene List */}
          <div className="flex-[55] min-h-0 flex flex-col border-b border-[#E2E8F0] dark:border-[#2D3542]">
            <div className="h-10 px-3 border-b border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-[#0F172A] dark:text-[#F3F4F6]">
                  节目列表
                </span>
                <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                  {items.length}
                </span>
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    insertAtRef.current = null;
                    handleAddBlank();
                  }}
                  title="新建空白节目"
                  className="h-7 px-2 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  <span>新建空白</span>
                </button>
                <button
                  type="button"
                  onClick={() => onOpenAssetPicker('create_cue')}
                  title="从素材库选择素材新建节目"
                  className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                >
                  从素材建
                </button>
                <button
                  type="button"
                  onClick={() => onOpenImportModal()}
                  className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                >
                  PPT
                </button>
                {multiSelectMode && checkedIds.length > 0 && (
                  <button
                    type="button"
                    onClick={onOpenBatchModal}
                    className="h-7 px-2 rounded bg-[#2563EB] text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    批改
                  </button>
                )}
              </div>
            </div>

            <div
              className="flex-1 overflow-y-auto divide-y divide-[#E2E8F0] dark:divide-[#2D3542]"
              onContextMenu={(e) => {
                if (e.target === e.currentTarget) {
                  e.preventDefault();
                  setCtxMenu({ kind: 'cue', x: e.clientX, y: e.clientY, targetIndex: null });
                }
              }}
            >
              {items.length === 0 ? (
                <div
                  className="h-full min-h-[160px] flex flex-col items-center justify-center p-4 text-center"
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setCtxMenu({ kind: 'cue', x: e.clientX, y: e.clientY, targetIndex: null });
                  }}
                >
                  <p className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6]">
                    暂无节目
                  </p>
                  <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-1">
                    右键或使用上方工具栏添加
                  </p>
                </div>
              ) : (
                items.map((item, idx) => {
                  const isSelected = item.id === selectedId;
                  const isChecked = checkedIds.includes(item.id);
                  const isDropTarget = dropTargetIndex === idx && dragIndex !== idx;
                  const layerCount = getProgramLayers(item).length;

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
                          onToggleCheckId(item.id);
                        } else {
                          onSelectId(item.id);
                        }
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        onSelectId(item.id);
                        setCtxMenu({ kind: 'cue', x: e.clientX, y: e.clientY, targetIndex: idx });
                      }}
                      className={`px-3 py-2 flex items-center gap-2 cursor-pointer transition-colors ${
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
                          onChange={() => onToggleCheckId(item.id)}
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
                        <div className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] truncate">
                          {item.name}
                        </div>
                        <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] font-mono-tabular flex items-center gap-1.5">
                          <span>{getProgramTypeLabel(item.type)}</span>
                          <span aria-hidden="true">·</span>
                          <span>{computeDisplayDuration(item)}</span>
                          {layerCount > 1 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{layerCount}层</span>
                            </>
                          )}
                          {!item.autoNext && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>手动切</span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* BOTTOM HALF: OBS Sources / Layers for Selected Cue */}
          <div className="flex-[45] min-h-0 flex flex-col">
            <div className="h-10 px-3 border-b border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-between gap-2 shrink-0 bg-[#F8FAFC] dark:bg-[#14181F]">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-[#0F172A] dark:text-[#F3F4F6]">
                  图层来源
                </span>
                {selectedItem && (
                  <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                    {activeLayers.length}
                  </span>
                )}
              </div>

              {selectedItem && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={onOpenInputSourcePanel}
                    className="h-7 px-2 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Sliders className="w-3 h-3" />
                    <span>输入源</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenAssetPicker('add_layers')}
                    className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    素材
                  </button>
                  <button
                    type="button"
                    onClick={addColorBlockLayer}
                    className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    色块
                  </button>
                </div>
              )}
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-[#E2E8F0] dark:divide-[#2D3542]">
              {!selectedItem ? (
                <div className="p-4 text-center text-xs text-[#64748B] dark:text-[#94A3B8]">
                  选择节目查看图层
                </div>
              ) : activeLayers.length === 0 ? (
                <div className="p-4 text-center text-xs text-[#64748B] dark:text-[#94A3B8]">
                  当前为空白画布，可从素材库置入图层
                </div>
              ) : (
                activeLayers.map((layer, lIdx) => {
                  const isLayerSel = layer.id === selectedLayer?.id;
                  const isLayerDrop =
                    dropLayerIndex === lIdx && dragLayerIndex !== lIdx;
                  return (
                    <div
                      key={layer.id}
                      draggable
                      onDragStart={() => setDragLayerIndex(lIdx)}
                      onDragOver={(e) => {
                        e.preventDefault();
                        setDropLayerIndex(lIdx);
                      }}
                      onDragLeave={() => {
                        if (dropLayerIndex === lIdx) setDropLayerIndex(null);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        if (dragLayerIndex !== null && dragLayerIndex !== lIdx) {
                          const list = [...activeLayers];
                          const [moved] = list.splice(dragLayerIndex, 1);
                          list.splice(lIdx, 0, moved);
                          commitLayersForSelected(list);
                        }
                        setDragLayerIndex(null);
                        setDropLayerIndex(null);
                      }}
                      onDragEnd={() => {
                        setDragLayerIndex(null);
                        setDropLayerIndex(null);
                      }}
                      onClick={() => {
                        setSelectedLayerId(layer.id);
                        setInspectorTab('layer');
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setSelectedLayerId(layer.id);
                        setCtxMenu({ kind: 'layer', x: e.clientX, y: e.clientY, layerId: layer.id });
                      }}
                      className={`px-3 py-2 flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                        isLayerDrop ? 'border-t-2 border-t-[#2563EB]' : ''
                      } ${
                        isLayerSel
                          ? 'bg-[#EFF6FF] dark:bg-[#1E293B]'
                          : 'hover:bg-[#F8FAFC] dark:hover:bg-[#1F252E]'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <GripVertical className="w-3 h-3 text-[#94A3B8] shrink-0 cursor-grab" />
                        {layer.type === 'video' ? (
                          <Film className="w-3.5 h-3.5 text-[#2563EB] shrink-0" />
                        ) : layer.type === 'audio' ? (
                          <Music className="w-3.5 h-3.5 text-[#16A34A] shrink-0" />
                        ) : layer.type === 'device' ? (
                          <Camera className="w-3.5 h-3.5 text-[#D97706] shrink-0" />
                        ) : layer.type === 'stream' ? (
                          <Radio className="w-3.5 h-3.5 text-[#2563EB] shrink-0" />
                        ) : layer.type === 'text' ? (
                          <Type className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
                        ) : layer.type === 'testpattern' ? (
                          <Grid className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
                        ) : layer.type === 'html' ? (
                          <Code2 className="w-3.5 h-3.5 text-[#2563EB] shrink-0" />
                        ) : layer.type === 'lyric' ? (
                          <Music className="w-3.5 h-3.5 text-[#2563EB] shrink-0" />
                        ) : layer.type === 'image' ? (
                          <ImageIcon className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
                        ) : (
                          <Square className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
                        )}
                        <span
                          className={`text-xs truncate ${
                            layer.visible
                              ? 'text-[#0F172A] dark:text-[#F3F4F6] font-medium'
                              : 'text-[#94A3B8] line-through'
                          }`}
                        >
                          {layer.name}
                        </span>
                      </div>

                      <div
                        className="flex items-center gap-0.5 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          disabled={lIdx <= 0}
                          onClick={() => moveLayerOrder(layer.id, 'up')}
                          title="上移图层"
                          className="w-6 h-6 rounded flex items-center justify-center text-[#64748B] disabled:opacity-30 hover:text-[#0F172A] dark:hover:text-[#F3F4F6] cursor-pointer"
                        >
                          <ArrowUp className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          disabled={lIdx >= activeLayers.length - 1}
                          onClick={() => moveLayerOrder(layer.id, 'down')}
                          title="下移图层"
                          className="w-6 h-6 rounded flex items-center justify-center text-[#64748B] disabled:opacity-30 hover:text-[#0F172A] dark:hover:text-[#F3F4F6] cursor-pointer"
                        >
                          <ArrowDown className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => updateLayer(layer.id, { visible: !layer.visible })}
                          title={layer.visible ? '隐藏' : '显示'}
                          className="w-6 h-6 rounded flex items-center justify-center text-[#64748B] hover:text-[#0F172A] dark:hover:text-[#F3F4F6] cursor-pointer"
                        >
                          {layer.visible ? (
                            <Eye className="w-3.5 h-3.5" />
                          ) : (
                            <EyeOff className="w-3.5 h-3.5 text-[#94A3B8]" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => updateLayer(layer.id, { locked: !layer.locked })}
                          title={layer.locked ? '解锁' : '锁定'}
                          className="w-6 h-6 rounded flex items-center justify-center text-[#64748B] hover:text-[#0F172A] dark:hover:text-[#F3F4F6] cursor-pointer"
                        >
                          {layer.locked ? (
                            <Lock className="w-3 h-3 text-[#D97706]" />
                          ) : (
                            <Unlock className="w-3 h-3" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => removeLayer(layer.id)}
                          title="移除"
                          className="w-6 h-6 rounded flex items-center justify-center text-[#64748B] hover:text-[#DC2626] cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </aside>

        {/* CENTER COLUMN: Interactive OBS Canvas + Transport */}
        <main
          className={`${
            mobilePane === 'preview' ? 'flex' : 'hidden lg:flex'
          } flex-col min-h-0 bg-[#F1F5F9] dark:bg-[#111418] p-4 lg:p-5 overflow-y-auto`}
        >
          <div className="w-full max-w-4xl mx-auto flex flex-wrap items-center justify-between gap-2 mb-2.5 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-sm font-semibold text-[#0F172A] dark:text-[#F3F4F6] truncate">
                {selectedItem ? selectedItem.name : '预览画布'}
              </span>
              {selectedItem && !isSelectedPpt && (
                <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] whitespace-nowrap">
                  {getTransitionLabel(activeTransitionType)}
                </span>
              )}
            </div>

            {/* Universal Element Creation Toolbar (available for ALL cues) */}
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                disabled={!selectedItem}
                onClick={() => appendUniversalLayer(createUniversalTextLayer(defaults))}
                className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#181C22] disabled:opacity-40 text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Type className="w-3.5 h-3.5 shrink-0" />
                <span>文字</span>
              </button>

              <div className="relative">
                <button
                  type="button"
                  disabled={!selectedItem}
                  onClick={() => setShapeMenuOpen((o) => !o)}
                  className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#181C22] disabled:opacity-40 text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Square className="w-3.5 h-3.5 shrink-0" />
                  <span>图形</span>
                </button>
                {shapeMenuOpen && (
                  <div className="absolute right-0 top-8 z-40 w-40 p-1.5 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#181C22] shadow-lg grid grid-cols-2 gap-1">
                    {(
                      [
                        { id: 'rect', label: '矩形' },
                        { id: 'roundRect', label: '圆角' },
                        { id: 'ellipse', label: '圆形' },
                        { id: 'triangle', label: '三角' },
                        { id: 'diamond', label: '菱形' },
                        { id: 'star5', label: '星形' },
                        { id: 'rightArrow', label: '箭头' },
                        { id: 'line', label: '直线' },
                      ] as { id: ShapePresetKind; label: string }[]
                    ).map((sh) => (
                      <button
                        key={sh.id}
                        type="button"
                        onClick={() => {
                          setShapeMenuOpen(false);
                          appendUniversalLayer(createUniversalShapeLayer(sh.id, defaults));
                        }}
                        className="h-7 px-2 rounded text-left text-xs hover:bg-[#F1F5F9] dark:hover:bg-[#222832] whitespace-nowrap cursor-pointer"
                      >
                        {sh.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <button
                type="button"
                disabled={!selectedItem}
                onClick={() => elementImageInputRef.current?.click()}
                className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#181C22] disabled:opacity-40 text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <ImageIcon className="w-3.5 h-3.5 shrink-0" />
                <span>图片</span>
              </button>
              <input
                ref={elementImageInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  void addElementImageFiles(e.target.files);
                  e.target.value = '';
                }}
              />

              <button
                type="button"
                disabled={!selectedItem}
                onClick={addColorBlockLayer}
                className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#181C22] disabled:opacity-40 text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Layers className="w-3.5 h-3.5 shrink-0" />
                <span>色块</span>
              </button>

              <button
                type="button"
                disabled={!selectedItem}
                onClick={() => appendUniversalLayer(createUniversalTableLayer(defaults))}
                className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#181C22] disabled:opacity-40 text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Table2 className="w-3.5 h-3.5 shrink-0" />
                <span>表格</span>
              </button>

              <button
                type="button"
                disabled={!selectedItem}
                onClick={onOpenMediaLibrary}
                className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#181C22] disabled:opacity-40 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                <span>素材库</span>
              </button>
            </div>
          </div>

          {/* 16:9 Interactive Multi-Layer Canvas */}
          <div className="w-full max-w-4xl mx-auto aspect-video bg-[#0A0C10] border border-[#E2E8F0] dark:border-[#2D3542] rounded-lg overflow-hidden shrink-0">
            <MediaStage
              item={selectedItem}
              defaults={defaults}
              isPlaying={previewPlaying}
              forceFallback={previewFallbackTest}
              transitionTrigger={previewTransitionSeq}
              seekRequest={seekReq}
              lyricSyncMode="timeline"
              editable
              pptSlideIndex={safePptSlideIdx}
              pptStepIndex={previewPptStepIndex}
              selectedLayerId={selectedLayer?.id || null}
              onSelectLayer={(lid) => {
                setSelectedLayerId(lid);
                setInspectorTab('layer');
              }}
              onCommitLayerRect={(lid, rect) => updateLayer(lid, rect)}
              onUpdateLayerInlineText={handleUpdateLayerInlineText}
              onPptHyperlink={(action: PptHyperlinkAction) => {
                if (!selectedItem || selectedItem.type !== 'ppt') return;
                if (action.kind === 'slide' && action.targetSlideNumber && isSelectedDeckPpt) {
                  setActivePptSlideIndex(Math.max(0, Math.min(pptSlideCount - 1, action.targetSlideNumber - 1)));
                  setPreviewPptStepIndex(0);
                } else if (action.kind === 'next' && isSelectedDeckPpt) {
                  setActivePptSlideIndex((i) => Math.min(pptSlideCount - 1, i + 1));
                  setPreviewPptStepIndex(0);
                } else if (action.kind === 'prev' && isSelectedDeckPpt) {
                  setActivePptSlideIndex((i) => Math.max(0, i - 1));
                  setPreviewPptStepIndex(0);
                }
              }}
              onLayerContextMenu={(e, lid) =>
                setCtxMenu({ kind: 'layer', x: e.clientX, y: e.clientY, layerId: lid })
              }
              onDropFilesOnStage={(files, xPct, yPct) => {
                void handleDropFilesOnStage(files, xPct, yPct);
              }}
              onDropAssetIdOnStage={(assetId, xPct, yPct) => {
                onDropAssetOnStage(assetId, xPct, yPct);
              }}
              onDropInputSourceOnStage={(sourceId, xPct, yPct) => {
                onDropInputSourceOnStage(sourceId, xPct, yPct);
              }}
              onTimeUpdate={(curr, dur) => {
                setPreviewCurrentSec(curr);
                if (dur > 0) {
                  setPreviewEffectiveDur(dur);
                }
              }}
              onLayerMetadataDuration={handleLayerMetadataDuration}
              onEnded={() => setPreviewPlaying(false)}
              onErrorFallback={(msg) => setPreviewNotice(msg)}
            />
          </div>

          {/* PPT-ONLY Slide Switcher & Animation Step Tester */}
          {isSelectedPpt && selectedItem && (
            <div className="w-full max-w-4xl mx-auto mt-3 bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] rounded-lg p-3 space-y-2.5 shrink-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  {isSelectedDeckPpt ? (
                    <>
                      <button
                        type="button"
                        disabled={safePptSlideIdx <= 0}
                        onClick={() => {
                          setActivePptSlideIndex((i) => Math.max(0, i - 1));
                          setPreviewPptStepIndex(undefined);
                        }}
                        className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] disabled:opacity-40 text-xs flex items-center gap-1 whitespace-nowrap cursor-pointer"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                        <span>上页</span>
                      </button>
                      <span className="text-xs font-mono-tabular px-2 text-[#0F172A] dark:text-[#F3F4F6]">
                        {safePptSlideIdx + 1} / {pptSlideCount}
                      </span>
                      <button
                        type="button"
                        disabled={safePptSlideIdx >= pptSlideCount - 1}
                        onClick={() => {
                          setActivePptSlideIndex((i) => Math.min(pptSlideCount - 1, i + 1));
                          setPreviewPptStepIndex(undefined);
                        }}
                        className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] disabled:opacity-40 text-xs flex items-center gap-1 whitespace-nowrap cursor-pointer"
                      >
                        <span>下页</span>
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </>
                  ) : (
                    <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                      第 {selectedItem.pptMeta?.originalSlideNumber || 1} / {selectedItem.pptMeta?.totalSlides || 1} 页
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  {activePptStepTotal > 0 && (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          setPreviewPptStepIndex((prev) =>
                            prev === undefined ? 0 : Math.max(0, prev - 1)
                          )
                        }
                        className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-xs whitespace-nowrap cursor-pointer"
                      >
                        上步
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setPreviewPptStepIndex((prev) =>
                            prev === undefined ? 1 : Math.min(activePptStepTotal, prev + 1)
                          )
                        }
                        className="h-7 px-2 rounded bg-[#2563EB] text-white text-xs whitespace-nowrap cursor-pointer"
                      >
                        下步
                      </button>
                      {previewPptStepIndex !== undefined && (
                        <button
                          type="button"
                          onClick={() => setPreviewPptStepIndex(undefined)}
                          className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-mono-tabular whitespace-nowrap cursor-pointer"
                        >
                          全显 {previewPptStepIndex}/{activePptStepTotal}
                        </button>
                      )}
                    </>
                  )}
                  {isSelectedDeckPpt && (
                    <button
                      type="button"
                      onClick={handleSplitCurrentPptDeck}
                      className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-medium flex items-center gap-1 whitespace-nowrap cursor-pointer"
                    >
                      <Split className="w-3.5 h-3.5 shrink-0" />
                      <span>拆分为节目</span>
                    </button>
                  )}
                </div>
              </div>

              {isSelectedDeckPpt && selectedItem.pptDeck && (
                <div className="flex items-center gap-2 overflow-x-auto pb-1">
                  {selectedItem.pptDeck.slides.map((s, idx) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => {
                        setActivePptSlideIndex(idx);
                        setPreviewPptStepIndex(undefined);
                      }}
                      className={`shrink-0 w-24 rounded border overflow-hidden cursor-pointer ${
                        idx === safePptSlideIdx
                          ? 'border-[#2563EB] ring-1 ring-[#2563EB]'
                          : 'border-[#E2E8F0] dark:border-[#2D3542] opacity-80 hover:opacity-100'
                      }`}
                    >
                      <div className="aspect-video bg-[#0A0C10]">
                        {s.thumbnailDataUrl ? (
                          <img
                            src={s.thumbnailDataUrl}
                            alt={s.title}
                            className="w-full h-full object-contain"
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-[10px] font-mono-tabular text-[#64748B]">
                            {idx + 1}
                          </div>
                        )}
                      </div>
                      <div className="px-1.5 py-0.5 text-[10px] font-mono-tabular text-center bg-[#F8FAFC] dark:bg-[#111418] truncate">
                        {idx + 1}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Preview Transport & Scrubbing */}
          <div className="w-full max-w-4xl mx-auto mt-3 bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] rounded-lg p-3 space-y-3 shrink-0">
            {selectedItem && (
              <div className="flex items-center gap-3">
                <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] w-14 shrink-0">
                  {formatTimecode(
                    primaryTimedLayer
                      ? Math.max(0, previewCurrentSec - primaryTimedLayer.startTime)
                      : previewCurrentSec
                  )}
                </span>
                <input
                  type="range"
                  min={primaryTimedLayer ? primaryTimedLayer.startTime : 0}
                  max={
                    primaryTimedLayer
                      ? Math.max(
                          primaryTimedLayer.startTime + 0.5,
                          primaryTimedLayer.startTime + sliderEffectiveDuration,
                          getLayerPlayEndTime(primaryTimedLayer)
                        )
                      : Math.max(1, selectedItem.duration)
                  }
                  step={0.1}
                  value={previewCurrentSec}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    setPreviewCurrentSec(val);
                    setSeekReq((prev) => ({
                      time: val,
                      seq: (prev?.seq || 0) + 1,
                      layerId:
                        primaryTimedLayer &&
                        (primaryTimedLayer.type === 'video' || primaryTimedLayer.type === 'audio')
                          ? primaryTimedLayer.id
                          : undefined,
                    }));
                  }}
                  className="flex-1 accent-[#2563EB]"
                />
                <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] w-14 text-right shrink-0">
                  {formatTimecode(sliderEffectiveDuration)}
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
                    const resetT = primaryTimedLayer ? primaryTimedLayer.startTime : 0;
                    setPreviewCurrentSec(resetT);
                    setSeekReq((prev) => ({
                      time: resetT,
                      seq: (prev?.seq || 0) + 1,
                      layerId:
                        primaryTimedLayer &&
                        (primaryTimedLayer.type === 'video' || primaryTimedLayer.type === 'audio')
                          ? primaryTimedLayer.id
                          : undefined,
                    }));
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

        {/* RIGHT COLUMN: Tabbed Inspector (Layer Transform vs Program Settings) */}
        <aside
          className={`${
            mobilePane === 'inspector' ? 'flex' : 'hidden lg:flex'
          } flex-col min-h-0 border-l border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#181C22]`}
        >
          {!selectedItem ? (
            <div className="p-6 text-center text-sm text-[#64748B] dark:text-[#94A3B8]">
              选中节目以配置参数
            </div>
          ) : (
            <>
              <div className="h-10 px-3 border-b border-[#E2E8F0] dark:border-[#2D3542] grid grid-cols-2 gap-1.5 items-center shrink-0">
                <button
                  type="button"
                  onClick={() => setInspectorTab('layer')}
                  className={`h-7 rounded text-xs font-medium whitespace-nowrap cursor-pointer ${
                    inspectorTab === 'layer'
                      ? 'bg-[#2563EB] text-white'
                      : 'bg-[#F1F5F9] dark:bg-[#222832] text-[#475569] dark:text-[#94A3B8]'
                  }`}
                >
                  图层属性
                </button>
                <button
                  type="button"
                  onClick={() => setInspectorTab('program')}
                  className={`h-7 rounded text-xs font-medium whitespace-nowrap cursor-pointer ${
                    inspectorTab === 'program'
                      ? 'bg-[#2563EB] text-white'
                      : 'bg-[#F1F5F9] dark:bg-[#222832] text-[#475569] dark:text-[#94A3B8]'
                  }`}
                >
                  节目参数
                </button>
              </div>

              <div className="flex-1 overflow-y-auto divide-y divide-[#E2E8F0] dark:divide-[#2D3542]">
                {inspectorTab === 'layer' ? (
                  !selectedLayer ? (
                    <div className="p-6 text-center space-y-3">
                      <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
                        当前节目暂无图层
                      </p>
                      <button
                        type="button"
                        onClick={onOpenMediaLibrary}
                        className="h-8 px-3 rounded bg-[#2563EB] text-white text-xs font-medium whitespace-nowrap cursor-pointer"
                      >
                        从素材库添加
                      </button>
                    </div>
                  ) : (
                    <>
                      {/* 1. Layer Name & Z-Order Stack Controls */}
                      <div className="p-4 space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
                            图层信息 · {getLayerSourceTypeLabel(selectedLayer.type)}
                          </h3>
                        </div>
                        <div>
                          <label className="block text-xs text-[#475569] dark:text-[#94A3B8] mb-1">
                            图层名称
                          </label>
                          <input
                            type="text"
                            value={selectedLayer.name}
                            onChange={(e) =>
                              updateLayer(selectedLayer.id, { name: e.target.value })
                            }
                            className="w-full h-8 px-2.5 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs focus:outline-none focus:border-[#2563EB]"
                          />
                        </div>

                        <div className="space-y-1.5">
                          <span className="block text-[11px] text-[#475569] dark:text-[#94A3B8]">
                            图层叠放层级
                          </span>
                          <div className="grid grid-cols-4 gap-1">
                            <button
                              type="button"
                              onClick={() => moveLayerOrder(selectedLayer.id, 'top')}
                              className="h-7 px-1.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-[11px] flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer"
                            >
                              <ArrowUpToLine className="w-3 h-3" />
                              <span>置顶</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => moveLayerOrder(selectedLayer.id, 'up')}
                              className="h-7 px-1.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-[11px] flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer"
                            >
                              <ArrowUp className="w-3 h-3" />
                              <span>上移</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => moveLayerOrder(selectedLayer.id, 'down')}
                              className="h-7 px-1.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-[11px] flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer"
                            >
                              <ArrowDown className="w-3 h-3" />
                              <span>下移</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => moveLayerOrder(selectedLayer.id, 'bottom')}
                              className="h-7 px-1.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-[11px] flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer"
                            >
                              <ArrowDownToLine className="w-3 h-3" />
                              <span>置底</span>
                            </button>
                          </div>
                        </div>
                      </div>

                      {/* 2. Geometry & Scaling */}
                      <div className="p-4 space-y-3">
                        <div className="flex items-center justify-between">
                          <h3 className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
                            缩放与位置
                          </h3>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => applyLayerPreset(selectedLayer.id, 'full')}
                              className="h-6 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-[11px] whitespace-nowrap cursor-pointer"
                            >
                              铺满
                            </button>
                            <button
                              type="button"
                              onClick={() => applyLayerPreset(selectedLayer.id, 'center')}
                              className="h-6 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-[11px] whitespace-nowrap cursor-pointer"
                            >
                              居中
                            </button>
                            <button
                              type="button"
                              onClick={() => applyLayerPreset(selectedLayer.id, 'pip')}
                              className="h-6 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-[11px] whitespace-nowrap cursor-pointer"
                            >
                              画中画
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2.5">
                          <div>
                            <label className="block text-[11px] text-[#475569] dark:text-[#94A3B8] mb-1">
                              X 位置 (%)
                            </label>
                            <input
                              type="number"
                              step={1}
                              value={selectedLayer.x}
                              onChange={(e) =>
                                updateLayer(selectedLayer.id, { x: Number(e.target.value) || 0 })
                              }
                              className="w-full h-8 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-mono-tabular"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] text-[#475569] dark:text-[#94A3B8] mb-1">
                              Y 位置 (%)
                            </label>
                            <input
                              type="number"
                              step={1}
                              value={selectedLayer.y}
                              onChange={(e) =>
                                updateLayer(selectedLayer.id, { y: Number(e.target.value) || 0 })
                              }
                              className="w-full h-8 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-mono-tabular"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] text-[#475569] dark:text-[#94A3B8] mb-1">
                              宽度 (%)
                            </label>
                            <input
                              type="number"
                              min={4}
                              max={200}
                              step={1}
                              value={selectedLayer.width}
                              onChange={(e) =>
                                updateLayer(selectedLayer.id, {
                                  width: Math.max(4, Number(e.target.value) || 4),
                                })
                              }
                              className="w-full h-8 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-mono-tabular"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] text-[#475569] dark:text-[#94A3B8] mb-1">
                              高度 (%)
                            </label>
                            <input
                              type="number"
                              min={4}
                              max={200}
                              step={1}
                              value={selectedLayer.height}
                              onChange={(e) =>
                                updateLayer(selectedLayer.id, {
                                  height: Math.max(4, Number(e.target.value) || 4),
                                })
                              }
                              className="w-full h-8 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-mono-tabular"
                            />
                          </div>
                        </div>

                        <div className="space-y-1">
                          <div className="flex items-center justify-between text-xs">
                            <span className="text-[#475569] dark:text-[#94A3B8]">不透明度</span>
                            <span className="font-mono-tabular">{selectedLayer.opacity}%</span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={100}
                            value={selectedLayer.opacity}
                            onChange={(e) =>
                              updateLayer(selectedLayer.id, { opacity: Number(e.target.value) })
                            }
                            className="w-full accent-[#2563EB]"
                          />
                        </div>

                        {/* Universal Transform Controls: Rotation & Flip */}
                        <div className="grid grid-cols-3 gap-2 items-end">
                          <div>
                            <label className="block text-[11px] text-[#475569] dark:text-[#94A3B8] mb-1">
                              旋转 (°)
                            </label>
                            <input
                              type="number"
                              step={1}
                              value={selectedLayer.rotation || 0}
                              onChange={(e) =>
                                updateLayer(selectedLayer.id, { rotation: Number(e.target.value) || 0 })
                              }
                              className="w-full h-8 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-mono-tabular"
                            />
                          </div>
                          <button
                            type="button"
                            onClick={() => updateLayer(selectedLayer.id, { flipH: !selectedLayer.flipH })}
                            className={`h-8 px-2 rounded border text-xs flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer ${
                              selectedLayer.flipH
                                ? 'border-[#2563EB] bg-[#2563EB] text-white'
                                : 'border-[#E2E8F0] dark:border-[#2D3542]'
                            }`}
                          >
                            <FlipHorizontal className="w-3.5 h-3.5" />
                            <span>翻转</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => updateLayer(selectedLayer.id, { flipV: !selectedLayer.flipV })}
                            className={`h-8 px-2 rounded border text-xs flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer ${
                              selectedLayer.flipV
                                ? 'border-[#2563EB] bg-[#2563EB] text-white'
                                : 'border-[#E2E8F0] dark:border-[#2D3542]'
                            }`}
                          >
                            <FlipVertical className="w-3.5 h-3.5" />
                            <span>倒置</span>
                          </button>
                        </div>

                        {/* Universal Border Controls */}
                        <div className="grid grid-cols-3 gap-2 items-center">
                          <div>
                            <label className="block text-[11px] text-[#475569] dark:text-[#94A3B8] mb-1">
                              边框宽
                            </label>
                            <input
                              type="number"
                              min={0}
                              max={20}
                              value={selectedLayer.borderWidth || 0}
                              onChange={(e) =>
                                updateLayer(selectedLayer.id, {
                                  borderWidth: Math.max(0, Number(e.target.value) || 0),
                                  borderColor: selectedLayer.borderColor || '#FFFFFF',
                                })
                              }
                              className="w-full h-8 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-mono-tabular"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] text-[#475569] dark:text-[#94A3B8] mb-1">
                              圆角
                            </label>
                            <input
                              type="number"
                              min={0}
                              max={200}
                              value={selectedLayer.borderRadius || 0}
                              onChange={(e) =>
                                updateLayer(selectedLayer.id, {
                                  borderRadius: Math.max(0, Number(e.target.value) || 0),
                                })
                              }
                              className="w-full h-8 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-mono-tabular"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] text-[#475569] dark:text-[#94A3B8] mb-1">
                              边框色
                            </label>
                            <input
                              type="color"
                              value={selectedLayer.borderColor || '#FFFFFF'}
                              onChange={(e) =>
                                updateLayer(selectedLayer.id, { borderColor: e.target.value })
                              }
                              className="w-full h-8 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-transparent cursor-pointer"
                            />
                          </div>
                        </div>

                        {selectedLayer.type === 'color' ? (
                          <div className="flex items-center justify-between">
                            <span className="text-xs text-[#475569] dark:text-[#94A3B8]">
                              色块颜色
                            </span>
                            <input
                              type="color"
                              value={selectedLayer.color}
                              onChange={(e) =>
                                updateLayer(selectedLayer.id, { color: e.target.value })
                              }
                              className="w-7 h-7 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-transparent cursor-pointer"
                            />
                          </div>
                        ) : selectedLayer.type !== 'audio' ? (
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
                                  onClick={() =>
                                    updateLayer(selectedLayer.id, { fitMode: mode.id })
                                  }
                                  className={`h-8 rounded text-xs font-medium whitespace-nowrap cursor-pointer ${
                                    selectedLayer.fitMode === mode.id
                                      ? 'bg-[#2563EB] text-white'
                                      : 'bg-[#F1F5F9] dark:bg-[#222832] text-[#475569] dark:text-[#94A3B8]'
                                  }`}
                                >
                                  {mode.label}
                                </button>
                              ))}
                            </div>
                          </div>
                        ) : null}
                      </div>

                      {/* 3. 4-Way Edge Cropping */}
                      {selectedLayer.type !== 'color' && selectedLayer.type !== 'audio' && (
                        <div className="p-4 space-y-3">
                          <div className="flex items-center justify-between">
                            <h3 className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
                              边缘裁剪 (%)
                            </h3>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() =>
                                  updateLayer(selectedLayer.id, { crop: createDefaultCropConfig() })
                                }
                                className="h-6 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-[11px] whitespace-nowrap cursor-pointer"
                              >
                                复位
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  updateLayer(selectedLayer.id, {
                                    crop: { top: 8, bottom: 8, left: 0, right: 0 },
                                  })
                                }
                                className="h-6 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-[11px] whitespace-nowrap cursor-pointer"
                              >
                                去上下黑边
                              </button>
                            </div>
                          </div>
                          <div className="grid grid-cols-2 gap-2.5">
                            {(
                              [
                                { key: 'top', label: '上裁剪' },
                                { key: 'bottom', label: '下裁剪' },
                                { key: 'left', label: '左裁剪' },
                                { key: 'right', label: '右裁剪' },
                              ] as const
                            ).map((side) => {
                              const crop = selectedLayer.crop || createDefaultCropConfig();
                              return (
                                <div key={side.key}>
                                  <div className="flex items-center justify-between text-[11px] mb-1">
                                    <span className="text-[#475569] dark:text-[#94A3B8]">
                                      {side.label}
                                    </span>
                                    <span className="font-mono-tabular">{crop[side.key]}%</span>
                                  </div>
                                  <input
                                    type="range"
                                    min={0}
                                    max={45}
                                    step={1}
                                    value={crop[side.key]}
                                    onChange={(e) =>
                                      updateLayer(selectedLayer.id, {
                                        crop: {
                                          ...crop,
                                          [side.key]: Number(e.target.value),
                                        },
                                      })
                                    }
                                    className="w-full accent-[#2563EB]"
                                  />
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {/* 4. Universal Audio Volume Control */}
                      {(selectedLayer.type === 'video' ||
                        selectedLayer.type === 'audio' ||
                        selectedLayer.type === 'stream' ||
                        selectedLayer.type === 'device' ||
                        selectedLayer.type === 'testpattern') && (
                        <div className="p-4 space-y-2.5">
                          <div className="flex items-center justify-between">
                            <h3 className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
                              音频电平
                            </h3>
                            <button
                              type="button"
                              onClick={() =>
                                updateLayer(selectedLayer.id, { muted: !selectedLayer.muted })
                              }
                              className="text-xs text-[#475569] dark:text-[#94A3B8] hover:text-[#2563EB] flex items-center gap-1 whitespace-nowrap cursor-pointer"
                            >
                              {selectedLayer.muted ? (
                                <>
                                  <VolumeX className="w-3.5 h-3.5 text-[#DC2626]" />
                                  <span>已静音</span>
                                </>
                              ) : (
                                <>
                                  <Volume2 className="w-3.5 h-3.5" />
                                  <span className="font-mono-tabular">
                                    {selectedLayer.volume}%
                                  </span>
                                </>
                              )}
                            </button>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={100}
                            disabled={selectedLayer.muted}
                            value={selectedLayer.volume}
                            onChange={(e) =>
                              updateLayer(selectedLayer.id, { volume: Number(e.target.value) })
                            }
                            className="w-full accent-[#2563EB]"
                          />
                        </div>
                      )}

                      {/* 5. Time Slicing (Video / Audio) */}
                      {(selectedLayer.type === 'video' || selectedLayer.type === 'audio') && (
                        <div className="p-4 space-y-3">
                          <h3 className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
                            片段区间
                          </h3>
                          <div className="grid grid-cols-2 gap-2.5">
                            <div>
                              <label className="block text-[11px] text-[#475569] dark:text-[#94A3B8] mb-1">
                                起始秒数
                              </label>
                              <input
                                type="number"
                                min={0}
                                step={0.5}
                                value={selectedLayer.startTime}
                                onChange={(e) =>
                                  updateLayer(selectedLayer.id, {
                                    startTime: Math.max(0, Number(e.target.value) || 0),
                                  })
                                }
                                className="w-full h-8 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-mono-tabular"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] text-[#475569] dark:text-[#94A3B8] mb-1">
                                结束秒数
                              </label>
                              <input
                                type="number"
                                min={selectedLayer.startTime + 0.5}
                                step={0.5}
                                max={selectedLayer.naturalDuration || undefined}
                                value={selectedLayer.endTime}
                                onChange={(e) =>
                                  updateLayer(selectedLayer.id, {
                                    endTime: Math.max(
                                      selectedLayer.startTime + 0.5,
                                      Number(e.target.value) || 0
                                    ),
                                    customTrimmed: true,
                                  })
                                }
                                className="w-full h-8 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-mono-tabular"
                              />
                            </div>
                          </div>

                          <div className="flex items-center justify-between">
                            <span className="text-xs text-[#0F172A] dark:text-[#F3F4F6]">
                              循环播放
                            </span>
                            <input
                              type="checkbox"
                              checked={selectedLayer.loop}
                              onChange={(e) =>
                                updateLayer(selectedLayer.id, { loop: e.target.checked })
                              }
                              className="w-4 h-4 accent-[#2563EB]"
                            />
                          </div>
                        </div>
                      )}

                      {/* 6. Device Capture Settings */}
                      {selectedLayer.type === 'device' && (() => {
                        const selfId = syncClient.getClientId();
                        const unifiedList = peers.flatMap((peer) => {
                          const isSelf = peer.clientId === selfId;
                          const ownerTag = isSelf ? '本机' : peer.label || peer.clientId.slice(0, 6);
                          const devs = (peer.deviceSnapshot?.devices || []).filter(
                            (d) => d.kind === 'videoinput' || d.kind === 'audioinput'
                          );
                          return devs.map((d) => ({
                            key: makeCompositeDeviceKey(peer.clientId, d.deviceId),
                            ownerClientId: peer.clientId,
                            ownerLabel: ownerTag,
                            deviceId: d.deviceId,
                            deviceLabel: d.label,
                            deviceKind: d.kind as 'videoinput' | 'audioinput',
                          }));
                        });
                        for (const localDev of inspectorDevices) {
                          const key = makeCompositeDeviceKey(selfId, localDev.deviceId);
                          if (!unifiedList.some((x) => x.key === key)) {
                            unifiedList.push({
                              key,
                              ownerClientId: selfId,
                              ownerLabel: '本机',
                              deviceId: localDev.deviceId,
                              deviceLabel: localDev.label,
                              deviceKind: 'videoinput',
                            });
                          }
                        }
                        const currentOwner = selectedLayer.deviceConfig?.ownerClientId || selfId;
                        const currentDevId = selectedLayer.deviceConfig?.deviceId || '';
                        const currentKey = currentDevId
                          ? makeCompositeDeviceKey(currentOwner, currentDevId)
                          : '';
                        return (
                          <div className="p-4 space-y-2.5">
                            <div className="flex items-center justify-between">
                              <h3 className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
                                采集设备绑定
                              </h3>
                              <button
                                type="button"
                                onClick={async () => {
                                  await syncClient.publishLocalDevices();
                                  const res = await enumerateVideoAndAudioDevices();
                                  setInspectorDevices(res.videoInputs);
                                }}
                                className="h-6 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-[11px] flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                              >
                                <RefreshCw className="w-3 h-3" />
                                <span>扫描</span>
                              </button>
                            </div>
                            <select
                              value={currentKey}
                              onChange={(e) => {
                                const val = e.target.value;
                                const picked = unifiedList.find((x) => x.key === val);
                                const parsed = parseCompositeDeviceKey(val);
                                updateLayer(selectedLayer.id, {
                                  deviceConfig: {
                                    deviceId: picked?.deviceId || parsed.deviceId,
                                    deviceLabel:
                                      picked?.deviceLabel || selectedLayer.deviceConfig?.deviceLabel,
                                    deviceKind:
                                      picked?.deviceKind ||
                                      selectedLayer.deviceConfig?.deviceKind ||
                                      'videoinput',
                                    ownerClientId: picked?.ownerClientId || parsed.ownerClientId,
                                    ownerLabel:
                                      picked?.ownerLabel || selectedLayer.deviceConfig?.ownerLabel,
                                  },
                                });
                              }}
                              className="w-full h-8 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs"
                            >
                              {currentKey && !unifiedList.some((x) => x.key === currentKey) && (
                                <option value={currentKey}>
                                  {selectedLayer.deviceConfig?.ownerLabel
                                    ? `[${selectedLayer.deviceConfig.ownerLabel}] `
                                    : ''}
                                  {selectedLayer.deviceConfig?.deviceLabel || '已绑定设备'}
                                </option>
                              )}
                              {unifiedList.map((d) => (
                                <option key={d.key} value={d.key}>
                                  [{d.ownerLabel}] {d.deviceKind === 'audioinput' ? '音频 · ' : ''}
                                  {d.deviceLabel}
                                </option>
                              ))}
                            </select>
                          </div>
                        );
                      })()}

                      {/* 7. Network Stream Settings */}
                      {selectedLayer.type === 'stream' && (
                        <div className="p-4 space-y-2.5">
                          <h3 className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
                            网络流设置
                          </h3>
                          <select
                            value={selectedLayer.streamConfig?.protocol || 'hls'}
                            onChange={(e) =>
                              updateLayer(selectedLayer.id, {
                                streamConfig: {
                                  url: selectedLayer.streamConfig?.url || '',
                                  protocol: e.target.value as 'hls' | 'webrtc' | 'http',
                                },
                              })
                            }
                            className="w-full h-8 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs"
                          >
                            <option value="hls">HLS (.m3u8)</option>
                            <option value="webrtc">WebRTC (WHEP)</option>
                            <option value="http">HTTP 直连流</option>
                          </select>
                          <input
                            type="text"
                            value={selectedLayer.streamConfig?.url || ''}
                            onChange={(e) =>
                              updateLayer(selectedLayer.id, {
                                streamConfig: {
                                  protocol: selectedLayer.streamConfig?.protocol || 'hls',
                                  url: e.target.value,
                                },
                              })
                            }
                            placeholder="https://.../live.m3u8"
                            className="w-full h-8 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-mono-tabular"
                          />
                        </div>
                      )}

                      {/* 8. Caption / Text Settings */}
                      {selectedLayer.type === 'text' && (
                        <div className="p-4 space-y-3">
                          <h3 className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
                            图文字幕内容
                          </h3>
                          <input
                            type="text"
                            value={selectedLayer.textConfig?.content || ''}
                            onChange={(e) =>
                              updateLayer(selectedLayer.id, {
                                textConfig: {
                                  color: selectedLayer.textConfig?.color || '#FFFFFF',
                                  bgColor:
                                    selectedLayer.textConfig?.bgColor || 'rgba(15, 23, 42, 0.88)',
                                  size: selectedLayer.textConfig?.size || 28,
                                  scroll: selectedLayer.textConfig?.scroll ?? false,
                                  alignment: selectedLayer.textConfig?.alignment || 'center',
                                  content: e.target.value,
                                },
                              })
                            }
                            className="w-full h-8 px-2.5 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs"
                          />
                          <div className="space-y-1">
                            <div className="flex items-center justify-between text-xs">
                              <span className="text-[#475569] dark:text-[#94A3B8]">字号</span>
                              <span className="font-mono-tabular">
                                {selectedLayer.textConfig?.size || 28}px
                              </span>
                            </div>
                            <input
                              type="range"
                              min={14}
                              max={72}
                              value={selectedLayer.textConfig?.size || 28}
                              onChange={(e) =>
                                updateLayer(selectedLayer.id, {
                                  textConfig: {
                                    content: selectedLayer.textConfig?.content || '',
                                    color: selectedLayer.textConfig?.color || '#FFFFFF',
                                    bgColor:
                                      selectedLayer.textConfig?.bgColor || 'rgba(15, 23, 42, 0.88)',
                                    scroll: selectedLayer.textConfig?.scroll ?? false,
                                    alignment: selectedLayer.textConfig?.alignment || 'center',
                                    size: Number(e.target.value),
                                  },
                                })
                              }
                              className="w-full accent-[#2563EB]"
                            />
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <label className="flex items-center gap-1.5 text-xs">
                              <span>字色</span>
                              <input
                                type="color"
                                value={selectedLayer.textConfig?.color || '#FFFFFF'}
                                onChange={(e) =>
                                  updateLayer(selectedLayer.id, {
                                    textConfig: {
                                      content: selectedLayer.textConfig?.content || '',
                                      bgColor:
                                        selectedLayer.textConfig?.bgColor ||
                                        'rgba(15, 23, 42, 0.88)',
                                      size: selectedLayer.textConfig?.size || 28,
                                      scroll: selectedLayer.textConfig?.scroll ?? false,
                                      alignment: selectedLayer.textConfig?.alignment || 'center',
                                      color: e.target.value,
                                    },
                                  })
                                }
                                className="w-6 h-6 rounded border border-[#E2E8F0] dark:border-[#2D3542] cursor-pointer"
                              />
                            </label>
                            <label className="flex items-center gap-1.5 text-xs cursor-pointer">
                              <input
                                type="checkbox"
                                checked={selectedLayer.textConfig?.scroll ?? false}
                                onChange={(e) =>
                                  updateLayer(selectedLayer.id, {
                                    textConfig: {
                                      content: selectedLayer.textConfig?.content || '',
                                      color: selectedLayer.textConfig?.color || '#FFFFFF',
                                      bgColor:
                                        selectedLayer.textConfig?.bgColor ||
                                        'rgba(15, 23, 42, 0.88)',
                                      size: selectedLayer.textConfig?.size || 28,
                                      alignment: selectedLayer.textConfig?.alignment || 'center',
                                      scroll: e.target.checked,
                                    },
                                  })
                                }
                                className="accent-[#2563EB]"
                              />
                              <span>滚动字幕</span>
                            </label>
                          </div>
                        </div>
                      )}

                      {/* 9. SMPTE Test Pattern Settings */}
                      {selectedLayer.type === 'testpattern' && (
                        <div className="p-4 space-y-2.5">
                          <h3 className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
                            测试信号配置
                          </h3>
                          <label className="flex items-center justify-between text-xs cursor-pointer">
                            <span className="text-[#0F172A] dark:text-[#F3F4F6]">
                              输出 1kHz 标准校音纯音
                            </span>
                            <input
                              type="checkbox"
                              checked={selectedLayer.testPatternConfig?.enableTone ?? true}
                              onChange={(e) =>
                                updateLayer(selectedLayer.id, {
                                  testPatternConfig: {
                                    standard: 'smpte',
                                    frequency: selectedLayer.testPatternConfig?.frequency || 1000,
                                    enableTone: e.target.checked,
                                  },
                                })
                              }
                              className="w-4 h-4 accent-[#2563EB]"
                            />
                          </label>
                        </div>
                      )}

                      {/* 10. HTML / Web Settings */}
                      {selectedLayer.type === 'html' && (
                        <div className="p-4 space-y-3">
                          <div className="flex items-center justify-between gap-2">
                            <h3 className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
                              HTML 网页配置
                            </h3>
                            <button
                              type="button"
                              onClick={() =>
                                updateLayer(selectedLayer.id, {
                                  htmlConfig: {
                                    mode: selectedLayer.htmlConfig?.mode || 'url',
                                    ...selectedLayer.htmlConfig,
                                    reloadSeq: (selectedLayer.htmlConfig?.reloadSeq || 0) + 1,
                                  },
                                })
                              }
                              className="h-6 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-xs flex items-center gap-1 whitespace-nowrap cursor-pointer"
                            >
                              <RefreshCw className="w-3 h-3" />
                              <span>重载</span>
                            </button>
                          </div>

                          {selectedLayer.htmlConfig?.mode === 'url' ? (
                            <input
                              type="text"
                              value={selectedLayer.htmlConfig?.url || ''}
                              onChange={(e) =>
                                updateLayer(selectedLayer.id, {
                                  htmlConfig: {
                                    mode: 'url',
                                    ...selectedLayer.htmlConfig,
                                    url: e.target.value,
                                  },
                                })
                              }
                              placeholder="https://example.com"
                              className="w-full h-8 px-2.5 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-mono-tabular"
                            />
                          ) : (
                            <div className="text-xs text-[#64748B] dark:text-[#94A3B8] truncate font-mono-tabular">
                              {selectedLayer.htmlConfig?.mode === 'zip'
                                ? `ZIP 入口：${selectedLayer.htmlConfig?.entryPath || 'index.html'}`
                                : `单页文件：${selectedLayer.mediaName || selectedLayer.name}`}
                            </div>
                          )}

                          <div className="space-y-1">
                            <div className="flex items-center justify-between text-xs">
                              <span className="text-[#475569] dark:text-[#94A3B8]">页面缩放</span>
                              <button
                                type="button"
                                onClick={() =>
                                  updateLayer(selectedLayer.id, {
                                    htmlConfig: {
                                      mode: selectedLayer.htmlConfig?.mode || 'url',
                                      ...selectedLayer.htmlConfig,
                                      scalePct: 100,
                                    },
                                  })
                                }
                                className="font-mono-tabular text-[#2563EB] cursor-pointer"
                              >
                                {selectedLayer.htmlConfig?.scalePct ?? 100}%
                              </button>
                            </div>
                            <input
                              type="range"
                              min={25}
                              max={200}
                              step={5}
                              value={selectedLayer.htmlConfig?.scalePct ?? 100}
                              onChange={(e) =>
                                updateLayer(selectedLayer.id, {
                                  htmlConfig: {
                                    mode: selectedLayer.htmlConfig?.mode || 'url',
                                    ...selectedLayer.htmlConfig,
                                    scalePct: Number(e.target.value),
                                  },
                                })
                              }
                              className="w-full accent-[#2563EB]"
                            />
                          </div>

                          <label className="flex items-center justify-between text-xs cursor-pointer">
                            <span className="text-[#0F172A] dark:text-[#F3F4F6]">
                              允许交互点击
                            </span>
                            <input
                              type="checkbox"
                              checked={selectedLayer.htmlConfig?.interactive ?? true}
                              onChange={(e) =>
                                updateLayer(selectedLayer.id, {
                                  htmlConfig: {
                                    mode: selectedLayer.htmlConfig?.mode || 'url',
                                    ...selectedLayer.htmlConfig,
                                    interactive: e.target.checked,
                                  },
                                })
                              }
                              className="w-4 h-4 accent-[#2563EB]"
                            />
                          </label>

                          <label className="flex items-center justify-between text-xs cursor-pointer">
                            <span className="text-[#0F172A] dark:text-[#F3F4F6]">
                              注入交互钩子
                            </span>
                            <input
                              type="checkbox"
                              checked={selectedLayer.htmlConfig?.enableHooks ?? true}
                              onChange={(e) => {
                                const enabled = e.target.checked;
                                const cfg = selectedLayer.htmlConfig;
                                updateLayer(selectedLayer.id, {
                                  htmlConfig: {
                                    mode: cfg?.mode || 'url',
                                    ...cfg,
                                    enableHooks: enabled,
                                  },
                                });
                                if (cfg?.hostingMode === 'server') {
                                  const bid = cfg.bundleId || selectedLayer.mediaId || '';
                                  const srv =
                                    loadSavedServerUrl() ||
                                    (typeof window !== 'undefined' ? window.location.origin : '');
                                  if (bid && srv) {
                                    void updateHtmlServiceConfigOnServer(srv, bid, {
                                      enableHooks: enabled,
                                    });
                                  }
                                }
                              }}
                              className="w-4 h-4 accent-[#2563EB]"
                            />
                          </label>

                          <label className="flex items-center justify-between text-xs cursor-pointer">
                            <span className="text-[#0F172A] dark:text-[#F3F4F6]">
                              强制右上角退出按钮
                            </span>
                            <input
                              type="checkbox"
                              checked={selectedLayer.htmlConfig?.forceExitButton ?? false}
                              onChange={(e) =>
                                updateLayer(selectedLayer.id, {
                                  htmlConfig: {
                                    mode: selectedLayer.htmlConfig?.mode || 'url',
                                    ...selectedLayer.htmlConfig,
                                    forceExitButton: e.target.checked,
                                  },
                                })
                              }
                              className="w-4 h-4 accent-[#2563EB]"
                            />
                          </label>

                          {selectedLayer.htmlConfig?.forceExitButton && (
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <span className="text-[#475569] dark:text-[#94A3B8]">退出动作</span>
                              <div className="inline-flex p-0.5 rounded bg-[#F1F5F9] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542]">
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateLayer(selectedLayer.id, {
                                      htmlConfig: {
                                        mode: selectedLayer.htmlConfig?.mode || 'url',
                                        ...selectedLayer.htmlConfig,
                                        exitAction: 'standby',
                                      },
                                    })
                                  }
                                  className={`h-6 px-2 rounded text-xs font-medium whitespace-nowrap cursor-pointer ${
                                    (selectedLayer.htmlConfig?.exitAction || 'standby') === 'standby'
                                      ? 'bg-[#2563EB] text-white'
                                      : 'text-[#64748B] dark:text-[#94A3B8]'
                                  }`}
                                >
                                  退回待机
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateLayer(selectedLayer.id, {
                                      htmlConfig: {
                                        mode: selectedLayer.htmlConfig?.mode || 'url',
                                        ...selectedLayer.htmlConfig,
                                        exitAction: 'next',
                                      },
                                    })
                                  }
                                  className={`h-6 px-2 rounded text-xs font-medium whitespace-nowrap cursor-pointer ${
                                    selectedLayer.htmlConfig?.exitAction === 'next'
                                      ? 'bg-[#2563EB] text-white'
                                      : 'text-[#64748B] dark:text-[#94A3B8]'
                                  }`}
                                >
                                  下一节目
                                </button>
                              </div>
                            </div>
                          )}

                          {(selectedLayer.htmlConfig?.mode === 'file' ||
                            selectedLayer.htmlConfig?.mode === 'zip') && (
                            <div className="pt-2 border-t border-[#E2E8F0] dark:border-[#2D3542] space-y-2.5">
                              <div className="flex items-center justify-between gap-2 text-xs">
                                <span className="text-[#475569] dark:text-[#94A3B8]">运行方式</span>
                                <div className="inline-flex p-0.5 rounded bg-[#F1F5F9] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542]">
                                  <button
                                    type="button"
                                    disabled={htmlSvcBusy}
                                    onClick={async () => {
                                      const cfg = selectedLayer.htmlConfig;
                                      const bid = cfg?.bundleId || selectedLayer.mediaId || '';
                                      const srv =
                                        loadSavedServerUrl() ||
                                        (typeof window !== 'undefined' ? window.location.origin : '');
                                      if (cfg?.hostingMode === 'server' && bid && srv) {
                                        setHtmlSvcBusy(true);
                                        await stopHtmlServiceOnServer(srv, bid);
                                        setHtmlSvcBusy(false);
                                      }
                                      updateLayer(selectedLayer.id, {
                                        htmlConfig: {
                                          mode: cfg?.mode || 'file',
                                          ...cfg,
                                          hostingMode: 'local',
                                        },
                                      });
                                      setHtmlSvcNotice('已切换为本地运行');
                                    }}
                                    className={`h-6 px-2 rounded text-xs font-medium whitespace-nowrap cursor-pointer ${
                                      (selectedLayer.htmlConfig?.hostingMode || 'local') === 'local'
                                        ? 'bg-[#2563EB] text-white'
                                        : 'text-[#64748B] dark:text-[#94A3B8]'
                                    }`}
                                  >
                                    本地
                                  </button>
                                  <button
                                    type="button"
                                    disabled={htmlSvcBusy}
                                    onClick={() => {
                                      const cfg = selectedLayer.htmlConfig;
                                      const fallbackSlug =
                                        htmlSvcSlug ||
                                        cfg?.serviceSlug ||
                                        sanitizeHtmlSlug(selectedLayer.name) ||
                                        cfg?.bundleId ||
                                        selectedLayer.mediaId ||
                                        '';
                                      setHtmlSvcSlug(fallbackSlug);
                                      updateLayer(selectedLayer.id, {
                                        htmlConfig: {
                                          mode: cfg?.mode || 'file',
                                          ...cfg,
                                          hostingMode: 'server',
                                          serviceSlug: fallbackSlug,
                                        },
                                      });
                                    }}
                                    className={`h-6 px-2 rounded text-xs font-medium whitespace-nowrap cursor-pointer ${
                                      selectedLayer.htmlConfig?.hostingMode === 'server'
                                        ? 'bg-[#2563EB] text-white'
                                        : 'text-[#64748B] dark:text-[#94A3B8]'
                                    }`}
                                  >
                                    服务端
                                  </button>
                                </div>
                              </div>

                              {selectedLayer.htmlConfig?.hostingMode === 'server' && (
                                <div className="space-y-2">
                                  <div className="flex items-center h-8 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#111418] overflow-hidden">
                                    <span className="px-2 text-xs font-mono-tabular text-[#64748B] border-r border-[#E2E8F0] dark:border-[#2D3542]">
                                      /h/
                                    </span>
                                    <input
                                      type="text"
                                      value={htmlSvcSlug}
                                      onChange={(e) => setHtmlSvcSlug(e.target.value)}
                                      placeholder="服务路径"
                                      className="flex-1 min-w-0 h-full px-2 bg-transparent text-xs font-mono-tabular focus:outline-none"
                                    />
                                  </div>
                                  <div className="flex items-center gap-2">
                                    <input
                                      type="number"
                                      min={1024}
                                      max={65535}
                                      value={htmlSvcPort}
                                      onChange={(e) => setHtmlSvcPort(e.target.value)}
                                      placeholder="端口（可选）"
                                      className="flex-1 min-w-0 h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#111418] text-xs font-mono-tabular"
                                    />
                                    <button
                                      type="button"
                                      disabled={htmlSvcBusy}
                                      onClick={async () => {
                                        const cfg = selectedLayer.htmlConfig;
                                        if (!cfg || (cfg.mode !== 'file' && cfg.mode !== 'zip')) return;
                                        const bid = cfg.bundleId || selectedLayer.mediaId || '';
                                        const srv =
                                          loadSavedServerUrl() ||
                                          (typeof window !== 'undefined' ? window.location.origin : '');
                                        if (!bid || !srv) {
                                          setHtmlSvcNotice('缺少文件标识或服务端地址');
                                          return;
                                        }
                                        setHtmlSvcBusy(true);
                                        setHtmlSvcNotice(null);
                                        try {
                                          const portNum = htmlSvcPort.trim()
                                            ? parseInt(htmlSvcPort.trim(), 10)
                                            : 0;
                                          const slugClean =
                                            sanitizeHtmlSlug(htmlSvcSlug || selectedLayer.name) || bid;
                                          const patchRes = await updateHtmlServiceConfigOnServer(
                                            srv,
                                            bid,
                                            {
                                              slug: slugClean,
                                              port: Number.isFinite(portNum) ? portNum : 0,
                                              enableHooks: cfg.enableHooks ?? true,
                                              name: selectedLayer.name,
                                            }
                                          );
                                          if (patchRes.ok && patchRes.service) {
                                            const portVal = patchRes.service.port || 0;
                                            setHtmlSvcSlug(patchRes.service.slug);
                                            setHtmlSvcPort(portVal > 0 ? String(portVal) : '');
                                            updateLayer(selectedLayer.id, {
                                              htmlConfig: {
                                                ...cfg,
                                                hostingMode: 'server',
                                                bundleId: patchRes.service.bundleId,
                                                entryPath: patchRes.service.entryPath,
                                                serviceSlug: patchRes.service.slug,
                                                servicePort: portVal > 0 ? portVal : undefined,
                                              },
                                            });
                                            setHtmlSvcNotice(`已生效：/h/${patchRes.service.slug}/`);
                                            return;
                                          }
                                          // Not yet published on server — publish from IndexedDB blob
                                          const rec = await getMediaRecord(bid);
                                          if (!rec?.blob) {
                                            setHtmlSvcNotice(patchRes.error || '服务端尚无此包且本地缓存缺失');
                                            return;
                                          }
                                          const pubRes = await publishHtmlServiceToServer(srv, {
                                            mode: cfg.mode,
                                            bundleId: bid,
                                            fileName:
                                              selectedLayer.mediaName ||
                                              (cfg.mode === 'zip' ? `${bid}.zip` : `${bid}.html`),
                                            name: selectedLayer.name,
                                            slug: slugClean,
                                            port: Number.isFinite(portNum) ? portNum : 0,
                                            enableHooks: cfg.enableHooks ?? true,
                                            blob: rec.blob,
                                          });
                                          if (pubRes.ok && pubRes.service) {
                                            const portVal = pubRes.service.port || 0;
                                            setHtmlSvcSlug(pubRes.service.slug);
                                            setHtmlSvcPort(portVal > 0 ? String(portVal) : '');
                                            updateLayer(selectedLayer.id, {
                                              htmlConfig: {
                                                ...cfg,
                                                hostingMode: 'server',
                                                bundleId: pubRes.service.bundleId,
                                                entryPath: pubRes.service.entryPath,
                                                serviceSlug: pubRes.service.slug,
                                                servicePort: portVal > 0 ? portVal : undefined,
                                              },
                                            });
                                            setHtmlSvcNotice(`已开启：/h/${pubRes.service.slug}/`);
                                          } else {
                                            setHtmlSvcNotice(pubRes.error || '更新服务失败');
                                          }
                                        } finally {
                                          setHtmlSvcBusy(false);
                                        }
                                      }}
                                      className="h-8 px-3 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                                    >
                                      {htmlSvcBusy ? '应用中' : '应用服务'}
                                    </button>
                                  </div>

                                  {selectedLayer.htmlConfig.serviceSlug && (
                                    <div className="flex items-center justify-between gap-2 text-xs">
                                      <span className="font-mono-tabular text-[#64748B] dark:text-[#94A3B8] truncate">
                                        /h/{selectedLayer.htmlConfig.serviceSlug}/
                                        {selectedLayer.htmlConfig.servicePort
                                          ? ` · :${selectedLayer.htmlConfig.servicePort}`
                                          : ''}
                                      </span>
                                      <a
                                        href={getServerHtmlServiceEntryUrl(
                                          loadSavedServerUrl() ||
                                            (typeof window !== 'undefined' ? window.location.origin : ''),
                                          selectedLayer.htmlConfig.serviceSlug
                                        )}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="text-[#2563EB] font-medium whitespace-nowrap shrink-0"
                                      >
                                        访问
                                      </a>
                                    </div>
                                  )}

                                  {htmlSvcNotice && (
                                    <div className="text-xs text-[#2563EB]">{htmlSvcNotice}</div>
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )}

                      {/* 11. Lyric Layer Settings */}
                      {selectedLayer.type === 'lyric' &&
                        (() => {
                          const cfg = selectedLayer.lyricConfig;
                          const boundSong =
                            (cfg?.songId && lyricSongs.find((s) => s.id === cfg.songId)) ||
                            cfg?.songSnapshot ||
                            null;
                          const bgTransparent = cfg?.bgTransparent ?? cfg?.colors?.bgTransparent ?? true;
                          const textStroke = cfg?.textStroke ?? cfg?.colors?.textStroke ?? true;
                          const fontSize = cfg?.fontSize || boundSong?.fontSize || 42;
                          const pairedAudioLayer =
                            (boundSong?.mediaId &&
                              activeLayers.find(
                                (l) => l.type === 'audio' && l.mediaId === boundSong.mediaId
                              )) ||
                            activeLayers.find((l) => l.type === 'audio') ||
                            null;

                          const bindSongToLyricLayer = (nextSongId: string) => {
                            const nextSong = lyricSongs.find((s) => s.id === nextSongId) || null;
                            const nextCfg = {
                              songId: nextSongId,
                              stylePreset: 'multi_scroll' as const,
                              fontSize: cfg?.fontSize || nextSong?.fontSize || 42,
                              bgTransparent,
                              textStroke,
                              accompanimentDisabled: false,
                              songSnapshot: nextSong || undefined,
                            };
                            const dur = Math.max(
                              1,
                              getLyricSongDurationSec(nextSong) || selectedItem.duration || defaults.imageStayDuration
                            );
                            const currentLayers = getProgramLayers(selectedItem);
                            let updatedLayers = currentLayers.map((l) =>
                              l.id === selectedLayer.id
                                ? {
                                    ...l,
                                    name: nextSong ? `${nextSong.title} 歌词` : l.name,
                                    color: bgTransparent ? 'transparent' : '#000000',
                                    mediaId: nextSong?.mediaId || l.mediaId,
                                    mediaName: nextSong?.mediaName || l.mediaName,
                                    lyricConfig: nextCfg,
                                    naturalDuration: nextSong ? dur : l.naturalDuration,
                                    endTime: nextSong ? dur : l.endTime,
                                  }
                                : l
                            );
                            if (nextSong?.mediaId) {
                              const acc = createAccompanimentLayerIfNeeded({
                                existingLayers: updatedLayers,
                                title: nextSong.title,
                                mediaId: nextSong.mediaId,
                                mediaName: nextSong.mediaName,
                                durationSec: dur,
                                defaults,
                              });
                              if (acc) {
                                updatedLayers = [...updatedLayers, acc];
                              }
                            }
                            commitLayersForSelected(updatedLayers);
                          };

                          return (
                            <div className="p-4 space-y-3">
                              <h3 className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
                                歌词跟随配置
                              </h3>

                              <div>
                                <label className="block text-[11px] text-[#475569] dark:text-[#94A3B8] mb-1">
                                  绑定曲目词轴
                                </label>
                                <select
                                  value={cfg?.songId || ''}
                                  onChange={(e) => bindSongToLyricLayer(e.target.value)}
                                  className="w-full h-8 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs"
                                >
                                  <option value="">选择歌词曲目</option>
                                  {lyricSongs.map((s) => (
                                    <option key={s.id} value={s.id}>
                                      {s.title}
                                    </option>
                                  ))}
                                </select>
                              </div>

                              <div className="space-y-1">
                                <div className="flex items-center justify-between text-xs">
                                  <span className="text-[#475569] dark:text-[#94A3B8]">基准字号</span>
                                  <span className="font-mono-tabular">{fontSize}px</span>
                                </div>
                                <input
                                  type="range"
                                  min={20}
                                  max={72}
                                  step={1}
                                  value={fontSize}
                                  onChange={(e) =>
                                    updateLayer(selectedLayer.id, {
                                      lyricConfig: {
                                        songId: cfg?.songId || '',
                                        ...cfg,
                                        fontSize: Number(e.target.value),
                                      },
                                    })
                                  }
                                  className="w-full accent-[#2563EB]"
                                />
                              </div>

                              <div className="space-y-2 pt-1 border-t border-[#E2E8F0] dark:border-[#2D3542]">
                                <label className="flex items-center justify-between text-xs cursor-pointer">
                                  <span className="text-[#0F172A] dark:text-[#F3F4F6]">透明背景</span>
                                  <input
                                    type="checkbox"
                                    checked={bgTransparent}
                                    onChange={(e) => {
                                      const nextTrans = e.target.checked;
                                      updateLayer(selectedLayer.id, {
                                        color: nextTrans ? 'transparent' : '#000000',
                                        lyricConfig: {
                                          songId: cfg?.songId || '',
                                          ...cfg,
                                          bgTransparent: nextTrans,
                                        },
                                      });
                                    }}
                                    className="w-4 h-4 accent-[#2563EB]"
                                  />
                                </label>

                                <label className="flex items-center justify-between text-xs cursor-pointer">
                                  <span className="text-[#0F172A] dark:text-[#F3F4F6]">清晰描边</span>
                                  <input
                                    type="checkbox"
                                    checked={textStroke}
                                    onChange={(e) => {
                                      const nextStroke = e.target.checked;
                                      updateLayer(selectedLayer.id, {
                                        lyricConfig: {
                                          songId: cfg?.songId || '',
                                          ...cfg,
                                          textStroke: nextStroke,
                                        },
                                      });
                                    }}
                                    className="w-4 h-4 accent-[#2563EB]"
                                  />
                                </label>
                              </div>

                              {(pairedAudioLayer || boundSong?.mediaId) && (
                                <div className="space-y-2 pt-2 border-t border-[#E2E8F0] dark:border-[#2D3542]">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6]">
                                      伴奏音轨
                                    </span>
                                    {pairedAudioLayer ? (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          updateLayer(pairedAudioLayer.id, {
                                            muted: !pairedAudioLayer.muted,
                                            visible: true,
                                          })
                                        }
                                        className={`h-7 px-2.5 rounded border text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer ${
                                          pairedAudioLayer.muted
                                            ? 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-[#64748B]'
                                            : 'border-[#16A34A] bg-[#16A34A] text-white'
                                        }`}
                                      >
                                        {pairedAudioLayer.muted ? (
                                          <VolumeX className="w-3.5 h-3.5 shrink-0" />
                                        ) : (
                                          <Volume2 className="w-3.5 h-3.5 shrink-0" />
                                        )}
                                        <span>{pairedAudioLayer.muted ? '伴奏静音' : '伴奏已开'}</span>
                                      </button>
                                    ) : (
                                      boundSong?.mediaId && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            const currentLayers = getProgramLayers(selectedItem).map((l) =>
                                              l.id === selectedLayer.id && l.lyricConfig
                                                ? {
                                                    ...l,
                                                    lyricConfig: {
                                                      ...l.lyricConfig,
                                                      accompanimentDisabled: false,
                                                    },
                                                  }
                                                : l
                                            );
                                            const acc = createAccompanimentLayerIfNeeded({
                                              existingLayers: currentLayers,
                                              title: boundSong.title,
                                              mediaId: boundSong.mediaId,
                                              mediaName: boundSong.mediaName,
                                              durationSec: getLyricSongDurationSec(boundSong),
                                              defaults,
                                            });
                                            commitLayersForSelected(acc ? [...currentLayers, acc] : currentLayers);
                                          }}
                                          className="h-7 px-2.5 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                                        >
                                          附带伴奏
                                        </button>
                                      )
                                    )}
                                  </div>
                                  {pairedAudioLayer && !pairedAudioLayer.muted && (
                                    <input
                                      type="range"
                                      min={0}
                                      max={100}
                                      value={pairedAudioLayer.volume}
                                      onChange={(e) =>
                                        updateLayer(pairedAudioLayer.id, {
                                          volume: Number(e.target.value),
                                        })
                                      }
                                      className="w-full accent-[#2563EB]"
                                    />
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })()}
                      {/* Universal Shape Editor */}
                      {selectedLayer.type === 'shape' && selectedLayer.shapeConfig && (
                        <div className="p-4 space-y-3">
                          <h3 className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
                            图形样式
                          </h3>
                          <div className="grid grid-cols-2 gap-2">
                            <select
                              value={selectedLayer.shapeConfig.preset}
                              onChange={(e) =>
                                updateLayer(selectedLayer.id, {
                                  shapeConfig: {
                                    ...selectedLayer.shapeConfig!,
                                    preset: e.target.value as ShapePresetKind,
                                  },
                                })
                              }
                              className="h-8 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs"
                            >
                              <option value="rect">矩形</option>
                              <option value="roundRect">圆角矩形</option>
                              <option value="ellipse">圆形</option>
                              <option value="triangle">三角形</option>
                              <option value="diamond">菱形</option>
                              <option value="star5">星形</option>
                              <option value="rightArrow">右箭头</option>
                              <option value="leftArrow">左箭头</option>
                              <option value="callout">标注框</option>
                              <option value="line">直线</option>
                              {selectedLayer.shapeConfig.preset === 'custom' && (
                                <option value="custom">自定义</option>
                              )}
                            </select>
                            <div className="flex items-center gap-1.5">
                              <input
                                type="color"
                                value={
                                  selectedLayer.shapeConfig.fillColor &&
                                  selectedLayer.shapeConfig.fillColor.startsWith('#')
                                    ? selectedLayer.shapeConfig.fillColor
                                    : '#2563EB'
                                }
                                onChange={(e) =>
                                  updateLayer(selectedLayer.id, {
                                    shapeConfig: {
                                      ...selectedLayer.shapeConfig!,
                                      fillColor: e.target.value,
                                      fillGradient: undefined,
                                    },
                                  })
                                }
                                className="w-8 h-8 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-transparent cursor-pointer shrink-0"
                              />
                              <button
                                type="button"
                                onClick={() =>
                                  updateLayer(selectedLayer.id, {
                                    shapeConfig: {
                                      ...selectedLayer.shapeConfig!,
                                      fillColor: 'transparent',
                                      fillGradient: undefined,
                                    },
                                  })
                                }
                                className="flex-1 h-8 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-[11px] whitespace-nowrap cursor-pointer"
                              >
                                无填充
                              </button>
                            </div>
                          </div>

                          <div className="grid grid-cols-2 gap-2 items-center">
                            <input
                              type="number"
                              min={0}
                              max={20}
                              value={selectedLayer.shapeConfig.strokeWidth ?? 0}
                              onChange={(e) =>
                                updateLayer(selectedLayer.id, {
                                  shapeConfig: {
                                    ...selectedLayer.shapeConfig!,
                                    strokeWidth: Math.max(0, Number(e.target.value) || 0),
                                    strokeColor: selectedLayer.shapeConfig?.strokeColor || '#FFFFFF',
                                  },
                                })
                              }
                              className="h-8 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-mono-tabular"
                              placeholder="描边宽"
                            />
                            <input
                              type="color"
                              value={
                                selectedLayer.shapeConfig.strokeColor &&
                                selectedLayer.shapeConfig.strokeColor.startsWith('#')
                                  ? selectedLayer.shapeConfig.strokeColor
                                  : '#FFFFFF'
                              }
                              onChange={(e) =>
                                updateLayer(selectedLayer.id, {
                                  shapeConfig: {
                                    ...selectedLayer.shapeConfig!,
                                    strokeColor: e.target.value,
                                  },
                                })
                              }
                              className="w-full h-8 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-transparent cursor-pointer"
                            />
                          </div>

                          <textarea
                            rows={2}
                            value={selectedLayer.shapeConfig.text || ''}
                            onChange={(e) =>
                              updateLayer(selectedLayer.id, {
                                shapeConfig: {
                                  ...selectedLayer.shapeConfig!,
                                  text: e.target.value,
                                  richText: undefined,
                                },
                              })
                            }
                            placeholder="图形内文字"
                            className="w-full p-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs resize-none"
                          />

                          <div className="grid grid-cols-3 gap-1.5 items-center">
                            <input
                              type="number"
                              min={8}
                              max={120}
                              value={selectedLayer.shapeConfig.fontSize || 24}
                              onChange={(e) =>
                                updateLayer(selectedLayer.id, {
                                  shapeConfig: {
                                    ...selectedLayer.shapeConfig!,
                                    fontSize: Math.max(8, Number(e.target.value) || 24),
                                  },
                                })
                              }
                              className="h-8 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-mono-tabular"
                            />
                            <input
                              type="color"
                              value={
                                selectedLayer.shapeConfig.textColor &&
                                selectedLayer.shapeConfig.textColor.startsWith('#')
                                  ? selectedLayer.shapeConfig.textColor
                                  : '#FFFFFF'
                              }
                              onChange={(e) =>
                                updateLayer(selectedLayer.id, {
                                  shapeConfig: {
                                    ...selectedLayer.shapeConfig!,
                                    textColor: e.target.value,
                                  },
                                })
                              }
                              className="w-full h-8 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-transparent cursor-pointer"
                            />
                            <select
                              value={selectedLayer.shapeConfig.textAlign || 'center'}
                              onChange={(e) =>
                                updateLayer(selectedLayer.id, {
                                  shapeConfig: {
                                    ...selectedLayer.shapeConfig!,
                                    textAlign: e.target.value as 'left' | 'center' | 'right',
                                  },
                                })
                              }
                              className="h-8 px-1.5 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs"
                            >
                              <option value="left">左</option>
                              <option value="center">中</option>
                              <option value="right">右</option>
                            </select>
                          </div>
                        </div>
                      )}

                      {/* Universal Table Editor */}
                      {selectedLayer.type === 'table' && selectedLayer.tableConfig && (() => {
                        const tbl = selectedLayer.tableConfig;
                        const colCount = tbl.rows[0]?.length || 1;
                        const updateCell = (rIdx: number, cIdx: number, text: string) => {
                          const rows = tbl.rows.map((row, ri) =>
                            ri === rIdx
                              ? row.map((cell, ci) =>
                                  ci === cIdx ? { ...cell, text, richText: undefined } : cell
                                )
                              : row
                          );
                          updateLayer(selectedLayer.id, { tableConfig: { ...tbl, rows } });
                        };
                        const addRow = () => {
                          const newRow: TableCellData[] = Array.from({ length: colCount }).map(() => ({
                            text: '',
                            fillColor: '#1E293B',
                            textColor: '#F8FAFC',
                            align: 'center',
                          }));
                          const rows = [...tbl.rows, newRow];
                          const h = Math.round((100 / rows.length) * 10) / 10;
                          updateLayer(selectedLayer.id, {
                            tableConfig: { ...tbl, rows, rowHeights: rows.map(() => h) },
                          });
                        };
                        const addCol = () => {
                          const rows = tbl.rows.map((row, ri) => [
                            ...row,
                            {
                              text: '',
                              fillColor: ri === 0 && tbl.headerRow ? '#1E3A8A' : '#1E293B',
                              textColor: '#F8FAFC',
                              bold: ri === 0 && Boolean(tbl.headerRow),
                              align: 'center' as const,
                            },
                          ]);
                          const cw = Math.round((100 / (colCount + 1)) * 10) / 10;
                          updateLayer(selectedLayer.id, {
                            tableConfig: {
                              ...tbl,
                              rows,
                              colWidths: Array.from({ length: colCount + 1 }).map(() => cw),
                            },
                          });
                        };
                        const removeRow = () => {
                          if (tbl.rows.length <= 1) return;
                          const rows = tbl.rows.slice(0, -1);
                          const h = Math.round((100 / rows.length) * 10) / 10;
                          updateLayer(selectedLayer.id, {
                            tableConfig: { ...tbl, rows, rowHeights: rows.map(() => h) },
                          });
                        };
                        const removeCol = () => {
                          if (colCount <= 1) return;
                          const rows = tbl.rows.map((row) => row.slice(0, -1));
                          const cw = Math.round((100 / (colCount - 1)) * 10) / 10;
                          updateLayer(selectedLayer.id, {
                            tableConfig: {
                              ...tbl,
                              rows,
                              colWidths: Array.from({ length: colCount - 1 }).map(() => cw),
                            },
                          });
                        };
                        return (
                          <div className="p-4 space-y-2.5">
                            <div className="flex items-center justify-between gap-2">
                              <h3 className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
                                表格编辑
                              </h3>
                              <label className="flex items-center gap-1 text-xs cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={Boolean(tbl.headerRow)}
                                  onChange={(e) =>
                                    updateLayer(selectedLayer.id, {
                                      tableConfig: { ...tbl, headerRow: e.target.checked },
                                    })
                                  }
                                  className="w-3.5 h-3.5 accent-[#2563EB]"
                                />
                                <span>表头</span>
                              </label>
                            </div>
                            <div className="grid grid-cols-4 gap-1">
                              <button
                                type="button"
                                onClick={addRow}
                                className="h-7 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-[11px] whitespace-nowrap cursor-pointer"
                              >
                                +行
                              </button>
                              <button
                                type="button"
                                onClick={removeRow}
                                className="h-7 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-[11px] whitespace-nowrap cursor-pointer"
                              >
                                -行
                              </button>
                              <button
                                type="button"
                                onClick={addCol}
                                className="h-7 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-[11px] whitespace-nowrap cursor-pointer"
                              >
                                +列
                              </button>
                              <button
                                type="button"
                                onClick={removeCol}
                                className="h-7 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-[11px] whitespace-nowrap cursor-pointer"
                              >
                                -列
                              </button>
                            </div>
                            <div className="space-y-1 max-h-48 overflow-y-auto">
                              {tbl.rows.map((row, rIdx) => (
                                <div key={rIdx} className="flex gap-1">
                                  {row.map((cell, cIdx) =>
                                    cell.hidden ? null : (
                                      <input
                                        key={cIdx}
                                        type="text"
                                        value={cell.text}
                                        onChange={(e) => updateCell(rIdx, cIdx, e.target.value)}
                                        className="min-w-0 flex-1 h-7 px-1.5 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-[11px]"
                                      />
                                    )
                                  )}
                                </div>
                              ))}
                            </div>
                          </div>
                        );
                      })()}

                      {/* PPT-ONLY Layer Animations & Hyperlink Controls */}
                      {isSelectedPpt && (() => {
                        const anims = selectedLayer.pptBehavior?.animations || [];
                        const hlink: PptHyperlinkAction = selectedLayer.pptBehavior?.hlinkAction || {
                          kind: 'none',
                        };
                        const updateBehavior = (patch: Partial<NonNullable<ProgramLayer['pptBehavior']>>) => {
                          updateLayer(selectedLayer.id, {
                            pptBehavior: {
                              ...selectedLayer.pptBehavior,
                              ...patch,
                            },
                          });
                        };
                        return (
                          <div className="p-4 space-y-3">
                            <div className="flex items-center justify-between">
                              <h3 className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
                                PPT 动画
                              </h3>
                              <button
                                type="button"
                                onClick={() => {
                                  const newAnim: PptAnimationDef = {
                                    id: createId('anim'),
                                    effect: 'fade',
                                    trigger: 'onClick',
                                    durationMs: 450,
                                    delayMs: 0,
                                    order: activeLayers.reduce(
                                      (m, l) =>
                                        Math.max(
                                          m,
                                          ...(l.pptBehavior?.animations || []).map((a) => a.order)
                                        ),
                                      0
                                    ) + 1,
                                  };
                                  updateBehavior({ animations: [...anims, newAnim] });
                                }}
                                className="h-6 px-2 rounded bg-[#2563EB] text-white text-[11px] whitespace-nowrap cursor-pointer"
                              >
                                添加动画
                              </button>
                            </div>
                            {anims.map((anim, aIdx) => (
                              <div
                                key={anim.id}
                                className="p-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] space-y-1.5"
                              >
                                <div className="flex items-center gap-1.5">
                                  <select
                                    value={anim.effect}
                                    onChange={(e) => {
                                      const nextAnims = anims.map((a, i) =>
                                        i === aIdx
                                          ? { ...a, effect: e.target.value as PptAnimationEffect }
                                          : a
                                      );
                                      updateBehavior({ animations: nextAnims });
                                    }}
                                    className="flex-1 h-7 px-1.5 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs"
                                  >
                                    <option value="appear">出现</option>
                                    <option value="fade">淡入</option>
                                    <option value="fly_up">上飞入</option>
                                    <option value="fly_down">下飞入</option>
                                    <option value="fly_left">左飞入</option>
                                    <option value="fly_right">右飞入</option>
                                    <option value="wipe">擦除</option>
                                    <option value="zoom">缩放</option>
                                    <option value="pulse">脉冲强调</option>
                                    <option value="bounce">弹跳强调</option>
                                    <option value="fade_out">淡出退出</option>
                                    <option value="fly_out">飞出退出</option>
                                  </select>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      updateBehavior({
                                        animations: anims.filter((_, i) => i !== aIdx),
                                      });
                                    }}
                                    className="w-7 h-7 rounded flex items-center justify-center text-[#64748B] hover:text-[#DC2626] cursor-pointer"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                                <div className="grid grid-cols-2 gap-1.5">
                                  <select
                                    value={anim.trigger}
                                    onChange={(e) => {
                                      const nextAnims = anims.map((a, i) =>
                                        i === aIdx
                                          ? { ...a, trigger: e.target.value as PptAnimationTrigger }
                                          : a
                                      );
                                      updateBehavior({ animations: nextAnims });
                                    }}
                                    className="h-7 px-1.5 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-[11px]"
                                  >
                                    <option value="onClick">单击触发</option>
                                    <option value="withPrevious">与上一项</option>
                                    <option value="afterPrevious">上一项后</option>
                                  </select>
                                  <input
                                    type="number"
                                    min={50}
                                    max={5000}
                                    step={50}
                                    value={anim.durationMs}
                                    onChange={(e) => {
                                      const nextAnims = anims.map((a, i) =>
                                        i === aIdx
                                          ? { ...a, durationMs: Math.max(50, Number(e.target.value) || 450) }
                                          : a
                                      );
                                      updateBehavior({ animations: nextAnims });
                                    }}
                                    className="h-7 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-[11px] font-mono-tabular"
                                  />
                                </div>
                              </div>
                            ))}

                            <div className="pt-2 border-t border-[#E2E8F0] dark:border-[#2D3542] space-y-2">
                              <h4 className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
                                点击跳转
                              </h4>
                              <select
                                value={hlink.kind}
                                onChange={(e) =>
                                  updateBehavior({
                                    hlinkAction: {
                                      ...hlink,
                                      kind: e.target.value as PptHyperlinkKind,
                                    },
                                  })
                                }
                                className="w-full h-8 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs"
                              >
                                <option value="none">无动作</option>
                                <option value="slide">跳转指定页</option>
                                <option value="next">下一页</option>
                                <option value="prev">上一页</option>
                                <option value="first">第一页</option>
                                <option value="last">最后一页</option>
                                <option value="last_viewed">返回上页</option>
                                <option value="end_show">结束放映</option>
                                <option value="url">外部链接</option>
                              </select>
                              {hlink.kind === 'slide' && (
                                <input
                                  type="number"
                                  min={1}
                                  value={hlink.targetSlideNumber || 1}
                                  onChange={(e) =>
                                    updateBehavior({
                                      hlinkAction: {
                                        ...hlink,
                                        targetSlideNumber: Math.max(1, Number(e.target.value) || 1),
                                      },
                                    })
                                  }
                                  className="w-full h-8 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-mono-tabular"
                                  placeholder="目标页码"
                                />
                              )}
                              {hlink.kind === 'url' && (
                                <input
                                  type="text"
                                  value={hlink.url || ''}
                                  onChange={(e) =>
                                    updateBehavior({
                                      hlinkAction: { ...hlink, url: e.target.value },
                                    })
                                  }
                                  className="w-full h-8 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-mono-tabular"
                                  placeholder="https://..."
                                />
                              )}
                            </div>
                          </div>
                        );
                      })()}
                    </>
                  )
                ) : (
                  <>
                    <div className="p-4 space-y-3">
                      <h3 className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
                        基础信息
                      </h3>
                      <div>
                        <label className="block text-xs text-[#475569] dark:text-[#94A3B8] mb-1">
                          节目名称
                        </label>
                        <input
                          ref={nameInputRef}
                          type="text"
                          value={selectedItem.name}
                          onChange={(e) => updateSelectedItem({ name: e.target.value })}
                          className="w-full h-9 px-2.5 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-sm focus:outline-none focus:border-[#2563EB]"
                        />
                      </div>

                      {selectedHasTimedDriver ? (
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs text-[#475569] dark:text-[#94A3B8]">
                            节目时长
                          </span>
                          <span className="text-xs font-mono-tabular font-medium text-[#0F172A] dark:text-[#F3F4F6]">
                            {formatTimecode(
                              getEffectiveCueDuration(
                                selectedItem,
                                lyricSongs,
                                defaults.imageStayDuration
                              )
                            )}
                          </span>
                        </div>
                      ) : (
                        <div>
                          <label className="block text-xs text-[#475569] dark:text-[#94A3B8] mb-1">
                            停留时长（秒）
                          </label>
                          <input
                            type="number"
                            min={1}
                            max={3600}
                            value={selectedItem.duration}
                            onChange={(e) =>
                              updateSelectedItem({
                                duration: Math.max(1, Number(e.target.value) || 1),
                              })
                            }
                            className="w-full h-8 px-2.5 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-mono-tabular"
                          />
                        </div>
                      )}

                      <div>
                        <label className="block text-xs text-[#475569] dark:text-[#94A3B8] mb-1.5">
                          切换方式
                        </label>
                        <div className="grid grid-cols-2 gap-1 p-1 rounded bg-[#F1F5F9] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542]">
                          <button
                            type="button"
                            onClick={() => updateSelectedItem({ autoNext: true })}
                            className={`h-7 px-2 rounded text-xs font-medium whitespace-nowrap cursor-pointer ${
                              selectedItem.autoNext
                                ? 'bg-[#2563EB] text-white'
                                : 'text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F3F4F6]'
                            }`}
                          >
                            自动下一项
                          </button>
                          <button
                            type="button"
                            onClick={() => updateSelectedItem({ autoNext: false })}
                            className={`h-7 px-2 rounded text-xs font-medium whitespace-nowrap cursor-pointer ${
                              !selectedItem.autoNext
                                ? 'bg-[#2563EB] text-white'
                                : 'text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F3F4F6]'
                            }`}
                          >
                            不自动切换
                          </button>
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs text-[#475569] dark:text-[#94A3B8]">
                          舞台底色
                        </span>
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

                    {/* PPT-ONLY Program Inspector Section */}
                    {isSelectedPpt && (
                      <div className="p-4 space-y-3">
                        <h3 className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
                          幻灯片设置
                        </h3>
                        <div>
                          <label className="block text-xs text-[#475569] dark:text-[#94A3B8] mb-1">
                            切换效果
                          </label>
                          <select
                            value={
                              activePptSlide?.transition?.type ||
                              selectedItem.pptMeta?.pptTransition?.type ||
                              'none'
                            }
                            onChange={(e) =>
                              updateActivePptSlideMeta({
                                transition: {
                                  type: e.target.value as PptTransitionType,
                                  durationMs:
                                    activePptSlide?.transition?.durationMs ||
                                    selectedItem.pptMeta?.pptTransition?.durationMs ||
                                    550,
                                },
                              })
                            }
                            className="w-full h-8 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs"
                          >
                            <option value="none">无切换</option>
                            <option value="fade">淡入淡出</option>
                            <option value="push">平滑推进</option>
                            <option value="wipe">擦除</option>
                            <option value="zoom">缩放</option>
                            <option value="dissolve">溶解</option>
                          </select>
                        </div>

                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs text-[#475569] dark:text-[#94A3B8]">
                            页面底色
                          </span>
                          <input
                            type="color"
                            value={activePptSlide?.bgColor || selectedItem.bgColor || '#0F172A'}
                            onChange={(e) => updateActivePptSlideMeta({ bgColor: e.target.value })}
                            className="w-7 h-7 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-transparent cursor-pointer"
                          />
                        </div>

                        <div>
                          <label className="block text-xs text-[#475569] dark:text-[#94A3B8] mb-1">
                            演讲者备注
                          </label>
                          <textarea
                            rows={4}
                            value={getPptSlideNotes(selectedItem, safePptSlideIdx)}
                            onChange={(e) => updateActivePptSlideMeta({ notes: e.target.value })}
                            placeholder="本页备注内容"
                            className="w-full p-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs resize-y"
                          />
                        </div>
                      </div>
                    )}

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
                              updateSelectedItem({
                                inheritGlobalTransition: e.target.checked,
                              })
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
                              updateSelectedItem({
                                transitionType: e.target.value as TransitionType,
                              })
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
                                onClick={() =>
                                  updateSelectedItem({ transitionDuration: sec })
                                }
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
                                  transitionDuration: Math.max(
                                    0,
                                    Number(e.target.value) || 0
                                  ),
                                })
                              }
                              className="h-7 w-16 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-mono-tabular"
                            />
                          </div>
                        </div>
                      )}
                    </div>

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
                        <span className="text-xs text-[#475569] dark:text-[#94A3B8]">
                          兜底纯色
                        </span>
                        <input
                          type="color"
                          value={selectedItem.fallbackBgColor}
                          onChange={(e) =>
                            updateSelectedItem({ fallbackBgColor: e.target.value })
                          }
                          className="w-7 h-7 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-transparent cursor-pointer"
                        />
                      </div>
                    </div>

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
                  </>
                )}
              </div>
            </>
          )}
        </aside>
      </div>

      {/* Floating Right-Click Context Menu */}
      {ctxMenu && (
        <ContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          items={
            ctxMenu.kind === 'cue'
              ? buildCueContextMenu(ctxMenu.targetIndex)
              : buildLayerContextMenu(ctxMenu.layerId)
          }
          onClose={() => setCtxMenu(null)}
        />
      )}
    </div>
  );
});
