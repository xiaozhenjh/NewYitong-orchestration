import { MutableRefObject, useEffect, useRef } from 'react';
import {
  AppMode,
  HtmlExitAction,
  HtmlHostCommand,
  HtmlRemoteControlButton,
  HtmlRemoteControlOption,
  HtmlRemoteControlsGroup,
  HtmlRemoteControlType,
  HtmlRemoteControlVariant,
  LiveControlState,
  LyricSong,
  MediaAsset,
  ProgramItem,
  ProgramLayer,
  Project,
  getProgramLayers,
} from '../types/program';
import {
  getMediaObjectUrl,
  getMediaServerBaseUrl,
  getServerRawMediaUrl,
} from './mediaStore';
import { loadMediaLibrary } from './mediaLibraryStore';
import { loadLyricSongs } from './lyricStore';
import { syncClient } from './syncClient';
import { buildPptHyperlinkPatch, buildPptStepPatch } from './pptControl';

export interface HtmlHostBridgeSnapshot {
  liveState: LiveControlState;
  project: { id: string; name: string } | null;
  programList: { id: string; index: number; name: string; type: string; duration: number }[];
  currentCue: ProgramItem | null;
  currentIndex: number;
  assets: (MediaAsset & { url: string })[];
  lyrics: LyricSong[];
  lyricSync: ReturnType<typeof syncClient.getHtmlBridgeSnapshot>['lyricSync'];
  sharedState: Record<string, unknown>;
}

const activeExitChannels = new Map<string, (action?: HtmlExitAction) => void>();

export function registerHtmlBridgeExitTrigger(
  channelId: string,
  fn: (action?: HtmlExitAction) => void
): () => void {
  activeExitChannels.set(channelId, fn);
  return () => {
    activeExitChannels.delete(channelId);
  };
}

export const HTML_REMOTE_CONTROL_STATE_PREFIX = '__xytCtrl_';
export const HTML_REMOTE_CONTROL_EVENT_NAME = '__xytControlTrigger';

function buildLayerHtmlSourceSig(layer: ProgramLayer): string {
  const cfg = layer.htmlConfig;
  if (!cfg) return '';
  return `${cfg.mode || ''}:${cfg.bundleId || ''}:${cfg.url || ''}:${cfg.serviceSlug || ''}:${cfg.reloadSeq || 0}`;
}

