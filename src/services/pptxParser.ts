import JSZip from 'jszip';
import {
  createId,
  type ChartConfig,
  type ChartKind,
  type GlobalDefaults,
  type MediaAsset,
  type PptAnimationDef,
  type PptAnimationEffect,
  type PptAnimationTrigger,
  type PptDeckData,
  type PptHyperlinkAction,
  type PptSlideData,
  type PptSlideTransition,
  type PptTransitionType,
  type ProgramItem,
  type ProgramLayer,
  type RichTextParagraph,
  type RichTextRun,
  type ShapeConfig,
  type ShapeGradientStop,
  type ShapePresetKind,
  type TableCellData,
  type TableConfig,
} from '../types/program';
import { saveMediaBlob, inferMediaMime } from './mediaStore';

export interface ParsedPptSlide {
  id: string;
  index: number;
  title: string;
  notes: string;
  stepCount: number;
  mediaCount: number;
  thumbnailDataUrl: string;
  slideData: PptSlideData;
}

interface ParsedTheme {
  colors: Record<string, string>;
  majorFont: string;
  minorFont: string;
}

interface PlaceholderStyle {
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  fontSize?: number;
  color?: string;
  bold?: boolean;
  align?: 'left' | 'center' | 'right' | 'justify';
}

interface LayoutOrMasterContext {
  rels: Record<string, string>;
  clrMap: Record<string, string>;
  bgColor?: string;
  bgGradient?: { type: 'linear' | 'radial'; angleDeg: number; stops: ShapeGradientStop[] };
  bgMediaId?: string;
  placeholders: Map<string, PlaceholderStyle>;
  showMasterSp: boolean;
  bgShapes: ProgramLayer[];
}

interface AffineTransform {
  x: number;
  y: number;
  w: number;
  h: number;
}

const DEFAULT_THEME_COLORS: Record<string, string> = {
  dk1: '#000000',
  lt1: '#FFFFFF',
  dk2: '#1F2937',
  lt2: '#F3F4F6',
  accent1: '#2563EB',
  accent2: '#EA580C',
  accent3: '#64748B',
  accent4: '#CA8A04',
  accent5: '#0284C7',
  accent6: '#16A34A',
  hlink: '#2563EB',
  folHlink: '#7C3AED',
};

const DEFAULT_CLR_MAP: Record<string, string> = {
  bg1: 'lt1',
  tx1: 'dk1',
  bg2: 'lt2',
  tx2: 'dk2',
  accent1: 'accent1',
  accent2: 'accent2',
  accent3: 'accent3',
  accent4: 'accent4',
  accent5: 'accent5',
  accent6: 'accent6',
  hlink: 'hlink',
  folHlink: 'folHlink',
};

const PRESET_COLOR_HEX: Record<string, string> = {
  black: '#000000',
  white: '#FFFFFF',
  red: '#FF0000',
  green: '#008000',
  blue: '#0000FF',
  yellow: '#FFFF00',
  gray: '#808080',
  grey: '#808080',
  darkGray: '#A9A9A9',
  lightGray: '#D3D3D3',
  silver: '#C0C0C0',
  orange: '#FFA500',
  purple: '#800080',
  cyan: '#00FFFF',
  magenta: '#FF00FF',
  navy: '#000080',
  teal: '#008080',
  maroon: '#800000',
  dkBlue: '#00008B',
  ltBlue: '#ADD8E6',
  dkRed: '#8B0000',
  dkGreen: '#006400',
  gold: '#FFD700',
};

const CHART_PALETTE = ['#3B82F6', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6', '#06B6D4'];

function getLocal(node: Element | null | undefined): string {
  return node?.localName || '';
}

function directChildren(el: Element | null | undefined, localName?: string): Element[] {
  if (!el) return [];
  const out: Element[] = [];
  for (let i = 0; i < el.children.length; i++) {
    const ch = el.children[i];
    if (!localName || ch.localName === localName) {
      out.push(ch);
    }
  }
  return out;
}

function firstChild(el: Element | null | undefined, localName: string): Element | null {
  if (!el) return null;
  for (let i = 0; i < el.children.length; i++) {
    if (el.children[i].localName === localName) return el.children[i];
  }
  return null;
}

function findDesc(el: Element | null | undefined, localName: string): Element | null {
  if (!el) return null;
  const all = el.getElementsByTagName('*');
  for (let i = 0; i < all.length; i++) {
    if (all[i].localName === localName) return all[i];
  }
  return null;
}

function findAllDesc(el: Element | null | undefined, localName: string): Element[] {
  if (!el) return [];
  const out: Element[] = [];
  const all = el.getElementsByTagName('*');
  for (let i = 0; i < all.length; i++) {
    if (all[i].localName === localName) out.push(all[i]);
  }
  return out;
}

function parseXml(xmlText: string): Document | null {
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlText, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length > 0) return null;
    return doc;
  } catch {
    return null;
  }
}

function normalizeZipPath(basePath: string, target: string): string {
  if (!target) return '';
  if (/^[a-z]+:\/\//i.test(target) || target.startsWith('mailto:')) return target;
  if (target.startsWith('/')) return target.replace(/^\/+/, '');
  const baseParts = basePath.split('/');
  baseParts.pop(); // remove filename
  for (const seg of target.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      baseParts.pop();
    } else {
      baseParts.push(seg);
    }
  }
  return baseParts.join('/');
}

function relsPathForPart(partPath: string): string {
  const idx = partPath.lastIndexOf('/');
  if (idx === -1) return `_rels/${partPath}.rels`;
  const dir = partPath.slice(0, idx);
  const file = partPath.slice(idx + 1);
  return `${dir}/_rels/${file}.rels`;
}

async function readRels(
  zip: JSZip,
  partPath: string
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const rp = relsPathForPart(partPath);
  const file = zip.file(rp);
  if (!file) return out;
  const text = await file.async('string');
  const doc = parseXml(text);
  if (!doc) return out;
  const rels = findAllDesc(doc.documentElement, 'Relationship');
  for (const rel of rels) {
    const id = rel.getAttribute('Id') || '';
    const target = rel.getAttribute('Target') || '';
    const mode = rel.getAttribute('TargetMode') || '';
    if (!id || !target) continue;
    out[id] = mode === 'External' ? target : normalizeZipPath(partPath, target);
  }
  return out;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return [0, 0, 0];
  return [
    parseInt(clean.slice(0, 2), 16) || 0,
    parseInt(clean.slice(2, 4), 16) || 0,
    parseInt(clean.slice(4, 6), 16) || 0,
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    '#' +
    clamp(r).toString(16).padStart(2, '0') +
    clamp(g).toString(16).padStart(2, '0') +
    clamp(b).toString(16).padStart(2, '0')
  );
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      case b:
        h = (r - g) / d + 4;
        break;
    }
    h /= 6;
  }
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) {
    const v = l * 255;
    return [v, v, v];
  }
  const hue2rgb = (p: number, q: number, t: number) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    hue2rgb(p, q, h + 1 / 3) * 255,
    hue2rgb(p, q, h) * 255,
    hue2rgb(p, q, h - 1 / 3) * 255,
  ];
}

function applyColorTransforms(
  hex: string,
  colorNode: Element
): { hex: string; alpha: number } {
  let [r, g, b] = hexToRgb(hex);
  let alpha = 1;

  for (let i = 0; i < colorNode.children.length; i++) {
    const mod = colorNode.children[i];
    const name = getLocal(mod);
    const valRaw = Number(mod.getAttribute('val') || '0');
    const frac = valRaw / 100000;
    if (name === 'alpha') {
      alpha = Math.max(0, Math.min(1, frac));
    } else if (name === 'lumMod') {
      const [h, s, l] = rgbToHsl(r, g, b);
      [r, g, b] = hslToRgb(h, s, Math.max(0, Math.min(1, l * frac)));
    } else if (name === 'lumOff') {
      const [h, s, l] = rgbToHsl(r, g, b);
      [r, g, b] = hslToRgb(h, s, Math.max(0, Math.min(1, l + frac)));
    } else if (name === 'tint') {
      r = r + (255 - r) * (1 - frac);
      g = g + (255 - g) * (1 - frac);
      b = b + (255 - b) * (1 - frac);
    } else if (name === 'shade') {
      r = r * frac;
      g = g * frac;
      b = b * frac;
    }
  }
  return { hex: rgbToHex(r, g, b), alpha };
}

function resolveColorNode(
  container: Element | null | undefined,
  theme: ParsedTheme,
  clrMap: Record<string, string>
): { hex: string; alpha: number } | null {
  if (!container) return null;
  for (let i = 0; i < container.children.length; i++) {
    const ch = container.children[i];
    const name = getLocal(ch);
    if (name === 'srgbClr') {
      const val = ch.getAttribute('val') || '';
      if (/^[0-9a-fA-F]{6}$/.test(val)) {
        return applyColorTransforms(`#${val}`, ch);
      }
    } else if (name === 'schemeClr') {
      const rawKey = ch.getAttribute('val') || '';
      const mappedKey = clrMap[rawKey] || DEFAULT_CLR_MAP[rawKey] || rawKey;
      const base = theme.colors[mappedKey] || theme.colors[rawKey] || '#FFFFFF';
      return applyColorTransforms(base, ch);
    } else if (name === 'sysClr') {
      const last = ch.getAttribute('lastClr') || ch.getAttribute('val') || '000000';
      if (/^[0-9a-fA-F]{6}$/.test(last)) {
        return applyColorTransforms(`#${last}`, ch);
      }
    } else if (name === 'prstClr') {
      const key = ch.getAttribute('val') || 'black';
      const base = PRESET_COLOR_HEX[key] || '#000000';
      return applyColorTransforms(base, ch);
    }
  }
  return null;
}

