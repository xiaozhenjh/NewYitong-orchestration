import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
        : Math.max(0, Math.min(100, Math.round(progress * 10000) / 100));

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

export interface CharSpanPct {
  leftPct: number;
  rightPct: number;
}

export interface WipeKnot {
  t: number;
  pct: number;
}

interface ActiveLineMeasure {
  key: string;
  isWrapped: boolean;
  spans: CharSpanPct[];
  curve: WipeKnot[];
}

const MAX_BRIDGE_GAP_SEC = 0.85;

export function buildFallbackSpans(chars: LyricCharNode[]): CharSpanPct[] {
  if (chars.length === 0) return [];
  const weights = chars.map((ch) => {
    if (!ch.text) return 0.3;
    return Array.from(ch.text).reduce((sum, glyph) => {
      if (/\s/.test(glyph)) return sum + 0.35;
      return sum + (glyph.charCodeAt(0) > 127 ? 1 : 0.58);
    }, 0);
  });
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  let acc = 0;
  return weights.map((w) => {
    const leftPct = (acc / total) * 100;
    acc += w;
    const rightPct = (acc / total) * 100;
    return { leftPct, rightPct };
  });
}

export function buildSmoothLineWipeCurve(
  chars: LyricCharNode[],
  spans: CharSpanPct[]
): WipeKnot[] {
  if (chars.length === 0 || spans.length === 0) return [];

  const knots: WipeKnot[] = [];
  const pushKnot = (t: number, pct: number) => {
    const clampedPct = Math.max(0, Math.min(100, pct));
    if (knots.length === 0) {
      knots.push({ t, pct: clampedPct });
      return;
    }
    const prev = knots[knots.length - 1];
    if (t <= prev.t + 0.0005) {
      if (clampedPct > prev.pct) {
        prev.pct = clampedPct;
      }
      return;
    }
    knots.push({ t, pct: Math.max(prev.pct, clampedPct) });
  };

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const sp = spans[i] || { leftPct: 0, rightPct: 100 };
    const startT = Number.isFinite(ch.startSec) ? ch.startSec : 0;
    const rawEndT = Number.isFinite(ch.endSec) ? ch.endSec : startT + 0.12;
    const endT = Math.max(startT + 0.02, rawEndT);

    if (i === 0) {
      pushKnot(startT, sp.leftPct);
      pushKnot(endT, sp.rightPct);
      continue;
    }

    const prevEndT = knots[knots.length - 1].t;
    const prevRightPct = knots[knots.length - 1].pct;
    const gap = startT - prevEndT;

    if (gap > MAX_BRIDGE_GAP_SEC) {
      // Genuine long pause: stay steady until next glyph resumes
      pushKnot(startT, prevRightPct);
      pushKnot(endT, sp.rightPct);
    } else if (gap > 0.004) {
      // Short micro-gap / space: glide continuously across without freezing
      if (sp.leftPct > prevRightPct + 0.15) {
        pushKnot(startT, sp.leftPct);
      } else {
        // Adjacent glyphs with short gap: ease through the midpoint
        knots[knots.length - 1].t = prevEndT + gap * 0.35;
      }
      pushKnot(endT, sp.rightPct);
    } else {
      // Touching or slightly overlapping: continue seamlessly
      pushKnot(endT, sp.rightPct);
    }
  }

  return knots;
}

export function evaluateSmoothLineWipePct(curve: WipeKnot[], timeSec: number): number {
  if (curve.length === 0) return 0;
  if (timeSec <= curve[0].t) return 0;
  const last = curve[curve.length - 1];
  if (timeSec >= last.t) return 100;

  let lo = 0;
  let hi = curve.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (curve[mid].t <= timeSec) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const a = curve[lo];
  const b = curve[hi];
  const spanT = b.t - a.t;
  if (spanT <= 0.0001) return Math.round(b.pct * 1000) / 1000;
  const frac = Math.max(0, Math.min(1, (timeSec - a.t) / spanT));
  const pct = a.pct + (b.pct - a.pct) * frac;
  return Math.max(0, Math.min(100, Math.round(pct * 1000) / 1000));
}

