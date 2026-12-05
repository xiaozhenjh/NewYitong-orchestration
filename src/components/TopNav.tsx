import { Moon, Sun, Save, FolderOpen, SlidersHorizontal, FileUp, Play, LayoutGrid } from 'lucide-react';
import { AppPage } from '../types/program';
import { ThemeMode } from '../services/projectStore';

interface TopNavProps {
  currentPage: AppPage;
  onNavigate: (page: AppPage) => void;
  activeProjectName: string | null;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onQuickSave: () => void;
  hasUnsavedSnapshot?: boolean;
}

const NAV_ITEMS: { id: AppPage; label: string }[] = [
  { id: 'projects', label: '项目' },
  { id: 'studio', label: '编排' },
  { id: 'import', label: '导入' },
  { id: 'rehearsal', label: '排练' },
  { id: 'defaults', label: '模板' },
];

export function TopNav({
  currentPage,
  onNavigate,
  activeProjectName,
  theme,
  onToggleTheme,
  onQuickSave,
}: TopNavProps) {
  const renderMobileIcon = (id: AppPage) => {
    switch (id) {
      case 'projects':
        return <FolderOpen className="w-4 h-4" />;
      case 'studio':
        return <LayoutGrid className="w-4 h-4" />;
      case 'import':
        return <FileUp className="w-4 h-4" />;
      case 'rehearsal':
        return <Play className="w-4 h-4" />;
      case 'defaults':
        return <SlidersHorizontal className="w-4 h-4" />;
    }
  };

  return (
    <>
      <header className="h-14 shrink-0 border-b border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#181C22] px-4 lg:px-6 flex items-center justify-between gap-4 select-none">
        {/* Zone 1: Brand Wordmark */}
        <div className="flex items-center gap-4 min-w-0 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('projects')}
            className="text-base font-bold tracking-tight text-[#0F172A] dark:text-[#F3F4F6] whitespace-nowrap shrink-0 cursor-pointer"
          >
            新艺通
          </button>
          {activeProjectName && (
            <span className="hidden sm:inline-block text-sm text-[#64748B] dark:text-[#94A3B8] truncate max-w-[180px] lg:max-w-[260px]">
              / {activeProjectName}
            </span>
          )}
        </div>

        {/* Zone 2: Desktop Navigation */}
        <nav className="hidden md:flex items-center gap-1" aria-label="主导航">
          {NAV_ITEMS.map((item) => {
            const disabled = !activeProjectName && item.id !== 'projects';
            const isActive = currentPage === item.id;
            return (
              <button
                key={item.id}
                type="button"
                disabled={disabled}
                onClick={() => onNavigate(item.id)}
                className={`px-3.5 py-2 text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  disabled
                    ? 'text-[#CBD5E1] dark:text-[#475569] cursor-not-allowed'
                    : isActive
                      ? 'bg-[#2563EB] text-white'
                      : 'text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F3F4F6] hover:bg-[#F1F5F9] dark:hover:bg-[#222832] cursor-pointer'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Actions & Theme Toggle */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onToggleTheme}
            title={theme === 'dark' ? '切换浅色' : '切换深色'}
            aria-label={theme === 'dark' ? '切换浅色' : '切换深色'}
            className="h-9 px-3 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-[#0F172A] dark:text-[#F3F4F6] hover:bg-[#E2E8F0] dark:hover:bg-[#2D3542] transition-colors flex items-center gap-1.5 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
          >
            {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">{theme === 'dark' ? '浅色' : '深色'}</span>
          </button>

          {activeProjectName && (
            <button
              type="button"
              onClick={onQuickSave}
              className="h-9 px-3.5 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              <span>保存</span>
            </button>
          )}
        </div>
      </header>

      {/* Mobile Bottom Navigation */}
      <nav
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 h-14 bg-[#FFFFFF] dark:bg-[#181C22] border-t border-[#E2E8F0] dark:border-[#2D3542] grid grid-cols-5 items-center"
        aria-label="移动端导航"
      >
        {NAV_ITEMS.map((item) => {
          const disabled = !activeProjectName && item.id !== 'projects';
          const isActive = currentPage === item.id;
          return (
            <button
              key={item.id}
              type="button"
              disabled={disabled}
              onClick={() => onNavigate(item.id)}
              className={`h-full flex flex-col items-center justify-center gap-1 text-[11px] font-medium whitespace-nowrap shrink-0 ${
                disabled
                  ? 'text-[#CBD5E1] dark:text-[#475569]'
                  : isActive
                    ? 'text-[#2563EB]'
                    : 'text-[#64748B] dark:text-[#94A3B8]'
              }`}
            >
              {renderMobileIcon(item.id)}
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>
    </>
  );
}
