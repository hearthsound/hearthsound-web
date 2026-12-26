/**
 * Tests for reading a whole collection as a queue: the mapping every Play
 * button depends on, and the answer that means the server refused.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { nativeClient } from '#lib/api/native';

import { loadCollection } from './queue-source';

/** One item the queue endpoint reports. */
const viewItem = {
  id: 'so_1',
  title: 'Nightfall',
  artist: 'The Band',
  album: 'Record',
  duration: 217,
  coverArt: 'co_1',
  availability: 'local',
  rating: 4,
  liked: true,
  disliked: false
};

/**
 * Answers the queue endpoint with the given answer.
 *
 * @param data The answer's payload, when it has one.
 * @returns The call spy.
 */
function answerWith(data: unknown) {
  return vi.spyOn(nativeClient, 'GET').mockResolvedValue({ data } as never);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('collection queue', () => {
  it('maps the server answer to the queue item shape', async () => {
    answerWith({ items: [viewItem], startIndex: 0, source: 'songs' });

    const collection = await loadCollection('songs');

    expect(collection).toEqual({
      items: [
        {
          id: 'so_1',
          title: 'Nightfall',
          artist: 'The Band',
          album: 'Record',
          albumId: null,
          artistId: null,
          coverArt: 'co_1',
          durationSecs: 217,
          liked: true,
          disliked: false,
          rating: 4,
          availability: 'local'
        }
      ],
      startIndex: 0
    });
  });

  it('takes the album and artist ids from each row', async () => {
    answerWith({
      items: [
        { ...viewItem, albumId: 'al_1', artistId: 'ar_1' },
        { ...viewItem, id: 'so_2', title: 'Second' }
      ],
      startIndex: 0,
      source: 'playlist:pl_9'
    });

    const collection = await loadCollection('playlist:pl_9');

    expect(collection?.items[0]).toMatchObject({ albumId: 'al_1', artistId: 'ar_1' });
    expect(collection?.items[1]).toMatchObject({ albumId: null, artistId: null });
  });

  it('keeps the row ids rather than the collection the row came from', async () => {
    answerWith({
      items: [{ ...viewItem, albumId: 'al_5', artistId: 'ar_5' }],
      startIndex: 0,
      source: 'artist:ar_9'
    });

    const collection = await loadCollection('artist:ar_9');

    expect(collection?.items[0]).toMatchObject({ albumId: 'al_5', artistId: 'ar_5' });
  });

  it('keeps the collection order and start position', async () => {
    const second = { ...viewItem, id: 'so_2', title: 'Second' };
    answerWith({ items: [viewItem, second], startIndex: 1, source: 'songs' });

    const collection = await loadCollection('songs', 'so_2');

    expect(collection?.items.map((item) => item.id)).toEqual(['so_1', 'so_2']);
    expect(collection?.startIndex).toBe(1);
  });

  it('forwards the order and genre a songs queue is read in', async () => {
    const get = answerWith({ items: [viewItem], startIndex: 0, source: 'songs' });

    await loadCollection('songs', 'so_1', { sort: 'year', genre: 'Post-Rock' });

    expect(get).toHaveBeenCalledWith('/api/v1/library/queue', {
      params: { query: { source: 'songs', from: 'so_1', sort: 'year', genre: 'Post-Rock' } }
    });
  });

  it('fills defaults for an item that reports no artist, album or rating', async () => {
    answerWith({
      items: [{ id: 'so_1', title: 'Nightfall', coverArt: 'co_1', liked: false, disliked: false }],
      startIndex: 0,
      source: 'songs'
    });

    const item = (await loadCollection('songs'))?.items[0];

    expect(item).toMatchObject({
      artist: null,
      album: null,
      durationSecs: null,
      rating: 0,
      liked: false,
      disliked: false
    });
  });

  it('answers nothing when the server refused the collection', async () => {
    vi.spyOn(nativeClient, 'GET').mockResolvedValue({
      data: undefined,
      error: { code: 'not-found', title: 'Not found' }
    } as never);

    await expect(loadCollection('artist:ar_missing')).resolves.toBeNull();
  });
});
