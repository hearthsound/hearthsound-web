/**
 * Tests for radio stations and autoplay in the player: starting a station,
 * refilling it, hiding and revealing future songs, radio-mode shuffle and
 * repeat rules, autoplay at the queue's end, skipping and warming the next
 * song.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FakeEventStream, acquisitionEvent } from '#lib/testing/event-stream';
import {
  FakeAudio,
  FakeCrossfader,
  FakeRadioApi,
  FakeStorage,
  FakeVendor
} from '#lib/testing/player';
import { AvailabilityStore } from '#lib/stores/availability.svelte';
import { ToastStore } from '#lib/stores/toasts.svelte';
import type { RecentSource } from '#lib/recent/api';
import type { QueueItem } from './queue.svelte';
import { RADIO_BATCH } from './radio';
import { Player } from './player.svelte';

const CLIENT = 'hearthsound-web-00000000';
const USER = 'us_1';

/** Builds a queue item. */
function item(id: string, overrides: Partial<QueueItem> = {}): QueueItem {
  return { id, title: id, ...overrides };
}

/** Several queue items by id, in order. */
function items(...ids: string[]): QueueItem[] {
  return ids.map((id) => item(id));
}

/** Lets pending promise chains settle. */
async function flush(times = 8): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await Promise.resolve();
  }
}

/** A player over scripted doubles. */
function rig() {
  const audio = new FakeAudio();
  const vendor = new FakeVendor();
  const radio = new FakeRadioApi();
  const streams = new FakeEventStream();
  const toasts = new ToastStore();
  const states = new AvailabilityStore();
  const storage = new FakeStorage();
  const lyrics: string[] = [];
  const covers: string[] = [];
  const focused: string[] = [];
  const recent: RecentSource[] = [];
  const player = new Player({
    audio,
    crossfader: new FakeCrossfader(),
    api: vendor,
    radioApi: radio,
    events: streams,
    client: CLIENT,
    toasts,
    availability: states,
    storage,
    prewarm: {
      focus: (id) => focused.push(id),
      refocus: (id) => focused.push(id)
    },
    recent: (source) => {
      recent.push(source);
    },
    preload: {
      lyrics: (id) => lyrics.push(id),
      cover: (coverArt) => covers.push(coverArt)
    }
  });
  return {
    player,
    audio,
    vendor,
    radio,
    streams,
    toasts,
    states,
    storage,
    lyrics,
    covers,
    focused,
    recent
  };
}

