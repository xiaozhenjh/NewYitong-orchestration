import React, { useEffect, useId, useRef } from 'react';
import type {
  ChartConfig,
  PptHyperlinkAction,
  ProgramLayer,
  RichTextParagraph,
  ShapeConfig,
  ShapeGradientStop,
  TableConfig,
} from '../types/program';

export function formatGradientCss(
  grad?: { type: 'linear' | 'radial'; angleDeg: number; stops: ShapeGradientStop[] }
): string | undefined {
  if (!grad || !grad.stops || grad.stops.length === 0) return undefined;
  const stopsCss = grad.stops
    .map((s) => {
      const c =
        s.alpha !== undefined && s.alpha < 1 && s.color.startsWith('#') && s.color.length === 7
          ? hexToRgba(s.color, s.alpha)
          : s.color;
      return `${c} ${Math.max(0, Math.min(100, s.pos))}%`;
    })
    .join(', ');
  if (grad.type === 'radial') {
    return `radial-gradient(circle at center, ${stopsCss})`;
  }
  return `linear-gradient(${grad.angleDeg}deg, ${stopsCss})`;
}

export function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return hex;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
}

export interface RichTextViewProps {
  paragraphs: RichTextParagraph[];
  scaleFactor: number;
  defaultColor?: string;
  defaultFontSize?: number;
  defaultAlign?: 'left' | 'center' | 'right' | 'justify';
  defaultBold?: boolean;
  defaultItalic?: boolean;
  defaultUnderline?: boolean;
  defaultFontFamily?: string;
  defaultLineHeight?: number;
  editable?: boolean;
  onHyperlink?: (action: PptHyperlinkAction) => void;
}

export const RichTextView: React.FC<RichTextViewProps> = ({
  paragraphs,
  scaleFactor,
  defaultColor = '#FFFFFF',
  defaultFontSize = 24,
  defaultAlign = 'left',
  defaultBold = false,
  defaultItalic = false,
  defaultUnderline = false,
  defaultFontFamily,
  defaultLineHeight = 1.25,
  editable = false,
  onHyperlink,
}) => {
  const scale = Math.max(0.12, scaleFactor || 1);
  return (
    <div className="w-full flex flex-col justify-center">
      {paragraphs.map((p, pIdx) => {
        const align = p.align || defaultAlign;
        const textAlignClass =
          align === 'center'
            ? 'text-center'
            : align === 'right'
              ? 'text-right'
              : align === 'justify'
                ? 'text-justify'
                : 'text-left';
        const indentPx = p.level ? p.level * 20 * scale : 0;
        const marginTopPx = p.spaceBefore ? p.spaceBefore * scale : 0;
        const marginBottomPx = p.spaceAfter ? p.spaceAfter * scale : 0;
        const lineHeight = p.lineHeight || defaultLineHeight || 1.25;
        const isEmpty =
          p.runs.length === 0 || p.runs.every((r) => !r.text || r.text === '');
        if (isEmpty) {
          return (
            <div
              key={pIdx}
              style={{
                minHeight: `${Math.max(6, defaultFontSize * 0.75 * scale)}px`,
                marginTop: `${marginTopPx}px`,
                marginBottom: `${marginBottomPx}px`,
              }}
            />
          );
        }
        return (
          <div
            key={pIdx}
            className={`break-words whitespace-pre-wrap ${textAlignClass}`}
            style={{
              paddingLeft: indentPx > 0 ? `${indentPx}px` : undefined,
              marginTop: marginTopPx > 0 ? `${marginTopPx}px` : undefined,
              marginBottom: marginBottomPx > 0 ? `${marginBottomPx}px` : undefined,
              lineHeight,
              fontFamily: defaultFontFamily || undefined,
            }}
          >
            {p.bullet ? (
              <span
                className="mr-1.5 inline-block select-none"
                style={{
                  color: p.runs[0]?.color || defaultColor,
                  fontSize: `${Math.max(8, (p.runs[0]?.fontSize || defaultFontSize) * scale)}px`,
                }}
              >
                {p.bullet}
              </span>
            ) : null}
            {p.runs.map((run, rIdx) => {
              const fontSizePx = Math.max(8, (run.fontSize || defaultFontSize) * scale);
              const color = run.color || defaultColor;
              const bold = run.bold ?? defaultBold;
              const italic = run.italic ?? defaultItalic;
              const underline = run.underline ?? defaultUnderline;
              const strike = Boolean(run.strike);
              const isLink = Boolean(
                run.hlinkAction && run.hlinkAction.kind !== 'none'
              );
              const hasSup = (run.baseline || 0) > 0;
              const hasSub = (run.baseline || 0) < 0;
              const decorations: string[] = [];
              if (underline || (isLink && !editable)) decorations.push('underline');
              if (strike) decorations.push('line-through');

              const style: React.CSSProperties = {
                color: color,
                fontSize: `${fontSizePx}px`,
                fontFamily: run.fontFamily || defaultFontFamily || undefined,
                fontWeight: bold ? 700 : 400,
                fontStyle: italic ? 'italic' : 'normal',
                textDecoration: decorations.length > 0 ? decorations.join(' ') : 'none',
                verticalAlign: hasSup ? 'super' : hasSub ? 'sub' : undefined,
                cursor: isLink && !editable ? 'pointer' : undefined,
              };

              if (isLink && !editable && run.hlinkAction) {
                return (
                  <span
                    key={rIdx}
                    style={style}
                    onClick={(e) => {
                      e.stopPropagation();
                      onHyperlink?.(run.hlinkAction!);
                    }}
                  >
                    {run.text}
                  </span>
                );
              }
              return (
                <span key={rIdx} style={style}>
                  {run.text}
                </span>
              );
            })}
          </div>
        );
      })}
    </div>
  );
};

