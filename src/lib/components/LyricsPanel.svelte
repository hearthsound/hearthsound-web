<!--
  The lyrics of the playing song (p20-r4 synced, p20b unsynced).

  Synced lines hold the line that plays at the panel's centre on desktops, and
  at the top on phones so it is read the moment the panel appears; the line is
  marked current for the reader and the assistive technology alike. The column
  slides by --hs-lyrics-offset on the design transition, so it glides between
  lines without a scrollbar; the reader can browse ahead by wheel or touch, and
  the next line change eases the column back to the playing line. Unsynced
  lyrics scroll by hand from the top, grouped by verse, and nothing is
  highlighted.

  The component owns the right column's scrolling panel, so the placement and
  the input handlers stay with the content they measure.
-->
<script lang="ts">
  import { currentLineIndex, versesOf } from '#lib/player/lyrics.svelte';
  import type { Lyrics } from '#lib/player/lyrics.svelte';

  /** Props of the lyrics panel. */
  interface Props {
    /** The song's lyrics. */
    lyrics: Lyrics;
    /** The playback position in milliseconds. */
    positionMs: number;
  }

  let { lyrics, positionMs }: Props = $props();

  let panel: HTMLDivElement | undefined = $state();
  let column: HTMLDivElement | undefined = $state();

  /** The media query that puts the playing line at the panel's top. */
  const PHONE_QUERY = '(max-width: 720px)';
  /** Approximate px of one wheel line, for line-mode wheel events. */
  const WHEEL_LINE_PX = 40;

  /** Offset in px that puts the current line at the anchor. */
  let followOffset = 0;
  /** The reader's offset in px from {@link followOffset}. */
  let browseDelta = 0;
  /** The lyrics object placed last, to tell a new song from a line change. */
  let placedLyrics: Lyrics | null = null;
  /** The last touch's clientY, or `null` when no touch is active. */
  let touchY: number | null = null;
  /** Whether the active touch gesture owns browsing, or `null` before it moves. */
  let touchOwned: boolean | null = null;

  const lineIndex = $derived(lyrics.synced ? currentLineIndex(lyrics, positionMs) : -1);
  const verses = $derived(lyrics.synced ? [] : versesOf(lyrics));

  /**
   * Finds the column offset that puts one line at the panel's anchor: the
   * panel's centre on desktops, the panel's top on phones (p20-r4).
   *
   * @param element The line or note to place.
   * @returns The translateY offset in px.
   */
  function anchorOffset(element: HTMLElement): number {
    if (column === undefined || panel === undefined) {
      return 0;
    }
    const top = column.offsetTop + element.offsetTop;
    if (window.matchMedia(PHONE_QUERY).matches) {
      return -top;
    }
    return panel.clientHeight / 2 - (top + element.offsetHeight / 2);
  }

  /**
   * The offsets the reader may browse between: the first line's offset is the
   * top bound and the source note's offset the bottom bound.
   *
   * @returns The lowest and highest allowed offsets in px.
   */
  function bounds(): { min: number; max: number } {
    if (column === undefined) {
      return { min: 0, max: 0 };
    }
    const first = column.querySelector<HTMLElement>('.hs-lyrics-line');
    const last = column.lastElementChild;
    if (first === null || !(last instanceof HTMLElement)) {
      return { min: 0, max: 0 };
    }
    const max = anchorOffset(first);
    const min = anchorOffset(last);
    return min > max ? { min: max, max } : { min, max };
  }

  /**
   * Writes one offset to the column, with or without the design transition.
   * Both writes happen together so the slide and the line fades start in the
   * same frame.
   *
   * @param offset The translateY offset in px.
   * @param animate Whether the offset transitions.
   */
  function apply(offset: number, animate: boolean): void {
    if (column === undefined) {
      return;
    }
    column.classList.toggle('hs-lyrics--instant', !animate);
    column.style.setProperty('--hs-lyrics-offset', `${offset}px`);
  }

  /**
   * Places the playing line at the anchor and ends any browsing.
   *
   * Unsynced lyrics scroll by hand and never move themselves.
   *
   * @param animate Whether the move transitions.
   */
  function follow(animate: boolean): void {
    if (panel === undefined || column === undefined || !lyrics.synced) {
      return;
    }
    const line = column.querySelector<HTMLElement>('.hs-lyrics-line[aria-current="true"]');
    followOffset = line === null ? 0 : anchorOffset(line);
    browseDelta = 0;
    apply(followOffset, animate);
  }

  /**
   * Moves the column by one input delta within its bounds, without transition.
   *
   * @param deltaPx The drag or wheel delta in px; positive moves ahead.
   * @returns Whether the offset changed; false at a bound, so the event chains.
   */
  function browseBy(deltaPx: number): boolean {
    const { min, max } = bounds();
    const current = followOffset + browseDelta;
    const next = Math.min(max, Math.max(min, current - deltaPx));
    if (next === current) {
      return false;
    }
    browseDelta = next - followOffset;
    apply(next, false);
    return true;
  }

  // A new song (and the first mount) places the playing line at once; every
  // later line change animates and ends any browsing. It must not read
  // positionMs, only the line it selects.
  $effect(() => {
    void lineIndex;
    const fresh = placedLyrics !== lyrics;
    placedLyrics = lyrics;
    follow(!fresh);
  });

  // Web fonts and viewport changes move lines; a resize must snap, not animate.
  $effect(() => {
    if (panel === undefined) {
      return;
    }
    const observer = new ResizeObserver(() => follow(false));
    observer.observe(panel);
    if (column !== undefined) {
      observer.observe(column);
    }
    return () => observer.disconnect();
  });

  // Wheel and touch browsing use native non-passive listeners so the panel can
  // own the gesture while it has room to move and chain it at a bound.
  $effect(() => {
    if (panel === undefined) {
      return;
    }
    const target = panel;

    /**
     * Converts a wheel event's vertical delta to px.
     *
     * @param event The wheel event.
     * @returns The delta in px.
     */
    function wheelPx(event: WheelEvent): number {
      if (event.deltaMode === 1) {
        return event.deltaY * WHEEL_LINE_PX;
      }
      if (event.deltaMode === 2) {
        return event.deltaY * target.clientHeight;
      }
      return event.deltaY;
    }

    /**
     * Browses by a wheel event, preventing the page from scrolling when the
     * column moved.
     *
     * @param event The wheel event.
     */
    function onWheel(event: WheelEvent): void {
      if (!lyrics.synced || column === undefined) {
        return;
      }
      if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
        return;
      }
      if (browseBy(wheelPx(event))) {
        event.preventDefault();
      }
    }

    /**
     * Starts a single-finger touch gesture.
     *
     * @param event The touch event.
     */
    function onTouchStart(event: TouchEvent): void {
      if (!lyrics.synced || column === undefined) {
        return;
      }
      const touch = event.touches.item(0);
      if (event.touches.length !== 1 || touch === null) {
        touchY = null;
        touchOwned = null;
        return;
      }
      touchY = touch.clientY;
      touchOwned = null;
    }

    /**
     * Drags the column with a single finger; a gesture that starts at a bound
     * belongs to the page for its whole length.
     *
     * @param event The touch event.
     */
    function onTouchMove(event: TouchEvent): void {
      if (!lyrics.synced || column === undefined || touchY === null) {
        return;
      }
      const touch = event.touches.item(0);
      if (event.touches.length !== 1 || touch === null) {
        return;
      }
      const dy = touchY - touch.clientY;
      touchY = touch.clientY;
      if (touchOwned === null) {
        touchOwned = browseBy(dy);
      } else if (touchOwned) {
        browseBy(dy);
      }
      if (touchOwned) {
        event.preventDefault();
      }
    }

    /** Ends the active touch gesture. */
    function onTouchEnd(): void {
      touchY = null;
      touchOwned = null;
    }

    const options = { passive: false };
    target.addEventListener('wheel', onWheel, options);
    target.addEventListener('touchstart', onTouchStart, options);
    target.addEventListener('touchmove', onTouchMove, options);
    target.addEventListener('touchend', onTouchEnd, options);
    target.addEventListener('touchcancel', onTouchEnd, options);
    return () => {
      target.removeEventListener('wheel', onWheel);
      target.removeEventListener('touchstart', onTouchStart);
      target.removeEventListener('touchmove', onTouchMove);
      target.removeEventListener('touchend', onTouchEnd);
      target.removeEventListener('touchcancel', onTouchEnd);
    };
  });
</script>

<div class="hs-now-playing__panel" bind:this={panel}>
  {#if lyrics.synced}
    <div class="hs-lyrics" bind:this={column}>
      {#each lyrics.lines as line, index (index)}
        <p class="hs-lyrics-line" aria-current={index === lineIndex ? 'true' : undefined}>
          {line.text}
        </p>
      {/each}
      <p class="hs-lyrics-note hs-lyrics-note--source">Lyrics from {lyrics.source}</p>
    </div>
  {:else}
    <div class="hs-lyrics hs-lyrics--unsynced">
      <p class="hs-lyrics-note">Not synced to the music</p>
      {#each verses as verse, index (index)}
        <p class="hs-lyrics-line">{verse.join('\n')}</p>
      {/each}
      <p class="hs-lyrics-note hs-lyrics-note--source">Lyrics from {lyrics.source}</p>
    </div>
  {/if}
</div>

<style>
  /* Unsynced verses are one paragraph with hard line breaks, as the source
     writes them; the package sets the type only (p20b). */
  .hs-lyrics--unsynced .hs-lyrics-line {
    white-space: pre-line;
  }
</style>
