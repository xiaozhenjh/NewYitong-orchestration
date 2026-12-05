import { normalizeServerUrl } from './startupConfig';

export interface BackupMeta {
  id: string;
  fileName: string;
  sizeBytes: number;
  createdAt: string;
  versionTag: string;
}

export interface UpdateConfig {
  checkUrl: string;
  autoCheck: boolean;
  lastCheckedAt: string | null;
  latestVersion: string | null;
  releaseNotes: string | null;
  downloadUrl: string | null;
}

export interface UpdateProgress {
  status: 'idle' | 'checking' | 'downloading' | 'applying' | 'ready' | 'restarting' | 'error';
  progress: number;
  message: string;
  error?: string;
}

export interface SystemInfo {
  ok: boolean;
  version: string;
  nodeVersion: string;
  platform: string;
  uptime: number;
  startedAt: string;
  updateConfig: UpdateConfig;
  updateProgress: UpdateProgress;
  backups: BackupMeta[];
}

export interface CheckUpdateResult {
  hasUpdate: boolean;
  currentVersion: string;
  latestVersion: string;
  releaseNotes: string;
  downloadUrl: string;
}

export async function getSystemInfo(serverUrl: string): Promise<SystemInfo> {
  const base = normalizeServerUrl(serverUrl);
  if (!base) throw new Error('未配置服务器地址');
  const resp = await fetch(`${base}/api/system/info`);
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}`);
  }
  return (await resp.json()) as SystemInfo;
}

export async function saveUpdateConfig(
  serverUrl: string,
  config: { checkUrl?: string; autoCheck?: boolean }
): Promise<UpdateConfig> {
  const base = normalizeServerUrl(serverUrl);
  if (!base) throw new Error('未配置服务器地址');
  const resp = await fetch(`${base}/api/system/update/config`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(config),
  });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}`);
  }
  const data = (await resp.json()) as { updateConfig: UpdateConfig };
  return data.updateConfig;
}

export async function checkServerUpdate(
  serverUrl: string,
  customCheckUrl?: string
): Promise<CheckUpdateResult> {
  const base = normalizeServerUrl(serverUrl);
  if (!base) throw new Error('未配置服务器地址');
  const resp = await fetch(`${base}/api/system/update/check`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ checkUrl: customCheckUrl }),
  });
  const data = (await resp.json()) as CheckUpdateResult & { ok?: boolean; error?: string };
  if (!resp.ok || data.ok === false) {
    throw new Error(data.error || `HTTP ${resp.status}`);
  }
  return data;
}

export async function applyServerUpdate(
  serverUrl: string,
  downloadUrl?: string
): Promise<{ ok: boolean; backupFile?: string }> {
  const base = normalizeServerUrl(serverUrl);
  if (!base) throw new Error('未配置服务器地址');
  const resp = await fetch(`${base}/api/system/update/apply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ downloadUrl }),
  });
  const data = (await resp.json()) as { ok: boolean; backupFile?: string; error?: string };
  if (!resp.ok) {
    throw new Error(data.error || `HTTP ${resp.status}`);
  }
  return data;
}

export async function uploadServerUpdatePackage(
  serverUrl: string,
  file: File,
  onProgress?: (progressPct: number) => void
): Promise<{ ok: boolean; backupFile?: string }> {
  const base = normalizeServerUrl(serverUrl);
  if (!base) throw new Error('未配置服务器地址');

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${base}/api/system/update/upload`);
    xhr.setRequestHeader('Content-Type', 'application/zip');
    xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) {
        const pct = Math.round((e.loaded / e.total) * 100);
        onProgress(pct);
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const res = JSON.parse(xhr.responseText) as { ok: boolean; backupFile?: string };
          resolve(res);
        } catch {
          resolve({ ok: true });
        }
      } else {
        try {
          const errData = JSON.parse(xhr.responseText) as { error?: string };
          reject(new Error(errData.error || `HTTP ${xhr.status}`));
        } catch {
          reject(new Error(`HTTP ${xhr.status}`));
        }
      }
    };

    xhr.onerror = () => reject(new Error('网络传输失败'));
    xhr.send(file);
  });
}

export async function rollbackServerBackup(
  serverUrl: string,
  backupId: string
): Promise<void> {
  const base = normalizeServerUrl(serverUrl);
  if (!base) throw new Error('未配置服务器地址');
  const resp = await fetch(`${base}/api/system/update/rollback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ backupId }),
  });
  if (!resp.ok) {
    const err = (await resp.json()) as { error?: string };
    throw new Error(err.error || `HTTP ${resp.status}`);
  }
}

export async function createServerBackup(serverUrl: string): Promise<BackupMeta> {
  const base = normalizeServerUrl(serverUrl);
  if (!base) throw new Error('未配置服务器地址');
  const resp = await fetch(`${base}/api/system/backup`, { method: 'POST' });
  if (!resp.ok) {
    const err = (await resp.json()) as { error?: string };
    throw new Error(err.error || `HTTP ${resp.status}`);
  }
  const data = (await resp.json()) as { backup: BackupMeta };
  return data.backup;
}

export function getExportBundleUrl(serverUrl: string): string {
  const base = normalizeServerUrl(serverUrl);
  return `${base}/api/system/update/export-bundle`;
}