export function computeSmoothCharProgress(
  chars: LyricCharNode[],
  charIdx: number,
  timeSec: number
): number {
  const ch = chars[charIdx];
  if (!ch) return 0;
  const startT = ch.startSec;
  let endT = Math.max(startT + 0.02, ch.endSec);
  if (charIdx + 1 < chars.length) {
    const nextStart = chars[charIdx + 1].startSec;
    const gap = nextStart - endT;
    if (gap > 0 && gap <= MAX_BRIDGE_GAP_SEC) {
      endT = nextStart;
    }
  }
  if (timeSec <= startT) return 0;
  if (timeSec >= endT) return 1;
  return Math.max(0, Math.min(1, (timeSec - startT) / Math.max(0.02, endT - startT)));
}

export function computeFallbackWipePct(
  spans: CharSpanPct[],
  activeCharIndex: number,
  activeCharProgress: number
): number {
  if (spans.length === 0) return 0;
  if (activeCharIndex < 0) return 0;
  if (activeCharIndex >= spans.length) return 100;
  const sp = spans[activeCharIndex];
  const prog = Math.max(0, Math.min(1, activeCharProgress));
  const pct = sp.leftPct + (sp.rightPct - sp.leftPct) * prog;
  return Math.max(0, Math.min(100, Math.round(pct * 1000) / 1000));
}

export interface MultiScrollLyricViewProps {
  lines: LyricLine[];
  activeLineIndex: number;
  activeCharIndex: number;
  activeCharProgress: number;
  currentTimeSec?: number;
  colors: LyricColors;
  fontSizePx: number;
  backgroundColor?: string;
  padding?: string;
  rowGapPx?: number;
  strokeFilter?: string;
  onLineClick?: (lineIndex: number, line: LyricLine) => void;
  className?: string;
}

