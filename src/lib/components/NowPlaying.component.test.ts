/**
 * Tests for the now-playing view's lyrics loading and refetch states: the
 * switch and spinner while lyrics are pending, the queue when a song has none,
 * and keeping the shown lyrics while a same-song refetch runs.
 */
import { cleanup, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const lyricsCache = vi.hoisted(() => ({
  loadLyrics: vi.fn(),
  forgetLyrics: vi.fn(),
  preloadLyrics: vi.fn()
}));
const startStation = vi.hoisted(() => vi.fn(() => Promise.resolve()));

vi.mock('#lib/player/lyrics-cache', () => lyricsCache);
vi.mock('#lib/radio/start', () => ({ startStation }));

import { player } from '#lib/player/player.svelte';
import type { Lyrics } from '#lib/player/lyrics.svelte';
import { events } from '#lib/stores/events.svelte';
import { upgradedEvent } from '#lib/testing/event-stream';
import { libraryApi } from '#lib/subsonic/library';

import NowPlaying from './NowPlaying.svelte';

const LYRICS: Lyrics = {
  synced: false,
  source: 'Fixture',
  lines: [{ text: 'a line', atMs: null, verseBreak: true }]
};

beforeEach(() => {
  vi.spyOn(libraryApi, 'song').mockResolvedValue(null);
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {}
    })
  });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      /** Accepts an element without observing layout. */
      observe(): void {}
      /** Stops observing. */
      disconnect(): void {}
    }
  );
  Element.prototype.scrollIntoView = vi.fn();
  player.queue.restore([{ id: 'tr_1', title: 'Song One', artist: 'Artist' }], 0, null);
  player.radio = null;
  player.radioWaiting = false;
  lyricsCache.loadLyrics.mockReset();
  lyricsCache.forgetLyrics.mockReset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  player.queue.restore([], -1, null);
  player.radio = null;
});

describe('the now-playing lyrics panel', () => {
  it('shows the switch and lyric spinner while lyrics load, then the queue when there are none', async () => {
    const pending = Promise.withResolvers<Lyrics | null>();
    lyricsCache.loadLyrics.mockReturnValue(pending.promise);
    const { container } = render(NowPlaying);

    await waitFor(() => expect(lyricsCache.loadLyrics).toHaveBeenCalledWith('tr_1'));
    expect(container.querySelector('.hs-now-playing__lyrics-loading .hs-spinner')).not.toBeNull();
    expect(screen.getByText('Loading lyrics...')).toBeTruthy();
    expect(screen.getByText('Lyrics')).toBeTruthy();
    expect(screen.getByText('Queue')).toBeTruthy();

    pending.resolve(null);
    await waitFor(() => expect(container.querySelector('.hs-now-playing__panel')).not.toBeNull());
    expect(container.querySelector('.hs-now-playing__lyrics-loading')).toBeNull();
    expect(screen.queryByText('Lyrics')).toBeNull();
  });

  it('keeps the lyrics on screen while a same-song refetch is pending', async () => {
    const handlers: Record<string, ((event: unknown) => void)[]> = {};
    vi.spyOn(events, 'on').mockImplementation((type, handler) => {
      (handlers[type] ??= []).push(handler as (event: unknown) => void);
      return () => {};
    });
    lyricsCache.loadLyrics.mockResolvedValueOnce(LYRICS);
    render(NowPlaying);

    await waitFor(() => expect(document.querySelector('.hs-lyrics')).not.toBeNull());

    const refetch = Promise.withResolvers<Lyrics | null>();
    lyricsCache.loadLyrics.mockReturnValueOnce(refetch.promise);
    for (const handler of handlers['track.upgraded'] ?? []) {
      handler(upgradedEvent('tr_1', 'lossless'));
    }

    expect(lyricsCache.forgetLyrics).toHaveBeenCalledWith('tr_1');
    await waitFor(() => expect(lyricsCache.loadLyrics).toHaveBeenCalledTimes(2));
    expect(document.querySelector('.hs-lyrics')).not.toBeNull();
    expect(document.querySelector('.hs-now-playing__lyrics-loading')).toBeNull();

    refetch.resolve(LYRICS);
    await waitFor(() => expect(document.querySelector('.hs-lyrics')).not.toBeNull());
  });
});
