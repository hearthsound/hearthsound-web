/**
 * Tests for the player: the stream it loads, the play it reports, the queue it
 * declares, the failure it retries and the playback it brings back.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  acquisitionEvent,
  availabilityEvent,
  FakeEventStream,
  prefetchEvent,
  upgradedEvent
} from '#lib/testing/event-stream';
import { FakeAudio, FakeCrossfader, FakeStorage, FakeVendor } from '#lib/testing/player';
import { AvailabilityStore } from '#lib/stores/availability.svelte';
import { ToastStore } from '#lib/stores/toasts.svelte';
import { SubsonicError } from '#lib/subsonic/client';
import type { QueueItem } from './queue.svelte';
import { clientName, CLIENT_NAME_KEY } from './client';
import { PREFETCH_DELAY_MS, QUEUE_DECLARE_DELAY_MS } from './declaration';
import { fetchView, playDisc } from './fetch';
import { Player } from './player.svelte';
import type { RecentSource } from '#lib/recent/api';
import type { AttachGrowing } from './growing';
import { readStoredPlayback } from './restore';
import type { PlaybackStorage } from './restore';
import { parsePlayerSettings, playerSettingsKey } from './settings';
import { scrobbleThresholdReached, SCROBBLE_FLOOR_SECS } from './scrobble';

/** The client instance name the tests run under. */
const CLIENT = 'hearthsound-web-00000000';

/** The account the tests keep playback and choices for. */
const USER = 'us_1';

/**
 * Builds a queue item.
 *
 * @param id The track's id.
 * @param overrides The fields to change.
 * @returns The item.
 */
function item(id: string, overrides: Partial<QueueItem> = {}): QueueItem {
  return { id, title: id, ...overrides };
}

/** A player over scripted doubles. */
interface Rig {
  player: Player;
  audio: FakeAudio;
  handoff: FakeAudio;
  crossfader: FakeCrossfader;
  vendor: FakeVendor;
  streams: FakeEventStream;
  toasts: ToastStore;
  states: AvailabilityStore;
  focused: string[];
  refocused: string[];
  recent: RecentSource[];
}

/**
 * Builds a player over fake doubles.
 *
 * @param storage The playback storage, when a test inspects it.
 * @param handoff The element the handoff loads, when a test scripts it.
 * @returns The player and the doubles it drives.
 */
function rig(
  storage?: PlaybackStorage | null,
  handoff = new FakeAudio(),
  attachGrowing?: AttachGrowing
): Rig {
  const audio = new FakeAudio();
  const crossfader = new FakeCrossfader();
  const vendor = new FakeVendor();
  const streams = new FakeEventStream();
  const toasts = new ToastStore();
  const states = new AvailabilityStore();
  const focused: string[] = [];
  const refocused: string[] = [];
  const recent: RecentSource[] = [];
  const player = new Player({
    audio,
    createAudio: () => handoff,
    crossfader,
    api: vendor,
    events: streams,
    client: CLIENT,
    toasts,
    availability: states,
    storage,
    attachGrowing,
    prewarm: {
      focus: (id) => focused.push(id),
      refocus: (id) => refocused.push(id)
    },
    recent: (source) => {
      recent.push(source);
    }
  });
  return {
    player,
    audio,
    handoff,
    crossfader,
    vendor,
    streams,
    toasts,
    states,
    focused,
    refocused,
    recent
  };
}

describe('scrobble threshold', () => {
  it('records a play at half the track', () => {
    expect(scrobbleThresholdReached(49, 100)).toBe(false);
    expect(scrobbleThresholdReached(50, 100)).toBe(true);
    expect(scrobbleThresholdReached(60, 100)).toBe(true);
  });

  it('records a long track at the floor instead', () => {
    expect(scrobbleThresholdReached(SCROBBLE_FLOOR_SECS - 1, 3600)).toBe(false);
    expect(scrobbleThresholdReached(SCROBBLE_FLOOR_SECS, 3600)).toBe(true);
  });

  it('holds a track of unknown length to the floor', () => {
    expect(scrobbleThresholdReached(SCROBBLE_FLOOR_SECS, Number.NaN)).toBe(true);
    expect(scrobbleThresholdReached(SCROBBLE_FLOOR_SECS, 0)).toBe(true);
  });
});

describe('client name', () => {
  it('is one name per tab', () => {
    const storage = new FakeStorage();

    const first = clientName(storage as unknown as Storage);
    const second = clientName(storage as unknown as Storage);

    expect(first).toMatch(/^hearthsound-web-[0-9a-f]{8}$/);
    expect(second).toBe(first);
    expect(storage.getItem(CLIENT_NAME_KEY)).toBe(first);
  });

  it('is generated even without a storage', () => {
    expect(clientName(null)).toMatch(/^hearthsound-web-[0-9a-f]{8}$/);
  });
});