function parseColorMap(el: Element | null | undefined, fallback: Record<string, string>): Record<string, string> {
  const map = { ...fallback };
  if (!el) return map;
  const target =
    el.localName === 'clrMap'
      ? el
      : firstChild(el, 'masterClrMapping')
        ? null
        : findDesc(el, 'overrideClrMapping') || findDesc(el, 'clrMap');
  if (target) {
    for (let i = 0; i < target.attributes.length; i++) {
      const attr = target.attributes[i];
      if (attr.name && attr.value) {
        map[attr.name] = attr.value;
      }
    }
  }
  return map;
}

async function parseTheme(zip: JSZip, themePath: string): Promise<ParsedTheme> {
  const colors: Record<string, string> = { ...DEFAULT_THEME_COLORS };
  let majorFont = 'sans-serif';
  let minorFont = 'sans-serif';
  const file = zip.file(themePath);
  if (!file) return { colors, majorFont, minorFont };
  const doc = parseXml(await file.async('string'));
  if (!doc) return { colors, majorFont, minorFont };

  const clrScheme = findDesc(doc.documentElement, 'clrScheme');
  if (clrScheme) {
    for (const ch of directChildren(clrScheme)) {
      const srgb = firstChild(ch, 'srgbClr');
      const sys = firstChild(ch, 'sysClr');
      if (srgb?.getAttribute('val')) {
        colors[getLocal(ch)] = `#${srgb.getAttribute('val')}`;
      } else if (sys?.getAttribute('lastClr')) {
        colors[getLocal(ch)] = `#${sys.getAttribute('lastClr')}`;
      }
    }
  }
  const majorNode = findDesc(findDesc(doc.documentElement, 'majorFont'), 'latin');
  const minorNode = findDesc(findDesc(doc.documentElement, 'minorFont'), 'latin');
  if (majorNode?.getAttribute('typeface')) majorFont = majorNode.getAttribute('typeface')!;
  if (minorNode?.getAttribute('typeface')) minorFont = minorNode.getAttribute('typeface')!;
  return { colors, majorFont, minorFont };
}

function parseGradientFill(
  gradEl: Element,
  theme: ParsedTheme,
  clrMap: Record<string, string>
): { type: 'linear' | 'radial'; angleDeg: number; stops: ShapeGradientStop[] } | undefined {
  const gsLst = firstChild(gradEl, 'gsLst');
  if (!gsLst) return undefined;
  const stops: ShapeGradientStop[] = [];
  for (const gs of directChildren(gsLst, 'gs')) {
    const pos = Math.max(0, Math.min(100, Number(gs.getAttribute('pos') || '0') / 1000));
    const c = resolveColorNode(gs, theme, clrMap);
    if (c) {
      stops.push({ pos, color: c.hex, alpha: c.alpha });
    }
  }
  if (stops.length === 0) return undefined;
  stops.sort((a, b) => a.pos - b.pos);
  const pathEl = firstChild(gradEl, 'path');
  if (pathEl && (pathEl.getAttribute('path') === 'circle' || pathEl.getAttribute('path') === 'rect')) {
    return { type: 'radial', angleDeg: 0, stops };
  }
  const linEl = firstChild(gradEl, 'lin');
  const angRaw = Number(linEl?.getAttribute('ang') || '5400000');
  const angleDeg = ((angRaw / 60000) + 90) % 360;
  return { type: 'linear', angleDeg, stops };
}

function mapPresetGeom(prst: string): ShapePresetKind {
  switch (prst) {
    case 'rect':
    case 'flowChartProcess':
      return 'rect';
    case 'roundRect':
    case 'round1Rect':
    case 'round2SameRect':
    case 'round2DiagRect':
    case 'snipRoundRect':
    case 'flowChartAlternateProcess':
      return 'roundRect';
    case 'ellipse':
    case 'oval':
    case 'flowChartConnector':
      return 'ellipse';
    case 'triangle':
    case 'isoscelesTriangle':
      return 'triangle';
    case 'rtTriangle':
      return 'rtTriangle';
    case 'diamond':
    case 'flowChartDecision':
      return 'diamond';
    case 'pentagon':
    case 'homePlate':
      return 'pentagon';
    case 'hexagon':
    case 'flowChartPreparation':
      return 'hexagon';
    case 'star4':
    case 'star5':
    case 'star6':
    case 'star8':
      return 'star5';
    case 'rightArrow':
    case 'stripedRightArrow':
    case 'notchedRightArrow':
    case 'chevron':
      return 'rightArrow';
    case 'leftArrow':
      return 'leftArrow';
    case 'upArrow':
      return 'upArrow';
    case 'downArrow':
      return 'downArrow';
    case 'wedgeRectCallout':
    case 'wedgeRoundRectCallout':
    case 'wedgeEllipseCallout':
    case 'cloudCallout':
      return 'callout';
    case 'line':
    case 'straightConnector1':
    case 'bentConnector3':
    case 'curvedConnector3':
      return 'line';
    default:
      return 'rect';
  }
}

function parseCustomGeomPath(custGeom: Element): { d: string; w: number; h: number } | null {
  const pathLst = firstChild(custGeom, 'pathLst');
  if (!pathLst) return null;
  const pathEl = firstChild(pathLst, 'path');
  if (!pathEl) return null;
  const pw = Math.max(1, Number(pathEl.getAttribute('w') || '10000'));
  const ph = Math.max(1, Number(pathEl.getAttribute('h') || '10000'));
  const cmds: string[] = [];
  for (const ch of directChildren(pathEl)) {
    const name = getLocal(ch);
    if (name === 'moveTo') {
      const pt = firstChild(ch, 'pt');
      if (pt) cmds.push(`M ${pt.getAttribute('x') || 0} ${pt.getAttribute('y') || 0}`);
    } else if (name === 'lnTo') {
      const pt = firstChild(ch, 'pt');
      if (pt) cmds.push(`L ${pt.getAttribute('x') || 0} ${pt.getAttribute('y') || 0}`);
    } else if (name === 'cubicBezTo') {
      const pts = directChildren(ch, 'pt');
      if (pts.length >= 3) {
        cmds.push(
          `C ${pts[0].getAttribute('x') || 0} ${pts[0].getAttribute('y') || 0}, ${pts[1].getAttribute('x') || 0} ${pts[1].getAttribute('y') || 0}, ${pts[2].getAttribute('x') || 0} ${pts[2].getAttribute('y') || 0}`
        );
      }
    } else if (name === 'quadBezTo') {
      const pts = directChildren(ch, 'pt');
      if (pts.length >= 2) {
        cmds.push(
          `Q ${pts[0].getAttribute('x') || 0} ${pts[0].getAttribute('y') || 0}, ${pts[1].getAttribute('x') || 0} ${pts[1].getAttribute('y') || 0}`
        );
      }
    } else if (name === 'close') {
      cmds.push('Z');
    }
  }
  if (cmds.length === 0) return null;
  return { d: cmds.join(' '), w: pw, h: ph };
}

function parseHyperlinkAction(
  hlinkEl: Element | null | undefined,
  rels: Record<string, string>,
  slidePathToNum: Map<string, number>
): PptHyperlinkAction | undefined {
  if (!hlinkEl) return undefined;
  const action = (hlinkEl.getAttribute('action') || '').toLowerCase();
  const rId =
    hlinkEl.getAttribute('r:id') ||
    hlinkEl.getAttributeNS(
      'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
      'id'
    ) ||
    '';
  const target = rId ? rels[rId] || '' : '';

  if (action.includes('hlinkshowjump')) {
    if (action.includes('nextslide')) return { kind: 'next' };
    if (action.includes('previousslide')) return { kind: 'prev' };
    if (action.includes('firstslide')) return { kind: 'first' };
    if (action.includes('lastslideviewed')) return { kind: 'last_viewed' };
    if (action.includes('lastslide')) return { kind: 'last' };
    if (action.includes('endshow')) return { kind: 'end_show' };
  }
  if (action.includes('hlinksldjump') && target) {
    const num = slidePathToNum.get(target);
    if (num) return { kind: 'slide', targetSlideNumber: num };
  }
  if (target) {
    if (/^https?:\/\//i.test(target) || target.startsWith('mailto:')) {
      return { kind: 'url', url: target };
    }
    const num = slidePathToNum.get(target);
    if (num) return { kind: 'slide', targetSlideNumber: num };
  }
  return undefined;
}

function parseAlignment(algn: string | null): 'left' | 'center' | 'right' | 'justify' | undefined {
  if (algn === 'ctr') return 'center';
  if (algn === 'r') return 'right';
  if (algn === 'just') return 'justify';
  if (algn === 'l') return 'left';
  return undefined;
}

