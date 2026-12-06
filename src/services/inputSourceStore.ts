import { InputSource, InputSourceType, createDefaultCropConfig, createId } from '../types/program';
import { normalizeServerUrl } from './startupConfig';
import { syncClient } from './syncClient';

const LOCAL_STORAGE_KEY = 'xinyitong_input_sources_v1';

// Web Audio API 1kHz Reference Tone Generator (-20 dBFS)
class ToneGenerator {
  private ctx: AudioContext | null = null;
  private osc: OscillatorNode | null = null;
  private gainNode: GainNode | null = null;
  private active = false;

  start(frequency = 1000, volumePct = 85): void {
    if (this.active) return;
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.osc = this.ctx.createOscillator();
      this.gainNode = this.ctx.createGain();

      this.osc.type = 'sine';
      this.osc.frequency.setValueAtTime(frequency, this.ctx.currentTime);

      // -20 dBFS is approx 0.1 amplitude; scale by volume percentage
      const normalizedGain = (Math.max(0, Math.min(100, volumePct)) / 100) * 0.15;
      this.gainNode.gain.setValueAtTime(normalizedGain, this.ctx.currentTime);

      this.osc.connect(this.gainNode);
      this.gainNode.connect(this.ctx.destination);

      this.osc.start();
      this.active = true;
    } catch {
      // AudioContext policy or not permitted yet
    }
  }

  setVolume(volumePct: number): void {
    if (!this.gainNode || !this.ctx) return;
    const normalizedGain = (Math.max(0, Math.min(100, volumePct)) / 100) * 0.15;
    try {
      this.gainNode.gain.setTargetAtTime(normalizedGain, this.ctx.currentTime, 0.05);
    } catch {
      this.gainNode.gain.value = normalizedGain;
    }
  }

  stop(): void {
    if (!this.active) return;
    try {
      if (this.osc) {
        this.osc.stop();
        this.osc.disconnect();
        this.osc = null;
      }
      if (this.gainNode) {
        this.gainNode.disconnect();
        this.gainNode = null;
      }
      if (this.ctx && this.ctx.state !== 'closed') {
        this.ctx.close();
        this.ctx = null;
      }
    } catch {
      // Ignore cleanup error
    } finally {
      this.active = false;
    }
  }

  isActive(): boolean {
    return this.active;
  }
}

export const toneGenerator = new ToneGenerator();

// Default starter sources for quick production setup
export const DEFAULT_INPUT_SOURCES: InputSource[] = [
  {
    id: 'src_smpte_default',
    name: 'SMPTE 75% 标准校正彩条',
    type: 'testpattern',
    testAudioTone: true,
    testAudioFrequency: 1000,
    volume: 80,
    muted: false,
    crop: createDefaultCropConfig(),
    createdAt: new Date().toISOString(),
  },
  {
    id: 'src_text_default',
    name: '主控下三分之一字幕条',
    type: 'text',
    textContent: '新艺通演播系统 · 现场多信号导播',
    textColor: '#FFFFFF',
    textBgColor: 'rgba(15, 23, 42, 0.88)',
    textSize: 28,
    textScroll: false,
    textAlignment: 'center',
    volume: 0,
    muted: true,
    crop: createDefaultCropConfig(),
    createdAt: new Date().toISOString(),
  },
  {
    id: 'src_color_default',
    name: '演播室深色背景板',
    type: 'color',
    color: '#0B0F17',
    volume: 0,
    muted: true,
    crop: createDefaultCropConfig(),
    createdAt: new Date().toISOString(),
  },
];

let cachedSources: InputSource[] | null = null;
const listeners = new Set<(sources: InputSource[]) => void>();

function notifyListeners(sources: InputSource[]): void {
  for (const fn of listeners) {
    try {
      fn(sources);
    } catch {
      // Ignore
    }
  }
}

export function subscribeInputSources(fn: (sources: InputSource[]) => void): () => void {
  listeners.add(fn);
  fn(loadInputSources());
  return () => {
    listeners.delete(fn);
  };
}

export function loadInputSources(): InputSource[] {
  if (cachedSources) return cachedSources;
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        cachedSources = parsed;
        return parsed;
      }
    }
  } catch {
    // Fallback
  }
  cachedSources = [...DEFAULT_INPUT_SOURCES];
  saveInputSourcesLocally(cachedSources);
  return cachedSources;
}