export function sanitizeHtmlRemoteControls(rawControls: unknown): HtmlRemoteControlButton[] {
  if (!Array.isArray(rawControls)) return [];
  const validVariants: HtmlRemoteControlVariant[] = ['default', 'primary', 'danger', 'success'];
  const validTypes: HtmlRemoteControlType[] = [
    'button',
    'toggle',
    'slider',
    'stepper',
    'select',
    'text',
    'color',
  ];
  const result: HtmlRemoteControlButton[] = [];
  const seenIds = new Set<string>();

  for (let i = 0; i < rawControls.length && result.length < 24; i++) {
    const raw = rawControls[i];
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const type: HtmlRemoteControlType = validTypes.includes(item.type as HtmlRemoteControlType)
      ? (item.type as HtmlRemoteControlType)
      : 'button';
    const rawLabel = typeof item.label === 'string' ? item.label.trim().slice(0, 40) : '';
    const rawId = typeof item.id === 'string' ? item.id.trim().slice(0, 64) : '';
    const id = rawId || `ctrl_${i}`;
    const label = rawLabel || (type === 'select' || type === 'text' ? '' : id);
    if (seenIds.has(id)) continue;
    if (type === 'button' && !label) continue;
    seenIds.add(id);

    const variant = validVariants.includes(item.variant as HtmlRemoteControlVariant)
      ? (item.variant as HtmlRemoteControlVariant)
      : 'default';

    const out: HtmlRemoteControlButton = {
      id,
      type,
      label,
      variant,
      active: Boolean(item.active),
      disabled: Boolean(item.disabled),
    };

    if (type === 'toggle') {
      out.value = Boolean(item.value !== undefined ? item.value : item.active);
      out.active = Boolean(out.value);
    } else if (type === 'slider' || type === 'stepper') {
      const min = typeof item.min === 'number' && Number.isFinite(item.min) ? item.min : 0;
      const rawMax = typeof item.max === 'number' && Number.isFinite(item.max) ? item.max : 100;
      const max = rawMax >= min ? rawMax : min + 100;
      const step =
        typeof item.step === 'number' && Number.isFinite(item.step) && item.step > 0 ? item.step : 1;
      const rawVal = typeof item.value === 'number' && Number.isFinite(item.value) ? item.value : min;
      out.min = min;
      out.max = max;
      out.step = step;
      out.value = Math.max(min, Math.min(max, rawVal));
      if (typeof item.unit === 'string' && item.unit.trim()) {
        out.unit = item.unit.trim().slice(0, 12);
      }
    } else if (type === 'select') {
      const opts: HtmlRemoteControlOption[] = [];
      const seenOpt = new Set<string>();
      if (Array.isArray(item.options)) {
        for (let k = 0; k < item.options.length && opts.length < 16; k++) {
          const o = item.options[k];
          if (typeof o === 'string') {
            const v = o.trim().slice(0, 64);
            if (!v || seenOpt.has(v)) continue;
            seenOpt.add(v);
            opts.push({ value: v, label: v.slice(0, 32) });
          } else if (o && typeof o === 'object') {
            const obj = o as Record<string, unknown>;
            const v = typeof obj.value === 'string' ? obj.value.trim().slice(0, 64) : String(obj.value ?? '');
            const l = typeof obj.label === 'string' ? obj.label.trim().slice(0, 32) : v.slice(0, 32);
            if (!v || seenOpt.has(v)) continue;
            seenOpt.add(v);
            opts.push({ value: v, label: l || v });
          }
        }
      }
      if (opts.length === 0) continue;
      out.options = opts;
      const valStr = typeof item.value === 'string' ? item.value : String(item.value ?? '');
      out.value = opts.some((o) => o.value === valStr) ? valStr : opts[0].value;
    } else if (type === 'text') {
      const maxLen =
        typeof item.maxLength === 'number' && Number.isFinite(item.maxLength)
          ? Math.max(1, Math.min(500, Math.round(item.maxLength)))
          : 200;
      out.maxLength = maxLen;
      out.value = typeof item.value === 'string' ? item.value.slice(0, maxLen) : '';
      if (typeof item.placeholder === 'string' && item.placeholder.trim()) {
        out.placeholder = item.placeholder.trim().slice(0, 60);
      }
      if (typeof item.submitLabel === 'string' && item.submitLabel.trim()) {
        out.submitLabel = item.submitLabel.trim().slice(0, 16);
      }
    } else if (type === 'color') {
      const rawColor = typeof item.value === 'string' ? item.value.trim() : '';
      out.value = /^#[0-9a-fA-F]{6}$/.test(rawColor) ? rawColor.toUpperCase() : '#2563EB';
      if (Array.isArray(item.presets)) {
        const presets = item.presets
          .filter((c): c is string => typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c.trim()))
          .map((c) => c.trim().toUpperCase())
          .slice(0, 8);
        if (presets.length > 0) out.presets = presets;
      }
    }

    result.push(out);
  }

  return result;
}