function parseParagraphs(
  txBody: Element | null | undefined,
  theme: ParsedTheme,
  clrMap: Record<string, string>,
  rels: Record<string, string>,
  slidePathToNum: Map<string, number>,
  defaultFontSizePt = 18,
  defaultColor = '#FFFFFF',
  defaultAlign: 'left' | 'center' | 'right' | 'justify' = 'left',
  defaultBold = false,
  slideWidthPt = 960
): { paragraphs: RichTextParagraph[]; verticalAlign: 'top' | 'middle' | 'bottom' } {
  const paragraphs: RichTextParagraph[] = [];
  if (!txBody) return { paragraphs, verticalAlign: 'middle' };

  const bodyPr = firstChild(txBody, 'bodyPr');
  const anchor = bodyPr?.getAttribute('anchor');
  const verticalAlign: 'top' | 'middle' | 'bottom' =
    anchor === 't' ? 'top' : anchor === 'b' ? 'bottom' : 'middle';

  const ptScale = 1280 / Math.max(400, slideWidthPt); // convert pt -> px at 1280px stage width

  for (const pEl of directChildren(txBody, 'p')) {
    const pPr = firstChild(pEl, 'pPr');
    const align = parseAlignment(pPr?.getAttribute('algn') || null) || defaultAlign;
    const lvl = Number(pPr?.getAttribute('lvl') || '0');
    const buNone = firstChild(pPr, 'buNone');
    const buChar = firstChild(pPr, 'buChar');
    const buAutoNum = firstChild(pPr, 'buAutoNum');
    let bullet: string | undefined;
    if (!buNone) {
      if (buChar?.getAttribute('char')) {
        bullet = buChar.getAttribute('char')!;
      } else if (buAutoNum) {
        bullet = `${paragraphs.length + 1}.`;
      }
    }

    const lnSpc = firstChild(pPr, 'lnSpc');
    const spcPct = firstChild(lnSpc, 'spcPct');
    const lineHeight = spcPct?.getAttribute('val')
      ? Math.max(0.9, Math.min(2.6, Number(spcPct.getAttribute('val')) / 100000))
      : undefined;

    const spcBef = firstChild(firstChild(pPr, 'spcBef'), 'spcPts');
    const spcAft = firstChild(firstChild(pPr, 'spcAft'), 'spcPts');
    const spaceBefore = spcBef?.getAttribute('val')
      ? (Number(spcBef.getAttribute('val')) / 100) * ptScale
      : undefined;
    const spaceAfter = spcAft?.getAttribute('val')
      ? (Number(spcAft.getAttribute('val')) / 100) * ptScale
      : undefined;

    const defRPr = firstChild(pPr, 'defRPr');
    const defColor = resolveColorNode(firstChild(defRPr, 'solidFill'), theme, clrMap)?.hex || defaultColor;
    const defSzPt = defRPr?.getAttribute('sz') ? Number(defRPr.getAttribute('sz')) / 100 : defaultFontSizePt;

    const runs: RichTextRun[] = [];
    for (const ch of directChildren(pEl)) {
      const name = getLocal(ch);
      if (name === 'r') {
        const rPr = firstChild(ch, 'rPr');
        const tEl = firstChild(ch, 't');
        const text = tEl?.textContent || '';
        const fillCol = resolveColorNode(firstChild(rPr, 'solidFill'), theme, clrMap)?.hex;
        const szAttr = rPr?.getAttribute('sz');
        const szPt = szAttr ? Number(szAttr) / 100 : defSzPt;
        const bAttr = rPr?.getAttribute('b');
        const iAttr = rPr?.getAttribute('i');
        const uAttr = rPr?.getAttribute('u');
        const strikeAttr = rPr?.getAttribute('strike');
        const baselineAttr = rPr?.getAttribute('baseline');
        const latin = firstChild(rPr, 'latin');
        const ea = firstChild(rPr, 'ea');
        const typeface = ea?.getAttribute('typeface') || latin?.getAttribute('typeface') || theme.minorFont;
        const hlinkAction = parseHyperlinkAction(
          firstChild(rPr, 'hlinkClick'),
          rels,
          slidePathToNum
        );
        runs.push({
          text,
          color: fillCol || defColor,
          fontSize: Math.max(9, Math.round(szPt * ptScale)),
          fontFamily: typeface && !typeface.startsWith('+') ? typeface : undefined,
          bold: bAttr !== null ? bAttr === '1' || bAttr === 'true' : defaultBold,
          italic: iAttr === '1' || iAttr === 'true',
          underline: Boolean(uAttr && uAttr !== 'none'),
          strike: Boolean(strikeAttr && strikeAttr !== 'noStrike'),
          baseline: baselineAttr ? Number(baselineAttr) : undefined,
          hlinkAction,
        });
      } else if (name === 'br') {
        runs.push({ text: '\n' });
      } else if (name === 'fld') {
        const tEl = firstChild(ch, 't');
        const rPr = firstChild(ch, 'rPr');
        if (tEl?.textContent) {
          runs.push({
            text: tEl.textContent,
            color: resolveColorNode(firstChild(rPr, 'solidFill'), theme, clrMap)?.hex || defColor,
            fontSize: Math.max(9, Math.round(defSzPt * ptScale)),
          });
        }
      }
    }
    paragraphs.push({
      runs,
      align,
      bullet,
      lineHeight,
      spaceBefore,
      spaceAfter,
      level: lvl > 0 ? lvl : undefined,
    });
  }
  return { paragraphs, verticalAlign };
}

function extractBoxTransform(
  xfrm: Element | null | undefined,
  parent: AffineTransform,
  slideW: number,
  slideH: number
): { x: number; y: number; w: number; h: number; rotation: number; flipH: boolean; flipV: boolean } | null {
  if (!xfrm) return null;
  const off = firstChild(xfrm, 'off');
  const ext = firstChild(xfrm, 'ext');
  if (!off || !ext) return null;
  const ox = Number(off.getAttribute('x') || '0');
  const oy = Number(off.getAttribute('y') || '0');
  const ex = Number(ext.getAttribute('cx') || '0');
  const ey = Number(ext.getAttribute('cy') || '0');
  const rotRaw = Number(xfrm.getAttribute('rot') || '0');
  const rotation = rotRaw ? Math.round((rotRaw / 60000) * 10) / 10 : 0;
  const flipH = xfrm.getAttribute('flipH') === '1' || xfrm.getAttribute('flipH') === 'true';
  const flipV = xfrm.getAttribute('flipV') === '1' || xfrm.getAttribute('flipV') === 'true';

  const rx = parent.x + (ox / slideW) * parent.w;
  const ry = parent.y + (oy / slideH) * parent.h;
  const rw = (ex / slideW) * parent.w;
  const rh = (ey / slideH) * parent.h;
  return { x: rx, y: ry, w: rw, h: rh, rotation, flipH, flipV };
}

function mapAnimationEffect(
  presetClass: string,
  presetID: number,
  subtype: number
): PptAnimationEffect {
  if (presetClass === 'exit') {
    if (presetID === 2 || presetID === 12) return 'fly_out';
    return 'fade_out';
  }
  if (presetClass === 'emph') {
    if (presetID === 6 || presetID === 8 || presetID === 9 || presetID === 26) return 'pulse';
    return 'bounce';
  }
  // Entrance presets
  switch (presetID) {
    case 1:
      return 'appear';
    case 2: // Fly In
      if (subtype === 8) return 'fly_left';
      if (subtype === 2) return 'fly_right';
      if (subtype === 1) return 'fly_down';
      return 'fly_up';
    case 10:
      return 'fade';
    case 22:
    case 4:
      return 'wipe';
    case 23:
    case 53:
    case 16:
      return 'zoom';
    case 26:
      return 'bounce';
    default:
      return 'fade';
  }
}

function parseSlideAnimations(doc: Document): Map<string, PptAnimationDef[]> {
  const result = new Map<string, PptAnimationDef[]>();
  const timing = findDesc(doc.documentElement, 'timing');
  if (!timing) return result;

  const mainSeq = findAllDesc(timing, 'cTn').find(
    (ctn) => ctn.getAttribute('nodeType') === 'mainSeq'
  );
  if (!mainSeq) return result;

  let orderCounter = 1;
  const childTnLst = firstChild(mainSeq, 'childTnLst');
  if (!childTnLst) return result;

  const topPars = directChildren(childTnLst, 'par');
  for (const clickPar of topPars) {
    const clickCtn = firstChild(clickPar, 'cTn');
    const clickChildList = firstChild(clickCtn, 'childTnLst');
    if (!clickChildList) continue;

    let firstInClickGroup = true;
    for (const innerPar of directChildren(clickChildList, 'par')) {
      const innerCtn = firstChild(innerPar, 'cTn');
      const innerChildList = firstChild(innerCtn, 'childTnLst');
      if (!innerChildList) continue;

      for (const effectPar of directChildren(innerChildList, 'par')) {
        const effCtn = firstChild(effectPar, 'cTn');
        if (!effCtn) continue;
        const presetClass = (effCtn.getAttribute('presetClass') || 'entr').toLowerCase();
        const presetID = Number(effCtn.getAttribute('presetID') || '10');
        const subtype = Number(effCtn.getAttribute('presetSubtype') || '0');
        const nodeType = (effCtn.getAttribute('nodeType') || '').toLowerCase();

        const spTgt = findDesc(effectPar, 'spTgt');
        const spid = spTgt?.getAttribute('spid') || '';
        if (!spid) continue;

        const durNode = findAllDesc(effectPar, 'cTn').find((n) => n.getAttribute('dur'));
        const durRaw = Number(durNode?.getAttribute('dur') || '500');
        const durationMs = Number.isFinite(durRaw) && durRaw > 0 && durRaw < 15000 ? durRaw : 450;
        const condNode = firstChild(firstChild(effCtn, 'stCondLst'), 'cond');
        const delayRaw = Number(condNode?.getAttribute('delay') || '0');
        const delayMs = Number.isFinite(delayRaw) && delayRaw > 0 && delayRaw < 10000 ? delayRaw : 0;

        let trigger: PptAnimationTrigger = 'onClick';
        if (nodeType === 'witheffect' || (!firstInClickGroup && nodeType !== 'aftereffect')) {
          trigger = 'withPrevious';
        } else if (nodeType === 'aftereffect') {
          trigger = 'afterPrevious';
        }
        firstInClickGroup = false;

        const def: PptAnimationDef = {
          id: createId('anim'),
          effect: mapAnimationEffect(presetClass, presetID, subtype),
          trigger,
          durationMs,
          delayMs,
          order: orderCounter++,
        };
        const existing = result.get(spid) || [];
        existing.push(def);
        result.set(spid, existing);
      }
    }
  }
  return result;
}

