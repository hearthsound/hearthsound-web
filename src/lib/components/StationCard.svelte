<!--
  A station card (k15b).

  The card has the playlist card's footprint: a mosaic cover of up to four
  album covers, a radio badge at the cover's top-left, the station title and
  its muted subtitle. The whole card is one button that starts the station.
  While the station matches the active radio, the card toggles playback and its
  disc stays visible with a pause icon while playing and a play icon while
  paused; while it is starting, the disc shows the spinner.
-->
<script lang="ts">
  import Mosaic from '#lib/ui/Mosaic.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { coverArtUrl } from '#lib/player/stream';
  import { seedKey } from '#lib/player/radio';
  import type { RadioSeed } from '#lib/player/radio';
  import { player } from '#lib/player/player.svelte';
  import type { RadioStationView } from '#lib/radio/api';
  import { startStation } from '#lib/radio/start';

  /** Props of a station card. */
  interface Props {
    /** The station to show. */
    station: RadioStationView;
  }

  let { station }: Props = $props();

  /**
   * Builds the seed a station card starts or matches.
   *
   * @param view The station the server named.
   * @returns The seed for each of the five station kinds.
   */
  function stationSeed(view: RadioStationView): RadioSeed {
    if (view.kind === 'genre') {
      return { kind: 'genre', genre: view.genre ?? '' };
    }
    if (
      view.kind === 'track' ||
      view.kind === 'artist' ||
      view.kind === 'album' ||
      view.kind === 'playlist'
    ) {
      return { kind: view.kind, id: view.id ?? '' };
    }
    return { kind: 'artist', id: view.id ?? '' };
  }

  const seed = $derived<RadioSeed>(stationSeed(station));
  const covers = $derived(station.covers.map((id) => coverArtUrl(id, 300)));
  const busy = $derived(player.radioStarting === seedKey(seed));
  const active = $derived(
    player.radio !== null &&
      player.radio.kind === station.kind &&
      (station.kind === 'genre'
        ? player.radio.genre === station.genre
        : player.radio.seedId === station.id)
  );
  const actionLabel = $derived(
    active
      ? player.playing
        ? `Pause ${station.title}`
        : `Play ${station.title}`
      : `Start ${station.title}`
  );

  /** Starts the station, or toggles playback when it is already active. */
  function press(): void {
    if (busy) {
      return;
    }
    if (active) {
      player.toggle();
      return;
    }
    void startStation(seed);
  }
</script>

<div
  class="hs-card hs-card--station"
  class:hs-card--playing={active}
  aria-busy={busy ? 'true' : undefined}
>
  <button
    class="hs-card__link"
    type="button"
    aria-label={actionLabel}
    disabled={busy}
    onclick={press}
  ></button>
  <span class="hs-card__cover">
    <Mosaic {covers} />
    <span class="hs-card__badge" aria-hidden="true">
      <Icon name="custom-radio" />
    </span>
    <span class="hs-play-button hs-card__play" aria-hidden="true">
      {#if busy}
        <span class="hs-spinner"></span>
      {:else}
        <Icon name={active && player.playing ? 'adwaita-pause' : 'adwaita-play'} />
      {/if}
    </span>
  </span>
  <span class="hs-card__text">
    <span class="hs-card__title">{station.title}</span>
    {#if station.subtitle !== ''}
      <span class="hs-card__artist">{station.subtitle}</span>
    {/if}
  </span>
</div>
