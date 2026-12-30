import JSZip from 'jszip';
import {
  HtmlBridgeInjectOptions,
  injectBridgeSdkIntoHtml,
  sanitizeHtmlSlug,
} from './htmlBridgeScript';
import type { HtmlServiceRecord } from '../types/program';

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

interface PreloadedZipBase {
  baseHtmlText: string;
  revokeUrls: () => void;
}

const preloadedHtmlTextCache = new Map<string, string>();
const preloadedZipBaseCache = new Map<string, PreloadedZipBase>();
const preloadedServerUrlWarmMap = new Map<string, number>();
const MAX_PRELOADED_HTML_TEXT = 64;
const MAX_PRELOADED_ZIP_BUNDLES = 24;

function makeZipCacheKey(bundleId: string, entryPath = 'index.html'): string {
  return `${bundleId}::${entryPath.replace(/^\/+/, '') || 'index.html'}`;
}

export function invalidateHtmlPreloadCache(id?: string): void {
  if (!id) {
    preloadedHtmlTextCache.clear();
    for (const entry of preloadedZipBaseCache.values()) {
      try {
        entry.revokeUrls();
      } catch {
        // Ignore cleanup error
      }
    }
    preloadedZipBaseCache.clear();
    preloadedServerUrlWarmMap.clear();
    return;
  }
  preloadedHtmlTextCache.delete(id);
  const prefix = `${id}::`;
  for (const [k, entry] of preloadedZipBaseCache.entries()) {
    if (k.startsWith(prefix)) {
      try {
        entry.revokeUrls();
      } catch {
        // Ignore cleanup error
      }
      preloadedZipBaseCache.delete(k);
    }
  }
}

export function markServerHtmlUrlWarm(url: string): void {
  if (!url) return;
  preloadedServerUrlWarmMap.set(url, Date.now());
}

export function isServerHtmlUrlWarmSync(url: string, maxAgeMs = 120000): boolean {
  if (!url) return false;
  const ts = preloadedServerUrlWarmMap.get(url);
  if (!ts) return false;
  if (Date.now() - ts > maxAgeMs) {
    preloadedServerUrlWarmMap.delete(url);
    return false;
  }
  return true;
}

export function cachePreloadedSingleHtmlText(id: string, htmlText: string): void {
  if (!id || !htmlText) return;
  if (preloadedHtmlTextCache.size >= MAX_PRELOADED_HTML_TEXT && !preloadedHtmlTextCache.has(id)) {
    const oldest = preloadedHtmlTextCache.keys().next().value;
    if (oldest) preloadedHtmlTextCache.delete(oldest);
  }
  preloadedHtmlTextCache.set(id, htmlText);
}

export function getPreloadedSingleHtmlSrcDocSync(
  id?: string,
  bridgeOptions?: HtmlBridgeInjectOptions
): string | null {
  if (!id) return null;
  const raw = preloadedHtmlTextCache.get(id);
  if (!raw) return null;
  if (bridgeOptions?.enableHooks === false) {
    return raw;
  }
  return injectBridgeSdkIntoHtml(raw, bridgeOptions);
}

export async function warmSingleHtmlFromBlob(
  id: string,
  htmlBlob: Blob
): Promise<string | null> {
  if (!id || !htmlBlob) return null;
  const cached = preloadedHtmlTextCache.get(id);
  if (cached) return cached;
  const text = await htmlBlob.text();
  if (text && text.trim()) {
    cachePreloadedSingleHtmlText(id, text);
  }
  return text;
}

async function extractOfflineHtmlBundleBase(
  zipBlob: Blob,
  preferredEntryPath?: string
): Promise<PreloadedZipBase> {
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
    baseHtmlText: htmlText,
    revokeUrls: () => {
      for (const u of createdUrls) {
        URL.revokeObjectURL(u);
      }
    },
  };
}

