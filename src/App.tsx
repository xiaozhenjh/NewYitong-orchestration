import { useEffect, useState } from 'react';
import {
  AppPage,
  GlobalDefaults,
  ProgramItem,
  Project,
  ProjectSnapshotTag,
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
import { TopNav } from './components/TopNav';
import { ProjectsPage } from './components/ProjectsPage';
import { StudioPage } from './components/StudioPage';
import { ImportPage } from './components/ImportPage';
import { RehearsalPage } from './components/RehearsalPage';
import { DefaultsPage } from './components/DefaultsPage';

const MAX_UNDO_STEPS = 20;

export default function App() {
  const [theme, setTheme] = useState<ThemeMode>(() => loadTheme());
  const [projects, setProjects] = useState<Project[]>(() => loadProjects());
  const [activeProjectId, setActiveProjectId] = useState<string | null>(() => {
    const loaded = loadProjects();
    const lastId = loadLastActiveProjectId();
    return loaded.some((p) => p.id === lastId) ? lastId : null;
  });

  // Always start on Projects page with empty project list on first launch
  const [currentPage, setCurrentPage] = useState<AppPage>('projects');

  // 20-step undo / redo stacks for current active project items
  const [undoStack, setUndoStack] = useState<ProgramItem[][]>([]);
  const [redoStack, setRedoStack] = useState<ProgramItem[][]>([]);

  // Subtle transient notification toast
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    saveTheme(theme);
  }, [theme]);

  useEffect(() => {
    saveProjects(projects);
  }, [projects]);

  useEffect(() => {
    saveLastActiveProjectId(activeProjectId);
  }, [activeProjectId]);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((curr) => (curr === msg ? null : curr));
    }, 2600);
  };

  const activeProject = projects.find((p) => p.id === activeProjectId) || null;

  const handleOpenProject = (id: string) => {
    if (id !== activeProjectId) {
      setUndoStack([]);
      setRedoStack([]);
    }
    setActiveProjectId(id);
    setCurrentPage('studio');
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
    setCurrentPage('studio');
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
      setCurrentPage('projects');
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
      setCurrentPage('studio');
      showToast(`已导入方案 ${imported.name}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '导入失败');
    }
  };

  const commitProjectItems = (nextItems: ProgramItem[]) => {
    if (!activeProject) return;
    setUndoStack((prev) => [...prev.slice(-(MAX_UNDO_STEPS - 1)), activeProject.items]);
    setRedoStack([]);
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
    showToast('已应用默认模板至全部节目');
  };

  const handleQuickSave = () => {
    if (!activeProject) return;
    const now = new Date().toISOString();
    setProjects((prev) =>
      prev.map((p) => (p.id === activeProject.id ? { ...p, updatedAt: now } : p))
    );
    showToast('已保存');
  };

  const handleImportItemsFromPage = (newItems: ProgramItem[], summaryText: string) => {
    if (!activeProject) return;
    commitProjectItems([...activeProject.items, ...newItems]);
    setCurrentPage('studio');
    showToast(summaryText);
  };

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-[#F8FAFC] text-[#0F172A] dark:bg-[#111418] dark:text-[#F3F4F6]">
      <TopNav
        currentPage={currentPage}
        onNavigate={(page) => {
          if (page !== 'projects' && !activeProject) return;
          setCurrentPage(page);
        }}
        activeProjectName={activeProject?.name || null}
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        onQuickSave={handleQuickSave}
      />

      {currentPage === 'projects' || !activeProject ? (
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
      ) : currentPage === 'studio' ? (
        <StudioPage
          items={activeProject.items}
          defaults={activeProject.defaults}
          canUndo={undoStack.length > 0}
          canRedo={redoStack.length > 0}
          onUndo={handleUndo}
          onRedo={handleRedo}
          onCommitItems={commitProjectItems}
          onOpenImportPage={() => setCurrentPage('import')}
          onOpenRehearsalPage={() => setCurrentPage('rehearsal')}
        />
      ) : currentPage === 'import' ? (
        <ImportPage
          defaults={activeProject.defaults}
          onImportProgramItems={handleImportItemsFromPage}
          onBackToStudio={() => setCurrentPage('studio')}
        />
      ) : currentPage === 'rehearsal' ? (
        <RehearsalPage
          items={activeProject.items}
          defaults={activeProject.defaults}
          onBackToStudio={() => setCurrentPage('studio')}
        />
      ) : (
        <DefaultsPage
          defaults={activeProject.defaults}
          itemCount={activeProject.items.length}
          onUpdateDefaults={handleUpdateDefaults}
          onApplyToAllItems={handleApplyDefaultsToAll}
        />
      )}

      {toastMsg && (
        <div className="fixed bottom-16 md:bottom-5 right-5 z-50 px-4 py-2.5 rounded-md bg-[#0F172A] dark:bg-[#F3F4F6] text-[#FFFFFF] dark:text-[#0F172A] text-xs font-medium border border-[#334155] dark:border-[#CBD5E1]">
          {toastMsg}
        </div>
      )}
    </div>
  );
}
