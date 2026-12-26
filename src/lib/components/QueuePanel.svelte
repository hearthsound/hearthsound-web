<!--
  The queue panel of the now-playing view (p19-r1, p19b).

  A pinned bar at the top holds the Autoplay switch and, while a user-started
  station is active, Stop Radio. Below it, one row per visible queued track:
  the played rows dim, the playing row marks itself current and shows the
  equaliser, and an upcoming row carries the k10 pill of what the scheduler is
  doing with it. A press anywhere in a row makes it current, on the text and
  the artwork alike (row-click).

  Future radio songs stay hidden until they play, so the list shows the played
  and revealed ones; a radio station gets its heading above its first visible
  row, and one note after the list explains the station or autoplay state.
  While the listener waits on Next for more songs, one skeleton row follows
  the current row with a visually hidden status.
-->
<script lang="ts">
  import CoverArt from '#lib/components/CoverArt.svelte';
  import { formatDuration } from '#lib/format';
  import { growingPill, prefetchPill } from '#lib/player/fetch';
  import { player } from '#lib/player/player.svelte';
  import { prewarmer } from '#lib/player/prewarm';
  import { availability } from '#lib/stores/availability.svelte';
  import type { QueueItem } from '#lib/player/queue.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import Pill from '#lib/ui/Pill.svelte';
  import Skeleton from '#lib/ui/Skeleton.svelte';
  import Switch from '#lib/ui/Switch.svelte';

  const autoplayNoteId = $props.id();

  /**
   * Plays one row of the queue from the start, keeping the active station.
   *
   * @param index The row's position in the queue.
   */
  function playRow(index: number): void {
    player.jump(index);
  }

  /**
   * Returns a row's accessible name: its title, artist and length.
   *
   * @param item The row's track.
   * @returns The name, with the empty parts left out.
   */
  function rowName(item: QueueItem): string {
    return [item.title, item.artist ?? '', formatDuration(item.durationSecs)]
      .filter((part) => part !== '')
      .join(', ');
  }

  /**
   * Returns whether playing a queued track fetches it: the server holds no
   * file, or it could not fetch it before and its cooldown may have passed.
   *
   * @param item The row's track.
   * @returns `true` when playing it fetches it first.
   */
  function isRemote(item: QueueItem): boolean {
    return ['remote', 'unavailable'].includes(
      availability.get(item.id) ?? (item.contentType ? 'local' : 'remote')
    );
  }

  /** The rows the queue draws: played, current and revealed items stay visible. */
  const visible = $derived.by(() => {
    const currentIndex = player.queue.currentIndex;
    return player.queue.items
      .map((item, index) => ({ item, index }))
      .filter(
        ({ item, index }) => item.radio !== true || index <= currentIndex || item.revealed === true
      );
  });

  /** Whether any future radio item is still hidden. */
  const hiddenRemaining = $derived.by(() =>
    player.queue.items.some(
      (item, index) =>
        index > player.queue.currentIndex && item.radio === true && item.revealed !== true
    )
  );

  /** The one note shown after the list, or `null` when none applies. */
  const note = $derived.by(() => {
    const radio = player.radio;
    if (radio?.exhausted === true && !hiddenRemaining) {
      return 'This station has no more songs.';
    }
    if (radio?.kind === 'queue' && !player.radioMode) {
      return 'Autoplay will keep playing similar songs after this.';
    }
    if (player.radioMode) {
      return 'Songs from this station appear here as they play.';
    }
    if (player.autoplay && player.repeat === 'all' && radio === null) {
      return 'Autoplay starts when Repeat is off.';
    }
    return null;
  });

  // For a listener who prepares whole lists, the upcoming visible remote rows
  // are named to the server, which finds their quick-start sources before
  // anyone presses one; hidden radio rows are warmed by the player itself.
  $effect(() => {
    const currentIndex = player.queue.currentIndex;
    prewarmer.view(
      player.queue.items
        .map((item, index) => ({ item, index }))
        .filter(
          ({ item, index }) =>
            index > currentIndex &&
            (item.radio !== true || item.revealed === true) &&
            isRemote(item)
        )
        .map(({ item }) => item.id)
    );
  });
</script>