function parseSlideTransition(doc: Document): PptSlideTransition | undefined {
  const tr = findDesc(doc.documentElement, 'transition');
  if (!tr) return undefined;
  const spd = tr.getAttribute('spd') || 'med';
  const durationMs = spd === 'fast' ? 350 : spd === 'slow' ? 950 : 600;
  let type: PptTransitionType = 'none';
  if (firstChild(tr, 'fade')) type = 'fade';
  else if (firstChild(tr, 'push')) type = 'push';
  else if (firstChild(tr, 'wipe') || firstChild(tr, 'cover') || firstChild(tr, 'pull')) type = 'wipe';
  else if (firstChild(tr, 'zoom') || firstChild(tr, 'circle') || firstChild(tr, 'diamond')) type = 'zoom';
  else if (firstChild(tr, 'dissolve')) type = 'dissolve';
  else if (firstChild(tr, 'cut')) type = 'none';
  return { type, durationMs };
}

function getEmbedRelId(blipOrMedia: Element | null | undefined): string {
  if (!blipOrMedia) return '';
  return (
    blipOrMedia.getAttribute('r:embed') ||
    blipOrMedia.getAttribute('r:link') ||
    blipOrMedia.getAttributeNS(
      'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
      'embed'
    ) ||
    blipOrMedia.getAttributeNS(
      'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
      'link'
    ) ||
    ''
  );
}

function guessExtFromPath(p: string): string {
  const ext = p.split('.').pop()?.toLowerCase() || '';
  return ext;
}

async function parseChartXml(
  zip: JSZip,
  chartPath: string,
  theme: ParsedTheme,
  clrMap: Record<string, string>
): Promise<ChartConfig | null> {
  const file = zip.file(chartPath);
  if (!file) return null;
  const doc = parseXml(await file.async('string'));
  if (!doc) return null;
  const root = doc.documentElement;
  const plotArea = findDesc(root, 'plotArea');
  if (!plotArea) return null;

  let kind: ChartKind = 'col';
  let chartEl: Element | null = null;
  if ((chartEl = firstChild(plotArea, 'barChart'))) {
    const dir = firstChild(chartEl, 'barDir')?.getAttribute('val');
    kind = dir === 'bar' ? 'bar' : 'col';
  } else if ((chartEl = firstChild(plotArea, 'lineChart'))) {
    kind = 'line';
  } else if ((chartEl = firstChild(plotArea, 'areaChart'))) {
    kind = 'area';
  } else if ((chartEl = firstChild(plotArea, 'pieChart'))) {
    kind = 'pie';
  } else if ((chartEl = firstChild(plotArea, 'doughnutChart'))) {
    kind = 'doughnut';
  } else {
    return null;
  }

  const titleEl = findDesc(findDesc(root, 'title'), 'tx');
  const title = titleEl ? findAllDesc(titleEl, 't').map((n) => n.textContent || '').join('') : undefined;

  const serEls = directChildren(chartEl, 'ser');
  let categories: string[] = [];
  const series = serEls.map((ser, sIdx) => {
    const txEl = firstChild(ser, 'tx');
    const name =
      findDesc(txEl, 'v')?.textContent ||
      findDesc(txEl, 't')?.textContent ||
      `系列 ${sIdx + 1}`;

    if (categories.length === 0) {
      const catEl = firstChild(ser, 'cat');
      const pts = findAllDesc(catEl, 'pt');
      categories = pts.map((pt) => findDesc(pt, 'v')?.textContent || '');
    }

    const valEl = firstChild(ser, 'val');
    const valPts = findAllDesc(valEl, 'pt');
    const values = valPts.map((pt) => Number(findDesc(pt, 'v')?.textContent || '0') || 0);

    const spPr = firstChild(ser, 'spPr');
    const color =
      resolveColorNode(firstChild(spPr, 'solidFill'), theme, clrMap)?.hex ||
      CHART_PALETTE[sIdx % CHART_PALETTE.length];

    return { name, color, values };
  });

  if (series.length === 0) return null;
  return {
    kind,
    title: title || undefined,
    categories,
    series,
    showLegend: Boolean(findDesc(root, 'legend')),
    textColor: '#F8FAFC',
    bgColor: 'rgba(15, 23, 42, 0.78)',
  };
}

function parseTableElement(
  tbl: Element,
  theme: ParsedTheme,
  clrMap: Record<string, string>,
  rels: Record<string, string>,
  slidePathToNum: Map<string, number>,
  slideWidthPt: number
): TableConfig {
  const tblGrid = firstChild(tbl, 'tblGrid');
  const gridCols = directChildren(tblGrid, 'gridCol');
  const colRaw = gridCols.map((gc) => Math.max(1, Number(gc.getAttribute('w') || '1')));
  const colSum = colRaw.reduce((a, b) => a + b, 0) || 1;
  const colWidths = colRaw.map((w) => Math.round((w / colSum) * 1000) / 10);

  const trEls = directChildren(tbl, 'tr');
  const rowRaw = trEls.map((tr) => Math.max(1, Number(tr.getAttribute('h') || '1')));
  const rowSum = rowRaw.reduce((a, b) => a + b, 0) || 1;
  const rowHeights = rowRaw.map((h) => Math.round((h / rowSum) * 1000) / 10);

  const tblPr = firstChild(tbl, 'tblPr');
  const headerRow = tblPr?.getAttribute('firstRow') === '1';

  const rows: TableCellData[][] = trEls.map((tr, rIdx) => {
    const tcEls = directChildren(tr, 'tc');
    return tcEls.map((tc) => {
      const hMerge = tc.getAttribute('hMerge') === '1';
      const vMerge = tc.getAttribute('vMerge') === '1';
      const colSpan = Number(tc.getAttribute('gridSpan') || '1');
      const rowSpan = Number(tc.getAttribute('rowSpan') || '1');
      const tcPr = firstChild(tc, 'tcPr');
      const solid = resolveColorNode(firstChild(tcPr, 'solidFill'), theme, clrMap);
      const txBody = firstChild(tc, 'txBody');
      const { paragraphs } = parseParagraphs(
        txBody,
        theme,
        clrMap,
        rels,
        slidePathToNum,
        14,
        solid?.hex ? (isColorLight(solid.hex) ? '#0F172A' : '#F8FAFC') : '#F8FAFC',
        'left',
        rIdx === 0 && headerRow,
        slideWidthPt
      );
      const text = paragraphs.map((p) => p.runs.map((r) => r.text).join('')).join('\n');
      const firstRun = paragraphs[0]?.runs[0];
      return {
        text,
        richText: paragraphs.length > 0 ? paragraphs : undefined,
        fillColor: solid
          ? solid.alpha < 1
            ? hexToRgba(solid.hex, solid.alpha)
            : solid.hex
          : rIdx === 0 && headerRow
            ? '#1E3A8A'
            : '#0F172A',
        textColor: firstRun?.color || (solid && isColorLight(solid.hex) ? '#0F172A' : '#F8FAFC'),
        fontSize: firstRun?.fontSize,
        bold: firstRun?.bold || (rIdx === 0 && headerRow),
        align:
          paragraphs[0]?.align === 'justify' ? 'left' : paragraphs[0]?.align || 'left',
        colSpan: colSpan > 1 ? colSpan : undefined,
        rowSpan: rowSpan > 1 ? rowSpan : undefined,
        hidden: hMerge || vMerge,
      };
    });
  });

  return {
    rows,
    colWidths,
    rowHeights,
    headerRow,
    borderColor: '#475569',
    borderWidth: 1,
    defaultFontSize: 18,
  };
}

function isColorLight(hex: string): boolean {
  const [r, g, b] = hexToRgb(hex);
  return r * 0.299 + g * 0.587 + b * 0.114 > 155;
}

function hexToRgba(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
}

function extractPlaceholders(doc: Document, theme: ParsedTheme, clrMap: Record<string, string>): Map<string, PlaceholderStyle> {
  const map = new Map<string, PlaceholderStyle>();
  for (const sp of findAllDesc(doc.documentElement, 'sp')) {
    const ph = findDesc(sp, 'ph');
    if (!ph) continue;
    const type = ph.getAttribute('type') || 'body';
    const idx = ph.getAttribute('idx') || '';
    const xfrm = firstChild(firstChild(sp, 'spPr'), 'xfrm');
    const off = firstChild(xfrm, 'off');
    const ext = firstChild(xfrm, 'ext');
    const style: PlaceholderStyle = {};
    if (off && ext) {
      style.x = Number(off.getAttribute('x') || '0');
      style.y = Number(off.getAttribute('y') || '0');
      style.w = Number(ext.getAttribute('cx') || '0');
      style.h = Number(ext.getAttribute('cy') || '0');
    }
    const lvl1 = findDesc(findDesc(sp, 'txBody'), 'lvl1pPr');
    const defRPr = firstChild(lvl1, 'defRPr');
    if (defRPr?.getAttribute('sz')) {
      style.fontSize = Number(defRPr.getAttribute('sz')) / 100;
    }
    const col = resolveColorNode(firstChild(defRPr, 'solidFill'), theme, clrMap);
    if (col) style.color = col.hex;
    if (lvl1?.getAttribute('algn')) style.align = parseAlignment(lvl1.getAttribute('algn'));
    if (idx) map.set(`${type}:${idx}`, style);
    if (!map.has(type)) map.set(type, style);
  }
  return map;
}

