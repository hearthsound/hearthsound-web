/**
 * Tests for the lyrics timing helpers: which line is current at a position and
 * how unsynced lines group into verses.
 */
import { describe, expect, it } from 'vitest';

import type { StructuredLyrics } from '#lib/subsonic/types';

import { currentLineIndex, lyricsFromList, versesOf } from './lyrics.svelte';
import type { Lyrics, LyricsLine } from './lyrics.svelte';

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

/** A synced song: the first line waits two seconds, the last starts at 30. */
const SYNCED: Lyrics = {
  synced: true,
  source: 'Fixture',
  lines: [line('one', 2000), line('two', 5000), line('three', 30_000)]
};

describe('current line', () => {
  it('holds the first line before the first time', () => {
    expect(currentLineIndex(SYNCED, 0)).toBe(0);
    expect(currentLineIndex(SYNCED, 1999)).toBe(0);
  });

  it('moves the line at its exact timestamp', () => {
    expect(currentLineIndex(SYNCED, 2000)).toBe(0);
    expect(currentLineIndex(SYNCED, 5000)).toBe(1);
    expect(currentLineIndex(SYNCED, 29_999)).toBe(1);
    expect(currentLineIndex(SYNCED, 30_000)).toBe(2);
  });

  it('holds the last line after the last time', () => {
    expect(currentLineIndex(SYNCED, 3_600_000)).toBe(2);
  });

  it('treats an untimed line as the first one', () => {
    const unsynced: Lyrics = {
      synced: false,
      source: 'Fixture',
      lines: [line('one', null, true), line('two', null)]
    };
    expect(currentLineIndex(unsynced, 12_345)).toBe(0);
  });
});

describe('verses', () => {
  it('splits unsynced lines at their verse breaks', () => {
    const unsynced: Lyrics = {
      synced: false,
      source: 'Fixture',
      lines: [
        line('one', null, true),
        line('two', null),
        line('three', null, true),
        line('four', null)
      ]
    };
    expect(versesOf(unsynced)).toEqual([
      ['one', 'two'],
      ['three', 'four']
    ]);
  });

  it('opens the first verse even without a break', () => {
    const unsynced: Lyrics = {
      synced: false,
      source: 'Fixture',
      lines: [line('one', null), line('two', null, true), line('three', null)]
    };
    expect(versesOf(unsynced)).toEqual([['one'], ['two', 'three']]);
  });

  it('has no verses without lines', () => {
    expect(versesOf({ synced: false, source: 'Fixture', lines: [] })).toEqual([]);
  });
});

/**
 * Builds one structured document the server answered.
 *
 * @param overrides The members to replace.
 * @returns The document.
 */
function structured(overrides: Partial<StructuredLyrics> = {}): StructuredLyrics {
  return {
    lang: 'und',
    synced: true,
    line: [{ start: 1000, value: 'one' }],
    hearthsound: { source: '01 - Song.lrc', sourceKind: 'sidecar' },
    ...overrides
  };
}

describe('lyrics from a structured list', () => {
  it('answers null when no entry has lines', () => {
    expect(lyricsFromList([])).toBeNull();
    expect(lyricsFromList([structured({ line: [] })])).toBeNull();
    expect(lyricsFromList([structured({ line: undefined })])).toBeNull();
  });

  it('prefers a synced entry over an earlier unsynced one', () => {
    const result = lyricsFromList([
      structured({
        synced: false,
        line: [{ value: 'plain' }],
        hearthsound: { source: 'plain', sourceKind: 'embedded' }
      }),
      structured({
        synced: true,
        line: [{ start: 500, value: 'timed' }],
        hearthsound: { source: 'synced', sourceKind: 'plugin' }
      })
    ]);
    expect(result).toEqual({
      synced: true,
      source: 'synced',
      lines: [line('timed', 500)]
    });
  });

  it('uses the first entry with lines when none is synced', () => {
    const result = lyricsFromList([
      structured({
        synced: false,
        line: [{ value: 'first' }],
        hearthsound: { source: 'embedded tags', sourceKind: 'embedded' }
      }),
      structured({
        synced: false,
        line: [{ value: 'second' }],
        hearthsound: { source: 'other', sourceKind: 'plugin' }
      })
    ]);
    expect(result?.source).toBe('embedded tags');
    expect(result?.lines).toEqual([line('first', null)]);
  });

  it('applies the offset and never goes below zero', () => {
    const result = lyricsFromList([
      structured({
        offset: 500,
        line: [
          { start: 2000, value: 'one' },
          { start: 300, value: 'two' }
        ]
      })
    ]);
    expect(result?.lines.map((entry) => entry.atMs)).toEqual([1500, 0]);
  });

  it('drops unsynced blank lines and marks the next line as a verse break', () => {
    const result = lyricsFromList([
      structured({
        synced: false,
        line: [
          { value: 'verse one' },
          { value: '' },
          { value: 'verse two' },
          { value: '   ' },
          { value: '' },
          { value: 'verse three' }
        ],
        hearthsound: { source: 'plain', sourceKind: 'plugin' }
      })
    ]);
    expect(result?.synced).toBe(false);
    expect(result?.lines).toEqual([
      line('verse one', null),
      line('verse two', null, true),
      line('verse three', null, true)
    ]);
  });

  it('falls back to this server when the source is absent', () => {
    const result = lyricsFromList([structured({ hearthsound: undefined })]);
    expect(result?.source).toBe('this server');
  });
});
