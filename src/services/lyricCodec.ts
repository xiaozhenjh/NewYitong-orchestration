import {
  LyricCharNode,
  LyricColors,
  LyricLine,
  LyricSong,
  LyricStylePreset,
  createId,
} from '../types/program';

export const DEFAULT_LYRIC_COLORS: LyricColors = {
  upcoming: '#E2E8F0',
  active: '#38BDF8',
  sung: '#10B981',
  bg: '#080C14',
  bgTransparent: true,
  textStroke: true,
};

export function createDefaultLyricColors(): LyricColors {
  return { ...DEFAULT_LYRIC_COLORS };
}

export function parseLrcTimestamp(raw: string): number | null {
  const m = raw.trim().match(/^(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?$/);
  if (!m) return null;
  const mins = parseInt(m[1], 10);
  const secs = parseInt(m[2], 10);
  const fracRaw = m[3] || '0';
  const frac =
    fracRaw.length === 3
      ? parseInt(fracRaw, 10) / 1000
      : fracRaw.length === 2
        ? parseInt(fracRaw, 10) / 100
        : parseInt(fracRaw, 10) / 10;
  if (!Number.isFinite(mins) || !Number.isFinite(secs) || !Number.isFinite(frac)) {
    return null;
  }
  return Math.max(0, Math.round((mins * 60 + secs + frac) * 1000) / 1000);
}

export function formatLrcTimestamp(seconds: number, decimals: 2 | 3 = 2): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  const wholeSecs = Math.floor(rem);
  const fracScale = decimals === 3 ? 1000 : 100;
  let frac = Math.round((rem - wholeSecs) * fracScale);
  let adjMins = mins;
  let adjSecs = wholeSecs;
  if (frac >= fracScale) {
    frac = 0;
    adjSecs += 1;
    if (adjSecs >= 60) {
      adjSecs = 0;
      adjMins += 1;
    }
  }
  return `${String(adjMins).padStart(2, '0')}:${String(adjSecs).padStart(2, '0')}.${String(frac).padStart(decimals, '0')}`;
}

export function splitLyricTextToTokens(text: string): string[] {
  const tokens: string[] = [];
  const trimmed = text.trim();
  if (!trimmed) return tokens;

  // Match CJK characters individually, Latin/digit runs as words, or keep punctuation attached
  const re = /([\u4e00-\u9fff\u3400-\u4dbf]|[^\s\u4e00-\u9fff\u3400-\u4dbf]+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(trimmed)) !== null) {
    const token = match[1];
    if (!token) continue;
    // Attach short trailing CJK punctuation to previous token cleanly
    if (
      tokens.length > 0 &&
      /^[，。！？、；：,.!?;:~—…]+$/.test(token)
    ) {
      tokens[tokens.length - 1] += token;
    } else {
      tokens.push(token);
    }
  }
  return tokens;
}

function tokenWeight(token: string): number {
  const core = token.replace(/[，。！？、；：,.!?;:\s]/g, '');
  if (!core) return 0.5;
  if (/^[\u4e00-\u9fff\u3400-\u4dbf]$/.test(core)) return 1.0;
  // Multi-letter English/numeric words get slightly higher weight capped at 2.6
  return Math.min(2.6, Math.max(1.0, core.length * 0.42));
}

export function buildCharNodesForWindow(
  tokens: string[],
  startSec: number,
  endSec: number
): LyricCharNode[] {
  if (tokens.length === 0) return [];
  const safeStart = Math.max(0, startSec);
  const safeEnd = Math.max(safeStart + Math.max(0.25, tokens.length * 0.12), endSec);
  const span = safeEnd - safeStart;

  const weights = tokens.map(tokenWeight);
  const totalWeight = weights.reduce((acc, w) => acc + w, 0) || tokens.length;

  let cursor = safeStart;
  return tokens.map((text, idx) => {
    const share = (weights[idx] / totalWeight) * span;
    const nodeStart = Math.round(cursor * 1000) / 1000;
    cursor += share;
    const nodeEnd =
      idx === tokens.length - 1
        ? Math.round(safeEnd * 1000) / 1000
        : Math.round(Math.max(nodeStart + 0.06, cursor) * 1000) / 1000;

    return {
      id: createId('chr'),
      text,
      startSec: nodeStart,
      endSec: nodeEnd,
      minRate: 0.9,
      maxRate: 1.1,
      allowSkip: true,
      searchWindowSec: 2.5,
    };
  });
}

