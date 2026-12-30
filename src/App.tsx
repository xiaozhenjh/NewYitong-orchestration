import { useEffect, useRef, useState } from 'react';
import {
  AppMode,
  DEFAULT_LIVE_CONTROL_STATE,
  DEFAULT_STANDBY_CONFIG,
  DistributedTask,
  GlobalDefaults,
  InputSource,
  LiveControlState,
  LyricSong,
  MediaAsset,
  PeerInfo,
  ProgramItem,
  ProgramLayer,
  Project,
  ProjectSnapshotTag,
  ProgramType,
  RecordingSession,
  ScreenRuntimeReport,
  StandbyConfig,
  TransitionType,
  createAccompanimentLayerIfNeeded,
  createId,
  createLayerFromAsset,
  createLayerFromInputSource,
  getLyricSongDurationSec,
  getProgramLayers,
  hasTimedCueDriver,
  syncCueItemWithLayers,
  syncProjectsWithLyricSongs,
} from './types/program';
import {
  ThemeMode,
  cloneProject,
  createBlankProject,
  loadLastActiveProjectId,
  loadProjects,
  loadTheme,
  saveLastActiveProjectId,
  saveProjects,
  saveTheme,
} from './services/projectStore';
import {
  ingestFileToAsset,
  loadMediaLibrary,
  saveMediaLibrary,
  syncSongToMediaAsset,
} from './services/mediaLibraryStore';
import {
  loadSavedServerUrl,
  normalizeServerUrl,
  resolveStartupParams,
  saveServerUrl,
} from './services/startupConfig';
import { detectOsEnvironment, getOsConfig } from './services/osBridge';
import {
  ConnectionStatus,
  deleteMediaFromServer,
  syncClient,
} from './services/syncClient';
import { BluetoothLinkState } from './services/bluetoothTransport';
import {
  setInputSources,
  subscribeInputSources,
} from './services/inputSourceStore';
import { RibbonBar } from './components/RibbonBar';
import { ProjectsPage } from './components/ProjectsPage';
import { StudioHandle, StudioPage } from './components/StudioPage';
import { ImportPage } from './components/ImportPage';
import { RehearsalPage } from './components/RehearsalPage';
import { DefaultsPage } from './components/DefaultsPage';
import { LiveControlPage } from './components/LiveControlPage';
import { ScreenPage } from './components/ScreenPage';
import { RemoteControlPage } from './components/RemoteControlPage';
import { ConnectionModal } from './components/ConnectionModal';
import { StandbyConfigModal } from './components/StandbyConfigModal';
import { ServerUpdateModal } from './components/ServerUpdateModal';
import { Modal } from './components/Modal';
import { NewProjectModal } from './components/NewProjectModal';
import { BatchEditModal } from './components/BatchEditModal';
import { MediaLibraryModal } from './components/MediaLibraryModal';
import { AssetPickerDrawer } from './components/AssetPickerDrawer';
import { InputSourcePanel } from './components/InputSourcePanel';
import { LyricTimelinePage } from './components/LyricTimelinePage';
import { TaskQueuePage } from './components/TaskQueuePage';
import { TerminalDevicesPage } from './components/TerminalDevicesPage';
import { ModelManagerModal, ModelManagerTab } from './components/ModelManagerModal';
import { distributedTaskWorker } from './services/distributedTaskWorker';
import { distributedMediaRouter } from './services/distributedMediaRouter';
import { requestLocalMediaPermissions } from './services/deviceRegistry';
import { getMediaRecord } from './services/mediaStore';
import { invalidateHtmlPreloadCache } from './services/htmlBundleHelper';
import { warmProjectsMediaInBackground } from './services/screenCacheManager';
import { ShowPackageSheet } from './components/ShowPackageSheet';
import { RecordingsPage } from './components/RecordingsPage';
import { RecordingConsentOverlay } from './components/RecordingConsentOverlay';
import type { ShowImportResult } from './services/showPackage';
import {
  applyIncomingLyricSnapshot,
  deleteLyricSong,
  loadLyricSongs,
  setLyricSongs,
  subscribeLyricSongs,
  upsertLyricSong,
} from './services/lyricStore';

function resolveProgramTypeForAsset(asset: MediaAsset): ProgramType {
  return asset.type === 'image' ? 'image' : 'video';
}

function isTimedInputSource(source: InputSource): boolean {
  if (source.type === 'video' || source.type === 'audio' || source.type === 'lyric') {
    return true;
  }
  if (source.type === 'asset') {
    return !source.mimeType?.startsWith('image/');
  }
  return false;
}

const STANDBY_STORAGE_KEY = 'xinyitong_standby_v1';

function loadSavedStandby(): StandbyConfig {
  try {
    const raw = localStorage.getItem(STANDBY_STORAGE_KEY);
    if (!raw) return DEFAULT_STANDBY_CONFIG;
    return { ...DEFAULT_STANDBY_CONFIG, ...(JSON.parse(raw) as Partial<StandbyConfig>) };
  } catch {
    return DEFAULT_STANDBY_CONFIG;
  }
}

const MAX_UNDO_STEPS = 20;