export function extractActiveHtmlRemoteControls(
  sharedState: Record<string, unknown> | null | undefined,
  currentCue: ProgramItem | null | undefined,
  isStandby: boolean
): HtmlRemoteControlsGroup[] {
  if (!sharedState || typeof sharedState !== 'object') return [];
  const cueLayers = !isStandby && currentCue ? getProgramLayers(currentCue) : [];
  const cueLayerOrder = new Map(cueLayers.map((l, idx) => [l.id, idx]));

  const groups: HtmlRemoteControlsGroup[] = [];
  for (const [key, val] of Object.entries(sharedState)) {
    if (!key.startsWith(HTML_REMOTE_CONTROL_STATE_PREFIX)) continue;
    if (!val || typeof val !== 'object') continue;
    const raw = val as Partial<HtmlRemoteControlsGroup>;
    if (!Array.isArray(raw.controls) || raw.controls.length === 0) continue;

    if (raw.cueId) {
      if (isStandby || !currentCue || raw.cueId !== currentCue.id) continue;
      if (raw.layerId) {
        const matchedLayer = cueLayers.find((l) => l.id === raw.layerId);
        if (!matchedLayer || matchedLayer.type !== 'html') continue;
        if (raw.sourceSig && buildLayerHtmlSourceSig(matchedLayer) !== raw.sourceSig) {
          continue;
        }
      }
    }

    const controls = sanitizeHtmlRemoteControls(raw.controls);
    if (controls.length === 0) continue;

    groups.push({
      scopeKey: typeof raw.scopeKey === 'string' && raw.scopeKey ? raw.scopeKey : key.slice(HTML_REMOTE_CONTROL_STATE_PREFIX.length),
      cueId: raw.cueId || null,
      layerId: raw.layerId || null,
      sourceSig: raw.sourceSig,
      title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : undefined,
      controls,
      updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : 0,
    });
  }

  groups.sort((a, b) => {
    const aIsCue = a.cueId ? 0 : 1;
    const bIsCue = b.cueId ? 0 : 1;
    if (aIsCue !== bIsCue) return aIsCue - bIsCue;
    if (a.layerId && b.layerId) {
      const aOrd = cueLayerOrder.get(a.layerId) ?? 999;
      const bOrd = cueLayerOrder.get(b.layerId) ?? 999;
      if (aOrd !== bOrd) return aOrd - bOrd;
    }
    return a.scopeKey.localeCompare(b.scopeKey);
  });

  return groups;
}

export function triggerHtmlRemoteControl(params: {
  controlId: string;
  type?: HtmlRemoteControlType;
  label?: string;
  value?: unknown;
  scopeKey?: string;
  cueId?: string | null;
  layerId?: string | null;
  issuedBy: AppMode;
  syncValue?: boolean;
}): void {
  const ts = Date.now();
  if (params.syncValue && params.scopeKey) {
    const stateKey = `${HTML_REMOTE_CONTROL_STATE_PREFIX}${params.scopeKey}`;
    const existing = syncClient.getHtmlSharedState()[stateKey] as
      | Partial<HtmlRemoteControlsGroup>
      | undefined;
    if (existing && Array.isArray(existing.controls)) {
      let changed = false;
      const nextControls = existing.controls.map((c) => {
        if (c.id !== params.controlId) return c;
        changed = true;
        if (c.type === 'toggle') {
          const boolVal = Boolean(params.value);
          return { ...c, value: boolVal, active: boolVal };
        }
        return { ...c, value: params.value };
      });
      if (changed) {
        syncClient.patchHtmlSharedState({
          [stateKey]: {
            ...existing,
            controls: nextControls,
            updatedAt: ts,
          },
        });
      }
    }
  }

  syncClient.emitHtmlCustomEvent(HTML_REMOTE_CONTROL_EVENT_NAME, {
    controlId: params.controlId,
    type: params.type || 'button',
    label: params.label || '',
    value: params.value !== undefined ? params.value : true,
    scopeKey: params.scopeKey || '',
    cueId: params.cueId || null,
    layerId: params.layerId || null,
    issuedBy: params.issuedBy,
    ts,
  });
}

export function triggerActiveHtmlBeforeExit(action?: HtmlExitAction): void {
  for (const trigger of activeExitChannels.values()) {
    trigger(action);
  }
}

