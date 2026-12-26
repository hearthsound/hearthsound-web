/**
 * Tests for the queue panel: the pinned Autoplay bar, visible and hidden radio
 * items, the station heading, the four queue notes and the waiting row.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { player } from '#lib/player/player.svelte';
import type { QueueItem } from '#lib/player/queue.svelte';

import QueuePanel from './QueuePanel.svelte';

/** Builds a queue item. */
function item(id: string, overrides: Partial<QueueItem> = {}): QueueItem {
  return { id, title: id, ...overrides };
}

/** Resets the singleton player's queue and radio state. */
function reset(): void {
  player.queue.setShuffle(false);
  player.queue.restore([], -1, null);
  player.radio = null;
  player.radioBusy = false;
  player.radioWaiting = false;
  player.radioStarting = null;
  player.autoplay = false;
  player.repeat = 'off';
  player.playing = false;
}

afterEach(() => {
  cleanup();
  reset();
  vi.restoreAllMocks();
});

describe('the queue panel', () => {
  it('shows the pinned Autoplay bar only when no station plays or Autoplay continues a queue', async () => {
    player.queue.restore([item('a'), item('b')], 0, null);
    const rendered = render(QueuePanel);

    const panel = rendered.container.querySelector('.hs-now-playing__panel');
    expect(panel?.firstElementChild?.classList.contains('hs-now-playing__queue-bar')).toBe(true);
    const toggle = screen.getByRole('switch', { name: 'Autoplay' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    const describedBy = toggle.getAttribute('aria-describedby');
    expect(describedBy).not.toBeNull();
    expect(document.getElementById(describedBy ?? '')?.textContent).toContain(
      'When the queue ends, keep playing songs like the ones you played.'
    );
    expect(screen.queryByRole('button', { name: 'Stop Radio' })).toBeNull();

    player.radio = {
      id: 'rs_q',
      kind: 'queue',
      title: 'Autoplay',
      exhausted: false
    };
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Autoplay' })).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Stop Radio' })).toBeNull();

    for (const kind of ['artist', 'genre', 'track', 'album', 'playlist'] as const) {
      player.radio = {
        id: `rs_${kind}`,
        kind,
        title: `${kind} Radio`,
        ...(kind === 'genre' ? { genre: 'rock' } : { seedId: 'al_1' }),
        exhausted: false
      };
      await waitFor(() => expect(screen.queryByRole('switch', { name: 'Autoplay' })).toBeNull());
      expect(document.querySelector('.hs-now-playing__queue-bar')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Stop Radio' })).toBeNull();
    }
  });

  it('starts a row with player.jump', async () => {
    player.queue.restore([item('a'), item('b')], 0, null);
    const jump = vi.spyOn(player, 'jump').mockImplementation(() => {});
    render(QueuePanel);

    const rows = document.querySelectorAll('.hs-track-row__open');
    await fireEvent.click(rows[1]);

    expect(jump).toHaveBeenCalledWith(1);
  });

  it('hides future radio items and keeps revealed ones visible after going back', async () => {
    player.queue.restore(
      [
        item('r1', { radio: true, revealed: true }),
        item('r2', { radio: true, revealed: true }),
        item('r3', { radio: true }),
        item('r4', { radio: true })
      ],
      1,
      null
    );
    player.radio = {
      id: 'rs_1',
      kind: 'artist',
      title: 'Artist Radio',
      seedId: 'ar_1',
      exhausted: false
    };
    render(QueuePanel);

    expect(screen.getByText('r1')).toBeTruthy();
    expect(screen.getByText('r2')).toBeTruthy();
    expect(screen.queryByText('r3')).toBeNull();
    expect(screen.queryByText('r4')).toBeNull();

    player.queue.jump(0);
    await waitFor(() => expect(screen.queryByText('r2')).not.toBeNull());
    expect(screen.getByText('r1')).toBeTruthy();
    expect(screen.queryByText('r3')).toBeNull();
  });

  it('shows the station heading and each queue note under its condition', async () => {
    player.queue.restore([item('r1', { radio: true })], 0, null);
    player.radio = {
      id: 'rs_1',
      kind: 'artist',
      title: 'Artist Radio',
      seedId: 'ar_1',
      exhausted: false
    };
    render(QueuePanel);

    const heading = document.querySelector('.hs-now-playing__queue-heading h3');
    expect(heading?.textContent).toContain('Artist Radio');
    expect(heading?.querySelector('.hs-icon')).not.toBeNull();
    expect(document.querySelector('.hs-now-playing__queue-note')?.textContent).toBe(
      'Songs from this station appear here as they play.'
    );

    player.radio = { ...player.radio, exhausted: true };
    await waitFor(() =>
      expect(document.querySelector('.hs-now-playing__queue-note')?.textContent).toBe(
        'This station has no more songs.'
      )
    );

    player.queue.restore([item('a'), item('q1', { radio: true })], 0, null);
    player.radio = { id: 'rs_q', kind: 'queue', title: 'Autoplay', exhausted: false };
    await waitFor(() =>
      expect(document.querySelector('.hs-now-playing__queue-note')?.textContent).toBe(
        'Autoplay will keep playing similar songs after this.'
      )
    );

    player.radio = null;
    player.queue.restore([item('a')], 0, null);
    player.autoplay = true;
    player.repeat = 'all';
    await waitFor(() =>
      expect(document.querySelector('.hs-now-playing__queue-note')?.textContent).toBe(
        'Autoplay starts when Repeat is off.'
      )
    );
  });

  it('shows one waiting skeleton row with the hidden status after the current row', async () => {
    player.queue.restore(
      [item('r1', { radio: true }), item('r2', { radio: true, revealed: true })],
      0,
      null
    );
    player.radio = {
      id: 'rs_1',
      kind: 'artist',
      title: 'Artist Radio',
      seedId: 'ar_1',
      exhausted: false
    };
    player.radioWaiting = true;
    const rendered = render(QueuePanel);

    await waitFor(() => expect(screen.getByText('Loading the next song...')).toBeTruthy());
    const rows = rendered.container.querySelectorAll('.hs-track-row--queue');
    expect(rows).toHaveLength(3);
    expect(rows[1].querySelector('.hs-skeleton')).not.toBeNull();
    expect(rows[1].querySelector('.hs-pill')).toBeNull();
  });
});