describe('player settings', () => {
  it('reads the stored volume and mute, falling back when unreadable', () => {
    const defaults = { volume: 1, muted: false, shuffle: false, repeat: 'off' };
    expect(parsePlayerSettings(null)).toEqual(defaults);
    expect(parsePlayerSettings('not json')).toEqual(defaults);
    expect(parsePlayerSettings('{"shuffle":true,"repeat":"song"}')).toEqual({
      ...defaults,
      shuffle: true,
      repeat: 'song'
    });
    expect(parsePlayerSettings('{"repeat":"forever"}').repeat).toBe('off');
    expect(parsePlayerSettings('{"volume":2,"muted":"yes"}')).toEqual(defaults);
    expect(parsePlayerSettings('{"volume":0.35,"muted":true}')).toEqual({
      ...defaults,
      volume: 0.35,
      muted: true
    });
  });

  it('stores the volume and mute for the signed-in account and applies them next time', () => {
    const storage = new FakeStorage();
    const first = rig(storage);
    first.player.restorePlayback(USER);
    first.player.setVolume(0.4);
    first.player.toggleMute();

    expect(JSON.parse(storage.getItem(playerSettingsKey(USER)) ?? 'null')).toMatchObject({
      volume: 0.4,
      muted: true
    });

    const next = rig(storage);
    next.player.restorePlayback(USER);
    expect(next.player.volume).toBe(0.4);
    expect(next.player.muted).toBe(true);
    expect(next.audio.volume).toBe(0.4);
    expect(next.audio.muted).toBe(true);
  });

  it('keeps the volume and modes of two accounts on one browser apart', () => {
    const storage = new FakeStorage();
    const { player } = rig(storage);

    player.restorePlayback('us_1');
    player.setVolume(0.25);
    player.cycleRepeat();

    player.restorePlayback('us_2');
    expect(player.volume).toBe(1);
    expect(player.repeat).toBe('off');

    player.restorePlayback('us_1');
    expect(player.volume).toBe(0.25);
    expect(player.repeat).toBe('all');
  });

  it('writes nothing for a browser with no account', () => {
    const storage = new FakeStorage();

    rig(storage).player.setVolume(0.3);

    expect(storage.length).toBe(0);
  });

  it('removes the browser-wide key of the old releases instead of adopting it', () => {
    const storage = new FakeStorage();
    storage.setItem('hearthsound.player', '{"volume":0.1,"repeat":"song"}');
    const { player } = rig(storage);

    player.restorePlayback(USER);

    expect(player.volume).toBe(1);
    expect(player.repeat).toBe('off');
    expect(storage.getItem('hearthsound.player')).toBeNull();
  });

  it('keeps the volume when the output is muted', () => {
    const { player, audio } = rig();
    player.setVolume(0.4);

    player.toggleMute();
    expect(player.muted).toBe(true);
    expect(player.volume).toBe(0.4);
    expect(audio.muted).toBe(true);
    expect(audio.volume).toBe(0.4);

    player.toggleMute();
    expect(player.muted).toBe(false);
    expect(player.volume).toBe(0.4);
    expect(audio.volume).toBe(0.4);
  });

  it('unmutes when the volume changes', () => {
    const { player, audio } = rig();
    player.toggleMute();
    expect(audio.muted).toBe(true);

    player.setVolume(0.6);

    expect(player.muted).toBe(false);
    expect(audio.muted).toBe(false);
    expect(audio.volume).toBe(0.6);
  });

  it('clamps the volume into the range the element takes', () => {
    const { player, audio } = rig();

    player.setVolume(2);
    expect(player.volume).toBe(1);
    expect(audio.volume).toBe(1);

    player.setVolume(-1);
    expect(player.volume).toBe(0);
    expect(audio.volume).toBe(0);
  });
});

