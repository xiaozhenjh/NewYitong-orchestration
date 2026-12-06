import { LyricSong, LyricSyncSnapshot } from '../types/program';
import { createStarterLyricSong } from './lyricCodec';
import { normalizeServerUrl } from './startupConfig';
import { syncClient } from './syncClient';

const LYRICS_STORAGE_KEY = 'xinyitong_lyric_songs_v1';
const ACTIVE_LYRIC_SYNC_KEY = 'xinyitong_lyric_sync_v1';

let cachedSongs: LyricSong[] | null = null;
let cachedSnapshot: LyricSyncSnapshot | null = null;

const songsListeners = new Set<(songs: LyricSong[]) => void>();
const snapshotListeners = new Set<(snapshot: LyricSyncSnapshot | null) => void>();

function notifySongs(songs: LyricSong[]): void {
  for (const fn of songsListeners) {
    try {
      fn(songs);
    } catch {
      // Ignore subscriber errors
    }
  }
}

function notifySnapshot(snapshot: LyricSyncSnapshot | null): void {
  for (const fn of snapshotListeners) {
    try {
      fn(snapshot);
    } catch {
      // Ignore subscriber errors
    }
  }
}

function persistSongsLocally(songs: LyricSong[]): void {
  try {
    localStorage.setItem(LYRICS_STORAGE_KEY, JSON.stringify(songs));
  } catch {
    // Quota exceeded
  }
}

export function loadLyricSongs(): LyricSong[] {
  if (cachedSongs) return cachedSongs;
  try {
    const raw = localStorage.getItem(LYRICS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        cachedSongs = parsed as LyricSong[];
        return cachedSongs;
      }
    }
  } catch {
    // Ignore
  }
  const starter = [createStarterLyricSong()];
  cachedSongs = starter;
  persistSongsLocally(starter);
  return starter;
}

export function getLastLyricSnapshot(): LyricSyncSnapshot | null {
  if (cachedSnapshot) return cachedSnapshot;
  try {
    const raw = localStorage.getItem(ACTIVE_LYRIC_SYNC_KEY);
    if (raw) {
      cachedSnapshot = JSON.parse(raw) as LyricSyncSnapshot;
      return cachedSnapshot;
    }
  } catch {
    // Ignore
  }
  return null;
}

export function subscribeLyricSongs(fn: (songs: LyricSong[]) => void): () => void {
  songsListeners.add(fn);
  fn(loadLyricSongs());
  return () => {
    songsListeners.delete(fn);
  };
}

export function subscribeLyricSyncSnapshot(
  fn: (snapshot: LyricSyncSnapshot | null) => void
): () => void {
  snapshotListeners.add(fn);
  fn(getLastLyricSnapshot());
  return () => {
    snapshotListeners.delete(fn);
  };
}

export function setLyricSongs(songs: LyricSong[], broadcastToServer = true): void {
  cachedSongs = songs;
  persistSongsLocally(songs);
  notifySongs(songs);
  if (broadcastToServer) {
    void pushLyricsToServer(songs);
  }
}

export function upsertLyricSong(song: LyricSong, broadcastToServer = true): LyricSong[] {
  const current = loadLyricSongs();
  const nextSong: LyricSong = {
    ...song,
    updatedAt: new Date().toISOString(),
  };
  const exists = current.some((s) => s.id === song.id);
  const nextList = exists
    ? current.map((s) => (s.id === song.id ? nextSong : s))
    : [nextSong, ...current];
  setLyricSongs(nextList, broadcastToServer);
  return nextList;
}

export function deleteLyricSong(songId: string, broadcastToServer = true): LyricSong[] {
  const current = loadLyricSongs();
  const nextList = current.filter((s) => s.id !== songId);
  setLyricSongs(nextList, broadcastToServer);
  return nextList;
}

export function applyIncomingLyricSnapshot(snapshot: LyricSyncSnapshot): void {
  cachedSnapshot = snapshot;
  try {
    localStorage.setItem(ACTIVE_LYRIC_SYNC_KEY, JSON.stringify(snapshot));
  } catch {
    // Ignore quota issues
  }
  notifySnapshot(snapshot);
}

export function publishLyricSnapshot(snapshot: LyricSyncSnapshot): void {
  applyIncomingLyricSnapshot(snapshot);
  syncClient.sendLyricTick(snapshot);
}

export async function fetchLyricsFromServer(serverUrl: string): Promise<LyricSong[] | null> {
  const base = normalizeServerUrl(serverUrl);
  if (!base) return null;
  try {
    const resp = await fetch(`${base}/api/lyrics`);
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      ok?: boolean;
      lyrics?: LyricSong[];
      lyricSync?: LyricSyncSnapshot | null;
    };
    if (data?.lyricSync) {
      applyIncomingLyricSnapshot(data.lyricSync);
    }
    if (data?.ok && Array.isArray(data.lyrics) && data.lyrics.length > 0) {
      setLyricSongs(data.lyrics, false);
      return data.lyrics;
    }
  } catch {
    // Offline
  }
  return null;
}

export async function pushLyricsToServer(songs: LyricSong[]): Promise<boolean> {
  syncClient.pushLyrics(songs);
  try {
    const raw = localStorage.getItem('xinyitong_server_url');
    const base = raw ? normalizeServerUrl(raw) : '';
    if (!base) return false;
    const resp = await fetch(`${base}/api/lyrics`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lyrics: songs }),
    });
    return resp.ok;
  } catch {
    return false;
  }
}

// Automatically wire incoming sync updates into shared store listeners
syncClient.subscribeLyricSongs((songs) => {
  if (Array.isArray(songs) && songs.length > 0) {
    setLyricSongs(songs, false);
  }
});

syncClient.subscribeLyricTicks((snapshot) => {
  applyIncomingLyricSnapshot(snapshot);
});
