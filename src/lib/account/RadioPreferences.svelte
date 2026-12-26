<!--
  The radio preferences of the signed-in account.

  Two setting rows: Autoplay, which keeps playing similar songs when a queue
  ends, and Artist Spacing, how many songs play on a station before the same
  artist comes back. Both save the moment they change, optimistically; a
  refused save puts the previous value back and says why under the row.
-->
<script lang="ts">
  import { onMount } from 'svelte';

  import {
    readArtistSpacing,
    readAutoplay,
    writeArtistSpacing,
    writeAutoplay
  } from '#lib/account/playback';
  import { player } from '#lib/player/player.svelte';
  import Select from '#lib/ui/Select.svelte';
  import type { SelectOption } from '#lib/ui/Select.svelte';
  import Switch from '#lib/ui/Switch.svelte';

  const spacingOptions: SelectOption[] = Array.from({ length: 10 }, (_, index) => {
    const count = index + 1;
    return { value: String(count), label: count === 1 ? '1 song' : `${count} songs` };
  });

  let autoplay = $state(false);
  let autoplayLoading = $state(true);
  let autoplayBusy = $state(false);
  /** The problem a refused Autoplay save answered with. */
  let autoplayFailure = $state<string | null>(null);

  let spacing = $state('4');
  let spacingLoading = $state(true);
  let spacingBusy = $state(false);
  /** The problem a refused spacing save answered with. */
  let spacingFailure = $state<string | null>(null);

  onMount(() => {
    void load();
  });

  /** Reads both stored radio preferences. */
  async function load(): Promise<void> {
    const [autoplayResult, spacingResult] = await Promise.all([
      readAutoplay(),
      readArtistSpacing()
    ]);
    autoplayLoading = false;
    spacingLoading = false;
    autoplay = autoplayResult.ok ? autoplayResult.value : player.autoplay;
    spacing = spacingResult.ok ? String(spacingResult.value) : '4';
  }

  /**
   * Saves the Autoplay choice the listener made.
   *
   * @param value Whether Autoplay is on.
   */
  async function chooseAutoplay(value: boolean): Promise<void> {
    const previous = autoplay;
    autoplay = value;
    autoplayFailure = null;
    autoplayBusy = true;
    try {
      const result = await writeAutoplay(value);
      if (result.ok) {
        player.applyAutoplay(value);
        if (!value && player.radio?.kind === 'queue') {
          player.stopRadio();
        }
      } else {
        autoplay = previous;
        autoplayFailure = result.message;
      }
    } finally {
      autoplayBusy = false;
    }
  }

  /**
   * Saves the artist spacing the listener chose.
   *
   * @param value The chosen spacing as a number string.
   */
  async function chooseSpacing(value: string): Promise<void> {
    const previous = spacing;
    spacing = value;
    spacingFailure = null;
    spacingBusy = true;
    try {
      const result = await writeArtistSpacing(Number(value));
      if (!result.ok) {
        spacing = previous;
        spacingFailure = result.message;
      }
    } finally {
      spacingBusy = false;
    }
  }
</script>

<section class="account-group" aria-label="Radio">
  <h2 class="hs-title-4">Radio</h2>
  <div class="hs-settings-group group">
    <div class="hs-setting-row hs-setting-row--two-line">
      <span class="hs-setting-row__text">
        <span class="title">Autoplay</span>
        <span class="hs-setting-row__subtitle">
          When the queue ends, keep playing songs like the ones you played.
        </span>
        {#if autoplayFailure !== null}
          <span class="hs-setting-row__subtitle failure" role="alert">{autoplayFailure}</span>
        {/if}
      </span>
      <span class="control">
        <Switch
          label="Autoplay"
          checked={autoplay}
          disabled={autoplayLoading || autoplayBusy}
          onchange={(checked) => void chooseAutoplay(checked)}
        />
      </span>
    </div>
    <div class="hs-setting-row hs-setting-row--two-line">
      <span class="hs-setting-row__text">
        <span class="title">Artist Spacing</span>
        <span class="hs-setting-row__subtitle">
          How many songs play on a station before the same artist comes back.
        </span>
        {#if spacingFailure !== null}
          <span class="hs-setting-row__subtitle failure" role="alert">{spacingFailure}</span>
        {/if}
      </span>
      <span class="control">
        <Select
          label="Artist Spacing"
          value={spacing}
          options={spacingOptions}
          disabled={spacingLoading || spacingBusy}
          onchange={(value) => void chooseSpacing(value)}
        />
      </span>
    </div>
  </div>
</section>

<style>
  .title {
    font-weight: 600;
  }

  .failure {
    color: var(--hs-error);
  }

  /* Layout glue only: the row title names the switch, so the label Switch
     renders is kept for assistive technology but not drawn. */
  .control :global(div.hs-choice) {
    min-height: 0;
    padding: 0;
    gap: 0;
  }

  .control :global(div.hs-choice > span) {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
</style>
