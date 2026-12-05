import { useEffect, useRef, useState } from 'react';
import {
  GlobalDefaults,
  MediaAsset,
  ProgramItem,
  ProgramLayer,
  Project,
  ProjectSnapshotTag,
  TransitionType,
  createId,
  createLayerFromAsset,
  getProgramLayers,
} from './types/program';
import {
  ThemeMode,
  cloneProject,
  createBlankProject,
  exportProjectConfig,
  importProjectConfig,
  loadLastActiveProjectId,
  loadProjects,
  loadTheme,
  saveLastActiveProjectId,
  saveProjects,
  saveTheme,
} from './services/projectStore';
import {
  ingestFileToAsset,
  loadMediaLibrary,
  saveMediaLibrary,
} from './services/mediaLibraryStore';
import { RibbonBar } from './components/RibbonBar';
import { ProjectsPage } from './components/ProjectsPage';
import { StudioHandle, StudioPage } from './components/StudioPage';
import { ImportPage } from './components/ImportPage';
import { RehearsalPage } from './components/RehearsalPage';
import { DefaultsPage } from './components/DefaultsPage';
import { Modal } from './components/Modal';
import { NewProjectModal } from './components/NewProjectModal';
import { BatchEditModal } from './components/BatchEditModal';
import { MediaLibraryModal } from './components/MediaLibraryModal';
import { AssetPickerDrawer } from './components/AssetPickerDrawer';

const MAX_UNDO_STEPS = 20;