describe('player', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('loads the stream of the current track and reports it as playing', () => {
    const { player, audio, vendor } = rig();

    player.play([item('tr_1', { contentType: 'audio/flac' })], 0);

    const url = new URL(audio.src, 'http://localhost');
    expect(url.pathname).toBe('/rest/stream');
    expect(url.searchParams.get('id')).toBe('tr_1');
    expect(url.searchParams.get('format')).toBe('raw');
    expect(audio.playCount).toBe(1);
    expect(player.playing).toBe(true);
    expect(vendor.scrobbles).toEqual([
      { id: 'tr_1', submission: false, startedAtMs: expect.any(Number) }
    ]);
  });

  it('reports the play once, when the threshold is reached', async () => {
    const { player, audio, vendor } = rig();
    player.play([item('tr_1')], 0);
    audio.duration = 100;

    audio.currentTime = 49;
    audio.emit('timeupdate');
    expect(vendor.scrobbles).toHaveLength(1);

    audio.currentTime = 50;
    audio.emit('timeupdate');
    audio.currentTime = 90;
    audio.emit('timeupdate');
    await Promise.resolve();
    await Promise.resolve();

    expect(vendor.scrobbles).toEqual([
      { id: 'tr_1', submission: false, startedAtMs: expect.any(Number) },
      { id: 'tr_1', submission: true, startedAtMs: expect.any(Number) }
    ]);
  });

  it('reports the playback starting, playing and then stopped', async () => {
    const { player, audio, vendor } = rig();
    player.play([item('tr_1')], 0);
    await Promise.resolve();
    await Promise.resolve();

    expect(vendor.reports).toEqual([
      { mediaId: 'tr_1', state: 'starting', positionMs: 0, ignoreScrobble: true },
      { mediaId: 'tr_1', state: 'playing', positionMs: 0, ignoreScrobble: false }
    ]);

    audio.duration = 200;
    audio.currentTime = 30;
    audio.emit('timeupdate');
    player.toggle();
    expect(vendor.reports.at(-1)).toEqual({
      mediaId: 'tr_1',
      state: 'stopped',
      positionMs: 30_000,
      ignoreScrobble: true
    });

    audio.currentTime = 44;
    player.stop();
    // The report names where playback was, which is what the server's session
    // needs; the element goes back to the start afterwards.
    expect(vendor.reports.at(-1)).toEqual({
      mediaId: 'tr_1',
      state: 'stopped',
      positionMs: 30_000,
      ignoreScrobble: true
    });
  });

  it('reports the end of a queue as stopped before moving on', async () => {
    const { player, audio, vendor } = rig();
    player.play([item('tr_1')], 0);
    audio.duration = 200;

    audio.emit('ended');
    await Promise.resolve();

    expect(vendor.reports.filter((report) => report.state === 'stopped')).toEqual([
      {
        mediaId: 'tr_1',
        state: 'stopped',
        positionMs: player.positionSecs * 1000,
        ignoreScrobble: true
      }
    ]);
  });

  it('retries a refused submission on the next one, with its start time', async () => {
    const { player, audio, vendor } = rig();
    vendor.scrobbleFailures = 1;
    const started = Date.now();
    player.play([item('tr_1')], 0);
    audio.duration = 100;

    audio.currentTime = 60;
    audio.emit('timeupdate');
    await Promise.resolve();
    await Promise.resolve();
    expect(vendor.scrobbles.filter((entry) => entry.submission)).toEqual([]);

    // The next play is the moment the refused one is sent again.
    player.play([item('tr_2')], 0);
    audio.duration = 100;
    audio.currentTime = 60;
    audio.emit('timeupdate');
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    const submitted = vendor.scrobbles.filter((entry) => entry.submission);
    expect(submitted.map((entry) => entry.id)).toEqual(['tr_1', 'tr_2']);
    expect(submitted[0].startedAtMs).toBeGreaterThanOrEqual(started);
  });

  it('drops a play after three attempts and says so', async () => {
    const { player, audio, vendor, toasts } = rig();
    vendor.scrobbleFailures = 10;
    player.play([item('tr_1')], 0);
    audio.duration = 100;

    // Each further threshold submission makes one more attempt at the play
    // waiting behind it; the fourth attempt drops it.
    for (let attempt = 0; attempt < 4; attempt += 1) {
      audio.currentTime = 60;
      audio.emit('timeupdate');
      await Promise.resolve();
      await Promise.resolve();
      if (attempt < 3) {
        player.play([item(`tr_${attempt + 2}`)], 0);
        audio.duration = 100;
      }
    }

    expect(toasts.items.map((toast) => toast.message)).toContain(
      'Could not record the play of tr_1.'
    );
    expect(vendor.scrobbles.filter((entry) => entry.submission)).toEqual([]);
  });

  it('declares the queue and looks ahead at the next items', async () => {
    const { player, vendor } = rig();

    player.play([item('tr_1'), item('tr_2'), item('tr_3'), item('tr_4'), item('tr_5')], 0);
    expect(vendor.declarations).toEqual([]);

    await vi.advanceTimersByTimeAsync(QUEUE_DECLARE_DELAY_MS);

    expect(vendor.declarations).toEqual([
      { current: 'tr_1', next: ['tr_2', 'tr_3', 'tr_4', 'tr_5'], client: CLIENT }
    ]);
    expect(vendor.availabilityReads).toEqual([]);

    await vi.advanceTimersByTimeAsync(PREFETCH_DELAY_MS);

    expect(vendor.availabilityReads).toEqual([['tr_2', 'tr_3', 'tr_4']]);
  });

  it('declares a queue that changed again once, with its latest shape', async () => {
    const { player, vendor } = rig();

    player.play([item('tr_1'), item('tr_2')], 0);
    await vi.advanceTimersByTimeAsync(QUEUE_DECLARE_DELAY_MS / 2);
    player.append([item('tr_3')]);
    await vi.advanceTimersByTimeAsync(QUEUE_DECLARE_DELAY_MS);

    expect(vendor.declarations).toEqual([
      { current: 'tr_1', next: ['tr_2', 'tr_3'], client: CLIENT }
    ]);
  });

  it('declares nothing while the queue has no next track', async () => {
    const { player, vendor } = rig();

    player.play([item('tr_1')], 0);
    await vi.advanceTimersByTimeAsync(QUEUE_DECLARE_DELAY_MS + PREFETCH_DELAY_MS);

    expect(vendor.declarations).toEqual([]);
    expect(vendor.availabilityReads).toEqual([]);
  });

  it('fills the prefetch state of the upcoming items', async () => {
    const { player, vendor } = rig();
    vendor.availability = [
      { id: 'tr_2', state: 'acquiring', inLibrary: false, acquisitionId: 'ac_1' }
    ];

    player.play([item('tr_1'), item('tr_2')], 0);
    await vi.advanceTimersByTimeAsync(QUEUE_DECLARE_DELAY_MS + PREFETCH_DELAY_MS);

    expect(player.prefetch.stateFor('tr_2').acquisitionId).toBe('ac_1');
    expect(player.prefetch.stateFor('tr_2').availability).toBe('acquiring');
  });

  it('retries a stored file once as a transcode, then retries twice before giving up', async () => {
    const { player, audio, toasts } = rig();
    player.play([item('tr_1', { contentType: 'audio/flac', title: 'One' })], 0);

    audio.emit('error');

    const retried = new URL(audio.src, 'http://localhost');
    expect(retried.searchParams.get('format')).toBe('mp3');
    expect(retried.searchParams.get('maxBitRate')).toBe('320');
    expect(audio.playCount).toBe(2);
    expect(toasts.items).toEqual([]);

    audio.emit('error');
    expect(player.recovering).toBe(true);
    expect(toasts.items).toEqual([]);
    await vi.advanceTimersByTimeAsync(500);
    expect(audio.playCount).toBe(3);

    audio.emit('error');
    await vi.advanceTimersByTimeAsync(2000);
    expect(audio.playCount).toBe(4);

    audio.emit('error');

    expect(player.recovering).toBe(false);
    expect(player.streamFailure).toBe(true);
    expect(toasts.items.map((toast) => toast.message)).toEqual(['Could not play One.']);
  });

  it('stops at the end of the queue instead of wrapping around', () => {
    const { player, audio } = rig();
    player.play([item('tr_1'), item('tr_2')], 0);

    player.next();
    expect(player.queue.current?.id).toBe('tr_2');

    const pauses = audio.pauseCount;
    player.next();

    expect(player.queue.current?.id).toBe('tr_2');
    expect(audio.pauseCount).toBe(pauses + 1);
  });

  it('cycles repeat from off to all to song and back to off', () => {
    const { player } = rig();
    expect(player.repeat).toBe('off');

    player.cycleRepeat();
    expect(player.repeat).toBe('all');
    player.cycleRepeat();
    expect(player.repeat).toBe('song');
    player.cycleRepeat();
    expect(player.repeat).toBe('off');
  });

  it('wraps to the first track when the queue repeats', () => {
    const { player, audio } = rig();
    player.play([item('tr_1'), item('tr_2')], 0);
    player.cycleRepeat();

    player.next();
    expect(player.queue.current?.id).toBe('tr_2');

    player.next();
    expect(player.queue.current?.id).toBe('tr_1');
    expect(new URL(audio.src, 'http://localhost').searchParams.get('id')).toBe('tr_1');
  });

  it('wraps when the last track ends while the queue repeats', () => {
    const { player, audio } = rig();
    player.play([item('tr_1'), item('tr_2')], 1);
    player.cycleRepeat();
    const plays = audio.playCount;

    audio.emit('ended');

    expect(player.queue.current?.id).toBe('tr_1');
    expect(audio.playCount).toBe(plays + 1);
  });

  it('plays the same track again when it ends while one song repeats', () => {
    const { player, audio } = rig();
    player.play([item('tr_1'), item('tr_2')], 0);
    player.cycleRepeat();
    player.cycleRepeat();
    const plays = audio.playCount;

    audio.emit('ended');

    expect(player.queue.current?.id).toBe('tr_1');
    expect(new URL(audio.src, 'http://localhost').searchParams.get('id')).toBe('tr_1');
    expect(audio.playCount).toBe(plays + 1);
  });

  it('moves on with Next and Previous while one song repeats', () => {
    const { player } = rig();
    player.play([item('tr_1'), item('tr_2')], 0);
    player.cycleRepeat();
    player.cycleRepeat();

    player.next();
    expect(player.queue.current?.id).toBe('tr_2');

    player.previous();
    expect(player.queue.current?.id).toBe('tr_1');
  });

  it('keeps repeating one song after another song is chosen', () => {
    const { player, audio } = rig();
    player.play([item('tr_1'), item('tr_2')], 0);
    player.cycleRepeat();
    player.cycleRepeat();

    player.play([item('tr_3'), item('tr_4')], 0);
    audio.emit('ended');

    expect(player.repeat).toBe('song');
    expect(player.queue.current?.id).toBe('tr_3');
  });

  it('remembers shuffle and the repeat mode across restarts', () => {
    const storage = new FakeStorage();
    const first = rig(storage);
    first.player.restorePlayback(USER);
    first.player.toggleShuffle();
    first.player.cycleRepeat();

    const next = rig(storage);
    next.player.restorePlayback(USER);
    expect(next.player.shuffle).toBe(true);
    expect(next.player.repeat).toBe('all');
  });

  it('shuffles the upcoming tracks through the player and restores them', () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    const { player } = rig();
    player.play([item('a'), item('b'), item('c'), item('d')], 0);

    player.toggleShuffle();
    expect(player.shuffle).toBe(true);
    expect(player.queue.items.map((entry) => entry.id)).toEqual(['a', 'c', 'd', 'b']);

    player.toggleShuffle();
    expect(player.shuffle).toBe(false);
    expect(player.queue.items.map((entry) => entry.id)).toEqual(['a', 'b', 'c', 'd']);
    random.mockRestore();
  });

  it('restarts the current track past the restart point and steps back before it', () => {
    const { player, audio } = rig();
    player.play([item('tr_1'), item('tr_2')], 1);

    audio.currentTime = 30;
    player.previous();
    expect(player.queue.current?.id).toBe('tr_2');
    expect(new URL(audio.src, 'http://localhost').searchParams.get('id')).toBe('tr_2');

    audio.currentTime = 1;
    player.previous();

    expect(player.queue.current?.id).toBe('tr_1');
    expect(new URL(audio.src, 'http://localhost').searchParams.get('id')).toBe('tr_1');
  });

  it('moves playback to a position inside the track', () => {
    const { player, audio } = rig();
    player.play([item('tr_1')], 0);
    audio.duration = 100;

    player.seek(130);
    expect(audio.currentTime).toBe(100);

    player.seek(-5);
    expect(audio.currentTime).toBe(0);
  });

  it('asks for a track the server does not hold and plays it once it is there', async () => {
    const { player, audio, vendor, streams, states } = rig();
    vendor.acquisitions = [
      {
        id: 'ac_1',
        targetId: 'tr_9',
        state: 'downloading',
        priority: 'play',
        percent: 40
      }
    ];
    states.set('tr_9', 'remote');

    player.play([item('tr_9', { title: 'Catalog Song' })], 0);
    expect(player.progress).toBe('Searching sources');

    await vi.advanceTimersByTimeAsync(0);

    expect(audio.playCount).toBe(0);
    expect(vendor.acquireRequests).toEqual([{ ids: ['tr_9'], priority: 'play' }]);
    expect(player.acquiringId).toBe('tr_9');
    expect(player.progress).toBe('Downloading 40%');

    streams.emit(availabilityEvent('tr_9', 'local'));

    expect(audio.playCount).toBe(1);
    const url = new URL(audio.src, 'http://localhost');
    expect(url.searchParams.get('id')).toBe('tr_9');
    expect(player.progress).toBeNull();
    await vi.advanceTimersByTimeAsync(QUEUE_DECLARE_DELAY_MS);
  });

  it('plays what the server already has without asking for it', () => {
    const { player, audio, vendor, states } = rig();
    states.set('tr_1', 'cached');

    player.play([item('tr_1')], 0);

    expect(vendor.acquireRequests).toEqual([]);
    expect(audio.playCount).toBe(1);
  });

  it('retries a failed acquisition once, then reports it and plays nothing', async () => {
    const { player, audio, vendor, streams, states, toasts } = rig();
    states.set('x_deezer_t_1', 'remote');

    player.play([item('x_deezer_t_1', { title: 'Catalog Song' })], 0);
    await vi.advanceTimersByTimeAsync(0);
    expect(vendor.acquireRequests).toEqual([{ ids: ['x_deezer_t_1'], priority: 'play' }]);
    const failed = acquisitionEvent({
      acquisitionId: 'ac_1',
      targetId: 'x_deezer_t_1',
      state: 'failed',
      priority: 'play',
      failureReason: 'all-candidates-failed'
    });
    streams.emit(failed);
    expect(player.progress).toBe('Searching sources');
    expect(toasts.items).toEqual([]);

    await vi.advanceTimersByTimeAsync(500);
    expect(vendor.acquireRequests).toEqual([
      { ids: ['x_deezer_t_1'], priority: 'play' },
      { ids: ['x_deezer_t_1'], priority: 'play', retry: true }
    ]);
    streams.emit(failed);

    expect(player.progress).toBe('Could not get this song: every source failed.');
    expect(audio.playCount).toBe(0);
    expect(toasts.items.map((toast) => toast.message)).toEqual([
      'Could not get this song: every source failed.'
    ]);
  });

  it('does not jump to a track the user asked for after the queue moved on', () => {
    const { player, audio, streams, states } = rig();
    states.set('x_deezer_t_1', 'remote');
    player.play([item('x_deezer_t_1'), item('tr_2')], 0);

    player.play([item('tr_2')], 0);
    streams.emit(availabilityEvent('x_deezer_t_1', 'local'));

    const url = new URL(audio.src, 'http://localhost');
    expect(url.searchParams.get('id')).toBe('tr_2');
    expect(audio.playCount).toBe(1);
  });

  it('keeps the prefetch state of the queue up to date from the stream', () => {
    const { player, streams } = rig();
    player.play([item('tr_1'), item('tr_2')], 0);

    streams.emit(prefetchEvent('tr_2', 'started', CLIENT));
    expect(player.prefetch.stateFor('tr_2').prefetch).toBe('started');

    streams.emit(availabilityEvent('tr_2', 'local'));
    expect(player.prefetch.stateFor('tr_2').availability).toBe('local');
  });

  it('starts nothing when the bar is pressed during a remote acquisition', () => {
    const { player, audio, states } = rig();
    states.set('tr_b', 'remote');
    player.play([item('tr_a', { durationSecs: 200 }), item('tr_b', { durationSecs: 200 })], 0);
    const source = audio.src;
    const plays = audio.playCount;

    player.next();
    expect(player.queue.current?.id).toBe('tr_b');

    player.toggle();

    expect(audio.playCount).toBe(plays);
    expect(audio.src).toBe(source);
    expect(new URL(audio.src, 'http://localhost').searchParams.get('id')).toBe('tr_a');
  });

  it('does not store the previous track clock for the item being acquired', () => {
    const storage = new FakeStorage();
    const { player, audio, states } = rig(storage);
    states.set('tr_b', 'remote');
    player.restorePlayback(USER);
    player.play([item('tr_a', { durationSecs: 200 }), item('tr_b', { durationSecs: 200 })], 0);
    audio.currentTime = 30;
    audio.emit('timeupdate');

    player.next();
    audio.currentTime = 40;
    audio.emit('pause');
    audio.emit('timeupdate');

    const playback = readStoredPlayback(storage, USER);
    expect(playback?.positionSecs).toBe(0);
    expect(playback?.currentIndex).toBe(1);
    expect(playback?.items[1].id).toBe('tr_b');
  });

  it('scrobbles and retries with the track id the queue asked for', async () => {
    const { player, audio, vendor, streams, states } = rig();
    states.set('tr_1', 'remote');
    vendor.acquisitions = [
      { id: 'ac_1', targetId: 'tr_1', state: 'downloading', priority: 'play', percent: 10 }
    ];
    player.play(
      [item('tr_1', { title: 'Catalog Song', contentType: 'audio/flac', durationSecs: 200 })],
      0
    );
    await vi.advanceTimersByTimeAsync(0);

    streams.emit(availabilityEvent('tr_1', 'local'));
    expect(new URL(audio.src, 'http://localhost').searchParams.get('id')).toBe('tr_1');

    audio.duration = 200;
    audio.currentTime = 100;
    audio.emit('timeupdate');
    await Promise.resolve();
    await Promise.resolve();

    expect(vendor.scrobbles).toEqual([
      { id: 'tr_1', submission: false, startedAtMs: expect.any(Number) },
      { id: 'tr_1', submission: true, startedAtMs: expect.any(Number) }
    ]);

    audio.emit('error');
    const resumed = new URL(audio.src, 'http://localhost');
    expect(resumed.searchParams.get('id')).toBe('tr_1');
    expect(resumed.searchParams.get('format')).toBe('mp3');
    expect(resumed.searchParams.get('timeOffset')).toBe('100.000');

    audio.emit('error');
    expect(player.recovering).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(new URL(audio.src, 'http://localhost').searchParams.get('timeOffset')).toBe('100.000');
    audio.emit('error');
    await vi.advanceTimersByTimeAsync(2000);
    audio.emit('error');

    expect(new URL(audio.src, 'http://localhost').searchParams.get('id')).toBe('tr_1');
    expect(player.streamFailure).toBe(true);
    expect(vendor.scrobbles).toEqual([
      { id: 'tr_1', submission: false, startedAtMs: expect.any(Number) },
      { id: 'tr_1', submission: true, startedAtMs: expect.any(Number) }
    ]);
  });

  it('shows the new track own length while it is acquired', () => {
    const { player, audio, states } = rig();
    states.set('tr_b', 'remote');
    player.play([item('tr_a', { durationSecs: 200 }), item('tr_b', { durationSecs: 300 })], 0);
    audio.currentTime = 10;
    audio.emit('timeupdate');
    expect(player.positionSecs).toBe(10);

    player.next();

    expect(player.positionSecs).toBe(0);
    expect(player.durationSecs).toBe(300);
    expect(player.playing).toBe(false);
  });

  it('offers a retry when a stream still fails after its retries, and streams it again on a retry', async () => {
    const { player, audio } = rig();
    player.play([item('tr_1', { title: 'One' })], 0);

    audio.emit('error');
    expect(player.recovering).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    audio.emit('error');
    await vi.advanceTimersByTimeAsync(2000);
    audio.emit('error');

    expect(player.streamFailure).toBe(true);
    expect(playDisc(fetchView(null, null, true), false)).toBe('retry');

    const plays = audio.playCount;
    player.retry();

    expect(audio.playCount).toBe(plays + 1);
    expect(player.streamFailure).toBe(false);
    expect(new URL(audio.src, 'http://localhost').searchParams.get('id')).toBe('tr_1');
  });

  it('cancels the acquisition the end of the queue would start later', async () => {
    const { player, audio, vendor, streams, states } = rig();
    states.set('x_deezer_1', 'remote');
    vendor.acquisitions = [
      { id: 'ac_1', targetId: 'tr_9', state: 'downloading', priority: 'play', percent: 20 }
    ];
    player.play([item('x_deezer_1', { title: 'Catalog Song' })], 0);
    await vi.advanceTimersByTimeAsync(0);

    player.next();

    expect(player.acquiringId).toBeNull();
    streams.emit(
      acquisitionEvent({
        acquisitionId: 'ac_1',
        targetId: 'tr_9',
        state: 'completed',
        priority: 'play'
      })
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(audio.playCount).toBe(0);
  });

  it('cancels the acquisition when playback is stopped', async () => {
    const { player, audio, vendor, streams, states } = rig();
    states.set('x_deezer_1', 'remote');
    vendor.acquisitions = [
      { id: 'ac_1', targetId: 'tr_9', state: 'downloading', priority: 'play', percent: 20 }
    ];
    player.play([item('x_deezer_1', { title: 'Catalog Song' })], 0);
    await vi.advanceTimersByTimeAsync(0);

    player.stop();

    expect(player.acquiringId).toBeNull();
    streams.emit(
      acquisitionEvent({
        acquisitionId: 'ac_1',
        targetId: 'tr_9',
        state: 'completed',
        priority: 'play'
      })
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(audio.playCount).toBe(0);
  });

  it('plays a fast-start file at once and crossfades to the lossless handoff', async () => {
    const { player, audio, handoff, crossfader, vendor, streams, states } = rig();
    states.set('tr_9', 'remote');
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

    player.play([item('tr_9', { title: 'Catalog Song', durationSecs: 200 })], 0);
    await vi.advanceTimersByTimeAsync(0);

    const fast = new URL(audio.src, 'http://localhost');
    expect(fast.pathname).toBe('/rest/stream');
    expect(fast.searchParams.get('format')).toBe('mp3');
    expect(fast.searchParams.get('maxBitRate')).toBe('320');
    expect(fast.searchParams.get('hearthsound')).toBe('1');
    expect(fast.searchParams.get('hsHandoff')).toBe('client');
    expect(player.progress).toBeNull();

    audio.currentTime = 10;
    audio.emit('timeupdate');
    const pauses = audio.pauseCount;
    streams.emit(upgradedEvent('tr_9', 'lossless', 2500));
    await vi.advanceTimersByTimeAsync(0);

    const lossless = new URL(handoff.src, 'http://localhost');
    expect(lossless.searchParams.get('id')).toBe('tr_9');
    expect(lossless.searchParams.get('format')).toBe('mp3');
    expect(lossless.searchParams.get('timeOffset')).toBe('12.500');
    expect(crossfader.calls).toEqual([
      { from: audio, to: handoff, durationSecs: expect.any(Number) }
    ]);
    expect(crossfader.released).toContain(audio);
    expect(audio.pauseCount).toBe(pauses + 1);
    expect(handoff.playCount).toBe(1);
    expect(player.playing).toBe(true);

    handoff.currentTime = 2;
    handoff.emit('timeupdate');
    expect(player.positionSecs).toBe(14.5);
    player.seek(20);
    expect(handoff.currentTime).toBe(7.5);
    expect(player.positionSecs).toBe(20);
  });

  it('crossfades a playing stored track to its replacement', async () => {
    const { player, audio, handoff, crossfader, states, streams } = rig();
    states.set('tr_1', 'local');
    player.play([item('tr_1', { title: 'Stored Song', contentType: 'audio/mpeg' })], 0);
    await vi.advanceTimersByTimeAsync(0);
    expect(player.playing).toBe(true);

    audio.currentTime = 30;
    audio.emit('timeupdate');
    streams.emit(upgradedEvent('tr_1', 'lossless', 1500, 'audio/flac'));
    await vi.advanceTimersByTimeAsync(0);

    const replacement = new URL(handoff.src, 'http://localhost');
    expect(replacement.searchParams.get('id')).toBe('tr_1');
    expect(replacement.searchParams.get('timeOffset')).toBe('31.500');
    expect(crossfader.calls).toEqual([
      { from: audio, to: handoff, durationSecs: expect.any(Number) }
    ]);
    expect(player.queue.current?.contentType).toBe('audio/flac');
    expect(player.playing).toBe(true);
  });

  it('reloads a paused stored track with the replacement content type', async () => {
    const { player, audio, handoff, states, streams } = rig();
    states.set('tr_1', 'local');
    player.play([item('tr_1', { contentType: 'audio/mpeg' })], 0);
    await vi.advanceTimersByTimeAsync(0);
    audio.currentTime = 30;
    player.toggle();
    expect(player.playing).toBe(false);
    const before = audio.src;

    streams.emit(upgradedEvent('tr_1', 'lossless', 1500, 'audio/flac'));
    await vi.advanceTimersByTimeAsync(0);
    expect(player.playing).toBe(false);
    expect(audio.src).toBe(before);
    expect(handoff.playCount).toBe(0);

    player.toggle();
    await vi.advanceTimersByTimeAsync(0);
    const url = new URL(audio.src, 'http://localhost');
    expect(url.searchParams.get('id')).toBe('tr_1');
    expect(url.searchParams.get('format')).toBe('raw');
    expect(audio.currentTime).toBe(31.5);
    expect(player.playing).toBe(true);
  });

  it('updates the content type of a queued upgrade without touching playback', async () => {
    const { player, audio, handoff, states, streams } = rig();
    states.set('tr_1', 'local');
    player.play(
      [item('tr_1', { contentType: 'audio/mpeg' }), item('tr_2', { contentType: 'audio/mpeg' })],
      0
    );
    await vi.advanceTimersByTimeAsync(0);

    streams.emit(upgradedEvent('tr_2', 'lossless', 0, 'audio/flac'));
    await vi.advanceTimersByTimeAsync(0);

    expect(player.queue.items[1].contentType).toBe('audio/flac');
    expect(handoff.playCount).toBe(0);
    expect(audio.paused).toBe(false);
  });

  it('falls back to the ordinary stream when a fast-start stream fails', async () => {
    const { player, audio, vendor, states } = rig();
    states.set('tr_9', 'remote');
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
    player.play([item('tr_9', { title: 'Catalog Song' })], 0);
    await vi.advanceTimersByTimeAsync(0);

    audio.emit('error');

    const fallback = new URL(audio.src, 'http://localhost');
    expect(fallback.searchParams.get('format')).toBe('mp3');
    expect(fallback.searchParams.get('hsHandoff')).toBeNull();
    expect(audio.playCount).toBe(2);
    expect(player.streamFailure).toBe(false);
  });

  it('reads a spent quota as the daily allowance, not as a missing permission', async () => {
    const { player, vendor, states, toasts } = rig();
    states.set('x_deezer_1', 'remote');
    vendor.failure = new SubsonicError({
      code: 50,
      message: 'User is not authorized for the given operation.',
      hearthsoundReason: 'quota-exceeded'
    });

    player.play([item('x_deezer_1', { title: 'Catalog Song' })], 0);
    await vi.advanceTimersByTimeAsync(0);

    expect(player.failureReason).toBe('quota-exceeded');
    expect(toasts.items.map((toast) => toast.message)).toEqual([
      'Could not get this song: your daily quota is used up.'
    ]);
  });

  it('resumes a failed stream at 60 seconds and submits one scrobble', async () => {
    const { player, audio, vendor } = rig();
    player.play([item('tr_1', { contentType: 'audio/flac', title: 'One', durationSecs: 200 })], 0);
    audio.currentTime = 60;
    audio.emit('timeupdate');
    expect(vendor.scrobbles).toHaveLength(1);

    audio.emit('error');
    const resumed = new URL(audio.src, 'http://localhost');
    expect(resumed.searchParams.get('format')).toBe('mp3');
    expect(resumed.searchParams.get('timeOffset')).toBe('60.000');
    expect(audio.currentTime).toBe(0);
    expect(player.positionSecs).toBe(60);

    audio.currentTime = 40;
    audio.emit('timeupdate');
    await Promise.resolve();
    await Promise.resolve();
    expect(vendor.scrobbles).toEqual([
      { id: 'tr_1', submission: false, startedAtMs: expect.any(Number) },
      { id: 'tr_1', submission: true, startedAtMs: expect.any(Number) }
    ]);

    audio.emit('error');
    await vi.advanceTimersByTimeAsync(500);
    audio.currentTime = 5;
    audio.emit('timeupdate');
    await Promise.resolve();
    await Promise.resolve();
    expect(vendor.scrobbles).toHaveLength(2);
    expect(player.positionSecs).toBe(105);
  });

  it('skips a failed song the queue moved to with no toast', async () => {
    const { player, audio, states, streams, toasts } = rig();
    states.set('tr_2', 'remote');
    player.play(
      [
        item('tr_1', { contentType: 'audio/flac' }),
        item('tr_2', { title: 'Two' }),
        item('tr_3', { contentType: 'audio/flac' })
      ],
      0
    );
    player.next();
    await vi.advanceTimersByTimeAsync(0);
    expect(player.queue.current?.id).toBe('tr_2');

    streams.emit(
      acquisitionEvent({
        acquisitionId: 'ac_1',
        targetId: 'tr_2',
        state: 'failed',
        priority: 'play',
        failureReason: 'no-candidates'
      })
    );

    expect(player.queue.current?.id).toBe('tr_3');
    expect(toasts.items).toEqual([]);
    expect(player.failureReason).toBeNull();
    expect(new URL(audio.src, 'http://localhost').searchParams.get('id')).toBe('tr_3');
  });

  it('keeps a picked song with Retry when its acquisition fails', async () => {
    const { player, audio, states, streams, toasts } = rig();
    states.set('tr_1', 'remote');
    player.play([item('tr_1', { title: 'One' })], 0);
    await vi.advanceTimersByTimeAsync(0);

    streams.emit(
      acquisitionEvent({
        acquisitionId: 'ac_1',
        targetId: 'tr_1',
        state: 'failed',
        priority: 'play',
        failureReason: 'no-candidates'
      })
    );

    expect(player.queue.current?.id).toBe('tr_1');
    expect(player.failureReason).toBe('no-candidates');
    expect(audio.playCount).toBe(0);
    expect(toasts.items.map((toast) => toast.message)).toEqual([
      'Could not get this song: no source has it.'
    ]);
  });

  it('stops skipping after three songs in a row fail before playing', async () => {
    const { player, states, streams, toasts } = rig();
    const ids = ['tr_1', 'tr_2', 'tr_3', 'tr_4', 'tr_5'];
    for (const id of ids) {
      states.set(id, 'remote');
    }
    player.play([item('tr_0', { contentType: 'audio/flac' }), ...ids.map((id) => item(id))], 0);
    player.next();

    for (const id of ['tr_1', 'tr_2', 'tr_3']) {
      await vi.advanceTimersByTimeAsync(0);
      expect(player.queue.current?.id).toBe(id);
      streams.emit(
        acquisitionEvent({
          acquisitionId: 'ac_1',
          targetId: id,
          state: 'failed',
          priority: 'play',
          failureReason: 'no-candidates'
        })
      );
    }
    expect(player.queue.current?.id).toBe('tr_4');

    await vi.advanceTimersByTimeAsync(0);
    streams.emit(
      acquisitionEvent({
        acquisitionId: 'ac_1',
        targetId: 'tr_4',
        state: 'failed',
        priority: 'play',
        failureReason: 'no-candidates'
      })
    );

    expect(player.queue.current?.id).toBe('tr_4');
    expect(player.failureReason).toBe('no-candidates');
    expect(toasts.items.map((toast) => toast.message)).toEqual([
      'Could not get this song: no source has it.'
    ]);
  });

  it('skips a stream the queue moved to after its retries', async () => {
    const { player, audio, toasts } = rig();
    player.play(
      [item('tr_1'), item('tr_2', { title: 'Two' }), item('tr_3', { title: 'Three' })],
      0
    );
    player.next();
    expect(player.queue.current?.id).toBe('tr_2');

    audio.emit('error');
    expect(player.recovering).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    audio.emit('error');
    await vi.advanceTimersByTimeAsync(2000);
    audio.emit('error');

    expect(player.queue.current?.id).toBe('tr_3');
    expect(player.streamFailure).toBe(false);
    expect(toasts.items).toEqual([]);
    expect(new URL(audio.src, 'http://localhost').searchParams.get('id')).toBe('tr_3');
  });

  it('cancels a recovering stream when the disc is pressed and stays paused', async () => {
    const { player, audio } = rig();
    player.play([item('tr_1', { title: 'One' })], 0);
    audio.currentTime = 12;
    audio.emit('timeupdate');

    audio.emit('error');
    expect(player.recovering).toBe(true);
    const plays = audio.playCount;

    player.toggle();

    expect(player.recovering).toBe(false);
    expect(player.playing).toBe(false);
    expect(player.positionSecs).toBe(12);
    await vi.advanceTimersByTimeAsync(3000);
    expect(audio.playCount).toBe(plays);
    expect(player.playing).toBe(false);
  });

  it('names the next song again when it is reported unavailable', () => {
    const { player, streams, refocused } = rig();
    player.play([item('tr_1'), item('tr_2')], 0);

    streams.emit(availabilityEvent('tr_2', 'unavailable'));

    expect(refocused).toEqual(['tr_2']);
  });

  it('records a picked play and records nothing for next or a restart', () => {
    const { player, recent } = rig();
    player.play([item('tr_1'), item('tr_2')], 0, { kind: 'album', id: 'al_1' });

    expect(recent).toEqual([{ kind: 'album', id: 'al_1' }]);
    player.next();
    player.previous();
    player.jump(1);

    expect(recent).toEqual([{ kind: 'album', id: 'al_1' }]);
  });
});