function renderPresetShapeSvgElement(
  config: ShapeConfig,
  fillVal: string,
  fillOpacity: number,
  strokeVal: string,
  strokeWidth: number,
  dashArray: string | undefined,
  markerStart: string | undefined,
  markerEnd: string | undefined
): React.ReactNode {
  const commonProps = {
    fill: fillVal,
    fillOpacity,
    stroke: strokeWidth > 0 ? strokeVal : 'none',
    strokeWidth: strokeWidth > 0 ? strokeWidth : 0,
    strokeDasharray: dashArray,
    vectorEffect: 'non-scaling-stroke' as const,
  };

  if (config.preset === 'custom' && config.svgPath) {
    return <path d={config.svgPath} {...commonProps} strokeLinejoin="round" strokeLinecap="round" />;
  }

  switch (config.preset) {
    case 'line':
      return (
        <line
          x1="2"
          y1="50"
          x2="98"
          y2="50"
          stroke={strokeVal === 'none' ? '#FFFFFF' : strokeVal}
          strokeWidth={Math.max(1, strokeWidth)}
          strokeDasharray={dashArray}
          markerStart={markerStart}
          markerEnd={markerEnd}
          vectorEffect="non-scaling-stroke"
        />
      );
    case 'rect':
      return <rect x="1" y="1" width="98" height="98" {...commonProps} />;
    case 'roundRect': {
      const r = Math.max(0, Math.min(48, config.roundRadius ?? 12));
      return <rect x="1" y="1" width="98" height="98" rx={r} ry={r} {...commonProps} />;
    }
    case 'ellipse':
      return <ellipse cx="50" cy="50" rx="49" ry="49" {...commonProps} />;
    case 'triangle':
      return <polygon points="50,2 98,98 2,98" {...commonProps} strokeLinejoin="round" />;
    case 'rtTriangle':
      return <polygon points="2,2 98,98 2,98" {...commonProps} strokeLinejoin="round" />;
    case 'diamond':
      return <polygon points="50,2 98,50 50,98 2,50" {...commonProps} strokeLinejoin="round" />;
    case 'pentagon':
      return <polygon points="50,2 97,36 79,96 21,96 3,36" {...commonProps} strokeLinejoin="round" />;
    case 'hexagon':
      return <polygon points="25,4 75,4 98,50 75,96 25,96 2,50" {...commonProps} strokeLinejoin="round" />;
    case 'star5':
      return (
        <polygon
          points="50,3 61,35 95,35 67,56 78,90 50,69 22,90 33,56 5,35 39,35"
          {...commonProps}
          strokeLinejoin="round"
        />
      );
    case 'rightArrow':
      return (
        <polygon
          points="2,28 60,28 60,8 98,50 60,92 60,72 2,72"
          {...commonProps}
          strokeLinejoin="round"
        />
      );
    case 'leftArrow':
      return (
        <polygon
          points="98,28 40,28 40,8 2,50 40,92 40,72 98,72"
          {...commonProps}
          strokeLinejoin="round"
        />
      );
    case 'upArrow':
      return (
        <polygon
          points="28,98 28,40 8,40 50,2 92,40 72,40 72,98"
          {...commonProps}
          strokeLinejoin="round"
        />
      );
    case 'downArrow':
      return (
        <polygon
          points="28,2 28,60 8,60 50,98 92,60 72,60 72,2"
          {...commonProps}
          strokeLinejoin="round"
        />
      );
    case 'callout':
      return (
        <path
          d="M4,8 Q4,2 10,2 L90,2 Q96,2 96,8 L96,70 Q96,76 90,76 L40,76 L20,96 L24,76 L10,76 Q4,76 4,70 Z"
          {...commonProps}
          strokeLinejoin="round"
        />
      );
    default:
      return <rect x="1" y="1" width="98" height="98" {...commonProps} />;
  }
}

