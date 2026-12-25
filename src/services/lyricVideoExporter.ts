import {
  LyricCharNode,
  LyricColors,
  LyricLine,
  LyricSong,
  LyricStylePreset,
} from '../types/program';
import { findActivePositionAtTime } from './lyricCodec';
import { getMediaObjectUrl, getMediaRecord } from './mediaStore';
import {
  buildFallbackSpans,
  buildSmoothLineWipeCurve,
  CharSpanPct,
  computeSmoothCharProgress,
  evaluateSmoothLineWipePct,
  WipeKnot,
} from '../components/LyricLayerView';

export type LyricVideoAudioMode = 'accompaniment' | 'vocal' | 'dual';
export type DualAudioMixMode = 'mix' | 'lr';
export type LyricVideoResolution = '720p' | '1080p' | 'portrait_1080p';
export type LyricVideoFps = 30 | 60;

export interface ResolutionSpec {
  id: LyricVideoResolution;
  label: string;
  width: number;
  height: number;
}

export const RESOLUTION_SPECS: Record<LyricVideoResolution, ResolutionSpec> = {
  '720p': { id: '720p', label: '720P 横屏', width: 1280, height: 720 },
  '1080p': { id: '1080p', label: '1080P 横屏', width: 1920, height: 1080 },
  portrait_1080p: { id: 'portrait_1080p', label: '1080P 竖屏', width: 1080, height: 1920 },
};

export interface AvailableAudioModes {
  hasAccompaniment: boolean;
  hasVocal: boolean;
  canDual: boolean;
  defaultMode: LyricVideoAudioMode | 'silent';
}

export function resolveAvailableAudioModes(song: LyricSong): AvailableAudioModes {
  const hasAccompaniment = Boolean(song.mediaId);
  const hasVocal = Boolean(song.vocalMediaId);
  const canDual = hasAccompaniment && hasVocal;
  let defaultMode: LyricVideoAudioMode | 'silent' = 'silent';
  if (canDual) {
    defaultMode = 'dual';
  } else if (hasVocal && song.activeAudioTrack === 'vocal') {
    defaultMode = 'vocal';
  } else if (hasAccompaniment) {
    defaultMode = 'accompaniment';
  } else if (hasVocal) {
    defaultMode = 'vocal';
  }
  return { hasAccompaniment, hasVocal, canDual, defaultMode };
}

export interface DecodedSongBuffers {
  accompaniment: AudioBuffer | null;
  vocal: AudioBuffer | null;
}

async function fetchMediaArrayBuffer(mediaId: string): Promise<ArrayBuffer> {
  const rec = await getMediaRecord(mediaId);
  if (rec?.blob) {
    return rec.blob.arrayBuffer();
  }
  const url = await getMediaObjectUrl(mediaId);
  if (!url) {
    throw new Error('音轨文件不存在');
  }
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`音轨读取失败 (${resp.status})`);
  }
  return resp.arrayBuffer();
}

export async function decodeSongAudioBuffers(
  song: LyricSong,
  audioMode: LyricVideoAudioMode | 'silent',
  audioCtx: AudioContext,
  overrideMediaIds?: { accompaniment?: string; vocal?: string }
): Promise<DecodedSongBuffers> {
  const accId = overrideMediaIds?.accompaniment ?? song.mediaId;
  const vocalId = overrideMediaIds?.vocal ?? song.vocalMediaId;

  const needAcc = audioMode === 'accompaniment' || audioMode === 'dual';
  const needVocal = audioMode === 'vocal' || audioMode === 'dual';

  let accompaniment: AudioBuffer | null = null;
  let vocal: AudioBuffer | null = null;

  const tasks: Promise<void>[] = [];

  if (needAcc && accId) {
    tasks.push(
      (async () => {
        const buf = await fetchMediaArrayBuffer(accId);
        accompaniment = await audioCtx.decodeAudioData(buf.slice(0));
      })()
    );
  }

  if (needVocal && vocalId) {
    tasks.push(
      (async () => {
        const buf = await fetchMediaArrayBuffer(vocalId);
        vocal = await audioCtx.decodeAudioData(buf.slice(0));
      })()
    );
  }

  await Promise.all(tasks);
  return { accompaniment, vocal };
}