async function renderThumbnailDataUrl(slide: PptSlideData): Promise<string> {
  if (typeof document === 'undefined') return '';
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 192;
    canvas.height = 108;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';

    // Background
    if (slide.bgGradient && slide.bgGradient.stops.length > 0) {
      const grad = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
      for (const s of slide.bgGradient.stops) {
        grad.addColorStop(Math.max(0, Math.min(1, s.pos / 100)), s.color);
      }
      ctx.fillStyle = grad;
    } else {
      ctx.fillStyle = slide.bgColor || '#0F172A';
    }
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Draw shapes & text previews
    for (const lyr of slide.layers) {
      if (!lyr.visible) continue;
      const x = (lyr.x / 100) * canvas.width;
      const y = (lyr.y / 100) * canvas.height;
      const w = (lyr.width / 100) * canvas.width;
      const h = (lyr.height / 100) * canvas.height;

      if (lyr.type === 'shape' && lyr.shapeConfig) {
        const sc = lyr.shapeConfig;
        if (sc.fillColor && sc.fillColor !== 'transparent' && sc.fillColor !== 'none') {
          ctx.fillStyle = sc.fillColor;
          ctx.globalAlpha = sc.fillOpacity ?? 1;
          if (sc.preset === 'ellipse') {
            ctx.beginPath();
            ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
            ctx.fill();
          } else {
            ctx.fillRect(x, y, w, h);
          }
          ctx.globalAlpha = 1;
        }
        const text =
          sc.text ||
          sc.richText?.map((p) => p.runs.map((r) => r.text).join('')).join(' ') ||
          '';
        if (text.trim()) {
          ctx.fillStyle = sc.textColor || (isColorLight(slide.bgColor) ? '#0F172A' : '#F8FAFC');
          ctx.font = `bold ${Math.max(5, Math.min(14, Math.round(h * 0.24)))}px sans-serif`;
          ctx.fillText(text.trim().slice(0, 22), x + 2, y + Math.min(h - 2, 12), Math.max(4, w - 4));
        }
      } else if (lyr.type === 'image') {
        ctx.fillStyle = 'rgba(148, 163, 184, 0.35)';
        ctx.fillRect(x, y, w, h);
      } else if (lyr.type === 'table') {
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.6)';
        ctx.lineWidth = 0.8;
        ctx.strokeRect(x, y, w, h);
      }
    }

    return canvas.toDataURL('image/jpeg', 0.72);
  } catch {
    return '';
  }
}