export function getPreloadedZipSrcDocSync(
  bundleId?: string,
  entryPath = 'index.html',
  bridgeOptions?: HtmlBridgeInjectOptions
): string | null {
  if (!bundleId) return null;
  const key = makeZipCacheKey(bundleId, entryPath);
  const cached = preloadedZipBaseCache.get(key);
  if (!cached) return null;
  if (bridgeOptions?.enableHooks === false) {
    return cached.baseHtmlText;
  }
  return injectBridgeSdkIntoHtml(cached.baseHtmlText, bridgeOptions);
}

export async function warmOfflineHtmlBundleFromBlob(
  bundleId: string,
  zipBlob: Blob,
  preferredEntryPath = 'index.html'
): Promise<PreloadedZipBase> {
  const key = makeZipCacheKey(bundleId, preferredEntryPath);
  const existing = preloadedZipBaseCache.get(key);
  if (existing) return existing;

  const built = await extractOfflineHtmlBundleBase(zipBlob, preferredEntryPath);
  if (preloadedZipBaseCache.size >= MAX_PRELOADED_ZIP_BUNDLES) {
    const oldestKey = preloadedZipBaseCache.keys().next().value;
    if (oldestKey) {
      const oldEntry = preloadedZipBaseCache.get(oldestKey);
      try {
        oldEntry?.revokeUrls();
      } catch {
        // Ignore cleanup error
      }
      preloadedZipBaseCache.delete(oldestKey);
    }
  }
  preloadedZipBaseCache.set(key, built);
  return built;
}

export async function buildOfflineHtmlBundleSrcDoc(
  zipBlob: Blob,
  preferredEntryPath?: string,
  bridgeOptions?: HtmlBridgeInjectOptions,
  cacheBundleId?: string
): Promise<{ srcDoc: string; revokeUrls: () => void; persistentCached?: boolean }> {
  if (cacheBundleId) {
    const cached = await warmOfflineHtmlBundleFromBlob(
      cacheBundleId,
      zipBlob,
      preferredEntryPath || 'index.html'
    );
    const finalHtml =
      bridgeOptions?.enableHooks === false
        ? cached.baseHtmlText
        : injectBridgeSdkIntoHtml(cached.baseHtmlText, bridgeOptions);
    return {
      srcDoc: finalHtml,
      revokeUrls: () => {},
      persistentCached: true,
    };
  }

  const built = await extractOfflineHtmlBundleBase(zipBlob, preferredEntryPath);
  const finalHtml =
    bridgeOptions?.enableHooks === false
      ? built.baseHtmlText
      : injectBridgeSdkIntoHtml(built.baseHtmlText, bridgeOptions);
  return {
    srcDoc: finalHtml,
    revokeUrls: built.revokeUrls,
  };
}

export async function isZipBlob(blob: Blob): Promise<boolean> {
  try {
    if (!blob || blob.size < 4) return false;
    const header = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
    return header[0] === 0x50 && header[1] === 0x4b && (header[2] === 0x03 || header[2] === 0x05 || header[2] === 0x07);
  } catch {
    return false;
  }
}

export async function buildLocalSingleHtmlSrcDoc(
  htmlBlob: Blob,
  bridgeOptions?: HtmlBridgeInjectOptions,
  cacheId?: string
): Promise<string> {
  const htmlText = cacheId
    ? (await warmSingleHtmlFromBlob(cacheId, htmlBlob)) || (await htmlBlob.text())
    : await htmlBlob.text();
  if (bridgeOptions?.enableHooks === false) {
    return htmlText;
  }
  return injectBridgeSdkIntoHtml(htmlText, bridgeOptions);
}

export function getServerHtmlServiceEntryUrl(
  serverUrl: string,
  slug: string,
  options?: { channelId?: string; wsUrl?: string }
): string {
  const cleanSlug = sanitizeHtmlSlug(slug);
  if (!cleanSlug) return '';
  const base = serverUrl ? serverUrl.replace(/\/+$/, '') : '';
  const pathUrl = `${base}/h/${encodeURIComponent(cleanSlug)}/`;
  const qs = new URLSearchParams();
  if (options?.channelId) qs.set('xytChannel', options.channelId);
  if (options?.wsUrl) qs.set('xytWs', options.wsUrl);
  const qStr = qs.toString();
  return qStr ? `${pathUrl}?${qStr}` : pathUrl;
}

