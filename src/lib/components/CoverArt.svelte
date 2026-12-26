<!--
  An artwork image or its missing-art placeholder (f15b, f15c).

  The image is fetched by the browser itself, so it is a plain same-origin URL
  authenticated by the session cookie. It fills the box its caller gives it:
  a card's cover box, a track row's 40 px lead or a hero's art frame.

  The placeholder is not a fallback that appears after a failure, it is what the
  box shows until the image is there: a card grid renders its whole first page
  at once, and a hundred blank frames would flash into a hundred pictures one
  slow fetch at a time. The element observes its own visibility, asks the image
  gate for a slot when it comes into view, and shows the picture only once the
  bytes are there.

  A cover this session already loaded is drawn as soon as it is near the
  viewport, with no gate slot and no image request of its own: the browser holds
  the bytes, so a revisit paints the grid at once instead of revealing it one
  fetch at a time. Leaving the page cancels a picture that has not started, and
  a cover that failed - no image, a server refusal - keeps the placeholder for
  this element and is not asked for again while the gate remembers the failure.
-->
<script lang="ts">
  import type { IconName } from '@hearthsound/design/icons';

  import { coverArtUrl } from '#lib/player/stream';
  import Icon from '#lib/ui/Icon.svelte';
  import { imageLoader } from '#lib/ui/image-loader';

  /** Props of a cover image. */
  interface Props {
    /** The id to pass to `getCoverArt`, or `null` when there is none. */
    coverArt: string | null | undefined;
    /** The placeholder's entity icon. */
    icon?: IconName;
    /** The requested image size in pixels, as the server's image hint. */
    size?: number;
    /** The alternative text. */
    alt?: string;
    /** The class that sizes the image or the placeholder in its box. */
    class?: string;
    /** Whether the cover takes the head of the image queue. */
    priority?: boolean;
  }

  let {
    coverArt,
    icon = 'adwaita-album',
    size = 300,
    alt = '',
    class: extra = '',
    priority = false
  }: Props = $props();

  /** Where the box is: waiting for the image, showing it, or done trying. */
  type Phase = 'waiting' | 'shown' | 'failed';

  let phase = $state<Phase>('waiting');
  let placeholder = $state<HTMLElement | null>(null);
  // Not reactive: it is only read by the cleanup that gives the slot back, and a
  // reactive write inside the effect would re-run it.
  let pending: { cancel(): void } | null = null;

  const url = $derived(
    coverArt === null || coverArt === undefined || coverArt === ''
      ? null
      : coverArtUrl(coverArt, size)
  );

  /** Whether this session already loaded the image, so it needs no request of its own. */
  const known = $derived(url !== null && imageLoader.isLoaded(url));

  // A new cover id or size is a new image: the box starts waiting again, unless
  // this session already knows that cover fails.
  $effect(() => {
    const source = url;
    phase = source !== null && imageLoader.isFailed(source) ? 'failed' : 'waiting';
  });

  /** Gives up on a picture the browser could not paint. */
  function fail(): void {
    if (url !== null) {
      imageLoader.reportFailure(url);
    }
    phase = 'failed';
  }

  // The box asks for its image when it comes near the viewport, so a page of a
  // hundred cards never queues a hundred pictures the reader will not scroll to.
  $effect(() => {
    const target = placeholder;
    const source = url;
    if (!target || !source || phase !== 'waiting') {
      return;
    }

    /** Draws the picture: at once when this session already has it, else through the gate. */
    const reveal = (): void => {
      if (known) {
        phase = 'shown';
        return;
      }
      const load = imageLoader.load(source, { first: priority });
      pending = load;
      void load.done.then((ok) => (phase = ok ? 'shown' : 'failed'));
    };

    if (typeof IntersectionObserver === 'undefined') {
      reveal();
      return () => pending?.cancel();
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) {
          return;
        }
        observer.disconnect();
        reveal();
      },
      { rootMargin: '300px' }
    );
    observer.observe(target);
    return () => {
      observer.disconnect();
      pending?.cancel();
      pending = null;
    };
  });
</script>

{#if phase === 'shown'}
  <img class={extra} src={url ?? ''} {alt} decoding="async" onerror={fail} />
{:else}
  <span class="hs-art-placeholder {extra}" bind:this={placeholder}><Icon name={icon} /></span>
{/if}
