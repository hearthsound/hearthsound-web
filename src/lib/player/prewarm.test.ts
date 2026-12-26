import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SubsonicError } from '#lib/subsonic/client';
import type { PrewarmScope } from '#lib/subsonic/vendor';
import { PREWARM_BATCH_MS, PREWARM_PER_VIEW, PREWARM_REMEMBER_MS, Prewarmer } from './prewarm';

/** A vendor that records every prewarm request, or refuses them all. */
class Recorder {
  requests: { ids: string[]; scope: PrewarmScope }[] = [];
  refusal: SubsonicError | null = null;

  async prewarm(ids: readonly string[], scope: PrewarmScope): Promise<void> {
    this.requests.push({ ids: [...ids], scope });
    if (this.refusal !== null) {
      throw this.refusal;
    }
  }
}

describe('prewarmer', () => {
  let now = 0;

  beforeEach(() => {
    vi.useFakeTimers();
    now = 0;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('names no list and no queue by default', () => {
    const api = new Recorder();
    const prewarmer = new Prewarmer(api, () => now);

    for (let index = 0; index < 8; index += 1) {
      prewarmer.row(`tr_${index}`);
    }
    prewarmer.view(['tr_8', 'tr_9']);
    vi.advanceTimersByTime(PREWARM_BATCH_MS);

    expect(api.requests).toEqual([]);
  });

  it('names a hovered row at once, and again only after the server forgot it', () => {
    const api = new Recorder();
    const prewarmer = new Prewarmer(api, () => now);

    prewarmer.focus('tr_1');
    prewarmer.focus('tr_1');
    expect(api.requests).toEqual([{ ids: ['tr_1'], scope: 'focus' }]);

    now += PREWARM_REMEMBER_MS + 1;
    prewarmer.focus('tr_1');
    expect(api.requests).toEqual([
      { ids: ['tr_1'], scope: 'focus' },
      { ids: ['tr_1'], scope: 'focus' }
    ]);
  });

  it('names the first rows of a list that mounts together, once, when lists are on', () => {
    const api = new Recorder();
    const prewarmer = new Prewarmer(api, () => now);
    prewarmer.setLists(true);

    for (let index = 0; index < 8; index += 1) {
      prewarmer.row(`tr_${index}`);
    }
    vi.advanceTimersByTime(PREWARM_BATCH_MS);

    expect(api.requests).toEqual([
      { ids: ['tr_0', 'tr_1', 'tr_2', 'tr_3', 'tr_4'], scope: 'list' }
    ]);
    expect(api.requests[0].ids).toHaveLength(PREWARM_PER_VIEW);

    // The same rows mounting again, as a re-rendered list does, are not named twice.
    prewarmer.row('tr_0');
    prewarmer.row('tr_5');
    vi.advanceTimersByTime(PREWARM_BATCH_MS);
    expect(api.requests.map((request) => request.ids)).toEqual([
      ['tr_0', 'tr_1', 'tr_2', 'tr_3', 'tr_4'],
      ['tr_5']
    ]);
  });

  it('still names a listed row when the pointer reaches it, so the server runs it first', () => {
    const api = new Recorder();
    const prewarmer = new Prewarmer(api, () => now);
    prewarmer.setLists(true);

    prewarmer.view(['tr_1', 'tr_2']);
    prewarmer.focus('tr_2');
    prewarmer.view(['tr_2']);

    expect(api.requests).toEqual([
      { ids: ['tr_1', 'tr_2'], scope: 'list' },
      { ids: ['tr_2'], scope: 'focus' }
    ]);
  });

  it('drops a list that was collecting when lists are turned off', () => {
    const api = new Recorder();
    const prewarmer = new Prewarmer(api, () => now);
    prewarmer.setLists(true);

    prewarmer.row('tr_1');
    prewarmer.setLists(false);
    vi.advanceTimersByTime(PREWARM_BATCH_MS);

    expect(api.requests).toEqual([]);
  });

  it('names a track again at once when asked to refocus it', () => {
    const api = new Recorder();
    const prewarmer = new Prewarmer(api, () => now);
    prewarmer.focus('tr_1');
    prewarmer.focus('tr_1');
    expect(api.requests).toEqual([{ ids: ['tr_1'], scope: 'focus' }]);

    prewarmer.refocus('tr_1');

    expect(api.requests).toEqual([
      { ids: ['tr_1'], scope: 'focus' },
      { ids: ['tr_1'], scope: 'focus' }
    ]);
  });

  it('stops asking a server that refuses', async () => {
    const api = new Recorder();
    api.refusal = new SubsonicError({ code: 50, message: 'not allowed' });
    const prewarmer = new Prewarmer(api, () => now);

    prewarmer.focus('tr_1');
    await vi.runAllTimersAsync();
    prewarmer.focus('tr_2');
    prewarmer.setLists(true);
    prewarmer.view(['tr_3']);

    expect(api.requests).toEqual([{ ids: ['tr_1'], scope: 'focus' }]);
  });
});
