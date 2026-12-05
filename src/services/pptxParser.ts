import JSZip from 'jszip';

export interface ParsedPptSlide {
  pageNumber: number;
  title: string;
  blob: Blob;
  previewUrl: string;
  thumbnailDataUrl: string;
  isBlank: boolean;
  selected: boolean;
}

type ThemeColors = Record<string, string>;

const DEFAULT_THEME_COLORS: ThemeColors = {
  dk1: '#111827',
  lt1: '#FFFFFF',
  dk2: '#1E293B',
  lt2: '#F1F5F9',
  tx1: '#111827',
  bg1: '#FFFFFF',
  tx2: '#334155',
  bg2: '#F1F5F9',
  accent1: '#2563EB',
  accent2: '#EA580C',
  accent3: '#64748B',
  accent4: '#CA8A04',
  accent5: '#0284C7',
  accent6: '#16A34A',
};

function parseXml(xmlText: string): Document {
  return new DOMParser().parseFromString(xmlText, 'application/xml');
}

function getElementsByLocalName(parent: Element | Document, name: string): Element[] {
  const result: Element[] = [];
  const all = parent.getElementsByTagName('*');
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    if (el.localName === name) {
      result.push(el);
    }
  }
  return result;
}

function getDirectChildrenByLocalName(parent: Element, name: string): Element[] {
  const result: Element[] = [];
  for (let i = 0; i < parent.children.length; i++) {
    const child = parent.children[i];
    if (child.localName === name) {
      result.push(child);
    }
  }
  return result;
}

function getFirstDescendantByLocalName(parent: Element | Document, name: string): Element | null {
  const all = parent.getElementsByTagName('*');
  for (let i = 0; i < all.length; i++) {
    if (all[i].localName === name) return all[i];
  }
  return null;
}

function resolveZipPath(baseDir: string, target: string): string {
  if (target.startsWith('/')) {
    return target.slice(1);
  }
  const baseParts = baseDir.split('/').filter(Boolean);
  const targetParts = target.split('/').filter(Boolean);
  for (const part of targetParts) {
    if (part === '..') {
      baseParts.pop();
    } else if (part !== '.') {
      baseParts.push(part);
    }
  }
  return baseParts.join('/');
}

async function parseRels(zip: JSZip, relsPath: string): Promise<Record<string, { target: string; type: string }>> {
  const file = zip.file(relsPath);
  if (!file) return {};
  const text = await file.async('text');
  const doc = parseXml(text);
  const map: Record<string, { target: string; type: string }> = {};
  const rels = getElementsByLocalName(doc, 'Relationship');
  const baseDir = relsPath.replace(/_rels\/[^/]+$/, '').replace(/\/$/, '');

  for (const rel of rels) {
    const id = rel.getAttribute('Id') || '';
    const target = rel.getAttribute('Target') || '';
    const type = rel.getAttribute('Type') || '';
    if (id && target) {
      map[id] = {
        target: resolveZipPath(baseDir, target),
        type,
      };
    }
  }
  return map;
}

function parseThemeColors(xmlText: string): ThemeColors {
  const colors: ThemeColors = { ...DEFAULT_THEME_COLORS };
  const doc = parseXml(xmlText);
  const clrScheme = getFirstDescendantByLocalName(doc, 'clrScheme');
  if (!clrScheme) return colors;

  for (let i = 0; i < clrScheme.children.length; i++) {
    const node = clrScheme.children[i];
    const key = node.localName;
    const srgb = getFirstDescendantByLocalName(node, 'srgbClr');
    const sys = getFirstDescendantByLocalName(node, 'sysClr');
    if (srgb) {
      const val = srgb.getAttribute('val');
      if (val) colors[key] = `#${val}`;
    } else if (sys) {
      const lastClr = sys.getAttribute('lastClr');
      if (lastClr) colors[key] = `#${lastClr}`;
    }
  }
  colors.tx1 = colors.dk1;
  colors.bg1 = colors.lt1;
  colors.tx2 = colors.dk2;
  colors.bg2 = colors.lt2;
  return colors;
}

