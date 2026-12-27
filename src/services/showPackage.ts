import JSZip from 'jszip';
import {
  DEFAULT_GLOBAL_SETTINGS,
  HtmlServiceRecord,
  InputSource,
  LyricSong,
  MediaAsset,
  PptSlideData,
  ProgramItem,
  ProgramLayer,
  Project,
  StandbyConfig,
  createId,
} from '../types/program';
import { sanitizeHtmlSlug } from './htmlBridgeScript';
import { publishHtmlServiceToServer, listHtmlServicesOnServer } from './htmlBundleHelper';
import {
  getMediaRecord,
  inferMediaMime,
  listAllMediaRecords,
  saveMediaBlob,
} from './mediaStore';
import { normalizeServerUrl } from './startupConfig';
import { syncClient } from './syncClient';

export const SHOW_PACKAGE_FORMAT = 'xinyitong-show-package';
export const SHOW_PACKAGE_VERSION = 2;
export const SHOW_PACKAGE_EXT = '.show';

export type ShowPackageMode = 'full' | 'lite';
export type ShowAssetKind = 'media' | 'html_file' | 'html_zip' | 'ppt_bg';

export interface ShowPackageAssetEntry {
  id: string;
  kind: ShowAssetKind;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  entryPath?: string;
  available: boolean;
}

export interface ShowHtmlServiceDescriptor {
  bundleId: string;
  name: string;
  mode: 'file' | 'zip';
  entryPath: string;
  serviceSlug: string;
  servicePort?: number;
  enableHooks: boolean;
  fileName: string;
}

export interface ShowPackageManifest {
  format: typeof SHOW_PACKAGE_FORMAT;
  version: number;
  appVersion: string;
  packageMode: ShowPackageMode;
  exportedAt: string;
  projectId: string;
  projectName: string;
  counts: {
    cues: number;
    mediaAssets: number;
    lyrics: number;
    inputSources: number;
    htmlServices: number;
  };
  assets: ShowPackageAssetEntry[];
}

export interface ShowDependencySummary {
  project: Project;
  binaryRefs: Array<{
    id: string;
    kind: ShowAssetKind;
    fileName: string;
    mimeType: string;
    knownSizeBytes: number;
  }>;
  assets: MediaAsset[];
  songs: LyricSong[];
  sources: InputSource[];
  htmlServices: ShowHtmlServiceDescriptor[];
  estimatedBytes: number;
  counts: {
    cues: number;
    mediaAssets: number;
    lyrics: number;
    inputSources: number;
    htmlServices: number;
  };
}

export interface ShowPackageProgress {
  stage: string;
  current: number;
  total: number;
  percent: number;
}

export interface ShowExportResult {
  fileName: string;
  mode: ShowPackageMode;
  totalBytes: number;
  packedAssetCount: number;
  missingAssetCount: number;
  counts: ShowPackageManifest['counts'];
}

export interface ParsedShowPackage {
  fileName: string;
  fileSizeBytes: number;
  manifest: ShowPackageManifest;
  project: Project;
  lyrics: LyricSong[];
  assets: MediaAsset[];
  sources: InputSource[];
  standbyConfig?: StandbyConfig;
  htmlServices: ShowHtmlServiceDescriptor[];
  zip: JSZip;
}

export interface RestoredHtmlServiceSummary {
  name: string;
  bundleId: string;
  requestedSlug: string;
  actualSlug: string;
  mountPath: string;
  requestedPort?: number;
  portActive: boolean;
  portError?: string;
  ok: boolean;
  error?: string;
}

export interface ShowImportResult {
  project: Project;
  packageMode: ShowPackageMode;
  mergedAssets: MediaAsset[];
  mergedSongs: LyricSong[];
  mergedSources: InputSource[];
  restoredStandby?: StandbyConfig;
  restoredLocalCount: number;
  dedupSkippedCount: number;
  uploadedServerCount: number;
  remappedCount: number;
  missingAssets: ShowPackageAssetEntry[];
  htmlServiceResults: RestoredHtmlServiceSummary[];
}

// Pure-TS SHA-256 fallback so hashing works even on plain HTTP LAN origins where crypto.subtle is unavailable
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256FallbackHex(bytes: Uint8Array): string {
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const dv = new DataView(padded.buffer);
  const hi = Math.floor(bitLen / 0x100000000);
  const lo = bitLen >>> 0;
  dv.setUint32(paddedLen - 8, hi, false);
  dv.setUint32(paddedLen - 4, lo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = dv.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
}

export async function computeBufferSha256(buffer: ArrayBuffer): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
    try {
      const digest = await crypto.subtle.digest('SHA-256', buffer);
      const arr = new Uint8Array(digest);
      let hex = '';
      for (let i = 0; i < arr.length; i++) {
        hex += arr[i].toString(16).padStart(2, '0');
      }
      return hex;
    } catch {
      // Fallback for restricted environments
    }
  }
  return sha256FallbackHex(new Uint8Array(buffer));
}

export async function computeBlobSha256(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  return computeBufferSha256(buf);
}

export function formatPackageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function sanitizeZipKey(rawId: string): string {
  return rawId.replace(/[^a-zA-Z0-9_.-]/g, '_');
}

