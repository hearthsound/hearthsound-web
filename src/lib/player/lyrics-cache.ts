/**
 * The lyrics cache the player warms ahead of time.
 *
 * The now-playing view and the player's next-song warming both ask for a
 * song's lyrics through this cache. A request that has not answered yet is
 * handed to every later caller instead of being made twice, and an answer is
 * kept for the next time the same song opens. The newest twenty entries are
 * held; the oldest leaves first. A refused request is never kept, so a later
 * attempt asks the server again.
 */
import { libraryApi } from '#lib/subsonic/library';
import type { Lyrics } from './lyrics.svelte';

/** How many songs' lyrics the cache holds. */
export const LYRICS_CACHE_LIMIT = 20;

/** Resolved lyrics and requests still in flight, oldest first. */
const entries = new Map<string, Promise<Lyrics | null>>();

/**
 * Drops the oldest entry when the cache grew past its limit.
 */
function trim(): void {
  while (entries.size > LYRICS_CACHE_LIMIT) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    entries.delete(oldest);
  }
}

/**
 * Reads a song's lyrics, through the cache.
 *
 * @param id The song's client id.
 * @returns The lyrics, or `null` when the song has none.
 */
export function loadLyrics(id: string): Promise<Lyrics | null> {
  const cached = entries.get(id);
  if (cached !== undefined) {
    return cached;
  }
  const request = libraryApi.lyrics(id).catch((error: unknown) => {
    if (entries.get(id) === request) {
      entries.delete(id);
    }
    throw error;
  });
  entries.set(id, request);
  trim();
  return request;
}

/**
 * Warms a song's lyrics without waiting for the answer.
 *
 * @param id The song's client id.
 * @returns Nothing.
 */
export function preloadLyrics(id: string): void {
  void loadLyrics(id).catch(() => undefined);
}

/**
 * Removes a song's lyrics so the next read asks the server again.
 *
 * @param id The song's client id.
 * @returns Nothing.
 */
export function forgetLyrics(id: string): void {
  entries.delete(id);
}
