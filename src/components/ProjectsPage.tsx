import { useEffect, useRef, useState } from 'react';
import { Plus, Search, Upload, Download, Copy, Trash2, FolderOpen } from 'lucide-react';
import {
  LyricSong,
  Project,
  ProjectSnapshotTag,
  formatDurationCompact,
  getEffectiveCueDuration,
  getSnapshotTagLabel,
} from '../types/program';
import { subscribeLyricSongs } from '../services/lyricStore';

interface ProjectsPageProps {
  projects: Project[];
  activeProjectId: string | null;
  onCreateProject: (name: string, notes: string, tag: ProjectSnapshotTag) => void;
  onOpenProject: (id: string) => void;
  onSaveSnapshot: (project: Project, tag: ProjectSnapshotTag) => void;
  onDuplicateProject: (project: Project) => void;
  onDeleteProject: (id: string) => void;
  onExportProject: (project: Project) => void;
  onImportProjectFile: (file: File) => void;
}

export function ProjectsPage({
  projects,
  activeProjectId,
  onCreateProject,
  onOpenProject,
  onSaveSnapshot,
  onDuplicateProject,
  onDeleteProject,
  onExportProject,
  onImportProjectFile,
}: ProjectsPageProps) {
  const [name, setName] = useState('');
  const [notes, setNotes] = useState('');
  const [versionTag, setVersionTag] = useState<ProjectSnapshotTag>('draft');
  const [searchQuery, setSearchQuery] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [lyricSongs, setLyricSongs] = useState<LyricSong[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => subscribeLyricSongs(setLyricSongs), []);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    onCreateProject(name.trim(), notes.trim(), versionTag);
    setName('');
    setNotes('');
    setVersionTag('draft');
  };

  const filteredProjects = projects.filter((p) => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      p.name.toLowerCase().includes(q) ||
      p.notes.toLowerCase().includes(q) ||
      getSnapshotTagLabel(p.versionTag).includes(q)
    );
  });

  const formatDateTime = (iso: string) => {
    try {
      const d = new Date(iso);
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const dd = String(d.getDate()).padStart(2, '0');
      const hh = String(d.getHours()).padStart(2, '0');
      const min = String(d.getMinutes()).padStart(2, '0');
      return `${d.getFullYear()}-${mm}-${dd} ${hh}:${min}`;
    } catch {
      return iso;
    }
  };

  const computeTotalDuration = (project: Project) => {
    return project.items.reduce(
      (sum, item) =>
        sum + getEffectiveCueDuration(item, lyricSongs, project.defaults.imageStayDuration),
      0
    );
  };

  return (
    <div className="flex-1 overflow-y-auto p-4 lg:p-6 pb-20 md:pb-6">
      <div className="max-w-7xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Create Project Form */}
        <section className="lg:col-span-4 bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] rounded-lg p-5">
          <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F3F4F6] mb-4">
            新建演出方案
          </h2>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="proj-name"
                className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1.5"
              >
                方案名称
              </label>
              <input
                id="proj-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：2026 年会主舞台"
                required
                className="w-full h-10 px-3 rounded-md bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-sm text-[#0F172A] dark:text-[#F3F4F6] placeholder-[#94A3B8] focus:outline-none focus:border-[#2563EB]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1.5">
                版本类型
              </label>
              <div className="grid grid-cols-3 gap-1.5 p-1 bg-[#F1F5F9] dark:bg-[#111418] rounded-md border border-[#E2E8F0] dark:border-[#2D3542]">
                {(['draft', 'rehearsal', 'live'] as ProjectSnapshotTag[]).map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => setVersionTag(tag)}
                    className={`h-8 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      versionTag === tag
                        ? 'bg-[#2563EB] text-white'
                        : 'text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F3F4F6]'
                    }`}
                  >
                    {getSnapshotTagLabel(tag)}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label
                htmlFor="proj-notes"
                className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1.5"
              >
                演出备注
              </label>
              <textarea
                id="proj-notes"
                rows={3}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="场地、场次或注意事项"
                className="w-full p-3 rounded-md bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-sm text-[#0F172A] dark:text-[#F3F4F6] placeholder-[#94A3B8] focus:outline-none focus:border-[#2563EB] resize-none"
              />
            </div>

            <div className="flex items-center gap-2 pt-1">
              <button
                type="submit"
                disabled={!name.trim()}
                className="flex-1 h-10 px-4 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white text-sm font-medium transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>新建</span>
              </button>

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="h-10 px-3.5 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] hover:bg-[#E2E8F0] dark:hover:bg-[#2D3542] text-sm font-medium text-[#0F172A] dark:text-[#F3F4F6] transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Upload className="w-4 h-4" />
                <span>导入配置</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) onImportProjectFile(file);
                  e.target.value = '';
                }}
              />
            </div>
          </form>
        </section>

        {/* Right: Project List */}
        <section className="lg:col-span-8 bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] rounded-lg overflow-hidden">
          <div className="p-4 border-b border-[#E2E8F0] dark:border-[#2D3542] flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F3F4F6] whitespace-nowrap">
                方案列表
              </h2>
              <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                {projects.length} 套
              </span>
            </div>

            <div className="relative w-full sm:w-64">
              <Search className="w-4 h-4 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索方案"
                className="w-full h-9 pl-9 pr-3 rounded-md bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-sm text-[#0F172A] dark:text-[#F3F4F6] placeholder-[#94A3B8] focus:outline-none focus:border-[#2563EB]"
              />
            </div>
          </div>

          {filteredProjects.length === 0 ? (
            <div className="py-16 px-6 text-center">
              <div className="w-11 h-11 mx-auto mb-3 rounded-md bg-[#F1F5F9] dark:bg-[#222832] flex items-center justify-center text-[#64748B] dark:text-[#94A3B8]">
                <FolderOpen className="w-5 h-5" />
              </div>
              <p className="text-sm font-medium text-[#0F172A] dark:text-[#F3F4F6]">
                {projects.length === 0 ? '暂无演出方案' : '无匹配方案'}
              </p>
              <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-1">
                {projects.length === 0 ? '请在左侧输入名称并新建方案' : '请调整搜索关键词'}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[#E2E8F0] dark:divide-[#2D3542]">
              {filteredProjects.map((project) => {
                const isCurrent = project.id === activeProjectId;
                const totalSeconds = computeTotalDuration(project);
                return (
                  <div
                    key={project.id}
                    className={`p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition-colors ${
                      isCurrent
                        ? 'bg-[#EFF6FF] dark:bg-[#1E293B]'
                        : 'hover:bg-[#F8FAFC] dark:hover:bg-[#1F252E]'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <button
                          type="button"
                          onClick={() => onOpenProject(project.id)}
                          className="text-sm font-semibold text-[#0F172A] dark:text-[#F3F4F6] hover:text-[#2563EB] truncate cursor-pointer text-left"
                        >
                          {project.name}
                        </button>
                      </div>

                      <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-[#64748B] dark:text-[#94A3B8] font-mono-tabular">
                        <span>{getSnapshotTagLabel(project.versionTag)}</span>
                        <span aria-hidden="true">·</span>
                        <span>{project.items.length} 条节目</span>
                        <span aria-hidden="true">·</span>
                        <span>{formatDurationCompact(totalSeconds)}</span>
                        <span aria-hidden="true">·</span>
                        <span>{formatDateTime(project.updatedAt)}</span>
                      </div>

                      {project.notes && (
                        <p className="mt-1.5 text-xs text-[#475569] dark:text-[#94A3B8] truncate">
                          {project.notes}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => onOpenProject(project.id)}
                        className="h-8 px-3 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        编排
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          onSaveSnapshot(
                            project,
                            project.versionTag === 'rehearsal' ? 'live' : 'rehearsal'
                          )
                        }
                        className="h-8 px-2.5 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] hover:bg-[#F1F5F9] dark:hover:bg-[#2D3542] text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        {project.versionTag === 'rehearsal' ? '存正式版' : '存彩排版'}
                      </button>

                      <button
                        type="button"
                        onClick={() => onDuplicateProject(project)}
                        title="复制"
                        className="h-8 px-2.5 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] hover:bg-[#F1F5F9] dark:hover:bg-[#2D3542] text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        <span>复制</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onExportProject(project)}
                        title="导出"
                        className="h-8 px-2.5 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] hover:bg-[#F1F5F9] dark:hover:bg-[#2D3542] text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>导出</span>
                      </button>

                      {confirmDeleteId === project.id ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              onDeleteProject(project.id);
                              setConfirmDeleteId(null);
                            }}
                            className="h-8 px-2.5 rounded-md bg-[#DC2626] hover:bg-[#B91C1C] text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            确认
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="h-8 px-2 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] text-xs text-[#64748B] dark:text-[#94A3B8] whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            取消
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(project.id)}
                          title="删除"
                          className="h-8 px-2.5 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] hover:border-[#DC2626] hover:text-[#DC2626] text-xs font-medium text-[#64748B] dark:text-[#94A3B8] flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>删除</span>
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
  );
}
