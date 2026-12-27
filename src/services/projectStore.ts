import {
  DEFAULT_GLOBAL_SETTINGS,
  Project,
  ProjectSnapshotTag,
  createId,
} from '../types/program';

const PROJECTS_KEY = 'xinyitong_projects_v1';
const THEME_KEY = 'xinyitong_theme_v1';
const ACTIVE_PROJECT_KEY = 'xinyitong_active_project_v1';

export type ThemeMode = 'dark' | 'light';

export function loadTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    return saved === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function saveTheme(theme: ThemeMode): void {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // Ignore storage errors
  }
}

export function loadProjects(): Project[] {
  try {
    const raw = localStorage.getItem(PROJECTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed;
  } catch {
    return [];
  }
}

export function saveProjects(projects: Project[]): void {
  try {
    localStorage.setItem(PROJECTS_KEY, JSON.stringify(projects));
  } catch {
    // Ignore quota errors
  }
}

export function loadLastActiveProjectId(): string | null {
  try {
    return localStorage.getItem(ACTIVE_PROJECT_KEY);
  } catch {
    return null;
  }
}

export function saveLastActiveProjectId(id: string | null): void {
  try {
    if (id) {
      localStorage.setItem(ACTIVE_PROJECT_KEY, id);
    } else {
      localStorage.removeItem(ACTIVE_PROJECT_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export function createBlankProject(
  name: string,
  notes = '',
  versionTag: ProjectSnapshotTag = 'draft'
): Project {
  const now = new Date().toISOString();
  return {
    id: createId('proj'),
    name: name.trim() || '未命名方案',
    notes: notes.trim(),
    versionTag,
    createdAt: now,
    updatedAt: now,
    defaults: { ...DEFAULT_GLOBAL_SETTINGS },
    items: [],
  };
}

export function cloneProject(
  source: Project,
  newName: string,
  versionTag: ProjectSnapshotTag = source.versionTag
): Project {
  const now = new Date().toISOString();
  return {
    ...source,
    id: createId('proj'),
    name: newName.trim() || `${source.name} 副本`,
    versionTag,
    createdAt: now,
    updatedAt: now,
    defaults: { ...source.defaults },
    items: source.items.map((item) => ({
      ...item,
      id: createId('cue'),
    })),
  };
}
