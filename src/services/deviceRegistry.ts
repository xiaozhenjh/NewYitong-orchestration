import {
  AppMode,
  TerminalDeviceInfo,
  TerminalDeviceSnapshot,
  UnifiedAudioTarget,
} from '../types/program';

const NODE_ALIAS_STORAGE_KEY = 'xinyitong_node_alias_v1';
const FOLLOW_MIC_TARGET_KEY = 'xinyitong_follow_mic_target_v1';

export function loadSavedNodeAlias(): string {
  if (typeof window === 'undefined') return '';
  try {
    return (window.localStorage.getItem(NODE_ALIAS_STORAGE_KEY) || '').trim().slice(0, 48);
  } catch {
    return '';
  }
}

export function saveNodeAlias(label: string): void {
  if (typeof window === 'undefined') return;
  try {
    const clean = label.trim().slice(0, 48);
    if (clean) {
      window.localStorage.setItem(NODE_ALIAS_STORAGE_KEY, clean);
    } else {
      window.localStorage.removeItem(NODE_ALIAS_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export function loadSavedFollowMicTarget(): UnifiedAudioTarget | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(FOLLOW_MIC_TARGET_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UnifiedAudioTarget>;
    if (!parsed || typeof parsed.deviceId !== 'string' || typeof parsed.ownerClientId !== 'string') {
      return null;
    }
    return {
      ownerClientId: parsed.ownerClientId,
      ownerLabel: typeof parsed.ownerLabel === 'string' ? parsed.ownerLabel : undefined,
      deviceId: parsed.deviceId,
      deviceLabel: typeof parsed.deviceLabel === 'string' ? parsed.deviceLabel : undefined,
    };
  } catch {
    return null;
  }
}

export function saveFollowMicTarget(target: UnifiedAudioTarget | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (!target || !target.deviceId) {
      window.localStorage.removeItem(FOLLOW_MIC_TARGET_KEY);
    } else {
      window.localStorage.setItem(FOLLOW_MIC_TARGET_KEY, JSON.stringify(target));
    }
  } catch {
    // Ignore storage errors
  }
}

export function makeCompositeDeviceKey(ownerClientId: string, deviceId: string): string {
  return `${ownerClientId}::${deviceId}`;
}

export function parseCompositeDeviceKey(raw: string): { ownerClientId: string; deviceId: string } {
  const idx = raw.indexOf('::');
  if (idx > 0) {
    return {
      ownerClientId: raw.slice(0, idx),
      deviceId: raw.slice(idx + 2),
    };
  }
  return {
    ownerClientId: '',
    deviceId: raw,
  };
}

export function supportsAudioSetSinkId(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const el = document.createElement('audio') as HTMLAudioElement & {
      setSinkId?: (id: string) => Promise<void>;
    };
    return typeof el.setSinkId === 'function';
  } catch {
    return false;
  }
}

async function queryPermissionState(
  name: 'camera' | 'microphone'
): Promise<'granted' | 'prompt' | 'denied' | 'unknown'> {
  if (typeof navigator === 'undefined' || !navigator.permissions?.query) {
    return 'unknown';
  }
  try {
    const res = await navigator.permissions.query({
      name: name as PermissionName,
    });
    if (res.state === 'granted' || res.state === 'prompt' || res.state === 'denied') {
      return res.state;
    }
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

export async function collectLocalDeviceSnapshot(params: {
  clientId: string;
  label: string;
  mode: AppMode;
}): Promise<TerminalDeviceSnapshot> {
  const now = new Date().toISOString();
  const supportsSetSinkId = supportsAudioSetSinkId();

  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
    return {
      clientId: params.clientId,
      label: params.label,
      mode: params.mode,
      devices: [],
      supportsSetSinkId,
      videoPermission: 'unknown',
      audioPermission: 'unknown',
      updatedAt: now,
    };
  }

  let rawList: MediaDeviceInfo[] = [];
  try {
    rawList = await navigator.mediaDevices.enumerateDevices();
  } catch {
    rawList = [];
  }

  const [camPerm, micPerm] = await Promise.all([
    queryPermissionState('camera'),
    queryPermissionState('microphone'),
  ]);

  let videoCount = 0;
  let audioInCount = 0;
  let audioOutCount = 0;
  let hasVideoLabel = false;
  let hasAudioLabel = false;
  const devices: TerminalDeviceInfo[] = [];

  for (const d of rawList) {
    if (d.kind !== 'videoinput' && d.kind !== 'audioinput' && d.kind !== 'audiooutput') continue;
    const rawId = d.deviceId || '';
    const isDefault = rawId === 'default';
    const hasLabel = Boolean(d.label && d.label.trim());

    if (d.kind === 'videoinput') {
      videoCount += 1;
      if (hasLabel) hasVideoLabel = true;
    } else if (d.kind === 'audioinput') {
      audioInCount += 1;
      if (hasLabel) hasAudioLabel = true;
    } else {
      audioOutCount += 1;
    }

    const deviceId = rawId || `${d.kind}_${d.kind === 'videoinput' ? videoCount : d.kind === 'audioinput' ? audioInCount : audioOutCount}`;
    const label = hasLabel
      ? d.label.trim()
      : d.kind === 'videoinput'
        ? `摄像头 ${videoCount}`
        : d.kind === 'audioinput'
          ? `麦克风 ${audioInCount}`
          : isDefault
            ? '系统默认扬声器'
            : `扬声器 ${audioOutCount}`;

    devices.push({
      deviceId,
      kind: d.kind,
      label,
      groupId: d.groupId || undefined,
      permissionGranted: hasLabel || (d.kind === 'audiooutput' && audioOutCount > 0),
      isDefault,
    });
  }

  const resolvedVideoPerm =
    hasVideoLabel || camPerm === 'granted' ? 'granted' : camPerm;
  const resolvedAudioPerm =
    hasAudioLabel || micPerm === 'granted' ? 'granted' : micPerm;

  return {
    clientId: params.clientId,
    label: params.label,
    mode: params.mode,
    devices,
    supportsSetSinkId,
    videoPermission: resolvedVideoPerm,
    audioPermission: resolvedAudioPerm,
    updatedAt: now,
  };
}

export async function requestLocalMediaPermissions(
  kind: 'video' | 'audio' | 'both'
): Promise<{ ok: boolean; error?: string }> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    return { ok: false, error: '当前浏览器不支持采集权限申请' };
  }
  const wantVideo = kind === 'video' || kind === 'both';
  const wantAudio = kind === 'audio' || kind === 'both';

  const stopTracks = (s: MediaStream | null) => {
    if (!s) return;
    s.getTracks().forEach((t) => {
      try {
        t.stop();
      } catch {
        // Ignore
      }
    });
  };

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: wantVideo,
      audio: wantAudio,
    });
    stopTracks(stream);
    return { ok: true };
  } catch (err) {
    // Fallback: try separately when 'both' fails because one hardware type is missing
    if (wantVideo && wantAudio) {
      let anyOk = false;
      try {
        const vs = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        stopTracks(vs);
        anyOk = true;
      } catch {
        // Ignore
      }
      try {
        const as = await navigator.mediaDevices.getUserMedia({ video: false, audio: true });
        stopTracks(as);
        anyOk = true;
      } catch {
        // Ignore
      }
      if (anyOk) return { ok: true };
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : '权限请求被拒绝',
    };
  }
}

export async function applyElementSinkId(
  el: HTMLMediaElement | null,
  sinkId: string
): Promise<boolean> {
  if (!el) return false;
  const mediaEl = el as HTMLMediaElement & {
    setSinkId?: (id: string) => Promise<void>;
    sinkId?: string;
  };
  if (typeof mediaEl.setSinkId !== 'function') return false;
  const target = sinkId || '';
  if (mediaEl.sinkId === target) return true;
  try {
    await mediaEl.setSinkId(target);
    return true;
  } catch {
    return false;
  }
}
