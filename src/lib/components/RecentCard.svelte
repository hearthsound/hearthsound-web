<!--
  One Recently Played card.

  The card draws the same album, artist, playlist or station card the item is,
  so Recently Played looks like the rest of the client. An album card takes
  the shelf's disambiguated title and subtitle when they are given; a playlist
  card draws the vendor cover grid and its play disc; a station card starts its
  station again.
-->
<script lang="ts">
  import AlbumCard from '#lib/components/AlbumCard.svelte';
  import ArtistCard from '#lib/components/ArtistCard.svelte';
  import StationCard from '#lib/components/StationCard.svelte';
  import { playPlaylist } from '#lib/library/play-playlist';
  import { playlistCovers } from '#lib/library/playlist-covers';
  import type { RecentItemView } from '#lib/recent/api';
  import PlaylistCard from '#lib/ui/PlaylistCard.svelte';

  /** Props of a recent card. */
  interface Props {
    /** The recent item to draw. */
    item: RecentItemView;
    /** The album's disambiguated title, when the shelf computed one. */
    albumTitle?: string;
    /** The album's second line, when the shelf computed one. */
    albumSubtitle?: string;
  }

  let { item, albumTitle, albumSubtitle }: Props = $props();

  const album = $derived(item.album ?? null);
  const artist = $derived(item.artist ?? null);
  const playlist = $derived(item.playlist ?? null);
  const station = $derived(item.station ?? null);
  const playlistCoversUrls = $derived(
    playlist === null ? [] : playlistCovers({ hearthsound: { covers: playlist.covers } }, 300)
  );
</script>

{#if album !== null}
  <AlbumCard {album} title={albumTitle} subtitle={albumSubtitle} />
{:else if artist !== null}
  <ArtistCard {artist} />
{:else if playlist !== null}
  <PlaylistCard
    name={playlist.name}
    songs={playlist.songCount}
    href={`/playlist/${playlist.id}`}
    covers={playlistCoversUrls}
    onplay={() => void playPlaylist(playlist.id)}
  />
{:else if station !== null}
  <StationCard {station} />
{/if}