function ensureFileNameWithExtension(
  rawName: string | undefined,
  fallbackId: string,
  mimeType: string,
  kind: ShowAssetKind
): string {
  const baseName = (rawName || '').trim() || fallbackId;
  if (/\.[a-z0-9]{1,8}$/i.test(baseName)) {
    return baseName;
  }
  if (kind === 'html_zip' || mimeType.includes('zip')) return `${baseName}.zip`;
  if (kind === 'html_file' || mimeType.startsWith('text/html')) return `${baseName}.html`;
  if (mimeType.startsWith('video/mp4')) return `${baseName}.mp4`;
  if (mimeType.startsWith('video/webm')) return `${baseName}.webm`;
  if (mimeType.startsWith('video/quicktime')) return `${baseName}.mov`;
  if (mimeType.startsWith('video/')) return `${baseName}.mp4`;
  if (mimeType.startsWith('audio/mpeg')) return `${baseName}.mp3`;
  if (mimeType.startsWith('audio/wav')) return `${baseName}.wav`;
  if (mimeType.startsWith('audio/flac')) return `${baseName}.flac`;
  if (mimeType.startsWith('audio/ogg')) return `${baseName}.ogg`;
  if (mimeType.startsWith('audio/')) return `${baseName}.mp3`;
  if (mimeType.startsWith('image/png')) return `${baseName}.png`;
  if (mimeType.startsWith('image/jpeg')) return `${baseName}.jpg`;
  if (mimeType.startsWith('image/webp')) return `${baseName}.webp`;
  if (mimeType.startsWith('image/gif')) return `${baseName}.gif`;
  if (mimeType.startsWith('image/')) return `${baseName}.png`;
  return baseName;
}

function shouldSkipZipCompression(mimeType: string, kind: ShowAssetKind): boolean {
  if (kind === 'html_zip') return true;
  if (mimeType.startsWith('video/') || mimeType.startsWith('audio/')) return true;
  if (
    mimeType === 'image/jpeg' ||
    mimeType === 'image/png' ||
    mimeType === 'image/webp' ||
    mimeType === 'image/gif' ||
    mimeType === 'application/zip'
  ) {
    return true;
  }
  return false;
}

