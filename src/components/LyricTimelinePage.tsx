import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  FileText,
  FolderUp,
  Layers,
  Mic,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  InputSource,
  LyricLine,
  LyricSong,
  LyricStylePreset,
  MediaAsset,
  createId,
} from '../types/program';
import {
  buildCharNodesForWindow,
  createDefaultLyricColors,
  exportSongToStandardLrc,
  findActivePositionAtTime,
  formatLrcTimestamp,
  nudgeCharTimestamp,
  parseLrcToSong,
  splitLyricTextToTokens,
} from '../services/lyricCodec';
import {
  deleteLyricSong,
  subscribeLyricSongs,
  upsertLyricSong,
} from '../services/lyricStore';
import {
  ModelRuntimeStatus,
  StateMachineTelemetry,
  sharedLyricFollowEngine,
} from '../services/lyricFollowEngine';
import {
  DOMESTIC_MODEL_PRESETS,
  ModelPresetId,
} from '../workers/alignment.worker';
import {
  DiscoveredMediaDevice,
  addInputSource,
  enumerateVideoAndAudioDevices,
  subscribeInputSources,
} from '../services/inputSourceStore';
import {
  extractAudioMetadata,
  extractVideoMetadata,
  getMediaObjectUrl,
  getMediaRecord,
  inferMediaMime,
  saveMediaBlob,
} from '../services/mediaStore';
import { normalizeServerUrl } from '../services/startupConfig';
import { syncClient, uploadMediaToServer } from '../services/syncClient';

interface LyricTimelinePageProps {
  mediaAssets: MediaAsset[];
  serverUrl: string;
  hasActiveProject: boolean;
  hasSelectedProgram: boolean;
  onPlaceLyricLayer: (song: LyricSong) => void;
  onShowToast: (msg: string) => void;
}

type MobileTab = 'library' | 'editor' | 'follow';

interface ServerPresetStatus {
  id: 'qwen3-aligner-q4' | 'whisperx-wav2vec2-zh' | 'silero-vad-v5' | 'wenet-ctc-zh';
  label: string;
  approxTotalBytes: number;
  downloaded: boolean;
  status: 'not_downloaded' | 'downloading' | 'downloaded' | 'error';
  progress: number;
  downloadedBytes: number;
  totalBytes: number;
  currentFile?: string;
  error?: string;
  files: Array<{ fileName: string; exists: boolean; sizeBytes: number }>;
}

const STYLE_PRESET_OPTIONS: Array<{ id: LyricStylePreset; label: string }> = [
  { id: 'dual_line', label: '双行提词' },
  { id: 'karaoke_center', label: '居中高亮' },
  { id: 'bottom_bar', label: '底部字幕' },
  { id: 'multi_scroll', label: '多行滚屏' },
];

const SECTION_TAGS = ['', '主歌', '副歌', '桥段', '间奏', '尾声'];

