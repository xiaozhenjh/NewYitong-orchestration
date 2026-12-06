import JSZip from 'jszip';

const HTML_EXT_REGEX = /\.html?$/i;

export function normalizeWebUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function findEntryHtmlInZipPaths(paths: string[]): string | null {
  const cleanPaths = paths
    .map((p) => p.replace(/\\/g, '/').replace(/^\/+/, ''))
    .filter((p) => p && !p.startsWith('__MACOSX/') && !p.includes('/__MACOSX/'))
    .filter((p) => HTML_EXT_REGEX.test(p));

  if (cleanPaths.length === 0) return null;

  cleanPaths.sort((a, b) => {
    const depthA = a.split('/').length;
    const depthB = b.split('/').length;
    if (depthA !== depthB) return depthA - depthB;
    const baseA = a.split('/').pop()?.toLowerCase() || '';
    const baseB = b.split('/').pop()?.toLowerCase() || '';
    const isIdxA = baseA === 'index.html' || baseA === 'index.htm';
    const isIdxB = baseB === 'index.html' || baseB === 'index.htm';
    if (isIdxA && !isIdxB) return -1;
    if (!isIdxA && isIdxB) return 1;
    return a.localeCompare(b);
  });

  return cleanPaths[0];
}

export async function inspectHtmlZipBlob(
  blob: Blob
): Promise<{ entryPath: string; fileCount: number }> {
  const zip = await JSZip.loadAsync(blob);
  const filePaths: string[] = [];
  zip.forEach((relPath, file) => {
    if (!file.dir) {
      filePaths.push(relPath);
    }
  });
  const entryPath = findEntryHtmlInZipPaths(filePaths);
  if (!entryPath) {
    throw new Error('压缩包内未找到 HTML 入口文件');
  }
  return {
    entryPath,
    fileCount: filePaths.length,
  };
}

export async function uploadHtmlZipToServer(
  serverUrl: string,
  bundleId: string,
  blob: Blob,
  fileName: string
): Promise<{ entryPath: string; bundleUrl: string } | null> {
  const base = serverUrl.replace(/\/+$/, '');
  if (!base || !bundleId) return null;
  try {
    const resp = await fetch(`${base}/api/html/upload-bundle`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/zip',
        'X-Bundle-Id': bundleId,
        'X-File-Name': encodeURIComponent(fileName),
      },
      body: blob,
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      ok?: boolean;
      entryPath?: string;
      bundleUrl?: string;
    };
    if (data?.ok && data.entryPath && data.bundleUrl) {
      return {
        entryPath: data.entryPath,
        bundleUrl: data.bundleUrl,
      };
    }
    return null;
  } catch {
    return null;
  }
}

function inferZipAssetMime(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() || '';
  const byExt: Record<string, string> = {
    html: 'text/html; charset=utf-8',
    htm: 'text/html; charset=utf-8',
    css: 'text/css; charset=utf-8',
    js: 'application/javascript; charset=utf-8',
    mjs: 'application/javascript; charset=utf-8',
    json: 'application/json; charset=utf-8',
    svg: 'image/svg+xml',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    gif: 'image/gif',
    bmp: 'image/bmp',
    ico: 'image/x-icon',
    woff: 'font/woff',
    woff2: 'font/woff2',
    ttf: 'font/ttf',
    otf: 'font/otf',
    mp4: 'video/mp4',
    webm: 'video/webm',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    ogg: 'audio/ogg',
  };
  return byExt[ext] || 'application/octet-stream';
}

function resolveZipRelativePath(baseDir: string, refPath: string): string {
  const cleanRef = refPath.split('#')[0].split('?')[0].trim();
  const baseParts = baseDir ? baseDir.split('/').filter(Boolean) : [];
  const refParts = cleanRef.replace(/^\/+/, '').split('/');
  const combined = cleanRef.startsWith('/') ? [] : [...baseParts];
  for (const seg of refParts) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      combined.pop();
    } else {
      combined.push(seg);
    }
  }
  return combined.join('/');
}

