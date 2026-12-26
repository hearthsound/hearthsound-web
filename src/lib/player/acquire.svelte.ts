/**
 * The acquisition flow of one track.
 *
 * Playing a track that is not on the server asks the acquisition layer for it
 * and then follows the work until the track is playable. The flow is a small
 * state machine over the server's events: a request that already completed is
 * playable at once, the acquisition ledger drives the progress label, and the
 * availability of the track - or of the id the acquisition targeted - ends the
 * wait with the id to play.
 *
 * A temporary failure - the backend being unavailable, a timeout, a search
 * whose candidates all failed or failed verification - is retried here a short
 * while later without user action. A reason that another search would answer
 * the same way fails at once. A failure that outlasts the retries ends the flow
 * where it is: the player decides whether to skip an automatically chosen song
 * or to keep it with Retry, and the toast and pill stay as they were. A
 * request the server parked for want of an acquisition source keeps waiting
 * instead, with the cause the server named (UR1): nothing failed, so nothing is
 * reported to the caller.
 */
import type { ServerEvent } from '#lib/stores/events.svelte';
import { failureLabel, progressLabel } from '#lib/labels';
import { SubsonicError } from '#lib/subsonic/client';
import type { VendorApi } from '#lib/subsonic/vendor';
import { acquisitionIsTerminal } from '#lib/subsonic/types';
import type {
  AcquisitionEntry,
  AcquisitionState,
  FailureReason,
  ParkReason
} from '#lib/subsonic/types';

/** How the client starts a track once the acquisition makes it playable. */
export type AcquireMode = 'stored' | 'fast-start' | 'progressive';

/** What the client is doing about a track the user asked to play. */
export type AcquireStatus =
  | { kind: 'idle' }
  | {
      kind: 'waiting';
      requestedId: string;
      acquisitionId: string | null;
      state: AcquisitionState;
      percent: number | null;
      /** Whether the server parked the request for want of a source (UR1). */
      awaitingSource: boolean;
      /** Why it waits, when the server named the cause. */
      parkReason: ParkReason | null;
    }
  | { kind: 'ready'; requestedId: string; mode: AcquireMode }
  | { kind: 'failed'; requestedId: string; reason: FailureReason | null };

/** Options of an {@link AcquireFlow}. */
export interface AcquireFlowOptions {
  /** The vendor calls to make. */
  api: VendorApi;
  /**
   * Called once the track is playable.
   *
   * @param mode Whether the stored file or a playable growing file is ready.
   * @returns Nothing.
   */
  onReady(mode: AcquireMode): void;
  /**
   * Called with a message when the acquisition failed.
   *
   * @param message The one-sentence failure text.
   * @param details What the server tried, shown behind a Details action.
   */
  onFailed(message: string, details?: string): void;
  /**
   * Called when the listener left an acquisition behind.
   *
   * @param acquisitionId The abandoned acquisition's client id.
   * @param trackId The track the acquisition was for.
   */
  onAbandoned?: (acquisitionId: string, trackId: string) => void;
}

/**
 * Reads the failure reason out of a rejected request.
 *
 * A Hearthsound server names the stored reason in the refusal, which tells a
 * spent daily quota from a missing permission. A client that gets none falls
 * back to the code, where 50 covers both; anything that is not a Subsonic
 * answer at all means the server could not be reached.
 *
 * @param error The error the call threw.
 * @returns The reason, or `null` when the failure names none.
 */
function reasonOf(error: unknown): FailureReason | null {
  if (error instanceof SubsonicError) {
    if (error.reason !== null) {
      return error.reason;
    }
    return error.code === 50 ? 'permission-denied' : null;
  }
  return 'backend-unavailable';
}

/** The delays between automatic retries for an unavailable backend, in milliseconds. */
const RETRY_BACKEND_DELAYS_MS = [500, 2000] as const;

/** The delay of the one automatic retry for a failure a second search may fix. */
const RETRY_ONCE_DELAYS_MS = [500] as const;

/** Failure reasons worth one more search after a short wait. */
const RETRY_ONCE: Partial<Record<FailureReason, true>> = {
  timeout: true,
  'all-candidates-failed': true,
  'verification-failed': true
};

/**
 * Returns the delays of the automatic retries a failure reason earns.
 *
 * `no-candidates` and `no-acceptable-quality` earn none: the same search gives
 * the same answer.
 *
 * @param reason The failure reason, or `null` when the server named none.
 * @returns The delays in milliseconds, in order; empty for no retry.
 */
