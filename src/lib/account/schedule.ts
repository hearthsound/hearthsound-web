/**
 * Presentation helpers for a connected service's playlist update schedule.
 *
 * The server speaks a frequency name and an `HH:MM` server-local time; the
 * page renders labelled choices for the frequencies the plugin allows and
 * hour and minute pickers. These pure helpers build those choices and split or
 * join the server's time string so the component stays a thin view.
 */
import type { SelectOption } from '#lib/ui/Select.svelte';

/** One frequency the server offers for generated-playlist refreshes. */
export type ScheduleFrequency = 'hourly' | 'daily' | 'weekly' | 'monthly' | 'yearly';

/** Readable labels for every frequency, in canonical order. */
export const FREQUENCY_LABELS: Readonly<Record<ScheduleFrequency, string>> = {
  hourly: 'Hourly',
  daily: 'Daily',
  weekly: 'Weekly (Mondays)',
  monthly: 'Monthly (on the 1st)',
  yearly: 'Yearly (January 1)'
};

/**
 * Builds the 24 hour choices of a time picker.
 *
 * @returns The options `00` to `23`, labelled `12 AM` to `11 PM`.
 */
export function hourOptions(): SelectOption[] {
  return Array.from({ length: 24 }, (_, hour) => {
    const value = String(hour).padStart(2, '0');
    const display = hour === 0 ? 12 : hour > 12 ? hour - 12 : hour;
    const suffix = hour < 12 ? 'AM' : 'PM';
    return { value, label: `${display} ${suffix}` };
  });
}

/**
 * Builds the 60 minute choices of a time picker.
 *
 * @returns The options `00` to `59`.
 */
export function minuteOptions(): SelectOption[] {
  return Array.from({ length: 60 }, (_, minute) => {
    const value = String(minute).padStart(2, '0');
    return { value, label: value };
  });
}

/**
 * Splits a server `HH:MM` time into picker values.
 *
 * @param time The server-local time, or `null` when none is chosen yet.
 * @returns The hour and minute strings, defaulting to `04` and `00`.
 */
export function splitTime(time: string | null): { hour: string; minute: string } {
  if (time === null) {
    return { hour: '04', minute: '00' };
  }
  const [hour, minute] = time.split(':');
  return { hour: hour ?? '04', minute: minute ?? '00' };
}

/**
 * Joins picker values into the server's `HH:MM` time.
 *
 * @param hour The two-digit hour.
 * @param minute The two-digit minute.
 * @returns The `HH:MM` time string.
 */
export function joinTime(hour: string, minute: string): string {
  return `${hour}:${minute}`;
}