function parseEnhancedLineTokens(
  body: string,
  lineStartSec: number,
  offsetSec: number
): LyricCharNode[] | null {
  const enhancedRegex = /<(\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?)>([^<]*)/g;
  const segments: Array<{ time: number; text: string }> = [];
  const firstIdx = body.search(/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/);
  if (firstIdx < 0) return null;

  const leadingText = body.slice(0, firstIdx);
  if (leadingText.trim()) {
    segments.push({
      time: Math.max(0, lineStartSec),
      text: leadingText,
    });
  }

  let match: RegExpExecArray | null;
  while ((match = enhancedRegex.exec(body)) !== null) {
    const parsedTime = parseLrcTimestamp(match[1]);
    if (parsedTime === null) continue;
    const segText = match[2];
    if (segText.trim()) {
      segments.push({
        time: Math.max(0, parsedTime + offsetSec),
        text: segText,
      });
    }
  }
  if (segments.length === 0) return null;

  const nodes: LyricCharNode[] = [];
  for (let i = 0; i < segments.length; i++) {
    const cur = segments[i];
    const nextTime =
      i + 1 < segments.length ? Math.max(cur.time + 0.08, segments[i + 1].time) : cur.time + 0.45;
    const subTokens = splitLyricTextToTokens(cur.text);
    const subNodes = buildCharNodesForWindow(
      subTokens.length > 0 ? subTokens : [cur.text.trim()],
      Math.max(lineStartSec, cur.time),
      nextTime
    );
    nodes.push(...subNodes);
  }
  return nodes;
}