export async function parsePptxToDeck(
  file: File,
  defaults: GlobalDefaults,
  onProgress?: (pct: number, message: string) => void
): Promise<{
  deck: PptDeckData;
  assets: MediaAsset[];
  parsedSlides: ParsedPptSlide[];
  firstThumbnailDataUrl: string;
}> {
  const lowerName = (file.name || '').toLowerCase();
  if (lowerName.endsWith('.ppt') && !lowerName.endsWith('.pptx')) {
    throw new Error('仅支持 .pptx 格式，不支持旧版二进制 .ppt 文件');
  }
  if (!lowerName.endsWith('.pptx')) {
    throw new Error('仅支持 .pptx 格式文件');
  }

  onProgress?.(5, '正在读取 PPTX 文件结构');
  const buf = await file.arrayBuffer();
  const zip = await JSZip.loadAsync(buf);

  const presFile = zip.file('ppt/presentation.xml');
  if (!presFile) {
    throw new Error('无效的 PPTX 文件：缺少 presentation.xml');
  }
  const presDoc = parseXml(await presFile.async('string'));
  if (!presDoc) {
    throw new Error('无法解析 presentation.xml');
  }

  const presRels = await readRels(zip, 'ppt/presentation.xml');
  const sldSz = findDesc(presDoc.documentElement, 'sldSz');
  const widthEmu = Number(sldSz?.getAttribute('cx') || '12192000'); // default 16:9
  const heightEmu = Number(sldSz?.getAttribute('cy') || '6858000');
  const slideWidthPt = widthEmu / 12700;
  const aspectRatio = widthEmu > 0 && heightEmu > 0 ? widthEmu / heightEmu : 16 / 9;

  // Theme lookup
  let themePath = 'ppt/theme/theme1.xml';
  for (const target of Object.values(presRels)) {
    if (target.includes('theme/') && target.endsWith('.xml')) {
      themePath = target;
      break;
    }
  }
  const theme = await parseTheme(zip, themePath);

  // Slide path ordering
  const sldIdLst = findDesc(presDoc.documentElement, 'sldIdLst');
  const slidePaths: string[] = [];
  for (const sldId of directChildren(sldIdLst, 'sldId')) {
    const rId =
      sldId.getAttribute('r:id') ||
      sldId.getAttributeNS(
        'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
        'id'
      ) ||
      '';
    if (rId && presRels[rId]) {
      slidePaths.push(presRels[rId]);
    }
  }

  if (slidePaths.length === 0) {
    throw new Error('PPTX 中未找到任何幻灯片页面');
  }

  const slidePathToNum = new Map<string, number>();
  slidePaths.forEach((p, idx) => slidePathToNum.set(p, idx + 1));

  // Shared media cache across slides (zipPath -> { mediaId, asset })
  const mediaCache = new Map<string, { mediaId: string; asset: MediaAsset }>();
  const assets: MediaAsset[] = [];

  const registerZipMedia = async (
    zipPath: string,
    kindHint: 'image' | 'video' | 'audio'
  ): Promise<{ mediaId: string; fileName: string } | null> => {
    const existing = mediaCache.get(zipPath);
    if (existing) {
      return { mediaId: existing.mediaId, fileName: existing.asset.fileName };
    }
    const zf = zip.file(zipPath);
    if (!zf) return null;
    const rawBlob = await zf.async('blob');
    const fileName = zipPath.split('/').pop() || `${kindHint}_asset`;
    const ext = guessExtFromPath(fileName);
    const mimeType =
      inferMediaMime(fileName, rawBlob.type) ||
      (ext === 'png'
        ? 'image/png'
        : ext === 'jpg' || ext === 'jpeg'
          ? 'image/jpeg'
          : ext === 'webp'
            ? 'image/webp'
            : ext === 'gif'
              ? 'image/gif'
              : kindHint === 'video'
                ? 'video/mp4'
                : kindHint === 'audio'
                  ? 'audio/mpeg'
                  : 'image/png');
    const typedBlob = rawBlob.type ? rawBlob : rawBlob.slice(0, rawBlob.size, mimeType);
    const mediaId = createId('pptm');
    await saveMediaBlob(mediaId, typedBlob, fileName);

    const asset: MediaAsset = {
      id: createId('ast'),
      name: fileName.replace(/\.[^.]+$/, ''),
      type: kindHint,
      mediaId,
      fileName,
      mimeType,
      sizeBytes: typedBlob.size,
      createdAt: new Date().toISOString(),
    };
    mediaCache.set(zipPath, { mediaId, asset });
    assets.push(asset);
    return { mediaId, fileName };
  };

  const masterCache = new Map<string, LayoutOrMasterContext>();
  const layoutCache = new Map<string, LayoutOrMasterContext>();

  const parseBgFromNode = async (
    bgEl: Element | null | undefined,
    rels: Record<string, string>,
    clrMap: Record<string, string>
  ): Promise<{
    bgColor?: string;
    bgGradient?: { type: 'linear' | 'radial'; angleDeg: number; stops: ShapeGradientStop[] };
    bgMediaId?: string;
  }> => {
    if (!bgEl) return {};
    const bgPr = firstChild(bgEl, 'bgPr');
    if (bgPr) {
      const solid = resolveColorNode(firstChild(bgPr, 'solidFill'), theme, clrMap);
      if (solid) return { bgColor: solid.hex };
      const gradEl = firstChild(bgPr, 'gradFill');
      if (gradEl) {
        const bgGradient = parseGradientFill(gradEl, theme, clrMap);
        if (bgGradient) return { bgGradient, bgColor: bgGradient.stops[0]?.color };
      }
      const blip = firstChild(firstChild(bgPr, 'blipFill'), 'blip');
      const rId = getEmbedRelId(blip);
      if (rId && rels[rId]) {
        const reg = await registerZipMedia(rels[rId], 'image');
        if (reg) return { bgMediaId: reg.mediaId };
      }
    }
    const bgRef = firstChild(bgEl, 'bgRef');
    if (bgRef) {
      const refCol = resolveColorNode(bgRef, theme, clrMap);
      if (refCol) return { bgColor: refCol.hex };
    }
    return {};
  };

  const parseShapeTree = async (
    spTree: Element | null | undefined,
    parent: AffineTransform,
    rels: Record<string, string>,
    clrMap: Record<string, string>,
    placeholders: Map<string, PlaceholderStyle>,
    animMap: Map<string, PptAnimationDef[]> | null,
    isMasterBackground: boolean
  ): Promise<ProgramLayer[]> => {
    if (!spTree) return [];
    const layers: ProgramLayer[] = [];

    for (const node of directChildren(spTree)) {
      const tag = getLocal(node);
      if (tag === 'grpSp') {
        const grpSpPr = firstChild(node, 'grpSpPr');
        const xfrm = firstChild(grpSpPr, 'xfrm');
        const box = extractBoxTransform(xfrm, parent, widthEmu, heightEmu);
        const chOff = firstChild(xfrm, 'chOff');
        const chExt = firstChild(xfrm, 'chExt');
        if (box && chOff && chExt) {
          const cw = Number(chExt.getAttribute('cx') || '1') || 1;
          const ch = Number(chExt.getAttribute('cy') || '1') || 1;
          const cx = Number(chOff.getAttribute('x') || '0');
          const cy = Number(chOff.getAttribute('y') || '0');
          // Map child coordinates inside parent box proportionally
          const subParent: AffineTransform = {
            x: box.x - (cx / cw) * box.w,
            y: box.y - (cy / ch) * box.h,
            w: (box.w / cw) * widthEmu,
            h: (box.h / ch) * heightEmu,
          };
          const nested = await parseShapeTree(
            node,
            subParent,
            rels,
            clrMap,
            placeholders,
            animMap,
            isMasterBackground
          );
          layers.push(...nested);
        }
        continue;
      }

      if (tag === 'sp' || tag === 'cxnSp') {
        const nvPr = findDesc(node, 'nvSpPr') || findDesc(node, 'nvCxnSpPr');
        const cNvPr = firstChild(nvPr, 'cNvPr');
        const spid = cNvPr?.getAttribute('id') || '';
        const name = cNvPr?.getAttribute('name') || '图形';
        const ph = findDesc(nvPr, 'ph');
        const phType = ph?.getAttribute('type') || (ph ? 'body' : '');
        const phIdx = ph?.getAttribute('idx') || '';
        const phStyle = ph
          ? placeholders.get(`${phType}:${phIdx}`) || placeholders.get(phType)
          : undefined;

        // Skip master placeholder frames when rendering master background
        if (isMasterBackground && ph) continue;

        const spPr = firstChild(node, 'spPr');
        let box = extractBoxTransform(firstChild(spPr, 'xfrm'), parent, widthEmu, heightEmu);
        if (!box && phStyle && phStyle.w && phStyle.h) {
          box = {
            x: ((phStyle.x || 0) / widthEmu) * 100,
            y: ((phStyle.y || 0) / heightEmu) * 100,
            w: (phStyle.w / widthEmu) * 100,
            h: (phStyle.h / heightEmu) * 100,
            rotation: 0,
            flipH: false,
            flipV: false,
          };
        }
        if (!box || box.w <= 0.05 || box.h <= 0.05) continue;

        // Geometry
        const prstGeom = firstChild(spPr, 'prstGeom');
        const custGeom = firstChild(spPr, 'custGeom');
        let preset: ShapePresetKind = tag === 'cxnSp' ? 'line' : 'rect';
        let svgPath: string | undefined;
        let pathW: number | undefined;
        let pathH: number | undefined;
        if (custGeom) {
          const parsedPath = parseCustomGeomPath(custGeom);
          if (parsedPath) {
            preset = 'custom';
            svgPath = parsedPath.d;
            pathW = parsedPath.w;
            pathH = parsedPath.h;
          }
        } else if (prstGeom?.getAttribute('prst')) {
          preset = mapPresetGeom(prstGeom.getAttribute('prst')!);
        }

        // Fill
        let fillColor: string | undefined = 'transparent';
        let fillOpacity = 1;
        let fillGradient: ShapeConfig['fillGradient'];
        const spNoFill = firstChild(spPr, 'noFill');
        const spSolid = firstChild(spPr, 'solidFill');
        const spGrad = firstChild(spPr, 'gradFill');
        if (spNoFill) {
          fillColor = 'transparent';
        } else if (spSolid) {
          const c = resolveColorNode(spSolid, theme, clrMap);
          if (c) {
            fillColor = c.hex;
            fillOpacity = c.alpha;
          }
        } else if (spGrad) {
          fillGradient = parseGradientFill(spGrad, theme, clrMap);
          if (fillGradient) fillColor = fillGradient.stops[0]?.color;
        } else if (!ph) {
          const styleEl = firstChild(node, 'style');
          const fillRef = firstChild(styleEl, 'fillRef');
          const idxNum = Number(fillRef?.getAttribute('idx') || '0');
          if (fillRef && idxNum > 0) {
            const c = resolveColorNode(fillRef, theme, clrMap);
            if (c) {
              fillColor = c.hex;
              fillOpacity = c.alpha;
            }
          }
        }

        // Stroke
        const ln = firstChild(spPr, 'ln');
        let strokeColor: string | undefined = 'transparent';
        let strokeWidth = 0;
        let strokeDash: ShapeConfig['strokeDash'] = 'solid';
        let arrowStart = false;
        let arrowEnd = false;
        if (ln && !firstChild(ln, 'noFill')) {
          const lnSolid = firstChild(ln, 'solidFill');
          const lnCol = resolveColorNode(lnSolid, theme, clrMap);
          if (lnCol) {
            strokeColor = lnCol.hex;
            const wEmu = Number(ln.getAttribute('w') || '12700');
            strokeWidth = Math.max(1, Math.round((wEmu / 12700) * (1280 / Math.max(400, slideWidthPt))));
          }
          const prstDash = firstChild(ln, 'prstDash')?.getAttribute('val') || '';
          if (prstDash.includes('dot')) strokeDash = 'dot';
          else if (prstDash.includes('dash')) strokeDash = 'dash';
          const headEnd = firstChild(ln, 'headEnd');
          const tailEnd = firstChild(ln, 'tailEnd');
          if (headEnd && headEnd.getAttribute('type') && headEnd.getAttribute('type') !== 'none') {
            arrowStart = true;
          }
          if (tailEnd && tailEnd.getAttribute('type') && tailEnd.getAttribute('type') !== 'none') {
            arrowEnd = true;
          }
        }

        // Shadow
        const outerShdw = firstChild(firstChild(spPr, 'effectLst'), 'outerShdw');
        let shadow: string | undefined;
        if (outerShdw) {
          const sc = resolveColorNode(outerShdw, theme, clrMap);
          const blur = Math.round(Number(outerShdw.getAttribute('blurRad') || '38100') / 12700);
          const dist = Math.round(Number(outerShdw.getAttribute('dist') || '25400') / 12700);
          shadow = `${dist}px ${dist}px ${Math.max(2, blur)}px ${hexToRgba(sc?.hex || '#000000', sc?.alpha ?? 0.35)}`;
        }

        // Rich Text
        const txBody = firstChild(node, 'txBody');
        const defaultSzPt = phStyle?.fontSize || (phType === 'title' || phType === 'ctrTitle' ? 36 : 18);
        const defaultTextCol = phStyle?.color || '#FFFFFF';
        const defaultAlign = phStyle?.align || (phType === 'ctrTitle' ? 'center' : 'left');
        const { paragraphs, verticalAlign } = parseParagraphs(
          txBody,
          theme,
          clrMap,
          rels,
          slidePathToNum,
          defaultSzPt,
          defaultTextCol,
          defaultAlign,
          phType === 'title' || phType === 'ctrTitle',
          slideWidthPt
        );
        const plainText = paragraphs.map((p) => p.runs.map((r) => r.text).join('')).join('\n');

        // Hyperlink on shape
        const hlinkAction = parseHyperlinkAction(
          firstChild(cNvPr, 'hlinkClick'),
          rels,
          slidePathToNum
        );
        const animations = animMap && spid ? animMap.get(spid) : undefined;

        const layer: ProgramLayer = {
          id: createId('lyr'),
          name: plainText.trim() ? plainText.trim().slice(0, 18) : name,
          type: 'shape',
          x: Math.round(box.x * 100) / 100,
          y: Math.round(box.y * 100) / 100,
          width: Math.round(box.w * 100) / 100,
          height: Math.round(box.h * 100) / 100,
          opacity: 100,
          visible: true,
          locked: false,
          fitMode: defaults.fitMode,
          color: 'transparent',
          rotation: box.rotation || undefined,
          flipH: box.flipH || undefined,
          flipV: box.flipV || undefined,
          shapeConfig: {
            preset,
            svgPath,
            pathW,
            pathH,
            fillColor,
            fillOpacity,
            fillGradient,
            strokeColor,
            strokeWidth,
            strokeDash,
            arrowStart,
            arrowEnd,
            shadow,
            roundRadius: preset === 'roundRect' ? 12 : undefined,
            text: plainText || undefined,
            textColor: paragraphs[0]?.runs[0]?.color || defaultTextCol,
            fontSize: Math.max(12, Math.round(defaultSzPt * (1280 / Math.max(400, slideWidthPt)))),
            textAlign: defaultAlign === 'justify' ? 'left' : defaultAlign,
            verticalAlign,
            richText: plainText.trim() ? paragraphs : undefined,
          },
          pptBehavior:
            animations || hlinkAction || spid
              ? { spid: spid || undefined, animations, hlinkAction }
              : undefined,
          startTime: 0,
          endTime: 0,
          loop: false,
          volume: defaults.volume,
          muted: false,
        };
        layers.push(layer);
        continue;
      }

      if (tag === 'pic') {
        const nvPicPr = firstChild(node, 'nvPicPr');
        const cNvPr = firstChild(nvPicPr, 'cNvPr');
        const nvPr = firstChild(nvPicPr, 'nvPr');
        const spid = cNvPr?.getAttribute('id') || '';
        const name = cNvPr?.getAttribute('name') || '图片';
        const spPr = firstChild(node, 'spPr');
        const box = extractBoxTransform(firstChild(spPr, 'xfrm'), parent, widthEmu, heightEmu);
        if (!box || box.w <= 0.1 || box.h <= 0.1) continue;

        // Check embedded video / audio
        const videoFile = firstChild(nvPr, 'videoFile');
        const audioFile = firstChild(nvPr, 'audioFile');
        const mediaNode = videoFile || audioFile;
        const mediaRelId = mediaNode
          ? mediaNode.getAttribute('r:link') ||
            mediaNode.getAttributeNS(
              'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
              'link'
            ) ||
            ''
          : '';
        const hlinkAction = parseHyperlinkAction(
          firstChild(cNvPr, 'hlinkClick'),
          rels,
          slidePathToNum
        );
        const animations = animMap && spid ? animMap.get(spid) : undefined;

        if (mediaRelId && rels[mediaRelId]) {
          const mediaKind = videoFile ? 'video' : 'audio';
          const reg = await registerZipMedia(rels[mediaRelId], mediaKind);
          if (reg) {
            layers.push({
              id: createId('lyr'),
              name,
              type: mediaKind,
              mediaId: reg.mediaId,
              mediaName: reg.fileName,
              x: Math.round(box.x * 100) / 100,
              y: Math.round(box.y * 100) / 100,
              width: Math.round(box.w * 100) / 100,
              height: Math.round(box.h * 100) / 100,
              opacity: 100,
              visible: true,
              locked: false,
              fitMode: 'contain',
              color: 'transparent',
              rotation: box.rotation || undefined,
              flipH: box.flipH || undefined,
              flipV: box.flipV || undefined,
              pptBehavior:
                animations || hlinkAction || spid
                  ? { spid: spid || undefined, animations, hlinkAction }
                  : undefined,
              startTime: 0,
              endTime: 0,
              loop: false,
              volume: defaults.volume,
              muted: false,
            });
            continue;
          }
        }

        const blipFill = firstChild(node, 'blipFill');
        const blip = firstChild(blipFill, 'blip');
        const rId = getEmbedRelId(blip);
        if (!rId || !rels[rId]) continue;
        const reg = await registerZipMedia(rels[rId], 'image');
        if (!reg) continue;

        const srcRect = firstChild(blipFill, 'srcRect');
        const crop = srcRect
          ? {
              top: Math.max(0, Math.min(45, Number(srcRect.getAttribute('t') || '0') / 1000)),
              right: Math.max(0, Math.min(45, Number(srcRect.getAttribute('r') || '0') / 1000)),
              bottom: Math.max(0, Math.min(45, Number(srcRect.getAttribute('b') || '0') / 1000)),
              left: Math.max(0, Math.min(45, Number(srcRect.getAttribute('l') || '0') / 1000)),
            }
          : undefined;

        layers.push({
          id: createId('lyr'),
          name,
          type: 'image',
          mediaId: reg.mediaId,
          mediaName: reg.fileName,
          x: Math.round(box.x * 100) / 100,
          y: Math.round(box.y * 100) / 100,
          width: Math.round(box.w * 100) / 100,
          height: Math.round(box.h * 100) / 100,
          opacity: 100,
          visible: true,
          locked: false,
          fitMode: 'contain',
          color: 'transparent',
          crop,
          rotation: box.rotation || undefined,
          flipH: box.flipH || undefined,
          flipV: box.flipV || undefined,
          pptBehavior:
            animations || hlinkAction || spid
              ? { spid: spid || undefined, animations, hlinkAction }
              : undefined,
          startTime: 0,
          endTime: 0,
          loop: false,
          volume: defaults.volume,
          muted: false,
        });
        continue;
      }

      if (tag === 'graphicFrame') {
        const nvGfPr = firstChild(node, 'nvGraphicFramePr');
        const cNvPr = firstChild(nvGfPr, 'cNvPr');
        const spid = cNvPr?.getAttribute('id') || '';
        const name = cNvPr?.getAttribute('name') || '对象';
        const xfrm = firstChild(node, 'xfrm');
        const box = extractBoxTransform(xfrm, parent, widthEmu, heightEmu);
        if (!box || box.w <= 0.1 || box.h <= 0.1) continue;
        const animations = animMap && spid ? animMap.get(spid) : undefined;

        const graphicData = findDesc(node, 'graphicData');
        if (!graphicData) continue;

        // 1) Table
        const tbl = firstChild(graphicData, 'tbl');
        if (tbl) {
          const tableConfig = parseTableElement(
            tbl,
            theme,
            clrMap,
            rels,
            slidePathToNum,
            slideWidthPt
          );
          layers.push({
            id: createId('lyr'),
            name: name || '表格',
            type: 'table',
            x: Math.round(box.x * 100) / 100,
            y: Math.round(box.y * 100) / 100,
            width: Math.round(box.w * 100) / 100,
            height: Math.round(box.h * 100) / 100,
            opacity: 100,
            visible: true,
            locked: false,
            fitMode: defaults.fitMode,
            color: 'transparent',
            tableConfig,
            pptBehavior: animations || spid ? { spid: spid || undefined, animations } : undefined,
            startTime: 0,
            endTime: 0,
            loop: false,
            volume: defaults.volume,
            muted: false,
          });
          continue;
        }

        // 2) Chart
        const chartRef = firstChild(graphicData, 'chart');
        if (chartRef) {
          const rId =
            chartRef.getAttribute('r:id') ||
            chartRef.getAttributeNS(
              'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
              'id'
            ) ||
            '';
          if (rId && rels[rId]) {
            const chartConfig = await parseChartXml(zip, rels[rId], theme, clrMap);
            if (chartConfig) {
              layers.push({
                id: createId('lyr'),
                name: chartConfig.title || name || '图表',
                type: 'chart',
                x: Math.round(box.x * 100) / 100,
                y: Math.round(box.y * 100) / 100,
                width: Math.round(box.w * 100) / 100,
                height: Math.round(box.h * 100) / 100,
                opacity: 100,
                visible: true,
                locked: false,
                fitMode: defaults.fitMode,
                color: 'transparent',
                chartConfig,
                pptBehavior:
                  animations || spid ? { spid: spid || undefined, animations } : undefined,
                startTime: 0,
                endTime: 0,
                loop: false,
                volume: defaults.volume,
                muted: false,
              });
            }
          }
          continue;
        }

        // 3) SmartArt diagram drawing fallback
        const relIds = firstChild(graphicData, 'relIds');
        if (relIds) {
          const dgmDrawingPath = Object.values(rels).find(
            (p) => p.includes('diagrams/drawing') && p.endsWith('.xml')
          );
          if (dgmDrawingPath && zip.file(dgmDrawingPath)) {
            const dgmDoc = parseXml(await zip.file(dgmDrawingPath)!.async('string'));
            const dgmRels = await readRels(zip, dgmDrawingPath);
            const dgmTree = findDesc(dgmDoc?.documentElement, 'spTree');
            if (dgmTree) {
              const subLayers = await parseShapeTree(
                dgmTree,
                { x: box.x, y: box.y, w: box.w, h: box.h },
                dgmRels,
                clrMap,
                placeholders,
                null,
                false
              );
              layers.push(...subLayers);
            }
          }
        }
      }
    }

    return layers;
  };

  const loadMaster = async (masterPath: string): Promise<LayoutOrMasterContext> => {
    const cached = masterCache.get(masterPath);
    if (cached) return cached;
    const empty: LayoutOrMasterContext = {
      rels: {},
      clrMap: { ...DEFAULT_CLR_MAP },
      placeholders: new Map(),
      showMasterSp: true,
      bgShapes: [],
    };
    const file = zip.file(masterPath);
    if (!file) return empty;
    const doc = parseXml(await file.async('string'));
    if (!doc) return empty;
    const rels = await readRels(zip, masterPath);
    const clrMap = parseColorMap(firstChild(doc.documentElement, 'clrMap'), DEFAULT_CLR_MAP);
    const cSld = firstChild(doc.documentElement, 'cSld');
    const bg = await parseBgFromNode(firstChild(cSld, 'bg'), rels, clrMap);
    const placeholders = extractPlaceholders(doc, theme, clrMap);
    const bgShapes = await parseShapeTree(
      firstChild(cSld, 'spTree'),
      { x: 0, y: 0, w: 100, h: 100 },
      rels,
      clrMap,
      placeholders,
      null,
      true
    );
    const ctx: LayoutOrMasterContext = {
      rels,
      clrMap,
      ...bg,
      placeholders,
      showMasterSp: true,
      bgShapes,
    };
    masterCache.set(masterPath, ctx);
    return ctx;
  };

  const loadLayout = async (layoutPath: string): Promise<{
    layout: LayoutOrMasterContext;
    master: LayoutOrMasterContext;
  }> => {
    const rels = await readRels(zip, layoutPath);
    const masterPath = Object.values(rels).find(
      (p) => p.includes('slideMasters/') && p.endsWith('.xml')
    );
    const master = masterPath
      ? await loadMaster(masterPath)
      : {
          rels: {},
          clrMap: { ...DEFAULT_CLR_MAP },
          placeholders: new Map<string, PlaceholderStyle>(),
          showMasterSp: true,
          bgShapes: [] as ProgramLayer[],
        };

    const cached = layoutCache.get(layoutPath);
    if (cached) return { layout: cached, master };

    const file = zip.file(layoutPath);
    if (!file) return { layout: master, master };
    const doc = parseXml(await file.async('string'));
    if (!doc) return { layout: master, master };

    const showMasterSp = doc.documentElement.getAttribute('showMasterSp') !== '0';
    const clrMap = parseColorMap(firstChild(doc.documentElement, 'clrMapOvr'), master.clrMap);
    const cSld = firstChild(doc.documentElement, 'cSld');
    const bg = await parseBgFromNode(firstChild(cSld, 'bg'), rels, clrMap);
    const ownPlaceholders = extractPlaceholders(doc, theme, clrMap);
    const mergedPlaceholders = new Map(master.placeholders);
    ownPlaceholders.forEach((v, k) => mergedPlaceholders.set(k, v));

    const bgShapes = await parseShapeTree(
      firstChild(cSld, 'spTree'),
      { x: 0, y: 0, w: 100, h: 100 },
      rels,
      clrMap,
      mergedPlaceholders,
      null,
      true
    );

    const layout: LayoutOrMasterContext = {
      rels,
      clrMap,
      bgColor: bg.bgColor || master.bgColor,
      bgGradient: bg.bgGradient || master.bgGradient,
      bgMediaId: bg.bgMediaId || master.bgMediaId,
      placeholders: mergedPlaceholders,
      showMasterSp,
      bgShapes,
    };
    layoutCache.set(layoutPath, layout);
    return { layout, master };
  };

  const deckGroupId = createId('pptdeck');
  const slides: PptSlideData[] = [];
  const parsedSlides: ParsedPptSlide[] = [];

  for (let i = 0; i < slidePaths.length; i++) {
    const sp = slidePaths[i];
    const pct = 10 + Math.round(((i + 1) / slidePaths.length) * 85);
    onProgress?.(pct, `正在解析第 ${i + 1} / ${slidePaths.length} 页`);

    const sf = zip.file(sp);
    if (!sf) continue;
    const doc = parseXml(await sf.async('string'));
    if (!doc) continue;

    const slideRels = await readRels(zip, sp);
    const layoutPath = Object.values(slideRels).find(
      (p) => p.includes('slideLayouts/') && p.endsWith('.xml')
    );
    const { layout, master } = layoutPath
      ? await loadLayout(layoutPath)
      : {
          layout: {
            rels: {},
            clrMap: { ...DEFAULT_CLR_MAP },
            placeholders: new Map<string, PlaceholderStyle>(),
            showMasterSp: true,
            bgShapes: [] as ProgramLayer[],
          },
          master: {
            rels: {},
            clrMap: { ...DEFAULT_CLR_MAP },
            placeholders: new Map<string, PlaceholderStyle>(),
            showMasterSp: true,
            bgShapes: [] as ProgramLayer[],
          },
        };

    const showMasterSp =
      doc.documentElement.getAttribute('showMasterSp') !== '0' && layout.showMasterSp;
    const clrMap = parseColorMap(firstChild(doc.documentElement, 'clrMapOvr'), layout.clrMap);
    const cSld = firstChild(doc.documentElement, 'cSld');
    const ownBg = await parseBgFromNode(firstChild(cSld, 'bg'), slideRels, clrMap);
    const animMap = parseSlideAnimations(doc);
    const transition = parseSlideTransition(doc);

    const slideLayers = await parseShapeTree(
      firstChild(cSld, 'spTree'),
      { x: 0, y: 0, w: 100, h: 100 },
      slideRels,
      clrMap,
      layout.placeholders,
      animMap,
      false
    );

    const combinedLayers: ProgramLayer[] = [];
    if (showMasterSp) {
      for (const ml of master.bgShapes) {
        combinedLayers.push({ ...ml, id: createId('mlyr'), locked: true });
      }
      for (const ll of layout.bgShapes) {
        combinedLayers.push({ ...ll, id: createId('llyr'), locked: true });
      }
    }
    combinedLayers.push(...slideLayers);

    // Notes
    let notes = '';
    const notesPath = Object.values(slideRels).find(
      (p) => p.includes('notesSlides/') && p.endsWith('.xml')
    );
    if (notesPath && zip.file(notesPath)) {
      const nd = parseXml(await zip.file(notesPath)!.async('string'));
      if (nd) {
        const spNodes = findAllDesc(nd.documentElement, 'sp');
        const parts: string[] = [];
        for (const spn of spNodes) {
          const ph = findDesc(spn, 'ph');
          if (ph?.getAttribute('type') === 'sldNum') continue;
          const texts = findAllDesc(spn, 't').map((t) => t.textContent || '');
          const joined = texts.join('').trim();
          if (joined) parts.push(joined);
        }
        notes = parts.join('\n');
      }
    }

    // Slide title guess
    const firstTextLayer = slideLayers.find(
      (l) => l.type === 'shape' && l.shapeConfig?.text?.trim()
    );
    const title = firstTextLayer?.shapeConfig?.text?.trim().split('\n')[0].slice(0, 28) || `第 ${i + 1} 页`;

    const bgColor = ownBg.bgColor || layout.bgColor || master.bgColor || '#FFFFFF';
    const bgGradient = ownBg.bgGradient || (ownBg.bgColor ? undefined : layout.bgGradient);
    const bgMediaId = ownBg.bgMediaId || (ownBg.bgColor ? undefined : layout.bgMediaId);

    const slideData: PptSlideData = {
      id: createId('sld'),
      originalSlideNumber: i + 1,
      title,
      bgColor,
      bgGradient,
      bgMediaId,
      transition,
      notes,
      layers: combinedLayers,
    };
    const thumbnailDataUrl = await renderThumbnailDataUrl(slideData);
    slideData.thumbnailDataUrl = thumbnailDataUrl;

    const stepCount = combinedLayers.reduce((acc, l) => {
      const anims = l.pptBehavior?.animations || [];
      return acc + anims.filter((a) => a.trigger === 'onClick' && a.effect !== 'none').length;
    }, 0);
    const mediaCount = slideLayers.filter(
      (l) => l.type === 'image' || l.type === 'video' || l.type === 'audio'
    ).length;

    slides.push(slideData);
    parsedSlides.push({
      id: slideData.id,
      index: i,
      title,
      notes,
      stepCount,
      mediaCount,
      thumbnailDataUrl,
      slideData,
    });
  }

  onProgress?.(100, '解析完成');
  const firstThumbnailDataUrl = slides[0]?.thumbnailDataUrl || '';
  const deck: PptDeckData = {
    deckGroupId,
    sourceFileName: file.name,
    widthEmu,
    heightEmu,
    aspectRatio,
    slides,
  };
  return { deck, assets, parsedSlides, firstThumbnailDataUrl };
}

