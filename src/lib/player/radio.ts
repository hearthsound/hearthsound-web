/**
 * Radio session types and the limits the player follows.
 *
 * A radio session is an endless list of tracks the server serves in batches.
 * The client keeps the session it started, asks for more songs when its
 * look-ahead runs low, and hides the server-appended songs in the queue until
 * they play. Autoplay starts a queue-seeded session when an ordinary queue
 * ends and the listener turned it on.
 */

/** The seed a radio station or autoplay starts from. */
export type RadioSeed =
  | { kind: 'track' | 'artist' | 'album' | 'playlist'; id: string }
  | { kind: 'genre'; genre: string }
  | { kind: 'queue'; tracks: string[] };

/** The seed kind a started session reports. */
export type RadioKind = RadioSeed['kind'];

/** One running station, as the client tracks it for refills and restore. */
export interface RadioSession {
  /** The session's client id. */
  id: string;
  /** The seed kind the session started from. */
  kind: RadioKind;
  /** The title the server set for the station. */
  title: string;
  /** The seed's client id for a track, artist, album or playlist station. */
  seedId?: string;
  /** The folded genre for a genre station. */
  genre?: string;
  /** Whether the server has no more songs for the station. */
  exhausted: boolean;
}

/** How many radio songs after the current one keep the station from refilling. */
export const RADIO_LOOKAHEAD = 5;

/** How many songs one refill asks the server for. */
export const RADIO_BATCH = 10;

/** How many recent queue ids an autoplay seed names. */
export const AUTOPLAY_SEEDS = 25;

/** How many queue ids are sent as exclusions or held in the queue. */
export const RADIO_EXCLUDE_LIMIT = 1000;

/**
 * Names a seed the way the starting indicator compares it.
 *
 * Track, artist, album and playlist seeds carry their kind and id; a genre
 * seed carries its folded name.
 *
 * @param seed The seed to name.
 * @returns The stable key, such as `artist:ar_1` or `genre:rock`.
 */
export function seedKey(seed: RadioSeed): string {
  if (seed.kind === 'genre') {
    return `genre:${seed.genre}`;
  }
  if (seed.kind === 'queue') {
    return `queue:${seed.tracks[0] ?? ''}`;
  }
  return `${seed.kind}:${seed.id}`;
}
