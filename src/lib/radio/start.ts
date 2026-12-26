/**
 * Starting a radio station from any page.
 *
 * Every entry point - the song menus, the three heroes and the station cards -
 * hands its seed to the player through this one function, so the starting
 * state and the failure toast stay the same wherever a station begins.
 */
import { player } from '#lib/player/player.svelte';
import type { RadioSeed } from '#lib/player/radio';

/**
 * Starts a radio station from a seed.
 *
 * @param seed The track, artist, album, playlist or genre to start from.
 * @returns Nothing, once the station started or the failure was reported.
 */
export async function startStation(seed: RadioSeed): Promise<void> {
  await player.startRadio(seed);
}
