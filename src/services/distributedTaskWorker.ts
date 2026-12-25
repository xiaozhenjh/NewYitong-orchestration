import type { DistributedTask, LyricSong } from '../types/program';
import { createDefaultLyricColors } from './lyricCodec';
import { loadLyricSongs } from './lyricStore';
import { sharedLyricFollowEngine } from './lyricFollowEngine';
import {
  getMediaCompatKey,
  getMediaRecord,
  markPreferCompat,
  saveMediaBlob,
} from './mediaStore';
import { normalizeServerUrl } from './startupConfig';
import { IncomingTaskBlob, syncClient } from './syncClient';
import type { ModelPresetId } from '../workers/alignment.worker';

interface CachedTaskBlob {
  blob: Blob;
  fileName: string;
  mimeType: string;
  receivedAt: number;
}

class DistributedTaskWorker {
  private started = false;
  private getServerUrl: () => string = () => syncClient.getServerUrl();
  private inFlightTaskIds = new Set<string>();
  private canceledTaskIds = new Set<string>();
  private incomingBlobs = new Map<string, CachedTaskBlob>();
  private blobWaiters = new Map<string, Array<(blob: Blob | null) => void>>();
  private unsubs: Array<() => void> = [];
  private activeAbortControllers = new Map<string, AbortController>();

  start(getServerUrl?: () => string): void {
    if (getServerUrl) {
      this.getServerUrl = getServerUrl;
    }
    if (this.started) {
      this.reportCapabilities();
      return;
    }
    this.started = true;

    this.unsubs.push(
      syncClient.subscribeIncomingTaskBlobs((data) => {
        this.handleIncomingBlob(data);
      })
    );

    this.unsubs.push(
      sharedLyricFollowEngine.subscribeCapabilityChange(() => {
        this.reportCapabilities();
      })
    );

    this.unsubs.push(
      syncClient.subscribeTaskEvents((ev) => {
        if (ev.type === 'canceled' && ev.task) {
          this.handleTaskCanceled(ev.task.id);
          return;
        }
        if (ev.type === 'sync') {
          this.scanPendingTasks(ev.tasks);
          return;
        }
        if (ev.task && (ev.type === 'created' || ev.type === 'progress')) {
          this.maybeExecuteTask(ev.task);
        }
      })
    );

    // Check browser model cache without downloading anything over the network
    sharedLyricFollowEngine.checkBrowserCache();
    this.reportCapabilities();
    this.scanPendingTasks(syncClient.getTasks());
  }

  stop(): void {
    for (const unsub of this.unsubs) {
      try {
        unsub();
      } catch {
        // Ignore
      }
    }
    this.unsubs = [];
    for (const ctrl of this.activeAbortControllers.values()) {
      ctrl.abort();
    }
    this.activeAbortControllers.clear();
    this.started = false;
  }

  reportCapabilities(): void {
    const canTranscode =
      typeof MediaRecorder !== 'undefined' &&
      typeof HTMLCanvasElement !== 'undefined' &&
      typeof document !== 'undefined';
    syncClient.updateLocalCapabilities({
      modelsLoaded: sharedLyricFollowEngine.getAvailableModelPresets(),
      canTranscode,
      activeTasks: this.inFlightTaskIds.size,
    });
  }

  private handleIncomingBlob(data: IncomingTaskBlob): void {
    this.incomingBlobs.set(data.taskId, {
      blob: data.blob,
      fileName: data.fileName,
      mimeType: data.mimeType,
      receivedAt: Date.now(),
    });
    const waiters = this.blobWaiters.get(data.taskId);
    if (waiters) {
      this.blobWaiters.delete(data.taskId);
      for (const resolve of waiters) {
        resolve(data.blob);
      }
    }
  }