export function buildLivePatchFromHtmlCommand(params: {
  cmd: HtmlHostCommand;
  items: ProgramItem[];
  cueIndex: number;
  projectId: string | null;
  liveState: LiveControlState;
  updatedBy: AppMode;
}): Partial<LiveControlState> | null {
  const { cmd, items, cueIndex, projectId, liveState, updatedBy } = params;
  const safeIdx = items.length > 0 ? Math.max(0, Math.min(items.length - 1, cueIndex)) : 0;
  const currentItem = items[safeIdx] || null;

  switch (cmd.type) {
    case 'play':
      return { status: 'playing', blackout: false, updatedBy };
    case 'pause':
      return { status: 'paused', updatedBy };
    case 'standby':
      return { status: 'standby', updatedBy };
    case 'nextCue': {
      if (items.length === 0) return null;
      const nextIdx = Math.min(items.length - 1, safeIdx + 1);
      const nextItem = items[nextIdx];
      return nextItem
        ? {
            status: 'playing',
            projectId,
            cueIndex: nextIdx,
            cueId: nextItem.id,
            blackout: false,
            fallbackActive: false,
            updatedBy,
          }
        : null;
    }
    case 'prevCue': {
      if (items.length === 0) return null;
      const prevIdx = Math.max(0, safeIdx - 1);
      const prevItem = items[prevIdx];
      return prevItem
        ? {
            status: 'playing',
            projectId,
            cueIndex: prevIdx,
            cueId: prevItem.id,
            blackout: false,
            fallbackActive: false,
            updatedBy,
          }
        : null;
    }
    case 'goToCue': {
      if (items.length === 0) return null;
      let targetIdx = -1;
      if (typeof cmd.target === 'number') {
        targetIdx = Math.max(0, Math.min(items.length - 1, cmd.target));
      } else {
        targetIdx = items.findIndex((x) => x.id === cmd.target || x.name === cmd.target);
      }
      if (targetIdx < 0 || !items[targetIdx]) return null;
      return {
        status: 'playing',
        projectId,
        cueIndex: targetIdx,
        cueId: items[targetIdx].id,
        blackout: false,
        fallbackActive: false,
        updatedBy,
      };
    }
    case 'seek':
      return {
        seekTime: Math.max(0, Number(cmd.seconds) || 0),
        seekSeq: Date.now(),
        updatedBy,
      };
    case 'pptNext':
      return buildPptStepPatch({
        items,
        cueIndex: safeIdx,
        liveState,
        direction: 'next',
        updatedBy,
      });
    case 'pptPrev':
      return buildPptStepPatch({
        items,
        cueIndex: safeIdx,
        liveState,
        direction: 'prev',
        updatedBy,
      });
    case 'pptGoToSlide':
      return buildPptHyperlinkPatch({
        items,
        cueIndex: safeIdx,
        liveState,
        action: { kind: 'slide', targetSlideNumber: Math.max(1, Number(cmd.slide) || 1) },
        updatedBy,
      }).patch;
    case 'setVolume':
      return {
        masterVolume: Math.max(0, Math.min(100, Math.round(Number(cmd.volume) || 0))),
        updatedBy,
      };
    case 'setMuted':
      return { muted: Boolean(cmd.muted), updatedBy };
    case 'setBrightness':
      return {
        brightness: Math.max(20, Math.min(150, Math.round(Number(cmd.brightness) || 100))),
        updatedBy,
      };
    case 'setBlackout':
      return { blackout: Boolean(cmd.blackout), updatedBy };
    case 'setFallback':
      return { fallbackActive: Boolean(cmd.active), updatedBy };
    case 'setFitMode':
      return {
        fitModeOverride:
          cmd.fitMode === 'contain' || cmd.fitMode === 'cover' ? cmd.fitMode : 'auto',
        updatedBy,
      };
    case 'exit': {
      const action = cmd.action || 'standby';
      if (action === 'next' && items.length > 0 && safeIdx < items.length - 1) {
        const nextItem = items[safeIdx + 1];
        return {
          status: 'playing',
          projectId,
          cueIndex: safeIdx + 1,
          cueId: nextItem.id,
          blackout: false,
          fallbackActive: false,
          updatedBy,
        };
      }
      return {
        status: 'standby',
        projectId,
        cueId: currentItem?.id || liveState.cueId,
        blackout: false,
        updatedBy,
      };
    }
    default:
      return null;
  }
}

