<!--
  The list prewarming preference of the signed-in account.

  One switch row: whether every song a list shows is prepared for a quick
  start, not only the song the pointer or the keyboard focus reaches. It is off
  by default, because each prepared song spends one of the server's hourly
  searches on the quick-start source. The choice saves the moment it changes,
  like every other setting row; a refused save puts the switch back and says
  why under it, and a saved one takes effect at once.

  Usage: `<PrewarmLists />`
-->
<script lang="ts">
  import { onMount } from 'svelte';

  import { readPrewarmLists, writePrewarmLists } from '#lib/account/playback';
  import { prewarmer } from '#lib/player/prewarm';
  import Switch from '#lib/ui/Switch.svelte';

  let on = $state(false);
  let loading = $state(true);
  let busy = $state(false);
  /** The problem a refused save answered with, shown under the row. */
  let failure = $state<string | null>(null);

  onMount(() => {
    void load();
  });

  /** Reads the stored choice. */
  async function load(): Promise<void> {
    const result = await readPrewarmLists();
    loading = false;
    on = result.ok ? result.value : prewarmer.lists;
  }

  /**
   * Stores the choice the reader made.
   *
   * @param value Whether list prewarming is on.
   */
  async function choose(value: boolean): Promise<void> {
    const previous = on;
    on = value;
    failure = null;
    busy = true;
    try {
      const result = await writePrewarmLists(value);
      if (result.ok) {
        prewarmer.setLists(value);
      } else {
        on = previous;
        failure = result.message;
      }
    } finally {
      busy = false;
    }
  }
</script>

<section class="account-group" aria-label="Playback">
  <h2 class="hs-title-4">Playback</h2>
  <div class="hs-settings-group group">
    <div class="hs-setting-row hs-setting-row--two-line">
      <span class="hs-setting-row__text">
        <span class="title">Prepare every song in a list</span>
        <span class="hs-setting-row__subtitle">
          Songs the server has to fetch start fastest when they were prepared. The song you point at
          is always prepared; this also prepares the first songs of every list you open, which uses
          more of the server's hourly searches.
        </span>
        {#if failure !== null}
          <span class="hs-setting-row__subtitle failure" role="alert">{failure}</span>
        {/if}
      </span>
      <span class="control">
        <Switch
          label="Prepare every song in a list"
          checked={on}
          disabled={loading || busy}
          onchange={(checked) => void choose(checked)}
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
