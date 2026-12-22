/**
 * The playlist schedule row: it lists only the plugin's allowed frequencies,
 * shows the pickers the plugin's precision calls for, notes the random minute
 * and the server time zone, and saves the choice through the schedule route.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { nativeClient } from '#lib/api/native';

import PlaylistScheduleRow from './PlaylistScheduleRow.svelte';
import type { ProviderLink } from './services';

/** One linked service with the given schedule. */
function service(overrides: Partial<ProviderLink> = {}): ProviderLink {
  return {
    slug: 'listenbrainz',
    displayName: 'ListenBrainz',
    pluginId: 'app.hearthsound.listenbrainz',
    layers: ['scrobble', 'discovery'],
    linkMethod: 'config',
    linked: true,
    pendingScrobbles: 0,
    failedScrobbles: 0,
    playlistSchedule: {
      frequency: 'daily',
      time: '04:00',
      allowedFrequencies: ['daily', 'weekly'],
      timePrecision: 'hour'
    },
    ...overrides
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the playlist schedule row', () => {
  it("offers only the plugin's allowed frequencies and starts with Save disabled", async () => {
    render(PlaylistScheduleRow, { props: { service: service(), onsaved: vi.fn() } });

    expect(screen.getByText('Playlist updates')).toBeTruthy();
    const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    await fireEvent.click(screen.getByRole('button', { name: /^Frequency/ }));
    expect(screen.getByRole('option', { name: 'Daily' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Weekly (Mondays)' })).toBeTruthy();
    expect(screen.queryByRole('option', { name: 'Hourly' })).toBeNull();
  });

  it('hides the time picker and time zone note for Hourly', async () => {
    render(PlaylistScheduleRow, {
      props: {
        service: service({
          playlistSchedule: {
            frequency: 'hourly',
            time: null,
            allowedFrequencies: ['hourly', 'daily'],
            timePrecision: 'hour'
          }
        }),
        onsaved: vi.fn()
      }
    });

    expect(screen.queryByRole('button', { name: /^Hour/ })).toBeNull();
    expect(screen.queryByText("Times are in the server's time zone.")).toBeNull();
    expect(screen.queryByText('Runs at a random minute within this hour.')).toBeNull();

    await fireEvent.click(screen.getByRole('button', { name: /^Frequency/ }));
    await fireEvent.click(screen.getByRole('option', { name: 'Daily' }));
    expect(screen.getByRole('button', { name: /^Hour/ })).toBeTruthy();
    expect(screen.getByText("Times are in the server's time zone.")).toBeTruthy();
  });

  it('shows the random-minute note and no Minute picker for hour precision', () => {
    render(PlaylistScheduleRow, { props: { service: service(), onsaved: vi.fn() } });

    expect(screen.getByRole('button', { name: /^Hour/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Minute/ })).toBeNull();
    expect(screen.getByText('Runs at a random minute within this hour.')).toBeTruthy();
    expect(screen.getByText("Times are in the server's time zone.")).toBeTruthy();
  });

  it('shows a Minute picker for minute precision', () => {
    render(PlaylistScheduleRow, {
      props: {
        service: service({
          playlistSchedule: {
            frequency: 'daily',
            time: '07:30',
            allowedFrequencies: ['daily', 'weekly'],
            timePrecision: 'minute'
          }
        }),
        onsaved: vi.fn()
      }
    });

    const minute = screen.getByRole('button', { name: /^Minute/ });
    expect(minute.textContent).toContain('30');
    expect(screen.queryByText('Runs at a random minute within this hour.')).toBeNull();
    expect(screen.getByText("Times are in the server's time zone.")).toBeTruthy();
  });

  it('saves the chosen frequency and hour and hands back the answered link', async () => {
    const answered = service({
      playlistSchedule: {
        frequency: 'weekly',
        time: '07:00',
        allowedFrequencies: ['daily', 'weekly'],
        timePrecision: 'hour'
      }
    });
    const put = vi.spyOn(nativeClient, 'PUT').mockResolvedValue({ data: answered } as never);
    const onsaved = vi.fn();
    render(PlaylistScheduleRow, { props: { service: service(), onsaved } });

    await fireEvent.click(screen.getByRole('button', { name: /^Frequency/ }));
    await fireEvent.click(screen.getByRole('option', { name: 'Weekly (Mondays)' }));
    await fireEvent.click(screen.getByRole('button', { name: /^Hour/ }));
    await fireEvent.click(screen.getByRole('option', { name: '7 AM' }));

    const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    await fireEvent.click(save);

    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(put).toHaveBeenCalledWith('/api/v1/me/providers/{slug}/playlist-schedule', {
      params: { path: { slug: 'listenbrainz' } },
      body: { frequency: 'weekly', time: '07:00' }
    });
    await waitFor(() => expect(onsaved).toHaveBeenCalledWith(answered));
  });
});