function resolveSnapshotForHost(params: {
  item: ProgramItem | null;
  isPlaying: boolean;
  masterVolume: number;
  masterMuted: boolean;
  brightness: number;
  blackout: boolean;
  fitModeOverride: 'auto' | 'contain' | 'cover';
}): HtmlHostBridgeSnapshot {
  const cached = syncClient.getHtmlBridgeSnapshot();
  const baseUrl =
    getMediaServerBaseUrl() ||
    (typeof window !== 'undefined' ? window.location.origin : '');
  const localAssets = loadMediaLibrary();
  const rawAssets = localAssets.length > 0 ? localAssets : cached.assets;
  const mappedAssets = rawAssets.map((a) => ({
    ...a,
    url: getServerRawMediaUrl(a.mediaId) || (baseUrl && a.mediaId ? `${baseUrl}/api/media/file/${encodeURIComponent(a.mediaId)}` : ''),
  }));

  const localSongs = loadLyricSongs();
  const lyrics = localSongs.length > 0 ? localSongs : cached.lyrics;

  const liveState: LiveControlState = cached.liveState
    ? {
        ...cached.liveState,
        status: params.isPlaying ? 'playing' : cached.liveState.status,
        masterVolume: params.masterVolume,
        muted: params.masterMuted,
        brightness: params.brightness,
        blackout: params.blackout,
        fitModeOverride: params.fitModeOverride,
      }
    : {
        status: params.isPlaying ? 'playing' : 'paused',
        projectId: null,
        cueIndex: 0,
        cueId: params.item?.id || null,
        masterVolume: params.masterVolume,
        muted: params.masterMuted,
        brightness: params.brightness,
        fitModeOverride: params.fitModeOverride,
        blackout: params.blackout,
        fallbackActive: false,
        updatedBy: 'director',
        updatedAt: new Date().toISOString(),
        revision: 0,
      };

  const activeProj: Project | null =
    cached.projects.find((p) => p.id === liveState.projectId) ||
    cached.projects[0] ||
    null;
  const items = activeProj?.items || (params.item ? [params.item] : []);
  const cueIdx = Math.max(
    0,
    items.findIndex((x) => x.id === (params.item?.id || liveState.cueId))
  );

  return {
    liveState,
    project: activeProj ? { id: activeProj.id, name: activeProj.name } : null,
    programList: items.map((it, idx) => ({
      id: it.id,
      index: idx,
      name: it.name,
      type: it.type,
      duration: it.duration || 0,
    })),
    currentCue: params.item || items[cueIdx] || null,
    currentIndex: cueIdx >= 0 ? cueIdx : 0,
    assets: mappedAssets,
    lyrics,
    lyricSync: cached.lyricSync,
    sharedState: cached.sharedState,
  };
}

