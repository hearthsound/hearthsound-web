/**
 * The disambiguated album titles of Recently Played cards.
 *
 * The native album summary carries the same title and edition fields as the
 * Subsonic album; mapping a shelf's albums into the Subsonic shape lets
 * `albumLabels` title two editions of one release apart on Recently Played as
 * it does on every other album shelf.
 */
import { albumLabels } from '#lib/library/editions';
import type { AlbumLabels } from '#lib/library/editions';
import type { AlbumID3 } from '#lib/subsonic/types';

import type { RecentItemView } from './api';

/**
 * Maps the album summaries of a recent list into the album shape albumLabels
 * reads.
 *
 * @param items The recent items.
 * @returns One album per album item, in order.
 */
export function recentAlbums(items: readonly RecentItemView[]): AlbumID3[] {
  return items.flatMap((item) => {
    const album = item.album;
    if (album === undefined || album === null) {
      return [];
    }
    return [
      {
        id: album.id,
        name: album.title,
        artist: album.displayArtist ?? undefined,
        year: album.year ?? undefined,
        version: album.edition ?? undefined
      }
    ];
  });
}

/**
 * Returns the disambiguated titles and subtitles of a recent list's albums.
 *
 * @param items The recent items.
 * @returns The titles and subtitles keyed by album id.
 */
export function recentAlbumLabels(items: readonly RecentItemView[]): AlbumLabels {
  return albumLabels(recentAlbums(items));
}