function isLocalRelativeAssetRef(ref: string): boolean {
  const trimmed = ref.trim();
  if (!trimmed) return false;
  if (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('//') ||
    trimmed.startsWith('data:') ||
    trimmed.startsWith('blob:') ||
    trimmed.startsWith('#') ||
    trimmed.startsWith('mailto:') ||
    trimmed.startsWith('javascript:')
  ) {
    return false;
  }
  return true;
}

export async function buildOfflineHtmlBundleSrcDoc(
  zipBlob: Blob,
  preferredEntryPath?: string
): Promise<{ srcDoc: string; revokeUrls: () => void }> {
  const zip = await JSZip.loadAsync(zipBlob);
  const fileMap = new Map<string, JSZip.JSZipObject>();

  zip.forEach((relPath, file) => {
    if (!file.dir) {
      const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
      fileMap.set(normalized, file);
    }
  });

  const entryPath =
    (preferredEntryPath && fileMap.has(preferredEntryPath) ? preferredEntryPath : null) ||
    findEntryHtmlInZipPaths(Array.from(fileMap.keys()));

  if (!entryPath) {
    throw new Error('压缩包内未找到 HTML 入口文件');
  }

  const entryFile = fileMap.get(entryPath)!;
  let htmlText = await entryFile.async('string');

  const createdUrls: string[] = [];
  const blobUrlByPath = new Map<string, string>();
  const entryDir = entryPath.includes('/')
    ? entryPath.slice(0, entryPath.lastIndexOf('/'))
    : '';

  // Pre-build Blob URLs for CSS (with nested url(...) rewriting) & binary/JS assets
  const entriesList = Array.from(fileMap.entries());

  // First pass: non-CSS, non-HTML assets
  for (const [pathKey, zipEntry] of entriesList) {
    const lower = pathKey.toLowerCase();
    if (lower.endsWith('.html') || lower.endsWith('.htm') || lower.endsWith('.css')) {
      continue;
    }
    const buf = await zipEntry.async('arraybuffer');
    const url = URL.createObjectURL(new Blob([buf], { type: inferZipAssetMime(pathKey) }));
    createdUrls.push(url);
    blobUrlByPath.set(pathKey, url);
  }

  // Second pass: CSS files (rewrite url(...) inside CSS)
  for (const [pathKey, zipEntry] of entriesList) {
    if (!pathKey.toLowerCase().endsWith('.css')) continue;
    let cssText = await zipEntry.async('string');
    const cssDir = pathKey.includes('/') ? pathKey.slice(0, pathKey.lastIndexOf('/')) : '';
    cssText = cssText.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (full, quote, ref) => {
      if (!isLocalRelativeAssetRef(ref)) return full;
      const resolved = resolveZipRelativePath(cssDir, ref);
      const assetUrl = blobUrlByPath.get(resolved);
      return assetUrl ? `url(${quote}${assetUrl}${quote})` : full;
    });
    const cssUrl = URL.createObjectURL(
      new Blob([cssText], { type: 'text/css; charset=utf-8' })
    );
    createdUrls.push(cssUrl);
    blobUrlByPath.set(pathKey, cssUrl);
  }

  // Rewrite src="..." and href="..." in entry HTML
  htmlText = htmlText.replace(
    /\b(src|href|poster)\s*=\s*(["'])([^"']+)\2/gi,
    (full, attr, quote, ref) => {
      if (!isLocalRelativeAssetRef(ref)) return full;
      const resolved = resolveZipRelativePath(entryDir, ref);
      const assetUrl = blobUrlByPath.get(resolved);
      return assetUrl ? `${attr}=${quote}${assetUrl}${quote}` : full;
    }
  );

  // Also rewrite inline style url(...) inside HTML
  htmlText = htmlText.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (full, quote, ref) => {
    if (!isLocalRelativeAssetRef(ref)) return full;
    const resolved = resolveZipRelativePath(entryDir, ref);
    const assetUrl = blobUrlByPath.get(resolved);
    return assetUrl ? `url(${quote}${assetUrl}${quote})` : full;
  });

  return {
    srcDoc: htmlText,
    revokeUrls: () => {
      for (const u of createdUrls) {
        URL.revokeObjectURL(u);
      }
    },
  };
}
