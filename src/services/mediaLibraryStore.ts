import { MediaAsset, createId } from '../types/program';
import {
  createImageThumbnail,
  extractVideoMetadata,
  inferMediaMime,
  saveMediaBlob,
} from './mediaStore';

const MEDIA_LIBRARY_KEY = 'xinyitong_media_library_v1';

export function loadMediaLibrary(): MediaAsset[] {
  try {
    const raw = localStorage.getItem(MEDIA_LIBRARY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveMediaLibrary(assets: MediaAsset[]): void {
  try {
    localStorage.setItem(MEDIA_LIBRARY_KEY, JSON.stringify(assets));
  } catch {
    // Ignore storage quota errors
  }
}

export async function ingestFileToAsset(file: File): Promise<MediaAsset | null> {
  const inferredMime = inferMediaMime(file.name, file.type);
  const isVideo = file.type.startsWith('video/') || inferredMime.startsWith('video/');
  const isImage = file.type.startsWith('image/') || inferredMime.startsWith('image/');
  if (!isVideo && !isImage) return null;

  const mediaId = createId(isVideo ? 'vid' : 'img');
  await saveMediaBlob(mediaId, file, file.name);
  const baseName = file.name.replace(/\.[^.]+$/, '') || file.name;

  if (isVideo) {
    const { duration, thumbnailDataUrl } = await extractVideoMetadata(
      file.type ? file : file.slice(0, file.size, inferredMime)
    );
    const rounded = Math.round(duration * 10) / 10;
    return {
      id: createId('ast'),
      name: baseName,
      type: 'video',
      mediaId,
      fileName: file.name,
      mimeType: inferredMime,
      sizeBytes: file.size,
      thumbnailDataUrl,
      duration: rounded,
      createdAt: new Date().toISOString(),
    };
  }

  const thumbnailDataUrl = await createImageThumbnail(file);
  return {
    id: createId('ast'),
    name: baseName,
    type: 'image',
    mediaId,
    fileName: file.name,
    mimeType: inferredMime,
    sizeBytes: file.size,
    thumbnailDataUrl,
    createdAt: new Date().toISOString(),
  };
}

export async function ingestBlobToAsset(
  blob: Blob,
  name: string,
  fileName: string,
  type: 'video' | 'image',
  thumbnailDataUrl?: string,
  duration?: number
): Promise<MediaAsset> {
  const mediaId = createId(type === 'video' ? 'vid' : 'img');
  await saveMediaBlob(mediaId, blob, fileName);
  return {
    id: createId('ast'),
    name,
    type,
    mediaId,
    fileName,
    mimeType: blob.type || (type === 'video' ? 'video/mp4' : 'image/png'),
    sizeBytes: blob.size,
    thumbnailDataUrl,
    duration,
    createdAt: new Date().toISOString(),
  };
}
