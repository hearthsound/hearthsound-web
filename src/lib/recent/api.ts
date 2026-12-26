/**
 * The native Recently Played calls the web client makes.
 *
 * A client records what the listener picked - an album, an artist, a playlist,
 * a track (recorded as its album) or a radio station - and Home reads the list
 * back. A refused or failed recording is ignored: history must never interrupt
 * playback.
 */
import { problemMessage } from '#lib/admin/problem';
import { nativeClient } from '#lib/api/native';
import type { components } from '#lib/api/schema';
import type { RadioSeed } from '#lib/player/radio';

/** One Recently Played card, as the server names it. */
export type RecentItemView = components['schemas']['RecentItemView'];

/** What a listener chose to play, as the recorder names it. */
export type RecentSource =
  | { kind: 'album' | 'artist' | 'playlist' | 'track'; id: string }
  | { kind: 'station'; seed: RadioSeed };

/**
 * Maps one radio seed onto the request body's shape.
 *
 * @param seed The seed to record.
 * @returns The seed request body.
 */
function seedBody(seed: RadioSeed): components['schemas']['RadioSeedRequest'] {
  if (seed.kind === 'genre') {
    return { kind: 'genre', genre: seed.genre };
  }
  if (seed.kind === 'queue') {
    return { kind: 'queue', tracks: [...seed.tracks] };
  }
  return { kind: seed.kind, id: seed.id };
}

/**
 * Records what the listener chose to play.
 *
 * @param source The album, artist, playlist, track or station seed picked.
 * @returns Nothing; a refused or failed request is ignored.
 */
export async function recordRecent(source: RecentSource): Promise<void> {
  try {
    await nativeClient.POST('/api/v1/me/recently-played', {
      body:
        source.kind === 'station'
          ? { kind: 'station', seed: seedBody(source.seed) }
          : { kind: source.kind, id: source.id }
    });
  } catch {
    // History must not interrupt playback.
  }
}

/**
 * Reads the listener's Recently Played list.
 *
 * @param limit How many items to ask for; the server clamps it to 1..=100.
 * @returns The recent items, newest first.
 */
export async function listRecent(limit: number): Promise<RecentItemView[]> {
  const answer = await nativeClient.GET('/api/v1/me/recently-played', {
    params: { query: { limit } }
  });
  if (answer.data === undefined) {
    throw new Error(problemMessage(answer.error, 'Could not load Recently Played.'));
  }
  return answer.data.items;
}

/**
 * Returns a stable key for one recent item.
 *
 * @param item The recent item.
 * @returns The key its kind and id give, or its kind and time when it names no id.
 */
export function recentKey(item: RecentItemView): string {
  if (item.album !== undefined && item.album !== null) {
    return `album:${item.album.id}`;
  }
  if (item.artist !== undefined && item.artist !== null) {
    return `artist:${item.artist.id}`;
  }
  if (item.playlist !== undefined && item.playlist !== null) {
    return `playlist:${item.playlist.id}`;
  }
  if (item.station !== undefined && item.station !== null) {
    return `station:${item.station.kind}:${item.station.id ?? item.station.genre ?? item.station.title}`;
  }
  return `${item.kind}:${item.playedAt}`;
}
