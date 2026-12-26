/**
 * Playing a playlist from its card.
 *
 * Playlists appear in the library grid, on Home's Generated Playlists shelf
 * and full list, and on Recently Played; one helper queues the playlist and
 * records the choice so all of those entry points behave alike.
 */
import { loadCollection } from '#lib/library/queue-source';
import { player } from '#lib/player/player.svelte';

/**
 * Queues a playlist and starts its first song, recording the pick.
 *
 * A playlist that cannot be read simply does not play.
 *
 * @param id The playlist's client id.
 * @returns Nothing.
 */
export async function playPlaylist(id: string): Promise<void> {
  try {
    const collection = await loadCollection(`playlist:${id}`);
    if (collection === null || collection.items.length === 0) {
      return;
    }
    player.play(collection.items, collection.startIndex, { kind: 'playlist', id });
  } catch {
    // A playlist that cannot be read simply does not play.
  }
}