  private waitForIncomingBlob(taskId: string, timeoutMs: number): Promise<Blob | null> {
    const existing = this.incomingBlobs.get(taskId);
    if (existing) {
      return Promise.resolve(existing.blob);
    }
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        const list = this.blobWaiters.get(taskId);
        if (list) {
          this.blobWaiters.set(
            taskId,
            list.filter((fn) => fn !== onBlob)
          );
        }
        resolve(null);
      }, timeoutMs);

      const onBlob = (blob: Blob | null) => {
        window.clearTimeout(timer);
        resolve(blob);
      };

      const prev = this.blobWaiters.get(taskId) || [];
      this.blobWaiters.set(taskId, [...prev, onBlob]);
    });
  }

  private handleTaskCanceled(taskId: string): void {
    this.canceledTaskIds.add(taskId);
    const ctrl = this.activeAbortControllers.get(taskId);
    if (ctrl) {
      ctrl.abort();
      this.activeAbortControllers.delete(taskId);
    }
    this.incomingBlobs.delete(taskId);
  }

  private scanPendingTasks(tasks: DistributedTask[]): void {
    for (const task of tasks) {
      this.maybeExecuteTask(task);
    }
  }

  private maybeExecuteTask(task: DistributedTask): void {
    const myId = syncClient.getClientId();
    if (task.assignedNodeId !== myId) return;
    if (task.status !== 'pending' && task.status !== 'transferring') return;
    if (this.inFlightTaskIds.has(task.id) || this.canceledTaskIds.has(task.id)) return;

    this.inFlightTaskIds.add(task.id);
    this.reportCapabilities();

    const abortCtrl = new AbortController();
    this.activeAbortControllers.set(task.id, abortCtrl);

    const runPromise =
      task.type === 'align_offline'
        ? this.executeAlignTask(task, abortCtrl.signal)
        : this.executeTranscodeTask(task, abortCtrl.signal);

    void runPromise.finally(() => {
      this.inFlightTaskIds.delete(task.id);
      this.activeAbortControllers.delete(task.id);
      this.incomingBlobs.delete(task.id);
      this.reportCapabilities();
    });
  }

  private async acquireTaskMediaBlob(
    task: DistributedTask,
    signal: AbortSignal
  ): Promise<Blob | null> {
    const mediaId = task.payload.mediaId;

    // 1. Local IndexedDB cache
    if (mediaId) {
      try {
        const localRec = await getMediaRecord(mediaId);
        if (localRec?.blob) return localRec.blob;
      } catch {
        // Ignore IDB errors
      }
    }

    if (signal.aborted) return null;

    // 2. Incoming P2P DataChannel transfer (already arrived or arriving shortly)
    const cachedP2p = this.incomingBlobs.get(task.id);
    if (cachedP2p) return cachedP2p.blob;

    if (task.initiatorClientId !== syncClient.getClientId() && task.transport === 'webrtc') {
      const p2pBlob = await this.waitForIncomingBlob(task.id, 6000);
      if (p2pBlob) return p2pBlob;
    }

    if (signal.aborted) return null;

    // 3. Server temporary relay blob
    const relayed = await syncClient.fetchRelayedTaskBlob(task.id);
    if (relayed) return relayed;

    if (signal.aborted) return null;

    // 4. Server media library original file
    const base = normalizeServerUrl(this.getServerUrl());
    if (base && mediaId) {
      try {
        const resp = await fetch(`${base}/api/media/file/${encodeURIComponent(mediaId)}`, {
          signal,
        });
        if (resp.ok) {
          return await resp.blob();
        }
      } catch {
        // Ignore fetch errors
      }
    }

    return null;
  }

  private async executeAlignTask(task: DistributedTask, signal: AbortSignal): Promise<void> {
    const myId = syncClient.getClientId();
    syncClient.claimTask(task.id);
    syncClient.reportTaskProgress(task.id, {
      status: 'running',
      progress: 3,
      stageMessage: '准备原唱音频...',
      transport: task.initiatorClientId === myId ? 'local' : task.transport,
    });

    try {
      const blob = await this.acquireTaskMediaBlob(task, signal);
      if (signal.aborted || this.canceledTaskIds.has(task.id)) return;
      if (!blob) {
        syncClient.failTask(task.id, '未能获取原唱音频数据');
        return;
      }

      const requestedPreset = (task.payload.modelPresetId || 'builtin') as ModelPresetId;
      if (requestedPreset !== 'builtin') {
        const loaded = sharedLyricFollowEngine.loadLocalPresetIfCached(
          requestedPreset,
          this.getServerUrl()
        );
        if (!loaded) {
          // Do not auto-download over network; fail or wait only if already explicitly ready
          const current = sharedLyricFollowEngine.getModelStatus();
          if (current.stage !== 'ready' || current.presetId === 'builtin') {
            syncClient.failTask(task.id, `节点未缓存模型 ${requestedPreset}`);
            return;
          }
        } else {
          // Give worker a brief window to finish compiling local cached model if needed
          await this.waitForModelReady(requestedPreset, 25000, signal);
        }
      }

      if (signal.aborted || this.canceledTaskIds.has(task.id)) return;

      const songSnapshot =
        task.payload.song ||
        (task.payload.songId
          ? loadLyricSongs().find((s) => s.id === task.payload.songId)
          : null) ||
        null;

      const song: LyricSong = {
        id: task.payload.songId || songSnapshot?.id || task.id,
        title: task.payload.songTitle || songSnapshot?.title || task.title,
        durationSec: songSnapshot?.durationSec || 60,
        playbackLagMs: songSnapshot?.playbackLagMs ?? 120,
        stylePreset: songSnapshot?.stylePreset ?? 'dual_line',
        fontSize: songSnapshot?.fontSize ?? 42,
        colors: songSnapshot?.colors ?? createDefaultLyricColors(),
        lines: songSnapshot?.lines || [],
        updatedAt: new Date().toISOString(),
      };

      if (song.lines.length === 0) {
        syncClient.failTask(task.id, '歌词为空，无法打轴');
        return;
      }

      let lastReportedAt = 0;
      let lastReportedPct = -1;

      const res = await sharedLyricFollowEngine.runOfflineAlignment(blob, song, (pct, msg) => {
        if (signal.aborted || this.canceledTaskIds.has(task.id)) return;
        const now = Date.now();
        if (pct >= 100 || pct - lastReportedPct >= 4 || now - lastReportedAt > 600) {
          lastReportedAt = now;
          lastReportedPct = pct;
          syncClient.reportTaskProgress(task.id, {
            status: 'running',
            progress: Math.max(5, Math.min(99, Math.round(pct))),
            stageMessage: msg || '原唱对齐中...',
          });
        }
      });

      if (signal.aborted || this.canceledTaskIds.has(task.id)) return;

      syncClient.completeTask(
        task.id,
        {
          lines: res.lines,
          usedModelName: res.usedModelName,
          engine: res.engine,
        },
        `打轴完成 · ${res.usedModelName}`
      );
    } catch (err) {
      if (signal.aborted || this.canceledTaskIds.has(task.id)) return;
      syncClient.failTask(task.id, err instanceof Error ? err.message : '打轴执行失败');
    }
  }

  private waitForModelReady(
    targetPreset: ModelPresetId,
    timeoutMs: number,
    signal: AbortSignal
  ): Promise<void> {
    const status = sharedLyricFollowEngine.getModelStatus();
    if (status.stage === 'ready' && status.presetId === targetPreset) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        unsub();
        signal.removeEventListener('abort', finish);
        resolve();
      };
      const timer = window.setTimeout(finish, timeoutMs);
      const unsub = sharedLyricFollowEngine.subscribeModelStatus((ev) => {
        if (ev.stage === 'ready' || ev.stage === 'error') {
          finish();
        }
      });
      signal.addEventListener('abort', finish);
    });
  }

  private async executeTranscodeTask(task: DistributedTask, signal: AbortSignal): Promise<void> {
    const mediaId = task.payload.mediaId;
    if (!mediaId) {
      syncClient.failTask(task.id, '缺少媒体 ID');
      return;
    }

    syncClient.claimTask(task.id);
    syncClient.reportTaskProgress(task.id, {
      status: 'running',
      progress: 3,
      stageMessage: '拉取源视频...',
      transport: task.initiatorClientId === syncClient.getClientId() ? 'local' : task.transport,
    });

    try {
      const sourceBlob = await this.acquireTaskMediaBlob(task, signal);
      if (signal.aborted || this.canceledTaskIds.has(task.id)) return;
      if (!sourceBlob) {
        syncClient.failTask(task.id, '未能获取源视频文件');
        return;
      }

      let lastReportedAt = 0;
      const converted = await this.transcodeVideoInBrowser(sourceBlob, signal, (pct, msg) => {
        const now = Date.now();
        if (now - lastReportedAt > 500 || pct >= 90) {
          lastReportedAt = now;
          syncClient.reportTaskProgress(task.id, {
            status: 'running',
            progress: Math.max(5, Math.min(89, Math.round(pct))),
            stageMessage: msg,
          });
        }
      });

      if (signal.aborted || this.canceledTaskIds.has(task.id)) return;

      syncClient.reportTaskProgress(task.id, {
        status: 'running',
        progress: 92,
        stageMessage: '上传兼容视频...',
      });

      const ext = converted.mimeType.includes('mp4') ? 'mp4' : 'webm';
      const outputName = `${(task.payload.fileName || mediaId).replace(/\.[^.]+$/, '')}.compat.${ext}`;
      await saveMediaBlob(getMediaCompatKey(mediaId), converted.blob, outputName);
      markPreferCompat(mediaId);

      const base = normalizeServerUrl(this.getServerUrl());
      let compatStoredName: string | undefined;
      let outputUrl: string | undefined;

      if (base) {
        const resp = await fetch(`${base}/api/media/compat/${encodeURIComponent(mediaId)}`, {
          method: 'POST',
          headers: {
            'Content-Type': converted.mimeType,
            'X-File-Name': encodeURIComponent(outputName),
            'X-Client-Id': syncClient.getClientId(),
          },
          body: converted.blob,
          signal,
        });
        if (!resp.ok) {
          syncClient.failTask(task.id, `上传兼容文件失败 (HTTP ${resp.status})`);
          return;
        }
        const data = (await resp.json().catch(() => ({}))) as {
          compatStoredName?: string;
          outputUrl?: string;
        };
        compatStoredName = data.compatStoredName;
        outputUrl = data.outputUrl || `${base}/api/media/compat/${encodeURIComponent(mediaId)}`;
      }

      syncClient.completeTask(
        task.id,
        {
          compatStoredName,
          outputUrl,
        },
        '转码完成'
      );
    } catch (err) {
      if (signal.aborted || this.canceledTaskIds.has(task.id)) return;
      syncClient.failTask(task.id, err instanceof Error ? err.message : '浏览器转码失败');
    }
  }

  private async transcodeVideoInBrowser(
    sourceBlob: Blob,
    signal: AbortSignal,
    onProgress: (pct: number, msg: string) => void
  ): Promise<{ blob: Blob; mimeType: string }> {
    if (typeof MediaRecorder === 'undefined') {
      throw new Error('当前环境不支持 MediaRecorder');
    }

    const mimeCandidates = [
      'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
      'video/mp4',
      'video/webm;codecs=vp8,opus',
      'video/webm;codecs=vp9,opus',
      'video/webm',
    ];
    const selectedMime = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';
    if (!selectedMime) {
      throw new Error('当前浏览器无可用视频编码器');
    }

    const url = URL.createObjectURL(sourceBlob);
    const video = document.createElement('video');
    video.src = url;
    video.playsInline = true;
    video.crossOrigin = 'anonymous';
    video.muted = true;
    video.preload = 'auto';
    video.style.position = 'fixed';
    video.style.left = '-9999px';
    video.style.top = '-9999px';
    video.style.width = '1px';
    video.style.height = '1px';
    document.body.appendChild(video);

    let audioCtx: AudioContext | null = null;
    let rafId = 0;

    try {
      await new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => reject(new Error('视频解码超时')), 15000);
        const onAbort = () => {
          window.clearTimeout(timer);
          reject(new Error('任务已取消'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        video.onloadedmetadata = () => {
          window.clearTimeout(timer);
          signal.removeEventListener('abort', onAbort);
          resolve();
        };
        video.onerror = () => {
          window.clearTimeout(timer);
          signal.removeEventListener('abort', onAbort);
          reject(new Error('浏览器无法解码源视频'));
        };
      });

      const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
      const srcW = video.videoWidth || 1280;
      const srcH = video.videoHeight || 720;
      const scale = Math.min(1, 1920 / Math.max(srcW, srcH));
      const outW = Math.max(2, Math.round((srcW * scale) / 2) * 2);
      const outH = Math.max(2, Math.round((srcH * scale) / 2) * 2);

      const canvas = document.createElement('canvas');
      canvas.width = outW;
      canvas.height = outH;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('无法初始化画布编码管线');
      }

      const canvasStream = canvas.captureStream(30);
      try {
        const AudioCtor =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (AudioCtor) {
          audioCtx = new AudioCtor();
          const sourceNode = audioCtx.createMediaElementSource(video);
          const destNode = audioCtx.createMediaStreamDestination();
          sourceNode.connect(destNode);
          for (const track of destNode.stream.getAudioTracks()) {
            canvasStream.addTrack(track);
          }
          video.muted = false;
        }
      } catch {
        // Proceed with video-only stream if audio graph capture isn't supported
      }

      const chunks: BlobPart[] = [];
      const recorder = new MediaRecorder(canvasStream, {
        mimeType: selectedMime,
        videoBitsPerSecond: 4_000_000,
      });

      const resultPromise = new Promise<Blob>((resolve, reject) => {
        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) chunks.push(ev.data);
        };
        recorder.onerror = () => {
          reject(new Error('视频编码异常'));
        };
        recorder.onstop = () => {
          resolve(new Blob(chunks, { type: selectedMime.split(';')[0] || 'video/webm' }));
        };
      });

      const onAbort = () => {
        video.pause();
        if (recorder.state !== 'inactive') {
          recorder.stop();
        }
      };
      signal.addEventListener('abort', onAbort, { once: true });

      const drawFrame = () => {
        if (video.paused || video.ended || signal.aborted) return;
        ctx.drawImage(video, 0, 0, outW, outH);
        if (duration > 0) {
          const pct = Math.min(89, 5 + (video.currentTime / duration) * 84);
          onProgress(pct, `转码中 ${Math.round((video.currentTime / duration) * 100)}%`);
        }
        rafId = requestAnimationFrame(drawFrame);
      };

      onProgress(5, '启动浏览器编码...');
      recorder.start(250);
      await video.play();
      drawFrame();

      await new Promise<void>((resolve, reject) => {
        video.onended = () => resolve();
        video.onerror = () => reject(new Error('视频播放解码中断'));
        signal.addEventListener('abort', () => reject(new Error('任务已取消')), { once: true });
      });

      ctx.drawImage(video, 0, 0, outW, outH);
      if (recorder.state !== 'inactive') {
        recorder.stop();
      }
      signal.removeEventListener('abort', onAbort);

      const blob = await resultPromise;
      return {
        blob,
        mimeType: selectedMime.split(';')[0] || 'video/webm',
      };
    } finally {
      if (rafId) cancelAnimationFrame(rafId);
      try {
        video.pause();
        video.src = '';
        video.remove();
      } catch {
        // Ignore cleanup errors
      }
      if (audioCtx) {
        try {
          await audioCtx.close();
        } catch {
          // Ignore
        }
      }
      URL.revokeObjectURL(url);
    }
  }
}

export const distributedTaskWorker = new DistributedTaskWorker();
