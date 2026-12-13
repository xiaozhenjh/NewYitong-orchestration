import { useEffect, useMemo, useRef, useState } from 'react';
import {
  LyricCharNode,
  LyricColors,
  LyricLine,
  LyricSong,
  LyricStylePreset,
  LyricSyncSnapshot,
  ProgramLayer,
} from '../types/program';
import {
  createDefaultLyricColors,
  findActivePositionAtTime,
} from '../services/lyricCodec';
import {
  subscribeLyricSongs,
  subscribeLyricSyncSnapshot,
} from '../services/lyricStore';

interface LyricLayerViewProps {
  layer: ProgramLayer;
  isPlaying: boolean;
  stageTimeSec?: number;
  seekSeq?: number;
  lyricSyncMode?: 'live' | 'timeline';
}

function renderCharSpan(
  ch: LyricCharNode,
  charState: 'sung' | 'active' | 'upcoming',
  progress: number,
  colors: LyricColors
) {
  const fillPct =
    charState === 'sung'
      ? 100
      : charState === 'upcoming'
        ? 0
        : Math.max(0, Math.min(100, Math.round(progress * 100)));

  const fillColor = charState === 'sung' ? colors.sung : colors.active;

  return (
    <span key={ch.id} className="relative inline-block whitespace-pre">
      <span style={{ color: colors.upcoming }}>{ch.text}</span>
      {fillPct > 0 && (
        <span
          aria-hidden="true"
          className="absolute inset-0 pointer-events-none select-none"
          style={{
            color: fillColor,
            clipPath: `inset(0 ${100 - fillPct}% 0 0)`,
          }}
        >
          {ch.text}
        </span>
      )}
    </span>
  );
}

function renderLineChars(
  line: LyricLine,
  lineIdx: number,
  activeLineIndex: number,
  activeCharIndex: number,
  activeCharProgress: number,
  colors: LyricColors
) {
  return line.chars.map((ch, cIdx) => {
    let charState: 'sung' | 'active' | 'upcoming' = 'upcoming';
    let prog = 0;

    if (lineIdx < activeLineIndex) {
      charState = 'sung';
      prog = 1;
    } else if (lineIdx > activeLineIndex) {
      charState = 'upcoming';
      prog = 0;
    } else {
      if (cIdx < activeCharIndex) {
        charState = 'sung';
        prog = 1;
      } else if (cIdx === activeCharIndex) {
        charState = 'active';
        prog = activeCharProgress;
      } else {
        charState = 'upcoming';
        prog = 0;
      }
    }

    return renderCharSpan(ch, charState, prog, colors);
  });
}