export default function App() {
  const [theme, setTheme] = useState<ThemeMode>(() => loadTheme());
  const [projects, setProjects] = useState<Project[]>(() => loadProjects());
  const [mediaAssets, setMediaAssets] = useState<MediaAsset[]>(() => loadMediaLibrary());

  const [activeProjectId, setActiveProjectId] = useState<string | null>(() => {
    const loaded = loadProjects();
    if (loaded.length === 0) return null;
    const lastId = loadLastActiveProjectId();
    return loaded.some((p) => p.id === lastId) ? lastId : null;
  });

  // Start on Projects screen when no project is active
  const [viewMode, setViewMode] = useState<'projects' | 'studio' | 'rehearsal'>('projects');
  const [rehearsalStartIndex, setRehearsalStartIndex] = useState(0);

  // Studio selection & multi-select state
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [multiSelectMode, setMultiSelectMode] = useState(false);
  const [checkedIds, setCheckedIds] = useState<string[]>([]);

  // Desktop Modals
  const [newProjectModalOpen, setNewProjectModalOpen] = useState(false);
  const [manageProjectsModalOpen, setManageProjectsModalOpen] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importInsertIndex, setImportInsertIndex] = useState<number | null>(null);
  const [defaultsModalOpen, setDefaultsModalOpen] = useState(false);
  const [batchModalOpen, setBatchModalOpen] = useState(false);
  const [mediaLibraryOpen, setMediaLibraryOpen] = useState(false);
  const [assetPickerOpen, setAssetPickerOpen] = useState(false);
  const [assetPickerMode, setAssetPickerMode] = useState<'add_layers' | 'create_cue'>('add_layers');
  const [assetPickerInsertIndex, setAssetPickerInsertIndex] = useState<number | undefined>(undefined);

  // 20-step undo / redo stacks
  const [undoStack, setUndoStack] = useState<ProgramItem[][]>([]);
  const [redoStack, setRedoStack] = useState<ProgramItem[][]>([]);

  // Subtle transient notification toast
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const studioRef = useRef<StudioHandle>(null);
  const configFileInputRef = useRef<HTMLInputElement>(null);

  const activeProject = projects.find((p) => p.id === activeProjectId) || null;

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    saveTheme(theme);
  }, [theme]);

  useEffect(() => {
    saveProjects(projects);
  }, [projects]);

  useEffect(() => {
    saveMediaLibrary(mediaAssets);
  }, [mediaAssets]);

  useEffect(() => {
    saveLastActiveProjectId(activeProjectId);
  }, [activeProjectId]);

  useEffect(() => {
    if (!activeProject || activeProject.items.length === 0) {
      setSelectedId(null);
      return;
    }
    if (!selectedId || !activeProject.items.some((it) => it.id === selectedId)) {
      setSelectedId(activeProject.items[0].id);
    }
  }, [activeProject?.id, activeProject?.items.length]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (activeProject) {
          handleQuickSave();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const showToast = (msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((curr) => (curr === msg ? null : curr));
    }, 2600);
  };

  const registerAssets = (newAssets: MediaAsset[]) => {
    if (newAssets.length === 0) return;
    setMediaAssets((prev) => [...newAssets, ...prev]);
  };

  const handleUploadToLibrary = async (files: FileList) => {
    const added: MediaAsset[] = [];
    for (const f of Array.from(files)) {
      const a = await ingestFileToAsset(f);
      if (a) added.push(a);
    }
    if (added.length > 0) {
      registerAssets(added);
      showToast(`已入库 ${added.length} 项素材`);
    }
  };

  const handleRenameAsset = (id: string, name: string) => {
    setMediaAssets((prev) => prev.map((a) => (a.id === id ? { ...a, name } : a)));
  };

  const handleDeleteAsset = (id: string) => {
    setMediaAssets((prev) => prev.filter((a) => a.id !== id));
    showToast('已从素材库移除');
  };

  const handleOpenProject = (id: string) => {
    if (id !== activeProjectId) {
      setUndoStack([]);
      setRedoStack([]);
      setCheckedIds([]);
      setMultiSelectMode(false);
    }
    setActiveProjectId(id);
    setViewMode('studio');
    setManageProjectsModalOpen(false);
  };

  const handleCreateProject = (
    name: string,
    notes: string,
    tag: ProjectSnapshotTag
  ) => {
    const created = createBlankProject(name, notes, tag);
    setProjects((prev) => [created, ...prev]);
    setActiveProjectId(created.id);
    setUndoStack([]);
    setRedoStack([]);
    setCheckedIds([]);
    setMultiSelectMode(false);
    setViewMode('studio');
    setManageProjectsModalOpen(false);
    showToast(`已创建 ${created.name}`);
  };

  const handleSaveSnapshot = (project: Project, tag: ProjectSnapshotTag) => {
    const suffix = tag === 'rehearsal' ? '彩排版' : '正式版';
    const snapshot = cloneProject(project, `${project.name} - ${suffix}`, tag);
    setProjects((prev) => [snapshot, ...prev]);
    showToast(`已另存 ${snapshot.name}`);
  };

  const handleDuplicateProject = (project: Project) => {
    const copy = cloneProject(project, `${project.name} 副本`);
    setProjects((prev) => [copy, ...prev]);
    showToast(`已复制 ${copy.name}`);
  };

  const handleDeleteProject = (id: string) => {
    setProjects((prev) => prev.filter((p) => p.id !== id));
    if (activeProjectId === id) {
      setActiveProjectId(null);
      setUndoStack([]);
      setRedoStack([]);
      setCheckedIds([]);
      setViewMode('projects');
    }
    showToast('方案已删除');
  };

  const handleImportProjectFile = async (file: File) => {
    try {
      const imported = await importProjectConfig(file);
      setProjects((prev) => [imported, ...prev]);
      setActiveProjectId(imported.id);
      setUndoStack([]);
      setRedoStack([]);
      setCheckedIds([]);
      setViewMode('studio');
      setManageProjectsModalOpen(false);
      showToast(`已导入方案 ${imported.name}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '导入失败');
    }
  };

  const commitProjectItems = (nextItems: ProgramItem[]) => {
    if (!activeProject) return;
    setUndoStack((prev) => [...prev.slice(-(MAX_UNDO_STEPS - 1)), activeProject.items]);
    setRedoStack([]);
    const validIds = new Set(nextItems.map((it) => it.id));
    setCheckedIds((prev) => prev.filter((id) => validIds.has(id)));
    const now = new Date().toISOString();
    setProjects((prev) =>
      prev.map((p) =>
        p.id === activeProject.id ? { ...p, items: nextItems, updatedAt: now } : p
      )
    );
  };

  const handleUndo = () => {
    if (!activeProject || undoStack.length === 0) return;
    const previousItems = undoStack[undoStack.length - 1];
    setUndoStack((prev) => prev.slice(0, -1));
    setRedoStack((prev) => [...prev.slice(-(MAX_UNDO_STEPS - 1)), activeProject.items]);
    const now = new Date().toISOString();
    setProjects((prev) =>
      prev.map((p) =>
        p.id === activeProject.id ? { ...p, items: previousItems, updatedAt: now } : p
      )
    );
  };

  const handleRedo = () => {
    if (!activeProject || redoStack.length === 0) return;
    const nextItems = redoStack[redoStack.length - 1];
    setRedoStack((prev) => prev.slice(0, -1));
    setUndoStack((prev) => [...prev.slice(-(MAX_UNDO_STEPS - 1)), activeProject.items]);
    const now = new Date().toISOString();
    setProjects((prev) =>
      prev.map((p) =>
        p.id === activeProject.id ? { ...p, items: nextItems, updatedAt: now } : p
      )
    );
  };

  const handleUpdateDefaults = (nextDefaults: GlobalDefaults) => {
    if (!activeProject) return;
    const now = new Date().toISOString();
    setProjects((prev) =>
      prev.map((p) =>
        p.id === activeProject.id
          ? { ...p, defaults: nextDefaults, updatedAt: now }
          : p
      )
    );
  };

  const handleApplyDefaultsToAll = (nextDefaults: GlobalDefaults) => {
    if (!activeProject) return;
    const updatedItems = activeProject.items.map((it) => ({
      ...it,
      transitionType: nextDefaults.transitionType,
      transitionDuration: nextDefaults.transitionDuration,
      volume: nextDefaults.volume,
      fitMode: nextDefaults.fitMode,
      bgColor: nextDefaults.bgColor,
      duration: it.type === 'video' ? it.duration : nextDefaults.imageStayDuration,
    }));
    commitProjectItems(updatedItems);
    showToast('已应用模板至全部节目');
  };

  const handleQuickSave = () => {
    if (!activeProject) return;
    const now = new Date().toISOString();
    setProjects((prev) =>
      prev.map((p) => (p.id === activeProject.id ? { ...p, updatedAt: now } : p))
    );
    showToast('已保存');
  };

  const handleImportItemsFromModal = (newItems: ProgramItem[], summaryText: string) => {
    if (!activeProject) return;
    const next = [...activeProject.items];
    const insertIdx =
      importInsertIndex !== null
        ? Math.max(0, Math.min(next.length, importInsertIndex))
        : next.length;
    next.splice(insertIdx, 0, ...newItems);
    commitProjectItems(next);
    if (newItems[0]) setSelectedId(newItems[0].id);
    setImportInsertIndex(null);
    setImportModalOpen(false);
    showToast(summaryText);
  };

  const handleAddLayerFromAsset = (asset: MediaAsset) => {
    if (!activeProject) return;
    const targetItem = activeProject.items.find((it) => it.id === selectedId);
    if (!targetItem) return;

    const existingLayers = getProgramLayers(targetItem);
    const isEmpty = existingLayers.length === 0;
    const newLayer = createLayerFromAsset(asset, activeProject.defaults, isEmpty);
    const nextLayers = [newLayer, ...existingLayers];

    const nextItems = activeProject.items.map((it) => {
      if (it.id !== targetItem.id) return it;
      return {
        ...it,
        type: it.type === 'blank' ? asset.type : it.type,
        thumbnailDataUrl: it.thumbnailDataUrl || asset.thumbnailDataUrl,
        layers: nextLayers,
      };
    });
    commitProjectItems(nextItems);
    showToast(`已置入图层 ${asset.name}`);
  };

  const handleCreateProgramFromAsset = (asset: MediaAsset) => {
    if (!activeProject) return;
    const isVid = asset.type === 'video';
    const dur = isVid ? asset.duration || 10 : activeProject.defaults.imageStayDuration;
    const layer = createLayerFromAsset(asset, activeProject.defaults, true);
    const newItem: ProgramItem = {
      id: createId('cue'),
      name: asset.name,
      type: asset.type,
      mediaId: asset.mediaId,
      mediaName: asset.fileName,
      thumbnailDataUrl: asset.thumbnailDataUrl,
      duration: dur,
      naturalDuration: isVid ? dur : undefined,
      startTime: 0,
      endTime: isVid ? dur : 0,
      loop: false,
      autoNext: true,
      volume: activeProject.defaults.volume,
      muted: false,
      fitMode: activeProject.defaults.fitMode,
      bgColor: activeProject.defaults.bgColor,
      inheritGlobalTransition: true,
      transitionType: activeProject.defaults.transitionType,
      transitionDuration: activeProject.defaults.transitionDuration,
      fallbackBgColor: '#000000',
      notes: '',
      layers: [layer],
    };
    commitProjectItems([...activeProject.items, newItem]);
    setSelectedId(newItem.id);
    showToast(`已新建节目 ${asset.name}`);
  };

  const handleOpenAssetPicker = (
    targetMode: 'add_layers' | 'create_cue',
    insertAtIndex?: number
  ) => {
    setAssetPickerMode(targetMode);
    setAssetPickerInsertIndex(insertAtIndex);
    setAssetPickerOpen(true);
  };

  const handleAddAssetsAsLayers = (assets: MediaAsset[]) => {
    if (!activeProject || assets.length === 0) return;
    const targetItem = activeProject.items.find((it) => it.id === selectedId);
    if (!targetItem) return;

    const existingLayers = getProgramLayers(targetItem);
    const newLayers: ProgramLayer[] = assets.map((asset, idx) => {
      const isFirstEmpty = existingLayers.length === 0 && idx === 0;
      const layer = createLayerFromAsset(asset, activeProject.defaults, isFirstEmpty);
      if (!isFirstEmpty) {
        const offset = ((existingLayers.length + idx) * 4) % 24;
        layer.x = Math.min(60, layer.x + offset);
        layer.y = Math.min(60, layer.y + offset);
      }
      return layer;
    });

    const nextLayers = [...newLayers, ...existingLayers];
    const nextItems = activeProject.items.map((it) => {
      if (it.id !== targetItem.id) return it;
      return {
        ...it,
        type: it.type === 'blank' ? assets[0].type : it.type,
        thumbnailDataUrl: it.thumbnailDataUrl || assets[0].thumbnailDataUrl,
        layers: nextLayers,
      };
    });
    commitProjectItems(nextItems);
    showToast(`已置入 ${newLayers.length} 个图层`);
  };

  const handleCreateProgramsFromAssets = (assets: MediaAsset[]) => {
    if (!activeProject || assets.length === 0) return;
    const newItems: ProgramItem[] = assets.map((asset) => {
      const isVid = asset.type === 'video';
      const dur = isVid ? asset.duration || 10 : activeProject.defaults.imageStayDuration;
      const layer = createLayerFromAsset(asset, activeProject.defaults, true);
      return {
        id: createId('cue'),
        name: asset.name,
        type: asset.type,
        mediaId: asset.mediaId,
        mediaName: asset.fileName,
        thumbnailDataUrl: asset.thumbnailDataUrl,
        duration: dur,
        naturalDuration: isVid ? dur : undefined,
        startTime: 0,
        endTime: isVid ? dur : 0,
        loop: false,
        autoNext: true,
        volume: activeProject.defaults.volume,
        muted: false,
        fitMode: activeProject.defaults.fitMode,
        bgColor: activeProject.defaults.bgColor,
        inheritGlobalTransition: true,
        transitionType: activeProject.defaults.transitionType,
        transitionDuration: activeProject.defaults.transitionDuration,
        fallbackBgColor: '#000000',
        notes: '',
        layers: [layer],
      };
    });
    const next = [...activeProject.items];
    const insertIdx =
      assetPickerInsertIndex !== undefined
        ? Math.max(0, Math.min(next.length, assetPickerInsertIndex))
        : next.length;
    next.splice(insertIdx, 0, ...newItems);
    commitProjectItems(next);
    if (newItems[0]) setSelectedId(newItems[0].id);
    showToast(`已新建 ${newItems.length} 个节目`);
  };

  const handleDropAssetOnStage = (assetId: string, xPct: number, yPct: number) => {
    if (!activeProject) return;
    const asset = mediaAssets.find((a) => a.id === assetId);
    if (!asset) return;

    const targetItem = activeProject.items.find((it) => it.id === selectedId);
    if (!targetItem) {
      handleCreateProgramsFromAssets([asset]);
      return;
    }

    const existingLayers = getProgramLayers(targetItem);
    const newLayer = createLayerFromAsset(
      asset,
      activeProject.defaults,
      existingLayers.length === 0
    );
    const layerWidth = 40;
    const layerHeight = 40;
    newLayer.x = Math.max(0, Math.min(100 - layerWidth, Math.round(xPct - layerWidth / 2)));
    newLayer.y = Math.max(0, Math.min(100 - layerHeight, Math.round(yPct - layerHeight / 2)));
    newLayer.width = layerWidth;
    newLayer.height = layerHeight;

    const nextLayers = [newLayer, ...existingLayers];
    const nextItems = activeProject.items.map((it) => {
      if (it.id !== targetItem.id) return it;
      return {
        ...it,
        type: it.type === 'blank' ? asset.type : it.type,
        thumbnailDataUrl: it.thumbnailDataUrl || asset.thumbnailDataUrl,
        layers: nextLayers,
      };
    });
    commitProjectItems(nextItems);
    showToast(`已添加图层 ${asset.name}`);
  };

  const handleBatchTransition = (type: TransitionType, duration: number) => {
    if (!activeProject || checkedIds.length === 0) return;
    const set = new Set(checkedIds);
    const next = activeProject.items.map((it) =>
      set.has(it.id)
        ? {
            ...it,
            inheritGlobalTransition: false,
            transitionType: type,
            transitionDuration: duration,
          }
        : it
    );
    commitProjectItems(next);
    showToast(`已更新 ${checkedIds.length} 条转场`);
  };

  const handleBatchVolume = (volume: number) => {
    if (!activeProject || checkedIds.length === 0) return;
    const set = new Set(checkedIds);
    const next = activeProject.items.map((it) =>
      set.has(it.id) ? { ...it, volume } : it
    );
    commitProjectItems(next);
    showToast(`已更新 ${checkedIds.length} 条音量`);
  };

  const handleBatchDelete = () => {
    if (!activeProject || checkedIds.length === 0) return;
    const set = new Set(checkedIds);
    const next = activeProject.items.filter((it) => !set.has(it.id));
    commitProjectItems(next);
    setCheckedIds([]);
    showToast('已批量删除');
  };

  const selectedIndex = activeProject
    ? activeProject.items.findIndex((it) => it.id === selectedId)
    : -1;

  const isStudioVisible = Boolean(activeProject && viewMode === 'studio');
  const isRehearsalVisible = Boolean(activeProject && viewMode === 'rehearsal');

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-[#F8FAFC] text-[#0F172A] dark:bg-[#111418] dark:text-[#F3F4F6]">
      <input
        ref={configFileInputRef}
        type="file"
        accept=".json"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleImportProjectFile(f);
          e.target.value = '';
        }}
      />

      {!isRehearsalVisible && (
        <RibbonBar
          activeProjectName={isStudioVisible && activeProject ? activeProject.name : null}
          theme={theme}
          onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
          onNewProjectModal={() => setNewProjectModalOpen(true)}
          onManageProjectsModal={() => setManageProjectsModalOpen(true)}
          onQuickSave={handleQuickSave}
          onSaveSnapshot={(tag) => activeProject && handleSaveSnapshot(activeProject, tag)}
          onExportProject={() => activeProject && exportProjectConfig(activeProject)}
          onTriggerImportConfig={() => configFileInputRef.current?.click()}
          onOpenDefaultsModal={() => setDefaultsModalOpen(true)}
          hasSelection={selectedIndex >= 0}
          canMoveUp={selectedIndex > 0}
          canMoveDown={
            Boolean(activeProject) &&
            selectedIndex >= 0 &&
            selectedIndex < activeProject!.items.length - 1
          }
          canUndo={undoStack.length > 0}
          canRedo={redoStack.length > 0}
          itemCount={activeProject?.items.length || 0}
          multiSelectMode={multiSelectMode}
          selectedCount={checkedIds.length}
          defaults={
            activeProject?.defaults || {
              transitionType: 'fade',
              transitionDuration: 1,
              imageStayDuration: 6,
              volume: 85,
              fitMode: 'contain',
              bgColor: '#000000',
            }
          }
          onUndo={handleUndo}
          onRedo={handleRedo}
          onAddVideo={() => studioRef.current?.triggerAddVideo()}
          onAddImage={() => studioRef.current?.triggerAddImage()}
          onAddBlank={() => studioRef.current?.triggerAddBlank()}
          onOpenImportModal={() => {
            setImportInsertIndex(null);
            setImportModalOpen(true);
          }}
          onOpenMediaLibrary={() => setMediaLibraryOpen(true)}
          onMoveUp={() => studioRef.current?.triggerMoveUp()}
          onMoveDown={() => studioRef.current?.triggerMoveDown()}
          onDuplicate={() => studioRef.current?.triggerDuplicate()}
          onDelete={() => studioRef.current?.triggerDelete()}
          onToggleMultiSelect={() => {
            setMultiSelectMode((m) => !m);
            setCheckedIds([]);
          }}
          onOpenBatchModal={() => setBatchModalOpen(true)}
          onClearAll={() => commitProjectItems([])}
          onUpdateDefaults={handleUpdateDefaults}
          onApplyDefaultsAll={() =>
            activeProject && handleApplyDefaultsToAll(activeProject.defaults)
          }
          onSimulateTransition={() => studioRef.current?.triggerSimulateTransition()}
          onToggleFallbackTest={() => studioRef.current?.triggerToggleFallbackTest()}
          onStartRehearsalFromStart={() => {
            setRehearsalStartIndex(0);
            setViewMode('rehearsal');
          }}
          onStartRehearsalFromCurrent={() => {
            setRehearsalStartIndex(Math.max(0, selectedIndex));
            setViewMode('rehearsal');
          }}
        />
      )}

      {isRehearsalVisible && activeProject ? (
        <RehearsalPage
          items={activeProject.items}
          defaults={activeProject.defaults}
          initialIndex={rehearsalStartIndex}
          onBackToStudio={() => setViewMode('studio')}
        />
      ) : isStudioVisible && activeProject ? (
        <StudioPage
          ref={studioRef}
          items={activeProject.items}
          defaults={activeProject.defaults}
          selectedId={selectedId}
          onSelectId={setSelectedId}
          multiSelectMode={multiSelectMode}
          checkedIds={checkedIds}
          onToggleCheckId={(id) =>
            setCheckedIds((prev) =>
              prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
            )
          }
          onToggleMultiSelect={() => {
            setMultiSelectMode((m) => !m);
            setCheckedIds([]);
          }}
          canUndo={undoStack.length > 0}
          canRedo={redoStack.length > 0}
          onUndo={handleUndo}
          onRedo={handleRedo}
          onCommitItems={commitProjectItems}
          onRegisterAssets={registerAssets}
          onOpenImportModal={(idx) => {
            setImportInsertIndex(idx ?? null);
            setImportModalOpen(true);
          }}
          onOpenMediaLibrary={() => setMediaLibraryOpen(true)}
          onOpenAssetPicker={handleOpenAssetPicker}
          onDropAssetOnStage={handleDropAssetOnStage}
          onStartRehearsalAt={(idx) => {
            setRehearsalStartIndex(idx);
            setViewMode('rehearsal');
          }}
          onOpenBatchModal={() => setBatchModalOpen(true)}
        />
      ) : (
        <ProjectsPage
          projects={projects}
          activeProjectId={activeProjectId}
          onCreateProject={handleCreateProject}
          onOpenProject={handleOpenProject}
          onSaveSnapshot={handleSaveSnapshot}
          onDuplicateProject={handleDuplicateProject}
          onDeleteProject={handleDeleteProject}
          onExportProject={exportProjectConfig}
          onImportProjectFile={(f) => void handleImportProjectFile(f)}
        />
      )}

      {/* Desktop Modals */}
      <NewProjectModal
        open={newProjectModalOpen}
        onClose={() => setNewProjectModalOpen(false)}
        onCreate={handleCreateProject}
      />

      <Modal
        open={manageProjectsModalOpen}
        title="方案管理"
        onClose={() => setManageProjectsModalOpen(false)}
        maxWidthClass="max-w-5xl"
      >
        <ProjectsPage
          projects={projects}
          activeProjectId={activeProjectId}
          onCreateProject={handleCreateProject}
          onOpenProject={handleOpenProject}
          onSaveSnapshot={handleSaveSnapshot}
          onDuplicateProject={handleDuplicateProject}
          onDeleteProject={handleDeleteProject}
          onExportProject={exportProjectConfig}
          onImportProjectFile={(f) => void handleImportProjectFile(f)}
        />
      </Modal>

      <MediaLibraryModal
        open={mediaLibraryOpen}
        assets={mediaAssets}
        hasActiveProgram={Boolean(isStudioVisible && selectedId)}
        onClose={() => setMediaLibraryOpen(false)}
        onUploadFiles={handleUploadToLibrary}
        onRenameAsset={handleRenameAsset}
        onDeleteAsset={handleDeleteAsset}
        onAddLayerToCurrent={handleAddLayerFromAsset}
        onCreateProgramFromAsset={handleCreateProgramFromAsset}
      />

      <AssetPickerDrawer
        open={assetPickerOpen}
        assets={mediaAssets}
        hasActiveProgram={Boolean(isStudioVisible && selectedId)}
        onClose={() => setAssetPickerOpen(false)}
        onUploadFiles={handleUploadToLibrary}
        onAddAssetsAsLayers={handleAddAssetsAsLayers}
        onCreateProgramFromAssets={handleCreateProgramsFromAssets}
        onOpenFullLibrary={() => setMediaLibraryOpen(true)}
      />

      {activeProject && (
        <>
          <Modal
            open={importModalOpen}
            title="导入 PPTX / 批量媒体"
            onClose={() => {
              setImportModalOpen(false);
              setImportInsertIndex(null);
            }}
            maxWidthClass="max-w-5xl"
          >
            <ImportPage
              defaults={activeProject.defaults}
              onRegisterAssets={registerAssets}
              onImportProgramItems={handleImportItemsFromModal}
              onBackToStudio={() => {
                setImportModalOpen(false);
                setImportInsertIndex(null);
              }}
            />
          </Modal>

          <Modal
            open={defaultsModalOpen}
            title="默认模板设置"
            onClose={() => setDefaultsModalOpen(false)}
            maxWidthClass="max-w-2xl"
          >
            <DefaultsPage
              defaults={activeProject.defaults}
              itemCount={activeProject.items.length}
              onUpdateDefaults={handleUpdateDefaults}
              onApplyToAllItems={(d) => {
                handleApplyDefaultsToAll(d);
                setDefaultsModalOpen(false);
              }}
            />
          </Modal>

          <BatchEditModal
            open={batchModalOpen}
            selectedCount={checkedIds.length}
            defaults={activeProject.defaults}
            onClose={() => setBatchModalOpen(false)}
            onApplyTransition={handleBatchTransition}
            onApplyVolume={handleBatchVolume}
            onBatchDelete={handleBatchDelete}
          />
        </>
      )}

      {toastMsg && (
        <div className="fixed bottom-5 right-5 z-50 px-4 py-2.5 rounded-md bg-[#0F172A] dark:bg-[#F3F4F6] text-[#FFFFFF] dark:text-[#0F172A] text-xs font-medium border border-[#334155] dark:border-[#CBD5E1]">
          {toastMsg}
        </div>
      )}
    </div>
  );
}