/** A start answer with enough local radio items to avoid an immediate refill. */
function stationResult(ids: string[] = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6']) {
  return {
    id: 'rs_1',
    kind: 'artist' as const,
    title: 'Artist Radio',
    seedId: 'ar_1',
    items: items(...ids)
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('starting and running a station', () => {
  it('replaces the queue, turns shuffle off and sets the session', async () => {
    const { player, radio, audio } = rig();
    player.play(items('a', 'b'), 0);
    player.setShuffle(true);
    audio.playCount = 0;
    radio.startResult = stationResult();

    await player.startRadio({ kind: 'artist', id: 'ar_1' });

    expect(radio.starts).toEqual([{ seed: { kind: 'artist', id: 'ar_1' }, exclude: [] }]);
    expect(player.queue.items.map((entry) => entry.id)).toEqual([
      'r1',
      'r2',
      'r3',
      'r4',
      'r5',
      'r6'
    ]);
    expect(player.queue.items.every((entry) => entry.radio === true)).toBe(true);
    expect(player.queue.current?.id).toBe('r1');
    expect(player.queue.shuffle).toBe(false);
    expect(player.repeat).toBe('off');
    expect(player.radio).toEqual({
      id: 'rs_1',
      kind: 'artist',
      title: 'Artist Radio',
      seedId: 'ar_1',
      exhausted: false
    });
    expect(player.radioMode).toBe(true);
    expect(audio.playCount).toBe(1);
  });

  it('records the seed of a started station in Recently Played', async () => {
    const { player, radio, recent } = rig();
    radio.startResult = stationResult();

    await player.startRadio({ kind: 'artist', id: 'ar_1' });

    expect(recent).toEqual([{ kind: 'station', seed: { kind: 'artist', id: 'ar_1' } }]);
  });

  it('records nothing for an autoplay queue station', async () => {
    const { player, radio, recent } = rig();
    radio.startResult = stationResult();

    await player.startRadio({ kind: 'queue', tracks: ['a'] });

    expect(recent).toEqual([]);
  });

  it('toasts a refused start and leaves the queue playing', async () => {
    const { player, radio, toasts } = rig();
    player.play(items('a'), 0);
    radio.startFailure = new Error('No similar music was found for this radio.');

    await player.startRadio({ kind: 'genre', genre: 'rock' });

    expect(toasts.items.at(-1)?.message).toBe(
      'Could not start this radio: No similar music was found for this radio.'
    );
    expect(player.queue.current?.id).toBe('a');
    expect(player.radio).toBeNull();
    expect(player.radioStarting).toBeNull();
  });

  it('refills when fewer than the look-ahead radio items remain', async () => {
    const { player, radio } = rig();
    radio.startResult = stationResult();
    await player.startRadio({ kind: 'artist', id: 'ar_1' });
    radio.nextResults = [[item('r7'), item('r8')]];

    player.next();
    await flush();

    expect(radio.nexts).toEqual([
      { id: 'rs_1', count: RADIO_BATCH, exclude: ['r1', 'r2', 'r3', 'r4', 'r5', 'r6'] }
    ]);
    expect(player.queue.items.map((entry) => entry.id)).toEqual([
      'r1',
      'r2',
      'r3',
      'r4',
      'r5',
      'r6',
      'r7',
      'r8'
    ]);
    expect(player.queue.items.at(-1)?.radio).toBe(true);
  });

  it('marks a station exhausted when an empty batch lands', async () => {
    const { player, radio } = rig();
    radio.startResult = stationResult();
    await player.startRadio({ kind: 'artist', id: 'ar_1' });

    player.next();
    await flush();

    expect(player.radio?.exhausted).toBe(true);
  });

  it('ends the station on play but keeps it on a queue jump', async () => {
    const { player, radio } = rig();
    radio.startResult = stationResult();
    await player.startRadio({ kind: 'artist', id: 'ar_1' });
    player.jump(1);
    expect(player.radio?.id).toBe('rs_1');
    expect(player.queue.current?.id).toBe('r2');
    expect(player.radioMode).toBe(true);

    player.play(items('x'), 0);

    expect(player.radio).toBeNull();
    expect(player.queue.current?.id).toBe('x');
  });

  it('ends a queue autoplay station and leaves a seeded station alone', async () => {
    const { player, radio } = rig();
    radio.startResult = stationResult();
    await player.startRadio({ kind: 'artist', id: 'ar_1' });
    player.jump(1);

    player.endAutoplay();

    expect(player.radio?.id).toBe('rs_1');
    expect(player.queue.items.map((entry) => entry.id)).toEqual([
      'r1',
      'r2',
      'r3',
      'r4',
      'r5',
      'r6'
    ]);

    radio.startResult = {
      id: 'rs_2',
      kind: 'queue',
      title: 'Autoplay',
      items: items('q1', 'q2', 'q3', 'q4', 'q5', 'q6')
    };
    await player.startRadio({ kind: 'queue', tracks: ['x'] });
    player.jump(1);

    player.endAutoplay();

    expect(player.radio).toBeNull();
    expect(player.queue.items.map((entry) => entry.id)).toEqual(['q1', 'q2']);
    expect(player.queue.current?.id).toBe('q2');
    expect(player.radioMode).toBe(false);
  });
});

describe('radio mode shuffle and repeat', () => {
  it('keeps shuffle off and cycles repeat between off and song', async () => {
    const { player, radio } = rig();
    radio.startResult = stationResult();
    await player.startRadio({ kind: 'artist', id: 'ar_1' });

    player.toggleShuffle();
    expect(player.queue.shuffle).toBe(false);
    expect(player.repeat).toBe('off');

    player.cycleRepeat();
    expect(player.repeat).toBe('song');
    player.cycleRepeat();
    expect(player.repeat).toBe('off');
  });

  it('restarts the song while repeat is song and advances once it is off', async () => {
    const { player, audio, radio } = rig();
    radio.startResult = stationResult();
    await player.startRadio({ kind: 'artist', id: 'ar_1' });
    player.cycleRepeat();

    audio.emit('ended');

    expect(player.queue.current?.id).toBe('r1');
    expect(audio.playCount).toBe(2);

    player.cycleRepeat();
    audio.emit('ended');
    await flush();

    expect(player.queue.current?.id).toBe('r2');
  });

  it('commits a shuffled order when entering radio mode', async () => {
    const { player, radio } = rig();
    player.restorePlayback(USER);
    player.applyAutoplay(true);
    player.setShuffle(true);
    player.play(items('a', 'b', 'c'), 0);
    radio.startResult = {
      id: 'rs_q',
      kind: 'queue',
      title: 'Autoplay',
      items: [item('q1'), item('q2')]
    };
    player.jump(2);
    await flush();

    expect(player.radio?.kind).toBe('queue');
    const before = player.queue.items.map((entry) => entry.id);
    player.next();

    expect(player.queue.current?.id).toBe('q1');
    expect(player.queue.shuffle).toBe(false);
    expect(player.queue.originalItems).toBeNull();
    expect(player.queue.items.map((entry) => entry.id)).toEqual(before);
  });

  it('drops queued autoplay songs when repeat cycles to all', async () => {
    const { player, radio } = rig();
    player.applyAutoplay(true);
    radio.startResult = {
      id: 'rs_q',
      kind: 'queue',
      title: 'Autoplay',
      items: [item('q1'), item('q2')]
    };
    player.play(items('a'), 0);
    await flush();
    expect(player.radio?.kind).toBe('queue');
    expect(player.queue.items).toHaveLength(3);

    player.cycleRepeat();

    expect(player.repeat).toBe('all');
    expect(player.radio).toBeNull();
    expect(player.queue.items.map((entry) => entry.id)).toEqual(['a']);
  });
});

describe('autoplay and waiting', () => {
  it('starts a queue seed at the last item and plays the appended songs next', async () => {
    const { player, radio, recent } = rig();
    player.applyAutoplay(true);
    radio.startResult = {
      id: 'rs_q',
      kind: 'queue',
      title: 'Autoplay',
      items: [item('q1'), item('q2')]
    };

    player.play(items('a', 'b'), 0);
    player.next();
    await flush();

    expect(radio.starts).toEqual([
      { seed: { kind: 'queue', tracks: ['b', 'a'] }, exclude: ['a', 'b'] }
    ]);
    expect(player.radio).toEqual({
      id: 'rs_q',
      kind: 'queue',
      title: 'Autoplay',
      exhausted: false
    });
    expect(player.queue.items.map((entry) => entry.id)).toEqual(['a', 'b', 'q1', 'q2']);
    expect(recent).toEqual([]);

    player.next();

    expect(player.queue.current?.id).toBe('q1');
    expect(player.radioMode).toBe(true);
  });

  it('stops at the end with autoplay off', () => {
    const { player, radio, audio } = rig();
    player.play(items('a'), 0);

    player.next();

    expect(player.queue.current?.id).toBe('a');
    expect(player.radio).toBeNull();
    expect(audio.paused).toBe(true);
    expect(radio.starts).toEqual([]);
  });

  it('does not prepare autoplay while repeat is all', async () => {
    const { player, radio } = rig();
    player.play(items('a'), 0);
    player.cycleRepeat();
    expect(player.repeat).toBe('all');
    player.applyAutoplay(true);

    player.play(items('b'), 0);
    await flush();

    expect(radio.starts).toEqual([]);
    expect(player.radioBusy).toBe(false);
  });

  it('waits once for a refill and advances when it lands', async () => {
    const { player, vendor, radio, states, audio } = rig();
    states.set('r7', 'remote');
    vendor.acquisitions = [
      { id: 'ac_r7', targetId: 'r7', state: 'downloading', priority: 'play', percent: 10 }
    ];
    radio.startResult = stationResult();
    await player.startRadio({ kind: 'artist', id: 'ar_1' });
    const deferred = Promise.withResolvers<QueueItem[]>();
    const spy = vi.spyOn(radio, 'next').mockReturnValue(deferred.promise);

    player.next();
    await flush();
    expect(spy).toHaveBeenCalledTimes(1);
    player.next();
    player.next();
    player.next();
    player.next();
    expect(player.queue.current?.id).toBe('r6');

    player.next();
    expect(player.radioWaiting).toBe(true);
    const pauses = audio.pauseCount;
    player.next();
    expect(audio.pauseCount).toBe(pauses);

    deferred.resolve([item('r7')]);
    await flush();

    expect(player.radioWaiting).toBe(false);
    expect(player.queue.current?.id).toBe('r7');
    expect(vendor.acquireRequests).toEqual([{ ids: ['r7'], priority: 'play' }]);
  });
});

describe('abandoning skipped acquisitions', () => {
  it('abandons a waiting remote song skipped over', async () => {
    const { player, vendor, states } = rig();
    states.set('a', 'remote');
    vendor.acquisitions = [{ id: 'ac_a', targetId: 'a', state: 'downloading', priority: 'play' }];
    player.play(items('a', 'b', 'c'), 0);
    await flush();

    player.jump(2);
    await flush();

    expect(vendor.abandoned).toEqual(['ac_a']);
  });

  it('does not abandon the song that becomes next', async () => {
    const { player, vendor, states } = rig();
    states.set('a', 'remote');
    vendor.acquisitions = [{ id: 'ac_a', targetId: 'a', state: 'downloading', priority: 'play' }];
    player.play(items('b', 'a'), 1);
    await flush();

    player.previous();
    await flush();

    expect(vendor.abandoned).toEqual([]);
  });

  it('abandons an answer that arrives after the listener skipped', async () => {
    const { player, vendor, states } = rig();
    states.set('a', 'remote');
    vendor.hold = true;
    player.play(items('a', 'c'), 0);
    player.jump(1);
    vendor.acquisitions = [{ id: 'ac_a', targetId: 'a', state: 'downloading', priority: 'play' }];
    vendor.releaseAcquire('a');
    await flush();

    expect(vendor.abandoned).toEqual(['ac_a']);
  });

  it('abandons a fast-start stream when the listener moves on', async () => {
    const { player, vendor, states } = rig();
    states.set('a', 'remote');
    vendor.acquisitions = [
      {
        id: 'ac_a',
        targetId: 'a',
        state: 'downloading',
        priority: 'play',
        percent: 10,
        fastStart: true
      }
    ];
    player.play(items('a', 'b'), 0);
    await flush();

    player.next();
    await flush();

    expect(vendor.abandoned).toEqual(['ac_a']);
  });

  it('does not abandon a stored song or a stopped request', async () => {
    const { player, vendor, states } = rig();
    player.play(items('a', 'b'), 0);
    await flush();
    player.next();
    await flush();
    expect(vendor.abandoned).toEqual([]);

    states.set('x', 'remote');
    vendor.acquisitions = [{ id: 'ac_x', targetId: 'x', state: 'downloading', priority: 'play' }];
    player.play(items('x'), 0);
    await flush();
    player.stop();
    await flush();
    expect(vendor.abandoned).toEqual([]);
  });

  it('tracks the acquisition id from a server event', async () => {
    const { player, vendor, streams, states } = rig();
    states.set('a', 'remote');
    player.play(items('a', 'b'), 0);
    await flush();
    streams.emit(
      acquisitionEvent({
        acquisitionId: 'ac_live',
        targetId: 'a',
        state: 'downloading',
        priority: 'play',
        percent: 20
      })
    );

    player.jump(1);
    await flush();

    expect(vendor.abandoned).toEqual(['ac_live']);
  });
});

describe('warming the next song', () => {
  it('preloads the next cover and lyrics and focuses a remote radio item', async () => {
    const { player, radio, states, lyrics, covers, focused } = rig();
    const queueItems = [
      item('a', { coverArt: 'ca' }),
      item('b', { coverArt: 'cb' }),
      item('c', { coverArt: 'cc' })
    ];
    player.play(queueItems, 0);
    expect(lyrics).toContain('b');
    expect(covers).toContain('cb');
    expect(focused).toEqual([]);

    player.next();
    expect(lyrics).toContain('c');
    expect(covers).toContain('cc');

    states.set('r2', 'remote');
    radio.startResult = {
      ...stationResult(),
      items: [
        item('r1'),
        item('r2', { coverArt: 'cr2' }),
        item('r3'),
        item('r4'),
        item('r5'),
        item('r6')
      ]
    };
    await player.startRadio({ kind: 'artist', id: 'ar_1' });

    expect(lyrics).toContain('r2');
    expect(covers).toContain('cr2');
    expect(focused).toEqual(['r2']);
  });
});
