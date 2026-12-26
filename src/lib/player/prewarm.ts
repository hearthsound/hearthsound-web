/**
 * Prewarming of the tracks a listener is about to play.
 *
 * A track the server does not hold starts through a quick-start source once it
 * is played, and finding that source is most of the wait. The server can do the
 * finding ahead of time (`hsPrewarm`), so the client names the tracks a listener
 * is likely to press next. By default that is only the row the pointer or the
 * keyboard focus reaches (`focus`): each prewarm spends one of the source's
 * hourly searches, and a page of rows would spend many for songs nobody plays.
 * A listener who turned on "prepare every song in a list" (the
 * `acquisition.fast_start.prewarm_lists` account setting) also has the first
 * few remote rows of each list that comes into view and the upcoming rows of
 * the queue named (`list`). Nothing is downloaded; the server only searches,
 * and runs a focused row before any listed one.
 *
 * Every track is named once in a while at most, since the server keeps what it
 * found for an hour; a row named as part of a list is still named again when the
 * pointer reaches it, which moves it to the front of the server's line. A server
 * that refuses - an account that may not acquire, or a server without the
 * endpoint - is not asked again in this session.
 */
import { SubsonicError } from '#lib/subsonic/client';
import { vendor, type PrewarmScope, type VendorApi } from '#lib/subsonic/vendor';

/** How many tracks of one list are prewarmed; the server considers no more. */
export const PREWARM_PER_VIEW = 5;

/** How long a named track is not named again; the server keeps it an hour. */
export const PREWARM_REMEMBER_MS = 50 * 60 * 1000;

/** How long after the first row mounts the rows that mount with it still count as one list. */
export const PREWARM_BATCH_MS = 150;

/** The Subsonic errors that mean the server will never prewarm for this session. */
const REFUSALS = new Set([50, 70]);

/** Names the tracks a listener is about to play to the server, a few at a time. */
export class Prewarmer {
  readonly #api: Pick<VendorApi, 'prewarm'>;
  readonly #now: () => number;
  /** When each track was last named as part of a list, in milliseconds. */
  readonly #listed = new Map<string, number>();
  /** When each track was last named because the listener pointed at it. */
  readonly #focused = new Map<string, number>();
  /** The rows that mounted since the current batch started, in mount order. */
  #batch: string[] = [];
  #timer: ReturnType<typeof setTimeout> | null = null;
  /** Whether the listener turned on prewarming every song of a list. */
  #lists = false;
  /** Whether the server refused, which ends prewarming for the session. */
  #refused = false;

  /**
   * Builds a prewarmer.
   *
   * @param api The vendor call to make.
   * @param now The clock, in milliseconds.
   */
  constructor(api: Pick<VendorApi, 'prewarm'>, now: () => number = () => Date.now()) {
    this.#api = api;
    this.#now = now;
  }

  /** Whether every song of a list is named, not only the one pointed at. */
  get lists(): boolean {
    return this.#lists;
  }

  /**
   * Sets whether every song of a list is named, from the account setting.
   *
   * Turning it off drops the rows collected for a list that was not named yet.
   *
   * @param on The signed-in listener's `acquisition.fast_start.prewarm_lists`.
   * @returns Nothing.
   */
  setLists(on: boolean): void {
    this.#lists = on;
    if (!on) {
      this.#batch = [];
      if (this.#timer !== null) {
        clearTimeout(this.#timer);
        this.#timer = null;
      }
    }
  }

  /**
   * Notes a remote row that came into view.
   *
   * Only while lists are prewarmed: rows that mount within
   * {@link PREWARM_BATCH_MS} of each other form one list, and the first
   * {@link PREWARM_PER_VIEW} of them that were not named recently are named
   * together.
   *
   * @param id The track's client id.
   * @returns Nothing.
   */
  row(id: string): void {
    if (!this.#lists || this.#refused || !this.#listDue(id) || this.#batch.includes(id)) {
      return;
    }
    this.#batch.push(id);
    if (this.#timer === null) {
      this.#timer = setTimeout(() => this.#flush(), PREWARM_BATCH_MS);
    }
  }

  /**
   * Names the first remote tracks of a list a component holds, such as the
   * upcoming rows of the queue; only while lists are prewarmed.
   *
   * @param ids The remote tracks, in the order they are shown.
   * @returns Nothing.
   */
  view(ids: readonly string[]): void {
    if (!this.#lists) {
      return;
    }
    this.#send(ids.filter((id) => this.#listDue(id)).slice(0, PREWARM_PER_VIEW), 'list');
  }

  /**
   * Names one track at once, as the pointer or the keyboard focus reaching its
   * row does. This always happens while prewarming is on at the server, and
   * also for a track already named as part of a list, which the server then
   * searches first.
   *
   * @param id The track's client id.
   * @returns Nothing.
   */
  focus(id: string): void {
    if (this.#due(this.#focused, id)) {
      this.#send([id], 'focus');
    }
  }

  /**
   * Forgets the recent-memory of one track and names it again at once.
   *
   * This is for a track whose file was reported unavailable after the client
   * had already named it: the server searches it again, so a retry is prepared
   * without waiting out the memory.
   *
   * @param id The track's client id.
   * @returns Nothing.
   */
  refocus(id: string): void {
    this.#focused.delete(id);
    this.#listed.delete(id);
    this.focus(id);
  }

  /** Names the batch that collected since its first row mounted. */
  #flush(): void {
    this.#timer = null;
    const ids = this.#batch.filter((id) => this.#listDue(id)).slice(0, PREWARM_PER_VIEW);
    this.#batch = [];
    this.#send(ids, 'list');
  }

  /**
   * Returns whether a track may be named as part of a list now.
   *
   * @param id The track's client id.
   * @returns `true` when it was named neither as part of a list nor because the
   *   listener pointed at it, or long enough ago.
   */
  #listDue(id: string): boolean {
    return this.#due(this.#listed, id) && this.#due(this.#focused, id);
  }

  /**
   * Returns whether a track was not named recently for one reason.
   *
   * @param named When each track was last named for that reason.
   * @param id The track's client id.
   * @returns `true` when it was never named so, or long enough ago.
   */
  #due(named: Map<string, number>, id: string): boolean {
    const at = named.get(id);
    return at === undefined || this.#now() - at > PREWARM_REMEMBER_MS;
  }

  /**
   * Sends one request, unless there is nothing to name or the server refused.
   *
   * @param ids The tracks to name.
   * @param scope Why they are named.
   */
  #send(ids: readonly string[], scope: PrewarmScope): void {
    if (this.#refused || ids.length === 0) {
      return;
    }
    const at = this.#now();
    const named = scope === 'focus' ? this.#focused : this.#listed;
    for (const id of ids) {
      named.set(id, at);
    }
    this.#api.prewarm(ids, scope).catch((error: unknown) => {
      if (error instanceof SubsonicError && REFUSALS.has(error.code)) {
        this.#refused = true;
      }
    });
  }
}

/** The prewarmer of the client. */
export const prewarmer = new Prewarmer(vendor);