export function useHtmlLayerBridgeHost(params: {
  enabled: boolean;
  channelId: string;
  iframeRef: MutableRefObject<HTMLIFrameElement | null>;
  layer: ProgramLayer;
  item: ProgramItem | null;
  isPlaying: boolean;
  masterVolume: number;
  masterMuted: boolean;
  brightness: number;
  blackout: boolean;
  fitModeOverride: 'auto' | 'contain' | 'cover';
  onHtmlHostCommand?: (cmd: HtmlHostCommand) => void;
}) {
  const {
    enabled,
    channelId,
    iframeRef,
    layer,
    item,
    isPlaying,
    masterVolume,
    masterMuted,
    brightness,
    blackout,
    fitModeOverride,
    onHtmlHostCommand,
  } = params;

  const onCmdRef = useRef(onHtmlHostCommand);
  onCmdRef.current = onHtmlHostCommand;

  const snapshotParamsRef = useRef({
    item,
    isPlaying,
    masterVolume,
    masterMuted,
    brightness,
    blackout,
    fitModeOverride,
  });
  snapshotParamsRef.current = {
    item,
    isPlaying,
    masterVolume,
    masterMuted,
    brightness,
    blackout,
    fitModeOverride,
  };

  const pendingExitResolversRef = useRef<Map<number, () => void>>(new Map());
  const exitReqSeqRef = useRef(1);

  const postToFrame = (msg: Record<string, unknown>) => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    try {
      win.postMessage({ __xytBridge: true, channelId, ...msg }, '*');
    } catch {
      // Ignore postMessage failures when iframe is detached
    }
  };

  useEffect(() => {
    if (!enabled || layer.type !== 'html') return;

    const handleWindowMessage = async (ev: MessageEvent) => {
      const d = ev.data;
      if (!d || typeof d !== 'object' || !d.__xytBridge || d.channelId !== channelId) {
        return;
      }

      if (d.kind === 'hello') {
        postToFrame({
          kind: 'snapshot',
          payload: resolveSnapshotForHost(snapshotParamsRef.current),
        });
        return;
      }

      if (d.kind === 'before_exit_ack') {
        const res = pendingExitResolversRef.current.get(d.reqId);
        if (res) {
          pendingExitResolversRef.current.delete(d.reqId);
          res();
        }
        return;
      }

      if (d.kind === 'rpc') {
        const reqId = d.reqId;
        const method = String(d.method || '');
        const args = (d.args && typeof d.args === 'object' ? d.args : {}) as Record<string, unknown>;

        try {
          if (method === 'command') {
            const cmd = args as unknown as HtmlHostCommand;
            if (cmd.type === 'exit' && !cmd.action) {
              cmd.action = layer.htmlConfig?.exitAction || 'standby';
            }
            onCmdRef.current?.(cmd);
            postToFrame({ kind: 'rpc_res', reqId, ok: true, data: true });
            return;
          }

          if (method === 'emitCustomEvent') {
            syncClient.emitHtmlCustomEvent(String(args.eventName || ''), args.payload);
            postToFrame({ kind: 'rpc_res', reqId, ok: true, data: true });
            return;
          }

          if (method === 'patchSharedState') {
            if (args.patch && typeof args.patch === 'object') {
              syncClient.patchHtmlSharedState(args.patch as Record<string, unknown>);
            }
            postToFrame({ kind: 'rpc_res', reqId, ok: true, data: true });
            return;
          }

          if (method === 'setControls') {
            const opts =
              args.options && typeof args.options === 'object'
                ? (args.options as Record<string, unknown>)
                : {};
            const scopeMode = opts.scope === 'global' ? 'global' : 'cue';
            const rawGroupId =
              typeof opts.groupId === 'string'
                ? opts.groupId.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32)
                : '';
            const baseScope =
              scopeMode === 'global'
                ? `global:${layer.htmlConfig?.serviceSlug || layer.id}`
                : `${item?.id || 'cue'}:${layer.id}`;
            const scopeKey = rawGroupId && rawGroupId !== 'default' ? `${baseScope}:${rawGroupId}` : baseScope;
            const stateKey = `${HTML_REMOTE_CONTROL_STATE_PREFIX}${scopeKey}`;
            const controls = sanitizeHtmlRemoteControls(args.controls);
            const title =
              typeof opts.title === 'string' && opts.title.trim()
                ? opts.title.trim().slice(0, 40)
                : layer.name;
            const nextGroup: HtmlRemoteControlsGroup = {
              scopeKey,
              cueId: scopeMode === 'global' ? null : item?.id || null,
              layerId: scopeMode === 'global' ? null : layer.id,
              sourceSig: scopeMode === 'global' ? undefined : buildLayerHtmlSourceSig(layer),
              title,
              controls,
              updatedAt: Date.now(),
            };
            const prev = syncClient.getHtmlSharedState()[stateKey] as
              | Partial<HtmlRemoteControlsGroup>
              | undefined;
            const unchanged =
              prev &&
              prev.cueId === nextGroup.cueId &&
              prev.layerId === nextGroup.layerId &&
              prev.sourceSig === nextGroup.sourceSig &&
              prev.title === nextGroup.title &&
              JSON.stringify(prev.controls || []) === JSON.stringify(nextGroup.controls);
            if (!unchanged) {
              syncClient.patchHtmlSharedState({ [stateKey]: nextGroup });
            }
            postToFrame({ kind: 'rpc_res', reqId, ok: true, data: true });
            return;
          }

          if (method === 'resolveAssetUrl') {
            const query = String(args.query || '').trim();
            const lib = loadMediaLibrary();
            const remoteAssets = syncClient.getHtmlBridgeSnapshot().assets;
            const pool = lib.length > 0 ? lib : remoteAssets;
            const matched = pool.find(
              (a) =>
                a.id === query ||
                a.mediaId === query ||
                a.name === query ||
                a.fileName === query
            );
            const mediaId = matched?.mediaId || query;
            const resolvedUrl = (await getMediaObjectUrl(mediaId)) || getServerRawMediaUrl(mediaId) || '';
            postToFrame({ kind: 'rpc_res', reqId, ok: true, data: resolvedUrl });
            return;
          }

          postToFrame({
            kind: 'rpc_res',
            reqId,
            ok: false,
            error: `Unsupported bridge method: ${method}`,
          });
        } catch (err) {
          postToFrame({
            kind: 'rpc_res',
            reqId,
            ok: false,
            error: err instanceof Error ? err.message : 'Bridge RPC error',
          });
        }
      }
    };

    window.addEventListener('message', handleWindowMessage);

    const unsubCustom = syncClient.subscribeHtmlCustomEvent((ev) => {
      if (ev.eventName === HTML_REMOTE_CONTROL_EVENT_NAME) {
        const p =
          ev.payload && typeof ev.payload === 'object'
            ? (ev.payload as Record<string, unknown>)
            : {};
        if (p.cueId && item?.id && p.cueId !== item.id) return;
        if (p.layerId && p.layerId !== layer.id) return;
        postToFrame({
          kind: 'control_trigger',
          controlId: typeof p.controlId === 'string' ? p.controlId : '',
          type: typeof p.type === 'string' ? p.type : 'button',
          label: typeof p.label === 'string' ? p.label : '',
          value: p.value !== undefined ? p.value : true,
          scopeKey: typeof p.scopeKey === 'string' ? p.scopeKey : '',
          cueId: p.cueId ?? null,
          layerId: p.layerId ?? null,
          issuedBy: typeof p.issuedBy === 'string' ? p.issuedBy : '',
          ts: typeof p.ts === 'number' ? p.ts : ev.ts || Date.now(),
        });
        return;
      }
      postToFrame({
        kind: 'custom_event',
        eventName: ev.eventName,
        payload: ev.payload,
        meta: { senderId: ev.senderId, ts: ev.ts },
      });
    });

    const unsubShared = syncClient.subscribeHtmlSharedState((sharedState) => {
      postToFrame({
        kind: 'shared_state',
        sharedState,
      });
    });

    const unsubLyricTick = syncClient.subscribeLyricTicks((lyricSync) => {
      postToFrame({
        kind: 'snapshot',
        payload: { lyricSync },
      });
    });

    const unsubExit = registerHtmlBridgeExitTrigger(channelId, (actionOverride) => {
      const targetAction = actionOverride || layer.htmlConfig?.exitAction || 'standby';
      const rid = exitReqSeqRef.current++;
      let done = false;
      const finalize = () => {
        if (done) return;
        done = true;
        pendingExitResolversRef.current.delete(rid);
        onCmdRef.current?.({ type: 'exit', action: targetAction });
      };
      pendingExitResolversRef.current.set(rid, finalize);
      postToFrame({ kind: 'before_exit', reqId: rid });
      window.setTimeout(finalize, 420);
    });

    return () => {
      window.removeEventListener('message', handleWindowMessage);
      unsubCustom();
      unsubShared();
      unsubLyricTick();
      unsubExit();
    };
  }, [enabled, channelId, layer.id, layer.name, layer.type, layer.htmlConfig?.mode, layer.htmlConfig?.bundleId, layer.htmlConfig?.url, layer.htmlConfig?.serviceSlug, layer.htmlConfig?.reloadSeq, layer.htmlConfig?.exitAction, item?.id]);

  // Push live state snapshot changes smoothly into iframe
  useEffect(() => {
    if (!enabled || layer.type !== 'html') return;
    postToFrame({
      kind: 'snapshot',
      payload: resolveSnapshotForHost({
        item,
        isPlaying,
        masterVolume,
        masterMuted,
        brightness,
        blackout,
        fitModeOverride,
      }),
    });
  }, [
    enabled,
    layer.type,
    item?.id,
    isPlaying,
    masterVolume,
    masterMuted,
    brightness,
    blackout,
    fitModeOverride,
  ]);
}