export function buildInteractivePptCue(
  deck: PptDeckData,
  defaults: GlobalDefaults,
  firstThumbnailDataUrl?: string
): ProgramItem {
  const cleanName = deck.sourceFileName.replace(/\.pptx$/i, '').trim() || 'PPT演示';
  return {
    id: createId('ppt'),
    name: cleanName,
    type: 'ppt',
    thumbnailDataUrl: firstThumbnailDataUrl || deck.slides[0]?.thumbnailDataUrl,
    duration: Math.max(10, deck.slides.length * 10),
    startTime: 0,
    endTime: 0,
    loop: false,
    autoNext: false,
    volume: defaults.volume,
    muted: false,
    fitMode: 'contain',
    bgColor: deck.slides[0]?.bgColor || '#0F172A',
    inheritGlobalTransition: false,
    transitionType: 'none',
    transitionDuration: 0,
    fallbackBgColor: defaults.bgColor,
    notes: deck.slides[0]?.notes || '',
    pptDeck: deck,
  };
}

export function splitPptDeckToItems(
  deck: PptDeckData,
  defaults: GlobalDefaults,
  selectedIndices?: number[]
): ProgramItem[] {
  const indices =
    selectedIndices && selectedIndices.length > 0
      ? selectedIndices
      : deck.slides.map((_, i) => i);
  const totalSlides = deck.slides.length;
  return indices
    .map((idx) => deck.slides[idx])
    .filter((s): s is PptSlideData => Boolean(s))
    .map((slide) => ({
      id: createId('ppt'),
      name: `${slide.originalSlideNumber}. ${slide.title}`,
      type: 'ppt',
      thumbnailDataUrl: slide.thumbnailDataUrl,
      duration: defaults.imageStayDuration || 10,
      startTime: 0,
      endTime: 0,
      loop: false,
      autoNext: false,
      volume: defaults.volume,
      muted: false,
      fitMode: 'contain',
      bgColor: slide.bgColor || '#0F172A',
      inheritGlobalTransition: false,
      transitionType: 'none',
      transitionDuration: 0,
      fallbackBgColor: defaults.bgColor,
      notes: slide.notes || '',
      layers: slide.layers.map((l) => ({ ...l })),
      pptMeta: {
        deckGroupId: deck.deckGroupId,
        originalSlideNumber: slide.originalSlideNumber,
        totalSlides,
        sourceFileName: deck.sourceFileName,
        notes: slide.notes || '',
        bgGradient: slide.bgGradient,
        bgMediaId: slide.bgMediaId,
        pptTransition: slide.transition,
        aspectRatio: deck.aspectRatio,
      },
    }));
}
