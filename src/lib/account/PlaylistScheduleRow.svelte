<!--
  One service's playlist update schedule (the account area).

  A linked service whose plugin declares generated playlists has its refresh
  schedule set here: a frequency choice listing only the plugin's allowed
  frequencies, an hour picker when the frequency is not Hourly, and a minute
  picker only for a minute-precision plugin. An hour-precision plugin notes that
  the server draws a random minute within the chosen hour, and both pickers note
  that times are in the server's time zone. Save is enabled by an edit and calls
  the playlist-schedule route; a refused save shows the server's sentence.

  Usage: `<PlaylistScheduleRow {service} onsaved={replace} />`
-->
<script lang="ts">
  import Banner from '#lib/ui/Banner.svelte';
  import Button from '#lib/ui/Button.svelte';
  import FormField from '#lib/ui/FormField.svelte';
  import Select from '#lib/ui/Select.svelte';
  import type { SelectOption } from '#lib/ui/Select.svelte';

  import {
    FREQUENCY_LABELS,
    hourOptions,
    joinTime,
    minuteOptions,
    splitTime,
    type ScheduleFrequency
  } from './schedule';
  import { savePlaylistSchedule, type PlaylistSchedule, type ProviderLink } from './services';

  /** Props of the playlist schedule row. */
  interface Props {
    /** The linked service whose schedule the row edits. */
    service: ProviderLink;
    /** Receives the service the server answered after a save. */
    onsaved: (link: ProviderLink) => void;
  }

  let { service, onsaved }: Props = $props();

  const hours = hourOptions();
  const minutes = minuteOptions();

  const schedule = $derived(service.playlistSchedule as PlaylistSchedule);
  const frequencyOptions = $derived<SelectOption[]>(
    schedule.allowedFrequencies.map((value) => ({ value, label: FREQUENCY_LABELS[value] }))
  );

  /** The values the pickers edit: the server's choice until the reader edits. */
  interface Draft {
    frequency: ScheduleFrequency;
    hour: string;
    minute: string;
  }

  let draft = $state<Draft | null>(null);
  let saving = $state(false);
  let error = $state<string | null>(null);

  const stored = $derived.by<Draft>(() => {
    const parts = splitTime(schedule.time ?? null);
    return {
      frequency: schedule.frequency,
      hour: parts.hour,
      minute: schedule.timePrecision === 'minute' ? parts.minute : '00'
    };
  });
  const current = $derived(draft ?? stored);

  const hourly = $derived(current.frequency === 'hourly');
  const minutePrecision = $derived(schedule.timePrecision === 'minute');

  /**
   * Builds the time the draft sends to the server.
   *
   * @returns `null` for hourly, a whole hour for hour precision, or the exact
   *   hour and minute otherwise.
   */
  function chosenTime(): string | null {
    if (hourly) {
      return null;
    }
    return minutePrecision ? joinTime(current.hour, current.minute) : joinTime(current.hour, '00');
  }

  const dirty = $derived(
    current.frequency !== stored.frequency || (!hourly && chosenTime() !== (schedule.time ?? null))
  );

  /**
   * Stores a frequency the reader picked in the draft.
   *
   * @param value The chosen option's value.
   */
  function chooseFrequency(value: string): void {
    draft = { ...current, frequency: value as ScheduleFrequency };
  }

  /**
   * Stores an hour the reader picked in the draft.
   *
   * @param value The chosen option's value.
   */
  function chooseHour(value: string): void {
    draft = { ...current, hour: value };
  }

  /**
   * Stores a minute the reader picked in the draft.
   *
   * @param value The chosen option's value.
   */
  function chooseMinute(value: string): void {
    draft = { ...current, minute: value };
  }

  /** Stores the drafted frequency and time. */
  async function save(): Promise<void> {
    saving = true;
    error = null;
    const result = await savePlaylistSchedule(service.slug, current.frequency, chosenTime());
    saving = false;
    if (!result.ok) {
      error = result.message;
      return;
    }
    draft = null;
    onsaved(result.value);
  }
</script>

<div class="hs-setting-row schedule-row">
  <div class="schedule">
    <span class="hs-setting-row__text">
      <span class="title">Playlist updates</span>
    </span>
    <div class="fields">
      <FormField label="Frequency" for={`playlist-schedule-${service.slug}-frequency`}>
        <Select
          id={`playlist-schedule-${service.slug}-frequency`}
          label="Frequency"
          options={frequencyOptions}
          value={current.frequency}
          disabled={saving}
          onchange={chooseFrequency}
        />
      </FormField>
      {#if !hourly}
        <FormField
          label="Hour"
          for={`playlist-schedule-${service.slug}-hour`}
          hint={minutePrecision ? undefined : 'Runs at a random minute within this hour.'}
        >
          <Select
            id={`playlist-schedule-${service.slug}-hour`}
            label="Hour"
            options={hours}
            value={current.hour}
            disabled={saving}
            onchange={chooseHour}
          />
        </FormField>
        {#if minutePrecision}
          <FormField label="Minute" for={`playlist-schedule-${service.slug}-minute`}>
            <Select
              id={`playlist-schedule-${service.slug}-minute`}
              label="Minute"
              options={minutes}
              value={current.minute}
              disabled={saving}
              onchange={chooseMinute}
            />
          </FormField>
        {/if}
        <span class="hs-setting-row__subtitle">Times are in the server's time zone.</span>
      {/if}
      {#if error !== null}
        <Banner level="error" text={error} />
      {/if}
      <div class="save">
        <Button
          variant="suggested"
          busy={saving}
          disabled={!dirty || saving}
          onclick={() => void save()}
        >
          Save
        </Button>
      </div>
    </div>
  </div>
</div>

<style>
  /* Layout glue only: the row holds the heading and its stacked fields. */
  .schedule {
    display: flex;
    flex-direction: column;
    gap: var(--hs-space-4);
    width: 100%;
  }

  .title {
    font-weight: 600;
  }

  .fields {
    display: flex;
    flex-direction: column;
    gap: var(--hs-space-4);
  }

  .save {
    display: flex;
    justify-content: flex-end;
  }
</style>
