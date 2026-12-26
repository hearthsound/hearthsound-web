/**
 * Tests for the station card: its names and cover mosaic, the starting busy
 * state and the active-station play/pause toggle.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

const startStation = vi.hoisted(() => vi.fn(() => Promise.resolve()));

vi.mock('#lib/radio/start', () => ({ startStation }));

import { player } from '#lib/player/player.svelte';
import type { RadioStationView } from '#lib/radio/api';

import StationCard from './StationCard.svelte';

/** One artist station. */
const ARTIST_STATION: RadioStationView = {
  kind: 'artist',
  id: 'ar_1',
  genre: null,
  title: 'Artist Radio',
  subtitle: 'A, B and more',
  covers: ['al_1', 'al_2']
};

/** One genre station. */
const GENRE_STATION: RadioStationView = {
  kind: 'genre',
  id: null,
  genre: 'rock',
  title: 'Rock Radio',
  subtitle: 'Based on your listening',
  covers: ['al_3']
};

afterEach(() => {
  cleanup();
  player.radio = null;
  player.radioStarting = null;
  player.playing = false;
  startStation.mockClear();
  vi.restoreAllMocks();
});

describe('a station card', () => {
  it('names the station and draws its mosaic, badge and subtitle', () => {
    const { container } = render(StationCard, { props: { station: ARTIST_STATION } });

    const button = screen.getByRole('button', { name: 'Start Artist Radio' });
    expect(button.classList.contains('hs-card__link')).toBe(true);
    expect(screen.getByText('Artist Radio')).toBeTruthy();
    expect(screen.getByText('A, B and more')).toBeTruthy();
    expect(container.querySelector('.hs-card__badge svg')).not.toBeNull();
    const covers = [...container.querySelectorAll('.hs-mosaic img')].map((image) =>
      image.getAttribute('src')
    );
    expect(covers).toEqual(['/api/v1/images/al_1?size=300', '/api/v1/images/al_2?size=300']);
  });

  it('shows a busy spinner while its station starts', async () => {
    player.radioStarting = 'artist:ar_1';
    const { container } = render(StationCard, { props: { station: ARTIST_STATION } });

    const root = container.querySelector('.hs-card--station');
    await waitFor(() => expect(root?.getAttribute('aria-busy')).toBe('true'));
    expect(container.querySelector('.hs-card__play .hs-spinner')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Start Artist Radio' })).toBeTruthy();
  });

  it('toggles playback while the station is active and starts it otherwise', async () => {
    player.radio = {
      id: 'rs_1',
      kind: 'artist',
      title: 'Artist Radio',
      seedId: 'ar_1',
      exhausted: false
    };
    player.playing = true;
    const toggle = vi.spyOn(player, 'toggle').mockImplementation(() => {});
    const rendered = render(StationCard, { props: { station: ARTIST_STATION } });

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Pause Artist Radio' })).toBeTruthy()
    );
    expect(
      rendered.container.querySelector('.hs-card--station')?.classList.contains('hs-card--playing')
    ).toBe(true);
    expect(rendered.container.querySelector('.hs-card__play use')?.getAttribute('href')).toContain(
      'adwaita-pause'
    );

    await fireEvent.click(screen.getByRole('button', { name: 'Pause Artist Radio' }));
    expect(toggle).toHaveBeenCalledOnce();
    expect(startStation).not.toHaveBeenCalled();

    player.playing = false;
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Play Artist Radio' })).toBeTruthy()
    );

    player.radio = null;
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Start Artist Radio' })).toBeTruthy()
    );
    await fireEvent.click(screen.getByRole('button', { name: 'Start Artist Radio' }));

    expect(startStation).toHaveBeenCalledWith({ kind: 'artist', id: 'ar_1' });
  });

  it('matches a genre station by its genre', async () => {
    player.radio = {
      id: 'rs_2',
      kind: 'genre',
      title: 'Rock Radio',
      genre: 'rock',
      exhausted: false
    };
    render(StationCard, { props: { station: GENRE_STATION } });

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Play Rock Radio' })).toBeTruthy()
    );
  });
});