export function LyricTimelinePage({
  mediaAssets,
  serverUrl,
  hasActiveProject,
  hasSelectedProgram,
  onPlaceLyricLayer,
  onShowToast,
}: LyricTimelinePageProps) {
  const [songs, setSongs] = useState<LyricSong[]>([]);
  const [inputSources, setInputSources] = useState<InputSource[]>([]);
  const [selectedSongId, setSelectedSongId] = useState<string | null>(null);
  const [draftSong, setDraftSong] = useState<LyricSong | null>(null);
  const [selectedLineIdx, setSelectedLineIdx] = useState<number>(0);
  const [selectedCharIdx, setSelectedCharIdx] = useState<number>(0);
  const [mobileTab, setMobileTab] = useState<MobileTab>('editor');

  // LRC Paste Panel
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [pasteTitle, setPasteTitle] = useState('');
  const [newLineText, setNewLineText] = useState('');

  // Audition & Tap-Sync State
  const [playing, setPlaying] = useState(false);
  const [followEnabled, setFollowEnabled] = useState(false);
  const [tapSyncActive, setTapSyncActive] = useState(false);
  const [auditionUrl, setAuditionUrl] = useState<string | null>(null);
  const [uploadingTrack, setUploadingTrack] = useState<'accompaniment' | 'vocal' | null>(null);
  const [telemetry, setTelemetry] = useState<StateMachineTelemetry>({
    mode: 'fallback',
    playbackRate: 1.0,
    virtualTimeSec: 0,
    confidence: 1.0,
    positionVariance: 0,
    manualLockFallback: false,
    vadActive: false,
    rmsDb: -90,
    engine: 'builtin',
  });

  // Audio Devices & Specialized Domestic Models
  const [mics, setMics] = useState<DiscoveredMediaDevice[]>([]);
  const [selectedMicId, setSelectedMicId] = useState('');
  const [offlineStatus, setOfflineStatus] = useState<{ progress: number; message?: string } | null>(
    null
  );
  const [modelStatus, setModelStatus] = useState<ModelRuntimeStatus>(() =>
    sharedLyricFollowEngine.getModelStatus()
  );
  const [autoLoadModel, setAutoLoadModel] = useState<boolean>(
    () => sharedLyricFollowEngine.getModelPreferences().autoLoad
  );
  const [preferredPreset, setPreferredPreset] = useState<ModelPresetId>(
    () => sharedLyricFollowEngine.getModelPreferences().presetId
  );
  const [cachedFiles, setCachedFiles] = useState<string[]>(() =>
    sharedLyricFollowEngine.getCachedModelFiles()
  );
  const [serverPresets, setServerPresets] = useState<ServerPresetStatus[]>([]);
  const [ortWasmReady, setOrtWasmReady] = useState<boolean>(true);
  const [serverModels, setServerModels] = useState<Array<{ fileName: string; sizeBytes: number }>>(
    []
  );
  const [pullingCustom, setPullingCustom] = useState(false);
  const [customMirrorUrl, setCustomMirrorUrl] = useState('');
  const [advancedModelOpen, setAdvancedModelOpen] = useState(false);

  const lrcFileInputRef = useRef<HTMLInputElement>(null);
  const modelFileInputRef = useRef<HTMLInputElement>(null);
  const accFileInputRef = useRef<HTMLInputElement>(null);
  const vocalFileInputRef = useRef<HTMLInputElement>(null);
  const audioElRef = useRef<HTMLAudioElement>(null);
  const tapCursorRef = useRef<{ lineIdx: number; charIdx: number }>({
    lineIdx: 0,
    charIdx: 0,
  });
  const draftSongRef = useRef<LyricSong | null>(null);
  draftSongRef.current = draftSong;

  // Combine video assets + global audio/video input sources for track binding
  const availableTracks = useMemo(() => {
    const map = new Map<string, { mediaId: string; name: string; duration?: number }>();
    for (const s of inputSources) {
      if ((s.type === 'audio' || s.type === 'video') && s.mediaId) {
        map.set(s.mediaId, {
          mediaId: s.mediaId,
          name: s.name || s.fileName || s.mediaId,
          duration: s.duration,
        });
      }
    }
    for (const a of mediaAssets) {
      if (a.type === 'video' && a.mediaId && !map.has(a.mediaId)) {
        map.set(a.mediaId, {
          mediaId: a.mediaId,
          name: a.name || a.fileName,
          duration: a.duration,
        });
      }
    }
    return Array.from(map.values());
  }, [mediaAssets, inputSources]);

  useEffect(() => {
    return subscribeLyricSongs((list) => {
      setSongs(list);
      setSelectedSongId((prev) => {
        if (prev && list.some((s) => s.id === prev)) return prev;
        return list[0]?.id || null;
      });
    });
  }, []);

  useEffect(() => {
    return subscribeInputSources((list) => setInputSources(list));
  }, []);

  useEffect(() => {
    const found = songs.find((s) => s.id === selectedSongId) || null;
    setDraftSong(found);
    sharedLyricFollowEngine.setSong(found);
    setSelectedLineIdx(0);
    setSelectedCharIdx(0);
    tapCursorRef.current = { lineIdx: 0, charIdx: 0 };
  }, [selectedSongId, songs]);

  useEffect(() => {
    const unsubTel = sharedLyricFollowEngine.subscribeTelemetry((t) => setTelemetry(t));
    const unsubModel = sharedLyricFollowEngine.subscribeModelStatus((ev) => setModelStatus(ev));
    const unsubCache = sharedLyricFollowEngine.subscribeCacheStatus((info) => {
      setCachedFiles(info.cachedFiles);
    });
    sharedLyricFollowEngine.checkBrowserCache();
    return () => {
      unsubTel();
      unsubModel();
      unsubCache();
    };
  }, []);

  // Load media URL for whichever track (伴奏 vs 原唱) is selected for audition
  const activeMonitorTrack = draftSong?.activeAudioTrack === 'vocal' ? 'vocal' : 'accompaniment';
  const activeMonitorMediaId =
    activeMonitorTrack === 'vocal' ? draftSong?.vocalMediaId : draftSong?.mediaId;

  useEffect(() => {
    let canceled = false;
    if (!activeMonitorMediaId) {
      setAuditionUrl(null);
      sharedLyricFollowEngine.bindMediaElement(null);
      return;
    }
    void getMediaObjectUrl(activeMonitorMediaId).then((url: string | null) => {
      if (canceled) return;
      setAuditionUrl(url);
    });
    return () => {
      canceled = true;
    };
  }, [activeMonitorMediaId]);

  useEffect(() => {
    if (auditionUrl && audioElRef.current) {
      sharedLyricFollowEngine.bindMediaElement(audioElRef.current);
    }
  }, [auditionUrl]);

  const refreshServerModels = async () => {
    const base = normalizeServerUrl(serverUrl);
    if (!base) return;
    try {
      const resp = await fetch(`${base}/api/models/status`);
      if (!resp.ok) return;
      const data = (await resp.json()) as {
        ok?: boolean;
        ortWasmReady?: boolean;
        presets?: ServerPresetStatus[];
        models?: Array<{ fileName: string; sizeBytes: number }>;
      };
      if (data?.ok) {
        if (typeof data.ortWasmReady === 'boolean') setOrtWasmReady(data.ortWasmReady);
        if (Array.isArray(data.presets)) setServerPresets(data.presets);
        if (Array.isArray(data.models)) setServerModels(data.models);
      }
    } catch {
      // Ignore offline
    }
  };

  useEffect(() => {
    void refreshServerModels();
    sharedLyricFollowEngine.autoBootstrapModel(serverUrl);
  }, [serverUrl]);

  // Listen to WebSocket live pull progress and refresh server model readiness
  useEffect(() => {
    const unsub = syncClient.subscribeModelPullProgress((mp) => {
      setServerPresets((prev) =>
        prev.map((p) =>
          p.id === mp.presetId
            ? {
                ...p,
                status: mp.status,
                progress: mp.progress,
                downloadedBytes: mp.downloadedBytes,
                totalBytes: mp.totalBytes,
                downloaded: mp.status === 'downloaded',
                currentFile: mp.currentFile,
                error: mp.error,
              }
            : p
        )
      );
      if (mp.status === 'downloaded' || mp.status === 'error') {
        void refreshServerModels();
      }
    });
    return unsub;
  }, [serverUrl]);

  // Keyboard shortcuts: Space (tap-sync), '[' / ']' (-50ms / +50ms)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT')
      ) {
        return;
      }
      const song = draftSongRef.current;
      if (!song) return;

      if (e.code === 'Space' && tapSyncActive && playing) {
        e.preventDefault();
        const nowSec = Math.round(sharedLyricFollowEngine.getTimeSec() * 1000) / 1000;
        const cur = tapCursorRef.current;
        const lines = song.lines.map((l) => ({
          ...l,
          chars: l.chars.map((c) => ({ ...c })),
        }));
        const line = lines[cur.lineIdx];
        if (!line || !line.chars[cur.charIdx]) return;

        if (cur.charIdx > 0) {
          line.chars[cur.charIdx - 1].endSec = Math.max(
            line.chars[cur.charIdx - 1].startSec + 0.06,
            nowSec
          );
        } else if (cur.lineIdx > 0) {
          const prevLine = lines[cur.lineIdx - 1];
          if (prevLine.chars.length > 0) {
            const lastChar = prevLine.chars[prevLine.chars.length - 1];
            lastChar.endSec = Math.max(lastChar.startSec + 0.06, nowSec);
            prevLine.endSec = Math.max(prevLine.endSec, lastChar.endSec);
          }
        }

        const ch = line.chars[cur.charIdx];
        const prevSpan = Math.max(0.18, ch.endSec - ch.startSec);
        ch.startSec = nowSec;
        ch.endSec = Math.round((nowSec + prevSpan) * 1000) / 1000;
        if (cur.charIdx === 0) line.startSec = nowSec;
        line.endSec = Math.max(line.endSec, ch.endSec);

        const nextSong: LyricSong = {
          ...song,
          durationSec: Math.max(song.durationSec, Math.ceil(line.endSec + 2)),
          lines,
          updatedAt: new Date().toISOString(),
        };
        setDraftSong(nextSong);
        sharedLyricFollowEngine.setSong(nextSong);
        setSelectedLineIdx(cur.lineIdx);
        setSelectedCharIdx(cur.charIdx);

        if (cur.charIdx + 1 < line.chars.length) {
          tapCursorRef.current = { lineIdx: cur.lineIdx, charIdx: cur.charIdx + 1 };
        } else if (cur.lineIdx + 1 < lines.length) {
          tapCursorRef.current = { lineIdx: cur.lineIdx + 1, charIdx: 0 };
        } else {
          setTapSyncActive(false);
          onShowToast('全部字轴敲击完成');
        }
        return;
      }

      if (e.key === '[' || e.key === ']') {
        e.preventDefault();
        const delta = e.key === '[' ? -0.05 : 0.05;
        handleNudgeSelectedChar(delta);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tapSyncActive, playing, selectedLineIdx, selectedCharIdx]);

  const updateDraft = (updater: (prev: LyricSong) => LyricSong, persist = false) => {
    setDraftSong((prev) => {
      if (!prev) return prev;
      const next = updater(prev);
      sharedLyricFollowEngine.setSong(next);
      if (persist) {
        upsertLyricSong(next, true);
      }
      return next;
    });
  };

  const handleSaveSong = () => {
    if (!draftSong) return;
    upsertLyricSong(draftSong, true);
    onShowToast(`已保存 ${draftSong.title}`);
  };

  const handleUploadTrackFile = async (
    files: FileList | null,
    role: 'accompaniment' | 'vocal'
  ) => {
    if (!files || files.length === 0 || !draftSong) return;
    const file = files[0];
    setUploadingTrack(role);
    try {
      const mime = inferMediaMime(file.name, file.type);
      const isVideo = mime.startsWith('video/') || file.type.startsWith('video/');
      const mediaId = createId(isVideo ? 'vid' : 'aud');
      const typedBlob =
        file.type && file.type !== 'application/octet-stream'
          ? file
          : file.slice(0, file.size, mime);

      await saveMediaBlob(mediaId, typedBlob, file.name);
      const duration = isVideo
        ? (await extractVideoMetadata(typedBlob)).duration
        : (await extractAudioMetadata(typedBlob)).duration;
      const roundedDur = Math.max(10, Math.ceil(duration));
      const baseName = file.name.replace(/\.[^.]+$/, '') || file.name;
      const prefix = role === 'vocal' ? '[原唱] ' : '[伴奏] ';

      addInputSource({
        name: `${prefix}${baseName}`,
        type: isVideo ? 'video' : 'audio',
        mediaId,
        fileName: file.name,
        mimeType: mime,
        duration: roundedDur,
        volume: role === 'vocal' ? 0 : 85,
        muted: role === 'vocal',
      });

      if (serverUrl) {
        void uploadMediaToServer(serverUrl, mediaId, typedBlob, file.name);
      }

      updateDraft(
        (prev) => ({
          ...prev,
          ...(role === 'accompaniment'
            ? { mediaId, mediaName: file.name }
            : { vocalMediaId: mediaId, vocalMediaName: file.name }),
          durationSec: Math.max(prev.durationSec, roundedDur),
        }),
        true
      );
      onShowToast(
        role === 'vocal' ? `已上传并绑定原唱：${file.name}` : `已上传并绑定伴奏：${file.name}`
      );
    } catch {
      onShowToast('音轨上传失败');
    } finally {
      setUploadingTrack(null);
    }
  };

  const handleCreateBlankSong = () => {
    const newSong: LyricSong = {
      id: createId('sng'),
      title: `新曲目 ${songs.length + 1}`,
      durationSec: 30,
      stylePreset: 'dual_line',
      fontSize: 42,
      colors: createDefaultLyricColors(),
      playbackLagMs: 120,
      lines: [
        {
          id: createId('line'),
          startSec: 1.0,
          endSec: 4.5,
          sectionLabel: '主歌',
          allowSkip: true,
          chars: buildCharNodesForWindow(
            splitLyricTextToTokens('请输入第一句歌词内容'),
            1.0,
            4.5
          ),
        },
      ],
      updatedAt: new Date().toISOString(),
    };
    upsertLyricSong(newSong, true);
    setSelectedSongId(newSong.id);
    onShowToast('已新建曲目');
  };

  const handleImportLrcFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const f = files[0];
    const text = await f.text();
    const baseName = f.name.replace(/\.[^.]+$/, '');
    const parsed = parseLrcToSong(text, { title: baseName });
    upsertLyricSong(parsed, true);
    setSelectedSongId(parsed.id);
    onShowToast(`已导入 ${parsed.title} (${parsed.lines.length} 行)`);
  };

  const handleConfirmPasteLrc = () => {
    if (!pasteText.trim()) return;
    const parsed = parseLrcToSong(pasteText, {
      title: pasteTitle.trim() || undefined,
    });
    upsertLyricSong(parsed, true);
    setSelectedSongId(parsed.id);
    setPasteOpen(false);
    setPasteText('');
    setPasteTitle('');
    onShowToast(`已解析 ${parsed.title}`);
  };

  const handleExportLrc = () => {
    if (!draftSong) return;
    const lrc = exportSongToStandardLrc(draftSong);
    const blob = new Blob([lrc], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${draftSong.title || 'lyrics'}.lrc`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleNudgeSelectedChar = (deltaSec: number) => {
    updateDraft((prev) => {
      const lines = prev.lines.map((l, idx) =>
        idx === selectedLineIdx ? nudgeCharTimestamp(l, selectedCharIdx, deltaSec) : l
      );
      return { ...prev, lines };
    });
  };

  const handleAppendLine = () => {
    if (!draftSong || !newLineText.trim()) return;
    const lastEnd =
      draftSong.lines.length > 0
        ? draftSong.lines[draftSong.lines.length - 1].endSec
        : 0.5;
    const startSec = Math.round((lastEnd + 0.4) * 1000) / 1000;
    const endSec = Math.round((startSec + 3.6) * 1000) / 1000;
    const tokens = splitLyricTextToTokens(newLineText);
    const chars = buildCharNodesForWindow(tokens, startSec, endSec);
    const newLine: LyricLine = {
      id: createId('line'),
      startSec,
      endSec,
      allowSkip: true,
      chars,
    };
    updateDraft(
      (prev) => ({
        ...prev,
        durationSec: Math.max(prev.durationSec, Math.ceil(endSec + 2)),
        lines: [...prev.lines, newLine],
      }),
      true
    );
    setNewLineText('');
    setSelectedLineIdx(draftSong.lines.length);
    setSelectedCharIdx(0);
  };

  // Offline Alignment strictly uses Vocal (原唱纯人声) track
  const handleRunOfflineAlign = async () => {
    if (!draftSong) return;
    if (!draftSong.vocalMediaId) {
      onShowToast('请先上传或绑定原唱（纯人声）音轨用于对齐');
      vocalFileInputRef.current?.click();
      return;
    }

    const rec = await getMediaRecord(draftSong.vocalMediaId);
    let blob: Blob | null = rec?.blob || null;
    if (!blob) {
      const url = await getMediaObjectUrl(draftSong.vocalMediaId);
      if (url) {
        const resp = await fetch(url);
        if (resp.ok) blob = await resp.blob();
      }
    }
    if (!blob) {
      onShowToast('未能读取原唱音频数据，请重新上传');
      return;
    }

    try {
      setOfflineStatus({ progress: 5, message: '读取原唱纯人声...' });
      const res = await sharedLyricFollowEngine.runOfflineAlignment(
        blob,
        draftSong,
        (pct, message) => setOfflineStatus({ progress: pct, message })
      );
      updateDraft((prev) => ({ ...prev, lines: res.lines }), true);
      onShowToast(`原唱对齐完成 · ${res.usedModelName}`);
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : '原唱对齐失败');
    } finally {
      setOfflineStatus(null);
    }
  };

  const handleTogglePlay = () => {
    const next = !playing;
    setPlaying(next);
    sharedLyricFollowEngine.setPlaying(next);
  };

  const handleToggleFollow = async () => {
    const next = !followEnabled;
    setFollowEnabled(next);
    await sharedLyricFollowEngine.setFollowEnabled(next, selectedMicId);
  };

  const handleScanMics = async () => {
    const devs = await enumerateVideoAndAudioDevices();
    setMics(devs.audioInputs);
    if (!selectedMicId && devs.audioInputs[0]) {
      setSelectedMicId(devs.audioInputs[0].deviceId);
    }
  };

  const handleSelectPresetModel = (presetId: ModelPresetId) => {
    setPreferredPreset(presetId);
    void sharedLyricFollowEngine.ensureAndLoadPreset(presetId, serverUrl);
  };

  const handleUploadModelFile = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const file = files[0];
    const base = normalizeServerUrl(serverUrl);
    if (!base) {
      onShowToast('请先连接本地服务端后再上传模型');
      return;
    }
    try {
      const resp = await fetch(`${base}/api/models/upload`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-File-Name': encodeURIComponent(file.name),
        },
        body: file,
      });
      const data = (await resp.json()) as { ok?: boolean; fileName?: string; error?: string };
      if (!resp.ok || !data.ok) {
        onShowToast(data.error || '上传模型失败');
        return;
      }
      await refreshServerModels();
      if (data.fileName?.endsWith('.onnx')) {
        sharedLyricFollowEngine.initModel({
          source: 'server',
          modelFileName: data.fileName,
          serverBaseUrl: base,
        });
      }
      onShowToast(`已上传 ${data.fileName}`);
    } catch {
      onShowToast('模型上传失败');
    }
  };

  const handlePullCustomMirror = async () => {
    const url = customMirrorUrl.trim();
    if (!url) return;
    const base = normalizeServerUrl(serverUrl);
    if (!base) {
      onShowToast('请先连接服务端');
      return;
    }
    setPullingCustom(true);
    try {
      const fileName = url.split('?')[0].split('/').pop() || 'custom-model.onnx';
      const resp = await fetch(`${base}/api/models/pull`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, fileName }),
      });
      const data = (await resp.json()) as { ok?: boolean; fileName?: string; error?: string };
      if (!resp.ok || !data.ok) {
        onShowToast(data.error || '拉取失败');
        return;
      }
      await refreshServerModels();
      if (data.fileName?.endsWith('.onnx')) {
        sharedLyricFollowEngine.initModel({
          source: 'server',
          modelFileName: data.fileName,
          serverBaseUrl: base,
        });
      }
      onShowToast('已拉取并开始加载');
    } catch {
      onShowToast('拉取失败');
    } finally {
      setPullingCustom(false);
    }
  };

  const getPresetBadgeText = (preset: (typeof DOMESTIC_MODEL_PRESETS)[number]): string => {
    if (modelStatus.presetId === preset.id) {
      if (modelStatus.stage === 'ready') return '已就绪';
      if (modelStatus.stage === 'compiling') return `编译 ${modelStatus.progress}%`;
      if (modelStatus.stage === 'downloading') return `下载 ${modelStatus.progress}%`;
      if (modelStatus.stage === 'error') return '重试';
    }
    const srv = serverPresets.find((s) => s.id === preset.id);
    if (srv?.status === 'downloading') return `拉取 ${srv.progress}%`;
    const allBrowserCached = preset.files.every((f) => cachedFiles.includes(f.fileName));
    if (allBrowserCached) return '已缓存';
    if (srv?.downloaded) return '已下载';
    return '未下载';
  };

  const modelStageColorClass =
    modelStatus.stage === 'ready'
      ? 'bg-[#16A34A]'
      : modelStatus.stage === 'error'
        ? 'bg-[#DC2626]'
        : 'bg-[#2563EB]';

  const modelStageLabel =
    modelStatus.stage === 'ready'
      ? `已就绪 · ${modelStatus.modelName}`
      : modelStatus.stage === 'compiling'
        ? `编译 ONNX · ${modelStatus.progress}%`
        : modelStatus.stage === 'downloading'
          ? `下载中 · ${modelStatus.progress}%`
          : modelStatus.stage === 'error'
            ? '加载异常'
            : '待加载';

  const activePos = draftSong
    ? findActivePositionAtTime(draftSong.lines, telemetry.virtualTimeSec)
    : { lineIndex: -1, charIndex: -1, charProgress: 0 };

  const currentLine = draftSong?.lines[selectedLineIdx] || null;
  const currentChar = currentLine?.chars[selectedCharIdx] || null;

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden bg-[#F8FAFC] dark:bg-[#111418]">
      {auditionUrl && (
        <audio
          ref={audioElRef}
          src={auditionUrl}
          preload="auto"
          className="hidden"
          onEnded={() => {
            setPlaying(false);
            sharedLyricFollowEngine.setPlaying(false);
          }}
        />
      )}

      <input
        ref={lrcFileInputRef}
        type="file"
        accept=".lrc,.txt"
        className="hidden"
        onChange={(e) => {
          void handleImportLrcFiles(e.target.files);
          e.target.value = '';
        }}
      />

      <input
        ref={accFileInputRef}
        type="file"
        accept="audio/*,video/*,.mp3,.wav,.flac,.aac,.m4a,.ogg,.mp4"
        className="hidden"
        onChange={(e) => {
          void handleUploadTrackFile(e.target.files, 'accompaniment');
          e.target.value = '';
        }}
      />

      <input
        ref={vocalFileInputRef}
        type="file"
        accept="audio/*,video/*,.mp3,.wav,.flac,.aac,.m4a,.ogg,.mp4"
        className="hidden"
        onChange={(e) => {
          void handleUploadTrackFile(e.target.files, 'vocal');
          e.target.value = '';
        }}
      />

      <input
        ref={modelFileInputRef}
        type="file"
        accept=".onnx,.txt,.bin"
        className="hidden"
        onChange={(e) => {
          void handleUploadModelFile(e.target.files);
          e.target.value = '';
        }}
      />

      {/* Mobile Tab Switcher */}
      <div className="lg:hidden shrink-0 border-b border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#181C22] px-3 py-2 grid grid-cols-3 gap-1.5">
        {(
          [
            { id: 'library', label: '曲库' },
            { id: 'editor', label: '词轴' },
            { id: 'follow', label: '跟随' },
          ] as { id: MobileTab; label: string }[]
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setMobileTab(tab.id)}
            className={`h-9 rounded text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
              mobileTab === tab.id
                ? 'bg-[#2563EB] text-white'
                : 'bg-[#F1F5F9] dark:bg-[#222832] text-[#475569] dark:text-[#94A3B8]'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* 3-Column Workstation Grid */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-[260px_minmax(0,1fr)_320px] min-h-0 overflow-hidden">
        {/* LEFT COLUMN: Song Library */}
        <aside
          className={`${
            mobileTab === 'library' ? 'flex' : 'hidden lg:flex'
          } flex-col min-h-0 border-r border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#181C22]`}
        >
          <div className="p-3 border-b border-[#E2E8F0] dark:border-[#2D3542] space-y-2 shrink-0">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#0F172A] dark:text-[#F3F4F6] whitespace-nowrap">
                歌词曲库
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={handleCreateBlankSong}
                  className="h-7 px-2 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>新建</span>
                </button>
                <button
                  type="button"
                  onClick={() => lrcFileInputRef.current?.click()}
                  className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                >
                  导入LRC
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => setPasteOpen((p) => !p)}
                className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-medium flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>粘贴文本</span>
              </button>
              <button
                type="button"
                disabled={!draftSong}
                onClick={handleExportLrc}
                className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] disabled:opacity-40 text-xs font-medium flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer"
              >
                <FolderUp className="w-3.5 h-3.5" />
                <span>导出LRC</span>
              </button>
            </div>
          </div>

          {pasteOpen && (
            <div className="p-3 border-b border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#14181F] space-y-2 shrink-0">
              <input
                type="text"
                value={pasteTitle}
                onChange={(e) => setPasteTitle(e.target.value)}
                placeholder="曲目标题"
                className="w-full h-8 px-2 rounded bg-[#FFFFFF] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs"
              />
              <textarea
                rows={4}
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                placeholder="粘贴 LRC 或纯文本歌词"
                className="w-full p-2 rounded bg-[#FFFFFF] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-mono-tabular"
              />
              <div className="flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => setPasteOpen(false)}
                  className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-xs whitespace-nowrap cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={handleConfirmPasteLrc}
                  className="h-7 px-2.5 rounded bg-[#2563EB] text-white text-xs font-medium whitespace-nowrap cursor-pointer"
                >
                  解析导入
                </button>
              </div>
            </div>
          )}

          <div className="flex-1 overflow-y-auto divide-y divide-[#E2E8F0] dark:divide-[#2D3542]">
            {songs.length === 0 ? (
              <div className="p-6 text-center space-y-3">
                <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">暂无曲目</p>
                <button
                  type="button"
                  onClick={handleCreateBlankSong}
                  className="h-8 px-3 rounded bg-[#2563EB] text-white text-xs font-medium whitespace-nowrap cursor-pointer"
                >
                  新建曲目
                </button>
              </div>
            ) : (
              songs.map((song) => {
                const active = song.id === selectedSongId;
                return (
                  <div
                    key={song.id}
                    onClick={() => setSelectedSongId(song.id)}
                    className={`px-3 py-2.5 flex items-center justify-between gap-2 cursor-pointer ${
                      active
                        ? 'bg-[#EFF6FF] dark:bg-[#1E293B]'
                        : 'hover:bg-[#F8FAFC] dark:hover:bg-[#1E242D]'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#0F172A] dark:text-[#F3F4F6] truncate">
                        {song.title}
                      </div>
                      <div className="text-[11px] font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                        {song.lines.length} 行 · {song.durationSec}s
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        deleteLyricSong(song.id, true);
                      }}
                      title="删除"
                      className="w-7 h-7 rounded flex items-center justify-center text-[#64748B] hover:text-[#DC2626] shrink-0 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </aside>

        {/* CENTER COLUMN: Dual Audio Tracks (Accompaniment & Vocal) + Character Timeline */}
        <main
          className={`${
            mobileTab === 'editor' ? 'flex' : 'hidden lg:flex'
          } flex-col min-h-0 overflow-hidden bg-[#F1F5F9] dark:bg-[#111418]`}
        >
          {!draftSong ? (
            <div className="flex-1 flex flex-col items-center justify-center p-6 gap-3">
              <p className="text-sm text-[#64748B] dark:text-[#94A3B8]">选择或导入一首曲目</p>
              <button
                type="button"
                onClick={() => lrcFileInputRef.current?.click()}
                className="h-9 px-4 rounded bg-[#2563EB] text-white text-xs font-medium whitespace-nowrap cursor-pointer"
              >
                导入 LRC 歌词
              </button>
            </div>
          ) : (
            <>
              {/* Top Editor Controls */}
              <div className="p-3 lg:px-5 bg-[#FFFFFF] dark:bg-[#181C22] border-b border-[#E2E8F0] dark:border-[#2D3542] space-y-2.5 shrink-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <input
                    type="text"
                    value={draftSong.title}
                    onChange={(e) =>
                      updateDraft((prev) => ({ ...prev, title: e.target.value }))
                    }
                    className="h-8 px-2.5 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-sm font-semibold text-[#0F172A] dark:text-[#F3F4F6] min-w-[140px] flex-1 max-w-[260px]"
                  />

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        const next = !tapSyncActive;
                        setTapSyncActive(next);
                        if (next) {
                          tapCursorRef.current = {
                            lineIdx: selectedLineIdx,
                            charIdx: selectedCharIdx,
                          };
                          if (!playing) {
                            setPlaying(true);
                            sharedLyricFollowEngine.setPlaying(true);
                          }
                          onShowToast('按空格键逐字打轴');
                        }
                      }}
                      className={`h-8 px-2.5 rounded border text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                        tapSyncActive
                          ? 'border-[#2563EB] bg-[#2563EB] text-white'
                          : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-[#0F172A] dark:text-[#F3F4F6]'
                      }`}
                    >
                      空格落字
                    </button>

                    <button
                      type="button"
                      disabled={offlineStatus !== null}
                      onClick={() => void handleRunOfflineAlign()}
                      className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] disabled:opacity-50 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {offlineStatus !== null
                        ? `原唱打轴 ${offlineStatus.progress}%`
                        : modelStatus.presetId === 'whisperx-wav2vec2-zh'
                          ? '原唱打轴 (WhisperX)'
                          : '原唱对齐'}
                    </button>

                    <button
                      type="button"
                      disabled={!hasActiveProject || !hasSelectedProgram}
                      onClick={() => onPlaceLyricLayer(draftSong)}
                      className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] disabled:opacity-40 text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Layers className="w-3.5 h-3.5" />
                      <span>置入节目</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleSaveSong}
                      className="h-8 px-3 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>保存</span>
                    </button>
                  </div>
                </div>

                {/* Dual Audio Track Binding & Direct Upload Row */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  {/* Accompaniment Track */}
                  <div className="flex items-center gap-1.5 bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] rounded p-1.5">
                    <span className="text-[11px] font-semibold text-[#475569] dark:text-[#94A3B8] px-1 whitespace-nowrap shrink-0">
                      伴奏
                    </span>
                    <select
                      value={draftSong.mediaId || ''}
                      onChange={(e) => {
                        const mid = e.target.value || undefined;
                        const found = availableTracks.find((t) => t.mediaId === mid);
                        updateDraft(
                          (prev) => ({
                            ...prev,
                            mediaId: mid,
                            mediaName: found?.name,
                            durationSec:
                              found?.duration && found.duration > prev.durationSec
                                ? Math.ceil(found.duration)
                                : prev.durationSec,
                          }),
                          true
                        );
                      }}
                      className="flex-1 min-w-0 h-7 px-1.5 rounded bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] text-xs"
                    >
                      <option value="">选择伴奏音轨</option>
                      {availableTracks.map((t) => (
                        <option key={t.mediaId} value={t.mediaId}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={uploadingTrack !== null}
                      onClick={() => accFileInputRef.current?.click()}
                      className="h-7 px-2 rounded bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] hover:border-[#2563EB] text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Upload className="w-3 h-3" />
                      <span>{uploadingTrack === 'accompaniment' ? '上传中' : '上传伴奏'}</span>
                    </button>
                  </div>

                  {/* Pure Vocal Reference Track */}
                  <div className="flex items-center gap-1.5 bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] rounded p-1.5">
                    <span className="text-[11px] font-semibold text-[#2563EB] px-1 whitespace-nowrap shrink-0">
                      原唱
                    </span>
                    <select
                      value={draftSong.vocalMediaId || ''}
                      onChange={(e) => {
                        const mid = e.target.value || undefined;
                        const found = availableTracks.find((t) => t.mediaId === mid);
                        updateDraft(
                          (prev) => ({
                            ...prev,
                            vocalMediaId: mid,
                            vocalMediaName: found?.name,
                            durationSec:
                              found?.duration && found.duration > prev.durationSec
                                ? Math.ceil(found.duration)
                                : prev.durationSec,
                          }),
                          true
                        );
                      }}
                      className="flex-1 min-w-0 h-7 px-1.5 rounded bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] text-xs"
                    >
                      <option value="">选择原唱人声</option>
                      {availableTracks.map((t) => (
                        <option key={t.mediaId} value={t.mediaId}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={uploadingTrack !== null}
                      onClick={() => vocalFileInputRef.current?.click()}
                      className="h-7 px-2 rounded bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] hover:border-[#2563EB] text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Upload className="w-3 h-3" />
                      <span>{uploadingTrack === 'vocal' ? '上传中' : '上传原唱'}</span>
                    </button>
                  </div>
                </div>

                {offlineStatus?.message && (
                  <div className="h-6 px-2.5 rounded bg-[#EFF6FF] dark:bg-[#1E293B] text-xs text-[#1D4ED8] dark:text-[#93C5FD] flex items-center justify-between gap-2">
                    <span className="truncate">{offlineStatus.message}</span>
                    <span className="font-mono-tabular shrink-0">{offlineStatus.progress}%</span>
                  </div>
                )}

                {/* Scrubber + Monitor Track Switch + Play/Pause */}
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center rounded border border-[#E2E8F0] dark:border-[#2D3542] overflow-hidden shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        updateDraft((prev) => ({ ...prev, activeAudioTrack: 'accompaniment' }))
                      }
                      className={`h-8 px-2 text-xs font-medium whitespace-nowrap cursor-pointer ${
                        activeMonitorTrack === 'accompaniment'
                          ? 'bg-[#2563EB] text-white'
                          : 'bg-[#F8FAFC] dark:bg-[#111418] text-[#475569] dark:text-[#94A3B8]'
                      }`}
                    >
                      听伴奏
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        updateDraft((prev) => ({ ...prev, activeAudioTrack: 'vocal' }))
                      }
                      className={`h-8 px-2 text-xs font-medium whitespace-nowrap cursor-pointer ${
                        activeMonitorTrack === 'vocal'
                          ? 'bg-[#2563EB] text-white'
                          : 'bg-[#F8FAFC] dark:bg-[#111418] text-[#475569] dark:text-[#94A3B8]'
                      }`}
                    >
                      听原唱
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={handleTogglePlay}
                    className="h-8 px-3 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                    <span>{playing ? '暂停' : '试听'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPlaying(false);
                      sharedLyricFollowEngine.setPlaying(false);
                      sharedLyricFollowEngine.seekTo(0);
                    }}
                    className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-xs flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>复位</span>
                  </button>

                  <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] w-16 shrink-0">
                    {formatLrcTimestamp(telemetry.virtualTimeSec)}
                  </span>

                  <input
                    type="range"
                    min={0}
                    max={Math.max(10, draftSong.durationSec)}
                    step={0.05}
                    value={Math.min(draftSong.durationSec, telemetry.virtualTimeSec)}
                    onChange={(e) => sharedLyricFollowEngine.seekTo(Number(e.target.value))}
                    className="flex-1 min-w-[90px] accent-[#2563EB]"
                  />

                  <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] w-16 text-right shrink-0">
                    {formatLrcTimestamp(draftSong.durationSec)}
                  </span>
                </div>

                {/* Selected Char Micro-Adjust Bar */}
                {currentChar && (
                  <div className="pt-2 border-t border-[#E2E8F0] dark:border-[#2D3542] flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-[#0F172A] dark:text-[#F3F4F6]">
                        {currentChar.text}
                      </span>
                      <span className="font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                        {formatLrcTimestamp(currentChar.startSec)} -{' '}
                        {formatLrcTimestamp(currentChar.endSec)}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleNudgeSelectedChar(-0.05)}
                        className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] font-mono-tabular whitespace-nowrap cursor-pointer"
                      >
                        -50ms
                      </button>
                      <button
                        type="button"
                        onClick={() => handleNudgeSelectedChar(0.05)}
                        className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] font-mono-tabular whitespace-nowrap cursor-pointer"
                      >
                        +50ms
                      </button>
                    </div>

                    <div className="flex items-center gap-3">
                      <label className="flex items-center gap-1 cursor-pointer whitespace-nowrap">
                        <input
                          type="checkbox"
                          checked={currentChar.allowSkip}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            updateDraft((prev) => ({
                              ...prev,
                              lines: prev.lines.map((l, li) =>
                                li === selectedLineIdx
                                  ? {
                                      ...l,
                                      chars: l.chars.map((c, ci) =>
                                        ci === selectedCharIdx ? { ...c, allowSkip: checked } : c
                                      ),
                                    }
                                  : l
                              ),
                            }));
                          }}
                          className="accent-[#2563EB]"
                        />
                        <span>允许跳字</span>
                      </label>

                      <label className="flex items-center gap-1 cursor-pointer whitespace-nowrap">
                        <input
                          type="checkbox"
                          checked={Boolean(currentChar.held)}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            updateDraft((prev) => ({
                              ...prev,
                              lines: prev.lines.map((l, li) =>
                                li === selectedLineIdx
                                  ? {
                                      ...l,
                                      chars: l.chars.map((c, ci) =>
                                        ci === selectedCharIdx ? { ...c, held: checked } : c
                                      ),
                                    }
                                  : l
                              ),
                            }));
                          }}
                          className="accent-[#2563EB]"
                        />
                        <span>拖音</span>
                      </label>

                      <input
                        type="text"
                        value={currentChar.pronunciation || ''}
                        onChange={(e) => {
                          const val = e.target.value;
                          updateDraft((prev) => ({
                            ...prev,
                            lines: prev.lines.map((l, li) =>
                              li === selectedLineIdx
                                ? {
                                    ...l,
                                    chars: l.chars.map((c, ci) =>
                                      ci === selectedCharIdx ? { ...c, pronunciation: val } : c
                                    ),
                                  }
                                : l
                            ),
                          }));
                        }}
                        placeholder="多音字注音"
                        className="h-7 w-24 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs"
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Lines + Character Timeline Blocks */}
              <div className="flex-1 overflow-y-auto p-3 lg:p-5 space-y-2.5">
                {draftSong.lines.map((line, lIdx) => {
                  const isLinePlaying = activePos.lineIndex === lIdx;
                  const isLineSelected = selectedLineIdx === lIdx;

                  return (
                    <div
                      key={line.id}
                      onClick={() => {
                        setSelectedLineIdx(lIdx);
                        if (selectedCharIdx >= line.chars.length) setSelectedCharIdx(0);
                      }}
                      className={`p-3 rounded-lg border bg-[#FFFFFF] dark:bg-[#181C22] space-y-2.5 ${
                        isLinePlaying
                          ? 'border-[#2563EB]'
                          : isLineSelected
                            ? 'border-[#94A3B8] dark:border-[#475569]'
                            : 'border-[#E2E8F0] dark:border-[#2D3542]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              sharedLyricFollowEngine.seekTo(line.startSec);
                            }}
                            className="h-6 px-2 rounded bg-[#F1F5F9] dark:bg-[#222832] text-[11px] font-mono-tabular text-[#0F172A] dark:text-[#F3F4F6] hover:text-[#2563EB] whitespace-nowrap cursor-pointer"
                          >
                            {formatLrcTimestamp(line.startSec)}
                          </button>
                          <select
                            value={line.sectionLabel || ''}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => {
                              const sec = e.target.value || undefined;
                              updateDraft((prev) => ({
                                ...prev,
                                lines: prev.lines.map((it, i) =>
                                  i === lIdx ? { ...it, sectionLabel: sec } : it
                                ),
                              }));
                            }}
                            className="h-6 px-1.5 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-[11px]"
                          >
                            {SECTION_TAGS.map((tag) => (
                              <option key={tag || 'none'} value={tag}>
                                {tag || '无锚点'}
                              </option>
                            ))}
                          </select>
                        </div>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            updateDraft(
                              (prev) => ({
                                ...prev,
                                lines: prev.lines.filter((_, i) => i !== lIdx),
                              }),
                              true
                            );
                          }}
                          title="删除行"
                          className="w-6 h-6 rounded flex items-center justify-center text-[#94A3B8] hover:text-[#DC2626] cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        {line.chars.map((ch, cIdx) => {
                          const isCharPlaying =
                            isLinePlaying && activePos.charIndex === cIdx;
                          const isCharSelected =
                            isLineSelected && selectedCharIdx === cIdx;
                          return (
                            <button
                              key={ch.id}
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedLineIdx(lIdx);
                                setSelectedCharIdx(cIdx);
                                tapCursorRef.current = { lineIdx: lIdx, charIdx: cIdx };
                              }}
                              onDoubleClick={(e) => {
                                e.stopPropagation();
                                sharedLyricFollowEngine.seekTo(ch.startSec);
                              }}
                              className={`px-2 py-1 rounded border text-left transition-colors cursor-pointer ${
                                isCharPlaying
                                  ? 'bg-[#2563EB] border-[#2563EB] text-white'
                                  : isCharSelected
                                    ? 'bg-[#EFF6FF] dark:bg-[#1E293B] border-[#2563EB] text-[#0F172A] dark:text-[#F3F4F6]'
                                    : 'bg-[#F8FAFC] dark:bg-[#111418] border-[#E2E8F0] dark:border-[#2D3542] text-[#0F172A] dark:text-[#F3F4F6]'
                              }`}
                            >
                              <div className="text-sm font-semibold leading-tight">
                                {ch.text}
                              </div>
                              <div
                                className={`text-[10px] font-mono-tabular ${
                                  isCharPlaying
                                    ? 'text-white/90'
                                    : 'text-[#64748B] dark:text-[#94A3B8]'
                                }`}
                              >
                                {formatLrcTimestamp(ch.startSec)}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}

                <div className="flex items-center gap-2 pt-1">
                  <input
                    type="text"
                    value={newLineText}
                    onChange={(e) => setNewLineText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleAppendLine();
                    }}
                    placeholder="新增一句歌词并按回车..."
                    className="flex-1 h-9 px-3 rounded bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] text-xs"
                  />
                  <button
                    type="button"
                    onClick={handleAppendLine}
                    className="h-9 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#181C22] text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    添加行
                  </button>
                </div>
              </div>
            </>
          )}
        </main>

        {/* RIGHT COLUMN: Display Style + Live Follow + Model Manager */}
        <aside
          className={`${
            mobileTab === 'follow' ? 'flex' : 'hidden lg:flex'
          } flex-col min-h-0 overflow-y-auto border-l border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#181C22] divide-y divide-[#E2E8F0] dark:divide-[#2D3542]`}
        >
          {/* 1. Big Screen Style Settings */}
          {draftSong && (
            <div className="p-4 space-y-3">
              <h3 className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
                大屏样式
              </h3>
              <div className="grid grid-cols-2 gap-1.5">
                {STYLE_PRESET_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() =>
                      updateDraft((prev) => ({ ...prev, stylePreset: opt.id }), true)
                    }
                    className={`h-8 px-2 rounded text-xs font-medium whitespace-nowrap cursor-pointer ${
                      draftSong.stylePreset === opt.id
                        ? 'bg-[#2563EB] text-white'
                        : 'bg-[#F1F5F9] dark:bg-[#222832] text-[#475569] dark:text-[#94A3B8]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-2 text-xs">
                {(
                  [
                    { key: 'upcoming', label: '未唱' },
                    { key: 'active', label: '演唱中' },
                    { key: 'sung', label: '已唱' },
                    { key: 'bg', label: '背景' },
                  ] as const
                ).map((c) => (
                  <label
                    key={c.key}
                    className="flex items-center justify-between px-2 py-1.5 rounded border border-[#E2E8F0] dark:border-[#2D3542]"
                  >
                    <span>{c.label}</span>
                    <input
                      type="color"
                      value={draftSong.colors[c.key]}
                      onChange={(e) => {
                        const val = e.target.value;
                        updateDraft(
                          (prev) => ({
                            ...prev,
                            colors: { ...prev.colors, [c.key]: val },
                          }),
                          true
                        );
                      }}
                      className="w-6 h-6 rounded border-0 bg-transparent cursor-pointer"
                    />
                  </label>
                ))}
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-[#475569] dark:text-[#94A3B8]">字号</span>
                  <span className="font-mono-tabular">{draftSong.fontSize}px</span>
                </div>
                <input
                  type="range"
                  min={24}
                  max={80}
                  value={draftSong.fontSize}
                  onChange={(e) =>
                    updateDraft(
                      (prev) => ({ ...prev, fontSize: Number(e.target.value) }),
                      true
                    )
                  }
                  className="w-full accent-[#2563EB]"
                />
              </div>
            </div>
          )}

          {/* 2. Real-time Follow & Lag Compensation */}
          <div className="p-4 space-y-3">
            <h3 className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
              实时跟随
            </h3>

            {draftSong && (
              <div className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-[#475569] dark:text-[#94A3B8]">声画延迟补偿</span>
                  <span className="font-mono-tabular">{draftSong.playbackLagMs}ms</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={280}
                  step={10}
                  value={draftSong.playbackLagMs}
                  onChange={(e) => {
                    const ms = Number(e.target.value);
                    sharedLyricFollowEngine.setLagMs(ms);
                    updateDraft((prev) => ({ ...prev, playbackLagMs: ms }), true);
                  }}
                  className="w-full accent-[#2563EB]"
                />
              </div>
            )}

            <div className="flex items-center gap-1.5">
              <select
                value={selectedMicId}
                onChange={(e) => setSelectedMicId(e.target.value)}
                className="flex-1 h-8 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs min-w-0"
              >
                <option value="">默认麦克风</option>
                {mics.map((m) => (
                  <option key={m.deviceId} value={m.deviceId}>
                    {m.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => void handleScanMics()}
                className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-xs flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>扫描</span>
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2 p-2.5 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs">
              <div>
                <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">状态</div>
                <div className="font-semibold truncate">
                  {telemetry.mode === 'following'
                    ? '跟随中'
                    : telemetry.mode === 'manual_fallback'
                      ? '锁定原速'
                      : '原速兜底'}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">语速</div>
                <div className="font-mono-tabular font-semibold">
                  {telemetry.playbackRate.toFixed(2)}x
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">置信</div>
                <div className="font-mono-tabular font-semibold">
                  {Math.round(telemetry.confidence * 100)}%
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => void handleToggleFollow()}
                className={`h-9 px-3 rounded text-xs font-medium flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer ${
                  followEnabled
                    ? 'bg-[#16A34A] text-white'
                    : 'bg-[#2563EB] hover:bg-[#1D4ED8] text-white'
                }`}
              >
                <Mic className="w-3.5 h-3.5" />
                <span>{followEnabled ? '跟随中' : '开启跟随'}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  sharedLyricFollowEngine.forceFallback();
                  setFollowEnabled(false);
                }}
                className="h-9 px-3 rounded bg-[#DC2626] hover:bg-[#B91C1C] text-white text-xs font-medium flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <ShieldAlert className="w-3.5 h-3.5" />
                <span>强制原速</span>
              </button>
            </div>
          </div>

          {/* 3. Specialized Domestic Alignment Model Manager */}
          <div className="p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
                对齐模型
              </h3>
              <label className="flex items-center gap-1.5 text-xs text-[#475569] dark:text-[#94A3B8] cursor-pointer whitespace-nowrap">
                <input
                  type="checkbox"
                  checked={autoLoadModel}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setAutoLoadModel(checked);
                    sharedLyricFollowEngine.setModelPreferences({ autoLoad: checked });
                    if (checked) {
                      void sharedLyricFollowEngine.ensureAndLoadPreset(
                        preferredPreset,
                        serverUrl
                      );
                    }
                  }}
                  className="accent-[#2563EB]"
                />
                <span>自动加载</span>
              </label>
            </div>

            {/* Active Model Readiness Strip */}
            <div className="p-2.5 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  <span className={`w-2 h-2 rounded-sm shrink-0 ${modelStageColorClass}`} />
                  <span className="font-medium text-[#0F172A] dark:text-[#F3F4F6] truncate">
                    {modelStageLabel}
                  </span>
                </div>
                {modelStatus.stage === 'ready' && (
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#16A34A] shrink-0" />
                )}
              </div>

              {(modelStatus.stage === 'downloading' || modelStatus.stage === 'compiling') && (
                <>
                  <div className="h-1.5 w-full rounded bg-[#E2E8F0] dark:bg-[#2D3542] overflow-hidden">
                    <div
                      className="h-full bg-[#2563EB] transition-all"
                      style={{ width: `${Math.max(4, modelStatus.progress)}%` }}
                    />
                  </div>
                  <div className="text-[11px] font-mono-tabular text-[#64748B] dark:text-[#94A3B8] truncate">
                    {modelStatus.message}
                  </div>
                </>
              )}

              {modelStatus.stage === 'error' && (
                <div className="flex items-center justify-between gap-2 text-[11px] text-[#DC2626]">
                  <span className="truncate">{modelStatus.message}</span>
                  <button
                    type="button"
                    onClick={() => handleSelectPresetModel(preferredPreset)}
                    className="px-2 py-0.5 rounded border border-[#DC2626] text-[#DC2626] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    重试
                  </button>
                </div>
              )}

              {!ortWasmReady && (
                <div className="text-[11px] text-[#DC2626]">运行库文件缺失</div>
              )}
            </div>

            {/* Specialized Alignment Presets */}
            <div className="space-y-1.5">
              {DOMESTIC_MODEL_PRESETS.map((preset) => {
                const isSelected =
                  modelStatus.presetId === preset.id || preferredPreset === preset.id;
                const badge = getPresetBadgeText(preset);
                const roleBadge =
                  preset.category === 'online'
                    ? '导播在线'
                    : preset.category === 'offline'
                      ? '编排打轴'
                      : '轻量备选';
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleSelectPresetModel(preset.id)}
                    className={`w-full h-9 px-2.5 rounded border text-xs flex items-center justify-between gap-2 cursor-pointer ${
                      isSelected
                        ? 'border-[#2563EB] bg-[#EFF6FF] dark:bg-[#1E293B] text-[#0F172A] dark:text-[#F3F4F6]'
                        : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#111418] text-[#0F172A] dark:text-[#F3F4F6] hover:border-[#2563EB]'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-[10px] px-1 py-0.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-[#64748B] dark:text-[#94A3B8] shrink-0">
                        {roleBadge}
                      </span>
                      <span className="font-medium truncate">{preset.label}</span>
                    </div>
                    <span className="text-[11px] font-mono-tabular text-[#64748B] dark:text-[#94A3B8] whitespace-nowrap shrink-0">
                      {preset.sizeLabel} · {badge}
                    </span>
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => handleSelectPresetModel('builtin')}
                className={`w-full h-8 px-2.5 rounded border text-xs flex items-center justify-between gap-2 cursor-pointer ${
                  modelStatus.presetId === 'builtin'
                    ? 'border-[#2563EB] bg-[#EFF6FF] dark:bg-[#1E293B]'
                    : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#111418]'
                }`}
              >
                <span className="font-medium">内置包络引擎</span>
                <span className="text-[11px] font-mono-tabular text-[#64748B] dark:text-[#94A3B8] whitespace-nowrap">
                  {modelStatus.engine === 'builtin' ? '使用中' : '备用'}
                </span>
              </button>
            </div>

            {/* Custom ONNX Upload & Server Models */}
            <div className="pt-1 space-y-2">
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => modelFileInputRef.current?.click()}
                  className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-medium flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>上传模型</span>
                </button>
                <button
                  type="button"
                  onClick={() => setAdvancedModelOpen((v) => !v)}
                  className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-medium whitespace-nowrap cursor-pointer"
                >
                  自定义镜像
                </button>
              </div>

              {advancedModelOpen && (
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={customMirrorUrl}
                    onChange={(e) => setCustomMirrorUrl(e.target.value)}
                    placeholder="魔搭或国内镜像 .onnx 地址"
                    className="flex-1 min-w-0 h-8 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-mono-tabular"
                  />
                  <button
                    type="button"
                    disabled={pullingCustom}
                    onClick={() => void handlePullCustomMirror()}
                    className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] disabled:opacity-50 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {pullingCustom ? '拉取中' : '拉取'}
                  </button>
                </div>
              )}

              {serverModels.filter(
                (m) =>
                  !m.fileName.startsWith('silero-vad-v5') &&
                  !m.fileName.startsWith('wenet-ctc-') &&
                  !m.fileName.startsWith('qwen3-aligner-') &&
                  !m.fileName.startsWith('whisperx-wav2vec2-')
              ).length > 0 && (
                <div className="space-y-1">
                  {serverModels
                    .filter(
                      (m) =>
                        !m.fileName.startsWith('silero-vad-v5') &&
                        !m.fileName.startsWith('wenet-ctc-') &&
                        !m.fileName.startsWith('qwen3-aligner-') &&
                        !m.fileName.startsWith('whisperx-wav2vec2-') &&
                        m.fileName.endsWith('.onnx')
                    )
                    .map((m) => (
                      <button
                        key={m.fileName}
                        type="button"
                        onClick={() =>
                          sharedLyricFollowEngine.initModel({
                            source: 'server',
                            modelFileName: m.fileName,
                            serverBaseUrl: normalizeServerUrl(serverUrl),
                          })
                        }
                        className="w-full h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-left text-xs flex items-center justify-between gap-2 cursor-pointer hover:border-[#2563EB]"
                      >
                        <span className="truncate">{m.fileName}</span>
                        <span className="text-[11px] font-mono-tabular text-[#64748B] shrink-0">
                          {(m.sizeBytes / (1024 * 1024)).toFixed(1)}MB
                        </span>
                      </button>
                    ))}
                </div>
              )}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