function createMonoDownmixBuffer(audioCtx: AudioContext, source: AudioBuffer): AudioBuffer {
  const channels = source.numberOfChannels;
  if (channels <= 1) return source;
  const mono = audioCtx.createBuffer(1, source.length, source.sampleRate);
  const out = mono.getChannelData(0);
  const scale = 1 / channels;
  for (let ch = 0; ch < channels; ch++) {
    const data = source.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      out[i] += data[i] * scale;
    }
  }
  return mono;
}

export interface AudioGraphHandle {
  stop: () => void;
  sources: AudioBufferSourceNode[];
}

export function connectSongAudioGraph(
  audioCtx: AudioContext,
  buffers: DecodedSongBuffers,
  audioMode: LyricVideoAudioMode | 'silent',
  dualMixMode: DualAudioMixMode,
  offsetSec: number,
  durationSec: number,
  destination: AudioNode
): AudioGraphHandle {
  const sources: AudioBufferSourceNode[] = [];
  const safeOffset = Math.max(0, offsetSec);
  const safeDuration = Math.max(0.05, durationSec);
  const when = audioCtx.currentTime + 0.02;

  const startSource = (src: AudioBufferSourceNode, bufferDuration: number) => {
    if (safeOffset >= bufferDuration) return;
    const playLen = Math.min(safeDuration, Math.max(0.01, bufferDuration - safeOffset));
    src.start(when, safeOffset, playLen);
    sources.push(src);
  };

  if (audioMode === 'silent') {
    return { stop: () => {}, sources };
  }

  if (audioMode === 'accompaniment' && buffers.accompaniment) {
    const src = audioCtx.createBufferSource();
    src.buffer = buffers.accompaniment;
    const gain = audioCtx.createGain();
    gain.gain.value = 1;
    src.connect(gain);
    gain.connect(destination);
    startSource(src, buffers.accompaniment.duration);
  } else if (audioMode === 'vocal' && buffers.vocal) {
    const src = audioCtx.createBufferSource();
    src.buffer = buffers.vocal;
    const gain = audioCtx.createGain();
    gain.gain.value = 1;
    src.connect(gain);
    gain.connect(destination);
    startSource(src, buffers.vocal.duration);
  } else if (audioMode === 'dual') {
    if (dualMixMode === 'lr' && buffers.accompaniment && buffers.vocal) {
      // KTV stereo split: Left = Accompaniment (mono downmix), Right = Vocal (mono downmix)
      const accMono = createMonoDownmixBuffer(audioCtx, buffers.accompaniment);
      const vocalMono = createMonoDownmixBuffer(audioCtx, buffers.vocal);

      const merger = audioCtx.createChannelMerger(2);
      const masterGain = audioCtx.createGain();
      masterGain.gain.value = 1;
      merger.connect(masterGain);
      masterGain.connect(destination);

      const accSrc = audioCtx.createBufferSource();
      accSrc.buffer = accMono;
      accSrc.connect(merger, 0, 0);
      startSource(accSrc, accMono.duration);

      const vocalSrc = audioCtx.createBufferSource();
      vocalSrc.buffer = vocalMono;
      vocalSrc.connect(merger, 0, 1);
      startSource(vocalSrc, vocalMono.duration);
    } else {
      // Mixed stereo sum with compressor limiter to prevent clipping
      const compressor = audioCtx.createDynamicsCompressor();
      compressor.threshold.value = -3;
      compressor.knee.value = 12;
      compressor.ratio.value = 6;
      compressor.attack.value = 0.005;
      compressor.release.value = 0.1;
      compressor.connect(destination);

      if (buffers.accompaniment) {
        const accSrc = audioCtx.createBufferSource();
        accSrc.buffer = buffers.accompaniment;
        const accGain = audioCtx.createGain();
        accGain.gain.value = buffers.vocal ? 0.78 : 1;
        accSrc.connect(accGain);
        accGain.connect(compressor);
        startSource(accSrc, buffers.accompaniment.duration);
      }

      if (buffers.vocal) {
        const vocalSrc = audioCtx.createBufferSource();
        vocalSrc.buffer = buffers.vocal;
        const vocalGain = audioCtx.createGain();
        vocalGain.gain.value = buffers.accompaniment ? 0.85 : 1;
        vocalSrc.connect(vocalGain);
        vocalGain.connect(compressor);
        startSource(vocalSrc, buffers.vocal.duration);
      }
    }
  }

  return {
    sources,
    stop: () => {
      for (const s of sources) {
        try {
          s.stop();
        } catch {
          // Ignore already stopped source
        }
        try {
          s.disconnect();
        } catch {
          // Ignore disconnect errors
        }
      }
    },
  };
}