function retryDelays(reason: FailureReason | null): readonly number[] {
  if (reason === null || reason === 'backend-unavailable') {
    return RETRY_BACKEND_DELAYS_MS;
  }
  return RETRY_ONCE[reason] === true ? RETRY_ONCE_DELAYS_MS : [];
}

/** The acquisition flow of the current track. */
export class AcquireFlow {
  /** Where the flow is. */
  status = $state<AcquireStatus>({ kind: 'idle' });

  readonly #api: VendorApi;
  readonly #onReady: (mode: AcquireMode) => void;
  readonly #onFailed: (message: string, details?: string) => void;
  readonly #onAbandoned?: (acquisitionId: string, trackId: string) => void;

  /**
   * The acquisition still running for the requested track, or `null`.
   *
   * A fast-start or progressive stream plays while its lossless acquisition
   * keeps running, so the acquisition id is kept after the flow becomes ready
   * until a terminal event for it arrives or the track's file is stored.
   */
  #tracked: { acquisitionId: string; trackId: string } | null = null;

  /**
   * The request the flow is answering, bumped by every new request and by
   * `clear`.
   *
   * An answer that arrives after either one has happened belongs to a question
   * the user no longer asks, so it is dropped instead of replacing the state.
   */
  #generation = 0;

  /** How many automatic retries the current request has scheduled. */
  #attempts = 0;

  /** The timer of a scheduled automatic retry, or `null` when none waits. */
  #retryTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Builds a flow.
   *
   * @param options The calls to make and the callbacks to report through.
   */
  constructor(options: AcquireFlowOptions) {
    this.#api = options.api;
    this.#onReady = options.onReady;
    this.#onFailed = options.onFailed;
    this.#onAbandoned = options.onAbandoned;
  }

  /**
   * The id the flow is working on, or the id of its tracked growing stream.
   *
   * @returns The requested track id, or `null` when there is none.
   */
  get requestedId(): string | null {
    if (this.status.kind === 'idle') {
      return this.#tracked?.trackId ?? null;
    }
    return this.status.requestedId;
  }

  /** The label of what is happening, or `null` while the flow is idle. */
  get label(): string | null {
    const status = this.status;
    if (status.kind === 'idle') {
      return null;
    }
    if (status.kind === 'ready') {
      return 'Ready';
    }
    if (status.kind === 'failed') {
      return status.reason === 'cancelled'
        ? progressLabel({ state: 'cancelled' })
        : progressLabel({ state: 'failed', failureReason: status.reason });
    }
    return progressLabel({
      state: status.state,
      percent: status.percent,
      awaitingSource: status.awaitingSource,
      parkReason: status.parkReason
    });
  }

  /** Why the flow failed, or `null` while it has not failed. */
  get failureReason(): FailureReason | null {
    return this.status.kind === 'failed' ? this.status.reason : null;
  }

  /**
   * Asks for a track and follows it until it is playable.
   *
   * A row that is already terminal ends the flow at once: a track that is
   * cooling down, or one whose attempt was cancelled, never publishes another
   * transition, so waiting for one would leave the pill saying that sources are
   * still being searched.
   *
   * @param id The id the user asked to play.
   * @param retry Whether the user asked again, which ignores the track's
   *   cooldown (E-G-1).
   * @returns Nothing.
   */
  async request(id: string, retry = false): Promise<void> {
    this.#attempts = 0;
    await this.#ask(id, retry);
  }

