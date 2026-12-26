/**
 * The cover grid of a playlist card, from either playlist answer.
 *
 * The vendor member's `covers` lists the album ids (or track ids for tracks
 * with no album) of the playlist's first distinct covers, which lets the
 * card draw a mosaic of up to four albums instead of repeating the first
 * entry's art. An answer without that list falls back to `coverArt`.
 */
import { coverArtUrl } from '#lib/player/stream';

/** The playlist fields a cover grid reads. */
export interface PlaylistCoverSource {
  /** The id to pass to `getCoverArt`, when the answer names one. */
  coverArt?: string;
  /** The vendor member, whose `covers` lists the distinct cover ids. */
  hearthsound?: { covers?: string[] };
}

/**
 * Builds the cover image URLs of a playlist card.
 *
 * @param playlist The playlist to cover.
 * @param size The cover size to ask for, in pixels.
 * @returns Up to eight image URLs: the vendor cover ids when present, the
 *   `coverArt` id otherwise; empty when neither names one.
 */
export function playlistCovers(playlist: PlaylistCoverSource, size: number): string[] {
  const covers = playlist.hearthsound?.covers;
  const ids =
    covers !== undefined && covers.length > 0
      ? covers
      : playlist.coverArt === undefined || playlist.coverArt === ''
        ? []
        : [playlist.coverArt];
  return ids.slice(0, 8).map((id) => coverArtUrl(id, size));
}