function extractColorFromContainer(container: Element | null, theme: ThemeColors): string | null {
  if (!container) return null;
  const solidFill =
    container.localName === 'solidFill'
      ? container
      : getDirectChildrenByLocalName(container, 'solidFill')[0] ||
        getFirstDescendantByLocalName(container, 'solidFill');

  if (solidFill) {
    const srgb = getFirstDescendantByLocalName(solidFill, 'srgbClr');
    if (srgb) {
      const val = srgb.getAttribute('val');
      if (val) return `#${val}`;
    }
    const scheme = getFirstDescendantByLocalName(solidFill, 'schemeClr');
    if (scheme) {
      const val = scheme.getAttribute('val');
      if (val && theme[val]) return theme[val];
    }
  }

  const gradFill = getFirstDescendantByLocalName(container, 'gradFill');
  if (gradFill) {
    const srgb = getFirstDescendantByLocalName(gradFill, 'srgbClr');
    if (srgb?.getAttribute('val')) return `#${srgb.getAttribute('val')}`;
    const scheme = getFirstDescendantByLocalName(gradFill, 'schemeClr');
    if (scheme?.getAttribute('val') && theme[scheme.getAttribute('val')!]) {
      return theme[scheme.getAttribute('val')!];
    }
  }
  return null;
}