export interface LyricVideoRenderConfig {
  lines: LyricLine[];
  stylePreset: LyricStylePreset;
  colors: LyricColors;
  fontSize: number;
  bgColor: string;
  bgImage: HTMLImageElement | null;
  bgDimOpacity: number;
  textStroke: boolean;
  timeSec: number;
}

export interface LineMeasureCacheEntry {
  key: string;
  totalWidth: number;
  spans: CharSpanPct[];
  curve: WipeKnot[];
  charWidths: number[];
}

const FONT_FAMILY =
  '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", system-ui, -apple-system, sans-serif';

const LINE_TRANSITION_SEC = 0.42;

function easeOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - c, 3);
}

function getLineStartSec(line: LyricLine | undefined): number {
  if (!line || line.chars.length === 0) return 0;
  return Number.isFinite(line.chars[0].startSec) ? line.chars[0].startSec : 0;
}

function getLineMeasure(
  ctx: CanvasRenderingContext2D,
  line: LyricLine,
  font: string,
  cache: Map<string, LineMeasureCacheEntry>
): LineMeasureCacheEntry {
  const text = line.chars.map((c) => c.text).join('');
  const timeSig = line.chars.map((c) => `${c.startSec}:${c.endSec}`).join('|');
  const key = `${line.id}|${font}|${text}|${timeSig}`;
  const hit = cache.get(key);
  if (hit) return hit;

  ctx.save();
  ctx.font = font;
  const charWidths: number[] = [];
  let totalWidth = 0;
  for (let i = 0; i < line.chars.length; i++) {
    const w = ctx.measureText(line.chars[i].text).width;
    charWidths.push(w);
    totalWidth += w;
  }
  ctx.restore();

  let spans: CharSpanPct[];
  if (totalWidth > 0.5) {
    let acc = 0;
    spans = charWidths.map((w) => {
      const leftPct = (acc / totalWidth) * 100;
      acc += w;
      const rightPct = (acc / totalWidth) * 100;
      return { leftPct, rightPct };
    });
  } else {
    spans = buildFallbackSpans(line.chars);
  }

  const entry: LineMeasureCacheEntry = {
    key,
    totalWidth,
    spans,
    curve: buildSmoothLineWipeCurve(line.chars, spans),
    charWidths,
  };

  if (cache.size > 120) {
    cache.clear();
  }
  cache.set(key, entry);
  return entry;
}

function wrapCharsIntoRows(
  ctx: CanvasRenderingContext2D,
  chars: LyricCharNode[],
  maxWidth: number
): Array<{ startIdx: number; endIdx: number; width: number; text: string }> {
  const rows: Array<{ startIdx: number; endIdx: number; width: number; text: string }> = [];
  if (chars.length === 0) return rows;

  let startIdx = 0;
  let curText = '';
  let curWidth = 0;

  for (let i = 0; i < chars.length; i++) {
    const t = chars[i].text;
    const w = ctx.measureText(t).width;
    if (curText.length > 0 && curWidth + w > maxWidth) {
      rows.push({ startIdx, endIdx: i, width: curWidth, text: curText });
      startIdx = i;
      curText = t;
      curWidth = w;
    } else {
      curText += t;
      curWidth += w;
    }
  }
  if (curText.length > 0) {
    rows.push({ startIdx, endIdx: chars.length, width: curWidth, text: curText });
  }
  return rows;
}

function drawSolidCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  width: number,
  height: number
) {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  if (iw <= 0 || ih <= 0) return;
  const scale = Math.max(width / iw, height / ih);
  const dw = iw * scale;
  const dh = ih * scale;
  const dx = (width - dw) / 2;
  const dy = (height - dh) / 2;
  ctx.drawImage(img, dx, dy, dw, dh);
}

function applyTextShadow(ctx: CanvasRenderingContext2D, enabled: boolean, scale: number) {
  if (enabled) {
    ctx.shadowColor = 'rgba(0, 0, 0, 0.92)';
    ctx.shadowBlur = Math.max(2, 6 * scale);
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = Math.max(1, 2 * scale);
  } else {
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
  }
}

