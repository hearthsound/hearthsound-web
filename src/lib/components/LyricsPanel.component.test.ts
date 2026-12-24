/**
 * Tests for the lyrics panel: which line is marked current at a position, how
 * unsynced lyrics group into verses, and the source line under them.
 */
import { render } from '@testing-library/svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Lyrics, LyricsLine } from '#lib/player/lyrics.svelte';

import LyricsPanel from './LyricsPanel.svelte';

/**
 * Builds one lyric line.
 *
 * @param text The line's text.
 * @param atMs When it starts, in milliseconds.
 * @param verseBreak Whether it starts a verse.
 * @returns The line.
 */
function line(text: string, atMs: number | null, verseBreak = false): LyricsLine {
  return { text, atMs, verseBreak };
}

/** A synced song: its first line waits two seconds, the last starts at 30. */
const SYNCED: Lyrics = {
  synced: true,
  source: 'Fixture',
  lines: [line('first line', 2000), line('second line', 5000), line('last line', 30_000)]
};

/** An unsynced song in two verses. */
const UNSYNCED: Lyrics = {
  synced: false,
  source: 'Fixture',
  lines: [
    line('verse one, line one', null, true),
    line('verse one, line two', null),
    line('verse two, line one', null, true),
    line('verse two, line two', null)
  ]
};

let resize: (() => void) | null = null;

beforeEach(() => {
  resize = null;
  // jsdom has no media queries and no layout observation. The panel uses both
  // only to place the current line; the assertions below read the DOM.
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({ matches: false, media: query })
  });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      /** Accepts an element without observing layout. */
      observe(): void {}
      /** Stops observing. */
      disconnect(): void {}
    }
  );
});

/**
 * Returns the text of the line marked current, if there is one.
 *
 * @returns The line's text, or `null` when no line is current.
 */
function currentLine(): string | null {
  return (
    document.querySelector('.hs-lyrics-line[aria-current="true"]')?.textContent?.trim() ?? null
  );
}

/**
 * Returns the synced lyrics column, if one is rendered.
 *
 * @returns The column element, or `null`.
 */
function column(): HTMLDivElement | null {
  return document.querySelector<HTMLDivElement>('.hs-lyrics:not(.hs-lyrics--unsynced)');
}

/**
 * Returns the column's inline offset.
 *
 * @returns The `--hs-lyrics-offset` value written on the column.
 */
function lyricOffset(): string {
  return column()?.style.getPropertyValue('--hs-lyrics-offset') ?? '';
}

/**
 * Gives the panel, lines, source note and column the sizes jsdom cannot lay
 * out: a 400 px panel, 40 px lines every 100 px and a 20 px note at 260 px.
 *
 * @returns The panel element.
 */
function layOut(): HTMLDivElement {
  const panel = document.querySelector<HTMLDivElement>('.hs-now-playing__panel');
  const col = column();
  const note = document.querySelector<HTMLElement>('.hs-lyrics-note--source');
  if (panel === null || col === null || note === null) {
    throw new Error('the panel did not render its synced lyrics');
  }
  Object.defineProperty(panel, 'clientHeight', { configurable: true, value: 400 });
  Object.defineProperty(col, 'offsetTop', { configurable: true, value: 0 });
  const lines = document.querySelectorAll<HTMLElement>('.hs-lyrics-line');
  lines.forEach((element, index) => {
    Object.defineProperty(element, 'offsetTop', { configurable: true, value: index * 100 });
    Object.defineProperty(element, 'offsetHeight', { configurable: true, value: 40 });
  });
  Object.defineProperty(note, 'offsetTop', { configurable: true, value: 260 });
  Object.defineProperty(note, 'offsetHeight', { configurable: true, value: 20 });
  return panel;
}