export interface ShapeLayerViewProps {
  layer: ProgramLayer;
  scaleFactor: number;
  editable?: boolean;
  inlineEditing?: boolean;
  onCommitText?: (nextText: string) => void;
  onCancelText?: () => void;
  onHyperlink?: (action: PptHyperlinkAction) => void;
}

export const ShapeLayerView: React.FC<ShapeLayerViewProps> = ({
  layer,
  scaleFactor,
  editable = false,
  inlineEditing = false,
  onCommitText,
  onCancelText,
  onHyperlink,
}) => {
  const uid = useId().replace(/:/g, '');
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const config: ShapeConfig = layer.shapeConfig || { preset: 'rect', fillColor: '#2563EB' };

  useEffect(() => {
    if (inlineEditing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [inlineEditing]);

  const gradId = `shg_${uid}`;
  const arrowStartId = `shas_${uid}`;
  const arrowEndId = `shae_${uid}`;

  const hasGradient = Boolean(config.fillGradient && config.fillGradient.stops.length > 0);
  const isNoFill =
    !hasGradient && (!config.fillColor || config.fillColor === 'transparent' || config.fillColor === 'none');
  const fillVal = hasGradient ? `url(#${gradId})` : isNoFill ? 'none' : config.fillColor!;
  const fillOpacity = config.fillOpacity !== undefined ? config.fillOpacity : 1;

  const strokeVal =
    config.strokeColor && config.strokeColor !== 'transparent' && config.strokeColor !== 'none'
      ? config.strokeColor
      : 'none';
  const strokeWidth =
    strokeVal === 'none'
      ? 0
      : Math.max(0.5, (config.strokeWidth ?? 0) * Math.max(0.25, scaleFactor));
  const dashArray =
    config.strokeDash === 'dash'
      ? '6 4'
      : config.strokeDash === 'dot'
        ? '2 3'
        : undefined;

  const viewBoxW = config.preset === 'custom' && config.pathW ? config.pathW : 100;
  const viewBoxH = config.preset === 'custom' && config.pathH ? config.pathH : 100;

  // Gradient vector calculation
  const angleRad = (((config.fillGradient?.angleDeg ?? 90) - 90) * Math.PI) / 180;
  const x1 = 50 - Math.cos(angleRad) * 50;
  const y1 = 50 - Math.sin(angleRad) * 50;
  const x2 = 50 + Math.cos(angleRad) * 50;
  const y2 = 50 + Math.sin(angleRad) * 50;

  const justifyClass =
    config.verticalAlign === 'top'
      ? 'justify-start'
      : config.verticalAlign === 'bottom'
        ? 'justify-end'
        : 'justify-center';
  const padPx = (config.paddingPx ?? 6) * Math.max(0.25, scaleFactor);
  const textAlign = config.textAlign || 'center';
  const plainText =
    config.text !== undefined
      ? config.text
      : config.richText
        ? config.richText.map((p) => p.runs.map((r) => r.text).join('')).join('\n')
        : '';

  return (
    <div
      className="relative w-full h-full select-none"
      style={{
        filter: config.shadow ? `drop-shadow(${config.shadow})` : undefined,
      }}
    >
      <svg
        className="w-full h-full block overflow-visible"
        viewBox={`0 0 ${viewBoxW} ${viewBoxH}`}
        preserveAspectRatio="none"
      >
        <defs>
          {hasGradient && config.fillGradient?.type === 'radial' ? (
            <radialGradient id={gradId} cx="50%" cy="50%" r="55%">
              {config.fillGradient.stops.map((st, idx) => (
                <stop
                  key={idx}
                  offset={`${Math.max(0, Math.min(100, st.pos))}%`}
                  stopColor={st.color}
                  stopOpacity={st.alpha ?? 1}
                />
              ))}
            </radialGradient>
          ) : hasGradient && config.fillGradient ? (
            <linearGradient id={gradId} x1={`${x1}%`} y1={`${y1}%`} x2={`${x2}%`} y2={`${y2}%`}>
              {config.fillGradient.stops.map((st, idx) => (
                <stop
                  key={idx}
                  offset={`${Math.max(0, Math.min(100, st.pos))}%`}
                  stopColor={st.color}
                  stopOpacity={st.alpha ?? 1}
                />
              ))}
            </linearGradient>
          ) : null}
          {config.arrowStart && strokeVal !== 'none' ? (
            <marker
              id={arrowStartId}
              markerWidth="8"
              markerHeight="8"
              refX="1"
              refY="4"
              orient="auto"
            >
              <polygon points="8,0 0,4 8,8" fill={strokeVal} />
            </marker>
          ) : null}
          {config.arrowEnd && strokeVal !== 'none' ? (
            <marker
              id={arrowEndId}
              markerWidth="8"
              markerHeight="8"
              refX="7"
              refY="4"
              orient="auto"
            >
              <polygon points="0,0 8,4 0,8" fill={strokeVal} />
            </marker>
          ) : null}
        </defs>
        {renderPresetShapeSvgElement(
          config,
          fillVal,
          fillOpacity,
          strokeVal,
          strokeWidth,
          dashArray,
          config.arrowStart ? `url(#${arrowStartId})` : undefined,
          config.arrowEnd ? `url(#${arrowEndId})` : undefined
        )}
      </svg>

      {inlineEditing ? (
        <textarea
          ref={inputRef}
          defaultValue={plainText}
          onBlur={(e) => onCommitText?.(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Escape') {
              onCancelText?.();
            } else if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              onCommitText?.(e.currentTarget.value);
            }
          }}
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute inset-0 w-full h-full resize-none bg-black/40 text-white outline-none border border-blue-400"
          style={{
            padding: `${padPx}px`,
            fontSize: `${Math.max(10, (config.fontSize || 24) * Math.max(0.25, scaleFactor))}px`,
            textAlign,
            color: config.textColor || '#FFFFFF',
            fontWeight: config.fontWeight === 'bold' ? 700 : 400,
          }}
        />
      ) : config.richText && config.richText.length > 0 ? (
        <div
          className={`absolute inset-0 flex flex-col overflow-hidden ${justifyClass} ${editable ? 'pointer-events-none' : ''}`}
          style={{ padding: `${padPx}px` }}
        >
          <RichTextView
            paragraphs={config.richText}
            scaleFactor={scaleFactor}
            defaultColor={config.textColor || '#FFFFFF'}
            defaultFontSize={config.fontSize || 24}
            defaultAlign={textAlign}
            defaultBold={config.fontWeight === 'bold'}
            defaultItalic={config.fontStyle === 'italic'}
            editable={editable}
            onHyperlink={onHyperlink}
          />
        </div>
      ) : config.text ? (
        <div
          className={`absolute inset-0 flex flex-col overflow-hidden pointer-events-none ${justifyClass}`}
          style={{
            padding: `${padPx}px`,
            textAlign,
            color: config.textColor || '#FFFFFF',
            fontSize: `${Math.max(8, (config.fontSize || 24) * Math.max(0.2, scaleFactor))}px`,
            fontWeight: config.fontWeight === 'bold' ? 700 : 400,
            fontStyle: config.fontStyle === 'italic' ? 'italic' : 'normal',
            lineHeight: 1.25,
          }}
        >
          <div className="whitespace-pre-wrap break-words w-full">{config.text}</div>
        </div>
      ) : null}
    </div>
  );
};