function drawSingleLineSmoothWipe(
  ctx: CanvasRenderingContext2D,
  line: LyricLine,
  centerX: number,
  centerY: number,
  maxWidth: number,
  fontSizePx: number,
  fontWeight: number,
  wipePct: number,
  timeSec: number,
  colors: LyricColors,
  textStroke: boolean,
  scale: number,
  measureCache: Map<string, LineMeasureCacheEntry>,
  isLineActive: boolean
) {
  const text = line.chars.map((c) => c.text).join('');
  if (!text) return;

  const font = `${fontWeight} ${fontSizePx}px ${FONT_FAMILY}`;
  ctx.font = font;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  const measure = getLineMeasure(ctx, line, font, measureCache);
  const lineHeight = fontSizePx * 1.42;

  if (measure.totalWidth <= maxWidth || line.chars.length <= 1) {
    const leftX = centerX - measure.totalWidth / 2;
    const topY = centerY - lineHeight / 2;

    applyTextShadow(ctx, textStroke, scale);
    ctx.fillStyle = colors.upcoming;
    ctx.fillText(text, leftX, centerY);

    if (isLineActive && wipePct > 0.01) {
      const clipW = measure.totalWidth * (Math.max(0, Math.min(100, wipePct)) / 100);
      ctx.save();
      ctx.beginPath();
      ctx.rect(leftX - 1, topY - 4, clipW + 2, lineHeight + 8);
      ctx.clip();
      ctx.fillStyle = colors.active;
      ctx.fillText(text, leftX, centerY);
      ctx.restore();
    }
    return;
  }

  // Long wrapped line: draw row-by-row with smooth per-character wipe
  const rows = wrapCharsIntoRows(ctx, line.chars, maxWidth);
  const totalH = rows.length * lineHeight;
  const firstRowCenterY = centerY - totalH / 2 + lineHeight / 2;

  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    const rowY = firstRowCenterY + r * lineHeight;
    let curX = centerX - row.width / 2;

    applyTextShadow(ctx, textStroke, scale);
    ctx.fillStyle = colors.upcoming;
    ctx.fillText(row.text, curX, rowY);

    if (isLineActive) {
      for (let i = row.startIdx; i < row.endIdx; i++) {
        const ch = line.chars[i];
        const cw = ctx.measureText(ch.text).width;
        const prog = computeSmoothCharProgress(line.chars, i, timeSec);
        if (prog > 0.001) {
          const fillColor = prog >= 0.999 ? colors.sung : colors.active;
          ctx.save();
          ctx.beginPath();
          ctx.rect(curX - 0.5, rowY - lineHeight / 2 - 2, cw * prog + 1, lineHeight + 4);
          ctx.clip();
          ctx.fillStyle = fillColor;
          ctx.fillText(ch.text, curX, rowY);
          ctx.restore();
        }
        curX += cw;
      }
    }
  }
}