  /**
   * Asks the server for a track and follows the answer, keeping the retry
   * attempt count.
   *
   * @param id The id the user asked to play.
   * @param retry Whether the request ignores the track's cooldown.
   * @returns Nothing.
   */
  async #ask(id: string, retry: boolean): Promise<void> {
    this.#cancelRetry();
    const generation = ++this.#generation;
    this.#tracked = null;
    this.status = {
      kind: 'waiting',
      requestedId: id,
      acquisitionId: null,
      state: 'searching',
      percent: null,
      awaitingSource: false,
      parkReason: null
    };
    let rows: AcquisitionEntry[];
    try {
      rows = await this.#api.acquire([id], 'play', retry);
    } catch (error) {
      if (generation !== this.#generation || this.status.kind !== 'waiting') {
        return;
      }
      this.#fail(id, reasonOf(error));
      return;
    }
    if (generation !== this.#generation || this.status.kind !== 'waiting') {
      const row = rows.find((entry) => entry.targetId === id) ?? rows[0];
      if (row !== undefined && row.id !== '' && !acquisitionIsTerminal(row.state)) {
        this.#onAbandoned?.(row.id, id);
      }
      return;
    }
    const row = rows.find((entry) => entry.targetId === id) ?? rows[0];
    if (row === undefined) {
      return;
    }
    if (row.state === 'failed' || row.state === 'cancelled') {
      this.#fail(
        id,
        row.failureReason ?? (row.state === 'cancelled' ? 'cancelled' : null),
        row.failureDetail
      );
      return;
    }
    if (row.state === 'completed') {
      this.#tracked = null;
      this.#ready(id, 'stored');
      return;
    }
    this.#tracked = { acquisitionId: row.id, trackId: id };
    if (row.progressive === true) {
      this.#ready(id, 'progressive');
      return;
    }
    if (row.fastStart === true) {
      this.#ready(id, 'fast-start');
      return;
    }
    this.status = {
      kind: 'waiting',
      requestedId: id,
      acquisitionId: row.id,
      state: row.state,
      percent: row.percent ?? null,
      awaitingSource: row.awaitingSource === true,
      parkReason: row.parkReason ?? null
    };
  }

  /**
   * Applies one server event.
   *
   * @param event The event to apply.
   * @returns Nothing.
   */
  apply(event: ServerEvent): void {
    const status = this.status;
    if (event.type === 'acquisition.updated') {
      if (status.kind === 'waiting') {
        const matched =
          status.acquisitionId !== null
            ? event.data.acquisitionId === status.acquisitionId
            : event.data.targetId === status.requestedId;
        if (!matched) {
          return;
        }
        if (event.data.state === 'completed') {
          this.#tracked = null;
          this.#ready(status.requestedId, 'stored');
          return;
        }
        if (event.data.state === 'failed' || event.data.state === 'cancelled') {
          if (this.#tracked?.acquisitionId === event.data.acquisitionId) {
            this.#tracked = null;
          }
          this.#fail(
            status.requestedId,
            event.data.failureReason ?? null,
            event.data.failureDetail
          );
          return;
        }
        this.#tracked = { acquisitionId: event.data.acquisitionId, trackId: status.requestedId };
        if (event.data.progressive === true) {
          this.#ready(status.requestedId, 'progressive');
          return;
        }
        if (event.data.fastStart === true) {
          this.#ready(status.requestedId, 'fast-start');
          return;
        }
        this.status = {
          ...status,
          acquisitionId: event.data.acquisitionId,
          state: event.data.state,
          percent: event.data.percent ?? null,
          awaitingSource: event.data.awaitingSource === true,
          parkReason: event.data.parkReason ?? null
        };
        return;
      }
      const tracked = this.#tracked;
      if (
        tracked !== null &&
        (event.data.acquisitionId === tracked.acquisitionId ||
          event.data.targetId === tracked.trackId)
      ) {
        if (acquisitionIsTerminal(event.data.state)) {
          this.#tracked = null;
        } else if (event.data.acquisitionId !== '') {
          this.#tracked = { acquisitionId: event.data.acquisitionId, trackId: tracked.trackId };
        }
      }
      return;
    }
    if (event.type === 'track.availability') {
      if (event.data.availability !== 'local' && event.data.availability !== 'cached') {
        return;
      }
      if (status.kind === 'waiting' && event.data.trackId === status.requestedId) {
        this.#tracked = null;
        this.#ready(status.requestedId, 'stored');
        return;
      }
      if (this.#tracked?.trackId === event.data.trackId) {
        this.#tracked = null;
      }
    }
  }

  /**
   * Replaces the event state with what the server reports now.
   *
   * After a lost event the client no longer knows whether the track became
   * playable, so it asks the server instead of waiting for a transition that
   * may already have happened.
   *
   * @returns Nothing.
   */
  async resync(): Promise<void> {
    const status = this.status;
    if (status.kind !== 'waiting') {
      return;
    }
    const generation = this.#generation;
    let entries;
    try {
      entries = await this.#api.getAvailability([status.requestedId]);
    } catch {
      return;
    }
    if (generation !== this.#generation || this.status.kind !== 'waiting') {
      return;
    }
    for (const entry of entries) {
      if (entry.state === 'local' || entry.state === 'cached') {
        this.#ready(status.requestedId, 'stored');
        return;
      }
      if (entry.progressive === true) {
        this.#ready(status.requestedId, 'progressive');
        return;
      }
      if (entry.fastStart === true) {
        this.#ready(status.requestedId, 'fast-start');
        return;
      }
    }
  }

  /**
   * Ends the flow without reporting anything.
   *
   * A request already in flight is dropped rather than applied when it
   * answers, so a clear really does stop the acquisition.
   *
   * @returns Nothing.
   */
  clear(): void {
    this.#cancelRetry();
    this.#attempts = 0;
    this.#generation += 1;
    this.status = { kind: 'idle' };
    this.#tracked = null;
  }

  /**
   * Ends the flow when the listener moved on from the track.
   *
   * A tracked acquisition that is still running is reported through
   * `onAbandoned` before the flow clears itself.
   *
   * @returns Nothing.
   */
  leave(): void {
    const tracked = this.#tracked;
    if (tracked !== null) {
      this.#onAbandoned?.(tracked.acquisitionId, tracked.trackId);
    }
    this.clear();
  }

  /**
   * Ends the visible flow while keeping a tracked growing acquisition.
   *
   * A fast-start or progressive stream flips to the playing state and clears
   * the fetch progress; the lossless acquisition behind it keeps running and
   * remains tracked so leaving the song can still abandon it.
   *
   * @returns Nothing.
   */
  detach(): void {
    this.#cancelRetry();
    this.#attempts = 0;
    this.#generation += 1;
    this.status = { kind: 'idle' };
  }

  /**
   * Ends the flow as playable.
   *
   * @param requestedId The id the user asked to play.
   * @param mode Whether the stored file or a growing file is playable.
   * @returns Nothing.
   */
  #ready(requestedId: string, mode: AcquireMode): void {
    this.#cancelRetry();
    if (mode === 'stored') {
      this.#tracked = null;
    }
    this.status = { kind: 'ready', requestedId, mode };
    this.#onReady(mode);
  }

  /**
   * Ends the flow as failed.
   *
   * A cancellation is not reported to the user as a failure, because the user
   * asked for it. The toast names the reason and, when the server recorded
   * it, what it tried: where it searched and how close the nearest result came.
   *
   * @param requestedId The id the user asked to play.
   * @param reason Why the acquisition failed.
   * @param detail What the server tried, in plain words, when it said.
   * @returns Nothing.
   */
  #fail(requestedId: string, reason: FailureReason | null, detail?: string): void {
    if (this.#retryTimer !== null) {
      return;
    }
    if (this.#scheduleRetry(requestedId, reason)) {
      return;
    }
    if (this.#tracked?.trackId === requestedId) {
      this.#tracked = null;
    }
    this.status = { kind: 'failed', requestedId, reason };
    if (reason !== 'cancelled') {
      const label = failureLabel(reason);
      if (detail === undefined || detail === '') {
        this.#onFailed(label);
      } else {
        this.#onFailed(label, detail);
      }
    }
  }

  /**
   * Schedules the next automatic retry of a temporary failure, when one is due.
   *
   * The status stays waiting as searching while the timer runs, so the pill
   * keeps saying that sources are being searched and no failure is shown.
   *
   * @param requestedId The id the user asked to play.
   * @param reason Why the attempt failed.
   * @returns `true` when a retry was scheduled, `false` when none is left.
   */
  #scheduleRetry(requestedId: string, reason: FailureReason | null): boolean {
    const delays = retryDelays(reason);
    if (this.#attempts >= delays.length) {
      return false;
    }
    const delay = delays[this.#attempts];
    this.#attempts += 1;
    this.#tracked = null;
    this.status = {
      kind: 'waiting',
      requestedId,
      acquisitionId: null,
      state: 'searching',
      percent: null,
      awaitingSource: false,
      parkReason: null
    };
    const generation = this.#generation;
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = null;
      if (
        generation !== this.#generation ||
        this.status.kind !== 'waiting' ||
        this.status.requestedId !== requestedId
      ) {
        return;
      }
      void this.#ask(requestedId, true);
    }, delay);
    return true;
  }

  /** Cancels the pending automatic retry timer, when one waits. */
  #cancelRetry(): void {
    if (this.#retryTimer !== null) {
      clearTimeout(this.#retryTimer);
      this.#retryTimer = null;
    }
  }
}
