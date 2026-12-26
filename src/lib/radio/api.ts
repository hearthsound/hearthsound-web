/**
 * The native radio calls the web client makes.
 *
 * Starting a station, asking for its next batch and reading the Recommended
 * Stations shelf all use the `/api/v1/radio` endpoints. Refusals answer as
 * RFC 9457 problems; the message the server wrote becomes the error text so a
 * toast can name what went wrong.
 */
import type { components } from '#lib/api/schema';
import { nativeClient } from '#lib/api/native';
import { problemMessage } from '#lib/admin/problem';
import { queueItemFromView } from '#lib/library/queue-source';
import type { QueueItem } from '#lib/player/queue.svelte';
import type { RadioKind, RadioSeed } from '#lib/player/radio';

/** One Recommended Station, as the server names it. */
export type RadioStationView = components['schemas']['RadioStationView'];

/** One started station and its first batch of tracks. */
export interface RadioStart {
  /** The session's client id. */
  id: string;
  /** The seed kind the station started from. */
  kind: RadioKind;
  /** The title the server set. */
  title: string;
  /** The seed's client id for an id seed. */
  seedId?: string;
  /** The folded genre for a genre seed. */
  genre?: string;
  /** The first batch of tracks, in served order. */
  items: QueueItem[];
}

/** The radio calls the player and the Home shelf make. */
export interface RadioApi {
  /**
   * Starts a station from a seed.
   *
   * @param seed The seed to build the station from.
   * @param exclude Track ids the station must not serve.
   * @param count How many tracks to return, or the server default when absent.
   * @returns The started session and its first tracks.
   */
  start(seed: RadioSeed, exclude: readonly string[], count?: number): Promise<RadioStart>;
  /**
   * Asks for the next batch of an existing station.
   *
   * @param id The session's client id.
   * @param count How many tracks to return.
   * @param exclude Track ids the station must not serve.
   * @returns The next tracks; an empty list means the station is exhausted.
   */
  next(id: string, count: number, exclude: readonly string[]): Promise<QueueItem[]>;
  /**
   * Reads the Recommended Stations shelf.
   *
   * @param limit How many stations to ask for.
   * @returns The stations, interleaved artist and genre.
   */
  stations(limit: number): Promise<RadioStationView[]>;
}

/**
 * A refused radio call.
 *
 * The message is the server's problem detail (or a plain fallback), the status
 * is the HTTP status, and the code is the problem code (`radio-empty` and the
 * rest), so the player can tell a missing session from a server failure.
 */
export class RadioApiError extends Error {
  /** The HTTP status the server answered with, or 0 when it did not answer. */
  readonly status: number;
  /** The problem's code, when the server supplied one. */
  readonly code: string;

  /**
   * Builds the error.
   *
   * @param message The sentence that names what went wrong.
   * @param status The HTTP status, or 0 when the server did not answer.
   * @param code The problem code, when known.
   */
  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'RadioApiError';
    this.status = status;
    this.code = code;
  }
}

/**
 * Maps one seed onto the request body's shape.
 *
 * @param seed The seed to start from.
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
 * Builds a radio error from a refused response.
 *
 * @param error The problem document, when the server answered one.
 * @param status The HTTP status, or 0 when the request never answered.
 * @param fallback The sentence to show when the server wrote none.
 * @returns The error to throw.
 */
function refusal(
  error: components['schemas']['Problem'] | undefined,
  status: number,
  fallback: string
): RadioApiError {
  return new RadioApiError(problemMessage(error, fallback), status, error?.code ?? '');
}

/**
 * Starts a radio station.
 *
 * @param seed The seed to build the station from.
 * @param exclude Track ids the station must not serve.
 * @param count How many tracks to return, or the server default when absent.
 * @returns The started session and its first tracks.
 */
export async function startRadio(
  seed: RadioSeed,
  exclude: readonly string[] = [],
  count?: number
): Promise<RadioStart> {
  const answer = await nativeClient.POST('/api/v1/radio', {
    body: { seed: seedBody(seed), exclude: [...exclude], count }
  });
  if (answer.data === undefined) {
    throw refusal(answer.error, answer.response?.status ?? 0, 'Could not start this radio.');
  }
  const data = answer.data;
  return {
    id: data.id,
    kind: data.kind as RadioKind,
    title: data.title,
    seedId: data.seedId ?? undefined,
    genre: data.genre ?? undefined,
    items: data.items.map(queueItemFromView)
  };
}

/**
 * Asks for the next batch of an existing station.
 *
 * @param id The session's client id.
 * @param count How many tracks to return.
 * @param exclude Track ids the station must not serve.
 * @returns The next tracks; an empty list means the station is exhausted.
 */
export async function nextRadioTracks(
  id: string,
  count: number,
  exclude: readonly string[] = []
): Promise<QueueItem[]> {
  const answer = await nativeClient.POST('/api/v1/radio/{id}/tracks', {
    params: { path: { id } },
    body: { count, exclude: [...exclude] }
  });
  if (answer.data === undefined) {
    throw refusal(answer.error, answer.response?.status ?? 0, 'Could not find more songs.');
  }
  return answer.data.items.map(queueItemFromView);
}

/**
 * Reads the Recommended Stations shelf.
 *
 * @param limit How many stations to ask for.
 * @returns The stations, interleaved artist and genre.
 */
export async function listStations(limit: number): Promise<RadioStationView[]> {
  const answer = await nativeClient.GET('/api/v1/radio/stations', {
    params: { query: { limit } }
  });
  if (answer.data === undefined) {
    throw refusal(answer.error, answer.response?.status ?? 0, 'Could not load the stations.');
  }
  return answer.data.stations;
}

/** The radio calls the client makes. */
export const radioApi: RadioApi = {
  start: startRadio,
  next: nextRadioTracks,
  stations: listStations
};

export default radioApi;