export function renderLyricVideoFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  config: LyricVideoRenderConfig,
  measureCache: Map<string, LineMeasureCacheEntry> = new Map()
): void {
  const { lines, stylePreset, colors, fontSize, bgColor, bgImage, bgDimOpacity, textStroke, timeSec } =
    config;

  // Flat solid background (strictly no gradients)
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.fillStyle = bgColor || '#000000';
  ctx.fillRect(0, 0, width, height);

  if (bgImage) {
    drawSolidCoverImage(ctx, bgImage, width, height);
    if (bgDimOpacity > 0.001) {
      ctx.fillStyle = `rgba(0, 0, 0, ${Math.max(0, Math.min(0.92, bgDimOpacity))})`;
      ctx.fillRect(0, 0, width, height);
    }
  }

  if (lines.length === 0) {
    ctx.restore();
    return;
  }

  const isPortrait = height > width;
  const baseStageW = isPortrait ? 1080 : 1920;
  const scale = Math.max(0.2, width / baseStageW);
  const clampedFont = Math.max(20, Math.min(96, fontSize || 48));
  const scaledFontPx = Math.round(clampedFont * scale * (isPortrait ? 0.92 : 1.05));
  const maxWidth = width * (isPortrait ? 0.86 : 0.84);
  const centerX = width / 2;

  const pos = findActivePositionAtTime(lines, timeSec);
  const activeIdx = Math.max(0, Math.min(lines.length - 1, pos.lineIndex));
  const currentLine = lines[activeIdx];
  const nextLine = activeIdx + 1 < lines.length ? lines[activeIdx + 1] : null;
  const prevLine = activeIdx - 1 >= 0 ? lines[activeIdx - 1] : null;

  const evaluateWipe = (line: LyricLine, fontWeight: number, sizePx: number) => {
    if (pos.lineIndex < 0) return 0;
    const font = `${fontWeight} ${sizePx}px ${FONT_FAMILY}`;
    const measure = getLineMeasure(ctx, line, font, measureCache);
    return evaluateSmoothLineWipePct(measure.curve, timeSec);
  };

  if (stylePreset === 'multi_scroll') {
    const rowStep = Math.round(scaledFontPx * (isPortrait ? 2.15 : 2.0));
    const centerY = height / 2;

    // Deterministic smooth vertical slide between lines anchored to line start timestamp
    let smoothFocusIdx = activeIdx;
    if (activeIdx > 0 && pos.lineIndex >= 0) {
      const lineStart = getLineStartSec(lines[activeIdx]);
      const elapsedSinceSwitch = timeSec - lineStart;
      if (elapsedSinceSwitch >= 0 && elapsedSinceSwitch < LINE_TRANSITION_SEC) {
        const eased = easeOutCubic(elapsedSinceSwitch / LINE_TRANSITION_SEC);
        smoothFocusIdx = activeIdx - 1 + eased;
      }
    }

    const startDrawIdx = Math.max(0, activeIdx - 4);
    const endDrawIdx = Math.min(lines.length - 1, activeIdx + 4);

    for (let i = startDrawIdx; i <= endDrawIdx; i++) {
      const line = lines[i];
      const text = line.chars.map((c) => c.text).join('');
      if (!text) continue;

      const deltaFromFocus = i - smoothFocusIdx;
      const absDist = Math.abs(deltaFromFocus);
      let opacity = 0;
      if (absDist <= 1) {
        opacity = 1 - absDist * 0.54;
      } else if (absDist <= 2) {
        opacity = 0.46 - (absDist - 1) * 0.24;
      } else if (absDist <= 3) {
        opacity = 0.22 - (absDist - 2) * 0.22;
      }
      if (opacity <= 0.01) continue;

      let lineScale = 0.82;
      if (absDist <= 1) {
        lineScale = 1 - absDist * 0.08;
      } else if (absDist <= 2) {
        lineScale = 0.92 - (absDist - 1) * 0.06;
      }

      const lineY = centerY + deltaFromFocus * rowStep;
      const isCur = i === activeIdx;
      const lineFontPx = Math.round(scaledFontPx * lineScale);
      const lineWeight = isCur ? 600 : 400;

      ctx.save();
      ctx.globalAlpha = opacity;
      if (isCur) {
        const wipePct = evaluateWipe(line, lineWeight, lineFontPx);
        drawSingleLineSmoothWipe(
          ctx,
          line,
          centerX,
          lineY,
          maxWidth,
          lineFontPx,
          lineWeight,
          wipePct,
          timeSec,
          colors,
          textStroke,
          scale,
          measureCache,
          pos.lineIndex >= 0
        );
      } else {
        ctx.font = `${lineWeight} ${lineFontPx}px ${FONT_FAMILY}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        applyTextShadow(ctx, textStroke, scale);
        ctx.fillStyle = colors.upcoming;
        ctx.fillText(text, centerX, lineY, maxWidth);
      }
      ctx.restore();
    }
  } else if (stylePreset === 'karaoke_center') {
    const bigFont = Math.round(scaledFontPx * 1.24);
    const wipePct = evaluateWipe(currentLine, 700, bigFont);
    drawSingleLineSmoothWipe(
      ctx,
      currentLine,
      centerX,
      height / 2,
      maxWidth,
      bigFont,
      700,
      wipePct,
      timeSec,
      colors,
      textStroke,
      scale,
      measureCache,
      pos.lineIndex >= 0
    );
  } else if (stylePreset === 'bottom_bar') {
    const barFont = Math.round(scaledFontPx * 0.92);
    const barY = height * (isPortrait ? 0.8 : 0.84);
    const wipePct = evaluateWipe(currentLine, 700, barFont);
    drawSingleLineSmoothWipe(
      ctx,
      currentLine,
      centerX,
      barY,
      maxWidth,
      barFont,
      700,
      wipePct,
      timeSec,
      colors,
      textStroke,
      scale,
      measureCache,
      pos.lineIndex >= 0
    );
  } else {
    // dual_line
    const curFont = Math.round(scaledFontPx * 1.08);
    const nextFont = Math.round(curFont * 0.76);
    const gap = Math.round(curFont * 1.35);
    const wipePct = evaluateWipe(currentLine, 700, curFont);

    drawSingleLineSmoothWipe(
      ctx,
      currentLine,
      centerX,
      height / 2 - gap * 0.42,
      maxWidth,
      curFont,
      700,
      wipePct,
      timeSec,
      colors,
      textStroke,
      scale,
      measureCache,
      pos.lineIndex >= 0
    );

    const secondaryLine = nextLine || prevLine;
    if (secondaryLine) {
      const secText = secondaryLine.chars.map((c) => c.text).join('');
      ctx.save();
      ctx.globalAlpha = nextLine ? 0.72 : 0.55;
      ctx.font = `500 ${nextFont}px ${FONT_FAMILY}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      applyTextShadow(ctx, textStroke, scale);
      ctx.fillStyle = nextLine ? colors.upcoming : colors.sung;
      ctx.fillText(secText, centerX, height / 2 + gap * 0.58, maxWidth);
      ctx.restore();
    }
  }

  ctx.restore();
}

export function pickSupportedVideoMimeType(): { mimeType: string; extension: 'mp4' | 'webm' } {
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('当前浏览器不支持视频录制导出');
  }
  const candidates: Array<{ mimeType: string; extension: 'mp4' | 'webm' }> = [
    { mimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', extension: 'mp4' },
    { mimeType: 'video/mp4;codecs=avc1,mp4a', extension: 'mp4' },
    { mimeType: 'video/mp4', extension: 'mp4' },
    { mimeType: 'video/webm;codecs=vp9,opus', extension: 'webm' },
    { mimeType: 'video/webm;codecs=vp8,opus', extension: 'webm' },
    { mimeType: 'video/webm', extension: 'webm' },
  ];

  for (const c of candidates) {
    if (MediaRecorder.isTypeSupported(c.mimeType)) {
      return c;
    }
  }

  return { mimeType: '', extension: 'webm' };
}

export interface LyricVideoExportOptions {
  song: LyricSong;
  audioMode: LyricVideoAudioMode | 'silent';
  dualMixMode: DualAudioMixMode;
  resolution: LyricVideoResolution;
  fps: LyricVideoFps;
  stylePreset: LyricStylePreset;
  colors: LyricColors;
  fontSize: number;
  bgColor: string;
  bgImage: HTMLImageElement | null;
  bgDimOpacity: number;
  textStroke: boolean;
  startSec: number;
  endSec: number;
  overrideMediaIds?: { accompaniment?: string; vocal?: string };
}

export interface LyricVideoExportProgress {
  phase: 'preparing' | 'rendering' | 'finalizing';
  progress: number;
  currentSec: number;
  durationSec: number;
}

export interface LyricVideoExportResult {
  blob: Blob;
  mimeType: string;
  extension: 'mp4' | 'webm';
  durationSec: number;
  width: number;
  height: number;
  sizeBytes: number;
}

export interface LyricVideoExportHandle {
  promise: Promise<LyricVideoExportResult>;
  cancel: () => void;
}

export function startLyricVideoExport(
  options: LyricVideoExportOptions,
  callbacks?: {
    onProgress?: (p: LyricVideoExportProgress) => void;
    onPreviewFrame?: (canvas: HTMLCanvasElement, timeSec: number) => void;
  }
): LyricVideoExportHandle {
  let cancelled = false;
  let audioCtx: AudioContext | null = null;
  let audioGraph: AudioGraphHandle | null = null;
  let recorder: MediaRecorder | null = null;
  let stream: MediaStream | null = null;
  let rafId = 0;
  let timerId = 0;
  let rejectFn: ((err: Error) => void) | null = null;

  const cleanup = () => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (timerId) {
      window.clearInterval(timerId);
      timerId = 0;
    }
    if (audioGraph) {
      audioGraph.stop();
      audioGraph = null;
    }
    if (stream) {
      stream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // Ignore
        }
      });
      stream = null;
    }
    if (audioCtx) {
      void audioCtx.close().catch(() => {});
      audioCtx = null;
    }
  };

  const promise = new Promise<LyricVideoExportResult>(async (resolve, reject) => {
    rejectFn = reject;
    try {
      const spec = RESOLUTION_SPECS[options.resolution];
      const safeStart = Math.max(0, options.startSec);
      const safeEnd = Math.max(safeStart + 0.5, options.endSec);
      const targetDuration = safeEnd - safeStart;

      callbacks?.onProgress?.({
        phase: 'preparing',
        progress: 0,
        currentSec: safeStart,
        durationSec: targetDuration,
      });

      const { mimeType, extension } = pickSupportedVideoMimeType();

      const canvas = document.createElement('canvas');
      canvas.width = spec.width;
      canvas.height = spec.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('无法初始化画布');
      }

      const measureCache = new Map<string, LineMeasureCacheEntry>();

      const drawAt = (t: number) => {
        renderLyricVideoFrame(
          ctx,
          spec.width,
          spec.height,
          {
            lines: options.song.lines,
            stylePreset: options.stylePreset,
            colors: options.colors,
            fontSize: options.fontSize,
            bgColor: options.bgColor,
            bgImage: options.bgImage,
            bgDimOpacity: options.bgDimOpacity,
            textStroke: options.textStroke,
            timeSec: t,
          },
          measureCache
        );
        callbacks?.onPreviewFrame?.(canvas, t);
      };

      // Draw initial frame first
      drawAt(safeStart);

      const tracks: MediaStreamTrack[] = [];
      const canvasStream = canvas.captureStream(options.fps);
      canvasStream.getVideoTracks().forEach((t) => tracks.push(t));

      let buffers: DecodedSongBuffers = { accompaniment: null, vocal: null };
      if (options.audioMode !== 'silent') {
        const AudioCtxCtor =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtxCtor) {
          throw new Error('当前浏览器不支持音频合成');
        }
        audioCtx = new AudioCtxCtor();
        if (audioCtx.state === 'suspended') {
          await audioCtx.resume();
        }

        buffers = await decodeSongAudioBuffers(
          options.song,
          options.audioMode,
          audioCtx,
          options.overrideMediaIds
        );

        if (cancelled) {
          cleanup();
          reject(new Error('已取消'));
          return;
        }

        if (options.audioMode === 'accompaniment' && !buffers.accompaniment) {
          throw new Error('未找到伴奏音轨');
        }
        if (options.audioMode === 'vocal' && !buffers.vocal) {
          throw new Error('未找到原唱音轨');
        }
        if (options.audioMode === 'dual' && !buffers.accompaniment && !buffers.vocal) {
          throw new Error('未找到可用音轨');
        }

        const mediaDest = audioCtx.createMediaStreamDestination();
        mediaDest.stream.getAudioTracks().forEach((t) => tracks.push(t));

        stream = new MediaStream(tracks);
        const recOptions: MediaRecorderOptions = {
          videoBitsPerSecond: options.resolution === '720p' ? 4_500_000 : 8_000_000,
          audioBitsPerSecond: 192_000,
        };
        if (mimeType) recOptions.mimeType = mimeType;

        const chunks: BlobPart[] = [];
        recorder = new MediaRecorder(stream, recOptions);
        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) chunks.push(ev.data);
        };

        const stopped = new Promise<void>((res, rej) => {
          if (!recorder) return res();
          recorder.onstop = () => res();
          recorder.onerror = () => rej(new Error('录制编码失败'));
        });

        recorder.start(250);
        const startCtxTime = audioCtx.currentTime + 0.02;
        audioGraph = connectSongAudioGraph(
          audioCtx,
          buffers,
          options.audioMode,
          options.dualMixMode,
          safeStart,
          targetDuration,
          mediaDest
        );

        let finished = false;
        const finishExport = async () => {
          if (finished) return;
          finished = true;
          if (rafId) {
            cancelAnimationFrame(rafId);
            rafId = 0;
          }
          if (timerId) {
            window.clearInterval(timerId);
            timerId = 0;
          }
          if (cancelled) {
            if (recorder && recorder.state !== 'inactive') {
              try {
                recorder.stop();
              } catch {
                // Ignore
              }
            }
            cleanup();
            reject(new Error('已取消'));
            return;
          }
          drawAt(safeEnd);
          callbacks?.onProgress?.({
            phase: 'finalizing',
            progress: 100,
            currentSec: safeEnd,
            durationSec: targetDuration,
          });
          if (recorder && recorder.state !== 'inactive') {
            recorder.stop();
          }
          await stopped;
          const actualMime = recorder?.mimeType || mimeType || 'video/webm';
          const actualExt: 'mp4' | 'webm' = actualMime.includes('mp4') ? 'mp4' : extension;
          const blob = new Blob(chunks, { type: actualMime });
          cleanup();
          resolve({
            blob,
            mimeType: actualMime,
            extension: actualExt,
            durationSec: targetDuration,
            width: spec.width,
            height: spec.height,
            sizeBytes: blob.size,
          });
        };

        const step = () => {
          if (finished || cancelled) {
            void finishExport();
            return;
          }
          const elapsed = audioCtx ? Math.max(0, audioCtx.currentTime - startCtxTime) : 0;
          const curSec = Math.min(safeEnd, safeStart + elapsed);
          drawAt(curSec);
          callbacks?.onProgress?.({
            phase: 'rendering',
            progress: Math.min(99, Math.max(0, (elapsed / targetDuration) * 100)),
            currentSec: curSec,
            durationSec: targetDuration,
          });
          if (elapsed >= targetDuration) {
            void finishExport();
            return;
          }
          rafId = requestAnimationFrame(step);
        };

        rafId = requestAnimationFrame(step);
        timerId = window.setInterval(() => {
          if (finished || cancelled) return;
          const elapsed = audioCtx ? Math.max(0, audioCtx.currentTime - startCtxTime) : 0;
          if (elapsed >= targetDuration) {
            void finishExport();
          } else {
            drawAt(Math.min(safeEnd, safeStart + elapsed));
          }
        }, Math.max(20, Math.round(1000 / options.fps)));
      } else {
        // Silent video generation
        stream = new MediaStream(tracks);
        const recOptions: MediaRecorderOptions = {
          videoBitsPerSecond: options.resolution === '720p' ? 4_500_000 : 8_000_000,
        };
        if (mimeType) recOptions.mimeType = mimeType;

        const chunks: BlobPart[] = [];
        recorder = new MediaRecorder(stream, recOptions);
        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) chunks.push(ev.data);
        };

        const stopped = new Promise<void>((res, rej) => {
          if (!recorder) return res();
          recorder.onstop = () => res();
          recorder.onerror = () => rej(new Error('录制编码失败'));
        });

        recorder.start(250);
        const startMs = performance.now();
        let finished = false;

        const finishSilent = async () => {
          if (finished) return;
          finished = true;
          if (rafId) {
            cancelAnimationFrame(rafId);
            rafId = 0;
          }
          if (timerId) {
            window.clearInterval(timerId);
            timerId = 0;
          }
          if (cancelled) {
            if (recorder && recorder.state !== 'inactive') {
              try {
                recorder.stop();
              } catch {
                // Ignore
              }
            }
            cleanup();
            reject(new Error('已取消'));
            return;
          }
          drawAt(safeEnd);
          callbacks?.onProgress?.({
            phase: 'finalizing',
            progress: 100,
            currentSec: safeEnd,
            durationSec: targetDuration,
          });
          if (recorder && recorder.state !== 'inactive') {
            recorder.stop();
          }
          await stopped;
          const actualMime = recorder?.mimeType || mimeType || 'video/webm';
          const actualExt: 'mp4' | 'webm' = actualMime.includes('mp4') ? 'mp4' : extension;
          const blob = new Blob(chunks, { type: actualMime });
          cleanup();
          resolve({
            blob,
            mimeType: actualMime,
            extension: actualExt,
            durationSec: targetDuration,
            width: spec.width,
            height: spec.height,
            sizeBytes: blob.size,
          });
        };

        const step = () => {
          if (finished || cancelled) {
            void finishSilent();
            return;
          }
          const elapsed = (performance.now() - startMs) / 1000;
          const curSec = Math.min(safeEnd, safeStart + elapsed);
          drawAt(curSec);
          callbacks?.onProgress?.({
            phase: 'rendering',
            progress: Math.min(99, Math.max(0, (elapsed / targetDuration) * 100)),
            currentSec: curSec,
            durationSec: targetDuration,
          });
          if (elapsed >= targetDuration) {
            void finishSilent();
            return;
          }
          rafId = requestAnimationFrame(step);
        };

        rafId = requestAnimationFrame(step);
        timerId = window.setInterval(() => {
          if (finished || cancelled) return;
          const elapsed = (performance.now() - startMs) / 1000;
          if (elapsed >= targetDuration) {
            void finishSilent();
          } else {
            drawAt(Math.min(safeEnd, safeStart + elapsed));
          }
        }, Math.max(20, Math.round(1000 / options.fps)));
      }
    } catch (err) {
      cleanup();
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });

  return {
    promise,
    cancel: () => {
      cancelled = true;
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          // Ignore
        }
      }
      cleanup();
      if (rejectFn) {
        rejectFn(new Error('已取消'));
        rejectFn = null;
      }
    },
  };
}
