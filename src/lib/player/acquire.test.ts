/**
 * Tests for the acquisition flow: the labels the user sees and the play the
 * flow starts, fed with the events a server would publish.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';

import { acquisitionEvent, availabilityEvent } from '#lib/testing/event-stream';
import { FakeVendor } from '#lib/testing/player';
import { SubsonicError } from '#lib/subsonic/client';
import { AcquireFlow } from './acquire.svelte';
import type { AcquireFlowOptions } from './acquire.svelte';

/** A flow over scripted doubles. */
interface Rig {
  flow: AcquireFlow;
  vendor: FakeVendor;
  ready: Mock<() => void>;
  failed: Mock<(message: string, details?: string) => void>;
  abandoned: Mock<(acquisitionId: string, trackId: string) => void>;
}

/**
 * Builds a flow over a scripted vendor.
 *
 * @returns The flow and the doubles it reports to.
 */
function rig(): Rig {
  const vendor = new FakeVendor();
  const ready = vi.fn();
  const failed = vi.fn();
  const abandoned = vi.fn();
  const options: AcquireFlowOptions = {
    api: vendor,
    onReady: ready,
    onFailed: failed,
    onAbandoned: abandoned
  };
  const flow = new AcquireFlow(options);
  return { flow, vendor, ready, failed, abandoned };
}