export interface TableLayerViewProps {
  config: TableConfig;
  scaleFactor: number;
  editable?: boolean;
  onHyperlink?: (action: PptHyperlinkAction) => void;
}

export const TableLayerView: React.FC<TableLayerViewProps> = ({
  config,
  scaleFactor,
  editable = false,
  onHyperlink,
}) => {
  const scale = Math.max(0.15, scaleFactor || 1);
  const borderColor = config.borderColor || '#475569';
  const borderWidth = Math.max(0.5, (config.borderWidth ?? 1) * scale);
  const defaultFontSize = config.defaultFontSize || 18;
  const rows = config.rows || [];

  return (
    <div className="w-full h-full overflow-hidden">
      <table
        className="w-full h-full border-collapse table-fixed"
        style={{
          border: `${borderWidth}px solid ${borderColor}`,
        }}
      >
        {config.colWidths && config.colWidths.length > 0 ? (
          <colgroup>
            {config.colWidths.map((w, idx) => (
              <col key={idx} style={{ width: `${w}%` }} />
            ))}
          </colgroup>
        ) : null}
        <tbody>
          {rows.map((row, rIdx) => {
            const rowH = config.rowHeights?.[rIdx];
            return (
              <tr key={rIdx} style={{ height: rowH ? `${rowH}%` : undefined }}>
                {row.map((cell, cIdx) => {
                  if (cell.hidden) return null;
                  const cellBorderColor = cell.borderColor || borderColor;
                  const cellBorderWidth =
                    cell.borderWidth !== undefined
                      ? Math.max(0, cell.borderWidth * scale)
                      : borderWidth;
                  return (
                    <td
                      key={cIdx}
                      colSpan={cell.colSpan && cell.colSpan > 1 ? cell.colSpan : undefined}
                      rowSpan={cell.rowSpan && cell.rowSpan > 1 ? cell.rowSpan : undefined}
                      className="align-middle overflow-hidden"
                      style={{
                        backgroundColor: cell.fillColor || (rIdx === 0 && config.headerRow ? '#1E3A8A' : 'transparent'),
                        color: cell.textColor || '#F8FAFC',
                        fontWeight: cell.bold || (rIdx === 0 && config.headerRow) ? 700 : 400,
                        textAlign: cell.align || 'left',
                        fontSize: `${Math.max(8, (cell.fontSize || defaultFontSize) * scale)}px`,
                        border: `${cellBorderWidth}px solid ${cellBorderColor}`,
                        padding: `${Math.max(2, 5 * scale)}px ${Math.max(3, 8 * scale)}px`,
                      }}
                    >
                      {cell.richText && cell.richText.length > 0 ? (
                        <RichTextView
                          paragraphs={cell.richText}
                          scaleFactor={scale}
                          defaultColor={cell.textColor || '#F8FAFC'}
                          defaultFontSize={cell.fontSize || defaultFontSize}
                          defaultAlign={cell.align || 'left'}
                          defaultBold={cell.bold || (rIdx === 0 && Boolean(config.headerRow))}
                          editable={editable}
                          onHyperlink={onHyperlink}
                        />
                      ) : (
                        <span className="whitespace-pre-wrap break-words">{cell.text}</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

export interface ChartLayerViewProps {
  config: ChartConfig;
  scaleFactor: number;
}

const CHART_PALETTE = ['#3B82F6', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6', '#06B6D4'];

export const ChartLayerView: React.FC<ChartLayerViewProps> = ({ config, scaleFactor }) => {
  const scale = Math.max(0.2, scaleFactor || 1);
  const textColor = config.textColor || '#F8FAFC';
  const categories = config.categories || [];
  const series = config.series || [];
  const allVals = series.flatMap((s) => s.values);
  const maxVal = Math.max(1, ...allVals.map((v) => (Number.isFinite(v) ? Math.abs(v) : 0)));

  const titleHeight = config.title ? 26 : 0;
  const legendHeight = config.showLegend !== false && series.length > 0 ? 22 : 0;
  const isPie = config.kind === 'pie' || config.kind === 'doughnut';

  const renderPie = () => {
    const firstSeries = series[0];
    if (!firstSeries || firstSeries.values.length === 0) return null;
    const total = firstSeries.values.reduce((acc, v) => acc + Math.max(0, v), 0) || 1;
    const cx = 160;
    const cy = 96;
    const r = 74;
    const innerR = config.kind === 'doughnut' ? 38 : 0;
    let startAngle = -Math.PI / 2;

    const slices = firstSeries.values.map((val, idx) => {
      const safeVal = Math.max(0, val);
      const angle = (safeVal / total) * Math.PI * 2;
      const endAngle = startAngle + angle;
      const x1 = cx + r * Math.cos(startAngle);
      const y1 = cy + r * Math.sin(startAngle);
      const x2 = cx + r * Math.cos(endAngle);
      const y2 = cy + r * Math.sin(endAngle);
      const largeArc = angle > Math.PI ? 1 : 0;
      let d = '';
      if (innerR > 0) {
        const ix1 = cx + innerR * Math.cos(endAngle);
        const iy1 = cy + innerR * Math.sin(endAngle);
        const ix2 = cx + innerR * Math.cos(startAngle);
        const iy2 = cy + innerR * Math.sin(startAngle);
        d = `M ${x1} ${y1} A ${r} ${r} 0 ${largeArc} 1 ${x2} ${y2} L ${ix1} ${iy1} A ${innerR} ${innerR} 0 ${largeArc} 0 ${ix2} ${iy2} Z`;
      } else {
        d = `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${largeArc} 1 ${x2} ${y2} Z`;
      }
      const color = CHART_PALETTE[idx % CHART_PALETTE.length];
      startAngle = endAngle;
      return <path key={idx} d={d} fill={color} stroke="#0F172A" strokeWidth="1" />;
    });

    return (
      <svg viewBox="0 0 320 190" className="w-full h-full">
        {slices}
        <g transform="translate(245, 36)">
          {categories.slice(0, 7).map((cat, idx) => (
            <g key={idx} transform={`translate(0, ${idx * 18})`}>
              <rect x="0" y="0" width="9" height="9" fill={CHART_PALETTE[idx % CHART_PALETTE.length]} />
              <text x="14" y="8" fill={textColor} fontSize="10">
                {cat.length > 10 ? `${cat.slice(0, 9)}…` : cat}
              </text>
            </g>
          ))}
        </g>
      </svg>
    );
  };

  const renderAxesChart = () => {
    const padL = 42;
    const padR = 16;
    const padT = 14;
    const padB = 28;
    const chartW = 360 - padL - padR;
    const chartH = 190 - padT - padB;
    const count = Math.max(1, categories.length, ...series.map((s) => s.values.length));
    const slotW = chartW / count;
    const gridSteps = [0, 0.25, 0.5, 0.75, 1];

    if (config.kind === 'bar') {
      const slotH = chartH / count;
      const barH = Math.max(4, (slotH * 0.72) / Math.max(1, series.length));
      return (
        <svg viewBox="0 0 360 190" className="w-full h-full">
          {gridSteps.map((st, i) => {
            const x = padL + chartW * st;
            return (
              <g key={i}>
                <line x1={x} y1={padT} x2={x} y2={padT + chartH} stroke="#334155" strokeWidth="0.8" />
                <text x={x} y={padT + chartH + 14} fill={textColor} fontSize="9" textAnchor="middle" opacity="0.75">
                  {Math.round(maxVal * st)}
                </text>
              </g>
            );
          })}
          {Array.from({ length: count }).map((_, cIdx) => {
            const cy = padT + cIdx * slotH;
            return (
              <g key={cIdx}>
                <text x={padL - 5} y={cy + slotH / 2 + 3} fill={textColor} fontSize="9" textAnchor="end">
                  {(categories[cIdx] || `${cIdx + 1}`).slice(0, 7)}
                </text>
                {series.map((s, sIdx) => {
                  const val = Math.max(0, s.values[cIdx] || 0);
                  const w = (val / maxVal) * chartW;
                  return (
                    <rect
                      key={sIdx}
                      x={padL}
                      y={cy + slotH * 0.14 + sIdx * barH}
                      width={w}
                      height={barH - 1}
                      fill={s.color || CHART_PALETTE[sIdx % CHART_PALETTE.length]}
                    />
                  );
                })}
              </g>
            );
          })}
        </svg>
      );
    }

    return (
      <svg viewBox="0 0 360 190" className="w-full h-full">
        {gridSteps.map((st, i) => {
          const y = padT + chartH * (1 - st);
          return (
            <g key={i}>
              <line x1={padL} y1={y} x2={padL + chartW} y2={y} stroke="#334155" strokeWidth="0.8" />
              <text x={padL - 6} y={y + 3} fill={textColor} fontSize="9" textAnchor="end" opacity="0.75">
                {Math.round(maxVal * st)}
              </text>
            </g>
          );
        })}
        {Array.from({ length: count }).map((_, cIdx) => {
          const cx = padL + cIdx * slotW + slotW / 2;
          return (
            <text
              key={cIdx}
              x={cx}
              y={padT + chartH + 15}
              fill={textColor}
              fontSize="9"
              textAnchor="middle"
              opacity="0.85"
            >
              {(categories[cIdx] || `${cIdx + 1}`).slice(0, 8)}
            </text>
          );
        })}
        {config.kind === 'col' &&
          Array.from({ length: count }).map((_, cIdx) => {
            const barW = Math.max(4, (slotW * 0.68) / Math.max(1, series.length));
            const baseX = padL + cIdx * slotW + slotW * 0.16;
            return series.map((s, sIdx) => {
              const val = Math.max(0, s.values[cIdx] || 0);
              const h = (val / maxVal) * chartH;
              return (
                <rect
                  key={`${cIdx}_${sIdx}`}
                  x={baseX + sIdx * barW}
                  y={padT + chartH - h}
                  width={Math.max(2, barW - 1)}
                  height={h}
                  fill={s.color || CHART_PALETTE[sIdx % CHART_PALETTE.length]}
                />
              );
            });
          })}
        {(config.kind === 'line' || config.kind === 'area') &&
          series.map((s, sIdx) => {
            const color = s.color || CHART_PALETTE[sIdx % CHART_PALETTE.length];
            const pts = s.values.map((v, i) => {
              const x = padL + i * slotW + slotW / 2;
              const y = padT + chartH - (Math.max(0, v || 0) / maxVal) * chartH;
              return { x, y };
            });
            if (pts.length === 0) return null;
            const lineD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
            const areaD = `${lineD} L ${pts[pts.length - 1].x} ${padT + chartH} L ${pts[0].x} ${padT + chartH} Z`;
            return (
              <g key={sIdx}>
                {config.kind === 'area' ? (
                  <path d={areaD} fill={color} fillOpacity="0.28" />
                ) : null}
                <path d={lineD} fill="none" stroke={color} strokeWidth="2.2" />
                {pts.map((p, i) => (
                  <circle key={i} cx={p.x} cy={p.y} r="3" fill={color} />
                ))}
              </g>
            );
          })}
      </svg>
    );
  };

  return (
    <div
      className="w-full h-full flex flex-col overflow-hidden"
      style={{
        backgroundColor: config.bgColor || 'rgba(15, 23, 42, 0.72)',
        color: textColor,
      }}
    >
      {config.title ? (
        <div
          className="shrink-0 text-center font-semibold truncate px-2"
          style={{
            height: `${titleHeight * scale}px`,
            lineHeight: `${titleHeight * scale}px`,
            fontSize: `${Math.max(9, 16 * scale)}px`,
          }}
        >
          {config.title}
        </div>
      ) : null}
      <div className="flex-1 min-h-0">{isPie ? renderPie() : renderAxesChart()}</div>
      {legendHeight > 0 && !isPie ? (
        <div
          className="shrink-0 flex flex-wrap items-center justify-center gap-3 px-2"
          style={{
            height: `${legendHeight * scale}px`,
            fontSize: `${Math.max(8, 11 * scale)}px`,
          }}
        >
          {series.map((s, idx) => (
            <div key={idx} className="flex items-center gap-1 whitespace-nowrap">
              <span
                className="inline-block w-2.5 h-2.5 shrink-0"
                style={{ backgroundColor: s.color || CHART_PALETTE[idx % CHART_PALETTE.length] }}
              />
              <span>{s.name}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
};