<div class="hs-now-playing__panel">
  <div class="hs-now-playing__queue-bar">
    <Switch
      label="Autoplay"
      checked={player.autoplay}
      describedby={autoplayNoteId}
      onchange={(on) => void player.setAutoplay(on)}
    />
    <span id={autoplayNoteId} class="hs-visually-hidden">
      When the queue ends, keep playing songs like the ones you played.
    </span>
    {#if player.radio !== null && player.radio.kind !== 'queue'}
      <Button variant="flat" onclick={() => player.stopRadio()}>Stop Radio</Button>
    {/if}
  </div>

  <ul class="hs-track-list">
    {#each visible as { item, index } (index)}
      {@const isCurrent = index === player.queue.currentIndex}
      {@const isPlayed = index < player.queue.currentIndex}
      {@const isUpcoming = index > player.queue.currentIndex}
      {@const rowPill = isCurrent
        ? growingPill(player.growing, item.id)
        : isUpcoming
          ? prefetchPill(player.prefetch.stateFor(item.id))
          : null}
      {#if player.radio !== null && item.radio === true && player.queue.items[index - 1]?.radio !== true}
        <li class="hs-now-playing__queue-heading">
          <h3>
            <Icon name="custom-radio" size={16} />
            <span>{player.radio?.title ?? ''}</span>
          </h3>
        </li>
      {/if}
      <li
        class="hs-track-row hs-track-row--queue"
        class:hs-track-row--current={isCurrent}
        class:hs-track-row--played={isPlayed}
        aria-current={isCurrent ? 'true' : undefined}
      >
        <button
          class="hs-track-row__open"
          type="button"
          aria-label={rowName(item)}
          onclick={() => playRow(index)}
        ></button>
        <span class="hs-track-row__lead">
          <CoverArt
            coverArt={item.coverArt}
            icon="adwaita-song"
            size={96}
            class="hs-track-row__art"
          />
          <span class="hs-track-row__overlay">
            {#if isCurrent}
              <span class="hs-eq" class:hs-eq--paused={!player.playing}>
                <i></i><i></i><i></i>
              </span>
            {:else}
              <Icon name="adwaita-play" />
            {/if}
          </span>
        </span>

        <span class="hs-track-row__text">
          <span class="hs-track-row__title">{item.title}</span>
          <span class="hs-track-row__artist">{item.artist ?? ''}</span>
        </span>

        <span class="hs-now-playing__queue-end">
          {#if rowPill !== null}
            <Pill tone={rowPill.tone} glyph={rowPill.glyph} label={rowPill.label} />
          {/if}
          <span class="hs-track-row__duration">{formatDuration(item.durationSecs)}</span>
        </span>
      </li>
      {#if player.radioWaiting && isCurrent}
        <li class="hs-track-row hs-track-row--queue">
          <span class="hs-track-row__lead">
            <Skeleton width="40px" height="40px" radius="art-small" />
          </span>
          <span class="hs-track-row__text">
            <Skeleton width="60%" height="12px" />
            <Skeleton width="35%" height="10px" />
          </span>
          <span class="hs-now-playing__queue-end">
            <Skeleton width="30px" height="10px" />
          </span>
          <span class="hs-visually-hidden" role="status">Loading the next song...</span>
        </li>
      {/if}
    {/each}
  </ul>
  {#if note !== null}
    <p class="hs-now-playing__queue-note">{note}</p>
  {/if}
</div>

<style>
  /* Layout glue only: the queue list starts on the panel's own edge so its
     artwork lines up with the Lyrics | Queue switch above it, and the row's
     covering play target needs its own box. */
  .hs-now-playing__panel .hs-track-list {
    margin: 0;
    padding: 0;
  }

  .hs-now-playing__panel .hs-track-row--queue {
    padding-left: 0;
  }

  /* The press target covers the whole row; the cells let the press through, so
     the text and the artwork do not swallow it (row-click). */
  .hs-track-row__open {
    position: absolute;
    inset: 0;
    z-index: 0;
    margin: 0;
    padding: 0;
    border: 0;
    background: none;
    cursor: pointer;
  }

  .hs-track-row__lead,
  .hs-track-row__text,
  .hs-now-playing__queue-end {
    pointer-events: none;
  }

  .hs-track-row__lead {
    position: relative;
  }

  /* The package hides every track row's duration on phones; the queue end cell
     keeps it so the prefetch pill stacks above it (p19). */
  @media (max-width: 720px) {
    .hs-now-playing__queue-end .hs-track-row__duration {
      display: block;
    }
  }
</style>