export function MultiScrollLyricView({
  lines,
  activeLineIndex,
  activeCharIndex,
  activeCharProgress,
  currentTimeSec,
  colors,
  fontSizePx,
  backgroundColor = '#000000',
  padding = '12px 16px',
  rowGapPx,
  strokeFilter,
  onLineClick,
  className = '',
}: MultiScrollLyricViewProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const lineRefs = useRef<Array<HTMLDivElement | null>>([]);
  const activeMeasureRef = useRef<HTMLSpanElement | null>(null);
  const charSpanRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const prevActiveIdxRef = useRef<number>(-1);
  const [translateY, setTranslateY] = useState(0);
  const [shouldAnimate, setShouldAnimate] = useState(false);
  const [activeMeasure, setActiveMeasure] = useState<ActiveLineMeasure>({
    key: '',
    isWrapped: false,
    spans: [],
    curve: [],
  });

  const safeActiveIdx =
    lines.length > 0 ? Math.max(0, Math.min(lines.length - 1, activeLineIndex)) : -1;
  const activeLine = safeActiveIdx >= 0 ? lines[safeActiveIdx] : null;
  const activeLineText = activeLine ? activeLine.chars.map((c) => c.text).join('') : '';
  const activeLineTimeSig = activeLine
    ? activeLine.chars.map((c) => `${c.startSec}:${c.endSec}`).join('|')
    : '';
  const measureKey = activeLine
    ? `${activeLine.id}:${activeLineText}:${activeLineTimeSig}:${fontSizePx}`
    : '';
  const resolvedGap = rowGapPx ?? Math.max(6, Math.round(fontSizePx * 0.62));

  useLayoutEffect(() => {
    const computeOffset = (allowTransition: boolean) => {
      const viewport = viewportRef.current;
      if (!viewport || safeActiveIdx < 0) return;
      const activeEl = lineRefs.current[safeActiveIdx];
      if (!activeEl) return;
      const viewportCenter = viewport.clientHeight / 2;
      const lineCenter = activeEl.offsetTop + activeEl.offsetHeight / 2;
      setShouldAnimate(allowTransition);
      setTranslateY(Math.round((viewportCenter - lineCenter) * 10) / 10);
    };

    const prevIdx = prevActiveIdxRef.current;
    const isInitial = prevIdx < 0;
    const isJump = prevIdx >= 0 && Math.abs(safeActiveIdx - prevIdx) > 2;
    computeOffset(!isInitial && !isJump);
    prevActiveIdxRef.current = safeActiveIdx;

    const viewport = viewportRef.current;
    if (!viewport || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      computeOffset(false);
    });
    ro.observe(viewport);
    return () => ro.disconnect();
  }, [safeActiveIdx, lines.length, fontSizePx, resolvedGap]);

  // Measure normalized character horizontal bounds once per active line change or resize
  // (never inside the per-frame animation loop).
  useLayoutEffect(() => {
    const measureActiveLine = () => {
      if (!activeLine || activeLine.chars.length === 0) {
        setActiveMeasure({ key: '', isWrapped: false, spans: [], curve: [] });
        return;
      }

      const wrapper = activeMeasureRef.current;
      if (!wrapper) {
        const fb = buildFallbackSpans(activeLine.chars);
        setActiveMeasure({
          key: measureKey,
          isWrapped: false,
          spans: fb,
          curve: buildSmoothLineWipeCurve(activeLine.chars, fb),
        });
        return;
      }

      const wrapperRect = wrapper.getBoundingClientRect();
      if (wrapperRect.width <= 1) {
        const fb = buildFallbackSpans(activeLine.chars);
        setActiveMeasure({
          key: measureKey,
          isWrapped: false,
          spans: fb,
          curve: buildSmoothLineWipeCurve(activeLine.chars, fb),
        });
        return;
      }

      let firstCenterY: number | null = null;
      let firstH = Math.max(8, fontSizePx);
      let isWrapped = false;
      const spans: CharSpanPct[] = [];

      for (let i = 0; i < activeLine.chars.length; i++) {
        const el = charSpanRefs.current[i];
        const chText = activeLine.chars[i].text;
        if (!el) {
          spans.push({ leftPct: 0, rightPct: 0 });
          continue;
        }
        const rect = el.getBoundingClientRect();
        if (rect.width > 0) {
          const leftPct = ((rect.left - wrapperRect.left) / wrapperRect.width) * 100;
          const rightPct = ((rect.right - wrapperRect.left) / wrapperRect.width) * 100;
          spans.push({
            leftPct: Math.max(0, Math.min(100, leftPct)),
            rightPct: Math.max(0, Math.min(100, rightPct)),
          });

          if (chText.trim().length > 0 && rect.height > 0) {
            const centerY = rect.top + rect.height / 2;
            if (firstCenterY === null) {
              firstCenterY = centerY;
              firstH = rect.height;
            } else if (Math.abs(centerY - firstCenterY) > Math.max(6, firstH * 0.45)) {
              isWrapped = true;
            }
          }
        } else {
          const prevRight = i > 0 ? spans[i - 1].rightPct : 0;
          spans.push({ leftPct: prevRight, rightPct: prevRight });
        }
      }

      // If any span stayed completely collapsed, fall back to weighted estimates
      const hasValidSpan = spans.some((s) => s.rightPct - s.leftPct > 0.1);
      const finalSpans = hasValidSpan ? spans : buildFallbackSpans(activeLine.chars);

      setActiveMeasure({
        key: measureKey,
        isWrapped,
        spans: finalSpans,
        curve: buildSmoothLineWipeCurve(activeLine.chars, finalSpans),
      });
    };

    measureActiveLine();

    const viewport = viewportRef.current;
    if (!viewport || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measureActiveLine);
    ro.observe(viewport);
    return () => ro.disconnect();
  }, [measureKey, activeLine, fontSizePx]);

  const fallbackSpans = useMemo(
    () => (activeLine ? buildFallbackSpans(activeLine.chars) : []),
    [activeLine]
  );
  const fallbackCurve = useMemo(
    () => (activeLine ? buildSmoothLineWipeCurve(activeLine.chars, fallbackSpans) : []),
    [activeLine, fallbackSpans]
  );

  if (lines.length === 0) {
    return (
      <div
        ref={viewportRef}
        className={`w-full h-full flex items-center justify-center overflow-hidden select-none ${className}`}
        style={{ backgroundColor, padding }}
      />
    );
  }

  const measureReady = activeMeasure.key === measureKey && activeMeasure.spans.length > 0;
  const activeSpans = measureReady ? activeMeasure.spans : fallbackSpans;
  const activeCurve = measureReady ? activeMeasure.curve : fallbackCurve;
  const isActiveWrapped = measureReady && activeMeasure.isWrapped;

  let wipePct = 0;
  if (activeLine && activeLine.chars.length > 0) {
    if (activeLineIndex < 0) {
      wipePct = 0;
    } else if (typeof currentTimeSec === 'number' && Number.isFinite(currentTimeSec)) {
      wipePct = evaluateSmoothLineWipePct(activeCurve, currentTimeSec);
    } else {
      wipePct = computeFallbackWipePct(activeSpans, activeCharIndex, activeCharProgress);
    }
  }

  return (
    <div
      ref={viewportRef}
      className={`relative w-full h-full overflow-hidden select-none ${
        onLineClick ? '' : 'pointer-events-none'
      } ${className}`}
      style={{ backgroundColor, padding }}
    >
      <div
        className="absolute inset-x-0 top-0 flex flex-col items-center text-center"
        style={{
          paddingLeft: 'inherit',
          paddingRight: 'inherit',
          gap: `${resolvedGap}px`,
          transform: `translate3d(0, ${translateY}px, 0)`,
          transition: shouldAnimate
            ? 'transform 420ms cubic-bezier(0.22, 1, 0.36, 1)'
            : 'none',
          willChange: 'transform',
        }}
      >
        {lines.map((line, lineIdx) => {
          const dist = Math.abs(lineIdx - safeActiveIdx);
          const isCur = dist === 0;
          const opacity = dist === 0 ? 1 : dist === 1 ? 0.46 : dist === 2 ? 0.22 : 0;
          const scale = dist === 0 ? 1 : dist === 1 ? 0.92 : dist === 2 ? 0.86 : 0.82;
          const interactive = Boolean(onLineClick && dist <= 2);

          return (
            <div
              key={line.id}
              ref={(el) => {
                lineRefs.current[lineIdx] = el;
              }}
              role={interactive ? 'button' : undefined}
              tabIndex={interactive ? 0 : undefined}
              onClick={
                interactive
                  ? () => {
                      onLineClick?.(lineIdx, line);
                    }
                  : undefined
              }
              onKeyDown={
                interactive
                  ? (e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onLineClick?.(lineIdx, line);
                      }
                    }
                  : undefined
              }
              className={`w-full flex items-center justify-center leading-snug tracking-wide origin-center ${
                interactive ? 'cursor-pointer' : 'pointer-events-none'
              }`}
              style={{
                fontSize: `${fontSizePx}px`,
                fontWeight: isCur ? 600 : 400,
                opacity,
                transform: `scale(${scale})`,
                transition: shouldAnimate
                  ? 'opacity 360ms cubic-bezier(0.22, 1, 0.36, 1), transform 420ms cubic-bezier(0.22, 1, 0.36, 1)'
                  : 'none',
                filter: strokeFilter,
              }}
            >
              {isCur ? (
                <span
                  ref={(el) => {
                    activeMeasureRef.current = el;
                    if (el && charSpanRefs.current.length > line.chars.length) {
                      charSpanRefs.current.length = line.chars.length;
                    }
                  }}
                  className={`relative inline-block max-w-full leading-snug tracking-wide ${
                    isActiveWrapped ? 'whitespace-pre-wrap text-center' : 'whitespace-pre'
                  }`}
                >
                  {isActiveWrapped ? (
                    line.chars.map((ch, cIdx) => {
                      let charState: 'sung' | 'active' | 'upcoming' = 'upcoming';
                      let prog = 0;
                      if (activeLineIndex >= 0) {
                        if (typeof currentTimeSec === 'number' && Number.isFinite(currentTimeSec)) {
                          prog = computeSmoothCharProgress(line.chars, cIdx, currentTimeSec);
                          charState = prog >= 1 ? 'sung' : prog > 0 ? 'active' : 'upcoming';
                        } else if (cIdx < activeCharIndex) {
                          charState = 'sung';
                          prog = 1;
                        } else if (cIdx === activeCharIndex) {
                          charState = 'active';
                          prog = activeCharProgress;
                        }
                      }
                      const fillPct =
                        charState === 'sung'
                          ? 100
                          : charState === 'upcoming'
                            ? 0
                            : Math.max(0, Math.min(100, Math.round(prog * 1000) / 10));
                      return (
                        <span
                          key={ch.id}
                          ref={(el) => {
                            charSpanRefs.current[cIdx] = el;
                          }}
                          className="relative inline whitespace-pre"
                        >
                          <span style={{ color: colors.upcoming }}>{ch.text}</span>
                          {fillPct > 0 && (
                            <span
                              aria-hidden="true"
                              className="absolute inset-0 pointer-events-none select-none"
                              style={{
                                color: charState === 'sung' ? colors.sung : colors.active,
                                clipPath: `inset(0 ${100 - fillPct}% 0 0)`,
                                willChange: 'clip-path',
                              }}
                            >
                              {ch.text}
                            </span>
                          )}
                        </span>
                      );
                    })
                  ) : (
                    <>
                      <span style={{ color: colors.upcoming }}>
                        {line.chars.map((ch, cIdx) => (
                          <span
                            key={ch.id}
                            ref={(el) => {
                              charSpanRefs.current[cIdx] = el;
                            }}
                          >
                            {ch.text}
                          </span>
                        ))}
                      </span>
                      {wipePct > 0 && (
                        <span
                          aria-hidden="true"
                          className="absolute inset-0 pointer-events-none select-none whitespace-pre"
                          style={{
                            color: colors.active,
                            clipPath: `inset(0 ${Math.max(0, 100 - wipePct)}% 0 0)`,
                            willChange: 'clip-path',
                          }}
                        >
                          {activeLineText}
                        </span>
                      )}
                    </>
                  )}
                </span>
              ) : (
                <span style={{ color: colors.upcoming }} className="whitespace-pre-wrap">
                  {line.chars.map((c) => c.text).join('')}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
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
  const prevSeekSeqRef = useRef(seekSeq);
  const prevPlayingRef = useRef(isPlaying);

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

  // Keep stage clock anchor PLL-smoothed so periodic quantized stageTimeSec updates never snap mid-play
  useEffect(() => {
    const clamped = Math.max(0, stageTimeSec);
    const now = performance.now();
    const seekChanged = seekSeq !== prevSeekSeqRef.current;
    const playChanged = isPlaying !== prevPlayingRef.current;
    prevSeekSeqRef.current = seekSeq;
    prevPlayingRef.current = isPlaying;

    if (!isPlaying || seekChanged || playChanged) {
      stageAnchorRef.current = { timeSec: clamped, atMs: now };
      if (!isPlaying) {
        setRenderTimeSec(clamped);
      }
      return;
    }

    const elapsed = Math.max(0, Math.min(0.45, (now - stageAnchorRef.current.atMs) / 1000));
    const projectedNow = stageAnchorRef.current.timeSec + elapsed;
    const drift = clamped - projectedNow;
    if (Math.abs(drift) > 0.14) {
      stageAnchorRef.current = { timeSec: clamped, atMs: now };
    } else {
      stageAnchorRef.current = { timeSec: projectedNow + drift * 0.15, atMs: now };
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
    return (
      <div ref={containerRef} className="w-full h-full overflow-hidden">
        <MultiScrollLyricView
          lines={song.lines}
          activeLineIndex={pos.lineIndex}
          activeCharIndex={pos.charIndex}
          activeCharProgress={pos.charProgress}
          currentTimeSec={renderTimeSec}
          colors={colors}
          fontSizePx={scaledFontPx}
          backgroundColor={resolvedBg}
          padding={`${padY}px ${padX}px`}
          rowGapPx={Math.max(4, Math.round(scaledFontPx * 0.65))}
          strokeFilter={strokeFilter}
        />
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