export async function publishHtmlServiceToServer(
  serverUrl: string,
  params: {
    mode: 'file' | 'zip';
    bundleId: string;
    fileName: string;
    name: string;
    slug: string;
    port?: number;
    enableHooks: boolean;
    blob: Blob;
  }
): Promise<{ ok: boolean; service?: HtmlServiceRecord; error?: string }> {
  const base = (serverUrl || (typeof window !== 'undefined' ? window.location.origin : '')).replace(/\/+$/, '');
  if (!base) {
    return { ok: false, error: '未配置服务器地址' };
  }
  try {
    const resp = await fetch(`${base}/api/html/services/publish`, {
      method: 'POST',
      headers: {
        'Content-Type': params.mode === 'zip' ? 'application/zip' : 'text/html; charset=utf-8',
        'X-Bundle-Id': params.bundleId,
        'X-File-Name': encodeURIComponent(params.fileName),
        'X-Service-Name': encodeURIComponent(params.name),
        'X-Service-Slug': encodeURIComponent(params.slug),
        'X-Service-Mode': params.mode,
        'X-Service-Port': params.port && params.port > 0 ? String(params.port) : '0',
        'X-Enable-Hooks': params.enableHooks ? '1' : '0',
      },
      body: params.blob,
    });
    const data = (await resp.json()) as {
      ok?: boolean;
      service?: HtmlServiceRecord;
      error?: string;
    };
    if (!resp.ok || !data?.ok || !data.service) {
      return { ok: false, error: data?.error || `HTTP ${resp.status}` };
    }
    return { ok: true, service: data.service };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '连接服务器失败' };
  }
}

export async function updateHtmlServiceConfigOnServer(
  serverUrl: string,
  bundleId: string,
  patch: { slug?: string; port?: number; enableHooks?: boolean; enabled?: boolean; name?: string }
): Promise<{ ok: boolean; service?: HtmlServiceRecord; error?: string }> {
  const base = (serverUrl || (typeof window !== 'undefined' ? window.location.origin : '')).replace(/\/+$/, '');
  if (!base || !bundleId) return { ok: false, error: '缺少服务地址或标识' };
  try {
    const resp = await fetch(`${base}/api/html/services/${encodeURIComponent(bundleId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const data = (await resp.json()) as {
      ok?: boolean;
      service?: HtmlServiceRecord;
      error?: string;
    };
    if (!resp.ok || !data?.ok || !data.service) {
      return { ok: false, error: data?.error || `HTTP ${resp.status}` };
    }
    return { ok: true, service: data.service };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '更新服务端 HTML 配置失败' };
  }
}

export async function listHtmlServicesOnServer(
  serverUrl: string
): Promise<HtmlServiceRecord[]> {
  const base = (serverUrl || (typeof window !== 'undefined' ? window.location.origin : '')).replace(/\/+$/, '');
  if (!base) return [];
  try {
    const resp = await fetch(`${base}/api/html/services`);
    if (!resp.ok) return [];
    const data = (await resp.json()) as { services?: HtmlServiceRecord[] };
    return Array.isArray(data.services) ? data.services : [];
  } catch {
    return [];
  }
}

export async function stopHtmlServiceOnServer(
  serverUrl: string,
  bundleId: string
): Promise<boolean> {
  const base = (serverUrl || (typeof window !== 'undefined' ? window.location.origin : '')).replace(/\/+$/, '');
  if (!base || !bundleId) return false;
  try {
    const resp = await fetch(`${base}/api/html/services/${encodeURIComponent(bundleId)}`, {
      method: 'DELETE',
    });
    return resp.ok;
  } catch {
    return false;
  }
}