export function LyricLayerView({
  layer,
  isPlaying,
  stageTimeSec = 0,
  seekSeq = 0,
  lyricSyncMode = 'timeline',
}: LyricLayerViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [songs, setSongs] = useState<LyricSong[]>([]);
  const [snapshot, setSnapshot] = useState<LyricSyncSnapshot | null>(null);
  const [renderTimeSec, setRenderTimeSec] = useState(stageTimeSec);

  const stageAnchorRef = useRef<{ timeSec: number; atMs: number }>({
    timeSec: stageTimeSec,
    atMs: performance.now(),
  });

  useEffect(() => {
    return subscribeLyricSongs(setSongs);
  }, []);

  useEffect(() => {
    return subscribeLyricSyncSnapshot((snap) => {
      setSnapshot(snap);
    });
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0) {
        setContainerWidth(rect.width);
      }
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const cfg = layer.lyricConfig;
  const song = useMemo(() => {
    if (cfg?.songId) {
      const stored = songs.find((s) => s.id === cfg.songId);
      if (stored) return stored;
      if (cfg.songSnapshot && cfg.songSnapshot.id === cfg.songId) {
        return cfg.songSnapshot;
      }
      return null;
    }
    return cfg?.songSnapshot ?? null;
  }, [cfg?.songId, cfg?.songSnapshot, songs]);

  // Keep stage clock anchor synchronized for smooth frame interpolation
  useEffect(() => {
    const clamped = Math.max(0, stageTimeSec);
    stageAnchorRef.current = {
      timeSec: clamped,
      atMs: performance.now(),
    };
    if (!isPlaying) {
      setRenderTimeSec(clamped);
    }
  }, [stageTimeSec, seekSeq, isPlaying]);

  const useLiveModelStream =
    lyricSyncMode === 'live' &&
    Boolean(song) &&
    Boolean(snapshot) &&
    snapshot!.songId === song!.id &&
    snapshot!.mode === 'following' &&
    snapshot!.playing;

  // High-FPS rendering clock:
  // - In 'live' mode with active vocal model ('following'): projects from real-time model snapshot.
  // - In 'timeline' mode or fallback/paused: strictly tracks pre-aligned axis via continuous 60fps rAF.
  useEffect(() => {
    if (!song) return;

    if (useLiveModelStream && snapshot) {
      let raf = 0;
      const tick = () => {
        const elapsedSinceTick = Math.max(0, (Date.now() - snapshot.sentAtMs) / 1000);
        const clampedElapsed = Math.min(0.42, elapsedSinceTick);
        const projected = Math.max(
          0,
          snapshot.virtualTimeSec + clampedElapsed * snapshot.playbackRate
        );
        setRenderTimeSec(projected);
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
      return () => cancelAnimationFrame(raf);
    }

    if (!isPlaying) {
      setRenderTimeSec(Math.max(0, stageAnchorRef.current.timeSec));
      return;
    }

    let raf = 0;
    const tick = (now: number) => {
      const elapsed = Math.min(0.45, Math.max(0, (now - stageAnchorRef.current.atMs) / 1000));
      setRenderTimeSec(Math.max(0, stageAnchorRef.current.timeSec + elapsed));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [
    song?.id,
    useLiveModelStream,
    snapshot?.virtualTimeSec,
    snapshot?.playbackRate,
    snapshot?.sentAtMs,
    snapshot?.mode,
    snapshot?.playing,
    isPlaying,
  ]);

  // Responsive typography scaled against 1920px stage baseline
  const layerWidthPct = Math.max(12, Math.min(100, layer.width || 84));
  const equivalentStageWidth =
    containerWidth > 0 ? containerWidth / (layerWidthPct / 100) : 1280;
  const scaleFactor = Math.max(0.1, equivalentStageWidth / 1920);

  if (!song || song.lines.length === 0) {
    return (
      <div
        ref={containerRef}
        className="w-full h-full flex items-center justify-center bg-[#080C14]/70 px-3 text-center select-none pointer-events-none"
      >
        <span
          className="text-[#94A3B8] font-medium truncate"
          style={{ fontSize: `${Math.max(10, Math.round(22 * scaleFactor))}px` }}
        >
          {layer.name} · 未绑定曲目
        </span>
      </div>
    );
  }

  const preset: LyricStylePreset = cfg?.stylePreset || song.stylePreset || 'dual_line';
  const baseFontPx = Math.max(20, Math.min(96, cfg?.fontSize || song.fontSize || 42));
  const scaledFontPx = Math.max(8, Math.round(baseFontPx * scaleFactor * 10) / 10);
  const padX = Math.max(4, Math.round(32 * scaleFactor));
  const padY = Math.max(2, Math.round(16 * scaleFactor));
  const rowGap = Math.max(2, Math.round(14 * scaleFactor));

  const colors: LyricColors = {
    ...createDefaultLyricColors(),
    ...song.colors,
    ...cfg?.colors,
  };

  const isBgTransparent =
    cfg?.bgTransparent !== undefined
      ? cfg.bgTransparent
      : colors.bgTransparent !== undefined
        ? colors.bgTransparent
        : colors.bg === 'transparent' || colors.bg === '#080C14';

  const resolvedBg = isBgTransparent ? 'transparent' : colors.bg || '#080C14';
  const useTextStroke =
    cfg?.textStroke !== undefined
      ? cfg.textStroke
      : colors.textStroke !== undefined
        ? colors.textStroke
        : true;

  const strokeFilter = useTextStroke
    ? 'drop-shadow(0 1px 2px rgba(0,0,0,0.96)) drop-shadow(0 0 4px rgba(0,0,0,0.88))'
    : undefined;

  const pos = findActivePositionAtTime(song.lines, renderTimeSec);
  const activeIdx = Math.max(0, pos.lineIndex);
  const currentLine = song.lines[activeIdx] || null;
  const nextLine = activeIdx + 1 < song.lines.length ? song.lines[activeIdx + 1] : null;
  const prevLine = activeIdx - 1 >= 0 ? song.lines[activeIdx - 1] : null;

  if (preset === 'bottom_bar') {
    return (
      <div
        ref={containerRef}
        className="w-full h-full flex flex-col items-center justify-center text-center select-none pointer-events-none overflow-hidden"
        style={{
          backgroundColor: resolvedBg,
          padding: `${padY}px ${padX}px`,
        }}
      >
        {currentLine && (
          <div
            className="w-full flex flex-wrap items-center justify-center font-bold tracking-wide leading-snug"
            style={{
              fontSize: `${Math.max(8, Math.round(scaledFontPx * 0.85 * 10) / 10)}px`,
              filter: strokeFilter,
            }}
          >
            {renderLineChars(
              currentLine,
              activeIdx,
              pos.lineIndex,
              pos.charIndex,
              pos.charProgress,
              colors
            )}
          </div>
        )}
      </div>
    );
  }

  if (preset === 'karaoke_center') {
    return (
      <div
        ref={containerRef}
        className="w-full h-full flex flex-col items-center justify-center text-center select-none pointer-events-none overflow-hidden"
        style={{
          backgroundColor: resolvedBg,
          padding: `${padY}px ${padX}px`,
        }}
      >
        {currentLine && (
          <div
            className="w-full flex flex-wrap items-center justify-center font-bold tracking-wide leading-tight"
            style={{
              fontSize: `${Math.max(9, Math.round(scaledFontPx * 1.15 * 10) / 10)}px`,
              filter: strokeFilter,
            }}
          >
            {renderLineChars(
              currentLine,
              activeIdx,
              pos.lineIndex,
              pos.charIndex,
              pos.charProgress,
              colors
            )}
          </div>
        )}
      </div>
    );
  }

  if (preset === 'multi_scroll') {
    const startWindow = Math.max(0, activeIdx - 2);
    const endWindow = Math.min(song.lines.length, startWindow + 5);
    const visibleLines = song.lines.slice(startWindow, endWindow);

    return (
      <div
        ref={containerRef}
        className="w-full h-full flex flex-col items-center justify-center text-center overflow-hidden select-none pointer-events-none"
        style={{
          backgroundColor: resolvedBg,
          padding: `${padY}px ${padX}px`,
          gap: `${Math.max(2, Math.round(rowGap * 0.78))}px`,
        }}
      >
        {visibleLines.map((line, offset) => {
          const lineIdx = startWindow + offset;
          const isCur = lineIdx === activeIdx;
          const lineFont = isCur
            ? scaledFontPx
            : Math.max(7, Math.round(scaledFontPx * 0.72 * 10) / 10);
          return (
            <div
              key={line.id}
              className="w-full flex flex-wrap items-center justify-center transition-opacity duration-200 leading-snug"
              style={{
                fontSize: `${lineFont}px`,
                fontWeight: isCur ? 700 : 500,
                opacity: isCur ? 1 : 0.68,
                filter: strokeFilter,
              }}
            >
              {renderLineChars(
                line,
                lineIdx,
                pos.lineIndex,
                pos.charIndex,
                pos.charProgress,
                colors
              )}
            </div>
          );
        })}
      </div>
    );
  }

  // Default: dual_line (2-line alternating teleprompter)
  return (
    <div
      ref={containerRef}
      className="w-full h-full flex flex-col items-center justify-center select-none pointer-events-none overflow-hidden"
      style={{
        backgroundColor: resolvedBg,
        padding: `${padY}px ${padX}px`,
        gap: `${rowGap}px`,
      }}
    >
      {currentLine && (
        <div
          className="w-full flex flex-wrap items-center justify-center text-center font-bold tracking-wide leading-snug"
          style={{
            fontSize: `${scaledFontPx}px`,
            filter: strokeFilter,
          }}
        >
          {renderLineChars(
            currentLine,
            activeIdx,
            pos.lineIndex,
            pos.charIndex,
            pos.charProgress,
            colors
          )}
        </div>
      )}
      {nextLine ? (
        <div
          className="w-full text-center font-medium leading-snug opacity-80 truncate"
          style={{
            fontSize: `${Math.max(7, Math.round(scaledFontPx * 0.74 * 10) / 10)}px`,
            color: colors.upcoming,
            filter: strokeFilter,
          }}
        >
          {nextLine.chars.map((c) => c.text).join('')}
        </div>
      ) : prevLine ? (
        <div
          className="w-full text-center font-medium leading-snug opacity-60 truncate"
          style={{
            fontSize: `${Math.max(7, Math.round(scaledFontPx * 0.74 * 10) / 10)}px`,
            color: colors.sung,
            filter: strokeFilter,
          }}
        >
          {prevLine.chars.map((c) => c.text).join('')}
        </div>
      ) : null}
    </div>
  );
}