describe('synced lyrics', () => {
  it('marks the first line before the first time', () => {
    render(LyricsPanel, { lyrics: SYNCED, positionMs: 0 });

    expect(currentLine()).toBe('first line');
  });

  it('keeps a line current until the next one starts', () => {
    const { rerender } = render(LyricsPanel, { lyrics: SYNCED, positionMs: 2000 });

    expect(currentLine()).toBe('first line');

    rerender({ lyrics: SYNCED, positionMs: 4999 });
    expect(currentLine()).toBe('first line');

    rerender({ lyrics: SYNCED, positionMs: 5000 });
    expect(currentLine()).toBe('second line');
  });

  it('holds the last line after the last time', () => {
    render(LyricsPanel, { lyrics: SYNCED, positionMs: 200_000 });

    expect(currentLine()).toBe('last line');
  });

  it('names the source under the lines', () => {
    render(LyricsPanel, { lyrics: SYNCED, positionMs: 0 });

    expect(document.querySelector('.hs-lyrics-note--source')?.textContent?.trim()).toBe(
      'Lyrics from Fixture'
    );
  });

  it('holds the playing line at the middle of the panel without scrolling', () => {
    render(LyricsPanel, { lyrics: SYNCED, positionMs: 5000 });
    const panel = layOut();
    resize?.();

    expect(lyricOffset()).toBe('80px');
    expect(column()?.classList.contains('hs-lyrics--instant')).toBe(true);
    expect(panel.scrollTop).toBe(0);
  });

  it('animates a line change to the new line', () => {
    const { rerender } = render(LyricsPanel, { lyrics: SYNCED, positionMs: 5000 });
    layOut();
    resize?.();

    rerender({ lyrics: SYNCED, positionMs: 30_000 });

    expect(lyricOffset()).toBe('-20px');
    expect(column()?.classList.contains('hs-lyrics--instant')).toBe(false);
  });

  it('browses ahead on a wheel and keeps the move instant', () => {
    render(LyricsPanel, { lyrics: SYNCED, positionMs: 5000 });
    const panel = layOut();
    resize?.();

    const event = new WheelEvent('wheel', { deltaY: 50, cancelable: true });
    panel.dispatchEvent(event);

    expect(lyricOffset()).toBe('30px');
    expect(event.defaultPrevented).toBe(true);
    expect(column()?.classList.contains('hs-lyrics--instant')).toBe(true);
  });

  it('clamps browsing at the source note and chains the wheel at the bound', () => {
    render(LyricsPanel, { lyrics: SYNCED, positionMs: 5000 });
    const panel = layOut();
    resize?.();

    panel.dispatchEvent(new WheelEvent('wheel', { deltaY: 1000, cancelable: true }));
    expect(lyricOffset()).toBe('-70px');

    const chained = new WheelEvent('wheel', { deltaY: 10, cancelable: true });
    panel.dispatchEvent(chained);
    expect(chained.defaultPrevented).toBe(false);
    expect(lyricOffset()).toBe('-70px');
  });

  it('returns from browsing to the next line', () => {
    const { rerender } = render(LyricsPanel, { lyrics: SYNCED, positionMs: 5000 });
    const panel = layOut();
    resize?.();
    panel.dispatchEvent(new WheelEvent('wheel', { deltaY: 50, cancelable: true }));
    expect(lyricOffset()).toBe('30px');

    rerender({ lyrics: SYNCED, positionMs: 30_000 });

    expect(lyricOffset()).toBe('-20px');
    expect(column()?.classList.contains('hs-lyrics--instant')).toBe(false);
  });

  it('puts the playing line at the panel top on phones', () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({ matches: true, media: query })
    });
    render(LyricsPanel, { lyrics: SYNCED, positionMs: 5000 });
    layOut();
    resize?.();

    expect(lyricOffset()).toBe('-100px');
  });
});

describe('unsynced lyrics', () => {
  it('renders one paragraph per verse and marks no line current', () => {
    render(LyricsPanel, { lyrics: UNSYNCED, positionMs: 6000 });

    const verses = Array.from(document.querySelectorAll('.hs-lyrics-line')).map((element) =>
      element.textContent?.trim()
    );
    expect(verses).toEqual([
      'verse one, line one\nverse one, line two',
      'verse two, line one\nverse two, line two'
    ]);
    expect(document.querySelector('.hs-lyrics-line[aria-current="true"]')).toBeNull();
  });

  it('says the lyrics are not synced and names the source', () => {
    render(LyricsPanel, { lyrics: UNSYNCED, positionMs: 0 });

    expect(document.body.textContent).toContain('Not synced to the music');
    expect(document.body.textContent).toContain('Lyrics from Fixture');
  });

  it('leaves the panel scrolling natively and the wheel unclaimed', () => {
    render(LyricsPanel, { lyrics: UNSYNCED, positionMs: 6000 });
    const panel = document.querySelector<HTMLDivElement>('.hs-now-playing__panel');
    if (panel === null) {
      throw new Error('the panel did not render');
    }
    const event = new WheelEvent('wheel', { deltaY: 50, cancelable: true });
    panel.dispatchEvent(event);

    expect(
      document
        .querySelector<HTMLElement>('.hs-lyrics')
        ?.style.getPropertyValue('--hs-lyrics-offset')
    ).toBe('');
    expect(event.defaultPrevented).toBe(false);
  });
});
