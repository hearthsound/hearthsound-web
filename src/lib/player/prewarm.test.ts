import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SubsonicError } from '#lib/subsonic/client';
import { PREWARM_BATCH_MS, PREWARM_PER_VIEW, PREWARM_REMEMBER_MS, Prewarmer } from './prewarm';

/** A vendor that records every prewarm request, or refuses them all. */
class Recorder {
  requests: string[][] = [];
  refusal: SubsonicError | null = null;

  async prewarm(ids: readonly string[]): Promise<void> {
    this.requests.push([...ids]);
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

  it('names the first rows of a list that mounts together, once', () => {
    const api = new Recorder();
    const prewarmer = new Prewarmer(api, () => now);

    for (let index = 0; index < 8; index += 1) {
      prewarmer.row(`tr_${index}`);
    }
    vi.advanceTimersByTime(PREWARM_BATCH_MS);

    expect(api.requests).toEqual([['tr_0', 'tr_1', 'tr_2', 'tr_3', 'tr_4']]);
    expect(api.requests[0]).toHaveLength(PREWARM_PER_VIEW);

    // The same rows mounting again, as a re-rendered list does, are not named twice.
    prewarmer.row('tr_0');
    prewarmer.row('tr_5');
    vi.advanceTimersByTime(PREWARM_BATCH_MS);
    expect(api.requests).toEqual([['tr_0', 'tr_1', 'tr_2', 'tr_3', 'tr_4'], ['tr_5']]);
  });

  it('names a hovered row at once, and again only after the server forgot it', () => {
    const api = new Recorder();
    const prewarmer = new Prewarmer(api, () => now);

    prewarmer.focus('tr_1');
    prewarmer.focus('tr_1');
    expect(api.requests).toEqual([['tr_1']]);

    now += PREWARM_REMEMBER_MS + 1;
    prewarmer.focus('tr_1');
    expect(api.requests).toEqual([['tr_1'], ['tr_1']]);
  });

  it('stops asking a server that refuses', async () => {
    const api = new Recorder();
    api.refusal = new SubsonicError({ code: 50, message: 'not allowed' });
    const prewarmer = new Prewarmer(api, () => now);

    prewarmer.view(['tr_1', 'tr_2']);
    await vi.runAllTimersAsync();
    prewarmer.view(['tr_3']);
    prewarmer.focus('tr_4');

    expect(api.requests).toEqual([['tr_1', 'tr_2']]);
  });
});
