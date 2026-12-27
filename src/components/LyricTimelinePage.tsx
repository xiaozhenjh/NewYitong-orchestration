import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Copy,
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
  Video,
} from 'lucide-react';
import {
  DistributedTask,
  InputSource,
  LyricLine,
  LyricSong,
  MediaAsset,
  PeerInfo,
  createId,
} from '../types/program';
import {
  buildCharNodesForWindow,
  createDefaultLyricColors,
  exportSongToStandardLrc,
  findActivePositionAtTime,
  formatLrcTimestamp,
  hasLrcTimeTags,
  inheritCharTimingsFromSong,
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
import type { ModelPresetId } from '../workers/alignment.worker';
import type { ModelManagerTab } from './ModelManagerModal';
import {
  DiscoveredMediaDevice,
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
import { formatSpeed } from '../services/modelManagerService';
import { syncClient, uploadMediaToServer } from '../services/syncClient';
import { MultiScrollLyricView, STAGE_LYRIC_COLORS } from './LyricLayerView';
import { LyricVideoExportPage } from './LyricVideoExportPage';

interface LyricTimelinePageProps {
  mediaAssets: MediaAsset[];
  serverUrl: string;
  hasActiveProject: boolean;
  hasSelectedProgram: boolean;
  peers?: PeerInfo[];
  tasks?: DistributedTask[];
  onOpenTasksPage?: () => void;
  onPlaceLyricLayer: (song: LyricSong) => void;
  onShowToast: (msg: string) => void;
  onOpenModelManager?: (initialTab?: ModelManagerTab) => void;
  onRegisterAssets?: (assets: MediaAsset[]) => void;
}

type MobileTab = 'library' | 'editor' | 'lyrics' | 'follow';

const SECTION_TAGS = ['', '主歌', '副歌', '桥段', '间奏', '尾声'];

function findNextParticipatingCursor(
  lines: LyricLine[],
  startLineIdx: number,
  startCharIdx: number
): { lineIdx: number; charIdx: number } | null {
  let l = startLineIdx;
  let c = startCharIdx;
  while (l < lines.length) {
    const line = lines[l];
    if (line.skipAlignment) {
      l += 1;
      c = 0;
      continue;
    }
    while (c < line.chars.length) {
      if (!line.chars[c].skipAlignment) {
        return { lineIdx: l, charIdx: c };
      }
      c += 1;
    }
    l += 1;
    c = 0;
  }
  return null;
}

export function LyricTimelinePage({
  mediaAssets,
  serverUrl,
  hasActiveProject,
  hasSelectedProgram,
  peers = [],
  tasks = [],
  onOpenTasksPage,
  onPlaceLyricLayer,
  onShowToast,
  onOpenModelManager,
  onRegisterAssets,
}: LyricTimelinePageProps) {
  const [songs, setSongs] = useState<LyricSong[]>([]);
  const [inputSources, setInputSources] = useState<InputSource[]>([]);
  const [selectedSongId, setSelectedSongId] = useState<string | null>(null);
  const [draftSong, setDraftSong] = useState<LyricSong | null>(null);
  const [selectedLineIdx, setSelectedLineIdx] = useState<number>(0);
  const [selectedCharIdx, setSelectedCharIdx] = useState<number>(0);
  const [mobileTab, setMobileTab] = useState<MobileTab>('editor');

  // Inline char/line edit states
  const [editingCharTarget, setEditingCharTarget] = useState<{
    lineIdx: number;
    charIdx: number;
  } | null>(null);
  const [editingCharValue, setEditingCharValue] = useState('');
  const [barCharValue, setBarCharValue] = useState('');
  const [addingCharLineIdx, setAddingCharLineIdx] = useState<number | null>(null);
  const [addingCharText, setAddingCharText] = useState('');
  const [insertingLineAt, setInsertingLineAt] = useState<number | null>(null);
  const [insertLineText, setInsertLineText] = useState('');

  // LRC Paste & Inherit Import Panels
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [pasteTitle, setPasteTitle] = useState('');
  const [pasteInheritSongId, setPasteInheritSongId] = useState('');
  const [inheritImportOpen, setInheritImportOpen] = useState(false);
  const [inheritSourceSongId, setInheritSourceSongId] = useState('');
  const [inheritTrackAndStyle, setInheritTrackAndStyle] = useState(true);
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

  // Unified cross-terminal Audio Devices & Active Model Status
  const [mics, setMics] = useState<DiscoveredMediaDevice[]>([]);
  const [selectedMicKey, setSelectedMicKey] = useState<string>(() => {
    const saved = sharedLyricFollowEngine.getFollowMicTarget();
    return saved?.ownerClientId && saved.deviceId
      ? `${saved.ownerClientId}::${saved.deviceId}`
      : '';
  });
  const [micTransport, setMicTransport] = useState<string>('idle');
  const [offlineStatus, setOfflineStatus] = useState<{ progress: number; message?: string } | null>(
    null
  );
  const [alignPickerOpen, setAlignPickerOpen] = useState(false);
  const [videoExportOpen, setVideoExportOpen] = useState(false);
  const [selectedAlignNode, setSelectedAlignNode] = useState<string>('auto');
  const [selectedAlignPreset, setSelectedAlignPreset] = useState<ModelPresetId>(() =>
    sharedLyricFollowEngine.getModelPreferences().presetId
  );
  const [dispatchingAlign, setDispatchingAlign] = useState(false);
  const [modelStatus, setModelStatus] = useState<ModelRuntimeStatus>(() =>
    sharedLyricFollowEngine.getModelStatus()
  );
  const [preferredPreset] = useState<ModelPresetId>(
    () => sharedLyricFollowEngine.getModelPreferences().presetId
  );
  const [localPresets, setLocalPresets] = useState<ModelPresetId[]>(() =>
    sharedLyricFollowEngine.getAvailableModelPresets()
  );
  const handledTaskIdsRef = useRef<Set<string>>(new Set());

  const lrcFileInputRef = useRef<HTMLInputElement>(null);
  const inheritLrcFileInputRef = useRef<HTMLInputElement>(null);
  const accFileInputRef = useRef<HTMLInputElement>(null);
  const vocalFileInputRef = useRef<HTMLInputElement>(null);
  const audioElRef = useRef<HTMLAudioElement>(null);
  const timelineScrollRef = useRef<HTMLDivElement>(null);
  const lineRowRefs = useRef<Array<HTMLDivElement | null>>([]);
  const barCharInputRef = useRef<HTMLInputElement | null>(null);
  const skipNextInlineBlurRef = useRef(false);
  const skipNextBarBlurRef = useRef(false);
  const userScrollPauseUntilRef = useRef(0);
  const lastAutoScrolledLineRef = useRef(-1);
  const telAnchorRef = useRef<{ timeSec: number; atMs: number }>({
    timeSec: 0,
    atMs: performance.now(),
  });
  const audioClockRef = useRef<{
    timeSec: number;
    nowMs: number;
    lastRawAudio: number;
  }>({
    timeSec: 0,
    nowMs: performance.now(),
    lastRawAudio: -1,
  });
  const [displayTimeSec, setDisplayTimeSec] = useState(0);

  const resetDisplayClock = (timeSec: number, rawAudio = -1) => {
    const safe = Math.max(0, Number.isFinite(timeSec) ? timeSec : 0);
    const now = performance.now();
    telAnchorRef.current = { timeSec: safe, atMs: now };
    audioClockRef.current = { timeSec: safe, nowMs: now, lastRawAudio: rawAudio };
    setDisplayTimeSec(safe);
  };

  const seekAudition = (timeSec: number) => {
    const safe = Math.max(0, Number.isFinite(timeSec) ? timeSec : 0);
    sharedLyricFollowEngine.seekTo(safe);
    resetDisplayClock(safe, -1);
  };
  const tapCursorRef = useRef<{ lineIdx: number; charIdx: number }>({
    lineIdx: 0,
    charIdx: 0,
  });
  const draftSongRef = useRef<LyricSong | null>(null);
  draftSongRef.current = draftSong;

  // Combine media assets (audio/video) + global input sources for track binding
  const availableTracks = useMemo(() => {
    const map = new Map<string, { mediaId: string; name: string; duration?: number }>();
    for (const a of mediaAssets) {
      if ((a.type === 'video' || a.type === 'audio') && a.mediaId) {
        map.set(a.mediaId, {
          mediaId: a.mediaId,
          name: a.name || a.fileName,
          duration: a.duration,
        });
      }
    }
    for (const s of inputSources) {
      if ((s.type === 'audio' || s.type === 'video') && s.mediaId && !map.has(s.mediaId)) {
        map.set(s.mediaId, {
          mediaId: s.mediaId,
          name: s.name || s.fileName || s.mediaId,
          duration: s.duration,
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

  const prevLoadedSongIdRef = useRef<string | null>(null);

  useEffect(() => {
    const found = songs.find((s) => s.id === selectedSongId) || null;
    setDraftSong(found);
    sharedLyricFollowEngine.setSong(found);

    const songChanged = prevLoadedSongIdRef.current !== selectedSongId;
    prevLoadedSongIdRef.current = selectedSongId;

    if (songChanged) {
      setSelectedLineIdx(0);
      setSelectedCharIdx(0);
      tapCursorRef.current = { lineIdx: 0, charIdx: 0 };
      setEditingCharTarget(null);
      setAddingCharLineIdx(null);
      setAddingCharText('');
      setInsertingLineAt(null);
      setInsertLineText('');
    } else if (found) {
      setSelectedLineIdx((prevLine) => {
        const clampedLine = Math.max(0, Math.min(Math.max(0, found.lines.length - 1), prevLine));
        const maxChar = Math.max(0, (found.lines[clampedLine]?.chars.length || 1) - 1);
        setSelectedCharIdx((prevChar) => Math.max(0, Math.min(maxChar, prevChar)));
        return clampedLine;
      });
    }
  }, [selectedSongId, songs]);

  useEffect(() => {
    const unsubTel = sharedLyricFollowEngine.subscribeTelemetry((t) => {
      setTelemetry(t);
      telAnchorRef.current = { timeSec: t.virtualTimeSec, atMs: performance.now() };
      if (!playing) {
        setDisplayTimeSec(t.virtualTimeSec);
      }
    });
    const unsubModel = sharedLyricFollowEngine.subscribeModelStatus((ev) => setModelStatus(ev));
    const unsubCap = sharedLyricFollowEngine.subscribeCapabilityChange((presets) =>
      setLocalPresets(presets)
    );
    return () => {
      unsubTel();
      unsubModel();
      unsubCap();
    };
  }, [playing]);

  useEffect(() => {
    if (!playing) {
      resetDisplayClock(telemetry.virtualTimeSec, -1);
      return;
    }
    const initNow = performance.now();
    const audioElInit = audioElRef.current;
    const initTime =
      audioElInit && Number.isFinite(audioElInit.currentTime)
        ? Math.max(0, audioElInit.currentTime)
        : Math.max(0, telemetry.virtualTimeSec);
    audioClockRef.current = {
      timeSec: initTime,
      nowMs: initNow,
      lastRawAudio: audioElInit && !audioElInit.paused ? initTime : -1,
    };

    let raf = 0;
    const tick = (now: number) => {
      const audioEl = audioElRef.current;
      if (audioEl && !audioEl.paused && Number.isFinite(audioEl.currentTime)) {
        const raw = Math.max(0, audioEl.currentTime);
        const clk = audioClockRef.current;
        if (audioEl.seeking || audioEl.readyState < 2) {
          clk.timeSec = raw;
          clk.nowMs = now;
          clk.lastRawAudio = raw;
          setDisplayTimeSec(raw);
        } else {
          const rate = audioEl.playbackRate || telemetry.playbackRate || 1;
          const dt = Math.max(0, Math.min(0.25, (now - clk.nowMs) / 1000));
          let projected = clk.timeSec + dt * rate;
          const rawChanged = clk.lastRawAudio < 0 || Math.abs(raw - clk.lastRawAudio) > 0.0005;

          if (
            clk.lastRawAudio < 0 ||
            Math.abs(raw - clk.lastRawAudio) > 0.14 ||
            Math.abs(raw - projected) > 0.11
          ) {
            projected = raw;
            clk.timeSec = raw;
            clk.nowMs = now;
            clk.lastRawAudio = raw;
          } else if (rawChanged) {
            const drift = raw - projected;
            projected = Math.max(0, projected + drift * 0.14);
            clk.timeSec = projected;
            clk.nowMs = now;
            clk.lastRawAudio = raw;
          }
          setDisplayTimeSec(Math.max(0, projected));
        }
      } else {
        const elapsed = Math.min(0.25, Math.max(0, (now - telAnchorRef.current.atMs) / 1000));
        setDisplayTimeSec(
          Math.max(0, telAnchorRef.current.timeSec + elapsed * (telemetry.playbackRate || 1))
        );
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, telemetry.playbackRate]);

  useEffect(() => {
    if (!draftSong) return;
    const completed = tasks.find(
      (t) =>
        t.type === 'align_offline' &&
        t.payload.songId === draftSong.id &&
        t.status === 'completed' &&
        !handledTaskIdsRef.current.has(t.id)
    );
    if (completed && completed.result?.lines) {
      handledTaskIdsRef.current.add(completed.id);
      updateDraft((prev) => ({ ...prev, lines: completed.result!.lines! }), true);
      onShowToast(
        `原唱对齐完成 · ${completed.result.usedModelName || '对齐引擎'}`
      );
    }
  }, [tasks, draftSong?.id]);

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

  useEffect(() => {
    sharedLyricFollowEngine.autoBootstrapModel(serverUrl);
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
        const cur = findNextParticipatingCursor(
          song.lines,
          tapCursorRef.current.lineIdx,
          tapCursorRef.current.charIdx
        );
        if (!cur) {
          setTapSyncActive(false);
          onShowToast('全部参与打轴的字轴已完成');
          return;
        }

        const lines = song.lines.map((l) => ({
          ...l,
          chars: l.chars.map((c) => ({ ...c })),
        }));
        const line = lines[cur.lineIdx];
        if (!line || !line.chars[cur.charIdx]) return;

        if (cur.charIdx > 0) {
          let prevC = cur.charIdx - 1;
          while (prevC >= 0 && line.chars[prevC].skipAlignment) prevC--;
          if (prevC >= 0) {
            line.chars[prevC].endSec = Math.max(
              line.chars[prevC].startSec + 0.06,
              nowSec
            );
          }
        } else if (cur.lineIdx > 0) {
          let prevL = cur.lineIdx - 1;
          while (prevL >= 0 && lines[prevL].skipAlignment) prevL--;
          if (prevL >= 0) {
            const prevLine = lines[prevL];
            let prevC = prevLine.chars.length - 1;
            while (prevC >= 0 && prevLine.chars[prevC].skipAlignment) prevC--;
            if (prevC >= 0) {
              const lastChar = prevLine.chars[prevC];
              lastChar.endSec = Math.max(lastChar.startSec + 0.06, nowSec);
              prevLine.endSec = Math.max(prevLine.endSec, lastChar.endSec);
            }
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

        const nextCur = findNextParticipatingCursor(lines, cur.lineIdx, cur.charIdx + 1);
        if (nextCur) {
          tapCursorRef.current = nextCur;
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

      if (onRegisterAssets) {
        onRegisterAssets([
          {
            id: createId('ast'),
            name: `${prefix}${baseName}`,
            type: isVideo ? 'video' : 'audio',
            mediaId,
            fileName: file.name,
            mimeType: mime,
            sizeBytes: file.size,
            duration: roundedDur,
            createdAt: new Date().toISOString(),
          },
        ]);
      }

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
      stylePreset: 'multi_scroll',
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

  const handleImportLrcWithInherit = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const sourceSong =
      songs.find((s) => s.id === inheritSourceSongId) ||
      draftSong ||
      songs[0] ||
      null;
    if (!sourceSong) {
      onShowToast('请先选择要继承时间轴的曲目');
      return;
    }
    const f = files[0];
    const text = await f.text();
    const baseName = f.name.replace(/\.[^.]+$/, '');
    const parsed = parseLrcToSong(text, { title: baseName });
    const result = inheritCharTimingsFromSong(parsed, sourceSong, {
      hasTimeTags: hasLrcTimeTags(text),
      inheritTrackAndStyle,
    });
    upsertLyricSong(result.song, true);
    setSelectedSongId(result.song.id);
    setInheritImportOpen(false);
    onShowToast(
      `已导入 ${result.song.title}（匹配 ${result.matchedLines}/${result.totalLines} 行）`
    );
  };

  const handleConfirmPasteLrc = () => {
    if (!pasteText.trim()) return;
    const parsed = parseLrcToSong(pasteText, {
      title: pasteTitle.trim() || undefined,
    });
    const sourceSong = pasteInheritSongId
      ? songs.find((s) => s.id === pasteInheritSongId) || null
      : null;
    if (sourceSong) {
      const result = inheritCharTimingsFromSong(parsed, sourceSong, {
        hasTimeTags: hasLrcTimeTags(pasteText),
        inheritTrackAndStyle: true,
      });
      upsertLyricSong(result.song, true);
      setSelectedSongId(result.song.id);
      setPasteOpen(false);
      setPasteText('');
      setPasteTitle('');
      setPasteInheritSongId('');
      onShowToast(
        `已解析 ${result.song.title}（匹配 ${result.matchedLines}/${result.totalLines} 行）`
      );
      return;
    }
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

  const handleDuplicateSong = (song: LyricSong) => {
    const nowIso = new Date().toISOString();
    const cloned: LyricSong = {
      ...song,
      id: createId('sng'),
      colors: { ...(song.colors || createDefaultLyricColors()) },
      lines: song.lines.map((line) => ({
        ...line,
        id: createId('line'),
        chars: line.chars.map((ch) => ({
          ...ch,
          id: createId('char'),
        })),
      })),
      updatedAt: nowIso,
    };
    upsertLyricSong(cloned, true);
    setSelectedSongId(cloned.id);
    onShowToast(`已复制 ${song.title}`);
  };

  const handleCommitCharText = (
    lineIdx: number,
    charIdx: number,
    rawText: string,
    advanceToNext = false,
    source: 'inline' | 'bar' = 'inline'
  ) => {
    if (!draftSong) {
      setEditingCharTarget(null);
      return;
    }
    const line = draftSong.lines[lineIdx];
    const targetChar = line?.chars[charIdx];
    if (!line || !targetChar) {
      setEditingCharTarget(null);
      return;
    }

    const trimmed = rawText.trim();
    const tokens = trimmed ? splitLyricTextToTokens(trimmed) : [];
    const resolvedTokens = trimmed ? (tokens.length > 0 ? tokens : [trimmed]) : [];
    const changed =
      resolvedTokens.length > 0 &&
      !(resolvedTokens.length === 1 && resolvedTokens[0] === targetChar.text);

    let nextLines = draftSong.lines;
    let addedCount = 1;

    if (changed) {
      addedCount = resolvedTokens.length;
      nextLines = draftSong.lines.map((l, li) => {
        if (li !== lineIdx) return l;
        const curChar = l.chars[charIdx];
        if (!curChar) return l;
        if (resolvedTokens.length === 1) {
          return {
            ...l,
            chars: l.chars.map((c, ci) =>
              ci === charIdx ? { ...c, text: resolvedTokens[0] } : c
            ),
          };
        }
        const splitNodes = buildCharNodesForWindow(
          resolvedTokens,
          curChar.startSec,
          Math.max(curChar.startSec + resolvedTokens.length * 0.08, curChar.endSec)
        ).map((node) => ({
          ...node,
          allowSkip: curChar.allowSkip,
          held: curChar.held,
          skipAlignment: curChar.skipAlignment,
        }));
        const nextChars = [
          ...l.chars.slice(0, charIdx),
          ...splitNodes,
          ...l.chars.slice(charIdx + 1),
        ];
        const nextEndSec = Math.max(l.endSec, nextChars[nextChars.length - 1]?.endSec ?? l.endSec);
        return {
          ...l,
          endSec: nextEndSec,
          chars: nextChars,
        };
      });
      updateDraft((prev) => ({ ...prev, lines: nextLines }), true);
    }

    if (advanceToNext) {
      let nextTarget: { lineIdx: number; charIdx: number; text: string } | null = null;
      const curLineChars = nextLines[lineIdx]?.chars || [];
      const sameLineNextIdx = charIdx + addedCount;
      if (sameLineNextIdx < curLineChars.length) {
        nextTarget = {
          lineIdx,
          charIdx: sameLineNextIdx,
          text: curLineChars[sameLineNextIdx].text,
        };
      } else {
        for (let li = lineIdx + 1; li < nextLines.length; li++) {
          if (nextLines[li].chars.length > 0) {
            nextTarget = {
              lineIdx: li,
              charIdx: 0,
              text: nextLines[li].chars[0].text,
            };
            break;
          }
        }
      }

      if (nextTarget) {
        const targetLineIdx = nextTarget.lineIdx;
        setSelectedLineIdx(targetLineIdx);
        setSelectedCharIdx(nextTarget.charIdx);
        tapCursorRef.current = { lineIdx: targetLineIdx, charIdx: nextTarget.charIdx };
        setBarCharValue(nextTarget.text);
        if (source === 'inline') {
          setEditingCharTarget({ lineIdx: targetLineIdx, charIdx: nextTarget.charIdx });
          setEditingCharValue(nextTarget.text);
          requestAnimationFrame(() => {
            lineRowRefs.current[targetLineIdx]?.scrollIntoView({ block: 'nearest' });
          });
        } else {
          skipNextBarBlurRef.current = false;
          setEditingCharTarget(null);
          requestAnimationFrame(() => {
            lineRowRefs.current[targetLineIdx]?.scrollIntoView({ block: 'nearest' });
            barCharInputRef.current?.focus();
            barCharInputRef.current?.select();
          });
        }
        return;
      }
    }

    setEditingCharTarget(null);
    setBarCharValue(changed ? resolvedTokens[0] : targetChar.text);
    if (advanceToNext && source === 'bar') {
      barCharInputRef.current?.blur();
    }
  };

  const handleDeleteSelectedChar = () => {
    if (!draftSong) return;
    const line = draftSong.lines[selectedLineIdx];
    if (!line || !line.chars[selectedCharIdx]) return;
    if (line.chars.length <= 1) {
      onShowToast('每行至少保留一个字，如需移除整行请删除该行');
      return;
    }
    const nextCharIdx = Math.max(0, Math.min(line.chars.length - 2, selectedCharIdx));
    setEditingCharTarget(null);
    updateDraft(
      (prev) => ({
        ...prev,
        lines: prev.lines.map((l, li) => {
          if (li !== selectedLineIdx) return l;
          const nextChars = l.chars.filter((_, ci) => ci !== selectedCharIdx);
          return {
            ...l,
            startSec: nextChars[0]?.startSec ?? l.startSec,
            endSec: nextChars[nextChars.length - 1]?.endSec ?? l.endSec,
            chars: nextChars,
          };
        }),
      }),
      true
    );
    setSelectedCharIdx(nextCharIdx);
  };

  const handleCommitAppendChar = (lineIdx: number) => {
    const raw = addingCharText.trim();
    setAddingCharLineIdx(null);
    setAddingCharText('');
    if (!draftSong || !raw) return;

    const line = draftSong.lines[lineIdx];
    if (!line) return;

    const tokens = splitLyricTextToTokens(raw);
    const resolvedTokens = tokens.length > 0 ? tokens : [raw];
    const lastChar = line.chars[line.chars.length - 1];
    const startSec =
      Math.round(((lastChar ? lastChar.endSec : line.startSec) + 0.02) * 1000) / 1000;
    const nextLine = draftSong.lines[lineIdx + 1];
    const idealSpan = Math.max(0.28, resolvedTokens.length * 0.28);
    const maxEnd =
      nextLine && nextLine.startSec > startSec + 0.14
        ? nextLine.startSec - 0.02
        : startSec + idealSpan;
    const endSec =
      Math.round(
        Math.max(
          startSec + resolvedTokens.length * 0.08,
          Math.min(startSec + idealSpan, maxEnd)
        ) * 1000
      ) / 1000;
    const appended = buildCharNodesForWindow(resolvedTokens, startSec, endSec);
    const oldLen = line.chars.length;

    updateDraft(
      (prev) => ({
        ...prev,
        durationSec: Math.max(prev.durationSec, Math.ceil(endSec + 2)),
        lines: prev.lines.map((l, li) =>
          li === lineIdx
            ? {
                ...l,
                endSec: Math.max(l.endSec, endSec),
                chars: [...l.chars, ...appended],
              }
            : l
        ),
      }),
      true
    );
    setSelectedLineIdx(lineIdx);
    setSelectedCharIdx(oldLen);
  };

  const handleCommitInsertLine = (insertIdx: number) => {
    const raw = insertLineText.trim();
    setInsertingLineAt(null);
    setInsertLineText('');
    if (!draftSong || !raw) return;

    const tokens = splitLyricTextToTokens(raw);
    const resolvedTokens = tokens.length > 0 ? tokens : [raw];
    const prevLine = insertIdx > 0 ? draftSong.lines[insertIdx - 1] : null;
    const nextLine = insertIdx < draftSong.lines.length ? draftSong.lines[insertIdx] : null;
    const idealDur = Math.max(1.4, Math.min(3.6, resolvedTokens.length * 0.32));

    let startSec = 0.5;
    let endSec = startSec + idealDur;

    if (!prevLine && nextLine) {
      startSec = Math.max(0, Math.round((nextLine.startSec - idealDur - 0.1) * 1000) / 1000);
      endSec =
        nextLine.startSec > startSec + 0.4
          ? Math.round((nextLine.startSec - 0.05) * 1000) / 1000
          : Math.round((startSec + idealDur) * 1000) / 1000;
    } else if (prevLine && nextLine) {
      const gap = nextLine.startSec - prevLine.endSec;
      if (gap >= 0.7) {
        const pad = Math.min(0.2, gap * 0.12);
        startSec = Math.round((prevLine.endSec + pad) * 1000) / 1000;
        endSec = Math.round(
          Math.min(nextLine.startSec - pad * 0.5, startSec + idealDur) * 1000
        ) / 1000;
      } else {
        startSec = Math.round((prevLine.endSec + 0.08) * 1000) / 1000;
        endSec = Math.round((startSec + idealDur) * 1000) / 1000;
      }
    } else if (prevLine) {
      startSec = Math.round((prevLine.endSec + 0.4) * 1000) / 1000;
      endSec = Math.round((startSec + idealDur) * 1000) / 1000;
    }

    const chars = buildCharNodesForWindow(resolvedTokens, startSec, endSec);
    const newLine: LyricLine = {
      id: createId('line'),
      startSec,
      endSec,
      allowSkip: true,
      chars,
    };

    updateDraft(
      (prev) => {
        const clampedIdx = Math.max(0, Math.min(prev.lines.length, insertIdx));
        const nextLines = [
          ...prev.lines.slice(0, clampedIdx),
          newLine,
          ...prev.lines.slice(clampedIdx),
        ];
        return {
          ...prev,
          durationSec: Math.max(prev.durationSec, Math.ceil(endSec + 2)),
          lines: nextLines,
        };
      },
      true
    );
    setSelectedLineIdx(insertIdx);
    setSelectedCharIdx(0);
  };

  const myClientId = syncClient.getClientId();

  const activeAlignTask = useMemo(() => {
    if (!draftSong) return null;
    return (
      tasks.find(
        (t) =>
          t.type === 'align_offline' &&
          t.payload.songId === draftSong.id &&
          (t.status === 'pending' || t.status === 'transferring' || t.status === 'running')
      ) || null
    );
  }, [tasks, draftSong?.id]);

  const alignModelLabel = (presetId: ModelPresetId): string => {
    if (presetId === 'qwen3-aligner-q4') return 'Qwen3';
    if (presetId === 'whisperx-wav2vec2-zh') return 'WhisperX';
    if (presetId === 'wenet-ctc-zh') return 'WeNet CTC';
    if (presetId === 'silero-vad-v5') return 'Silero VAD';
    return '内置引擎';
  };

  const handleOpenAlignPicker = () => {
    if (!draftSong) return;
    if (!draftSong.vocalMediaId) {
      onShowToast('请先上传或绑定原唱（纯人声）音轨用于对齐');
      vocalFileInputRef.current?.click();
      return;
    }
    if (draftSong.lines.length > 0 && draftSong.lines.every((l) => l.skipAlignment)) {
      onShowToast('所有歌词行均已标记为不参与打轴');
      return;
    }
    setLocalPresets(sharedLyricFollowEngine.getAvailableModelPresets());
    setSelectedAlignPreset(sharedLyricFollowEngine.getModelPreferences().presetId);
    setSelectedAlignNode('auto');
    setAlignPickerOpen(true);
  };

  const resolveAutoNode = (presetId: ModelPresetId): string | null => {
    if (presetId !== 'builtin' && localPresets.includes(presetId)) {
      return myClientId;
    }
    const remoteReady = peers
      .filter(
        (p) =>
          p.clientId !== myClientId &&
          (presetId === 'builtin'
            ? true
            : Boolean(p.capabilities?.modelsLoaded?.includes(presetId)))
      )
      .sort((a, b) => (a.capabilities?.activeTasks ?? 0) - (b.capabilities?.activeTasks ?? 0));
    if (remoteReady[0]) return remoteReady[0].clientId;
    if (presetId === 'builtin') return myClientId;
    // Fallback to any peer with any loaded model
    const anyRemoteModel = peers
      .filter((p) => p.clientId !== myClientId && (p.capabilities?.modelsLoaded?.length || 0) > 0)
      .sort((a, b) => (a.capabilities?.activeTasks ?? 0) - (b.capabilities?.activeTasks ?? 0));
    if (anyRemoteModel[0]) return anyRemoteModel[0].clientId;
    if (localPresets.length > 0) return myClientId;
    return null;
  };

  const handleConfirmAlignDispatch = async () => {
    if (!draftSong || !draftSong.vocalMediaId || dispatchingAlign) return;
    setDispatchingAlign(true);
    try {
      const targetPreset = selectedAlignPreset;
      const targetNodeId =
        selectedAlignNode === 'auto' ? resolveAutoNode(targetPreset) : selectedAlignNode;

      if (!targetNodeId) {
        onShowToast('暂无已下载该模型的节点，请先下载模型或切换内置引擎');
        return;
      }

      const isLocal = targetNodeId === myClientId;
      const useLocalDirect = !serverUrl || isLocal;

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

      if (useLocalDirect && !serverUrl) {
        setAlignPickerOpen(false);
        setOfflineStatus({ progress: 5, message: '读取原唱纯人声...' });
        const res = await sharedLyricFollowEngine.runOfflineAlignment(
          blob,
          draftSong,
          (pct, message) => setOfflineStatus({ progress: pct, message })
        );
        updateDraft((prev) => ({ ...prev, lines: res.lines }), true);
        onShowToast(`原唱对齐完成 · ${res.usedModelName}`);
        setOfflineStatus(null);
        return;
      }

      // If local node selected and requested non-builtin model isn't cached, inform user instead of auto-downloading
      if (isLocal && targetPreset !== 'builtin' && !localPresets.includes(targetPreset)) {
        onShowToast('本机未下载该模型，请先下载模型或选择其他节点');
        return;
      }

      const p2pConnected =
        !isLocal && syncClient.getP2pPeerStatus(targetNodeId) === 'connected';

      const created = await syncClient.createTask({
        type: 'align_offline',
        title: `${draftSong.title} · 打轴`,
        assignedNodeId: targetNodeId,
        transport: isLocal ? 'local' : p2pConnected ? 'webrtc' : 'server_relay',
        payload: {
          songId: draftSong.id,
          songTitle: draftSong.title,
          song: draftSong,
          mediaId: draftSong.vocalMediaId,
          fileName: draftSong.vocalMediaName || `${draftSong.title}.audio`,
          modelPresetId: targetPreset,
        },
      });

      setAlignPickerOpen(false);

      if (created && !isLocal) {
        const fileName = draftSong.vocalMediaName || `${draftSong.title}.audio`;
        const mime = blob.type || 'audio/mpeg';
        const sentP2p = await syncClient.sendTaskBlobToPeer(
          targetNodeId,
          created.id,
          fileName,
          mime,
          blob
        );
        if (!sentP2p) {
          syncClient.reportTaskProgress(created.id, {
            transport: 'server_relay',
            stageMessage: '经服务器中继传输...',
          });
          await syncClient.relayTaskBlobToServer(created.id, blob, fileName);
        }
        onShowToast(sentP2p ? '已通过 P2P 派发打轴任务' : '已通过中继派发打轴任务');
      } else if (created) {
        onShowToast('已加入后台打轴队列');
      } else {
        onShowToast('任务派发失败，请检查连接');
      }
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : '原唱对齐失败');
      setOfflineStatus(null);
    } finally {
      setDispatchingAlign(false);
    }
  };

  const handleTogglePlay = () => {
    const next = !playing;
    const audioEl = audioElRef.current;
    if (audioEl && Number.isFinite(audioEl.currentTime)) {
      resetDisplayClock(audioEl.currentTime, next ? -1 : audioEl.currentTime);
    } else {
      resetDisplayClock(telemetry.virtualTimeSec, -1);
    }
    setPlaying(next);
    sharedLyricFollowEngine.setPlaying(next);
  };

  useEffect(() => {
    return sharedLyricFollowEngine.subscribeFollowMicState((info) => {
      setMicTransport(info.transport);
      if (info.target?.ownerClientId && info.target.deviceId) {
        setSelectedMicKey(`${info.target.ownerClientId}::${info.target.deviceId}`);
      }
    });
  }, []);

  const unifiedAudioInputs = (() => {
    const selfId = syncClient.getClientId();
    const list: Array<{
      key: string;
      ownerClientId: string;
      ownerLabel: string;
      deviceId: string;
      label: string;
      isLocal: boolean;
    }> = [];
    const seen = new Set<string>();

    // Local devices first
    for (const m of mics) {
      const key = `${selfId}::${m.deviceId}`;
      seen.add(key);
      list.push({
        key,
        ownerClientId: selfId,
        ownerLabel: '本机',
        deviceId: m.deviceId,
        label: m.label,
        isLocal: true,
      });
    }

    // All online peers' audio inputs (including self snapshot if mics wasn't scanned yet)
    for (const p of peers) {
      const isLocal = p.clientId === selfId;
      const snapDevs = p.deviceSnapshot?.devices || [];
      for (const d of snapDevs) {
        if (d.kind !== 'audioinput') continue;
        const key = `${p.clientId}::${d.deviceId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        list.push({
          key,
          ownerClientId: p.clientId,
          ownerLabel: isLocal ? '本机' : p.label,
          deviceId: d.deviceId,
          label: d.label,
          isLocal,
        });
      }
    }
    list.sort((a, b) => Number(b.isLocal) - Number(a.isLocal));
    return list;
  })();

  const handleSelectUnifiedMic = (key: string) => {
    setSelectedMicKey(key);
    if (!key) {
      sharedLyricFollowEngine.setFollowMicTarget(null);
      return;
    }
    const found = unifiedAudioInputs.find((x) => x.key === key);
    if (found) {
      sharedLyricFollowEngine.setFollowMicTarget({
        ownerClientId: found.ownerClientId,
        ownerLabel: found.ownerLabel,
        deviceId: found.deviceId,
        deviceLabel: found.label,
      });
    } else {
      const idx = key.indexOf('::');
      if (idx > 0) {
        sharedLyricFollowEngine.setFollowMicTarget({
          ownerClientId: key.slice(0, idx),
          deviceId: key.slice(idx + 2),
        });
      }
    }
  };

  const handleToggleFollow = async () => {
    const next = !followEnabled;
    setFollowEnabled(next);
    const chosen = unifiedAudioInputs.find((x) => x.key === selectedMicKey);
    await sharedLyricFollowEngine.setFollowEnabled(
      next,
      chosen
        ? {
            ownerClientId: chosen.ownerClientId,
            ownerLabel: chosen.ownerLabel,
            deviceId: chosen.deviceId,
            deviceLabel: chosen.label,
          }
        : selectedMicKey || ''
    );
  };

  const handleScanMics = async () => {
    const devs = await enumerateVideoAndAudioDevices();
    setMics(devs.audioInputs);
    await syncClient.publishLocalDevices();
    const selfId = syncClient.getClientId();
    if (!selectedMicKey && devs.audioInputs[0]) {
      setSelectedMicKey(`${selfId}::${devs.audioInputs[0].deviceId}`);
    }
  };

  const handleRetryModel = () => {
    void sharedLyricFollowEngine.ensureAndLoadPreset(preferredPreset, serverUrl);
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
    ? findActivePositionAtTime(draftSong.lines, displayTimeSec)
    : { lineIndex: -1, charIndex: -1, charProgress: 0 };

  const currentLine = draftSong?.lines[selectedLineIdx] || null;
  const currentChar = currentLine?.chars[selectedCharIdx] || null;

  useEffect(() => {
    setBarCharValue(currentChar?.text || '');
  }, [currentChar?.id, currentChar?.text]);

  useEffect(() => {
    if (!playing || activePos.lineIndex < 0) return;
    if (Date.now() < userScrollPauseUntilRef.current) return;
    if (lastAutoScrolledLineRef.current === activePos.lineIndex) return;
    lastAutoScrolledLineRef.current = activePos.lineIndex;
    const container = timelineScrollRef.current;
    const row = lineRowRefs.current[activePos.lineIndex];
    if (!container || !row) return;
    const targetTop = Math.max(
      0,
      row.offsetTop - container.clientHeight / 2 + row.offsetHeight / 2
    );
    container.scrollTo({ top: targetTop, behavior: 'smooth' });
  }, [playing, activePos.lineIndex]);

  useEffect(() => {
    if (!playing) {
      lastAutoScrolledLineRef.current = -1;
    }
  }, [playing, draftSong?.id]);

  if (videoExportOpen && draftSong) {
    return (
      <div className="flex-1 flex flex-col min-h-0 overflow-hidden bg-[#F1F5F9] dark:bg-[#111418]">
        <LyricVideoExportPage
          song={draftSong}
          onBack={() => setVideoExportOpen(false)}
          onShowToast={onShowToast}
          onRegisterAssets={onRegisterAssets}
        />
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden bg-[#F8FAFC] dark:bg-[#111418]">
      {auditionUrl && (
        <audio
          ref={audioElRef}
          src={auditionUrl}
          preload="auto"
          className="hidden"
          onSeeked={(e) => {
            resetDisplayClock(e.currentTarget.currentTime, e.currentTarget.currentTime);
          }}
          onPlay={(e) => {
            resetDisplayClock(e.currentTarget.currentTime, -1);
          }}
          onPause={(e) => {
            resetDisplayClock(e.currentTarget.currentTime, e.currentTarget.currentTime);
          }}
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
        ref={inheritLrcFileInputRef}
        type="file"
        accept=".lrc,.txt"
        className="hidden"
        onChange={(e) => {
          void handleImportLrcWithInherit(e.target.files);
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

      {/* Mobile Tab Switcher */}
      <div className="lg:hidden shrink-0 border-b border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#181C22] px-3 py-2 grid grid-cols-4 gap-1.5">
        {(
          [
            { id: 'library', label: '曲库' },
            { id: 'editor', label: '词轴' },
            { id: 'lyrics', label: '歌词' },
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

            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                disabled={songs.length === 0}
                onClick={() => {
                  const nextOpen = !inheritImportOpen;
                  setInheritImportOpen(nextOpen);
                  if (nextOpen) {
                    setPasteOpen(false);
                    setInheritSourceSongId(
                      selectedSongId || songs[0]?.id || ''
                    );
                  }
                }}
                className={`h-7 px-1.5 rounded border text-xs font-medium flex items-center justify-center whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 ${
                  inheritImportOpen
                    ? 'border-[#2563EB] bg-[#EFF6FF] dark:bg-[#1E293B] text-[#2563EB]'
                    : 'border-[#E2E8F0] dark:border-[#2D3542]'
                }`}
              >
                <span>继承LRC</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const nextOpen = !pasteOpen;
                  setPasteOpen(nextOpen);
                  if (nextOpen) setInheritImportOpen(false);
                }}
                className={`h-7 px-1.5 rounded border text-xs font-medium flex items-center justify-center whitespace-nowrap shrink-0 cursor-pointer ${
                  pasteOpen
                    ? 'border-[#2563EB] bg-[#EFF6FF] dark:bg-[#1E293B] text-[#2563EB]'
                    : 'border-[#E2E8F0] dark:border-[#2D3542]'
                }`}
              >
                <span>粘贴文本</span>
              </button>
              <button
                type="button"
                disabled={!draftSong}
                onClick={handleExportLrc}
                className="h-7 px-1.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] disabled:opacity-40 text-xs font-medium flex items-center justify-center whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span>导出LRC</span>
              </button>
            </div>
          </div>

          {inheritImportOpen && songs.length > 0 && (
            <div className="p-3 border-b border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#14181F] space-y-2 shrink-0">
              <div className="space-y-1">
                <span className="text-[11px] font-medium text-[#64748B] dark:text-[#94A3B8]">
                  继承来源
                </span>
                <select
                  value={inheritSourceSongId || selectedSongId || songs[0]?.id || ''}
                  onChange={(e) => setInheritSourceSongId(e.target.value)}
                  className="w-full h-8 px-2 rounded bg-[#FFFFFF] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs"
                >
                  {songs.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title} ({s.lines.length} 行)
                    </option>
                  ))}
                </select>
              </div>
              <label className="flex items-center gap-1.5 text-xs text-[#475569] dark:text-[#CBD5E1] cursor-pointer">
                <input
                  type="checkbox"
                  checked={inheritTrackAndStyle}
                  onChange={(e) => setInheritTrackAndStyle(e.target.checked)}
                  className="accent-[#2563EB]"
                />
                <span>继承音轨</span>
              </label>
              <div className="flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => setInheritImportOpen(false)}
                  className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-xs whitespace-nowrap shrink-0 cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => inheritLrcFileInputRef.current?.click()}
                  className="h-7 px-2.5 rounded bg-[#2563EB] text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                >
                  上传 LRC
                </button>
              </div>
            </div>
          )}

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
              {songs.length > 0 && (
                <select
                  value={pasteInheritSongId}
                  onChange={(e) => setPasteInheritSongId(e.target.value)}
                  className="w-full h-8 px-2 rounded bg-[#FFFFFF] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs"
                >
                  <option value="">不继承字时间</option>
                  {songs.map((s) => (
                    <option key={s.id} value={s.id}>
                      继承自：{s.title} ({s.lines.length} 行)
                    </option>
                  ))}
                </select>
              )}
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
                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDuplicateSong(song);
                        }}
                        title="复制"
                        aria-label="复制"
                        className="w-7 h-7 rounded flex items-center justify-center text-[#64748B] hover:text-[#2563EB] shrink-0 cursor-pointer"
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          deleteLyricSong(song.id, true);
                        }}
                        title="删除"
                        aria-label="删除"
                        className="w-7 h-7 rounded flex items-center justify-center text-[#64748B] hover:text-[#DC2626] shrink-0 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </aside>

        {/* CENTER COLUMN: Dual Audio Tracks (Accompaniment & Vocal) + Character Timeline */}
        <main
          className={`${
            mobileTab === 'editor' || mobileTab === 'lyrics' ? 'flex' : 'hidden lg:flex'
          } flex-col min-h-0 ${
            mobileTab === 'editor' ? 'overflow-y-auto lg:overflow-hidden' : 'overflow-hidden'
          } bg-[#F1F5F9] dark:bg-[#111418]`}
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
              <div
                className={`${
                  mobileTab === 'lyrics' && !currentChar ? 'hidden lg:block' : ''
                } p-3 lg:px-5 bg-[#FFFFFF] dark:bg-[#181C22] border-b border-[#E2E8F0] dark:border-[#2D3542] lg:space-y-2.5 shrink-0`}
              >
                <div
                  className={`${
                    mobileTab === 'editor' ? 'space-y-2.5' : 'hidden lg:block lg:space-y-2.5'
                  }`}
                >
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
                          const initialCursor =
                            findNextParticipatingCursor(draftSong.lines, selectedLineIdx, selectedCharIdx) ||
                            findNextParticipatingCursor(draftSong.lines, 0, 0);
                          if (!initialCursor) {
                            setTapSyncActive(false);
                            onShowToast('所有歌词均标记为不参与打轴');
                            return;
                          }
                          tapCursorRef.current = initialCursor;
                          setSelectedLineIdx(initialCursor.lineIdx);
                          setSelectedCharIdx(initialCursor.charIdx);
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
                      disabled={offlineStatus !== null || activeAlignTask !== null}
                      onClick={handleOpenAlignPicker}
                      className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] disabled:opacity-60 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {activeAlignTask
                        ? `原唱打轴 ${Math.round(activeAlignTask.progress || 0)}%`
                        : offlineStatus !== null
                          ? `原唱打轴 ${offlineStatus.progress}%`
                          : '原唱对齐'}
                    </button>

                    {activeAlignTask && onOpenTasksPage && (
                      <button
                        type="button"
                        onClick={onOpenTasksPage}
                        className="h-8 px-2.5 rounded border border-[#2563EB] text-[#2563EB] bg-[#FFFFFF] dark:bg-[#181C22] text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        查看任务
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        if (playing) {
                          setPlaying(false);
                          sharedLyricFollowEngine.setPlaying(false);
                          audioElRef.current?.pause();
                        }
                        setVideoExportOpen(true);
                      }}
                      className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] hover:border-[#2563EB] text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Video className="w-3.5 h-3.5" />
                      <span>生成视频</span>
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
                      seekAudition(0);
                    }}
                    className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-xs flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>复位</span>
                  </button>

                  <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] w-16 shrink-0">
                    {formatLrcTimestamp(displayTimeSec)}
                  </span>

                  <input
                    type="range"
                    min={0}
                    max={Math.max(10, draftSong.durationSec)}
                    step={0.05}
                    value={Math.min(draftSong.durationSec, displayTimeSec)}
                    onChange={(e) => seekAudition(Number(e.target.value))}
                    className="flex-1 min-w-[90px] accent-[#2563EB]"
                  />

                  <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] w-16 text-right shrink-0">
                    {formatLrcTimestamp(draftSong.durationSec)}
                  </span>
                </div>
                </div>

                {/* Selected Char Micro-Adjust Bar */}
                {currentChar && (
                  <div
                    className={`${
                      mobileTab === 'lyrics' ? 'flex' : 'hidden lg:flex'
                    } lg:pt-2 lg:border-t lg:border-[#E2E8F0] lg:dark:border-[#2D3542] flex-wrap items-center justify-between gap-2 text-xs`}
                  >
                    <div className="flex items-center gap-2 flex-wrap">
                      <input
                        ref={barCharInputRef}
                        type="text"
                        value={barCharValue}
                        onFocus={() => {
                          skipNextBarBlurRef.current = false;
                        }}
                        onChange={(e) => setBarCharValue(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                            e.preventDefault();
                            skipNextBarBlurRef.current = true;
                            handleCommitCharText(selectedLineIdx, selectedCharIdx, barCharValue, true, 'bar');
                          } else if (e.key === 'Escape') {
                            skipNextBarBlurRef.current = true;
                            setBarCharValue(currentChar.text);
                            e.currentTarget.blur();
                          }
                        }}
                        onBlur={() => {
                          if (skipNextBarBlurRef.current) {
                            skipNextBarBlurRef.current = false;
                            return;
                          }
                          if (barCharValue !== currentChar.text) {
                            handleCommitCharText(selectedLineIdx, selectedCharIdx, barCharValue, false, 'bar');
                          }
                        }}
                        aria-label="修改当前字"
                        className="h-7 w-16 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-semibold text-center text-[#0F172A] dark:text-[#F3F4F6] focus:border-[#2563EB] focus:outline-none"
                      />
                      <span className="font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                        {formatLrcTimestamp(currentChar.startSec)} -{' '}
                        {formatLrcTimestamp(currentChar.endSec)}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleNudgeSelectedChar(-0.05)}
                        className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] font-mono-tabular whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        -50ms
                      </button>
                      <button
                        type="button"
                        onClick={() => handleNudgeSelectedChar(0.05)}
                        className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] font-mono-tabular whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        +50ms
                      </button>
                      {currentLine && currentLine.chars.length > 1 && (
                        <button
                          type="button"
                          onClick={handleDeleteSelectedChar}
                          className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-[#64748B] hover:text-[#DC2626] whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          删字
                        </button>
                      )}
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

                      <label className="flex items-center gap-1 cursor-pointer whitespace-nowrap">
                        <input
                          type="checkbox"
                          checked={Boolean(currentChar.skipAlignment)}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            updateDraft(
                              (prev) => ({
                                ...prev,
                                lines: prev.lines.map((l, li) =>
                                  li === selectedLineIdx
                                    ? {
                                        ...l,
                                        chars: l.chars.map((c, ci) =>
                                          ci === selectedCharIdx ? { ...c, skipAlignment: checked } : c
                                        ),
                                      }
                                    : l
                                ),
                              }),
                              true
                            );
                          }}
                          className="accent-[#2563EB]"
                        />
                        <span>不参与打轴</span>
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

              {/* Scrolling Lyric Stage Preview */}
              <div
                className={`${
                  mobileTab === 'editor' ? 'block flex-1 min-h-[180px]' : 'hidden lg:block'
                } lg:flex-none lg:h-44 w-full bg-[#000000] border-b border-[#1E293B] shrink-0 overflow-hidden`}
              >
                <MultiScrollLyricView
                  lines={draftSong.lines}
                  activeLineIndex={activePos.lineIndex}
                  activeCharIndex={activePos.charIndex}
                  activeCharProgress={activePos.charProgress}
                  currentTimeSec={displayTimeSec}
                  colors={STAGE_LYRIC_COLORS}
                  fontSizePx={18}
                  backgroundColor={STAGE_LYRIC_COLORS.bg}
                  padding="10px 16px"
                  rowGapPx={10}
                  onLineClick={(idx, line) => {
                    setSelectedLineIdx(idx);
                    setSelectedCharIdx(0);
                    lastAutoScrolledLineRef.current = -1;
                    userScrollPauseUntilRef.current = 0;
                    seekAudition(line.startSec);
                  }}
                />
              </div>

              {/* Lines + Character Timeline Blocks */}
              <div
                ref={timelineScrollRef}
                onWheel={() => {
                  if (playing) userScrollPauseUntilRef.current = Date.now() + 2500;
                }}
                onTouchMove={() => {
                  if (playing) userScrollPauseUntilRef.current = Date.now() + 2500;
                }}
                className={`${
                  mobileTab === 'lyrics' ? 'block' : 'hidden lg:block'
                } relative flex-1 overflow-y-auto p-3 lg:p-5 space-y-2.5`}
              >
                {draftSong.lines.length > 0 && insertingLineAt === 0 && (
                  <div className="flex items-center gap-2 p-2 rounded-lg border border-[#2563EB] bg-[#FFFFFF] dark:bg-[#181C22]">
                    <input
                      type="text"
                      autoFocus
                      value={insertLineText}
                      onChange={(e) => setInsertLineText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          handleCommitInsertLine(0);
                        } else if (e.key === 'Escape') {
                          setInsertingLineAt(null);
                          setInsertLineText('');
                        }
                      }}
                      placeholder="输入首行歌词..."
                      className="flex-1 min-w-0 h-8 px-2.5 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => handleCommitInsertLine(0)}
                      className="h-8 px-3 rounded bg-[#2563EB] text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      插入
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setInsertingLineAt(null);
                        setInsertLineText('');
                      }}
                      className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-xs whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      取消
                    </button>
                  </div>
                )}

                {draftSong.lines.map((line, lIdx) => {
                  const isLinePlaying = activePos.lineIndex === lIdx;
                  const isLineSelected = selectedLineIdx === lIdx;
                  const isAddingCharHere = addingCharLineIdx === lIdx;
                  const nextInsertIdx = lIdx + 1;
                  const showInsertBetween = nextInsertIdx < draftSong.lines.length;
                  const insertTriggerVisibility = isLineSelected
                    ? 'opacity-100 pointer-events-auto'
                    : 'opacity-0 pointer-events-none [@media(hover:hover)]:group-hover/line:opacity-100 [@media(hover:hover)]:group-hover/line:pointer-events-auto';

                  return (
                    <div key={line.id} className="group/line relative space-y-2">
                      {lIdx === 0 && insertingLineAt !== 0 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setInsertingLineAt(0);
                            setInsertLineText('');
                          }}
                          className={`absolute -top-3 left-1/2 -translate-x-1/2 z-20 h-6 px-2.5 rounded border border-[#CBD5E1] dark:border-[#334155] bg-[#FFFFFF] dark:bg-[#181C22] text-[11px] font-medium text-[#475569] dark:text-[#CBD5E1] hover:border-[#2563EB] hover:text-[#2563EB] shadow-sm flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer transition-opacity ${insertTriggerVisibility}`}
                        >
                          <Plus className="w-3 h-3" />
                          <span>插入行</span>
                        </button>
                      )}

                      <div
                        ref={(el) => {
                          lineRowRefs.current[lIdx] = el;
                        }}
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
                        } ${line.skipAlignment ? 'border-dashed opacity-75' : ''}`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                seekAudition(line.startSec);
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

                          <div className="flex items-center gap-2">
                            <label
                              onClick={(e) => e.stopPropagation()}
                              className="flex items-center gap-1 text-xs text-[#64748B] dark:text-[#94A3B8] cursor-pointer whitespace-nowrap"
                            >
                              <input
                                type="checkbox"
                                checked={Boolean(line.skipAlignment)}
                                onChange={(e) => {
                                  const checked = e.target.checked;
                                  updateDraft(
                                    (prev) => ({
                                      ...prev,
                                      lines: prev.lines.map((it, i) =>
                                        i === lIdx ? { ...it, skipAlignment: checked } : it
                                      ),
                                    }),
                                    true
                                  );
                                }}
                                className="accent-[#2563EB]"
                              />
                              <span>不参与打轴</span>
                            </label>

                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setEditingCharTarget(null);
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
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {line.chars.map((ch, cIdx) => {
                            const isCharPlaying =
                              isLinePlaying && activePos.charIndex === cIdx;
                            const isCharPast =
                              isLinePlaying && activePos.charIndex > cIdx;
                            const isCharSelected =
                              isLineSelected && selectedCharIdx === cIdx;
                            const isCharEditing =
                              editingCharTarget?.lineIdx === lIdx &&
                              editingCharTarget?.charIdx === cIdx;
                            const isCharSkipped = Boolean(ch.skipAlignment || line.skipAlignment);
                            const fillPct = isCharPlaying
                              ? Math.max(
                                  0,
                                  Math.min(100, Math.round(activePos.charProgress * 1000) / 10)
                                )
                              : isCharPast
                                ? 100
                                : 0;
                            return (
                              <div
                                key={ch.id}
                                role="button"
                                tabIndex={isCharEditing ? -1 : 0}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (isCharEditing) return;
                                  setSelectedLineIdx(lIdx);
                                  setSelectedCharIdx(cIdx);
                                  tapCursorRef.current = { lineIdx: lIdx, charIdx: cIdx };
                                  if (e.detail <= 1) {
                                    setEditingCharTarget({ lineIdx: lIdx, charIdx: cIdx });
                                    setEditingCharValue(ch.text);
                                  }
                                }}
                                onKeyDown={(e) => {
                                  if (isCharEditing) return;
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    setSelectedLineIdx(lIdx);
                                    setSelectedCharIdx(cIdx);
                                    setEditingCharTarget({ lineIdx: lIdx, charIdx: cIdx });
                                    setEditingCharValue(ch.text);
                                  }
                                }}
                                onDoubleClick={(e) => {
                                  e.stopPropagation();
                                  if (isCharEditing) return;
                                  setEditingCharTarget(null);
                                  seekAudition(ch.startSec);
                                }}
                                onContextMenu={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  updateDraft(
                                    (prev) => ({
                                      ...prev,
                                      lines: prev.lines.map((l, li) =>
                                        li === lIdx
                                          ? {
                                              ...l,
                                              chars: l.chars.map((c, ci) =>
                                                ci === cIdx
                                                  ? { ...c, skipAlignment: !c.skipAlignment }
                                                  : c
                                              ),
                                            }
                                          : l
                                      ),
                                    }),
                                    true
                                  );
                                }}
                                className={`relative overflow-hidden px-2 py-1 rounded border text-left transition-colors select-none cursor-pointer ${
                                  isCharPlaying
                                    ? 'bg-[#EFF6FF] dark:bg-[#1E293B] border-[#2563EB] text-[#0F172A] dark:text-[#F3F4F6]'
                                    : isCharPast
                                      ? 'bg-[#DBEAFE] dark:bg-[#1E3A8A]/40 border-[#93C5FD] dark:border-[#1D4ED8] text-[#0F172A] dark:text-[#F3F4F6]'
                                      : isCharSelected
                                        ? 'bg-[#EFF6FF] dark:bg-[#1E293B] border-[#2563EB] text-[#0F172A] dark:text-[#F3F4F6]'
                                        : 'bg-[#F8FAFC] dark:bg-[#111418] border-[#E2E8F0] dark:border-[#2D3542] text-[#0F172A] dark:text-[#F3F4F6]'
                                } ${isCharSkipped ? 'border-dashed opacity-60' : ''}`}
                              >
                                {isCharPlaying && fillPct > 0 && (
                                  <span
                                    aria-hidden="true"
                                    className="absolute inset-0 bg-[#2563EB] pointer-events-none origin-left"
                                    style={{
                                      transform: `scaleX(${Math.max(0, Math.min(1, fillPct / 100))})`,
                                      willChange: 'transform',
                                    }}
                                  />
                                )}
                                <div className="relative z-10">
                                  {isCharEditing ? (
                                    <input
                                      type="text"
                                      autoFocus
                                      value={editingCharValue}
                                      onFocus={(e) => {
                                        skipNextInlineBlurRef.current = false;
                                        e.currentTarget.select();
                                      }}
                                      onClick={(e) => e.stopPropagation()}
                                      onDoubleClick={(e) => e.stopPropagation()}
                                      onChange={(e) => setEditingCharValue(e.target.value)}
                                      onKeyDown={(e) => {
                                        e.stopPropagation();
                                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                                          e.preventDefault();
                                          skipNextInlineBlurRef.current = true;
                                          handleCommitCharText(lIdx, cIdx, editingCharValue, true, 'inline');
                                        } else if (e.key === 'Escape') {
                                          e.preventDefault();
                                          skipNextInlineBlurRef.current = true;
                                          setEditingCharTarget(null);
                                        }
                                      }}
                                      onBlur={() => {
                                        if (skipNextInlineBlurRef.current) {
                                          skipNextInlineBlurRef.current = false;
                                          return;
                                        }
                                        handleCommitCharText(lIdx, cIdx, editingCharValue, false, 'inline');
                                      }}
                                      style={{
                                        width: `${Math.max(2, Math.min(10, editingCharValue.length + 1))}ch`,
                                      }}
                                      className="h-5 px-1 rounded bg-[#FFFFFF] dark:bg-[#0F172A] border border-[#2563EB] text-sm font-semibold leading-tight text-[#0F172A] dark:text-[#F3F4F6] focus:outline-none"
                                    />
                                  ) : (
                                    <div
                                      className={`text-sm font-semibold leading-tight ${
                                        isCharSkipped
                                          ? 'line-through text-[#94A3B8] dark:text-[#64748B]'
                                          : isCharPlaying && fillPct >= 55
                                            ? 'text-white'
                                            : ''
                                      }`}
                                    >
                                      {ch.text}
                                    </div>
                                  )}
                                  <div
                                    onDoubleClick={(e) => {
                                      e.stopPropagation();
                                      setEditingCharTarget(null);
                                      seekAudition(ch.startSec);
                                    }}
                                    className={`text-[10px] font-mono-tabular ${
                                      isCharPlaying && fillPct >= 55 && !isCharEditing
                                        ? 'text-white/90'
                                        : 'text-[#64748B] dark:text-[#94A3B8]'
                                    }`}
                                  >
                                    {formatLrcTimestamp(ch.startSec)}
                                  </div>
                                </div>
                              </div>
                            );
                          })}

                          {isAddingCharHere ? (
                            <div
                              onClick={(e) => e.stopPropagation()}
                              className="flex items-center gap-1"
                            >
                              <input
                                type="text"
                                autoFocus
                                value={addingCharText}
                                onChange={(e) => setAddingCharText(e.target.value)}
                                onKeyDown={(e) => {
                                  e.stopPropagation();
                                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                                    e.preventDefault();
                                    handleCommitAppendChar(lIdx);
                                  } else if (e.key === 'Escape') {
                                    e.preventDefault();
                                    setAddingCharLineIdx(null);
                                    setAddingCharText('');
                                  }
                                }}
                                onBlur={() => handleCommitAppendChar(lIdx)}
                                placeholder="新字"
                                className="h-9 w-20 px-2 rounded bg-[#FFFFFF] dark:bg-[#111418] border border-[#2563EB] text-xs focus:outline-none"
                              />
                              <button
                                type="button"
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => handleCommitAppendChar(lIdx)}
                                className="h-9 px-2.5 rounded bg-[#2563EB] text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                              >
                                添加
                              </button>
                              <button
                                type="button"
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => {
                                  setAddingCharLineIdx(null);
                                  setAddingCharText('');
                                }}
                                className="h-9 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-xs whitespace-nowrap shrink-0 cursor-pointer"
                              >
                                取消
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setEditingCharTarget(null);
                                setAddingCharLineIdx(lIdx);
                                setAddingCharText('');
                              }}
                              className="h-[42px] px-2.5 rounded border border-dashed border-[#CBD5E1] dark:border-[#334155] text-xs text-[#64748B] dark:text-[#94A3B8] hover:border-[#2563EB] hover:text-[#2563EB] flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              <Plus className="w-3.5 h-3.5" />
                              <span>加字</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {showInsertBetween && (
                        insertingLineAt === nextInsertIdx ? (
                          <div className="flex items-center gap-2 p-2 rounded-lg border border-[#2563EB] bg-[#FFFFFF] dark:bg-[#181C22]">
                            <input
                              type="text"
                              autoFocus
                              value={insertLineText}
                              onChange={(e) => setInsertLineText(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                                  e.preventDefault();
                                  handleCommitInsertLine(nextInsertIdx);
                                } else if (e.key === 'Escape') {
                                  setInsertingLineAt(null);
                                  setInsertLineText('');
                                }
                              }}
                              placeholder="输入插入的歌词..."
                              className="flex-1 min-w-0 h-8 px-2.5 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs"
                            />
                            <button
                              type="button"
                              onClick={() => handleCommitInsertLine(nextInsertIdx)}
                              className="h-8 px-3 rounded bg-[#2563EB] text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              插入
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setInsertingLineAt(null);
                                setInsertLineText('');
                              }}
                              className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-xs whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setInsertingLineAt(nextInsertIdx);
                              setInsertLineText('');
                            }}
                            className={`absolute -bottom-3 left-1/2 -translate-x-1/2 z-20 h-6 px-2.5 rounded border border-[#CBD5E1] dark:border-[#334155] bg-[#FFFFFF] dark:bg-[#181C22] text-[11px] font-medium text-[#475569] dark:text-[#CBD5E1] hover:border-[#2563EB] hover:text-[#2563EB] shadow-sm flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer transition-opacity ${insertTriggerVisibility}`}
                          >
                            <Plus className="w-3 h-3" />
                            <span>插入行</span>
                          </button>
                        )
                      )}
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
                value={selectedMicKey}
                onChange={(e) => handleSelectUnifiedMic(e.target.value)}
                className="flex-1 h-8 px-2 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs min-w-0"
              >
                <option value="">本机默认麦克风</option>
                {selectedMicKey &&
                  !unifiedAudioInputs.some((m) => m.key === selectedMicKey) && (
                    <option value={selectedMicKey}>
                      {sharedLyricFollowEngine.getFollowMicTarget()?.deviceLabel || '已选远程麦克风'}
                    </option>
                  )}
                {unifiedAudioInputs.map((m) => (
                  <option key={m.key} value={m.key}>
                    {`${m.ownerLabel} · ${m.label}`}
                  </option>
                ))}
              </select>
              {followEnabled && micTransport !== 'idle' && (
                <span className="text-[11px] font-mono-tabular text-[#64748B] dark:text-[#94A3B8] whitespace-nowrap shrink-0">
                  {micTransport === 'webrtc'
                    ? '直连'
                    : micTransport === 'server_relay'
                      ? '中继'
                      : micTransport === 'local'
                        ? '本机'
                        : micTransport === 'error'
                          ? '异常'
                          : '连接中'}
                </span>
              )}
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

          {/* 3. Alignment Model Summary & Modal Trigger */}
          <div className="p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
                对齐模型
              </h3>
              <button
                type="button"
                onClick={() => onOpenModelManager?.('presets')}
                className="text-xs font-medium text-[#2563EB] hover:underline whitespace-nowrap cursor-pointer"
              >
                管理模型
              </button>
            </div>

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
                  <div className="flex items-center justify-between gap-2 text-[11px] font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                    <span className="truncate">{modelStatus.message}</span>
                    {formatSpeed(modelStatus.speedBps) && (
                      <span className="shrink-0">{formatSpeed(modelStatus.speedBps)}</span>
                    )}
                  </div>
                </>
              )}

              {modelStatus.stage === 'error' && (
                <div className="flex items-center justify-between gap-2 text-[11px] text-[#DC2626]">
                  <span className="truncate">{modelStatus.message}</span>
                  <button
                    type="button"
                    onClick={handleRetryModel}
                    className="px-2 py-0.5 rounded border border-[#DC2626] text-[#DC2626] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    重试
                  </button>
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => onOpenModelManager?.('presets')}
                className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#111418] hover:border-[#2563EB] text-xs font-medium whitespace-nowrap cursor-pointer"
              >
                切换模型
              </button>
              <button
                type="button"
                onClick={() => onOpenModelManager?.('upload')}
                className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#111418] hover:border-[#2563EB] text-xs font-medium flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>上传模型</span>
              </button>
            </div>
          </div>
        </aside>
      </div>

      {/* Node Selection Sheet / Modal for Distributed Offline Alignment */}
      {alignPickerOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 sm:p-4"
          onClick={() => setAlignPickerOpen(false)}
        >
          <div
            className="w-full sm:max-w-md bg-[#FFFFFF] dark:bg-[#181C22] border-t sm:border border-[#E2E8F0] dark:border-[#2D3542] rounded-t-xl sm:rounded-md overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#0F172A] dark:text-[#F3F4F6]">
                原唱对齐
              </h3>
              <button
                type="button"
                onClick={() => setAlignPickerOpen(false)}
                className="text-xs text-[#64748B] hover:text-[#0F172A] dark:hover:text-[#F3F4F6] whitespace-nowrap cursor-pointer"
              >
                关闭
              </button>
            </div>

            <div className="p-4 space-y-4 max-h-[70vh] overflow-y-auto">
              {/* Model Selection */}
              <div className="space-y-1.5">
                <div className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8]">
                  对齐模型
                </div>
                <select
                  value={selectedAlignPreset}
                  onChange={(e) => setSelectedAlignPreset(e.target.value as ModelPresetId)}
                  className="w-full h-9 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#111418] text-xs text-[#0F172A] dark:text-[#F3F4F6]"
                >
                  <option value="qwen3-aligner-q4">Qwen3-ForcedAligner-0.6B</option>
                  <option value="whisperx-wav2vec2-zh">WhisperX + Wav2Vec2 中文</option>
                  <option value="wenet-ctc-zh">WeNet CTC 中文</option>
                  <option value="builtin">内置包络引擎</option>
                </select>
              </div>

              {/* Execution Node List */}
              <div className="space-y-1.5">
                <div className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8]">
                  执行节点
                </div>
                <div className="space-y-1.5">
                  <button
                    type="button"
                    onClick={() => setSelectedAlignNode('auto')}
                    className={`w-full px-3 py-2.5 rounded border text-left text-xs flex items-center justify-between gap-2 cursor-pointer ${
                      selectedAlignNode === 'auto'
                        ? 'border-[#2563EB] bg-[#EFF6FF] dark:bg-[#2563EB]/15 text-[#0F172A] dark:text-[#F3F4F6]'
                        : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#111418] text-[#0F172A] dark:text-[#F3F4F6]'
                    }`}
                  >
                    <span className="font-medium whitespace-nowrap">自动匹配</span>
                    <span className="text-[#64748B] dark:text-[#94A3B8] truncate">
                      {resolveAutoNode(selectedAlignPreset) === myClientId
                        ? '本机'
                        : resolveAutoNode(selectedAlignPreset)
                          ? peers.find((p) => p.clientId === resolveAutoNode(selectedAlignPreset))
                              ?.capabilities?.label || '在线节点'
                          : '无就绪节点'}
                    </span>
                  </button>

                  {/* Local Node */}
                  <button
                    type="button"
                    onClick={() => setSelectedAlignNode(myClientId)}
                    className={`w-full px-3 py-2.5 rounded border text-left text-xs flex items-center justify-between gap-2 cursor-pointer ${
                      selectedAlignNode === myClientId
                        ? 'border-[#2563EB] bg-[#EFF6FF] dark:bg-[#2563EB]/15 text-[#0F172A] dark:text-[#F3F4F6]'
                        : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#111418] text-[#0F172A] dark:text-[#F3F4F6]'
                    }`}
                  >
                    <span className="font-medium whitespace-nowrap">本机运行</span>
                    <span
                      className={`shrink-0 ${
                        selectedAlignPreset === 'builtin' ||
                        localPresets.includes(selectedAlignPreset)
                          ? 'text-[#16A34A]'
                          : 'text-[#64748B] dark:text-[#94A3B8]'
                      }`}
                    >
                      {selectedAlignPreset === 'builtin' ||
                      localPresets.includes(selectedAlignPreset)
                        ? '已就绪'
                        : '未下载'}
                    </span>
                  </button>

                  {/* Remote Online Peers */}
                  {peers
                    .filter((p) => p.clientId !== myClientId)
                    .map((peer) => {
                      const hasTargetModel =
                        selectedAlignPreset === 'builtin' ||
                        Boolean(peer.capabilities?.modelsLoaded?.includes(selectedAlignPreset));
                      const p2pReady = syncClient.getP2pPeerStatus(peer.clientId) === 'connected';
                      const activeCount = peer.capabilities?.activeTasks ?? 0;
                      const label =
                        peer.capabilities?.label ||
                        peer.label ||
                        (peer.mode === 'screen' ? '大屏' : peer.mode === 'remote' ? '遥控' : '导播');

                      return (
                        <button
                          key={peer.clientId}
                          type="button"
                          onClick={() => setSelectedAlignNode(peer.clientId)}
                          className={`w-full px-3 py-2.5 rounded border text-left text-xs flex items-center justify-between gap-2 cursor-pointer ${
                            selectedAlignNode === peer.clientId
                              ? 'border-[#2563EB] bg-[#EFF6FF] dark:bg-[#2563EB]/15 text-[#0F172A] dark:text-[#F3F4F6]'
                              : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#111418] text-[#0F172A] dark:text-[#F3F4F6]'
                          }`}
                        >
                          <span className="font-medium truncate">
                            {label} · {p2pReady ? 'P2P' : '中继'}
                          </span>
                          <span className="font-mono-tabular shrink-0 text-[#64748B] dark:text-[#94A3B8]">
                            <span className={hasTargetModel ? 'text-[#16A34A]' : ''}>
                              {hasTargetModel
                                ? alignModelLabel(selectedAlignPreset)
                                : peer.capabilities?.modelsLoaded?.length
                                  ? '其他模型'
                                  : '内置'}
                            </span>
                            {activeCount > 0 ? ` · ${activeCount}任务` : ''}
                          </span>
                        </button>
                      );
                    })}
                </div>
              </div>

              {selectedAlignPreset !== 'builtin' && !localPresets.includes(selectedAlignPreset) && (
                <div className="flex items-center justify-between gap-2 pt-1">
                  <span className="text-xs text-[#64748B] dark:text-[#94A3B8] truncate">
                    本机未下载 {alignModelLabel(selectedAlignPreset)}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setAlignPickerOpen(false);
                      onOpenModelManager?.('presets');
                    }}
                    className="h-7 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer hover:border-[#2563EB]"
                  >
                    下载模型
                  </button>
                </div>
              )}
            </div>

            <div className="px-4 py-3 border-t border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setAlignPickerOpen(false)}
                className="h-8 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-xs font-medium whitespace-nowrap cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={dispatchingAlign}
                onClick={() => void handleConfirmAlignDispatch()}
                className="h-8 px-4 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white text-xs font-medium whitespace-nowrap cursor-pointer"
              >
                {dispatchingAlign ? '派发中' : '开始对齐'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
