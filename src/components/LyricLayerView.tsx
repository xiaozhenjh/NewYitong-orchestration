import { useEffect, useState } from 'react';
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

export function LyricLayerView({ layer, isPlaying }: LyricLayerViewProps) {
  const [songs, setSongs] = useState<LyricSong[]>([]);
  const [snapshot, setSnapshot] = useState<LyricSyncSnapshot | null>(null);
  const [renderTimeSec, setRenderTimeSec] = useState(0);

  useEffect(() => {
    return subscribeLyricSongs(setSongs);
  }, []);

  useEffect(() => {
    return subscribeLyricSyncSnapshot((snap) => {
      setSnapshot(snap);
      if (snap) {
        setRenderTimeSec(snap.virtualTimeSec);
      }
    });
  }, []);

  const cfg = layer.lyricConfig;
  const song =
    songs.find((s) => s.id === cfg?.songId) ||
    (snapshot?.songId ? songs.find((s) => s.id === snapshot.songId) : undefined) ||
    songs[0] ||
    null;

  // High-FPS local interpolation synced to P2P Director ticks
  useEffect(() => {
    if (!song) return;
    if (!snapshot || !snapshot.playing || snapshot.songId !== song.id) {
      if (snapshot && snapshot.songId === song.id) {
        setRenderTimeSec(snapshot.virtualTimeSec);
      }
      return;
    }

    let raf = 0;
    const tick = () => {
      const elapsedSinceTick = Math.max(0, (Date.now() - snapshot.sentAtMs) / 1000);
      const clampedElapsed = Math.min(0.4, elapsedSinceTick);
      const projected = snapshot.virtualTimeSec + clampedElapsed * snapshot.playbackRate;
      setRenderTimeSec(projected);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [
    song?.id,
    snapshot?.songId,
    snapshot?.playing,
    snapshot?.virtualTimeSec,
    snapshot?.playbackRate,
    snapshot?.sentAtMs,
  ]);

  // Standalone fallback local timer if cue plays without an active Director follow session
  useEffect(() => {
    if (!song) return;
    if (snapshot?.playing && snapshot.songId === song.id) return;
    if (!isPlaying) return;

    const startedAt = performance.now();
    const baseTime = snapshot?.songId === song.id ? snapshot.virtualTimeSec : 0;
    let raf = 0;
    const tick = (now: number) => {
      setRenderTimeSec(baseTime + (now - startedAt) / 1000);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [isPlaying, song?.id, snapshot?.playing, snapshot?.songId]);

  if (!song || song.lines.length === 0) {
    return (
      <div className="w-full h-full flex items-center justify-center bg-[#080C14]/80 text-xs text-[#94A3B8]">
        {layer.name}
      </div>
    );
  }

  const preset: LyricStylePreset = cfg?.stylePreset || song.stylePreset || 'dual_line';
  const fontSize = Math.max(20, Math.min(96, cfg?.fontSize || song.fontSize || 42));
  const colors: LyricColors = {
    ...createDefaultLyricColors(),
    ...song.colors,
    ...cfg?.colors,
  };

  const pos = findActivePositionAtTime(song.lines, renderTimeSec);
  const activeIdx = Math.max(0, pos.lineIndex);
  const currentLine = song.lines[activeIdx] || null;
  const nextLine = activeIdx + 1 < song.lines.length ? song.lines[activeIdx + 1] : null;
  const prevLine = activeIdx - 1 >= 0 ? song.lines[activeIdx - 1] : null;

  if (preset === 'bottom_bar') {
    return (
      <div
        className="w-full h-full flex flex-col items-center justify-center px-6 py-3 text-center select-none pointer-events-none"
        style={{ backgroundColor: colors.bg }}
      >
        {currentLine && (
          <div
            className="font-bold tracking-wide leading-snug"
            style={{ fontSize: `${Math.round(fontSize * 0.85)}px` }}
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
        className="w-full h-full flex flex-col items-center justify-center px-8 py-6 text-center select-none pointer-events-none"
        style={{ backgroundColor: colors.bg }}
      >
        {currentLine && (
          <div
            className="font-bold tracking-wide leading-tight"
            style={{ fontSize: `${Math.round(fontSize * 1.15)}px` }}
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
        className="w-full h-full flex flex-col items-center justify-center gap-3 px-8 py-4 text-center overflow-hidden select-none pointer-events-none"
        style={{ backgroundColor: colors.bg }}
      >
        {visibleLines.map((line, offset) => {
          const lineIdx = startWindow + offset;
          const isCur = lineIdx === activeIdx;
          return (
            <div
              key={line.id}
              className="transition-opacity duration-200 leading-snug"
              style={{
                fontSize: `${isCur ? fontSize : Math.round(fontSize * 0.72)}px`,
                fontWeight: isCur ? 700 : 500,
                opacity: isCur ? 1 : 0.62,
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
      className="w-full h-full flex flex-col items-center justify-center gap-4 px-8 py-5 select-none pointer-events-none"
      style={{ backgroundColor: colors.bg }}
    >
      {currentLine && (
        <div
          className="w-full text-center font-bold tracking-wide leading-snug"
          style={{ fontSize: `${fontSize}px` }}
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
          className="w-full text-center font-medium leading-snug opacity-75"
          style={{
            fontSize: `${Math.round(fontSize * 0.74)}px`,
            color: colors.upcoming,
          }}
        >
          {nextLine.chars.map((c) => c.text).join('')}
        </div>
      ) : prevLine ? (
        <div
          className="w-full text-center font-medium leading-snug opacity-55"
          style={{
            fontSize: `${Math.round(fontSize * 0.74)}px`,
            color: colors.sung,
          }}
        >
          {prevLine.chars.map((c) => c.text).join('')}
        </div>
      ) : null}
    </div>
  );
}
