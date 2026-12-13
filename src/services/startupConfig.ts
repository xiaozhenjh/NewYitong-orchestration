import { AppMode } from '../types/program';

const SERVER_URL_KEY = 'xinyitong_server_url_v1';
const CLIENT_ID_KEY = 'xinyitong_client_id_v1';

export interface StartupParams {
  mode: AppMode;
  explicitMode: boolean;
  serverUrl: string | null;
  projectId: string | null;
  fullscreen: boolean;
  isOs?: boolean;
}

export function getOrCreateClientId(): string {
  try {
    const existing = localStorage.getItem(CLIENT_ID_KEY);
    if (existing && existing.length >= 6) return existing;
    const generated = `cli_${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(CLIENT_ID_KEY, generated);
    return generated;
  } catch {
    return `cli_${Math.random().toString(36).slice(2, 10)}`;
  }
}

export function normalizeServerUrl(raw: string): string {
  let trimmed = raw.trim();
  if (!trimmed) return '';
  if (!/^https?:\/\//i.test(trimmed) && !/^wss?:\/\//i.test(trimmed)) {
    trimmed = `http://${trimmed}`;
  }
  if (/^ws:\/\//i.test(trimmed)) {
    trimmed = trimmed.replace(/^ws:\/\//i, 'http://');
  } else if (/^wss:\/\//i.test(trimmed)) {
    trimmed = trimmed.replace(/^wss:\/\//i, 'https://');
  }
  return trimmed.replace(/\/+$/, '');
}

export function toWebSocketUrl(httpBaseUrl: string): string {
  const clean = normalizeServerUrl(httpBaseUrl);
  if (!clean) return '';
  if (clean.startsWith('https://')) {
    return `${clean.replace(/^https:\/\//, 'wss://')}/ws`;
  }
  return `${clean.replace(/^http:\/\//, 'ws://')}/ws`;
}

export function loadSavedServerUrl(): string {
  try {
    const saved = localStorage.getItem(SERVER_URL_KEY);
    if (saved) return normalizeServerUrl(saved);
  } catch {
    // Ignore storage errors
  }
  if (typeof window !== 'undefined' && /^https?:\/\//i.test(window.location.origin)) {
    return normalizeServerUrl(window.location.origin);
  }
  return '';
}

export function saveServerUrl(url: string): void {
  try {
    const clean = normalizeServerUrl(url);
    if (clean) {
      localStorage.setItem(SERVER_URL_KEY, clean);
    } else {
      localStorage.removeItem(SERVER_URL_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export async function resolveStartupParams(): Promise<StartupParams> {
  let mode: AppMode = 'director';
  let explicitMode = false;
  let serverUrl: string | null = null;
  let projectId: string | null = null;
  let fullscreen = false;

  // 1. Check Tauri CLI arguments if running inside Tauri desktop shell
  try {
    const win = window as unknown as {
      __TAURI_INTERNALS__?: {
        invoke?: <T>(cmd: string) => Promise<T>;
      };
    };
    if (win.__TAURI_INTERNALS__?.invoke) {
      const args = await win.__TAURI_INTERNALS__.invoke<{
        mode?: string | null;
        server?: string | null;
        project?: string | null;
        fullscreen?: boolean;
      }>('get_launch_args');
      if (args?.mode === 'screen' || args?.mode === 'director' || args?.mode === 'remote') {
        mode = args.mode;
        explicitMode = true;
      }
      if (args?.server) {
        serverUrl = normalizeServerUrl(args.server);
      }
      if (args?.project) {
        projectId = args.project;
      }
      if (args?.fullscreen) {
        fullscreen = true;
      }
    }
  } catch {
    // Not in Tauri or command unavailable
  }

  // 2. Check Browser URL query parameters (overrides if specified)
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    const urlMode = params.get('mode');
    if (urlMode === 'screen' || urlMode === 'director' || urlMode === 'remote') {
      mode = urlMode;
      explicitMode = true;
    }
    const urlServer = params.get('server');
    if (urlServer) {
      serverUrl = normalizeServerUrl(urlServer);
    }
    const urlProject = params.get('project');
    if (urlProject) {
      projectId = urlProject;
    }
    if (params.get('fullscreen') === '1' || params.get('fullscreen') === 'true') {
      fullscreen = true;
    }
    const urlOs = params.get('os') === 'true' || params.get('os') === '1';

    return {
      mode,
      explicitMode,
      serverUrl,
      projectId,
      fullscreen,
      isOs: urlOs,
    };
  }

  return {
    mode,
    explicitMode,
    serverUrl,
    projectId,
    fullscreen,
  };
}
