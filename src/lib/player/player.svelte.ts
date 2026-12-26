/**
 * The player.
 *
 * One audio element plays one track at a time from the queue. The player picks
 * the stream the browser can play, reports the play to the server when half the
 * track or four minutes have passed, publishes the browser's media session so
 * the system controls work, and declares the queue to the server so its
 * prefetch scheduler can look ahead. A stream that fails as a stored file is
 * retried once as a transcode; a failure after that is retried twice more, a
 * short wait apart, and only then offers the retry disc. An automatically
 * chosen song whose fetch or stream keeps failing is skipped, up to three in a
 * row; one the listener chose stays where it is with Retry.
 *
 * The queue holds the id the user asked for; the id that streams is the one the
 * player reports and retries, and it differs when the track had to be acquired
 * first. The element's events count only while it holds the current queue item,
 * so a previous stream stopping cannot write into the new track's clock.
 *
 * The side concerns live in their own modules: the media session in
 * `media-session.ts`, the queue declaration and its look-ahead in
 * `declaration.ts`, the stored choices in `settings.ts`, the playback a reload
 * brings back in `restore.ts`, and the queue the server keeps for another
 * device in `queue-sync.ts`.
 */
import type { ProgressState } from '#lib/labels';
import { writeAutoplay } from '#lib/account/playback';
import { availability } from '#lib/stores/availability.svelte';
import type { AvailabilityStore } from '#lib/stores/availability.svelte';
import { events, EVENTS_LOST_CODE } from '#lib/stores/events.svelte';
import type { EventOf, EventStream } from '#lib/stores/events.svelte';
import { toasts } from '#lib/stores/toasts.svelte';
import type { ToastStore } from '#lib/stores/toasts.svelte';
import { vendor } from '#lib/subsonic/vendor';
import type { VendorApi } from '#lib/subsonic/vendor';
import type { FailureReason, PlayQueue } from '#lib/subsonic/types';
import { RadioApiError, radioApi as defaultRadioApi } from '#lib/radio/api';
import type { RadioApi } from '#lib/radio/api';
import { recordRecent } from '#lib/recent/api';
import type { RecentSource } from '#lib/recent/api';
import { imageLoader } from '#lib/ui/image-loader';

import { AcquireFlow } from './acquire.svelte';
import type { AcquireMode } from './acquire.svelte';
import type { AudioLike } from './audio';
import { clientName } from './client';
import { HANDOFF_CROSSFADE_SECS, WebAudioCrossfader } from './crossfade';
import type { Crossfader } from './crossfade';
import { QueueDeclaration } from './declaration';
import { MediaSessionPublisher } from './media-session';
import { PrefetchTracker } from './prefetch.svelte';
import { prewarmer } from './prewarm';
import type { Prewarmer } from './prewarm';
import { QueueStore } from './queue.svelte';
import type { QueueItem } from './queue.svelte';
import { SavedQueueSync } from './queue-sync';
import {
  AUTOPLAY_SEEDS,
  RADIO_BATCH,
  RADIO_EXCLUDE_LIMIT,
  RADIO_LOOKAHEAD,
  seedKey
} from './radio';
import type { RadioSeed, RadioSession } from './radio';
import { preloadLyrics } from './lyrics-cache';
import {
  clearAllStoredPlayback,
  PLAYBACK_POSITION_WRITE_SECS,
  playbackStorage,
  readStoredPlayback,
  writeStoredPlayback
} from './restore';
import type { PlaybackStorage, StoredPlayback } from './restore';
import { SCROBBLE_ATTEMPTS, scrobbleThresholdReached } from './scrobble';
import {
  dropLegacySettings,
  parsePlayerSettings,
  readStoredSettings,
  REPEAT_CYCLE,
  writeStoredSettings
} from './settings';
import type { RepeatMode } from './settings';
import { attachMediaSource } from './growing';
import type { AttachGrowing, GrowingStream, GrowingView } from './growing';
import { coverArtUrl, handoffUrl, growingStreamUrl, streamSource, streamUrl } from './stream';
import type { StreamFormat } from './stream';

/** How early an `ended` event before the track's duration counts as a failed stream. */
const EARLY_END_SECS = 2;

/** The delays between automatic stream retries, in milliseconds. */
const STREAM_RETRY_DELAYS_MS = [500, 2000] as const;

/** How far past a retry's position playback must move to reset the retry count, in seconds. */
const STREAM_RETRY_RECOVERY_SECS = 10;

/** How many automatically chosen songs in a row may be skipped before stopping. */
const MAX_AUTO_SKIPS = 3;

/** The repeat modes radio mode cycles through: `all` is skipped. */
const RADIO_REPEAT_CYCLE: Readonly<Record<RepeatMode, RepeatMode>> = {
  off: 'song',
  song: 'off',
  all: 'off'
};

/** Options of a {@link Player}. */
export interface PlayerOptions {
  /** The queue to play; a fresh one when absent. */
  queue?: QueueStore;
  /** The audio element to drive; the player creates one on first use. */
  audio?: AudioLike;
  /** Builds the second element used to hand off to a lossless stream. */
  createAudio?: () => AudioLike;
  /** The crossfader that swaps playback between the two elements. */
  crossfader?: Crossfader;
  /** Attaches a growing stream through MSE; `null` falls back to a plain element. */
  attachGrowing?: AttachGrowing;
  /** The vendor calls to make. */
  api?: VendorApi;
  /** The event stream to follow. */
  events?: EventStream;
  /** The availability the player reads before it starts a track. */
  availability?: AvailabilityStore;
  /** The client instance name the server correlates queues by. */
  client?: string;
  /** The stack to report failures through. */
  toasts?: ToastStore;
  /**
   * Where the choices and the resumable playback are kept; the browser's local
   * storage when absent.
   */
  storage?: PlaybackStorage | null;
  /** The radio calls to make; the client's own radio API when absent. */
  radioApi?: RadioApi;
  /** The prewarmer the next song is named to. */
  prewarm?: Pick<Prewarmer, 'focus' | 'refocus'>;
  /** Records what the listener chose to play; the client's call when absent. */
  recent?: (source: RecentSource) => void | Promise<void>;
  /** The loaders that warm the next song's lyrics and cover. */
  preload?: {
    /**
     * Warms one song's lyrics.
     *
     * @param id The song's client id.
     * @returns Nothing.
     */
    lyrics(id: string): void;
    /**
     * Warms one cover image.
     *
     * @param coverArt The cover id.
     * @returns Nothing.
     */
    cover(coverArt: string): void;
  };
}

/** The client's player. */
export class Player {
  /** The queue the player walks through. */
  readonly queue: QueueStore;

  /** What the server is doing about each queued track. */
  readonly prefetch: PrefetchTracker;

  /** The client instance name the server correlates queues by. */
  readonly client: string;