/** One scripted growing stream, with settable buffered bounds. */
interface FakeGrowingStream {
  /** The URL the player asked to grow. */
  url: string;
  /** Whether the stream was closed. */
  closed: boolean;
  /** The buffered start the fake reports. */
  start: number;
  /** The buffered end the fake reports. */
  end: number;
}

/**
 * Builds an attachGrowing fake that records each growing stream.
 *
 * @returns The fake and the streams it created.
 */
function growingRig(): { attach: AttachGrowing; streams: FakeGrowingStream[] } {
  const streams: FakeGrowingStream[] = [];
  const attach: AttachGrowing = (_element, url) => {
    const stream: FakeGrowingStream = { url, closed: false, start: 0, end: 0 };
    streams.push(stream);
    return {
      bufferedStart: () => stream.start,
      bufferedEnd: () => stream.end,
      close: () => {
        stream.closed = true;
      }
    };
  };
  return { attach, streams };
}

describe('growing streams', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Scripts one progressive acquisition for a remote track. */
  function progressiveVendor(vendor: FakeVendor): void {
    vendor.acquisitions = [
      {
        id: 'ac_1',
        targetId: 'tr_9',
        state: 'downloading',
        priority: 'play',
        percent: 10,
        progressive: true
      }
    ];
  }

  it('loads a progressive download through attachGrowing', async () => {
    const growing = growingRig();
    const { player, vendor, states } = rig(undefined, new FakeAudio(), growing.attach);
    states.set('tr_9', 'remote');
    progressiveVendor(vendor);

    player.play([item('tr_9', { title: 'Catalog Song', durationSecs: 200 })], 0);
    await vi.advanceTimersByTimeAsync(0);

    expect(growing.streams).toHaveLength(1);
    const url = new URL(growing.streams[0].url, 'http://localhost');
    expect(url.pathname).toBe('/rest/stream');
    expect(url.searchParams.get('format')).toBe('mp3');
    expect(url.searchParams.get('maxBitRate')).toBe('320');
    expect(url.searchParams.get('hearthsound')).toBe('1');
    expect(url.searchParams.get('hsHandoff')).toBe('client');
    expect(player.growing).toMatchObject({
      id: 'tr_9',
      kind: 'progressive',
      stored: false
    });
  });

  it('falls back to the plain element when attachGrowing returns null', async () => {
    const { player, audio, vendor, states } = rig(undefined, new FakeAudio(), () => null);
    states.set('tr_9', 'remote');
    progressiveVendor(vendor);

    player.play([item('tr_9', { title: 'Catalog Song', durationSecs: 200 })], 0);
    await vi.advanceTimersByTimeAsync(0);

    const url = new URL(audio.src, 'http://localhost');
    expect(url.searchParams.get('format')).toBe('mp3');
    expect(url.searchParams.get('hsHandoff')).toBe('client');
    expect(player.growing).toMatchObject({ id: 'tr_9', kind: 'progressive' });
  });

  it('clamps a seek beyond the received range while the file is still growing', async () => {
    const growing = growingRig();
    const { player, audio, vendor, states } = rig(undefined, new FakeAudio(), growing.attach);
    states.set('tr_9', 'remote');
    progressiveVendor(vendor);

    player.play([item('tr_9', { title: 'Catalog Song', durationSecs: 200 })], 0);
    await vi.advanceTimersByTimeAsync(0);
    const stream = growing.streams[0];
    stream.start = 0;
    stream.end = 30;
    audio.currentTime = 5;

    player.seek(60);

    expect(audio.currentTime).toBe(30);
    expect(player.positionSecs).toBe(30);
  });

  it('seeks into the stored stream once the stored file is ready', async () => {
    const growing = growingRig();
    const { player, audio, vendor, streams, states } = rig(
      undefined,
      new FakeAudio(),
      growing.attach
    );
    states.set('tr_9', 'remote');
    progressiveVendor(vendor);
    player.play([item('tr_9', { title: 'Catalog Song', durationSecs: 200 })], 0);
    await vi.advanceTimersByTimeAsync(0);

    streams.emit(availabilityEvent('tr_9', 'local'));
    await vi.advanceTimersByTimeAsync(0);
    expect(player.growing?.stored).toBe(true);

    player.seek(120);

    expect(player.growing).toBeNull();
    expect(growing.streams[0].closed).toBe(true);
    expect(audio.currentTime).toBe(120);
    const url = new URL(audio.src, 'http://localhost');
    expect(url.searchParams.get('format')).toBe('mp3');
    expect(url.searchParams.get('hsHandoff')).toBeNull();
  });

  it('treats an early ended on a growing stream as a failure', async () => {
    const growing = growingRig();
    const { player, audio, vendor, states } = rig(undefined, new FakeAudio(), growing.attach);
    states.set('tr_9', 'remote');
    progressiveVendor(vendor);
    player.play([item('tr_9', { title: 'Catalog Song', durationSecs: 200 })], 0);
    await vi.advanceTimersByTimeAsync(0);

    audio.currentTime = 150;
    audio.emit('ended');

    expect(player.growing).toBeNull();
    expect(player.streamFailure).toBe(false);
    const url = new URL(audio.src, 'http://localhost');
    expect(url.searchParams.get('format')).toBe('mp3');
    expect(url.searchParams.get('hsHandoff')).toBeNull();
    expect(audio.playCount).toBe(2);
  });

  it('reports the download percentage on the growing view', async () => {
    const growing = growingRig();
    const { player, vendor, streams, states } = rig(undefined, new FakeAudio(), growing.attach);
    states.set('tr_9', 'remote');
    progressiveVendor(vendor);
    player.play([item('tr_9', { title: 'Catalog Song', durationSecs: 200 })], 0);
    await vi.advanceTimersByTimeAsync(0);

    streams.emit(
      acquisitionEvent({
        acquisitionId: 'ac_1',
        targetId: 'tr_9',
        state: 'downloading',
        priority: 'play',
        percent: 42
      })
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(player.growing?.percent).toBe(42);
  });
});