async function loadImageFromZip(zip: JSZip, path: string): Promise<HTMLImageElement | null> {
  const file = zip.file(path);
  if (!file) return null;
  const blob = await file.async('blob');
  const url = URL.createObjectURL(blob);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

function getBoxTransform(
  spPr: Element | null,
  scaleX: number,
  scaleY: number
): { x: number; y: number; w: number; h: number } | null {
  if (!spPr) return null;
  const xfrm = getDirectChildrenByLocalName(spPr, 'xfrm')[0];
  if (!xfrm) return null;
  const off = getDirectChildrenByLocalName(xfrm, 'off')[0];
  const ext = getDirectChildrenByLocalName(xfrm, 'ext')[0];
  if (!off || !ext) return null;

  const x = Number(off.getAttribute('x') || 0) * scaleX;
  const y = Number(off.getAttribute('y') || 0) * scaleY;
  const w = Number(ext.getAttribute('cx') || 0) * scaleX;
  const h = Number(ext.getAttribute('cy') || 0) * scaleY;
  if (w <= 0 || h <= 0) return null;
  return { x, y, w, h };
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  if (!text) return [''];
  const lines: string[] = [];
  const paragraphs = text.split('\n');

  for (const para of paragraphs) {
    if (!para) {
      lines.push('');
      continue;
    }
    let current = '';
    for (let i = 0; i < para.length; i++) {
      const ch = para[i];
      const next = current + ch;
      if (ctx.measureText(next).width > maxWidth && current.length > 0) {
        lines.push(current);
        current = ch;
      } else {
        current = next;
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

function drawTextBody(
  ctx: CanvasRenderingContext2D,
  txBody: Element,
  box: { x: number; y: number; w: number; h: number },
  theme: ThemeColors,
  ptToPx: number,
  collectedTexts: string[]
): void {
  const padX = Math.min(18, box.w * 0.06);
  const padY = Math.min(14, box.h * 0.06);
  const innerW = Math.max(20, box.w - padX * 2);

  const bodyPr = getDirectChildrenByLocalName(txBody, 'bodyPr')[0];
  const anchor = bodyPr?.getAttribute('anchor') || 't';

  const paragraphs = getDirectChildrenByLocalName(txBody, 'p');
  interface RenderedLine {
    text: string;
    fontSize: number;
    bold: boolean;
    color: string;
    align: 'left' | 'center' | 'right';
    lineHeight: number;
  }

  const allLines: RenderedLine[] = [];

  for (const p of paragraphs) {
    const pPr = getDirectChildrenByLocalName(p, 'pPr')[0];
    const algn = pPr?.getAttribute('algn') || 'l';
    const align: 'left' | 'center' | 'right' =
      algn === 'ctr' ? 'center' : algn === 'r' ? 'right' : 'left';

    const runs = getDirectChildrenByLocalName(p, 'r');
    const fields = getDirectChildrenByLocalName(p, 'fld');
    const textElements = [...runs, ...fields];

    if (textElements.length === 0) {
      allLines.push({
        text: '',
        fontSize: 18 * ptToPx,
        bold: false,
        color: theme.dk1 || '#111827',
        align,
        lineHeight: 24 * ptToPx,
      });
      continue;
    }

    let paraText = '';
    let fontSizePt = 18;
    let isBold = false;
    let color = theme.dk1 || '#111827';

    for (let idx = 0; idx < textElements.length; idx++) {
      const r = textElements[idx];
      const tEl = getDirectChildrenByLocalName(r, 't')[0];
      const txt = tEl?.textContent || '';
      paraText += txt;

      if (idx === 0) {
        const rPr = getDirectChildrenByLocalName(r, 'rPr')[0];
        if (rPr) {
          const szAttr = rPr.getAttribute('sz');
          if (szAttr) {
            fontSizePt = Math.max(9, Math.min(96, Number(szAttr) / 100));
          }
          if (rPr.getAttribute('b') === '1') {
            isBold = true;
          }
          const runColor = extractColorFromContainer(rPr, theme);
          if (runColor) color = runColor;
        }
      }
    }

    const trimmed = paraText.trim();
    if (trimmed) collectedTexts.push(trimmed);

    const fontPx = Math.max(12, Math.round(fontSizePt * ptToPx));
    const lineHeight = Math.round(fontPx * 1.32);
    ctx.font = `${isBold ? '700' : '400'} ${fontPx}px "Plus Jakarta Sans", "PingFang SC", "Microsoft YaHei", sans-serif`;
    const wrapped = wrapTextLines(ctx, paraText, innerW);

    for (const line of wrapped) {
      allLines.push({
        text: line,
        fontSize: fontPx,
        bold: isBold,
        color,
        align,
        lineHeight,
      });
    }
  }

  const totalHeight = allLines.reduce((acc, item) => acc + item.lineHeight, 0);
  let cursorY = box.y + padY;
  if (anchor === 'ctr') {
    cursorY = box.y + Math.max(padY, (box.h - totalHeight) / 2);
  } else if (anchor === 'b') {
    cursorY = box.y + Math.max(padY, box.h - totalHeight - padY);
  }

  ctx.textBaseline = 'top';
  for (const line of allLines) {
    if (cursorY > box.y + box.h) break;
    if (line.text) {
      ctx.font = `${line.bold ? '700' : '400'} ${line.fontSize}px "Plus Jakarta Sans", "PingFang SC", "Microsoft YaHei", sans-serif`;
      ctx.fillStyle = line.color;
      ctx.textAlign = line.align;
      const drawX =
        line.align === 'center'
          ? box.x + box.w / 2
          : line.align === 'right'
            ? box.x + box.w - padX
            : box.x + padX;
      ctx.fillText(line.text, drawX, cursorY);
    }
    cursorY += line.lineHeight;
  }
}

async function renderShapeTree(
  ctx: CanvasRenderingContext2D,
  container: Element,
  zip: JSZip,
  rels: Record<string, { target: string; type: string }>,
  theme: ThemeColors,
  scaleX: number,
  scaleY: number,
  ptToPx: number,
  collectedTexts: string[],
  hasVisualRef: { count: number }
): Promise<void> {
  for (let i = 0; i < container.children.length; i++) {
    const node = container.children[i];

    if (node.localName === 'pic') {
      const spPr = getDirectChildrenByLocalName(node, 'spPr')[0];
      const box = getBoxTransform(spPr, scaleX, scaleY);
      const blipFill = getDirectChildrenByLocalName(node, 'blipFill')[0];
      const blip = blipFill ? getFirstDescendantByLocalName(blipFill, 'blip') : null;
      const embedId = blip?.getAttribute('r:embed') || blip?.getAttribute('embed') || '';
      const rel = rels[embedId];
      if (box && rel) {
        const img = await loadImageFromZip(zip, rel.target);
        if (img) {
          ctx.drawImage(img, box.x, box.y, box.w, box.h);
          hasVisualRef.count += 1;
        }
      }
    } else if (node.localName === 'sp') {
      const spPr = getDirectChildrenByLocalName(node, 'spPr')[0];
      const box = getBoxTransform(spPr, scaleX, scaleY);
      if (!box) continue;

      const noFill = spPr ? getDirectChildrenByLocalName(spPr, 'noFill')[0] : null;
      const fillColor = noFill ? null : extractColorFromContainer(spPr, theme);
      const ln = spPr ? getDirectChildrenByLocalName(spPr, 'ln')[0] : null;
      const strokeColor = ln ? extractColorFromContainer(ln, theme) : null;
      const prstGeom = spPr ? getDirectChildrenByLocalName(spPr, 'prstGeom')[0] : null;
      const prst = prstGeom?.getAttribute('prst') || 'rect';

      if (fillColor || strokeColor) {
        ctx.save();
        if (prst === 'ellipse') {
          ctx.beginPath();
          ctx.ellipse(
            box.x + box.w / 2,
            box.y + box.h / 2,
            box.w / 2,
            box.h / 2,
            0,
            0,
            Math.PI * 2
          );
          if (fillColor) {
            ctx.fillStyle = fillColor;
            ctx.fill();
          }
          if (strokeColor) {
            ctx.strokeStyle = strokeColor;
            ctx.lineWidth = 2;
            ctx.stroke();
          }
        } else {
          const radius = prst === 'roundRect' ? Math.min(16, box.w * 0.08, box.h * 0.08) : 0;
          ctx.beginPath();
          ctx.roundRect(box.x, box.y, box.w, box.h, radius);
          if (fillColor) {
            ctx.fillStyle = fillColor;
            ctx.fill();
          }
          if (strokeColor) {
            ctx.strokeStyle = strokeColor;
            ctx.lineWidth = 2;
            ctx.stroke();
          }
        }
        ctx.restore();
        hasVisualRef.count += 1;
      }

      const txBody = getDirectChildrenByLocalName(node, 'txBody')[0];
      if (txBody) {
        const prevLen = collectedTexts.length;
        drawTextBody(ctx, txBody, box, theme, ptToPx, collectedTexts);
        if (collectedTexts.length > prevLen) {
          hasVisualRef.count += 1;
        }
      }
    } else if (node.localName === 'graphicFrame') {
      const xfrm = getDirectChildrenByLocalName(node, 'xfrm')[0];
      const off = xfrm ? getDirectChildrenByLocalName(xfrm, 'off')[0] : null;
      const ext = xfrm ? getDirectChildrenByLocalName(xfrm, 'ext')[0] : null;
      const tbl = getFirstDescendantByLocalName(node, 'tbl');

      if (off && ext && tbl) {
        const gx = Number(off.getAttribute('x') || 0) * scaleX;
        const gy = Number(off.getAttribute('y') || 0) * scaleY;
        const gw = Number(ext.getAttribute('cx') || 0) * scaleX;
        const gh = Number(ext.getAttribute('cy') || 0) * scaleY;
        const rows = getDirectChildrenByLocalName(tbl, 'tr');
        if (rows.length > 0 && gw > 0 && gh > 0) {
          const rowH = gh / rows.length;
          rows.forEach((tr, rIdx) => {
            const cells = getDirectChildrenByLocalName(tr, 'tc');
            if (cells.length === 0) return;
            const colW = gw / cells.length;
            cells.forEach((tc, cIdx) => {
              const cx = gx + cIdx * colW;
              const cy = gy + rIdx * rowH;
              const tcPr = getDirectChildrenByLocalName(tc, 'tcPr')[0];
              const cellBg = extractColorFromContainer(tcPr || null, theme);
              ctx.fillStyle = cellBg || (rIdx === 0 ? '#E2E8F0' : '#FFFFFF');
              ctx.fillRect(cx, cy, colW, rowH);
              ctx.strokeStyle = '#CBD5E1';
              ctx.lineWidth = 1;
              ctx.strokeRect(cx, cy, colW, rowH);
              const txBody = getDirectChildrenByLocalName(tc, 'txBody')[0];
              if (txBody) {
                drawTextBody(
                  ctx,
                  txBody,
                  { x: cx, y: cy, w: colW, h: rowH },
                  theme,
                  ptToPx,
                  collectedTexts
                );
              }
            });
          });
          hasVisualRef.count += 1;
        }
      }
    } else if (node.localName === 'grpSp') {
      await renderShapeTree(
        ctx,
        node,
        zip,
        rels,
        theme,
        scaleX,
        scaleY,
        ptToPx,
        collectedTexts,
        hasVisualRef
      );
    }
  }
}

export async function parsePptxToSlides(
  file: File,
  onProgress?: (current: number, total: number) => void
): Promise<ParsedPptSlide[]> {
  const zip = await JSZip.loadAsync(file);

  // Load theme
  let theme: ThemeColors = { ...DEFAULT_THEME_COLORS };
  const themeFile = zip.file('ppt/theme/theme1.xml');
  if (themeFile) {
    const themeText = await themeFile.async('text');
    theme = parseThemeColors(themeText);
  }

  // Load presentation.xml for slide dimensions and ordering
  let slideWidthEmu = 12192000; // 16:9 default
  let slideHeightEmu = 6858000;
  let slidePaths: string[] = [];

  const presFile = zip.file('ppt/presentation.xml');
  const presRels = await parseRels(zip, 'ppt/_rels/presentation.xml.rels');

  if (presFile) {
    const presDoc = parseXml(await presFile.async('text'));
    const sldSz = getFirstDescendantByLocalName(presDoc, 'sldSz');
    if (sldSz) {
      const cx = Number(sldSz.getAttribute('cx'));
      const cy = Number(sldSz.getAttribute('cy'));
      if (cx > 0 && cy > 0) {
        slideWidthEmu = cx;
        slideHeightEmu = cy;
      }
    }

    const sldIds = getElementsByLocalName(presDoc, 'sldId');
    for (const sldId of sldIds) {
      const rId = sldId.getAttribute('r:id') || sldId.getAttribute('id') || '';
      const rel = presRels[rId];
      if (rel && rel.target) {
        slidePaths.push(rel.target);
      }
    }
  }

  if (slidePaths.length === 0) {
    slidePaths = Object.keys(zip.files)
      .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
      .sort((a, b) => {
        const na = Number(a.match(/slide(\d+)/i)?.[1] || 0);
        const nb = Number(b.match(/slide(\d+)/i)?.[1] || 0);
        return na - nb;
      });
  }

  if (slidePaths.length === 0) {
    throw new Error('未在 PPTX 文件中找到可解析的幻灯片页面');
  }

  const canvasW = 1280;
  const canvasH = Math.max(480, Math.round(canvasW * (slideHeightEmu / slideWidthEmu)));
  const scaleX = canvasW / slideWidthEmu;
  const scaleY = canvasH / slideHeightEmu;
  // Standard PowerPoint 16:9 width is 960pt (1280px = 1.333px/pt)
  const ptToPx = canvasW / ((slideWidthEmu / 914400) * 72);

  const results: ParsedPptSlide[] = [];

  for (let i = 0; i < slidePaths.length; i++) {
    const slidePath = slidePaths[i];
    const slideFile = zip.file(slidePath);
    if (!slideFile) continue;

    const slideXml = await slideFile.async('text');
    const slideDoc = parseXml(slideXml);
    const slideName = slidePath.split('/').pop() || '';
    const relsPath = slidePath.replace(slideName, `_rels/${slideName}.rels`);
    const rels = await parseRels(zip, relsPath);

    const canvas = document.createElement('canvas');
    canvas.width = canvasW;
    canvas.height = canvasH;
    const ctx = canvas.getContext('2d');
    if (!ctx) continue;

    // Background fill
    let bgColor: string | null = null;
    let bgImage: HTMLImageElement | null = null;
    const bgEl = getFirstDescendantByLocalName(slideDoc, 'bg');
    if (bgEl) {
      const bgPr = getDirectChildrenByLocalName(bgEl, 'bgPr')[0];
      if (bgPr) {
        bgColor = extractColorFromContainer(bgPr, theme);
        const blip = getFirstDescendantByLocalName(bgPr, 'blip');
        const embedId = blip?.getAttribute('r:embed') || blip?.getAttribute('embed') || '';
        if (embedId && rels[embedId]) {
          bgImage = await loadImageFromZip(zip, rels[embedId].target);
        }
      }
      if (!bgColor) {
        const bgRef = getDirectChildrenByLocalName(bgEl, 'bgRef')[0];
        if (bgRef) {
          bgColor = extractColorFromContainer(bgRef, theme);
        }
      }
    }

    ctx.fillStyle = bgColor || theme.lt1 || '#FFFFFF';
    ctx.fillRect(0, 0, canvasW, canvasH);

    if (bgImage) {
      ctx.drawImage(bgImage, 0, 0, canvasW, canvasH);
    }

    const spTree = getFirstDescendantByLocalName(slideDoc, 'spTree');
    const collectedTexts: string[] = [];
    const hasVisualRef = { count: bgImage ? 1 : 0 };

    if (spTree) {
      await renderShapeTree(
        ctx,
        spTree,
        zip,
        rels,
        theme,
        scaleX,
        scaleY,
        ptToPx,
        collectedTexts,
        hasVisualRef
      );
    }

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => {
          if (b) resolve(b);
          else reject(new Error('幻灯片画布渲染失败'));
        },
        'image/png',
        0.92
      );
    });

    // Generate compact 192x108 thumbnail
    const thumbCanvas = document.createElement('canvas');
    thumbCanvas.width = 192;
    thumbCanvas.height = Math.round(192 * (canvasH / canvasW));
    const thumbCtx = thumbCanvas.getContext('2d');
    if (thumbCtx) {
      thumbCtx.drawImage(canvas, 0, 0, thumbCanvas.width, thumbCanvas.height);
    }
    const thumbnailDataUrl = thumbCanvas.toDataURL('image/jpeg', 0.78);
    const previewUrl = URL.createObjectURL(blob);

    const firstHeading = collectedTexts.find((t) => t.length > 0) || '';
    const shortHeading = firstHeading.length > 18 ? `${firstHeading.slice(0, 18)}...` : firstHeading;
    const isBlank = hasVisualRef.count === 0 && collectedTexts.length === 0;

    results.push({
      pageNumber: i + 1,
      title: shortHeading ? `第${i + 1}页 ${shortHeading}` : `幻灯片 ${i + 1}`,
      blob,
      previewUrl,
      thumbnailDataUrl,
      isBlank,
      selected: !isBlank,
    });

    onProgress?.(i + 1, slidePaths.length);
  }

  return results;
}