export async function inspectProjectPackageDependencies(
  project: Project,
  allAssets: MediaAsset[],
  allSongs: LyricSong[],
  allSources: InputSource[],
  serverUrl?: string
): Promise<ShowDependencySummary> {
  const assetById = new Map(allAssets.map((a) => [a.id, a]));
  const assetByMediaId = new Map<string, MediaAsset>();
  for (const a of allAssets) {
    if (a.mediaId && !assetByMediaId.has(a.mediaId)) {
      assetByMediaId.set(a.mediaId, a);
    }
  }
  const songById = new Map(allSongs.map((s) => [s.id, s]));
  const sourceById = new Map(allSources.map((s) => [s.id, s]));

  const binaryMap = new Map<
    string,
    {
      id: string;
      kind: ShowAssetKind;
      fileName: string;
      mimeType: string;
      knownSizeBytes: number;
    }
  >();
  const collectedAssets = new Map<string, MediaAsset>();
  const collectedSongs = new Map<string, LyricSong>();
  const collectedSources = new Map<string, InputSource>();
  const collectedServices = new Map<string, ShowHtmlServiceDescriptor>();

  const registerBinary = (
    id: string | undefined,
    kind: ShowAssetKind,
    fileName?: string,
    mimeType?: string,
    knownSize?: number
  ) => {
    if (!id) return;
    const cleanId = id.trim();
    if (!cleanId) return;
    const matchedAsset = assetByMediaId.get(cleanId);
    const resolvedFileName = ensureFileNameWithExtension(
      fileName || matchedAsset?.fileName,
      cleanId,
      mimeType || matchedAsset?.mimeType || '',
      kind
    );
    const resolvedMime =
      kind === 'html_zip'
        ? 'application/zip'
        : kind === 'html_file'
          ? 'text/html; charset=utf-8'
          : inferMediaMime(resolvedFileName, mimeType || matchedAsset?.mimeType);
    const prev = binaryMap.get(cleanId);
    if (!prev) {
      binaryMap.set(cleanId, {
        id: cleanId,
        kind,
        fileName: resolvedFileName,
        mimeType: resolvedMime,
        knownSizeBytes: knownSize || matchedAsset?.sizeBytes || 0,
      });
    } else if (!prev.knownSizeBytes && (knownSize || matchedAsset?.sizeBytes)) {
      prev.knownSizeBytes = knownSize || matchedAsset?.sizeBytes || 0;
    }
    if (matchedAsset && !collectedAssets.has(matchedAsset.id)) {
      collectedAssets.set(matchedAsset.id, matchedAsset);
    }
  };

  const registerAssetId = (assetId?: string) => {
    if (!assetId) return;
    const a = assetById.get(assetId);
    if (!a) return;
    collectedAssets.set(a.id, a);
    if (a.mediaId) {
      registerBinary(a.mediaId, 'media', a.fileName, a.mimeType, a.sizeBytes);
    }
    if (a.accompanimentMediaId) {
      registerBinary(a.accompanimentMediaId, 'media', a.accompanimentMediaName, 'audio/mpeg');
    }
    if (a.vocalMediaId) {
      registerBinary(a.vocalMediaId, 'media', a.vocalMediaName, 'audio/mpeg');
    }
    if (a.songId || a.songData) {
      registerSong(a.songId, a.songData);
    }
  };

  const registerSong = (songId?: string, snapshot?: LyricSong) => {
    const resolved = (songId ? songById.get(songId) : undefined) || snapshot;
    if (!resolved) return;
    if (!collectedSongs.has(resolved.id)) {
      collectedSongs.set(resolved.id, resolved);
    }
    if (resolved.mediaId) {
      registerBinary(resolved.mediaId, 'media', resolved.mediaName, 'audio/mpeg');
    }
    if (resolved.vocalMediaId) {
      registerBinary(resolved.vocalMediaId, 'media', resolved.vocalMediaName, 'audio/mpeg');
    }
    const songAst = assetById.get(`ast_song_${resolved.id}`);
    if (songAst) {
      collectedAssets.set(songAst.id, songAst);
    }
  };

  const registerHtmlConfig = (
    cfg: ProgramLayer['htmlConfig'] | InputSource['htmlConfig'] | undefined,
    fallbackName: string,
    fallbackFileName?: string
  ) => {
    if (!cfg) return;
    if ((cfg.mode === 'file' || cfg.mode === 'zip') && cfg.bundleId) {
      const kind: ShowAssetKind = cfg.mode === 'zip' ? 'html_zip' : 'html_file';
      const fName = ensureFileNameWithExtension(
        fallbackFileName || fallbackName,
        cfg.bundleId,
        kind === 'html_zip' ? 'application/zip' : 'text/html; charset=utf-8',
        kind
      );
      registerBinary(
        cfg.bundleId,
        kind,
        fName,
        kind === 'html_zip' ? 'application/zip' : 'text/html; charset=utf-8'
      );
      if (cfg.hostingMode === 'server') {
        const slug = sanitizeHtmlSlug(cfg.serviceSlug || fallbackName || cfg.bundleId) || cfg.bundleId;
        if (!collectedServices.has(cfg.bundleId)) {
          collectedServices.set(cfg.bundleId, {
            bundleId: cfg.bundleId,
            name: fallbackName || slug,
            mode: cfg.mode,
            entryPath: cfg.entryPath || 'index.html',
            serviceSlug: slug,
            servicePort: cfg.servicePort && cfg.servicePort > 0 ? cfg.servicePort : undefined,
            enableHooks: cfg.enableHooks !== false,
            fileName: fName,
          });
        }
      }
    }
  };

  const registerLayer = (layer: ProgramLayer) => {
    if (layer.sourceId) {
      const src = sourceById.get(layer.sourceId);
      if (src) {
        collectedSources.set(src.id, src);
        if (src.assetId) registerAssetId(src.assetId);
        if (src.mediaId) registerBinary(src.mediaId, 'media', src.fileName, src.mimeType);
        registerHtmlConfig(src.htmlConfig, src.name, src.fileName);
        if (src.lyricConfig) {
          registerSong(src.lyricConfig.songId, src.lyricConfig.songSnapshot);
        }
      }
    }
    if (layer.assetId) {
      registerAssetId(layer.assetId);
    }
    if (layer.mediaId) {
      const isHtmlZip = layer.type === 'html' && layer.htmlConfig?.mode === 'zip';
      const isHtmlFile = layer.type === 'html' && layer.htmlConfig?.mode === 'file';
      registerBinary(
        layer.mediaId,
        isHtmlZip ? 'html_zip' : isHtmlFile ? 'html_file' : 'media',
        layer.mediaName || layer.name
      );
    }
    registerHtmlConfig(layer.htmlConfig, layer.name, layer.mediaName);
    if (layer.lyricConfig) {
      registerSong(layer.lyricConfig.songId, layer.lyricConfig.songSnapshot);
    }
  };

  for (const item of project.items) {
    if (item.mediaId) {
      registerBinary(item.mediaId, 'media', item.mediaName || item.name);
    }
    if (item.fallbackMediaId) {
      registerBinary(item.fallbackMediaId, 'media', item.fallbackMediaName || `${item.name}_fallback`);
    }
    if (item.pptMeta?.bgMediaId) {
      registerBinary(item.pptMeta.bgMediaId, 'ppt_bg', `${item.pptMeta.bgMediaId}.png`, 'image/png');
    }
    if (item.layers) {
      for (const lyr of item.layers) {
        registerLayer(lyr);
      }
    }
    if (item.pptDeck?.slides) {
      for (const slide of item.pptDeck.slides) {
        if (slide.bgMediaId) {
          registerBinary(slide.bgMediaId, 'ppt_bg', `${slide.bgMediaId}.png`, 'image/png');
        }
        for (const lyr of slide.layers) {
          registerLayer(lyr);
        }
      }
    }
  }

  // Reconcile HTML service metadata with active server list if connected
  const normalizedServer = serverUrl ? normalizeServerUrl(serverUrl) : '';
  if (collectedServices.size > 0 && normalizedServer) {
    try {
      const remoteServices = await listHtmlServicesOnServer(normalizedServer);
      const remoteByBundle = new Map<string, HtmlServiceRecord>(
        remoteServices.map((s) => [s.bundleId, s])
      );
      for (const [bId, desc] of collectedServices.entries()) {
        const liveSvc = remoteByBundle.get(bId);
        if (liveSvc) {
          collectedServices.set(bId, {
            ...desc,
            name: liveSvc.name || desc.name,
            entryPath: liveSvc.entryPath || desc.entryPath,
            serviceSlug: liveSvc.slug || desc.serviceSlug,
            servicePort: liveSvc.port && liveSvc.port > 0 ? liveSvc.port : desc.servicePort,
            enableHooks: liveSvc.enableHooks,
          });
        }
      }
    } catch {
      // Keep snapshot metadata from layers/sources
    }
  }

  // Calculate quick local size estimates
  let estimatedBytes = 0;
  for (const ref of binaryMap.values()) {
    try {
      const rec = await getMediaRecord(ref.id);
      if (rec?.blob) {
        ref.knownSizeBytes = rec.blob.size;
        if (!ref.mimeType || ref.mimeType === 'application/octet-stream') {
          ref.mimeType = rec.mimeType || inferMediaMime(rec.name);
        }
        if (rec.name && !ref.fileName.includes('.')) {
          ref.fileName = rec.name;
        }
      }
    } catch {
      // Ignore IDB read errors
    }
    estimatedBytes += ref.knownSizeBytes || 0;
  }

  const binaryRefs = Array.from(binaryMap.values());
  return {
    project,
    binaryRefs,
    assets: Array.from(collectedAssets.values()),
    songs: Array.from(collectedSongs.values()),
    sources: Array.from(collectedSources.values()),
    htmlServices: Array.from(collectedServices.values()),
    estimatedBytes,
    counts: {
      cues: project.items.length,
      mediaAssets: binaryRefs.length,
      lyrics: collectedSongs.size,
      inputSources: collectedSources.size,
      htmlServices: collectedServices.size,
    },
  };
}