  readonly #api: VendorApi;
  readonly #radioApi: RadioApi;
  readonly #prewarm: Pick<Prewarmer, 'focus' | 'refocus'>;
  readonly #recent: (source: RecentSource) => void | Promise<void>;
  readonly #preload: {
    lyrics(id: string): void;
    cover(coverArt: string): void;
  };
  readonly #toasts: ToastStore;
  readonly #availability: AvailabilityStore;
  readonly #storage: PlaybackStorage | null;
  readonly #acquire: AcquireFlow;
  readonly #declaration: QueueDeclaration;
  readonly #media: MediaSessionPublisher;
  readonly #saved: SavedQueueSync;
  readonly #createAudio: () => AudioLike;
  readonly #crossfader: Crossfader;
  readonly #attachGrowing: AttachGrowing;
  #growingStream: GrowingStream | null = null;
  #element: AudioLike | null;
  #format: StreamFormat = 'mp3';
  #retried = false;
  #scrobbled = false;

  /**
   * How many seconds into the track the current element's stream started.
   *
   * Zero for an ordinary stream, and the aligned lossless position for a
   * handoff stream whose transcoded bytes start at a track offset.
   */
  #timeBase = 0;

  /** The id whose progressive fast-start stream the element holds, if any. */
  #fastStartId: string | null = null;

  /** The current element's registered listeners, for removal on handoff. */
  #attached: { type: string; listener: (event: Event) => void }[] = [];

  /** Bumped whenever the primary stream is replaced, invalidating handoffs. */
  #streamGeneration = 0;

  /** The track whose handoff is being started, so duplicate events are ignored. */
  #handoffTrack: string | null = null;

  /** When the loaded track started, in unix milliseconds, for its scrobble. */
  #startedAtMs: number | null = null;

  /**
   * Plays the server refused to record, oldest first.
   *
   * A submission that failed is kept and sent again - on the next submission
   * and when the browser reports it is online - because a play lost to a
   * moment of bad connectivity is the listener's history being wrong. Three
   * attempts are made, after which the play is dropped with a toast, because a
   * browser that closes while offline cannot keep it.
   */
  #pending: { id: string; title: string; startedAtMs: number; attempts: number }[] = [];

  /** The account whose playback is kept, or `null` while none is known. */
  #userId: string | null = null;

  /** The queue item whose stream the element holds, or `null` when none. */
  #loadedId: string | null = null;

  /** The position a restore left for the first play, while nothing is loaded. */
  #resumed: { itemId: string; positionSecs: number } | null = null;

  /** The position the stored playback was last written with, in seconds. */
  #persistedPositionSecs = 0;

  /** Whether a restore is replacing the state, so nothing is written yet. */
  #restoring = false;

  /** Bumped whenever the active station ends or is replaced. */
  #radioGeneration = 0;

  /** The refill or autoplay request in flight, or `null`. */
  #radioRequest: Promise<void> | null = null;

  /** Whether a refill failure was already shown for the active station. */
  #radioFailedNotified = false;

  /** The last queue item id autoplay found nothing for. */
  #autoplayFailedFor: string | null = null;

  /** How the current track was chosen: by the listener or by the queue moving on. */
  #origin: 'picked' | 'advanced' = 'picked';

  /** How many automatically chosen songs in a row failed before playing. */
  #skippedCount = 0;

  /** How many stream retries the current track has used. */
  #streamRetries = 0;

  /** The position the current stream retry resumes at, in seconds. */
  #streamRetryPosition = 0;

  /** The timer of a scheduled stream retry, or `null` when none waits. */
  #streamRetryTimer: ReturnType<typeof setTimeout> | null = null;

  /** Whether playback is running. */
  playing = $state(false);

  /**
   * Whether streaming the current track failed, so the disc offers a retry.
   *
   * The acquisition flow reports what happened before a track was there; this
   * is what happened after it was, and the surfaces draw the same Failed pill
   * for both (A-web-player-7).
   */
  streamFailure = $state(false);

  /**
   * Whether a failed stream is waiting for an automatic retry.
   *
   * The bar and the now-playing disc spin while this is true, like a fetch in
   * flight.
   */
  recovering = $state(false);

  /** How far into the current track playback is, in seconds. */
  positionSecs = $state(0);

  /** The duration of the current track in seconds, or 0 while unknown. */
  durationSecs = $state(0);

  /** The growing stream being played, or `null` when the stored file plays. */
  growing = $state<GrowingView | null>(null);

  /** The output volume, from 0 to 1 (k35, PLY-06). */
  volume = $state(1);

  /** Whether the output is muted (k35, PLY-06). */
  muted = $state(false);

  /**
   * The repeat mode (fc3-diff, repeat3): `off`, `all` (the queue starts over
   * after its last track) or `song` (the current track starts over when it ends).
   */
  repeat = $state<RepeatMode>('off');

  /** The active radio session, or `null` when no station is playing. */
  radio = $state<RadioSession | null>(null);

  /** Whether a refill or an autoplay start is in flight. */
  radioBusy = $state(false);

  /** Whether the listener pressed Next past the last loaded song while a refill runs. */
  radioWaiting = $state(false);

  /** The seed key a station is starting from, or `null` while nothing starts. */
  radioStarting = $state<string | null>(null);

  /** Whether Autoplay is on for the signed-in account. */
  autoplay = $state(false);

  /**
   * Builds a player.
   *
   * @param options The queue, element, calls and stream to use.
   */
  constructor(options: PlayerOptions = {}) {
    this.queue = options.queue ?? new QueueStore();
    this.client = options.client ?? clientName();
    this.prefetch = new PrefetchTracker(this.client);
    this.#api = options.api ?? vendor;
    this.#radioApi = options.radioApi ?? defaultRadioApi;
    this.#prewarm = options.prewarm ?? prewarmer;
    this.#recent = options.recent ?? recordRecent;
    this.#preload = options.preload ?? {
      lyrics: (id) => preloadLyrics(id),
      cover: (coverArt) => {
        imageLoader.load(coverArtUrl(coverArt, 600));
        imageLoader.load(coverArtUrl(coverArt, 96));
      }
    };
    this.#toasts = options.toasts ?? toasts;
    this.#availability = options.availability ?? availability;
    this.#storage = options.storage === undefined ? playbackStorage() : options.storage;
    this.#createAudio =
      options.createAudio ??
      (() => {
        const element = new Audio();
        element.preload = 'auto';
        return element;
      });
    this.#crossfader = options.crossfader ?? new WebAudioCrossfader();
    this.#attachGrowing = options.attachGrowing ?? attachMediaSource;
    // The choices belong to an account, so they are read by `restorePlayback`.
    this.#acquire = new AcquireFlow({
      api: this.#api,
      onReady: (mode) => this.#onAcquired(mode),
      onFailed: (message, details) => this.#onFailed(message, details),
      onAbandoned: (acquisitionId, trackId) => this.#abandon(acquisitionId, trackId)
    });
    this.#saved = new SavedQueueSync({
      api: this.#api,
      get: () => ({
        items: this.queue.items,
        currentIndex: this.queue.currentIndex,
        positionSecs: this.positionSecs,
        original: this.queue.originalItems
      })
    });
    this.#declaration = new QueueDeclaration({
      api: this.#api,
      client: this.client,
      queue: this.queue,
      prefetch: this.prefetch
    });
    this.#media = new MediaSessionPublisher({
      toggle: () => this.toggle(),
      stop: () => this.stop(),
      previous: () => this.previous(),
      next: () => this.next(),
      seek: (positionSecs) => this.seek(positionSecs),
      position: () => this.positionSecs
    });
    this.#element = options.audio ?? null;
    if (this.#element !== null) {
      this.#adopt(this.#element);
      this.#applyVolume();
    }
    const stream = options.events ?? events;
    stream.on('acquisition.updated', (event) => this.#onServerEvent(event));
    stream.on('track.availability', (event) => this.#onServerEvent(event));
    stream.on('track.upgraded', (event) => this.#onUpgraded(event));
    stream.on('queue.prefetch', (event) => this.#onServerEvent(event));
    stream.on('system.notice', (event) => {
      if (event.data.code === EVENTS_LOST_CODE) {
        void this.#acquire.resync();
      }
    });
    if (typeof window !== 'undefined') {
      // The page is going away: write the position the last time update saw,
      // because no later event will, and save the queue before the debounce
      // would have fired.
      window.addEventListener('pagehide', () => {
        this.#reportStopped();
        this.#persistPlayback();
        this.#saved.flush();
      });
      // A submission that failed while the network was away goes again as soon
      // as the browser says it is back.
      window.addEventListener('online', () => {
        void this.#drainScrobbles();
      });
    }
    if (typeof document !== 'undefined') {
      // A hidden page can be frozen without a pagehide, which would lose the
      // pending save; the awaited request may not finish, which is why the
      // local snapshot is written first.
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
          this.#reportStopped();
          this.#saved.flush();
        }
      });
    }
  }

  /** The id the client is acquiring, or `null` while nothing is. */
  get acquiringId(): string | null {
    return this.#acquire.requestedId;
  }

  /** What is happening to the track the client is waiting for, when it is. */
  get progress(): string | null {
    return this.#acquire.label;
  }

  /**
   * The acquisition state of the track the client is waiting for.
   *
   * The surfaces derive their pill and disc from this typed state rather than
   * from the progress label, so the wording and the controls cannot drift
   * apart.
   */
  get fetchProgress(): ProgressState | null {
    const status = this.#acquire.status;
    if (status.kind !== 'waiting') {
      return null;
    }
    return {
      state: status.state,
      percent: status.percent,
      awaitingSource: status.awaitingSource,
      parkReason: status.parkReason
    };
  }

  /** Why the current acquisition failed, or `null` while it has not failed. */
  get failureReason(): FailureReason | null {
    return this.#acquire.failureReason;
  }

  /** Whether the tracks after the current one play shuffled. */
  get shuffle(): boolean {
    return this.queue.shuffle;
  }

  /**
   * Whether the current song belongs to the active radio station.
   *
   * A station is in radio mode from its first song, and autoplay enters radio
   * mode when its first appended song becomes current.
   */
  get radioMode(): boolean {
    return this.radio !== null && this.queue.current?.radio === true;
  }

  /**
   * Sets the output volume, unmutes, and applies both to the element.
   *
   * @param volume The volume, from 0 to 1; values outside that range clamp.
   * @returns Nothing.
   */
  setVolume(volume: number): void {
    this.volume = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 1;
    // Moving the volume is a request to hear the output (fc3-diff).
    this.muted = false;
    this.#applyVolume();
    this.#persistSettings();
  }

  /** Mutes or unmutes the output without changing the volume. */
  toggleMute(): void {
    this.muted = !this.muted;
    this.#applyVolume();
    this.#persistSettings();
  }

  /** Shuffles the tracks after the current one, or restores their order. */
  toggleShuffle(): void {
    if (this.radioMode) {
      return;
    }
    this.setShuffle(!this.queue.shuffle);
  }

  /**
   * Brings back the playback and the choices the browser stored for an account.
   *
   * The queue, the current track and the position come back paused: restoring
   * loads no audio, asks the server for no track, reports no play and declares
   * no queue. The first play then resumes that track - from the stored
   * position when the server holds it, and from the start when it still has to
   * be acquired. An account without a usable stored entry starts empty, and a
   * corrupt entry is removed; the queue the account saved on the server is then
   * read instead (E-L-1).
   *
   * The volume, mute, shuffle and repeat choices belong to the account, so they
   * are read here rather than when the player was built (E-G-2).
   *
   * @param userId The signed-in account's client id.
   * @returns Nothing.
   */
  restorePlayback(userId: string): void {
    const stored = readStoredPlayback(this.#storage, userId);
    this.#restoring = true;
    try {
      this.#userId = userId;
      dropLegacySettings(this.#storage);
      const settings = parsePlayerSettings(readStoredSettings(this.#storage, userId));
      this.volume = settings.volume;
      this.muted = settings.muted;
      this.repeat = settings.repeat;
      // Called on the queue, not on the player: nothing is persisted or
      // declared during a restore.
      this.queue.setShuffle(settings.shuffle);
      this.#applyVolume();
      this.#applyStoredPlayback(stored);
    } finally {
      this.#restoring = false;
    }
    if (stored === null) {
      void this.#restoreFromServer(userId);
    }
  }

  /**
   * Drops every account's stored playback on this browser.
   *
   * Signing out leaves nothing of any listener behind; the server copy is
   * what brings an account its own queue back (E-G-2, E-L-1).
   *
   * @returns Nothing.
   */
  forgetAllPlayback(): void {
    clearAllStoredPlayback(this.#storage);
    this.#userId = null;
  }

  /**
   * Turns the shuffled order on or off.
   *
   * A collection's Play turns it off so the collection plays in its own order;
   * its Shuffle turns it on, which is also the state the player's button shows
   * (queue-order).
   *
   * @param on Whether the upcoming tracks play shuffled.
   * @returns Nothing.
   */
  setShuffle(on: boolean): void {
    if (this.radioMode && on) {
      return;
    }
    if (this.queue.shuffle === on) {
      return;
    }
    this.queue.setShuffle(on);
    this.#declaration.schedule();
    this.#persistSettings();
    this.#persistPlayback();
    this.#saved.schedule();
  }

  /**
   * Moves to the next repeat mode.
   *
   * Outside radio mode the order is off, all, song, off. In radio mode `all`
   * is skipped, so it cycles off and song only; cycling to `all` while queued
   * autoplay items are waiting removes them and the station with them.
   */
  cycleRepeat(): void {
    if (this.radioMode) {
      this.repeat = RADIO_REPEAT_CYCLE[this.repeat];
    } else {
      const next = REPEAT_CYCLE[this.repeat];
      this.repeat = next;
      if (next === 'all') {
        this.endAutoplay();
      }
    }
    this.#persistSettings();
    this.#maintainRadio();
  }

  /**
   * Applies the account's stored Autoplay choice without writing it back.
   *
   * Used when the layout reads the signed-in account's setting.
   *
   * @param on Whether Autoplay is on.
   * @returns Nothing.
   */
  applyAutoplay(on: boolean): void {
    this.autoplay = on;
  }

  /**
   * Turns Autoplay on or off, optimistically saving the account setting.
   *
   * A refused save puts the previous value back and shows a toast. Turning it
   * on prepares autoplay for a queue at its end; turning it off while a queue
   * station is prepared removes those songs and ends the station.
   *
   * @param on Whether Autoplay is on.
   * @returns Nothing, once the save answered.
   */
  async setAutoplay(on: boolean): Promise<void> {
    if (this.autoplay === on) {
      return;
    }
    const previous = this.autoplay;
    this.autoplay = on;
    const result = await writeAutoplay(on);
    if (!result.ok) {
      this.autoplay = previous;
      this.#toasts.push(
        result.message !== ''
          ? `Could not change Autoplay: ${result.message}`
          : 'Could not change Autoplay.',
        'error'
      );
      return;
    }
    if (on) {
      this.#maintainRadio();
    } else {
      this.endAutoplay();
    }
  }

  /**
   * Starts a radio station and replaces the queue with its first songs.
   *
   * Shuffle is turned off and repeat set to off before the first song starts.
   * A refused start leaves the current queue playing and shows a toast.
   *
   * @param seed The track, artist, album, playlist, genre or queue seed.
   * @returns Nothing, once the station started or the failure was reported.
   */
  async startRadio(seed: RadioSeed): Promise<void> {
    const key = seedKey(seed);
    this.radioStarting = key;
    try {
      const started = await this.#radioApi.start(seed, [], undefined);
      this.#radioGeneration += 1;
      this.#radioRequest = null;
      this.radioBusy = false;
      this.radioWaiting = false;
      this.#radioFailedNotified = false;
      this.#autoplayFailedFor = null;
      this.queue.setShuffle(false);
      this.repeat = 'off';
      this.#persistSettings();
      this.#origin = seed.kind === 'track' ? 'picked' : 'advanced';
      if (this.#origin === 'picked') {
        this.#skippedCount = 0;
      }
      const items = started.items.map((item) => ({ ...item, radio: true }));
      this.queue.play(items, 0);
      const session: RadioSession = {
        id: started.id,
        kind: started.kind,
        title: started.title,
        exhausted: false
      };
      if (started.seedId !== undefined) {
        session.seedId = started.seedId;
      }
      if (started.genre !== undefined) {
        session.genre = started.genre;
      }
      this.radio = session;
      if (seed.kind !== 'queue') {
        this.#recordRecent({ kind: 'station', seed });
      }
      this.#resumed = null;
      this.#beginCurrent();
      this.#saved.schedule();
      this.#persistPlayback();
    } catch (error) {
      const detail = error instanceof Error && error.message !== '' ? error.message : '';
      this.#toasts.push(
        detail !== '' ? `Could not start this radio: ${detail}` : 'Could not start this radio.',
        'error'
      );
    } finally {
      if (this.radioStarting === key) {
        this.radioStarting = null;
      }
    }
  }

  /**
   * Moves to a queue row and starts it, keeping the active station.
   *
   * @param index The row's position in the queue.
   * @returns Nothing.
   */
  jump(index: number): void {
    this.queue.jump(index);
    this.#resumed = null;
    this.#origin = 'picked';
    this.#skippedCount = 0;
    this.#beginCurrent();
    this.#declaration.schedule();
    this.#saved.schedule();
  }

  /**
   * Removes the upcoming songs of a queue-seeded autoplay station and ends it.
   *
   * A station started from any seed other than `queue` is left alone: ending a
   * listener-started station is not offered, and starting other playback or
   * letting it run out is how it ends. The song that is playing keeps
   * streaming.
   *
   * @returns Nothing.
   */
  endAutoplay(): void {
    if (this.radio?.kind !== 'queue') {
      return;
    }
    this.queue.removeUpcomingRadio();
    this.radio = null;
    this.radioWaiting = false;
    this.#radioGeneration += 1;
    this.#radioRequest = null;
    this.radioBusy = false;
    this.#radioFailedNotified = false;
    this.#persistPlayback();
    this.#declaration.schedule();
    this.#saved.schedule();
  }

  /**
   * Replaces the queue and starts playing one of its tracks.
   *
   * Starting any other playback ends the active radio station. A non-null
   * source records what the listener chose in Recently Played; a whole-list
   * Play or Shuffle has none because no particular song was picked.
   *
   * @param items The tracks to play, in order.
   * @param startIndex The index to start at.
   * @param source What the listener chose, when one item was picked.
   * @returns Nothing.
   */
  play(items: readonly QueueItem[], startIndex = 0, source: RecentSource | null = null): void {
    this.#resumed = null;
    this.radio = null;
    this.radioWaiting = false;
    this.#radioGeneration += 1;
    this.#radioRequest = null;
    this.radioBusy = false;
    this.#radioFailedNotified = false;
    this.#autoplayFailedFor = null;
    this.#origin = 'picked';
    this.#skippedCount = 0;
    this.queue.play(items, startIndex);
    this.#recordRecent(source);
    this.#beginCurrent();
    this.#saved.schedule();
  }

  /**
   * Pauses playback, or resumes it.
   *
   * After a restore nothing is loaded yet, and after a switch to a track that
   * is still being acquired the element holds the track before it, so a press
   * starts what the bar shows rather than resuming what played last
   * (A-web-player-1).
   *
   * @returns Nothing.
   */
  toggle(): void {
    const item = this.queue.current;
    if (item === null) {
      this.#beginCurrent();
      return;
    }
    if (this.#loadedId !== item.id) {
      this.#origin = 'picked';
      this.#skippedCount = 0;
      this.#beginCurrent();
      return;
    }
    if (this.recovering) {
      this.#cancelStreamRetry();
      this.recovering = false;
      this.#streamRetries = 0;
      this.#clearGrowing();
      this.#timeBase = 0;
      this.#fastStartId = null;
      this.#handoffTrack = null;
      this.#streamGeneration += 1;
      this.#resumed = { itemId: item.id, positionSecs: this.positionSecs };
      this.#loadedId = null;
      this.#audioElement().pause();
      this.playing = false;
      this.#media.syncState(false);
      this.#persistPlayback();
      return;
    }
    const element = this.#audioElement();
    if (element.paused) {
      void this.#resume(element);
    } else {
      this.#reportStopped();
      element.pause();
    }
  }

  /**
   * Asks again for the current track, ignoring a cooldown.
   *
   * A track whose fetch failed is retried; one that is already there is
   * streamed again, which is what the retry disc offers after a stream failure
   * (A-web-player-7, E-G-1).
   *
   * @returns Nothing.
   */
  retry(): void {
    this.#origin = 'picked';
    this.#skippedCount = 0;
    this.#beginCurrent(true);
  }

  /**
   * Plays the next track of the queue.
   *
   * Next always moves on, also while one song repeats (repeat-revert). The end
   * of the queue stops playback, unless the whole queue repeats, in which case
   * it starts over from the first track (a new shuffle when shuffle is on).
   *
   * @returns Nothing.
   */
  next(): void {
    this.#origin = 'advanced';
    if (this.queue.next() === null) {
      if (this.repeat === 'all' && this.queue.items.length > 0) {
        this.queue.rewind();
        this.#beginCurrent();
        this.#saved.schedule();
        return;
      }
      if (this.radioBusy || (this.radio !== null && !this.radio.exhausted)) {
        if (this.radioWaiting) {
          return;
        }
        this.radioWaiting = true;
        this.#audioElement().pause();
        this.#maintainRadio();
        return;
      }
      this.#audioElement().pause();
      this.#acquire.clear();
      this.#saved.schedule();
      return;
    }
    this.#beginCurrent();
    this.#saved.schedule();
  }

  /**
   * Restarts the current track, or steps back to the previous one.
   *
   * @returns Nothing.
   */
  previous(): void {
    if (this.queue.current === null) {
      return;
    }
    const before = this.queue.current;
    // Before a restore has started anything, and while another track is being
    // acquired, there is no element position for this track, so the position
    // the bar shows decides whether this restarts the track.
    const position = this.#loadedId === before.id ? this.#position() : this.positionSecs;
    this.queue.previous(position);
    if (this.queue.current?.id === before.id) {
      // The same track restarts, so a restored position must not come back.
      this.#resumed = null;
    }
    this.#origin = 'picked';
    this.#skippedCount = 0;
    this.#beginCurrent();
    this.#saved.schedule();
  }

  /**
   * Stops playback and rewinds.
   *
   * Stopping is the user ending what plays, so an acquisition that would start
   * the track later is cancelled with it (A-web-player-8).
   *
   * @returns Nothing.
   */
  stop(): void {
    this.#reportStopped();
    this.#cancelStreamRetry();
    this.recovering = false;
    this.#streamRetries = 0;
    const element = this.#audioElement();
    element.pause();
    element.currentTime = 0;
    this.#clearGrowing();
    this.#timeBase = 0;
    this.#fastStartId = null;
    this.#handoffTrack = null;
    this.#streamGeneration += 1;
    this.positionSecs = 0;
    this.#resumed = null;
    this.#acquire.clear();
    this.#persistPlayback();
    this.#saved.schedule();
  }

  /**
   * Moves playback to a position.
   *
   * Before a restore has started anything, the position moves on the bar and
   * in the stored playback only, because no stream is loaded yet.
   *
   * @param positionSecs The position to move to, clamped into the track.
   * @returns Nothing.
   */
  seek(positionSecs: number): void {
    if (this.#loadedId === null) {
      const end = this.durationSecs > 0 ? this.durationSecs : positionSecs;
      const position = Math.min(Math.max(positionSecs, 0), end);
      this.positionSecs = position;
      if (this.#resumed !== null) {
        this.#resumed = { ...this.#resumed, positionSecs: position };
      }
      this.#persistPlayback(position);
      return;
    }
    const element = this.#audioElement();
    const end = Number.isFinite(element.duration)
      ? this.#timeBase + element.duration
      : this.durationSecs > 0
        ? this.durationSecs
        : positionSecs;
    const position = Math.min(Math.max(positionSecs, 0), end);
    if (this.growing !== null && this.growing.id === this.#loadedId) {
      const stream = this.#growingStream;
      const current = this.#position();
      const start = stream?.bufferedStart() ?? current;
      const bufferedEnd = stream?.bufferedEnd() ?? current;
      if (position >= start && position <= bufferedEnd) {
        element.currentTime = position;
        this.positionSecs = position;
        this.#persistPlayback(position);
        return;
      }
      if (this.growing.stored) {
        const item = this.queue.current;
        if (item !== null && item.id === this.#loadedId) {
          this.#start(item, position);
          return;
        }
      }
      if (stream !== null) {
        const clamped = Math.min(Math.max(position, start), bufferedEnd);
        element.currentTime = clamped;
        this.positionSecs = clamped;
        this.#persistPlayback(clamped);
      }
      return;
    }
    if (this.#timeBase > 0 && position >= this.#timeBase) {
      element.currentTime = position - this.#timeBase;
      this.positionSecs = position;
      this.#persistPlayback(position);
      return;
    }
    if (this.#timeBase > 0) {
      // Before the handoff stream's start offset, only a fresh stream from
      // the requested position can serve the target.
      const item = this.queue.current;
      if (item !== null && item.id === this.#loadedId) {
        this.#start(item, position);
        return;
      }
    }
    element.currentTime = position;
    this.positionSecs = position;
    this.#persistPlayback(position);
  }

  /**
   * Appends tracks to the queue.
   *
   * @param items The tracks to append, in order.
   * @returns Nothing.
   */
  append(items: readonly QueueItem[]): void {
    this.queue.append(items);
    this.#declaration.schedule();
    this.#persistPlayback();
    this.#saved.schedule();
  }

  /**
   * Puts a track next in line.
   *
   * @param item The track to insert.
   * @returns Nothing.
   */
  playNext(item: QueueItem): void {
    this.queue.playNext(item);
    this.#declaration.schedule();
    this.#persistPlayback();
    this.#saved.schedule();
  }

  /**
   * Removes a track from the queue.
   *
   * @param index The index to remove.
   * @returns Nothing.
   */
  remove(index: number): void {
    this.queue.remove(index);
    this.#declaration.schedule();
    this.#persistPlayback();
    this.#saved.schedule();
  }

  /**
   * Moves a track to another position in the queue.
   *
   * @param from The index to move.
   * @param to The index to move it to.
   * @returns Nothing.
   */
  move(from: number, to: number): void {
    this.queue.move(from, to);
    this.#declaration.schedule();
    this.#persistPlayback();
    this.#saved.schedule();
  }

  /**
   * Moves on when a track ends on its own: the same track again while one song
   * repeats, otherwise what Next does.
   *
   * An end the element reports for a track the queue has already left is the
   * previous stream finishing, not this item, so it moves nothing
   * (A-web-player-1).
   *
   * @returns Nothing.
   */
  #onEnded(): void {
    if (this.#loadedId === null || this.#loadedId !== this.queue.current?.id) {
      return;
    }
    if (
      this.growing !== null &&
      this.growing.id === this.#loadedId &&
      !this.growing.stored &&
      this.#position() < this.durationSecs - EARLY_END_SECS
    ) {
      // A growing stream that ends well before the track's duration is a
      // stream the server cut off, not the end of the song.
      this.#onError();
      return;
    }
    this.#reportStopped();
    if (this.repeat === 'song' && this.queue.current !== null) {
      this.#origin = 'advanced';
      this.#beginCurrent();
      return;
    }
    this.next();
  }

  /**
   * Registers the element's listeners.
   *
   * @param element The element to listen to.
   * @returns Nothing.
   */
  #adopt(element: AudioLike): void {
    const handlers: { type: string; listener: (event: Event) => void }[] = [
      { type: 'timeupdate', listener: () => this.#onTimeUpdate() },
      { type: 'ended', listener: () => this.#onEnded() },
      {
        type: 'play',
        listener: () => {
          this.playing = true;
          this.#media.syncState(this.playing);
        }
      },
      {
        type: 'pause',
        listener: () => {
          this.playing = false;
          this.#media.syncState(this.playing);
          // A pause the element reports for a track the queue has already left
          // is the previous stream stopping, not this item's position.
          if (this.#loadedId === null || this.#loadedId !== this.queue.current?.id) {
            return;
          }
          this.#persistPlayback();
          this.#saved.schedule();
        }
      },
      { type: 'error', listener: () => this.#onError() }
    ];
    for (const { type, listener } of handlers) {
      element.addEventListener(type, listener);
      this.#attached.push({ type, listener });
    }
  }

  /** Removes the current element's listeners before it is retired. */
  #detach(): void {
    const element = this.#element;
    if (element !== null) {
      for (const { type, listener } of this.#attached) {
        element.removeEventListener(type, listener);
      }
    }
    this.#attached = [];
  }

  /**
   * Returns the audio element, creating it on first use.
   *
   * @returns The element.
   */
  #audioElement(): AudioLike {
    if (this.#element === null) {
      const element = this.#createAudio();
      this.#element = element;
      this.#adopt(element);
      this.#applyVolume();
    }
    return this.#element;
  }

  /** Stops any attached growing stream, leaving the element to the caller. */
  #closeGrowing(): void {
    this.#growingStream?.close();
    this.#growingStream = null;
  }

  /** Stops any growing stream and forgets the progress shown for it. */
  #clearGrowing(): void {
    this.#closeGrowing();
    this.growing = null;
  }

  /** Returns the current position in the track, in seconds. */
  #position(): number {
    return this.#timeBase + this.#audioElement().currentTime;
  }

  /** Writes the volume and mute choice onto the element. */
  #applyVolume(): void {
    if (this.#element !== null) {
      this.#element.volume = this.volume;
      this.#element.muted = this.muted;
    }
  }

  /** Stores the volume and mute choice for the signed-in account. */
  #persistSettings(): void {
    if (this.#userId === null || this.#restoring) {
      return;
    }
    writeStoredSettings(this.#storage, this.#userId, {
      volume: this.volume,
      muted: this.muted,
      shuffle: this.queue.shuffle,
      repeat: this.repeat
    });
  }

  /**
   * Replaces the player's state with a stored playback, or with nothing.
   *
   * Nothing is loaded and nothing is requested: the bar shows the stored track
   * and position, and the first play starts it.
   *
   * @param stored The playback to bring back, or `null` when nothing usable is
   *   stored.
   * @returns Nothing.
   */
  #applyStoredPlayback(stored: StoredPlayback | null): void {
    this.#cancelStreamRetry();
    this.#element?.pause();
    this.#acquire.clear();
    this.#media.syncState(false);
    this.#loadedId = null;
    this.#clearGrowing();
    this.#timeBase = 0;
    this.#fastStartId = null;
    this.#handoffTrack = null;
    this.#streamGeneration += 1;
    this.streamFailure = false;
    this.recovering = false;
    this.#streamRetries = 0;
    this.#origin = 'picked';
    this.#skippedCount = 0;
    this.playing = false;
    this.#radioGeneration += 1;
    this.#radioRequest = null;
    this.radioBusy = false;
    this.radioWaiting = false;
    this.#radioFailedNotified = false;
    this.#autoplayFailedFor = null;
    this.radio = stored?.radio ?? null;
    if (stored === null) {
      this.queue.restore([], -1, null);
      this.positionSecs = 0;
      this.durationSecs = 0;
      this.#resumed = null;
      this.#persistedPositionSecs = 0;
      return;
    }
    this.queue.restore(stored.items, stored.currentIndex, stored.original);
    const item = this.queue.current;
    const duration = item?.durationSecs ?? 0;
    const position = duration > 0 ? Math.min(stored.positionSecs, duration) : stored.positionSecs;
    this.positionSecs = position;
    this.durationSecs = duration;
    this.#resumed = item === null ? null : { itemId: item.id, positionSecs: position };
    this.#persistedPositionSecs = position;
  }

  /**
   * Writes the playback for the signed-in account.
   *
   * The position is passed separately when the element's position is not the
   * one to keep, which is the case while the next track is being acquired and
   * on a seek before anything is loaded.
   *
   * @param positionSecs The position to store, in seconds; the current one
   *   when absent.
   * @returns Nothing.
   */
  #persistPlayback(positionSecs: number = this.positionSecs): void {
    if (this.#userId === null || this.#restoring) {
      return;
    }
    writeStoredPlayback(this.#storage, this.#userId, {
      items: this.queue.items,
      currentIndex: this.queue.currentIndex,
      positionSecs,
      original: this.queue.originalItems === null ? null : [...this.queue.originalItems],
      radio: this.radio
    });
    this.#persistedPositionSecs = positionSecs;
  }

  /**
   * Starts the track that is current in the queue.
   *
   * A track the server holds is played; one it does not is acquired first, and
   * the flow plays it once it is there. A track nothing was heard about is
   * played as it is, because nothing said it is not on the server. A restored
   * track resumes at the stored position when the server holds it; a track
   * that still has to be acquired starts from the beginning once it is there.
   *
   * A switch to a track that has to be acquired drops what the element holds
   * and resets the clock, so the bar shows the new track's own length and the
   * clock starts from zero, and the previous stream stops firing into it
   * (A-web-player-1, E-G-3). Its source is left in place: a real element fires
   * `error` for an empty one.
   *
   * @param force Whether the user asked again, which ignores a cooldown.
   * @returns Nothing.
   */
  #beginCurrent(force = false): void {
    const item = this.queue.current;
    if (this.#acquire.requestedId !== null && this.#acquire.requestedId !== item?.id) {
      this.#acquire.leave();
    }
    if (item === null) {
      this.#acquire.clear();
      this.#persistPlayback();
      return;
    }
    this.#cancelStreamRetry();
    this.recovering = false;
    this.#streamRetries = 0;
    let current = item;
    if (item.radio === true) {
      this.queue.reveal(this.queue.currentIndex);
      if (this.queue.shuffle) {
        this.queue.commitOrder();
        this.#persistSettings();
      }
      current = this.queue.current ?? item;
    }
    const resumed =
      this.#resumed !== null && this.#resumed.itemId === current.id
        ? this.#resumed.positionSecs
        : 0;
    this.#resumed = null;
    const state = this.#availability.of(current);
    if (state === null || state === 'local' || state === 'cached') {
      this.#start(current, resumed);
    } else {
      this.#element?.pause();
      this.#loadedId = null;
      this.#clearGrowing();
      this.#timeBase = 0;
      this.#fastStartId = null;
      this.#handoffTrack = null;
      this.#streamGeneration += 1;
      this.streamFailure = false;
      this.playing = false;
      this.#media.syncState(false);
      this.positionSecs = 0;
      this.durationSecs = current.durationSecs ?? 0;
      this.#persistPlayback(0);
      void this.#acquire.request(current.id, force);
    }
    this.#maintainRadio();
    this.#warmNext();
  }

  /**
   * Records what the listener chose to play, ignoring any failure.
   *
   * History must never interrupt playback, so a refused or rejected record is
   * dropped.
   *
   * @param source What was picked, or `null` when no particular item was.
   * @returns Nothing.
   */
  #recordRecent(source: RecentSource | null): void {
    if (source === null) {
      return;
    }
    try {
      void Promise.resolve(this.#recent(source)).catch(() => undefined);
    } catch {
      // History must not interrupt playback.
    }
  }

  /**
   * Tells the server an acquisition the listener left behind is no longer wanted.
   *
   * The current track and the track right after it are still wanted, so they
   * are never abandoned.
   *
   * @param acquisitionId The acquisition's client id.
   * @param trackId The track the acquisition was for.
   * @returns Nothing.
   */
  #abandon(acquisitionId: string, trackId: string): void {
    const currentId = this.queue.current?.id ?? null;
    const nextId = this.queue.items[this.queue.currentIndex + 1]?.id ?? null;
    if (trackId === currentId || trackId === nextId) {
      return;
    }
    void this.#api.abandonAcquisition(acquisitionId).catch(() => undefined);
  }

  /**
   * Warms the cover and lyrics of the item after the current one.
   *
   * A remote radio item is also named to the prewarmer, so skipping into it
   * starts its quick-start source sooner.
   *
   * @returns Nothing.
   */
  #warmNext(): void {
    const next = this.queue.items[this.queue.currentIndex + 1];
    if (next === undefined) {
      return;
    }
    this.#preload.lyrics(next.id);
    if (next.coverArt !== null && next.coverArt !== undefined && next.coverArt !== '') {
      this.#preload.cover(next.coverArt);
    }
    if (next.radio === true) {
      const state = this.#availability.of(next);
      if (state !== 'local' && state !== 'cached') {
        this.#prewarm.focus(next.id);
      }
    }
  }

  /**
   * Keeps the active station filled and prepares Autoplay at a queue's end.
   *
   * A station asks the server for another batch when fewer than
   * {@link RADIO_LOOKAHEAD} radio items follow the current one. With no
   * station running, Autoplay on and the last ordinary item current, it starts
   * a queue-seeded station from the last songs.
   *
   * @returns Nothing.
   */
  #maintainRadio(): void {
    const radio = this.radio;
    if (radio !== null && !radio.exhausted && this.#radioRequest === null) {
      const ahead = this.queue.items
        .slice(this.queue.currentIndex + 1)
        .filter((item) => item.radio === true).length;
      if (ahead < RADIO_LOOKAHEAD) {
        this.#refillRadio(radio);
        return;
      }
    }
    const current = this.queue.current;
    if (
      radio === null &&
      this.autoplay &&
      this.repeat !== 'all' &&
      this.#radioRequest === null &&
      current !== null &&
      this.queue.currentIndex === this.queue.items.length - 1 &&
      current.id !== this.#autoplayFailedFor
    ) {
      this.#startAutoplay(current);
    }
  }

  /**
   * Asks the server for the next batch of a running station.
   *
   * A batch appends hidden radio items. When the listener was waiting on Next
   * past the last loaded item, the player advances once the batch lands. An
   * empty batch marks the station exhausted; a missing session does the same
   * silently, and any other failure shows one toast per station.
   *
   * @param session The station to refill.
   * @returns Nothing.
   */
  #refillRadio(session: RadioSession): void {
    const generation = this.#radioGeneration;
    const exclude = this.queue.items.slice(-RADIO_EXCLUDE_LIMIT).map((item) => item.id);
    this.radioBusy = true;
    const request = (async () => {
      try {
        const items = await this.#radioApi.next(session.id, RADIO_BATCH, exclude);
        if (generation !== this.#radioGeneration) {
          return;
        }
        if (items.length === 0) {
          if (this.radio !== null && this.radio.id === session.id) {
            this.radio = { ...this.radio, exhausted: true };
          }
          const waiting = this.radioWaiting;
          this.radioWaiting = false;
          if (waiting) {
            this.#audioElement().pause();
          }
          return;
        }
        this.queue.append(items.map((item) => ({ ...item, radio: true })));
        this.#persistPlayback();
        this.#declaration.schedule();
        if (this.radioWaiting) {
          this.radioWaiting = false;
          if (this.queue.next() !== null) {
            this.#origin = 'advanced';
            this.#beginCurrent();
          }
        }
      } catch (error) {
        if (generation !== this.#radioGeneration) {
          return;
        }
        if (error instanceof RadioApiError && error.status === 404) {
          if (this.radio !== null && this.radio.id === session.id) {
            this.radio = { ...this.radio, exhausted: true };
          }
        } else if (!this.#radioFailedNotified) {
          this.#radioFailedNotified = true;
          this.#toasts.push('Could not find more songs for this station.', 'error');
        }
        const waiting = this.radioWaiting;
        this.radioWaiting = false;
        if (waiting) {
          this.#audioElement().pause();
        }
      } finally {
        if (generation === this.#radioGeneration) {
          this.radioBusy = false;
          this.#radioRequest = null;
        }
      }
    })();
    this.#radioRequest = request;
  }

  /**
   * Starts an autoplay station from the end of the queue.
   *
   * The seed names the last {@link AUTOPLAY_SEEDS} queue tracks from the
   * current one backwards, and the queue's last ids are excluded. Finding
   * nothing is silent: playback then stops as an ordinary queue end does.
   *
   * @param last The last item of the queue.
   * @returns Nothing.
   */
  #startAutoplay(last: QueueItem): void {
    const generation = this.#radioGeneration;
    const tracks = this.queue.items
      .slice(-AUTOPLAY_SEEDS)
      .reverse()
      .map((item) => item.id);
    const exclude = this.queue.items.slice(-RADIO_EXCLUDE_LIMIT).map((item) => item.id);
    this.radioBusy = true;
    const request = (async () => {
      try {
        const started = await this.#radioApi.start({ kind: 'queue', tracks }, exclude, undefined);
        if (generation !== this.#radioGeneration) {
          return;
        }
        if (started.items.length === 0) {
          this.#autoplayFailedFor = last.id;
          const waiting = this.radioWaiting;
          this.radioWaiting = false;
          if (waiting) {
            this.#audioElement().pause();
          }
          return;
        }
        this.queue.append(started.items.map((item) => ({ ...item, radio: true })));
        const session: RadioSession = {
          id: started.id,
          kind: started.kind,
          title: started.title,
          exhausted: false
        };
        if (started.seedId !== undefined) {
          session.seedId = started.seedId;
        }
        if (started.genre !== undefined) {
          session.genre = started.genre;
        }
        this.radio = session;
        this.#persistPlayback();
        this.#declaration.schedule();
        if (this.radioWaiting) {
          this.radioWaiting = false;
          if (this.queue.next() !== null) {
            this.#origin = 'advanced';
            this.#beginCurrent();
          }
        }
      } catch {
        if (generation !== this.#radioGeneration) {
          return;
        }
        this.#autoplayFailedFor = last.id;
        const waiting = this.radioWaiting;
        this.radioWaiting = false;
        if (waiting) {
          this.#audioElement().pause();
        }
      } finally {
        if (generation === this.#radioGeneration) {
          this.radioBusy = false;
          this.#radioRequest = null;
        }
      }
    })();
    this.#radioRequest = request;
  }

  /**
   * Starts the track an acquisition made playable, when the user still waits
   * for it.
   *
   * A playable fast-start file starts at once as a progressive stream, and
   * the lossless handoff follows on `track.upgraded`. A stored file starts
   * normally. The track keeps the id the user asked for from the request to
   * the stream, so every later lookup and the stored playback name the same
   * row (A-web-player-3).
   *
   * @param mode Whether a stored file or a fast-start file is ready.
   * @returns Nothing.
   */
  #onAcquired(mode: AcquireMode): void {
    const item = this.queue.current;
    if (item !== null && item.id === this.#acquire.requestedId) {
      this.#start(item, 0, mode === 'stored' ? null : mode);
    }
  }

  /**
   * Loads a track into the element and starts playing it.
   *
   * A growing stream (the acquisition's own progressive download or a
   * fast-start copy) loads through MSE, falling back to a plain element where
   * that is unsupported; the stored file loads directly.
   *
   * @param item The track to play.
   * @param positionSecs The position to start from, in seconds; the beginning
   *   when absent.
   * @param growing Whether to load a growing stream, and which kind.
   * @returns Nothing.
   */
  #start(
    item: QueueItem,
    positionSecs = 0,
    growing: 'fast-start' | 'progressive' | null = null
  ): void {
    this.#cancelStreamRetry();
    this.#streamRetries = 0;
    this.recovering = false;
    this.#clearGrowing();
    const element = this.#audioElement();
    const growingUrl = growing === null ? null : growingStreamUrl(item.id);
    const source =
      growingUrl === null
        ? streamSource(item, (type) => element.canPlayType(type))
        : { url: growingUrl, format: 'mp3' as const };
    this.#streamGeneration += 1;
    this.#handoffTrack = null;
    this.#timeBase = 0;
    this.#fastStartId = growing === 'fast-start' ? item.id : null;
    this.#format = source.format;
    this.#retried = false;
    this.#scrobbled = false;
    this.#startedAtMs = Date.now();
    this.streamFailure = false;
    if (growing === null) {
      this.#acquire.clear();
    } else {
      this.#acquire.detach();
    }
    this.positionSecs = positionSecs;
    this.durationSecs = item.durationSecs ?? 0;
    if (growingUrl !== null && growing !== null) {
      this.#growingStream = this.#attachGrowing(element, growingUrl, () => this.#onError());
      this.growing = {
        id: item.id,
        kind: growing,
        percent: null,
        stored: false,
        receivedSecs: 0
      };
      if (this.#growingStream === null) {
        element.src = growingUrl;
      }
    } else {
      element.src = source.url;
    }
    element.currentTime = positionSecs;
    this.#loadedId = item.id;
    void this.#resume(element);
    this.#media.publishMetadata(item);
    void this.#report(item);
    void this.#reportStarting(item);
    this.#declaration.schedule();
    this.#persistPlayback();
    this.#saved.schedule();
  }

  /**
   * Starts playback, reporting a refusal as a toast.
   *
   * @param element The element to play.
   * @returns Nothing.
   */
  async #resume(element: AudioLike): Promise<void> {
    try {
      await element.play();
    } catch (error) {
      // An aborted or unsupported load is the element's own failed stream,
      // which its error event reports; a refused autoplay still needs saying.
      const name = error instanceof Error ? error.name : '';
      if (name === 'AbortError' || name === 'NotSupportedError') {
        return;
      }
      this.#toasts.push('Playback did not start.', 'error');
    }
  }

  /**
   * Reports that a track started playing.
   *
   * The report carries the moment the track started rather than the moment the
   * request was made, so a history built from it names when the listener
   * listened (A-activity-24).
   *
   * @param item The track that started.
   * @returns Nothing.
   */
  async #report(item: QueueItem): Promise<void> {
    try {
      await this.#api.scrobble(item.id, false, this.#startedAtMs ?? Date.now());
    } catch {
      this.#toasts.push(`Could not report ${item.title} as playing.`, 'warn');
    }
  }

  /**
   * Reports that the loaded track is now playing.
   *
   * The playback report is what the server's now-playing row is drawn from, and
   * `starting` is the report that opens its listening session.
   *
   * @param item The track that started.
   * @returns Nothing.
   */
  #reportStarting(item: QueueItem): void {
    void this.#api
      .reportPlayback({
        mediaId: item.id,
        state: 'starting',
        positionMs: 0,
        ignoreScrobble: true
      })
      .then(() =>
        this.#api.reportPlayback({
          mediaId: item.id,
          state: 'playing',
          positionMs: Math.round(this.positionSecs * 1000),
          ignoreScrobble: false
        })
      )
      .catch(() => undefined);
  }

  /**
   * Reports that the loaded track stopped playing.
   *
   * `ignoreScrobble` keeps the report to what it is for - clearing the
   * now-playing row - so a pause, a stop or a page going away never records a
   * play of its own (A-activity-25).
   *
   * @returns Nothing.
   */
  #reportStopped(): void {
    const item = this.queue.current;
    if (item === null || this.#loadedId === null) {
      return;
    }
    void this.#api
      .reportPlayback({
        mediaId: item.id,
        state: 'stopped',
        positionMs: Math.round(this.positionSecs * 1000),
        ignoreScrobble: true
      })
      .catch(() => undefined);
  }

  /**
   * Sends one play to the server, keeping it for another attempt if it fails.
   *
   * Before the submission the plays a failed attempt left behind go first, so
   * the server records the history in the order it happened.
   *
   * @param id The track's client id.
   * @param title The track's title, for the toast of a play that is lost.
   * @param startedAtMs When the track started.
   * @returns Nothing.
   */
  async #submit(id: string, title: string, startedAtMs: number): Promise<void> {
    await this.#drainScrobbles();
    try {
      await this.#api.scrobble(id, true, startedAtMs);
    } catch {
      this.#pending.push({ id, title, startedAtMs, attempts: 1 });
    }
  }

  /**
   * Sends every play a failed attempt left behind.
   *
   * Each entry gets three attempts in all; one that is still refused when its
   * attempts run out is dropped with a toast, because nothing can keep it past
   * the page it was played on.
   *
   * @returns Nothing.
   */
  async #drainScrobbles(): Promise<void> {
    const pending = this.#pending;
    this.#pending = [];
    for (const entry of pending) {
      try {
        await this.#api.scrobble(entry.id, true, entry.startedAtMs);
      } catch {
        if (entry.attempts < SCROBBLE_ATTEMPTS) {
          this.#pending.push({ ...entry, attempts: entry.attempts + 1 });
        } else {
          this.#toasts.push(`Could not record the play of ${entry.title}.`, 'warn');
        }
      }
    }
  }

  /**
   * Reacts to a track's replacement file arriving.
   *
   * Every queue entry with the track's id gets the replacement's content type.
   * When the current track is loaded, the replacement stream starts on a second
   * element at the aligned position and the two are crossfaded: from a
   * fast-start file or from a stored file that is playing. A paused stored
   * track is reloaded at the aligned position on the next play. Any other
   * upgrade leaves the player alone.
   *
   * @param event The upgrade event.
   * @returns Nothing.
   */
  #onUpgraded(event: EventOf<'track.upgraded'>): void {
    const id = event.data.trackId;
    const contentType = event.data.contentType;
    if (contentType !== undefined && this.queue.updateTrack(id, { contentType })) {
      this.#persistPlayback();
    }
    const item = this.queue.current;
    if (
      item === null ||
      item.id !== id ||
      this.#loadedId !== item.id ||
      this.#handoffTrack === item.id
    ) {
      return;
    }
    const offset = event.data.alignOffsetMs ?? 0;
    if (this.#fastStartId === item.id) {
      void this.#handoff(item, offset, true);
      return;
    }
    if (!this.#audioElement().paused) {
      void this.#handoff(item, offset, false);
      return;
    }
    this.#resumed = {
      itemId: item.id,
      positionSecs: Math.max(0, this.#position() + offset / 1000)
    };
    this.#cancelStreamRetry();
    this.recovering = false;
    this.#loadedId = null;
    this.#streamGeneration += 1;
  }

  /**
   * Crossfades from the current stream to a replacement file.
   *
   * The incoming element starts at `replacement_position = previous_position +
   * align_offset_ms`, the alignment the server reported. A failed or stale
   * handoff leaves the previous stream playing to its end.
   *
   * @param item The track being handed off.
   * @param alignOffsetMs The server's alignment offset in milliseconds.
   * @param fromFastStart Whether the outgoing stream is the track's
   *   fast-start copy.
   * @returns Nothing.
   */
  async #handoff(item: QueueItem, alignOffsetMs: number, fromFastStart: boolean): Promise<void> {
    const generation = this.#streamGeneration;
    this.#handoffTrack = item.id;
    const from = this.#audioElement();
    const replacementPosition = Math.max(0, this.#position() + alignOffsetMs / 1000);
    const to = this.#createAudio();
    to.volume = this.volume;
    to.muted = this.muted;
    to.src = handoffUrl(item.id, replacementPosition);
    try {
      await to.play();
      if (
        generation !== this.#streamGeneration ||
        this.queue.current?.id !== item.id ||
        (fromFastStart && this.#fastStartId !== item.id)
      ) {
        to.pause();
        this.#crossfader.release(to);
        return;
      }
      await this.#crossfader.crossfade(from, to, HANDOFF_CROSSFADE_SECS);
      if (
        generation !== this.#streamGeneration ||
        this.queue.current?.id !== item.id ||
        (fromFastStart && this.#fastStartId !== item.id)
      ) {
        to.pause();
        this.#crossfader.release(to);
        return;
      }
      this.#detach();
      this.#crossfader.release(from);
      from.pause();
      this.#clearGrowing();
      this.#element = to;
      this.#timeBase = replacementPosition;
      this.#fastStartId = null;
      this.#loadedId = item.id;
      this.#retried = false;
      this.#format = 'mp3';
      this.#adopt(to);
      this.playing = true;
      this.#media.syncState(true);
      this.positionSecs = this.#position();
      this.#persistPlayback();
    } catch {
      // The previous stream stays playable if the handoff cannot start.
      to.pause();
      this.#crossfader.release(to);
    } finally {
      if (this.#handoffTrack === item.id) {
        this.#handoffTrack = null;
      }
    }
  }

  /**
   * Applies one server event.
   *
   * @param event The event to apply.
   * @returns Nothing.
   */
  #onServerEvent(
    event:
      EventOf<'acquisition.updated'> | EventOf<'track.availability'> | EventOf<'queue.prefetch'>
  ): void {
    this.prefetch.apply(event);
    if (event.type === 'track.availability' && event.data.availability === 'unavailable') {
      const next = this.queue.items[this.queue.currentIndex + 1];
      if (next !== undefined && next.id === event.data.trackId) {
        this.#prewarm.refocus(next.id);
      }
    }
    if (this.growing !== null) {
      if (event.type === 'acquisition.updated' && event.data.targetId === this.growing.id) {
        if (event.data.percent !== undefined) {
          this.growing.percent = event.data.percent;
        }
        if (event.data.state === 'completed') {
          this.growing.stored = true;
        }
      } else if (event.type === 'track.availability' && event.data.trackId === this.growing.id) {
        if (event.data.availability === 'local' || event.data.availability === 'cached') {
          this.growing.stored = true;
        }
      }
    }
    if (event.type !== 'queue.prefetch') {
      this.#acquire.apply(event);
    }
  }

  /**
   * Follows the element's position and reports the play when it is due.
   *
   * @returns Nothing.
   */
  #onTimeUpdate(): void {
    const item = this.queue.current;
    if (item === null || this.#loadedId === null || this.#loadedId !== item.id) {
      return;
    }
    const element = this.#audioElement();
    const position = this.#position();
    this.positionSecs = position;
    if (element.currentTime > 0) {
      this.recovering = false;
    }
    if (position > 0) {
      this.#skippedCount = 0;
    }
    if (
      this.#streamRetries > 0 &&
      position >= this.#streamRetryPosition + STREAM_RETRY_RECOVERY_SECS
    ) {
      this.#streamRetries = 0;
    }
    if (this.growing !== null && this.growing.id === item.id) {
      this.growing.receivedSecs =
        this.#growingStream?.bufferedEnd() ??
        (this.durationSecs * (this.growing.percent ?? 0)) / 100;
    }
    if (Number.isFinite(element.duration)) {
      this.durationSecs = this.#timeBase + element.duration;
    }
    const duration = this.durationSecs > 0 ? this.durationSecs : element.duration;
    if (!this.#scrobbled && scrobbleThresholdReached(position, duration)) {
      this.#scrobbled = true;
      void this.#submit(item.id, item.title, this.#startedAtMs ?? Date.now());
    }
    this.#media.publishPosition(position, duration);
    if (
      this.#userId !== null &&
      Math.abs(position - this.#persistedPositionSecs) >= PLAYBACK_POSITION_WRITE_SECS
    ) {
      this.#persistPlayback();
    }
  }

  /**
   * Reacts to a stream that failed.
   *
   * A failed fast-start stream falls back once to the server's ordinary
   * stream, which waits for the lossless file and lets the server switch. An
   * ordinary stored file is retried once as a transcode. A second failure is a
   * durable failure: the surfaces draw the retry disc from `streamFailure`, so
   * the track stays playable without the bar claiming a pause it cannot do
   * (A-web-player-7).
   *
   * @returns Nothing.
   */
  #onError(): void {
    const item = this.queue.current;
    if (item === null || this.#loadedId === null || this.#loadedId !== item.id) {
      return;
    }
    if (this.#streamRetryTimer !== null) {
      return;
    }
    if (this.growing !== null && this.growing.id === item.id) {
      if (this.growing.stored) {
        const position = this.#position();
        this.#clearGrowing();
        this.#start(item, position);
        return;
      }
      this.#reloadStream(item, 0);
      return;
    }
    if (this.#format === 'raw' && !this.#retried) {
      this.#retried = true;
      this.#reloadStream(item, this.positionSecs);
      return;
    }
    this.#scheduleStreamRetry(item);
  }

  /**
   * Reloads the current track's stream as MP3, at a position.
   *
   * A zero position loads the ordinary transcode from the start; a later one
   * loads the handoff stream, whose transcoded bytes start at that offset,
   * with the time base set to match. The scrobble flag and the track's start
   * time are left alone, so a reloaded listen is still one play.
   *
   * @param item The track to reload.
   * @param positionSecs How far into the track to start, in seconds.
   * @returns Nothing.
   */
  #reloadStream(item: QueueItem, positionSecs: number): void {
    this.#clearGrowing();
    this.#handoffTrack = null;
    this.#fastStartId = null;
    this.#format = 'mp3';
    this.#streamGeneration += 1;
    const element = this.#audioElement();
    if (positionSecs > 0) {
      element.src = handoffUrl(item.id, positionSecs);
      this.#timeBase = positionSecs;
    } else {
      element.src = streamUrl(item.id, 'mp3');
      this.#timeBase = 0;
    }
    element.currentTime = 0;
    this.#loadedId = item.id;
    this.positionSecs = positionSecs;
    void this.#resume(element);
  }

  /**
   * Schedules the next automatic retry of a failed stream, or gives up.
   *
   * The disc spins while a retry waits. The timer does nothing when the
   * primary stream or the current track changed meanwhile.
   *
   * @param item The track whose stream failed.
   * @returns Nothing.
   */
  #scheduleStreamRetry(item: QueueItem): void {
    if (this.#streamRetries >= STREAM_RETRY_DELAYS_MS.length) {
      this.#onStreamFailure(item);
      return;
    }
    const delay = STREAM_RETRY_DELAYS_MS[this.#streamRetries];
    this.#streamRetries += 1;
    const position = this.positionSecs;
    this.#streamRetryPosition = position;
    this.recovering = true;
    this.streamFailure = false;
    this.playing = false;
    this.#media.syncState(false);
    const generation = this.#streamGeneration;
    this.#cancelStreamRetry();
    this.#streamRetryTimer = setTimeout(() => {
      this.#streamRetryTimer = null;
      if (
        generation !== this.#streamGeneration ||
        this.queue.current?.id !== item.id ||
        this.#loadedId !== item.id
      ) {
        return;
      }
      this.#reloadStream(item, position);
    }, delay);
  }

  /** Cancels the pending automatic stream retry timer, when one waits. */
  #cancelStreamRetry(): void {
    if (this.#streamRetryTimer !== null) {
      clearTimeout(this.#streamRetryTimer);
      this.#streamRetryTimer = null;
    }
  }

  /**
   * Ends a stream that still fails after its retries.
   *
   * An automatically chosen song is skipped silently while a next song exists
   * and fewer than three songs in a row were skipped; otherwise the retry disc
   * and the one-sentence toast stay as before.
   *
   * @param item The track whose stream failed.
   * @returns Nothing.
   */
  #onStreamFailure(item: QueueItem): void {
    this.recovering = false;
    this.streamFailure = false;
    this.playing = false;
    if (this.#shouldSkip()) {
      this.#skippedCount += 1;
      this.next();
      return;
    }
    this.streamFailure = true;
    this.#toasts.push(`Could not play ${item.title}.`, 'error');
  }

  /**
   * Reports a failed acquisition that outlasted its automatic retries.
   *
   * @param message The one-sentence failure text.
   * @param details What the server tried, shown behind a Details action.
   * @returns Nothing.
   */
  #onFailed(message: string, details?: string): void {
    if (this.#shouldSkip()) {
      this.#skippedCount += 1;
      this.next();
      return;
    }
    this.#toasts.push(message, 'error', details);
  }

  /**
   * Reports whether an automatically chosen song that failed may be skipped.
   *
   * @returns `true` when the queue moved to the song, another song can follow
   *   it, and fewer than three songs in a row were skipped.
   */
  #shouldSkip(): boolean {
    return this.#origin === 'advanced' && this.#skippedCount < MAX_AUTO_SKIPS && this.#hasNext();
  }

  /**
   * Reports whether another song can follow the current one.
   *
   * @returns `true` for another queue item, Repeat All with more than one
   *   item, or a station that is not exhausted.
   */
  #hasNext(): boolean {
    if (this.queue.currentIndex < this.queue.items.length - 1) {
      return true;
    }
    if (this.repeat === 'all' && this.queue.items.length > 1) {
      return true;
    }
    return this.radio !== null && !this.radio.exhausted;
  }

  /**
   * Restores the queue the account saved on the server, when nothing local did.
   *
   * The local snapshot wins: every structural change writes both copies from
   * the same state, so the local one is never older, and it also works
   * offline. The answer is applied only when the account, the queue and the
   * element are exactly as they were when the read started, so a listener who
   * started something meanwhile keeps it. A server restore behaves exactly like
   * a local one - paused, nothing loaded, nothing requested, nothing scrobbled
   * - and writes the local snapshot so the next reload is a local restore
   * (E-L-1).
   *
   * @param userId The account whose saved queue to read.
   * @returns Nothing.
   */
  async #restoreFromServer(userId: string): Promise<void> {
    let saved: PlayQueue | null;
    try {
      saved = await this.#api.readSavedQueue();
    } catch {
      return;
    }
    if (
      saved === null ||
      this.#userId !== userId ||
      this.queue.items.length > 0 ||
      this.#loadedId !== null
    ) {
      return;
    }
    const items: QueueItem[] = (saved.entry ?? []).map((entry) => ({
      id: entry.id,
      title: entry.title ?? entry.name ?? entry.id,
      artist: entry.artist,
      album: entry.album,
      coverArt: entry.coverArt,
      durationSecs: entry.duration,
      availability: entry.hearthsound?.availability
    }));
    if (items.length === 0) {
      return;
    }
    // A saved track that was deleted since leaves the current entry unnamed;
    // the queue then starts at its first track.
    const found = items.findIndex((item) => item.id === saved.current);
    const currentIndex = Math.min(Math.max(found, 0), items.length - 1);
    this.#restoring = true;
    try {
      this.#applyStoredPlayback({
        items,
        currentIndex,
        positionSecs: (saved.position ?? 0) / 1000,
        original: null,
        radio: null
      });
    } finally {
      this.#restoring = false;
    }
    this.#persistPlayback();
  }
}

/** The player of the running client. */
export const player = new Player();