describe('acquisition flow', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('searches, downloads and starts the track it acquired', async () => {
    const { flow, vendor, ready, failed } = rig();
    vendor.acquisitions = [
      {
        id: 'ac_1',
        targetId: 'tr_1',
        state: 'queued',
        priority: 'play'
      }
    ];

    await flow.request('tr_1');
    expect(vendor.acquireRequests).toEqual([{ ids: ['tr_1'], priority: 'play' }]);
    expect(flow.label).toBe('Searching sources');

    flow.apply(
      acquisitionEvent({
        acquisitionId: 'ac_1',
        targetId: 'tr_1',
        state: 'searching',
        priority: 'play'
      })
    );
    expect(flow.label).toBe('Searching sources');

    flow.apply(
      acquisitionEvent({
        acquisitionId: 'ac_1',
        targetId: 'tr_1',
        state: 'downloading',
        priority: 'play',
        percent: 40
      })
    );
    expect(flow.label).toBe('Downloading 40%');

    flow.apply(availabilityEvent('tr_1', 'local'));

    expect(flow.label).toBe('Ready');
    expect(ready).toHaveBeenCalledOnce();
    expect(failed).not.toHaveBeenCalled();
  });

  it('plays at once when the request is already satisfied', async () => {
    const { flow, vendor, ready } = rig();
    vendor.acquisitions = [{ id: 'ac_2', targetId: 'tr_4', state: 'completed', priority: 'play' }];

    await flow.request('tr_4');

    expect(flow.label).toBe('Ready');
    expect(ready).toHaveBeenCalledOnce();
    expect(ready).toHaveBeenCalledWith('stored');
  });

  it('plays a playable fast-start file while the download continues', async () => {
    const { flow, vendor, ready } = rig();
    vendor.acquisitions = [
      {
        id: 'ac_1',
        targetId: 'tr_9',
        state: 'downloading',
        priority: 'play',
        percent: 10,
        fastStart: true
      }
    ];

    await flow.request('tr_9');

    expect(flow.status).toEqual({ kind: 'ready', requestedId: 'tr_9', mode: 'fast-start' });
    expect(flow.label).toBe('Ready');
    expect(ready).toHaveBeenCalledWith('fast-start');
  });

  it('switches to fast-start when an acquisition event reports it playable', async () => {
    const { flow, ready } = rig();
    await flow.request('tr_9');

    flow.apply(
      acquisitionEvent({
        acquisitionId: 'ac_1',
        targetId: 'tr_9',
        state: 'downloading',
        priority: 'play',
        percent: 10,
        fastStart: true
      })
    );

    expect(flow.status).toEqual({ kind: 'ready', requestedId: 'tr_9', mode: 'fast-start' });
    expect(ready).toHaveBeenCalledWith('fast-start');
  });

  it('offers fast-start from the availability resync', async () => {
    const { flow, vendor, ready } = rig();
    await flow.request('tr_9');
    vendor.availability = [{ id: 'tr_9', state: 'acquiring', inLibrary: false, fastStart: true }];

    await flow.resync();

    expect(flow.status).toEqual({ kind: 'ready', requestedId: 'tr_9', mode: 'fast-start' });
    expect(ready).toHaveBeenCalledWith('fast-start');
  });

  it('plays a progressive download at once while it keeps downloading', async () => {
    const { flow, vendor, ready } = rig();
    vendor.acquisitions = [
      {
        id: 'ac_1',
        targetId: 'tr_9',
        state: 'downloading',
        priority: 'play',
        percent: 10,
        progressive: true,
        fastStart: true
      }
    ];

    await flow.request('tr_9');

    expect(flow.status).toEqual({ kind: 'ready', requestedId: 'tr_9', mode: 'progressive' });
    expect(ready).toHaveBeenCalledWith('progressive');
  });

  it('switches to the progressive download when an acquisition event reports it playable', async () => {
    const { flow, ready } = rig();
    await flow.request('tr_9');

    flow.apply(
      acquisitionEvent({
        acquisitionId: 'ac_1',
        targetId: 'tr_9',
        state: 'downloading',
        priority: 'play',
        percent: 10,
        progressive: true
      })
    );

    expect(flow.status).toEqual({ kind: 'ready', requestedId: 'tr_9', mode: 'progressive' });
    expect(ready).toHaveBeenCalledWith('progressive');
  });

  it('offers the progressive download from the availability resync', async () => {
    const { flow, vendor, ready } = rig();
    await flow.request('tr_9');
    vendor.availability = [{ id: 'tr_9', state: 'acquiring', inLibrary: false, progressive: true }];

    await flow.resync();

    expect(flow.status).toEqual({ kind: 'ready', requestedId: 'tr_9', mode: 'progressive' });
    expect(ready).toHaveBeenCalledWith('progressive');
  });

  it('names the reason when the acquisition fails, and plays nothing', async () => {
    const { flow, ready, failed } = rig();

    await flow.request('tr_1');
    flow.apply(
      acquisitionEvent({
        acquisitionId: 'ac_1',
        targetId: 'tr_1',
        state: 'failed',
        priority: 'play',
        failureReason: 'no-candidates'
      })
    );

    expect(flow.label).toBe('Could not get this song: no source has it.');
    expect(failed).toHaveBeenCalledWith('Could not get this song: no source has it.');
    expect(ready).not.toHaveBeenCalled();
  });

  it('says what the server tried when it recorded it', async () => {
    const { flow, failed } = rig();

    await flow.request('tr_1');
    flow.apply(
      acquisitionEvent({
        acquisitionId: 'ac_1',
        targetId: 'tr_1',
        state: 'failed',
        priority: 'play',
        failureReason: 'no-candidates',
        failureDetail: 'Searched yt-dlp: found 3, none close enough.'
      })
    );

    expect(failed).toHaveBeenCalledWith(
      'Could not get this song: no source has it.',
      'Searched yt-dlp: found 3, none close enough.'
    );
  });

  it('reports a cancellation without calling it a failure', async () => {
    const { flow, failed } = rig();

    await flow.request('tr_1');
    flow.apply(
      acquisitionEvent({
        acquisitionId: 'ac_1',
        targetId: 'tr_1',
        state: 'cancelled',
        priority: 'play',
        failureReason: 'cancelled'
      })
    );

    expect(flow.label).toBe('Cancelled');
    expect(failed).not.toHaveBeenCalled();
  });

  it('reports an unreachable server after retrying it twice', async () => {
    const { flow, vendor, failed } = rig();
    vendor.failure = new Error('unreachable');

    await flow.request('tr_1');

    expect(flow.label).toBe('Searching sources');
    expect(failed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(vendor.acquireRequests).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(2000);
    expect(vendor.acquireRequests).toHaveLength(3);
    expect(flow.label).toBe('Could not get this song: the download service is unreachable.');
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it('reports a refused acquisition as a permission problem', async () => {
    const { flow, vendor } = rig();
    vendor.failure = new SubsonicError({ code: 50, message: 'Not authorized.' });

    await flow.request('tr_1');

    expect(flow.label).toBe('Could not get this song: you may not acquire songs.');
  });

  it('ignores the events of another acquisition', async () => {
    const { flow, ready } = rig();
    await flow.request('tr_1');
    const before = flow.label;

    flow.apply(
      acquisitionEvent({
        acquisitionId: 'ac_9',
        targetId: 'tr_9',
        state: 'downloading',
        priority: 'play',
        percent: 90
      })
    );

    expect(flow.label).toBe(before);
    expect(ready).not.toHaveBeenCalled();
  });

  it('replaces the event state with what the server reports after lost events', async () => {
    const { flow, vendor, ready } = rig();
    await flow.request('tr_1');
    vendor.availability = [{ id: 'tr_1', state: 'cached', inLibrary: false }];

    await flow.resync();

    expect(vendor.availabilityReads).toEqual([['tr_1']]);
    expect(ready).toHaveBeenCalledOnce();
    expect(flow.label).toBe('Ready');
  });

  it('keeps waiting when the server still does not have the track', async () => {
    const { flow, vendor, ready } = rig();
    await flow.request('x_deezer_t_1');
    vendor.availability = [{ id: 'x_deezer_t_1', state: 'remote', inLibrary: false }];

    await flow.resync();

    expect(ready).not.toHaveBeenCalled();
    expect(flow.label).toBe('Searching sources');
  });

  it('stops following once the user asks for something else', async () => {
    const { flow, ready } = rig();
    await flow.request('tr_1');

    flow.clear();
    flow.apply(
      acquisitionEvent({
        acquisitionId: 'ac_1',
        targetId: 'tr_1',
        state: 'downloading',
        priority: 'play',
        percent: 90
      })
    );

    expect(flow.label).toBeNull();
    expect(flow.requestedId).toBeNull();
    expect(ready).not.toHaveBeenCalled();
  });

  it('applies only the newest request answer', async () => {
    const { flow, vendor, ready } = rig();
    vendor.hold = true;

    const first = flow.request('tr_a');
    const second = flow.request('tr_b');

    vendor.acquisitions = [{ id: 'ac_2', targetId: 'tr_b', state: 'completed', priority: 'play' }];
    vendor.releaseAcquire('tr_b');
    await second;

    expect(ready).toHaveBeenCalledOnce();

    vendor.acquisitions = [{ id: 'ac_1', targetId: 'tr_a', state: 'completed', priority: 'play' }];
    vendor.releaseAcquire('tr_a');
    await first;

    expect(ready).toHaveBeenCalledTimes(1);
    expect(flow.label).toBe('Ready');
    expect(flow.requestedId).toBe('tr_b');
  });

  it('does not fail the current request when an earlier one fails late', async () => {
    const { flow, vendor, failed } = rig();
    vendor.hold = true;

    const first = flow.request('tr_a');
    vendor.failure = new Error('unreachable');
    const second = flow.request('tr_b');

    vendor.releaseAcquire('tr_a');
    await first;

    expect(failed).not.toHaveBeenCalled();
    expect(flow.requestedId).toBe('tr_b');

    vendor.failure = null;
    vendor.acquisitions = [
      { id: 'ac_2', targetId: 'tr_b', state: 'downloading', priority: 'play', percent: 5 }
    ];
    vendor.releaseAcquire('tr_b');
    await second;

    expect(failed).not.toHaveBeenCalled();
    expect(flow.label).toBe('Downloading 5%');
  });

  it('drops an answer that arrives after the flow was cleared', async () => {
    const { flow, vendor, ready, failed } = rig();
    vendor.hold = true;

    const request = flow.request('tr_a');
    flow.clear();

    vendor.acquisitions = [{ id: 'ac_1', targetId: 'tr_a', state: 'completed', priority: 'play' }];
    vendor.releaseAcquire('tr_a');
    await request;

    expect(ready).not.toHaveBeenCalled();
    expect(failed).not.toHaveBeenCalled();
    expect(flow.label).toBeNull();
  });

  it('reports a cooling-down row as failed with its reason', async () => {
    const { flow, vendor, ready, failed } = rig();
    vendor.acquisitions = [
      {
        id: 'ac_9',
        targetId: 'x_deezer_1',
        state: 'failed',
        priority: 'play',
        failureReason: 'no-candidates'
      }
    ];

    await flow.request('x_deezer_1');

    expect(flow.status.kind).toBe('failed');
    expect(flow.failureReason).toBe('no-candidates');
    expect(failed).toHaveBeenCalledWith('Could not get this song: no source has it.');
    expect(ready).not.toHaveBeenCalled();
  });

  it('reports a cancelled row as a cancellation, without a failure toast', async () => {
    const { flow, vendor, ready, failed } = rig();
    vendor.acquisitions = [{ id: 'ac_9', targetId: 'tr_1', state: 'cancelled', priority: 'play' }];

    await flow.request('tr_1');

    expect(flow.label).toBe('Cancelled');
    expect(flow.failureReason).toBe('cancelled');
    expect(failed).not.toHaveBeenCalled();
    expect(ready).not.toHaveBeenCalled();
  });

  it('waits, without failing, on a request parked for want of a source', async () => {
    const { flow, vendor, ready, failed } = rig();
    vendor.acquisitions = [
      {
        id: 'ac_1',
        targetId: 'tr_9',
        state: 'queued',
        priority: 'play',
        awaitingSource: true,
        parkReason: 'no-source'
      }
    ];

    await flow.request('tr_9');

    expect(flow.status.kind).toBe('waiting');
    expect(flow.label).toBe('Waiting for a download source');
    expect(flow.failureReason).toBeNull();
    expect(failed).not.toHaveBeenCalled();
    expect(ready).not.toHaveBeenCalled();

    flow.apply(
      acquisitionEvent({
        acquisitionId: 'ac_1',
        targetId: 'tr_9',
        state: 'queued',
        priority: 'play',
        awaitingSource: true,
        parkReason: 'source-unavailable'
      })
    );
    expect(flow.label).toBe('Waiting for the download source to answer');
    expect(failed).not.toHaveBeenCalled();
  });

  it('asks the server to ignore the cooldown on a retry', async () => {
    const { flow, vendor } = rig();

    await flow.request('x_deezer_1', true);

    expect(vendor.acquireRequests).toEqual([
      { ids: ['x_deezer_1'], priority: 'play', retry: true }
    ]);
  });

  it('reports a waiting acquisition when the listener leaves it', async () => {
    const { flow, vendor, abandoned } = rig();
    vendor.acquisitions = [{ id: 'ac_1', targetId: 'tr_1', state: 'queued', priority: 'play' }];
    await flow.request('tr_1');

    flow.leave();

    expect(abandoned).toHaveBeenCalledWith('ac_1', 'tr_1');
    expect(flow.requestedId).toBeNull();
    expect(flow.label).toBeNull();
  });

  it('keeps a fast-start acquisition tracked through detach and drops it when the file lands', async () => {
    const { flow, vendor, abandoned } = rig();
    vendor.acquisitions = [
      {
        id: 'ac_1',
        targetId: 'tr_9',
        state: 'downloading',
        priority: 'play',
        fastStart: true
      }
    ];
    await flow.request('tr_9');

    flow.detach();
    expect(flow.status).toEqual({ kind: 'idle' });
    expect(flow.requestedId).toBe('tr_9');
    expect(flow.label).toBeNull();

    flow.apply(
      acquisitionEvent({
        acquisitionId: 'ac_1',
        targetId: 'tr_9',
        state: 'downloading',
        priority: 'play',
        percent: 60
      })
    );
    flow.apply(
      acquisitionEvent({
        acquisitionId: 'ac_1',
        targetId: 'tr_9',
        state: 'completed',
        priority: 'play'
      })
    );
    flow.leave();

    expect(abandoned).not.toHaveBeenCalled();
  });

  it('clears a fast-start acquisition when the track becomes local', async () => {
    const { flow, vendor, abandoned } = rig();
    vendor.acquisitions = [
      {
        id: 'ac_1',
        targetId: 'tr_9',
        state: 'downloading',
        priority: 'play',
        fastStart: true
      }
    ];
    await flow.request('tr_9');
    flow.detach();

    flow.apply(availabilityEvent('tr_9', 'local'));
    flow.leave();

    expect(abandoned).not.toHaveBeenCalled();
  });

  it('does not track an acquisition that was already stored', async () => {
    const { flow, vendor, abandoned } = rig();
    vendor.acquisitions = [{ id: 'ac_2', targetId: 'tr_4', state: 'completed', priority: 'play' }];
    await flow.request('tr_4');

    flow.leave();

    expect(abandoned).not.toHaveBeenCalled();
  });

  it('reports a late non-terminal answer for a request the listener left', async () => {
    const { flow, vendor, abandoned } = rig();
    vendor.hold = true;
    const request = flow.request('tr_a');
    flow.clear();
    vendor.acquisitions = [
      { id: 'ac_1', targetId: 'tr_a', state: 'downloading', priority: 'play', percent: 5 }
    ];
    vendor.releaseAcquire('tr_a');

    await request;

    expect(abandoned).toHaveBeenCalledWith('ac_1', 'tr_a');
  });

  it.each([
    ['backend-unavailable', [500, 2000]],
    [null, [500, 2000]],
    ['timeout', [500]],
    ['all-candidates-failed', [500]],
    ['verification-failed', [500]],
    ['no-candidates', []],
    ['no-acceptable-quality', []],
    ['quota-exceeded', []],
    ['permission-denied', []]
  ] as const)('retries a %s failure at its scheduled delays', async (reason, delays) => {
    const { flow, vendor, failed } = rig();
    vendor.acquisitions = [{ id: 'ac_1', targetId: 'tr_9', state: 'searching', priority: 'play' }];
    await flow.request('tr_9');

    for (let attempt = 0; attempt <= delays.length; attempt += 1) {
      flow.apply(
        acquisitionEvent({
          acquisitionId: 'ac_1',
          targetId: 'tr_9',
          state: 'failed',
          priority: 'play',
          ...(reason === null ? {} : { failureReason: reason })
        })
      );
      const delay = delays[attempt];
      if (delay === undefined) {
        break;
      }
      expect(failed).not.toHaveBeenCalled();
      expect(flow.label).toBe('Searching sources');
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(vendor.acquireRequests).toHaveLength(attempt + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(vendor.acquireRequests).toHaveLength(attempt + 2);
      expect(vendor.acquireRequests[attempt + 1]).toEqual({
        ids: ['tr_9'],
        priority: 'play',
        retry: true
      });
    }

    expect(failed).toHaveBeenCalledTimes(1);
    expect(flow.status.kind).toBe('failed');
  });

  it('plays a stored event once during a retry wait and cancels the timer', async () => {
    const { flow, vendor, ready, failed } = rig();
    await flow.request('tr_9');
    flow.apply(
      acquisitionEvent({
        acquisitionId: 'ac_1',
        targetId: 'tr_9',
        state: 'failed',
        priority: 'play',
        failureReason: 'backend-unavailable'
      })
    );
    expect(flow.label).toBe('Searching sources');

    flow.apply(availabilityEvent('tr_9', 'local'));

    expect(flow.label).toBe('Ready');
    expect(ready).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(3000);
    expect(vendor.acquireRequests).toHaveLength(1);
    expect(ready).toHaveBeenCalledOnce();
    expect(failed).not.toHaveBeenCalled();
  });

  it('ignores failures while a retry waits', async () => {
    const { flow, vendor, failed } = rig();
    await flow.request('tr_9');
    flow.apply(
      acquisitionEvent({
        acquisitionId: 'ac_1',
        targetId: 'tr_9',
        state: 'failed',
        priority: 'play',
        failureReason: 'backend-unavailable'
      })
    );
    flow.apply(
      acquisitionEvent({
        acquisitionId: 'ac_1',
        targetId: 'tr_9',
        state: 'failed',
        priority: 'play',
        failureReason: 'backend-unavailable'
      })
    );
    expect(flow.label).toBe('Searching sources');

    await vi.advanceTimersByTimeAsync(6000);

    expect(vendor.acquireRequests).toHaveLength(2);
    expect(failed).not.toHaveBeenCalled();
  });

  it('cancels a waiting retry when the listener leaves the song', async () => {
    const { flow, vendor, failed } = rig();
    await flow.request('tr_9');
    flow.apply(
      acquisitionEvent({
        acquisitionId: 'ac_1',
        targetId: 'tr_9',
        state: 'failed',
        priority: 'play',
        failureReason: 'backend-unavailable'
      })
    );

    flow.leave();
    await vi.advanceTimersByTimeAsync(3000);

    expect(vendor.acquireRequests).toHaveLength(1);
    expect(failed).not.toHaveBeenCalled();
    expect(flow.label).toBeNull();
  });
});