export default function App() {
  const [theme, setTheme] = useState<ThemeMode>(() => loadTheme());
  const [projects, setProjects] = useState<Project[]>(() => loadProjects());
  const [mediaAssets, setMediaAssets] = useState<MediaAsset[]>(() => loadMediaLibrary());
  const [inputSources, setInputSourcesState] = useState<InputSource[]>([]);

  const [activeProjectId, setActiveProjectId] = useState<string | null>(() => {
    const loaded = loadProjects();
    if (loaded.length === 0) return null;
    const lastId = loadLastActiveProjectId();
    return loaded.some((p) => p.id === lastId) ? lastId : null;
  });

  // Dual-Mode (Director vs Big Screen) & Sync State
  const [appMode, setAppMode] = useState<AppMode>('director');
  const [serverUrl, setServerUrl] = useState<string>(() => loadSavedServerUrl());
  const [startupResolved, setStartupResolved] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('disconnected');
  const [rttMs, setRttMs] = useState<number | null>(null);
  const [p2pReady, setP2pReady] = useState(false);
  const [rtcPeerCount, setRtcPeerCount] = useState(0);
  const [bluetoothState, setBluetoothState] = useState<BluetoothLinkState>(() =>
    syncClient.getBluetoothState()
  );
  const [peers, setPeers] = useState<PeerInfo[]>([]);
  const [tasks, setTasks] = useState<DistributedTask[]>([]);
  const [recordings, setRecordings] = useState<RecordingSession[]>([]);
  const [standbyConfig, setStandbyConfig] = useState<StandbyConfig>(() => loadSavedStandby());
  const [liveState, setLiveState] = useState<LiveControlState>(DEFAULT_LIVE_CONTROL_STATE);
  const [screenReport, setScreenReport] = useState<ScreenRuntimeReport | null>(null);
  const [mediaRefreshKey, setMediaRefreshKey] = useState(0);
  const [burstNotice, setBurstNotice] = useState<string | null>(null);

  // Start on Projects screen when no project is active
  const [viewMode, setViewMode] = useState<
    'projects' | 'studio' | 'lyrics' | 'tasks' | 'devices' | 'recordings' | 'rehearsal' | 'live'
  >('projects');
  const [recordingsReturnView, setRecordingsReturnView] = useState<
    'projects' | 'studio' | 'live'
  >('studio');
  const [rehearsalStartIndex, setRehearsalStartIndex] = useState(0);

  // Studio selection & multi-select state
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [multiSelectMode, setMultiSelectMode] = useState(false);
  const [checkedIds, setCheckedIds] = useState<string[]>([]);

  // Desktop Modals
  const [newProjectModalOpen, setNewProjectModalOpen] = useState(false);
  const [manageProjectsModalOpen, setManageProjectsModalOpen] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importInsertIndex, setImportInsertIndex] = useState<number | null>(null);
  const [defaultsModalOpen, setDefaultsModalOpen] = useState(false);
  const [batchModalOpen, setBatchModalOpen] = useState(false);
  const [mediaLibraryOpen, setMediaLibraryOpen] = useState(false);
  const [inputSourcePanelOpen, setInputSourcePanelOpen] = useState(false);
  const [assetPickerOpen, setAssetPickerOpen] = useState(false);
  const [assetPickerMode, setAssetPickerMode] = useState<'add_layers' | 'create_cue'>('add_layers');
  const [assetPickerInsertIndex, setAssetPickerInsertIndex] = useState<number | undefined>(undefined);
  const [connectionModalOpen, setConnectionModalOpen] = useState(false);
  const [standbyModalOpen, setStandbyModalOpen] = useState(false);
  const [serverUpdateModalOpen, setServerUpdateModalOpen] = useState(false);
  const [modelManagerOpen, setModelManagerOpen] = useState(false);
  const [modelManagerTab, setModelManagerTab] = useState<ModelManagerTab>('presets');
  const [showPackageSheet, setShowPackageSheet] = useState<{
    open: boolean;
    mode: 'export' | 'import';
    project: Project | null;
    file: File | null;
  }>({
    open: false,
    mode: 'export',
    project: null,
    file: null,
  });

  // 20-step undo / redo stacks
  const [undoStack, setUndoStack] = useState<ProgramItem[][]>([]);
  const [redoStack, setRedoStack] = useState<ProgramItem[][]>([]);

  // Subtle transient notification toast
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const studioRef = useRef<StudioHandle>(null);
  const configFileInputRef = useRef<HTMLInputElement>(null);
  const projectsRef = useRef(projects);
  projectsRef.current = projects;
  const mediaAssetsRef = useRef(mediaAssets);
  mediaAssetsRef.current = mediaAssets;
  const inputSourcesRef = useRef(inputSources);
  inputSourcesRef.current = inputSources;
  const appModeRef = useRef(appMode);
  appModeRef.current = appMode;
  const serverUrlRef = useRef(serverUrl);
  serverUrlRef.current = serverUrl;

  const activeProject = projects.find((p) => p.id === activeProjectId) || null;

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    saveTheme(theme);
  }, [theme]);

  useEffect(() => {
    saveProjects(projects);
  }, [projects]);

  useEffect(() => {
    saveMediaLibrary(mediaAssets);
  }, [mediaAssets]);

  useEffect(() => {
    return subscribeInputSources((sources) => {
      setInputSourcesState(sources);
    });
  }, []);

  useEffect(() => {
    return subscribeLyricSongs((songs) => {
      setMediaAssets((prev) => {
        const nonSongs = prev.filter((a) => a.type !== 'song');
        const songAssets = songs.map((s) => syncSongToMediaAsset(s));
        return [...nonSongs, ...songAssets];
      });
      setProjects((prev) => {
        const synced = syncProjectsWithLyricSongs(prev, songs);
        if (synced !== prev && appModeRef.current === 'director') {
          syncClient.pushProjects(synced);
        }
        return synced;
      });
    });
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STANDBY_STORAGE_KEY, JSON.stringify(standbyConfig));
    } catch {
      // Ignore storage errors
    }
  }, [standbyConfig]);

  useEffect(() => {
    saveLastActiveProjectId(activeProjectId);
  }, [activeProjectId]);

  // Resolve URL & Tauri Desktop CLI launch parameters
  useEffect(() => {
    let active = true;
    resolveStartupParams().then(async (params) => {
      if (!active) return;
      if (params.explicitMode) {
        setAppMode(params.mode);
      }
      let targetServerUrl = params.serverUrl;
      if (!targetServerUrl) {
        const inOs = await detectOsEnvironment();
        if (inOs) {
          const conf = getOsConfig();
          if (conf?.server_url) {
            targetServerUrl = normalizeServerUrl(conf.server_url);
          }
        }
      } else {
        void detectOsEnvironment();
      }
      if (targetServerUrl) {
        setServerUrl(targetServerUrl);
        saveServerUrl(targetServerUrl);
      }
      if (params.projectId) {
        setActiveProjectId(params.projectId);
        if (params.mode === 'screen') {
          setLiveState((prev) => ({ ...prev, projectId: params.projectId }));
        }
      }
      setStartupResolved(true);
    });
    return () => {
      active = false;
    };
  }, []);

  // Wire WebSocket + WebRTC sync client
  useEffect(() => {
    syncClient.setCallbacks({
      onStatusChange: (status, rtt, p2p) => {
        setConnectionStatus(status);
        setRttMs(rtt);
        setP2pReady(p2p);
        setRtcPeerCount(syncClient.getRtcPeerCount());
      },
      onInitState: (payload) => {
        setPeers(payload.peers);
        if (payload.standbyConfig) {
          setStandbyConfig(payload.standbyConfig);
        }
        if (payload.liveState) {
          setLiveState(payload.liveState);
        }
        if (payload.lastScreenReport) {
          setScreenReport(payload.lastScreenReport);
        }
        // Reconcile projects & assets
        if (payload.projects.length > 0) {
          const songsToSync = payload.lyrics && payload.lyrics.length > 0 ? payload.lyrics : loadLyricSongs();
          setProjects(syncProjectsWithLyricSongs(payload.projects, songsToSync));
          if (appModeRef.current === 'remote') {
            setActiveProjectId((curr) =>
              curr && payload.projects.some((p) => p.id === curr)
                ? curr
                : payload.liveState?.projectId || payload.projects[0].id
            );
          }
        } else if (appModeRef.current === 'director' && projectsRef.current.length > 0) {
          syncClient.pushProjects(projectsRef.current);
        }

        if (payload.assets.length > 0) {
          setMediaAssets(payload.assets);
        } else if (appModeRef.current === 'director' && mediaAssetsRef.current.length > 0) {
          syncClient.pushAssets(mediaAssetsRef.current);
          mediaAssetsRef.current.forEach((a) => {
            void syncClient.syncMediaAssetToServerAndPeers(a);
          });
        }

        if (payload.inputs && payload.inputs.length > 0) {
          setInputSources(payload.inputs, false);
        } else if (appModeRef.current === 'director' && inputSourcesRef.current.length > 0) {
          syncClient.pushInputs(inputSourcesRef.current);
        }

        // Proactively heal any HTML assets missing on server from local IndexedDB
        {
          const htmlEntries: Array<{ mediaId: string; fileName?: string; mimeType?: string }> = [];
          const projList = payload.projects.length > 0 ? payload.projects : projectsRef.current;
          for (const p of projList) {
            for (const it of p.items || []) {
              if (it.type === 'html' && it.mediaId) {
                htmlEntries.push({ mediaId: it.mediaId, fileName: it.mediaName || it.name });
              }
              for (const lyr of it.layers || []) {
                if (lyr.type === 'html') {
                  if (lyr.mediaId) {
                    htmlEntries.push({ mediaId: lyr.mediaId, fileName: lyr.mediaName || lyr.name });
                  }
                  if (lyr.htmlConfig?.bundleId && lyr.htmlConfig.bundleId !== lyr.mediaId) {
                    htmlEntries.push({
                      mediaId: lyr.htmlConfig.bundleId,
                      fileName: lyr.mediaName || lyr.name,
                    });
                  }
                }
              }
            }
          }
          const inpList = payload.inputs && payload.inputs.length > 0 ? payload.inputs : inputSourcesRef.current;
          for (const inp of inpList) {
            if (inp.type === 'html') {
              if (inp.mediaId) {
                htmlEntries.push({
                  mediaId: inp.mediaId,
                  fileName: inp.fileName || inp.name,
                  mimeType: inp.mimeType,
                });
              }
              if (inp.htmlConfig?.bundleId && inp.htmlConfig.bundleId !== inp.mediaId) {
                htmlEntries.push({
                  mediaId: inp.htmlConfig.bundleId,
                  fileName: inp.fileName || inp.name,
                  mimeType: inp.mimeType,
                });
              }
            }
          }
          if (htmlEntries.length > 0) {
            void syncClient.reconcileMissingServerMedia(htmlEntries);
          }
        }

        if (payload.lyrics && payload.lyrics.length > 0) {
          setLyricSongs(payload.lyrics, false);
        } else if (appModeRef.current === 'director') {
          const localLyrics = loadLyricSongs();
          if (localLyrics.length > 0) {
            syncClient.pushLyrics(localLyrics);
          }
        }
        if (payload.lyricSync) {
          applyIncomingLyricSnapshot(payload.lyricSync);
        }
      },
      onProjectsSync: (nextProjects) => {
        setProjects(syncProjectsWithLyricSongs(nextProjects, loadLyricSongs()));
        const htmlEntries: Array<{ mediaId: string; fileName?: string }> = [];
        for (const p of nextProjects) {
          for (const it of p.items || []) {
            if (it.type === 'html' && it.mediaId) {
              htmlEntries.push({ mediaId: it.mediaId, fileName: it.mediaName || it.name });
            }
            for (const lyr of it.layers || []) {
              if (lyr.type === 'html') {
                if (lyr.mediaId) htmlEntries.push({ mediaId: lyr.mediaId, fileName: lyr.mediaName || lyr.name });
                if (lyr.htmlConfig?.bundleId && lyr.htmlConfig.bundleId !== lyr.mediaId) {
                  htmlEntries.push({ mediaId: lyr.htmlConfig.bundleId, fileName: lyr.mediaName || lyr.name });
                }
              }
            }
          }
        }
        if (htmlEntries.length > 0) {
          void syncClient.reconcileMissingServerMedia(htmlEntries);
        }
      },
      onAssetsSync: (nextAssets) => {
        setMediaAssets(nextAssets);
      },
      onInputsSync: (nextInputs) => {
        setInputSources(nextInputs, false);
        const htmlEntries: Array<{ mediaId: string; fileName?: string; mimeType?: string }> = [];
        for (const inp of nextInputs) {
          if (inp.type === 'html') {
            if (inp.mediaId) {
              htmlEntries.push({
                mediaId: inp.mediaId,
                fileName: inp.fileName || inp.name,
                mimeType: inp.mimeType,
              });
            }
            if (inp.htmlConfig?.bundleId && inp.htmlConfig.bundleId !== inp.mediaId) {
              htmlEntries.push({
                mediaId: inp.htmlConfig.bundleId,
                fileName: inp.fileName || inp.name,
                mimeType: inp.mimeType,
              });
            }
          }
        }
        if (htmlEntries.length > 0) {
          void syncClient.reconcileMissingServerMedia(htmlEntries);
        }
      },
      onLyricsSync: (nextLyrics) => {
        setLyricSongs(nextLyrics, false);
      },
      onStandbySync: (nextStandby) => {
        setStandbyConfig(nextStandby);
      },
      onLiveSync: (nextLive) => {
        setLiveState((prev) => (nextLive.revision >= prev.revision ? nextLive : prev));
      },
      onPeersUpdate: (nextPeers) => {
        setPeers(nextPeers);
      },
      onScreenTelemetry: (report) => {
        setScreenReport(report);
      },
      onBurstMediaReceived: (mediaId, fileName) => {
        invalidateHtmlPreloadCache(mediaId);
        setMediaRefreshKey((k) => k + 1);
        const msg = `新素材已就绪: ${fileName}`;
        setBurstNotice(msg);
        window.setTimeout(() => {
          setBurstNotice((curr) => (curr === msg ? null : curr));
        }, 3500);
      },
    });
  }, []);

  useEffect(() => {
    return syncClient.subscribeBluetoothState(setBluetoothState);
  }, []);

  useEffect(() => {
    const unsubTasks = syncClient.subscribeTasks(setTasks);
    const unsubRecordings = syncClient.subscribeRecordings(setRecordings);
    const unsubTaskEvents = syncClient.subscribeTaskEvents((ev) => {
      if (ev.type === 'completed' && ev.task?.type === 'transcode_compat') {
        setMediaRefreshKey((k) => k + 1);
      }
    });
    distributedTaskWorker.start(() => serverUrlRef.current);
    distributedMediaRouter.init();
    return () => {
      unsubTasks();
      unsubRecordings();
      unsubTaskEvents();
    };
  }, []);

  useEffect(() => {
    return syncClient.subscribeProbeDevices((ev) => {
      if (appModeRef.current === 'screen') return;
      void (async () => {
        await requestLocalMediaPermissions(ev.kind);
        await syncClient.publishLocalDevices();
      })();
    });
  }, []);

  useEffect(() => {
    if (!startupResolved) return;
    if (serverUrl) {
      syncClient.connect(serverUrl, appMode);
    } else {
      syncClient.disconnect();
    }
  }, [startupResolved, serverUrl, appMode]);

  const appProjectsStamp = projects.map((p) => `${p.id}:${p.updatedAt}`).join('|');
  useEffect(() => {
    if (!startupResolved || projects.length === 0 || appMode === 'screen') return;
    const controller = new AbortController();
    void warmProjectsMediaInBackground(
      projects,
      mediaAssets,
      serverUrl,
      controller.signal,
      loadLyricSongs()
    );
    return () => controller.abort();
  }, [startupResolved, appMode, appProjectsStamp, mediaAssets.length, serverUrl, mediaRefreshKey]);

  useEffect(() => {
    if (!activeProject || activeProject.items.length === 0) {
      setSelectedId(null);
      return;
    }
    if (!selectedId || !activeProject.items.some((it) => it.id === selectedId)) {
      setSelectedId(activeProject.items[0].id);
    }
  }, [activeProject?.id, activeProject?.items.length]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (activeProject && appMode === 'director') {
          handleQuickSave();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const showToast = (msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((curr) => (curr === msg ? null : curr));
    }, 2600);
  };

  const setProjectsAndSync = (updater: (prev: Project[]) => Project[]) => {
    setProjects((prev) => {
      const next = updater(prev);
      syncClient.pushProjects(next);
      const hasLyrics = next.some((p) =>
        p.items.some((it) => getProgramLayers(it).some((l) => l.type === 'lyric'))
      );
      if (hasLyrics) {
        syncClient.pushLyrics(loadLyricSongs());
      }
      return next;
    });
  };

  const setAssetsAndSync = (updater: (prev: MediaAsset[]) => MediaAsset[]) => {
    setMediaAssets((prev) => {
      const next = updater(prev);
      syncClient.pushAssets(next);
      return next;
    });
  };

  const registerAssets = (newAssets: MediaAsset[]) => {
    if (newAssets.length === 0) return;
    setAssetsAndSync((prev) => [...newAssets, ...prev]);
    newAssets.forEach((asset) => {
      void syncClient.syncMediaAssetToServerAndPeers(asset);
    });
  };

  const handleUploadToLibrary = async (files: FileList) => {
    const added: MediaAsset[] = [];
    for (const f of Array.from(files)) {
      const a = await ingestFileToAsset(f);
      if (a) added.push(a);
    }
    if (added.length > 0) {
      registerAssets(added);
      showToast(`已入库并同步 ${added.length} 项素材`);
    }
  };

  const handleRenameAsset = (id: string, name: string) => {
    const target = mediaAssets.find((a) => a.id === id);
    if (target?.type === 'song' && target.songData) {
      upsertLyricSong({ ...target.songData, title: name }, true);
      return;
    }
    setAssetsAndSync((prev) => prev.map((a) => (a.id === id ? { ...a, name } : a)));
  };

  const handleDeleteAsset = (id: string) => {
    const target = mediaAssets.find((a) => a.id === id);
    if (target?.type === 'song' && target.songId) {
      deleteLyricSong(target.songId, true);
      showToast('已从素材库移除歌曲');
      return;
    }
    setAssetsAndSync((prev) => prev.filter((a) => a.id !== id));
    if (target?.mediaId && serverUrl) {
      void deleteMediaFromServer(serverUrl, target.mediaId);
    }
    showToast('已从素材库移除');
  };

  const handleOpenProject = (id: string) => {
    if (id !== activeProjectId) {
      setUndoStack([]);
      setRedoStack([]);
      setCheckedIds([]);
      setMultiSelectMode(false);
    }
    setActiveProjectId(id);
    setViewMode('studio');
    setManageProjectsModalOpen(false);
  };

  const handleCreateProject = (
    name: string,
    notes: string,
    tag: ProjectSnapshotTag
  ) => {
    const created = createBlankProject(name, notes, tag);
    setProjectsAndSync((prev) => [created, ...prev]);
    setActiveProjectId(created.id);
    setUndoStack([]);
    setRedoStack([]);
    setCheckedIds([]);
    setMultiSelectMode(false);
    setViewMode('studio');
    setManageProjectsModalOpen(false);
    showToast(`已创建 ${created.name}`);
  };

  const handleSaveSnapshot = (project: Project, tag: ProjectSnapshotTag) => {
    const suffix = tag === 'rehearsal' ? '彩排版' : '正式版';
    const snapshot = cloneProject(project, `${project.name} - ${suffix}`, tag);
    setProjectsAndSync((prev) => [snapshot, ...prev]);
    showToast(`已另存 ${snapshot.name}`);
  };

  const handleDuplicateProject = (project: Project) => {
    const copy = cloneProject(project, `${project.name} 副本`);
    setProjectsAndSync((prev) => [copy, ...prev]);
    showToast(`已复制 ${copy.name}`);
  };

  const handleDeleteProject = (id: string) => {
    setProjectsAndSync((prev) => prev.filter((p) => p.id !== id));
    if (activeProjectId === id) {
      setActiveProjectId(null);
      setUndoStack([]);
      setRedoStack([]);
      setCheckedIds([]);
      setViewMode('projects');
    }
    showToast('方案已删除');
  };

  const handleOpenExportSheet = (project: Project) => {
    setShowPackageSheet({
      open: true,
      mode: 'export',
      project,
      file: null,
    });
  };

  const handleImportProjectFile = (file: File) => {
    if (!file.name.toLowerCase().endsWith('.show')) {
      showToast('请选择有效的 .show 方案包');
      return;
    }
    setShowPackageSheet({
      open: true,
      mode: 'import',
      project: null,
      file,
    });
  };

  const handleShowImportCommitted = (result: ShowImportResult) => {
    setLyricSongs(result.mergedSongs, true);
    setInputSources(result.mergedSources, true);
    setAssetsAndSync((prev) => {
      const songAssets = prev.filter((a) => a.type === 'song');
      const nonSongMerged = result.mergedAssets.filter((a) => a.type !== 'song');
      return [...nonSongMerged, ...songAssets];
    });
    if (result.restoredStandby) {
      setStandbyConfig(result.restoredStandby);
      syncClient.pushStandbyConfig(result.restoredStandby);
    }
    setProjectsAndSync((prev) => [result.project, ...prev]);
    setMediaRefreshKey((k) => k + 1);
    showToast(`已导入 ${result.project.name}`);
  };

  const handleOpenImportedProject = (projectId: string) => {
    setShowPackageSheet((s) => ({ ...s, open: false }));
    handleOpenProject(projectId);
  };

  const commitProjectItems = (nextItems: ProgramItem[]) => {
    if (!activeProject) return;
    setUndoStack((prev) => [...prev.slice(-(MAX_UNDO_STEPS - 1)), activeProject.items]);
    setRedoStack([]);
    const validIds = new Set(nextItems.map((it) => it.id));
    setCheckedIds((prev) => prev.filter((id) => validIds.has(id)));
    const now = new Date().toISOString();
    setProjectsAndSync((prev) =>
      prev.map((p) =>
        p.id === activeProject.id ? { ...p, items: nextItems, updatedAt: now } : p
      )
    );
  };

  const handleUndo = () => {
    if (!activeProject || undoStack.length === 0) return;
    const previousItems = undoStack[undoStack.length - 1];
    setUndoStack((prev) => prev.slice(0, -1));
    setRedoStack((prev) => [...prev.slice(-(MAX_UNDO_STEPS - 1)), activeProject.items]);
    const now = new Date().toISOString();
    setProjectsAndSync((prev) =>
      prev.map((p) =>
        p.id === activeProject.id ? { ...p, items: previousItems, updatedAt: now } : p
      )
    );
  };

  const handleRedo = () => {
    if (!activeProject || redoStack.length === 0) return;
    const nextItems = redoStack[redoStack.length - 1];
    setRedoStack((prev) => prev.slice(0, -1));
    setUndoStack((prev) => [...prev.slice(-(MAX_UNDO_STEPS - 1)), activeProject.items]);
    const now = new Date().toISOString();
    setProjectsAndSync((prev) =>
      prev.map((p) =>
        p.id === activeProject.id ? { ...p, items: nextItems, updatedAt: now } : p
      )
    );
  };

  const handleUpdateDefaults = (nextDefaults: GlobalDefaults) => {
    if (!activeProject) return;
    const now = new Date().toISOString();
    setProjectsAndSync((prev) =>
      prev.map((p) =>
        p.id === activeProject.id
          ? { ...p, defaults: nextDefaults, updatedAt: now }
          : p
      )
    );
  };

  const handleApplyDefaultsToAll = (nextDefaults: GlobalDefaults) => {
    if (!activeProject) return;
    const updatedItems = activeProject.items.map((it) => ({
      ...it,
      transitionType: nextDefaults.transitionType,
      transitionDuration: nextDefaults.transitionDuration,
      volume: nextDefaults.volume,
      fitMode: nextDefaults.fitMode,
      bgColor: nextDefaults.bgColor,
      duration: hasTimedCueDriver(it) ? it.duration : nextDefaults.imageStayDuration,
    }));
    commitProjectItems(updatedItems);
    showToast('已应用模板至全部节目');
  };

  const handleQuickSave = () => {
    if (!activeProject) return;
    const now = new Date().toISOString();
    setProjectsAndSync((prev) =>
      prev.map((p) => (p.id === activeProject.id ? { ...p, updatedAt: now } : p))
    );
    showToast('已保存并同步');
  };

  const handleImportItemsFromModal = (newItems: ProgramItem[], summaryText: string) => {
    if (!activeProject) return;
    const next = [...activeProject.items];
    const insertIdx =
      importInsertIndex !== null
        ? Math.max(0, Math.min(next.length, importInsertIndex))
        : next.length;
    next.splice(insertIdx, 0, ...newItems);
    commitProjectItems(next);
    if (newItems[0]) setSelectedId(newItems[0].id);
    setImportInsertIndex(null);
    setImportModalOpen(false);
    showToast(summaryText);
  };

  const handleAddLayerFromAsset = (asset: MediaAsset) => {
    if (!activeProject) return;
    const targetItem = activeProject.items.find((it) => it.id === selectedId);
    if (!targetItem) return;

    const existingLayers = getProgramLayers(targetItem);
    const isEmpty = existingLayers.length === 0;
    const newLayer = createLayerFromAsset(asset, activeProject.defaults, isEmpty);
    const toPrepend: ProgramLayer[] = [newLayer];

    if (asset.type === 'song') {
      const accomMediaId = asset.accompanimentMediaId || asset.mediaId;
      const accom = createAccompanimentLayerIfNeeded({
        existingLayers: [...toPrepend, ...existingLayers],
        title: asset.name,
        mediaId: accomMediaId,
        mediaName: asset.accompanimentMediaName || asset.fileName,
        durationSec: asset.duration || getLyricSongDurationSec(asset.songData),
        defaults: activeProject.defaults,
        assetId: asset.id,
      });
      if (accom) toPrepend.push(accom);
    }

    const nextLayers = [...toPrepend, ...existingLayers];
    const songs = loadLyricSongs();
    const nextItems = activeProject.items.map((it) => {
      if (it.id !== targetItem.id) return it;
      const synced = syncCueItemWithLayers(it, nextLayers, songs, activeProject.defaults);
      return {
        ...synced,
        thumbnailDataUrl: synced.thumbnailDataUrl || asset.thumbnailDataUrl,
      };
    });
    commitProjectItems(nextItems);
    showToast(
      toPrepend.length > 1 ? `已置入 ${asset.name} 及伴奏音轨` : `已置入图层 ${asset.name}`
    );
  };

  const handleCreateProgramFromAsset = (asset: MediaAsset) => {
    if (!activeProject) return;
    const isTimed = asset.type === 'video' || asset.type === 'audio' || asset.type === 'song';
    const rawDur =
      asset.type === 'song'
        ? asset.duration || getLyricSongDurationSec(asset.songData) || 30
        : isTimed
          ? asset.duration || 0
          : activeProject.defaults.imageStayDuration;
    const dur = rawDur > 0 ? rawDur : isTimed ? 10 : activeProject.defaults.imageStayDuration;
    const layer = createLayerFromAsset(asset, activeProject.defaults, true);
    const layers: ProgramLayer[] = [layer];
    if (asset.type === 'song') {
      const accom = createAccompanimentLayerIfNeeded({
        existingLayers: layers,
        title: asset.name,
        mediaId: asset.accompanimentMediaId || asset.mediaId,
        mediaName: asset.accompanimentMediaName || asset.fileName,
        durationSec: rawDur,
        defaults: activeProject.defaults,
        assetId: asset.id,
      });
      if (accom) layers.push(accom);
    }
    const baseItem: ProgramItem = {
      id: createId('cue'),
      name: asset.name,
      type: resolveProgramTypeForAsset(asset),
      mediaId: asset.mediaId,
      mediaName: asset.fileName,
      thumbnailDataUrl: asset.thumbnailDataUrl,
      duration: dur,
      naturalDuration: isTimed && rawDur > 0 ? rawDur : undefined,
      startTime: 0,
      endTime: isTimed && rawDur > 0 ? rawDur : 0,
      loop: false,
      autoNext: true,
      volume: activeProject.defaults.volume,
      muted: false,
      fitMode: activeProject.defaults.fitMode,
      bgColor: activeProject.defaults.bgColor,
      inheritGlobalTransition: true,
      transitionType: activeProject.defaults.transitionType,
      transitionDuration: activeProject.defaults.transitionDuration,
      fallbackBgColor: '#000000',
      notes: '',
      layers,
    };
    const newItem = syncCueItemWithLayers(baseItem, layers, loadLyricSongs(), activeProject.defaults);
    commitProjectItems([...activeProject.items, newItem]);
    setSelectedId(newItem.id);
    showToast(`已新建节目 ${asset.name}`);
  };

  const handleOpenAssetPicker = (
    targetMode: 'add_layers' | 'create_cue',
    insertAtIndex?: number
  ) => {
    setAssetPickerMode(targetMode);
    setAssetPickerInsertIndex(insertAtIndex);
    setAssetPickerOpen(true);
  };

  const handleAddAssetsAsLayers = (assets: MediaAsset[]) => {
    if (!activeProject || assets.length === 0) return;
    const targetItem = activeProject.items.find((it) => it.id === selectedId);
    if (!targetItem) return;

    const existingLayers = getProgramLayers(targetItem);
    const newLayers: ProgramLayer[] = [];
    assets.forEach((asset, idx) => {
      const isFirstEmpty = existingLayers.length === 0 && idx === 0;
      const layer = createLayerFromAsset(asset, activeProject.defaults, isFirstEmpty);
      if (!isFirstEmpty) {
        const offset = ((existingLayers.length + idx) * 4) % 24;
        layer.x = Math.min(60, layer.x + offset);
        layer.y = Math.min(60, layer.y + offset);
      }
      newLayers.push(layer);
      if (asset.type === 'song') {
        const accom = createAccompanimentLayerIfNeeded({
          existingLayers: [...newLayers, ...existingLayers],
          title: asset.name,
          mediaId: asset.accompanimentMediaId || asset.mediaId,
          mediaName: asset.accompanimentMediaName || asset.fileName,
          durationSec: asset.duration || getLyricSongDurationSec(asset.songData),
          defaults: activeProject.defaults,
          assetId: asset.id,
        });
        if (accom) newLayers.push(accom);
      }
    });

    const nextLayers = [...newLayers, ...existingLayers];
    const songs = loadLyricSongs();
    const nextItems = activeProject.items.map((it) => {
      if (it.id !== targetItem.id) return it;
      const synced = syncCueItemWithLayers(it, nextLayers, songs, activeProject.defaults);
      return {
        ...synced,
        thumbnailDataUrl: synced.thumbnailDataUrl || assets[0].thumbnailDataUrl,
      };
    });
    commitProjectItems(nextItems);
    showToast(`已置入 ${newLayers.length} 个图层`);
  };

  const handleCreateProgramsFromAssets = (assets: MediaAsset[]) => {
    if (!activeProject || assets.length === 0) return;
    const songs = loadLyricSongs();
    const newItems: ProgramItem[] = assets.map((asset) => {
      const isTimed = asset.type === 'video' || asset.type === 'audio' || asset.type === 'song';
      const rawDur =
        asset.type === 'song'
          ? asset.duration || getLyricSongDurationSec(asset.songData) || 30
          : isTimed
            ? asset.duration || 0
            : activeProject.defaults.imageStayDuration;
      const dur = rawDur > 0 ? rawDur : isTimed ? 10 : activeProject.defaults.imageStayDuration;
      const layer = createLayerFromAsset(asset, activeProject.defaults, true);
      const layers: ProgramLayer[] = [layer];
      if (asset.type === 'song') {
        const accom = createAccompanimentLayerIfNeeded({
          existingLayers: layers,
          title: asset.name,
          mediaId: asset.accompanimentMediaId || asset.mediaId,
          mediaName: asset.accompanimentMediaName || asset.fileName,
          durationSec: rawDur,
          defaults: activeProject.defaults,
          assetId: asset.id,
        });
        if (accom) layers.push(accom);
      }
      const baseItem: ProgramItem = {
        id: createId('cue'),
        name: asset.name,
        type: resolveProgramTypeForAsset(asset),
        mediaId: asset.mediaId,
        mediaName: asset.fileName,
        thumbnailDataUrl: asset.thumbnailDataUrl,
        duration: dur,
        naturalDuration: isTimed && rawDur > 0 ? rawDur : undefined,
        startTime: 0,
        endTime: isTimed && rawDur > 0 ? rawDur : 0,
        loop: false,
        autoNext: true,
        volume: activeProject.defaults.volume,
        muted: false,
        fitMode: activeProject.defaults.fitMode,
        bgColor: activeProject.defaults.bgColor,
        inheritGlobalTransition: true,
        transitionType: activeProject.defaults.transitionType,
        transitionDuration: activeProject.defaults.transitionDuration,
        fallbackBgColor: '#000000',
        notes: '',
        layers,
      };
      return syncCueItemWithLayers(baseItem, layers, songs, activeProject.defaults);
    });
    const next = [...activeProject.items];
    const insertIdx =
      assetPickerInsertIndex !== undefined
        ? Math.max(0, Math.min(next.length, assetPickerInsertIndex))
        : next.length;
    next.splice(insertIdx, 0, ...newItems);
    commitProjectItems(next);
    if (newItems[0]) setSelectedId(newItems[0].id);
    showToast(`已新建 ${newItems.length} 个节目`);
  };

  const handleDropAssetOnStage = (assetId: string, xPct: number, yPct: number) => {
    if (!activeProject) return;
    const asset = mediaAssets.find((a) => a.id === assetId);
    if (!asset) return;

    const targetItem = activeProject.items.find((it) => it.id === selectedId);
    if (!targetItem) {
      handleCreateProgramsFromAssets([asset]);
      return;
    }

    const existingLayers = getProgramLayers(targetItem);
    const newLayer = createLayerFromAsset(
      asset,
      activeProject.defaults,
      existingLayers.length === 0
    );
    if (existingLayers.length > 0 && asset.type !== 'audio') {
      const layerWidth = asset.type === 'song' ? 84 : 40;
      const layerHeight = asset.type === 'song' ? 64 : 40;
      newLayer.x = Math.max(0, Math.min(100 - layerWidth, Math.round(xPct - layerWidth / 2)));
      newLayer.y = Math.max(0, Math.min(100 - layerHeight, Math.round(yPct - layerHeight / 2)));
      newLayer.width = layerWidth;
      newLayer.height = layerHeight;
    }

    const nextLayers: ProgramLayer[] = [newLayer, ...existingLayers];
    if (asset.type === 'song') {
      const accom = createAccompanimentLayerIfNeeded({
        existingLayers: nextLayers,
        title: asset.name,
        mediaId: asset.accompanimentMediaId || asset.mediaId,
        mediaName: asset.accompanimentMediaName || asset.fileName,
        durationSec: asset.duration || getLyricSongDurationSec(asset.songData),
        defaults: activeProject.defaults,
        assetId: asset.id,
      });
      if (accom) nextLayers.splice(1, 0, accom);
    }

    const songs = loadLyricSongs();
    const nextItems = activeProject.items.map((it) => {
      if (it.id !== targetItem.id) return it;
      const synced = syncCueItemWithLayers(it, nextLayers, songs, activeProject.defaults);
      return {
        ...synced,
        thumbnailDataUrl: synced.thumbnailDataUrl || asset.thumbnailDataUrl,
      };
    });
    commitProjectItems(nextItems);
    showToast(`已添加图层 ${asset.name}`);
  };

  const handleAddLayerFromInputSource = (source: InputSource) => {
    if (!activeProject) return;
    const targetItem = activeProject.items.find((it) => it.id === selectedId);
    if (!targetItem) return;

    const songs = loadLyricSongs();
    const matchedSong = source.lyricConfig?.songId
      ? songs.find((s) => s.id === source.lyricConfig!.songId)
      : undefined;
    const existingLayers = getProgramLayers(targetItem);
    const isEmpty = existingLayers.length === 0;
    const newLayer = createLayerFromInputSource(source, activeProject.defaults, isEmpty);
    const toPrepend: ProgramLayer[] = [newLayer];

    if (newLayer.type === 'lyric' && (source.mediaId || matchedSong?.mediaId)) {
      const accom = createAccompanimentLayerIfNeeded({
        existingLayers: [...toPrepend, ...existingLayers],
        title: source.name,
        mediaId: source.mediaId || matchedSong?.mediaId,
        mediaName: source.fileName || matchedSong?.mediaName,
        durationSec: source.duration || getLyricSongDurationSec(matchedSong),
        defaults: activeProject.defaults,
        assetId: source.assetId,
        sourceId: source.id,
        volume: source.volume,
        muted: source.muted,
      });
      if (accom) toPrepend.push(accom);
    }

    const nextLayers = [...toPrepend, ...existingLayers];
    const nextItems = activeProject.items.map((it) => {
      if (it.id !== targetItem.id) return it;
      return syncCueItemWithLayers(it, nextLayers, songs, activeProject.defaults);
    });
    commitProjectItems(nextItems);
    showToast(`已置入输入源 ${source.name}`);
  };

  const handleCreateProgramFromInputSource = (source: InputSource) => {
    if (!activeProject) return;
    const songs = loadLyricSongs();
    const matchedSong = source.lyricConfig?.songId
      ? songs.find((s) => s.id === source.lyricConfig!.songId)
      : undefined;
    const isTimedMedia = isTimedInputSource(source);
    const isImageAsset = source.type === 'asset' && source.mimeType?.startsWith('image/');
    const resolvedDur =
      source.duration ||
      getLyricSongDurationSec(matchedSong || source.lyricConfig?.songSnapshot) ||
      0;
    const dur = isTimedMedia
      ? resolvedDur || 10
      : activeProject.defaults.imageStayDuration;
    const layer = createLayerFromInputSource(source, activeProject.defaults, true);
    const layers: ProgramLayer[] = [layer];
    if (layer.type === 'lyric' && (source.mediaId || matchedSong?.mediaId)) {
      const accom = createAccompanimentLayerIfNeeded({
        existingLayers: layers,
        title: source.name,
        mediaId: source.mediaId || matchedSong?.mediaId,
        mediaName: source.fileName || matchedSong?.mediaName,
        durationSec: resolvedDur,
        defaults: activeProject.defaults,
        assetId: source.assetId,
        sourceId: source.id,
        volume: source.volume,
        muted: source.muted,
      });
      if (accom) layers.push(accom);
    }
    const isHtmlSource = source.type === 'html';
    const baseItem: ProgramItem = {
      id: createId('cue'),
      name: source.name,
      type: isHtmlSource ? 'html' : isImageAsset ? 'image' : isTimedMedia ? 'video' : 'blank',
      mediaId: source.mediaId || matchedSong?.mediaId,
      mediaName: source.fileName || matchedSong?.mediaName,
      thumbnailDataUrl: source.thumbnailDataUrl,
      duration: dur,
      naturalDuration: isTimedMedia && resolvedDur > 0 ? resolvedDur : undefined,
      startTime: 0,
      endTime: isTimedMedia && resolvedDur > 0 ? resolvedDur : 0,
      loop: false,
      autoNext: isHtmlSource ? false : isTimedMedia,
      volume: source.volume ?? activeProject.defaults.volume,
      muted: source.muted ?? false,
      fitMode: activeProject.defaults.fitMode,
      bgColor: source.color || activeProject.defaults.bgColor,
      inheritGlobalTransition: true,
      transitionType: activeProject.defaults.transitionType,
      transitionDuration: activeProject.defaults.transitionDuration,
      fallbackBgColor: '#000000',
      notes: '',
      layers,
    };
    const newItem = syncCueItemWithLayers(baseItem, layers, songs, activeProject.defaults);
    commitProjectItems([...activeProject.items, newItem]);
    setSelectedId(newItem.id);
    showToast(`已新建节目 ${source.name}`);
  };

  const handleDropInputSourceOnStage = (sourceId: string, xPct: number, yPct: number) => {
    if (!activeProject) return;
    const source = inputSources.find((s) => s.id === sourceId);
    if (!source) return;

    const targetItem = activeProject.items.find((it) => it.id === selectedId);
    if (!targetItem) {
      handleCreateProgramFromInputSource(source);
      return;
    }

    const songs = loadLyricSongs();
    const matchedSong = source.lyricConfig?.songId
      ? songs.find((s) => s.id === source.lyricConfig!.songId)
      : undefined;
    const existingLayers = getProgramLayers(targetItem);
    const newLayer = createLayerFromInputSource(
      source,
      activeProject.defaults,
      existingLayers.length === 0
    );
    if (existingLayers.length > 0 && newLayer.type !== 'audio') {
      const layerWidth = source.type === 'text' ? 76 : newLayer.type === 'lyric' ? 84 : 42;
      const layerHeight = source.type === 'text' ? 14 : newLayer.type === 'lyric' ? 64 : 42;
      newLayer.x = Math.max(0, Math.min(100 - layerWidth, Math.round(xPct - layerWidth / 2)));
      newLayer.y = Math.max(0, Math.min(100 - layerHeight, Math.round(yPct - layerHeight / 2)));
      newLayer.width = layerWidth;
      newLayer.height = layerHeight;
    }

    const nextLayers: ProgramLayer[] = [newLayer, ...existingLayers];
    if (newLayer.type === 'lyric' && (source.mediaId || matchedSong?.mediaId)) {
      const accom = createAccompanimentLayerIfNeeded({
        existingLayers: nextLayers,
        title: source.name,
        mediaId: source.mediaId || matchedSong?.mediaId,
        mediaName: source.fileName || matchedSong?.mediaName,
        durationSec: source.duration || getLyricSongDurationSec(matchedSong),
        defaults: activeProject.defaults,
        assetId: source.assetId,
        sourceId: source.id,
        volume: source.volume,
        muted: source.muted,
      });
      if (accom) nextLayers.splice(1, 0, accom);
    }

    const nextItems = activeProject.items.map((it) => {
      if (it.id !== targetItem.id) return it;
      return syncCueItemWithLayers(it, nextLayers, songs, activeProject.defaults);
    });
    commitProjectItems(nextItems);
    showToast(`已拖入输入源 ${source.name}`);
  };

  const handlePlaceLyricLayer = (song: LyricSong) => {
    if (!activeProject) {
      showToast('请先打开一个方案');
      return;
    }
    const targetItem = activeProject.items.find((it) => it.id === selectedId) || activeProject.items[0];
    if (!targetItem) {
      showToast('当前方案暂无节目页');
      return;
    }

    const existingLayers = getProgramLayers(targetItem);
    const songDur = getLyricSongDurationSec(song);
    const newLayer: ProgramLayer = {
      id: createId('lyr'),
      name: `歌词 · ${song.title}`,
      type: 'lyric',
      mediaId: song.mediaId,
      mediaName: song.mediaName,
      x: 8,
      y: 18,
      width: 84,
      height: 64,
      opacity: 100,
      visible: true,
      locked: false,
      fitMode: activeProject.defaults.fitMode,
      color: 'transparent',
      lyricConfig: {
        songId: song.id,
        stylePreset: 'multi_scroll',
        fontSize: song.fontSize,
        bgTransparent: true,
        textStroke: true,
        songSnapshot: { ...song },
      },
      naturalDuration: songDur > 0 ? songDur : undefined,
      startTime: 0,
      endTime: songDur > 0 ? songDur : 0,
      loop: false,
      volume: 0,
      muted: true,
    };

    const nextLayers: ProgramLayer[] = [newLayer, ...existingLayers];
    const accom = createAccompanimentLayerIfNeeded({
      existingLayers: nextLayers,
      title: song.title,
      mediaId: song.mediaId,
      mediaName: song.mediaName,
      durationSec: songDur,
      defaults: activeProject.defaults,
    });
    if (accom) {
      nextLayers.splice(1, 0, accom);
    }

    const songs = loadLyricSongs();
    const nextItems = activeProject.items.map((it) =>
      it.id === targetItem.id
        ? syncCueItemWithLayers(it, nextLayers, songs, activeProject.defaults)
        : it
    );
    commitProjectItems(nextItems);
    syncClient.pushLyrics(songs);
    setSelectedId(targetItem.id);
    setViewMode('studio');
    showToast(accom ? `已置入歌词及伴奏 ${song.title}` : `已置入歌词图层 ${song.title}`);
  };

  const handleBatchTransition = (type: TransitionType, duration: number) => {
    if (!activeProject || checkedIds.length === 0) return;
    const set = new Set(checkedIds);
    const next = activeProject.items.map((it) =>
      set.has(it.id)
        ? {
            ...it,
            inheritGlobalTransition: false,
            transitionType: type,
            transitionDuration: duration,
          }
        : it
    );
    commitProjectItems(next);
    showToast(`已更新 ${checkedIds.length} 条转场`);
  };

  const handleBatchVolume = (volume: number) => {
    if (!activeProject || checkedIds.length === 0) return;
    const set = new Set(checkedIds);
    const next = activeProject.items.map((it) =>
      set.has(it.id) ? { ...it, volume } : it
    );
    commitProjectItems(next);
    showToast(`已更新 ${checkedIds.length} 条音量`);
  };

  const handleBatchDelete = () => {
    if (!activeProject || checkedIds.length === 0) return;
    const set = new Set(checkedIds);
    const next = activeProject.items.filter((it) => !set.has(it.id));
    commitProjectItems(next);
    setCheckedIds([]);
    showToast('已批量删除');
  };

  const handleBatchAutoNext = (autoNext: boolean) => {
    if (!activeProject || checkedIds.length === 0) return;
    const set = new Set(checkedIds);
    const next = activeProject.items.map((it) =>
      set.has(it.id) ? { ...it, autoNext } : it
    );
    commitProjectItems(next);
    showToast(
      autoNext
        ? `已设为播完自动切换（${checkedIds.length} 条）`
        : `已设为不自动切换（${checkedIds.length} 条）`
    );
  };

  const selectedIndex = activeProject
    ? activeProject.items.findIndex((it) => it.id === selectedId)
    : -1;

  const isLiveBroadcasting =
    liveState.status === 'playing' || liveState.status === 'paused';

  const handleSendLivePatch = (patch: Partial<LiveControlState>, sourceMode?: AppMode) => {
    const modeUsed = sourceMode || appMode;
    setLiveState((prev) => {
      const next: LiveControlState = {
        ...prev,
        ...patch,
        updatedBy: modeUsed,
        updatedAt: new Date().toISOString(),
        revision: prev.revision + 1,
      };
      syncClient.sendLiveCommand(patch, next);
      return next;
    });
  };

  const handleStartLiveBroadcast = () => {
    if (isLiveBroadcasting) {
      if (
        liveState.projectId &&
        liveState.projectId !== activeProjectId &&
        projects.some((p) => p.id === liveState.projectId)
      ) {
        setActiveProjectId(liveState.projectId);
      } else if (!activeProject && projects.length > 0) {
        setActiveProjectId(projects[0].id);
      }
      setViewMode('live');
      return;
    }
    if (!activeProject || activeProject.items.length === 0) return;
    syncClient.pushProjects(projects);
    syncClient.pushLyrics(loadLyricSongs());
    const startIdx = Math.max(0, selectedIndex);
    const startItem = activeProject.items[startIdx] || activeProject.items[0];
    handleSendLivePatch(
      {
        status: 'playing',
        projectId: activeProject.id,
        cueIndex: startIdx,
        cueId: startItem?.id || null,
        blackout: false,
        fallbackActive: false,
      },
      'director'
    );
    setViewMode('live');
  };

  const handleUpdateStandbyConfig = (next: StandbyConfig) => {
    setStandbyConfig(next);
    syncClient.pushStandbyConfig(next);
  };

  const handleSwitchMode = (nextMode: AppMode) => {
    setAppMode(nextMode);
    syncClient.switchMode(nextMode);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('mode', nextMode);
      window.history.replaceState({}, '', url.toString());
    }
  };

  const screenCount = peers.filter((p) => p.mode === 'screen').length;

  if (appMode === 'screen') {
    return (
      <>
        <ScreenPage
          clientId={syncClient.getClientId()}
          projects={projects}
          assets={mediaAssets}
          standbyConfig={standbyConfig}
          liveState={liveState}
          serverUrl={serverUrl}
          connectionStatus={connectionStatus}
          rttMs={rttMs}
          bluetoothState={bluetoothState}
          mediaRefreshKey={mediaRefreshKey}
          burstNotice={burstNotice}
          onSendLivePatch={(patch) => handleSendLivePatch(patch, 'screen')}
          onReportRuntime={(report) => syncClient.sendScreenReport(report)}
          onSwitchMode={handleSwitchMode}
          onOpenConnectionModal={() => setConnectionModalOpen(true)}
        />

        <ConnectionModal
          open={connectionModalOpen}
          serverUrl={serverUrl}
          connectionStatus={connectionStatus}
          rttMs={rttMs}
          p2pReady={p2pReady}
          bluetoothState={bluetoothState}
          peers={peers}
          currentMode={appMode}
          onClose={() => setConnectionModalOpen(false)}
          onSaveServerUrl={(nextUrl) => {
            setServerUrl(nextUrl);
            saveServerUrl(nextUrl);
          }}
          onSwitchMode={handleSwitchMode}
          onOpenServerUpdateModal={() => setServerUpdateModalOpen(true)}
        />

        <ServerUpdateModal
          open={serverUpdateModalOpen}
          serverUrl={serverUrl}
          onClose={() => setServerUpdateModalOpen(false)}
        />

        <RecordingConsentOverlay />
      </>
    );
  }

  if (appMode === 'remote') {
    return (
      <>
        <RemoteControlPage
          projects={projects}
          activeProjectId={activeProjectId}
          liveState={liveState}
          screenReport={screenReport}
          connectionStatus={connectionStatus}
          rttMs={rttMs}
          p2pReady={p2pReady}
          rtcPeerCount={rtcPeerCount}
          bluetoothState={bluetoothState}
          screenCount={screenCount}
          theme={theme}
          onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
          onSelectProjectId={(pid) => setActiveProjectId(pid)}
          onSendLivePatch={(patch) => handleSendLivePatch(patch, 'remote')}
          onSwitchMode={handleSwitchMode}
          onOpenConnectionModal={() => setConnectionModalOpen(true)}
        />

        <ConnectionModal
          open={connectionModalOpen}
          serverUrl={serverUrl}
          connectionStatus={connectionStatus}
          rttMs={rttMs}
          p2pReady={p2pReady}
          bluetoothState={bluetoothState}
          peers={peers}
          currentMode={appMode}
          onClose={() => setConnectionModalOpen(false)}
          onSaveServerUrl={(nextUrl) => {
            setServerUrl(nextUrl);
            saveServerUrl(nextUrl);
          }}
          onSwitchMode={handleSwitchMode}
          onOpenServerUpdateModal={() => setServerUpdateModalOpen(true)}
        />

        <ServerUpdateModal
          open={serverUpdateModalOpen}
          serverUrl={serverUrl}
          onClose={() => setServerUpdateModalOpen(false)}
        />

        <RecordingConsentOverlay />
      </>
    );
  }

  const isStudioVisible = Boolean(activeProject && viewMode === 'studio');
  const isLyricsVisible = viewMode === 'lyrics';
  const isTasksVisible = viewMode === 'tasks';
  const isDevicesVisible = viewMode === 'devices';
  const isRecordingsVisible = viewMode === 'recordings';
  const isRehearsalVisible = Boolean(activeProject && viewMode === 'rehearsal');
  const isLiveVisible = Boolean(activeProject && viewMode === 'live');
  const activeTaskCount = tasks.filter(
    (t) => t.status === 'pending' || t.status === 'transferring' || t.status === 'running'
  ).length;
  const activeRecordings = recordings.filter(
    (r) =>
      r.status === 'awaiting_consent' ||
      r.status === 'recording' ||
      r.status === 'uploading' ||
      r.status === 'processing'
  );
  const openRecordingsPage = (from?: 'projects' | 'studio' | 'live') => {
    setRecordingsReturnView(
      from || (viewMode === 'live' ? 'live' : activeProject ? 'studio' : 'projects')
    );
    setViewMode('recordings');
  };

  const handleDispatchTranscodeAsset = async (asset: MediaAsset) => {
    if (!asset.mediaId) return;
    const myId = syncClient.getClientId();
    const candidates = peers
      .filter((p) => p.capabilities?.canTranscode !== false)
      .sort((a, b) => (a.capabilities?.activeTasks ?? 0) - (b.capabilities?.activeTasks ?? 0));
    const chosen = candidates[0]?.clientId || myId;
    const isLocal = chosen === myId;
    const p2pReady = !isLocal && syncClient.getP2pPeerStatus(chosen) === 'connected';

    const created = await syncClient.createTask({
      type: 'transcode_compat',
      title: `${asset.name || asset.fileName} · 转码`,
      assignedNodeId: chosen,
      transport: isLocal ? 'local' : p2pReady ? 'webrtc' : 'server_relay',
      payload: {
        mediaId: asset.mediaId,
        fileName: asset.fileName,
      },
    });

    if (!created) {
      showToast('创建转码任务失败，请检查连接');
      return;
    }

    if (!isLocal) {
      const rec = await getMediaRecord(asset.mediaId);
      if (rec?.blob) {
        const sentP2p = await syncClient.sendTaskBlobToPeer(
          chosen,
          created.id,
          asset.fileName,
          rec.mimeType || asset.mimeType || 'video/mp4',
          rec.blob
        );
        if (!sentP2p) {
          syncClient.reportTaskProgress(created.id, {
            transport: 'server_relay',
            stageMessage: '经服务器中继传输...',
          });
          await syncClient.relayTaskBlobToServer(created.id, rec.blob, asset.fileName);
        }
      }
    }

    showToast('已加入后台转码队列');
  };

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-[#F8FAFC] text-[#0F172A] dark:bg-[#111418] dark:text-[#F3F4F6]">
      <input
        ref={configFileInputRef}
        type="file"
        accept=".show"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) handleImportProjectFile(f);
          e.target.value = '';
        }}
      />

      {!isRehearsalVisible && !isLiveVisible && (
        <RibbonBar
          activeProjectName={isStudioVisible && activeProject ? activeProject.name : null}
          activeSubPage={isTasksVisible ? 'tasks' : isLyricsVisible ? 'lyrics' : 'studio'}
          activeTaskCount={activeTaskCount}
          onSwitchSubPage={(page) => {
            if (page === 'lyrics') {
              setViewMode('lyrics');
            } else if (page === 'tasks') {
              setViewMode('tasks');
            } else {
              setViewMode(activeProject ? 'studio' : 'projects');
            }
          }}
          theme={theme}
          onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
          onNewProjectModal={() => setNewProjectModalOpen(true)}
          onManageProjectsModal={() => setManageProjectsModalOpen(true)}
          onQuickSave={handleQuickSave}
          onSaveSnapshot={(tag) => activeProject && handleSaveSnapshot(activeProject, tag)}
          onExportProject={() => activeProject && handleOpenExportSheet(activeProject)}
          onTriggerImportConfig={() => configFileInputRef.current?.click()}
          onOpenDefaultsModal={() => setDefaultsModalOpen(true)}
          hasSelection={selectedIndex >= 0}
          canMoveUp={selectedIndex > 0}
          canMoveDown={
            Boolean(activeProject) &&
            selectedIndex >= 0 &&
            selectedIndex < activeProject!.items.length - 1
          }
          canUndo={undoStack.length > 0}
          canRedo={redoStack.length > 0}
          itemCount={activeProject?.items.length || 0}
          multiSelectMode={multiSelectMode}
          selectedCount={checkedIds.length}
          defaults={
            activeProject?.defaults || {
              transitionType: 'fade',
              transitionDuration: 1,
              imageStayDuration: 6,
              volume: 85,
              fitMode: 'contain',
              bgColor: '#000000',
            }
          }
          onUndo={handleUndo}
          onRedo={handleRedo}
          onAddVideo={() => studioRef.current?.triggerAddVideo()}
          onAddImage={() => studioRef.current?.triggerAddImage()}
          onAddBlank={() => studioRef.current?.triggerAddBlank()}
          onOpenImportModal={() => {
            setImportInsertIndex(null);
            setImportModalOpen(true);
          }}
          onOpenMediaLibrary={() => setMediaLibraryOpen(true)}
          onOpenInputSourcePanel={() => setInputSourcePanelOpen(true)}
          onMoveUp={() => studioRef.current?.triggerMoveUp()}
          onMoveDown={() => studioRef.current?.triggerMoveDown()}
          onDuplicate={() => studioRef.current?.triggerDuplicate()}
          onDelete={() => studioRef.current?.triggerDelete()}
          onToggleMultiSelect={() => {
            setMultiSelectMode((m) => !m);
            setCheckedIds([]);
          }}
          onOpenBatchModal={() => setBatchModalOpen(true)}
          onClearAll={() => commitProjectItems([])}
          onUpdateDefaults={handleUpdateDefaults}
          onApplyDefaultsAll={() =>
            activeProject && handleApplyDefaultsToAll(activeProject.defaults)
          }
          onSimulateTransition={() => studioRef.current?.triggerSimulateTransition()}
          onToggleFallbackTest={() => studioRef.current?.triggerToggleFallbackTest()}
          onStartRehearsalFromStart={() => {
            setRehearsalStartIndex(0);
            setViewMode('rehearsal');
          }}
          onStartRehearsalFromCurrent={() => {
            setRehearsalStartIndex(Math.max(0, selectedIndex));
            setViewMode('rehearsal');
          }}
          currentMode={appMode}
          connectionStatus={connectionStatus}
          rttMs={rttMs}
          bluetoothState={bluetoothState}
          screenCount={screenCount}
          onOpenConnectionModal={() => setConnectionModalOpen(true)}
          onSwitchMode={handleSwitchMode}
          onOpenStandbyModal={() => setStandbyModalOpen(true)}
          isLiveBroadcasting={isLiveBroadcasting}
          onStartLiveBroadcast={handleStartLiveBroadcast}
          onPushScreenStandby={() => {
            handleSendLivePatch({ status: 'standby', blackout: false }, 'director');
            showToast('大屏幕已切换待机画面');
          }}
          onOpenModelManagerModal={() => {
            setModelManagerTab('presets');
            setModelManagerOpen(true);
          }}
          onOpenServerUpdateModal={() => setServerUpdateModalOpen(true)}
          onOpenTerminalDevices={() => setViewMode('devices')}
          activeRecordingCount={activeRecordings.length}
          onOpenRecordings={() => openRecordingsPage(activeProject ? 'studio' : 'projects')}
        />
      )}

      {isRecordingsVisible ? (
        <RecordingsPage
          peers={peers}
          recordings={recordings}
          onBack={() => {
            if (recordingsReturnView === 'live' && activeProject) {
              setViewMode('live');
            } else if (activeProject) {
              setViewMode('studio');
            } else {
              setViewMode('projects');
            }
          }}
          onShowToast={showToast}
        />
      ) : isDevicesVisible ? (
        <TerminalDevicesPage
          peers={peers}
          hasActiveProgram={Boolean(activeProject && (selectedId || activeProject.items.length))}
          onBack={() => setViewMode(activeProject ? 'studio' : 'projects')}
          onAddSourceAsLayer={(src) => {
            handleAddLayerFromInputSource(src);
          }}
          onShowToast={showToast}
        />
      ) : isTasksVisible ? (
        <TaskQueuePage
          tasks={tasks}
          peers={peers}
          onBack={() => setViewMode(activeProject ? 'studio' : 'projects')}
          onOpenModelManager={() => {
            setModelManagerTab('presets');
            setModelManagerOpen(true);
          }}
          onShowToast={showToast}
        />
      ) : isLyricsVisible ? (
        <LyricTimelinePage
          mediaAssets={mediaAssets}
          serverUrl={serverUrl}
          hasActiveProject={Boolean(activeProject)}
          hasSelectedProgram={Boolean(selectedId || activeProject?.items.length)}
          peers={peers}
          tasks={tasks}
          onOpenTasksPage={() => setViewMode('tasks')}
          onPlaceLyricLayer={handlePlaceLyricLayer}
          onShowToast={showToast}
          onOpenModelManager={(tab = 'presets') => {
            setModelManagerTab(tab);
            setModelManagerOpen(true);
          }}
          onRegisterAssets={registerAssets}
        />
      ) : isLiveVisible && activeProject ? (
        <LiveControlPage
          project={activeProject}
          liveState={liveState}
          standbyConfig={standbyConfig}
          screenReport={screenReport}
          connectionStatus={connectionStatus}
          rttMs={rttMs}
          p2pReady={p2pReady}
          screenCount={screenCount}
          mediaRefreshKey={mediaRefreshKey}
          onSendLivePatch={(patch) => handleSendLivePatch(patch, 'director')}
          onOpenStandbyModal={() => setStandbyModalOpen(true)}
          onOpenConnectionModal={() => setConnectionModalOpen(true)}
          onPushProjectSync={() => {
            syncClient.pushProjects(projects);
            showToast('已同步最新方案至大屏幕');
          }}
          onBackToStudio={() => setViewMode('studio')}
          onOpenTerminalDevices={() => setViewMode('devices')}
          activeRecordings={activeRecordings}
          onOpenRecordings={() => openRecordingsPage('live')}
          onStopRecording={(id) => {
            syncClient.stopRecording(id);
            showToast('正在停止并导出视频');
          }}
        />
      ) : isRehearsalVisible && activeProject ? (
        <RehearsalPage
          items={activeProject.items}
          defaults={activeProject.defaults}
          initialIndex={rehearsalStartIndex}
          onBackToStudio={() => setViewMode('studio')}
        />
      ) : isStudioVisible && activeProject ? (
        <StudioPage
          ref={studioRef}
          items={activeProject.items}
          defaults={activeProject.defaults}
          selectedId={selectedId}
          onSelectId={setSelectedId}
          multiSelectMode={multiSelectMode}
          checkedIds={checkedIds}
          onToggleCheckId={(id) =>
            setCheckedIds((prev) =>
              prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
            )
          }
          onToggleMultiSelect={() => {
            setMultiSelectMode((m) => !m);
            setCheckedIds([]);
          }}
          canUndo={undoStack.length > 0}
          canRedo={redoStack.length > 0}
          onUndo={handleUndo}
          onRedo={handleRedo}
          onCommitItems={commitProjectItems}
          onRegisterAssets={registerAssets}
          onOpenImportModal={(idx) => {
            setImportInsertIndex(idx ?? null);
            setImportModalOpen(true);
          }}
          onOpenMediaLibrary={() => setMediaLibraryOpen(true)}
          onOpenInputSourcePanel={() => setInputSourcePanelOpen(true)}
          onOpenAssetPicker={handleOpenAssetPicker}
          onDropAssetOnStage={handleDropAssetOnStage}
          onDropInputSourceOnStage={handleDropInputSourceOnStage}
          onStartRehearsalAt={(idx) => {
            setRehearsalStartIndex(idx);
            setViewMode('rehearsal');
          }}
          onOpenBatchModal={() => setBatchModalOpen(true)}
        />
      ) : (
        <ProjectsPage
          projects={projects}
          activeProjectId={activeProjectId}
          onCreateProject={handleCreateProject}
          onOpenProject={handleOpenProject}
          onSaveSnapshot={handleSaveSnapshot}
          onDuplicateProject={handleDuplicateProject}
          onDeleteProject={handleDeleteProject}
          onExportProject={handleOpenExportSheet}
          onImportProjectFile={handleImportProjectFile}
        />
      )}

      {/* Desktop Modals */}
      <NewProjectModal
        open={newProjectModalOpen}
        onClose={() => setNewProjectModalOpen(false)}
        onCreate={handleCreateProject}
      />

      <Modal
        open={manageProjectsModalOpen}
        title="方案管理"
        onClose={() => setManageProjectsModalOpen(false)}
        maxWidthClass="max-w-5xl"
      >
        <ProjectsPage
          projects={projects}
          activeProjectId={activeProjectId}
          onCreateProject={handleCreateProject}
          onOpenProject={handleOpenProject}
          onSaveSnapshot={handleSaveSnapshot}
          onDuplicateProject={handleDuplicateProject}
          onDeleteProject={handleDeleteProject}
          onExportProject={handleOpenExportSheet}
          onImportProjectFile={handleImportProjectFile}
        />
      </Modal>

      <MediaLibraryModal
        open={mediaLibraryOpen}
        assets={mediaAssets}
        hasActiveProgram={Boolean(isStudioVisible && selectedId)}
        onClose={() => setMediaLibraryOpen(false)}
        onUploadFiles={handleUploadToLibrary}
        onRenameAsset={handleRenameAsset}
        onDeleteAsset={handleDeleteAsset}
        onAddLayerToCurrent={handleAddLayerFromAsset}
        onCreateProgramFromAsset={handleCreateProgramFromAsset}
        onTranscodeAsset={(asset) => void handleDispatchTranscodeAsset(asset)}
      />

      <AssetPickerDrawer
        open={assetPickerOpen}
        assets={mediaAssets}
        hasActiveProgram={Boolean(isStudioVisible && selectedId)}
        onClose={() => setAssetPickerOpen(false)}
        onUploadFiles={handleUploadToLibrary}
        onAddAssetsAsLayers={handleAddAssetsAsLayers}
        onCreateProgramFromAssets={handleCreateProgramsFromAssets}
        onOpenFullLibrary={() => setMediaLibraryOpen(true)}
      />

      <InputSourcePanel
        open={inputSourcePanelOpen}
        sources={inputSources}
        assets={mediaAssets}
        peers={peers}
        hasActiveProgram={Boolean(isStudioVisible && selectedId)}
        onClose={() => setInputSourcePanelOpen(false)}
        onAddSourceAsLayer={handleAddLayerFromInputSource}
        onCreateProgramFromSource={handleCreateProgramFromInputSource}
        onUploadToLibrary={handleUploadToLibrary}
        onOpenTerminalDevices={() => {
          setInputSourcePanelOpen(false);
          setViewMode('devices');
        }}
      />

      {activeProject && (
        <>
          <Modal
            open={importModalOpen}
            title="导入 PPTX / 批量媒体"
            onClose={() => {
              setImportModalOpen(false);
              setImportInsertIndex(null);
            }}
            maxWidthClass="max-w-5xl"
          >
            <ImportPage
              defaults={activeProject.defaults}
              onRegisterAssets={registerAssets}
              onImportProgramItems={handleImportItemsFromModal}
              onBackToStudio={() => {
                setImportModalOpen(false);
                setImportInsertIndex(null);
              }}
            />
          </Modal>

          <Modal
            open={defaultsModalOpen}
            title="默认模板设置"
            onClose={() => setDefaultsModalOpen(false)}
            maxWidthClass="max-w-2xl"
          >
            <DefaultsPage
              defaults={activeProject.defaults}
              itemCount={activeProject.items.length}
              onUpdateDefaults={handleUpdateDefaults}
              onApplyToAllItems={(d) => {
                handleApplyDefaultsToAll(d);
                setDefaultsModalOpen(false);
              }}
            />
          </Modal>

          <BatchEditModal
            open={batchModalOpen}
            selectedCount={checkedIds.length}
            defaults={activeProject.defaults}
            onClose={() => setBatchModalOpen(false)}
            onApplyTransition={handleBatchTransition}
            onApplyVolume={handleBatchVolume}
            onApplyAutoNext={handleBatchAutoNext}
            onBatchDelete={handleBatchDelete}
          />
        </>
      )}

      <ConnectionModal
        open={connectionModalOpen}
        serverUrl={serverUrl}
        connectionStatus={connectionStatus}
        rttMs={rttMs}
        p2pReady={p2pReady}
        bluetoothState={bluetoothState}
        peers={peers}
        currentMode={appMode}
        onClose={() => setConnectionModalOpen(false)}
        onSaveServerUrl={(nextUrl) => {
          setServerUrl(nextUrl);
          saveServerUrl(nextUrl);
        }}
        onSwitchMode={handleSwitchMode}
        onOpenServerUpdateModal={() => setServerUpdateModalOpen(true)}
        onOpenTerminalDevices={() => setViewMode('devices')}
      />

      <StandbyConfigModal
        open={standbyModalOpen}
        config={standbyConfig}
        onClose={() => setStandbyModalOpen(false)}
        onChange={handleUpdateStandbyConfig}
      />

      <ServerUpdateModal
        open={serverUpdateModalOpen}
        serverUrl={serverUrl}
        onClose={() => setServerUpdateModalOpen(false)}
      />

      <ModelManagerModal
        open={modelManagerOpen}
        initialTab={modelManagerTab}
        serverUrl={serverUrl}
        onClose={() => setModelManagerOpen(false)}
        onShowToast={showToast}
      />

      <ShowPackageSheet
        open={showPackageSheet.open}
        mode={showPackageSheet.mode}
        exportProject={showPackageSheet.project}
        importFile={showPackageSheet.file}
        allAssets={mediaAssets}
        allSongs={loadLyricSongs()}
        allSources={inputSources}
        standbyConfig={standbyConfig}
        appVersion="1.3.35"
        serverUrl={serverUrl}
        onClose={() => setShowPackageSheet((s) => ({ ...s, open: false }))}
        onImportCommitted={handleShowImportCommitted}
        onOpenImportedProject={handleOpenImportedProject}
      />

      {toastMsg && (
        <div className="fixed bottom-5 right-5 z-50 px-4 py-2.5 rounded-md bg-[#0F172A] dark:bg-[#F3F4F6] text-[#FFFFFF] dark:text-[#0F172A] text-xs font-medium border border-[#334155] dark:border-[#CBD5E1]">
          {toastMsg}
        </div>
      )}
    </div>
  );
}