async function fetchMediaBlobWithFallback(
  id: string,
  serverBase: string
): Promise<{ blob: Blob; fileName?: string; mimeType?: string } | null> {
  try {
    const localRec = await getMediaRecord(id);
    if (localRec?.blob) {
      return {
        blob: localRec.blob,
        fileName: localRec.name,
        mimeType: localRec.mimeType || localRec.blob.type,
      };
    }
  } catch {
    // Fallback to server
  }

  if (!serverBase) return null;
  try {
    const resp = await fetch(`${serverBase}/api/media/file/${encodeURIComponent(id)}`);
    if (!resp.ok) return null;
    const blob = await resp.blob();
    return {
      blob,
      mimeType: resp.headers.get('content-type') || blob.type,
    };
  } catch {
    return null;
  }
}

export async function exportShowPackage(params: {
  project: Project;
  mode: ShowPackageMode;
  allAssets: MediaAsset[];
  allSongs: LyricSong[];
  allSources: InputSource[];
  standbyConfig: StandbyConfig;
  appVersion: string;
  serverUrl?: string;
  onProgress?: (p: ShowPackageProgress) => void;
}): Promise<ShowExportResult> {
  const {
    project,
    mode,
    allAssets,
    allSongs,
    allSources,
    standbyConfig,
    appVersion,
    serverUrl,
    onProgress,
  } = params;

  const normalizedServer =
    (serverUrl ? normalizeServerUrl(serverUrl) : '') ||
    (typeof window !== 'undefined' && window.location.protocol.startsWith('http')
      ? window.location.origin
      : '');

  onProgress?.({
    stage: '梳理关联媒体与服务清单',
    current: 0,
    total: 1,
    percent: 4,
  });

  const deps = await inspectProjectPackageDependencies(
    project,
    allAssets,
    allSongs,
    allSources,
    normalizedServer
  );

  const zip = new JSZip();
  const manifestAssets: ShowPackageAssetEntry[] = [];
  let packedAssetCount = 0;
  let missingAssetCount = 0;

  const totalRefs = deps.binaryRefs.length;

  for (let i = 0; i < totalRefs; i++) {
    const ref = deps.binaryRefs[i];
    if (mode === 'lite') {
      manifestAssets.push({
        id: ref.id,
        kind: ref.kind,
        fileName: ref.fileName,
        mimeType: ref.mimeType,
        sizeBytes: ref.knownSizeBytes,
        sha256: '',
        available: false,
      });
      continue;
    }

    onProgress?.({
      stage: `打包资源 ${ref.fileName}`,
      current: i + 1,
      total: Math.max(1, totalRefs),
      percent: Math.min(72, Math.round(8 + ((i + 1) / Math.max(1, totalRefs)) * 64)),
    });

    const fetched = await fetchMediaBlobWithFallback(ref.id, normalizedServer);
    if (!fetched?.blob) {
      missingAssetCount++;
      manifestAssets.push({
        id: ref.id,
        kind: ref.kind,
        fileName: ref.fileName,
        mimeType: ref.mimeType,
        sizeBytes: ref.knownSizeBytes,
        sha256: '',
        available: false,
      });
      continue;
    }

    const buf = await fetched.blob.arrayBuffer();
    const sha256 = await computeBufferSha256(buf);
    const mime = inferMediaMime(fetched.fileName || ref.fileName, fetched.mimeType || ref.mimeType);
    const finalName = ensureFileNameWithExtension(
      fetched.fileName || ref.fileName,
      ref.id,
      mime,
      ref.kind
    );
    const entryPath = `media/${sanitizeZipKey(ref.id)}`;

    zip.file(entryPath, buf, {
      compression: shouldSkipZipCompression(mime, ref.kind) ? 'STORE' : 'DEFLATE',
    });

    packedAssetCount++;
    manifestAssets.push({
      id: ref.id,
      kind: ref.kind,
      fileName: finalName,
      mimeType: mime,
      sizeBytes: buf.byteLength,
      sha256,
      entryPath,
      available: true,
    });
  }

  const manifest: ShowPackageManifest = {
    format: SHOW_PACKAGE_FORMAT,
    version: SHOW_PACKAGE_VERSION,
    appVersion,
    packageMode: mode,
    exportedAt: new Date().toISOString(),
    projectId: project.id,
    projectName: project.name,
    counts: deps.counts,
    assets: manifestAssets,
  };

  zip.file('manifest.json', JSON.stringify(manifest, null, 2), { compression: 'DEFLATE' });
  zip.file('project.json', JSON.stringify(project, null, 2), { compression: 'DEFLATE' });
  zip.file('lyrics.json', JSON.stringify(deps.songs, null, 2), { compression: 'DEFLATE' });
  zip.file('assets.json', JSON.stringify(deps.assets, null, 2), { compression: 'DEFLATE' });
  zip.file('sources.json', JSON.stringify(deps.sources, null, 2), { compression: 'DEFLATE' });
  zip.file('standby.json', JSON.stringify(standbyConfig, null, 2), { compression: 'DEFLATE' });
  zip.file('html-services.json', JSON.stringify(deps.htmlServices, null, 2), {
    compression: 'DEFLATE',
  });

  onProgress?.({
    stage: '封装 .show 方案包',
    current: totalRefs,
    total: Math.max(1, totalRefs),
    percent: 76,
  });

  const outBlob = await zip.generateAsync(
    {
      type: 'blob',
      mimeType: 'application/octet-stream',
    },
    (meta) => {
      onProgress?.({
        stage: '生成方案文件',
        current: totalRefs,
        total: Math.max(1, totalRefs),
        percent: Math.min(99, Math.round(76 + meta.percent * 0.23)),
      });
    }
  );

  const safeBase = project.name.replace(/[\\/:*?"<>|]/g, '_').trim() || 'show_project';
  const fileName = `${safeBase}${SHOW_PACKAGE_EXT}`;

  const url = URL.createObjectURL(outBlob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);

  onProgress?.({
    stage: '导出完成',
    current: totalRefs,
    total: Math.max(1, totalRefs),
    percent: 100,
  });

  return {
    fileName,
    mode,
    totalBytes: outBlob.size,
    packedAssetCount,
    missingAssetCount,
    counts: deps.counts,
  };
}

export async function inspectShowPackageFile(file: File): Promise<ParsedShowPackage> {
  const lower = file.name.toLowerCase();
  if (!lower.endsWith(SHOW_PACKAGE_EXT)) {
    throw new Error('仅支持导入 .show 自有方案包');
  }

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(file);
  } catch {
    throw new Error('无法读取 .show 文件，档案可能已损坏');
  }

  const manifestFile = zip.file('manifest.json');
  const projectFile = zip.file('project.json');
  if (!manifestFile || !projectFile) {
    throw new Error('无效的 .show 方案包：缺少核心清单');
  }

  let manifest: ShowPackageManifest;
  let project: Project;
  try {
    manifest = JSON.parse(await manifestFile.async('string')) as ShowPackageManifest;
    project = JSON.parse(await projectFile.async('string')) as Project;
  } catch {
    throw new Error('无效的 .show 方案包：数据解析失败');
  }

  if (manifest?.format !== SHOW_PACKAGE_FORMAT) {
    throw new Error('不支持的方案包格式标识');
  }
  if (!project || typeof project.name !== 'string' || !Array.isArray(project.items)) {
    throw new Error('方案包内缺少有效的节目结构');
  }

  const readJsonArray = async <T>(name: string): Promise<T[]> => {
    const f = zip.file(name);
    if (!f) return [];
    try {
      const parsed = JSON.parse(await f.async('string'));
      return Array.isArray(parsed) ? (parsed as T[]) : [];
    } catch {
      return [];
    }
  };

  let standbyConfig: StandbyConfig | undefined;
  const standbyFile = zip.file('standby.json');
  if (standbyFile) {
    try {
      const parsed = JSON.parse(await standbyFile.async('string')) as StandbyConfig;
      if (parsed && typeof parsed.bgColor === 'string') {
        standbyConfig = parsed;
      }
    } catch {
      // Ignore optional standby parse issue
    }
  }

  const lyrics = await readJsonArray<LyricSong>('lyrics.json');
  const assets = await readJsonArray<MediaAsset>('assets.json');
  const sources = await readJsonArray<InputSource>('sources.json');
  const htmlServices = await readJsonArray<ShowHtmlServiceDescriptor>('html-services.json');

  return {
    fileName: file.name,
    fileSizeBytes: file.size,
    manifest,
    project,
    lyrics,
    assets,
    sources,
    standbyConfig,
    htmlServices,
    zip,
  };
}

function rewriteMediaRefsInLayer(
  layer: ProgramLayer,
  idMap: Map<string, string>,
  songIdMap: Map<string, string>,
  sourceIdMap: Map<string, string>,
  slugMapByBundleId: Map<string, string>
): ProgramLayer {
  const next: ProgramLayer = { ...layer };
  if (next.mediaId && idMap.has(next.mediaId)) {
    next.mediaId = idMap.get(next.mediaId);
  }
  if (next.sourceId && sourceIdMap.has(next.sourceId)) {
    next.sourceId = sourceIdMap.get(next.sourceId);
  }
  if (next.htmlConfig) {
    const nextCfg = { ...next.htmlConfig };
    if (nextCfg.bundleId && idMap.has(nextCfg.bundleId)) {
      nextCfg.bundleId = idMap.get(nextCfg.bundleId);
    }
    if (nextCfg.bundleId && slugMapByBundleId.has(nextCfg.bundleId)) {
      nextCfg.serviceSlug = slugMapByBundleId.get(nextCfg.bundleId);
    }
    next.htmlConfig = nextCfg;
  }
  if (next.lyricConfig) {
    const nextLyric = { ...next.lyricConfig };
    if (nextLyric.songId && songIdMap.has(nextLyric.songId)) {
      nextLyric.songId = songIdMap.get(nextLyric.songId)!;
    }
    if (nextLyric.songSnapshot) {
      const snap = { ...nextLyric.songSnapshot };
      if (songIdMap.has(snap.id)) snap.id = songIdMap.get(snap.id)!;
      if (snap.mediaId && idMap.has(snap.mediaId)) snap.mediaId = idMap.get(snap.mediaId);
      if (snap.vocalMediaId && idMap.has(snap.vocalMediaId)) {
        snap.vocalMediaId = idMap.get(snap.vocalMediaId);
      }
      nextLyric.songSnapshot = snap;
    }
    next.lyricConfig = nextLyric;
  }
  return next;
}

interface ServerBatchCheckItem {
  existsSameId: boolean;
  sameContent: boolean;
  matchedMediaId?: string;
  sha256?: string;
  sizeBytes?: number;
}

export async function executeShowPackageImport(params: {
  parsed: ParsedShowPackage;
  currentAssets: MediaAsset[];
  currentSongs: LyricSong[];
  currentSources: InputSource[];
  serverUrl?: string;
  onProgress?: (p: ShowPackageProgress) => void;
}): Promise<ShowImportResult> {
  const { parsed, currentAssets, currentSongs, currentSources, serverUrl, onProgress } = params;
  const manifestAssets = Array.isArray(parsed.manifest.assets) ? parsed.manifest.assets : [];

  const effectiveServerBase =
    (serverUrl ? normalizeServerUrl(serverUrl) : '') ||
    (typeof window !== 'undefined' && window.location.protocol.startsWith('http')
      ? window.location.origin
      : '');

  onProgress?.({
    stage: '比对本机与服务端资源指纹',
    current: 0,
    total: Math.max(1, manifestAssets.length),
    percent: 8,
  });

  // 1. Build targeted local SHA-256 index (hash only records matching incoming id or byte size)
  const incomingIds = new Set(manifestAssets.map((a) => a.id));
  const incomingSizes = new Set(manifestAssets.filter((a) => a.sizeBytes > 0).map((a) => a.sizeBytes));
  const localRecords = await listAllMediaRecords().catch(() => []);
  const localById = new Map<
    string,
    { id: string; sizeBytes: number; sha256: string; name: string; mimeType: string }
  >();
  const localBySha = new Map<string, string>();

  for (const rec of localRecords) {
    if (!rec?.blob) continue;
    if (incomingIds.has(rec.id) || incomingSizes.has(rec.blob.size)) {
      const sha = await computeBlobSha256(rec.blob);
      localById.set(rec.id, {
        id: rec.id,
        sizeBytes: rec.blob.size,
        sha256: sha,
        name: rec.name,
        mimeType: rec.mimeType,
      });
      if (sha && !localBySha.has(sha)) {
        localBySha.set(sha, rec.id);
      }
    }
  }

  // 2. Ask server batch check endpoint for existing media & SHA-256 matches
  let serverCheckMap: Record<string, ServerBatchCheckItem> = {};
  if (effectiveServerBase && manifestAssets.length > 0) {
    try {
      const resp = await fetch(`${effectiveServerBase}/api/media/check-batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: manifestAssets.map((a) => ({ id: a.id, sha256: a.sha256 })),
        }),
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          ok?: boolean;
          results?: Record<string, ServerBatchCheckItem>;
        };
        if (data?.results) {
          serverCheckMap = data.results;
        }
      }
    } catch {
      // Server offline or unreachable; proceed locally
    }
  }

  const serverServiceBundleIds = new Set(parsed.htmlServices.map((s) => s.bundleId));
  const idMap = new Map<string, string>();
  const missingAssets: ShowPackageAssetEntry[] = [];
  const extractedZipBlobs = new Map<string, Blob>(); // keyed by resolvedId

  let restoredLocalCount = 0;
  let dedupSkippedCount = 0;
  let uploadedServerCount = 0;
  let remappedCount = 0;

  const totalAssets = manifestAssets.length;
  for (let i = 0; i < totalAssets; i++) {
    const entry = manifestAssets[i];
    onProgress?.({
      stage: `处理资源 ${entry.fileName}`,
      current: i + 1,
      total: Math.max(1, totalAssets),
      percent: Math.min(72, Math.round(12 + ((i + 1) / Math.max(1, totalAssets)) * 60)),
    });

    const localRec = localById.get(entry.id);
    const serverRec = serverCheckMap[entry.id];

    if (!entry.available || !entry.entryPath) {
      // Lightweight package or unavailable media at export time: check if already on target device/server
      const localSameId = Boolean(
        localRec && (!entry.sha256 || localRec.sha256 === entry.sha256)
      );
      const serverSameId = Boolean(
        serverRec?.existsSameId && (!entry.sha256 || serverRec.sameContent)
      );
      if (localSameId || serverSameId) {
        dedupSkippedCount++;
        continue;
      }
      const existingBySha =
        (entry.sha256 && localBySha.get(entry.sha256)) || serverRec?.matchedMediaId;
      if (existingBySha && entry.kind !== 'html_file' && entry.kind !== 'html_zip') {
        idMap.set(entry.id, existingBySha);
        remappedCount++;
        dedupSkippedCount++;
        continue;
      }
      missingAssets.push(entry);
      continue;
    }

    const zipObj = parsed.zip.file(entry.entryPath);
    if (!zipObj) {
      missingAssets.push(entry);
      continue;
    }

    const localSameId = Boolean(localRec && entry.sha256 && localRec.sha256 === entry.sha256);
    const localDiffContent = Boolean(
      localRec && (!entry.sha256 || localRec.sha256 !== entry.sha256)
    );
    const serverSameId = Boolean(
      serverRec?.existsSameId && entry.sha256 && serverRec.sameContent
    );
    const serverDiffContent = Boolean(
      serverRec?.existsSameId && (!entry.sha256 || !serverRec.sameContent)
    );

    let resolvedId = entry.id;
    let reusedCrossId = false;

    // Cross-ID content deduplication for regular media (never remap html_service bundles to avoid slug collisions)
    const allowCrossIdReuse = entry.kind === 'media' || entry.kind === 'ppt_bg';
    if (allowCrossIdReuse && entry.sha256 && !localSameId && !serverSameId) {
      const localMatched = localBySha.get(entry.sha256);
      const serverMatched = serverRec?.matchedMediaId;
      const candidateMatch = localMatched || serverMatched;
      if (candidateMatch) {
        resolvedId = candidateMatch;
        idMap.set(entry.id, resolvedId);
        remappedCount++;
        reusedCrossId = true;
      }
    }

    if (!reusedCrossId && (localDiffContent || serverDiffContent)) {
      const prefix = entry.kind === 'html_zip' || entry.kind === 'html_file' ? 'html' : 'med';
      resolvedId = createId(prefix);
      idMap.set(entry.id, resolvedId);
      remappedCount++;
    }

    const isTargetLocalExact =
      (resolvedId === entry.id && localSameId) ||
      (reusedCrossId && Boolean(entry.sha256 && localBySha.get(entry.sha256) === resolvedId));
    const isTargetServerExact =
      (resolvedId === entry.id && serverSameId) ||
      (reusedCrossId && Boolean(serverRec?.matchedMediaId === resolvedId));

    const isManagedHtmlService = serverServiceBundleIds.has(entry.id);

    const needsLocalWrite = !isTargetLocalExact;
    const needsServerRawUpload = Boolean(effectiveServerBase) && !isManagedHtmlService && !isTargetServerExact;

    if (!needsLocalWrite && !needsServerRawUpload && !isManagedHtmlService) {
      dedupSkippedCount++;
      continue;
    }

    const arrayBuffer = await zipObj.async('arraybuffer');
    const finalSha = entry.sha256 || (await computeBufferSha256(arrayBuffer));
    const normalizedMime = inferMediaMime(entry.fileName, entry.mimeType);
    const blob = new Blob([arrayBuffer], { type: normalizedMime });

    if (isManagedHtmlService) {
      extractedZipBlobs.set(resolvedId, blob);
    }

    if (needsLocalWrite) {
      await saveMediaBlob(resolvedId, blob, entry.fileName);
      restoredLocalCount++;
      if (finalSha && !localBySha.has(finalSha)) {
        localBySha.set(finalSha, resolvedId);
      }
    } else {
      dedupSkippedCount++;
    }

    if (needsServerRawUpload) {
      await syncClient.syncRawMediaToServerAndPeers(
        resolvedId,
        entry.fileName,
        normalizedMime,
        blob
      );
      uploadedServerCount++;
    } else if (effectiveServerBase && !isManagedHtmlService && isTargetServerExact) {
      if (needsLocalWrite) {
        // Still sync to peers if local was restored
      }
    }
  }

  // 3. Restore server-hosted HTML services BEFORE finalizing project/sources so adjusted slugs propagate
  const htmlServiceResults: RestoredHtmlServiceSummary[] = [];
  const slugMapByBundleId = new Map<string, string>();

  if (parsed.htmlServices.length > 0 && effectiveServerBase) {
    for (let i = 0; i < parsed.htmlServices.length; i++) {
      const svc = parsed.htmlServices[i];
      const resolvedBundleId = idMap.get(svc.bundleId) || svc.bundleId;
      onProgress?.({
        stage: `还原网页服务 /h/${svc.serviceSlug}`,
        current: i + 1,
        total: parsed.htmlServices.length,
        percent: Math.min(88, Math.round(74 + ((i + 1) / parsed.htmlServices.length) * 14)),
      });

      let bundleBlob = extractedZipBlobs.get(resolvedBundleId);
      if (!bundleBlob) {
        const fetched = await fetchMediaBlobWithFallback(resolvedBundleId, effectiveServerBase);
        bundleBlob = fetched?.blob;
      }

      if (!bundleBlob) {
        htmlServiceResults.push({
          name: svc.name,
          bundleId: resolvedBundleId,
          requestedSlug: svc.serviceSlug,
          actualSlug: svc.serviceSlug,
          mountPath: `/h/${svc.serviceSlug}/`,
          requestedPort: svc.servicePort,
          portActive: false,
          ok: false,
          error: '缺少网页资源包',
        });
        continue;
      }

      const published = await publishHtmlServiceToServer(effectiveServerBase, {
        mode: svc.mode,
        bundleId: resolvedBundleId,
        fileName: svc.fileName,
        name: svc.name,
        slug: svc.serviceSlug,
        port: svc.servicePort,
        enableHooks: svc.enableHooks,
        blob: bundleBlob,
      });

      if (published.ok && published.service) {
        slugMapByBundleId.set(resolvedBundleId, published.service.slug);
        htmlServiceResults.push({
          name: svc.name,
          bundleId: resolvedBundleId,
          requestedSlug: svc.serviceSlug,
          actualSlug: published.service.slug,
          mountPath: published.service.mountPath,
          requestedPort: svc.servicePort,
          portActive: Boolean(published.service.portActive),
          portError: published.service.portError,
          ok: true,
        });
      } else {
        htmlServiceResults.push({
          name: svc.name,
          bundleId: resolvedBundleId,
          requestedSlug: svc.serviceSlug,
          actualSlug: svc.serviceSlug,
          mountPath: `/h/${svc.serviceSlug}/`,
          requestedPort: svc.servicePort,
          portActive: false,
          ok: false,
          error: published.error || '发布失败',
        });
      }
    }
  }

  onProgress?.({
    stage: '写入方案、词轴与输入源配置',
    current: 1,
    total: 1,
    percent: 94,
  });

  // 4. Merge LyricSongs cleanly (remap colliding songIds only when representing different songs)
  const songIdMap = new Map<string, string>();
  const mergedSongMap = new Map(currentSongs.map((s) => [s.id, s]));

  for (const rawSong of parsed.lyrics) {
    const song: LyricSong = {
      ...rawSong,
      mediaId: rawSong.mediaId ? idMap.get(rawSong.mediaId) || rawSong.mediaId : undefined,
      vocalMediaId: rawSong.vocalMediaId
        ? idMap.get(rawSong.vocalMediaId) || rawSong.vocalMediaId
        : undefined,
    };

    const existing = mergedSongMap.get(song.id);
    if (!existing) {
      mergedSongMap.set(song.id, song);
    } else if (existing.title === song.title && existing.mediaId === song.mediaId) {
      mergedSongMap.set(song.id, song);
    } else {
      const nextSongId = createId('song');
      songIdMap.set(song.id, nextSongId);
      mergedSongMap.set(nextSongId, { ...song, id: nextSongId });
    }
  }
  const mergedSongs = Array.from(mergedSongMap.values());

  // 5. Merge InputSources cleanly
  const sourceIdMap = new Map<string, string>();
  const mergedSourceMap = new Map(currentSources.map((s) => [s.id, s]));

  for (const rawSrc of parsed.sources) {
    const src: InputSource = {
      ...rawSrc,
      mediaId: rawSrc.mediaId ? idMap.get(rawSrc.mediaId) || rawSrc.mediaId : undefined,
      htmlConfig: rawSrc.htmlConfig
        ? {
            ...rawSrc.htmlConfig,
            bundleId: rawSrc.htmlConfig.bundleId
              ? idMap.get(rawSrc.htmlConfig.bundleId) || rawSrc.htmlConfig.bundleId
              : undefined,
          }
        : undefined,
      lyricConfig: rawSrc.lyricConfig
        ? {
            ...rawSrc.lyricConfig,
            songId: songIdMap.get(rawSrc.lyricConfig.songId) || rawSrc.lyricConfig.songId,
          }
        : undefined,
    };

    if (src.htmlConfig?.bundleId && slugMapByBundleId.has(src.htmlConfig.bundleId)) {
      src.htmlConfig.serviceSlug = slugMapByBundleId.get(src.htmlConfig.bundleId);
    }

    const existing = mergedSourceMap.get(src.id);
    if (!existing) {
      mergedSourceMap.set(src.id, src);
    } else if (existing.type === src.type && existing.name === src.name) {
      mergedSourceMap.set(src.id, src);
    } else {
      const nextSrcId = createId('src');
      sourceIdMap.set(src.id, nextSrcId);
      mergedSourceMap.set(nextSrcId, { ...src, id: nextSrcId });
    }
  }
  const mergedSources = Array.from(mergedSourceMap.values());

  // 6. Merge MediaAssets cleanly (deduplicate by mediaId)
  const mergedAssetList = [...currentAssets];
  const existingMediaIds = new Set(currentAssets.filter((a) => a.mediaId).map((a) => a.mediaId));
  const existingAssetIds = new Set(currentAssets.map((a) => a.id));

  for (const rawAsset of parsed.assets) {
    if (rawAsset.type === 'song') continue; // Song assets are derived automatically from LyricSongs
    const resolvedMediaId = rawAsset.mediaId
      ? idMap.get(rawAsset.mediaId) || rawAsset.mediaId
      : '';
    if (resolvedMediaId && existingMediaIds.has(resolvedMediaId)) {
      continue;
    }
    const nextAssetId = existingAssetIds.has(rawAsset.id) ? createId('ast') : rawAsset.id;
    existingAssetIds.add(nextAssetId);
    if (resolvedMediaId) existingMediaIds.add(resolvedMediaId);
    mergedAssetList.unshift({
      ...rawAsset,
      id: nextAssetId,
      mediaId: resolvedMediaId,
      vocalMediaId: rawAsset.vocalMediaId
        ? idMap.get(rawAsset.vocalMediaId) || rawAsset.vocalMediaId
        : undefined,
      accompanimentMediaId: rawAsset.accompanimentMediaId
        ? idMap.get(rawAsset.accompanimentMediaId) || rawAsset.accompanimentMediaId
        : undefined,
    });
  }

  // 7. Rewrite Project, Cue IDs & PPT DeckGroup IDs
  const deckGroupMap = new Map<string, string>();
  const resolveDeckGroup = (oldGroup?: string) => {
    if (!oldGroup) return undefined;
    if (!deckGroupMap.has(oldGroup)) {
      deckGroupMap.set(oldGroup, createId('deck'));
    }
    return deckGroupMap.get(oldGroup);
  };

  const now = new Date().toISOString();
  const importedItems: ProgramItem[] = parsed.project.items.map((rawItem) => {
    const item: ProgramItem = {
      ...rawItem,
      id: createId('cue'),
      mediaId: rawItem.mediaId ? idMap.get(rawItem.mediaId) || rawItem.mediaId : undefined,
      fallbackMediaId: rawItem.fallbackMediaId
        ? idMap.get(rawItem.fallbackMediaId) || rawItem.fallbackMediaId
        : undefined,
      layers: rawItem.layers
        ? rawItem.layers.map((lyr) =>
            rewriteMediaRefsInLayer(lyr, idMap, songIdMap, sourceIdMap, slugMapByBundleId)
          )
        : undefined,
    };

    if (item.pptMeta) {
      item.pptMeta = {
        ...item.pptMeta,
        deckGroupId: resolveDeckGroup(item.pptMeta.deckGroupId) || item.pptMeta.deckGroupId,
        bgMediaId: item.pptMeta.bgMediaId
          ? idMap.get(item.pptMeta.bgMediaId) || item.pptMeta.bgMediaId
          : undefined,
      };
    }

    if (item.pptDeck) {
      const slides: PptSlideData[] = item.pptDeck.slides.map((s) => ({
        ...s,
        bgMediaId: s.bgMediaId ? idMap.get(s.bgMediaId) || s.bgMediaId : undefined,
        layers: s.layers.map((lyr) =>
          rewriteMediaRefsInLayer(lyr, idMap, songIdMap, sourceIdMap, slugMapByBundleId)
        ),
      }));
      item.pptDeck = {
        ...item.pptDeck,
        deckGroupId: resolveDeckGroup(item.pptDeck.deckGroupId) || item.pptDeck.deckGroupId,
        slides,
      };
    }

    return item;
  });

  const importedProject: Project = {
    id: createId('proj'),
    name: parsed.project.name,
    notes: typeof parsed.project.notes === 'string' ? parsed.project.notes : '',
    versionTag:
      parsed.project.versionTag === 'rehearsal' || parsed.project.versionTag === 'live'
        ? parsed.project.versionTag
        : 'draft',
    createdAt: now,
    updatedAt: now,
    defaults: {
      ...DEFAULT_GLOBAL_SETTINGS,
      ...(parsed.project.defaults || {}),
    },
    items: importedItems,
  };

  onProgress?.({
    stage: '导入完成',
    current: 1,
    total: 1,
    percent: 100,
  });

  return {
    project: importedProject,
    packageMode: parsed.manifest.packageMode || 'full',
    mergedAssets: mergedAssetList,
    mergedSongs,
    mergedSources,
    restoredStandby: parsed.standbyConfig,
    restoredLocalCount,
    dedupSkippedCount,
    uploadedServerCount,
    remappedCount,
    missingAssets,
    htmlServiceResults,
  };
}