export function parseLrcToSong(
  lrcText: string,
  options?: {
    title?: string;
    artist?: string;
    durationSec?: number;
    stylePreset?: LyricStylePreset;
    mediaId?: string;
    mediaName?: string;
  }
): LyricSong {
  let title = options?.title?.trim() || '';
  let artist = options?.artist?.trim() || '';
  let offsetSec = 0;

  interface RawLine {
    time: number;
    body: string;
    sectionLabel?: string;
  }

  const rawEntries: RawLine[] = [];
  const rawLines = lrcText.replace(/\r\n/g, '\n').split('\n');

  for (const rawLine of rawLines) {
    const line = rawLine.trim();
    if (!line) continue;

    const metaTi = line.match(/^\[ti:(.*)\]$/i);
    if (metaTi) {
      if (!title) title = metaTi[1].trim();
      continue;
    }
    const metaAr = line.match(/^\[ar:(.*)\]$/i);
    if (metaAr) {
      if (!artist) artist = metaAr[1].trim();
      continue;
    }
    const metaOffset = line.match(/^\[offset:([+-]?\d+)\]$/i);
    if (metaOffset) {
      offsetSec = parseInt(metaOffset[1], 10) / 1000;
      continue;
    }
    if (/^\[(al|by|re|ve):.*\]$/i.test(line)) continue;

    const tagMatches = Array.from(line.matchAll(/\[(\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?)\]/g));
    const body = line.replace(/\[(\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?)\]/g, '').trim();
    if (!body) continue;

    // Optional inline section tag like 【副歌】 or [副歌]
    let sectionLabel: string | undefined;
    let cleanBody = body;
    const secMatch = body.match(/^(?:【([^】]+)】|#([^\s]+)\s+)/);
    if (secMatch) {
      sectionLabel = (secMatch[1] || secMatch[2] || '').trim() || undefined;
      cleanBody = body.slice(secMatch[0].length).trim();
    }

    if (tagMatches.length === 0) {
      // Plain text line fallback: space out by 3.5s
      const prevTime = rawEntries.length > 0 ? rawEntries[rawEntries.length - 1].time + 3.5 : 0;
      rawEntries.push({ time: prevTime, body: cleanBody || body, sectionLabel });
      continue;
    }

    for (const tm of tagMatches) {
      const ts = parseLrcTimestamp(tm[1]);
      if (ts !== null) {
        rawEntries.push({
          time: Math.max(0, Math.round((ts + offsetSec) * 1000) / 1000),
          body: cleanBody || body,
          sectionLabel,
        });
      }
    }
  }

  rawEntries.sort((a, b) => a.time - b.time);

  const lines: LyricLine[] = rawEntries.map((entry, idx) => {
    const nextStart =
      idx + 1 < rawEntries.length ? rawEntries[idx + 1].time : entry.time + 4.0;
    const lineEnd = Math.max(entry.time + 0.6, nextStart - 0.05);

    const enhanced = parseEnhancedLineTokens(entry.body, entry.time, offsetSec);
    const chars =
      enhanced && enhanced.length > 0
        ? enhanced
        : buildCharNodesForWindow(
            splitLyricTextToTokens(entry.body),
            entry.time,
            lineEnd
          );

    const actualEnd =
      chars.length > 0 ? Math.max(lineEnd, chars[chars.length - 1].endSec) : lineEnd;

    return {
      id: createId('line'),
      startSec: entry.time,
      endSec: Math.round(actualEnd * 1000) / 1000,
      sectionLabel: entry.sectionLabel || (idx === 0 ? '主歌' : undefined),
      allowSkip: true,
      chars,
    };
  });

  const lastEnd = lines.length > 0 ? lines[lines.length - 1].endSec : 0;
  const durationSec = Math.max(options?.durationSec || 0, Math.ceil(lastEnd + 2));

  return {
    id: createId('sng'),
    title: title || '未命名曲目',
    artist: artist || undefined,
    mediaId: options?.mediaId,
    mediaName: options?.mediaName,
    durationSec,
    stylePreset: options?.stylePreset || 'dual_line',
    fontSize: 42,
    colors: createDefaultLyricColors(),
    playbackLagMs: 120,
    lines,
    updatedAt: new Date().toISOString(),
  };
}

export function exportSongToStandardLrc(song: LyricSong): string {
  const out: string[] = [];
  if (song.title) out.push(`[ti:${song.title}]`);
  if (song.artist) out.push(`[ar:${song.artist}]`);
  for (const line of song.lines) {
    const ts = formatLrcTimestamp(line.startSec, 2);
    const text = line.chars.map((c) => c.text).join('');
    out.push(`[${ts}]${text}`);
  }
  return out.join('\n');
}

export function exportSongToEnhancedLrc(song: LyricSong): string {
  const out: string[] = [];
  if (song.title) out.push(`[ti:${song.title}]`);
  if (song.artist) out.push(`[ar:${song.artist}]`);
  for (const line of song.lines) {
    const lineTs = formatLrcTimestamp(line.startSec, 2);
    const body = line.chars
      .map((c) => `<${formatLrcTimestamp(c.startSec, 2)}>${c.text}`)
      .join('');
    out.push(`[${lineTs}]${body}`);
  }
  return out.join('\n');
}

export interface ActiveLyricPosition {
  lineIndex: number;
  charIndex: number;
  charProgress: number;
}

export function findActivePositionAtTime(
  lines: LyricLine[],
  timeSec: number
): ActiveLyricPosition {
  if (!lines || lines.length === 0) {
    return { lineIndex: -1, charIndex: -1, charProgress: 0 };
  }

  const t = Math.max(0, timeSec);
  let lineIndex = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (t < line.startSec) {
      if (i === 0) {
        return { lineIndex: 0, charIndex: -1, charProgress: 0 };
      }
      lineIndex = i - 1;
      break;
    }
    lineIndex = i;
    if (t <= line.endSec) {
      break;
    }
  }

  const activeLine = lines[lineIndex];
  if (!activeLine || activeLine.chars.length === 0) {
    return { lineIndex, charIndex: -1, charProgress: 0 };
  }

  if (t < activeLine.startSec) {
    return { lineIndex, charIndex: -1, charProgress: 0 };
  }

  let charIndex = 0;
  let charProgress = 0;

  for (let c = 0; c < activeLine.chars.length; c++) {
    const ch = activeLine.chars[c];
    if (t < ch.startSec) {
      return { lineIndex, charIndex: c - 1, charProgress: 1 };
    }
    charIndex = c;
    if (t <= ch.endSec) {
      const span = Math.max(0.02, ch.endSec - ch.startSec);
      charProgress = Math.max(0, Math.min(1, (t - ch.startSec) / span));
      return { lineIndex, charIndex, charProgress };
    }
  }

  return {
    lineIndex,
    charIndex: activeLine.chars.length - 1,
    charProgress: 1,
  };
}

export function nudgeCharTimestamp(
  line: LyricLine,
  charIndex: number,
  deltaSec: number
): LyricLine {
  const chars = line.chars.map((c) => ({ ...c }));
  if (charIndex < 0 || charIndex >= chars.length) return line;

  const target = chars[charIndex];
  const minSpan = 0.06;
  const prevEnd = charIndex > 0 ? chars[charIndex - 1].startSec + minSpan : 0;
  const nextLimit =
    charIndex + 1 < chars.length ? chars[charIndex + 1].endSec - minSpan : 36000;

  const newStart = Math.max(prevEnd, Math.min(nextLimit - minSpan, target.startSec + deltaSec));
  const span = Math.max(minSpan, target.endSec - target.startSec);
  const newEnd = Math.min(nextLimit, newStart + span);

  target.startSec = Math.round(newStart * 1000) / 1000;
  target.endSec = Math.round(Math.max(target.startSec + minSpan, newEnd) * 1000) / 1000;

  if (charIndex > 0 && chars[charIndex - 1].endSec > target.startSec) {
    chars[charIndex - 1].endSec = target.startSec;
  }

  const startSec = chars[0].startSec;
  const endSec = Math.max(line.endSec, chars[chars.length - 1].endSec);

  return {
    ...line,
    startSec,
    endSec,
    chars,
  };
}

export function createStarterLyricSong(): LyricSong {
  const sampleLrc = [
    '[ti:新艺通演播示范曲]',
    '[ar:现场声伴同步演示]',
    '[00:01.00]【主歌】今夜星光缓缓落入剧场舞台',
    '[00:05.20]每一句呼吸都牵动旋律节拍',
    '[00:09.60]【副歌】随你的声音推开光影与沧海',
    '[00:14.20]屏幕文字与伴奏在瞬间合拍',
  ].join('\n');
  return parseLrcToSong(sampleLrc, {
    durationSec: 22,
    stylePreset: 'dual_line',
  });
}