function saveInputSourcesLocally(sources: InputSource[]): void {
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(sources));
  } catch {
    // Quota exceeded
  }
}

export function setInputSources(sources: InputSource[], broadcastToServer = true): void {
  cachedSources = sources;
  saveInputSourcesLocally(sources);
  notifyListeners(sources);
  if (broadcastToServer) {
    pushInputSourcesToServer(sources).catch(() => {});
  }
}

export function addInputSource(source: Omit<InputSource, 'id' | 'createdAt'>): InputSource {
  const current = loadInputSources();
  const nextItem: InputSource = {
    ...source,
    id: createId('src'),
    createdAt: new Date().toISOString(),
    crop: source.crop ? { ...source.crop } : createDefaultCropConfig(),
    volume: source.volume ?? 85,
    muted: source.muted ?? false,
  };
  const nextList = [nextItem, ...current];
  setInputSources(nextList, true);
  return nextItem;
}

export function updateInputSource(id: string, patch: Partial<InputSource>): void {
  const current = loadInputSources();
  const nextList = current.map((item) => {
    if (item.id === id) {
      return {
        ...item,
        ...patch,
        crop: patch.crop ? { ...item.crop, ...patch.crop } : item.crop,
      };
    }
    return item;
  });
  setInputSources(nextList, true);
}

export function deleteInputSource(id: string): void {
  const current = loadInputSources();
  const nextList = current.filter((item) => item.id !== id);
  setInputSources(nextList, true);
}

// Server Synchronization for Input Sources
export async function fetchInputSourcesFromServer(serverUrl: string): Promise<InputSource[] | null> {
  const base = normalizeServerUrl(serverUrl);
  if (!base) return null;
  try {
    const resp = await fetch(`${base}/api/inputs`);
    if (!resp.ok) return null;
    const data = (await resp.json()) as { ok?: boolean; inputs?: InputSource[] };
    if (data?.ok && Array.isArray(data.inputs)) {
      setInputSources(data.inputs, false);
      return data.inputs;
    }
  } catch {
    // Offline
  }
  return null;
}

export async function pushInputSourcesToServer(sources: InputSource[]): Promise<boolean> {
  syncClient.pushInputs(sources);
  try {
    const raw = localStorage.getItem('xinyitong_server_url');
    const base = raw ? normalizeServerUrl(raw) : '';
    if (!base) return false;
    const resp = await fetch(`${base}/api/inputs`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ inputs: sources }),
    });
    return resp.ok;
  } catch {
    return false;
  }
}

// Device Hardware Enumeration (Capture cards, USB webcams, audio inputs)
export interface DiscoveredMediaDevice {
  deviceId: string;
  label: string;
  kind: MediaDeviceKind;
  groupId?: string;
}

export async function enumerateVideoAndAudioDevices(): Promise<{
  videoInputs: DiscoveredMediaDevice[];
  audioInputs: DiscoveredMediaDevice[];
}> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
    return { videoInputs: [], audioInputs: [] };
  }
  try {
    // If permissions not yet granted, request briefly to populate labels
    const devices = await navigator.mediaDevices.enumerateDevices();
    const hasLabels = devices.some((d) => Boolean(d.label));

    let finalDevices = devices;
    if (!hasLabels && navigator.mediaDevices.getUserMedia) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
        finalDevices = await navigator.mediaDevices.enumerateDevices();
        for (const track of stream.getTracks()) {
          track.stop();
        }
      } catch {
        // Permission denied or partial, continue with available
      }
    }

    const videoInputs: DiscoveredMediaDevice[] = [];
    const audioInputs: DiscoveredMediaDevice[] = [];

    for (const d of finalDevices) {
      if (d.kind === 'videoinput') {
        videoInputs.push({
          deviceId: d.deviceId,
          label: d.label || `采集设备 / 相机 (${videoInputs.length + 1})`,
          kind: d.kind,
          groupId: d.groupId,
        });
      } else if (d.kind === 'audioinput') {
        audioInputs.push({
          deviceId: d.deviceId,
          label: d.label || `音频输入 (${audioInputs.length + 1})`,
          kind: d.kind,
          groupId: d.groupId,
        });
      }
    }

    return { videoInputs, audioInputs };
  } catch {
    return { videoInputs: [], audioInputs: [] };
  }
}
