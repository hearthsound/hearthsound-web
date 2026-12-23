/**
 * Prewarming of the tracks a listener sees.
 *
 * A track the server does not hold starts through a quick-start source once it
 * is played, and finding that source is most of the wait. The server can do the
 * finding ahead of time (`hsPrewarm`), so the client names the tracks a listener
 * is likely to press next: the first few remote rows of each list that comes
 * into view, the upcoming rows of the queue, and any row the pointer or the
 * keyboard focus reaches. Nothing is downloaded; the server only searches.
 *
 * Every track is named once in a while at most, since the server keeps what it
 * found for an hour. A server that refuses - an account that may not acquire,
 * or a server without the endpoint - is not asked again in this session.
 */
import { SubsonicError } from '#lib/subsonic/client';
import { vendor, type VendorApi } from '#lib/subsonic/vendor';

/** How many tracks of one list are prewarmed; the server considers no more. */
export const PREWARM_PER_VIEW = 5;

/** How long a named track is not named again; the server keeps it an hour. */
export const PREWARM_REMEMBER_MS = 50 * 60 * 1000;

/** How long after the first row mounts the rows that mount with it still count as one list. */
export const PREWARM_BATCH_MS = 150;

/** The Subsonic errors that mean the server will never prewarm for this session. */
const REFUSALS = new Set([50, 70]);

/** Names the tracks a listener sees to the server, a few at a time. */
export class Prewarmer {
  readonly #api: Pick<VendorApi, 'prewarm'>;
  readonly #now: () => number;
  /** When each track was last named, in milliseconds. */
  readonly #named = new Map<string, number>();
  /** The rows that mounted since the current batch started, in mount order. */
  #batch: string[] = [];
  #timer: ReturnType<typeof setTimeout> | null = null;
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

  /**
   * Notes a remote row that came into view.
   *
   * Rows that mount within {@link PREWARM_BATCH_MS} of each other form one
   * list, and the first {@link PREWARM_PER_VIEW} of them that were not named
   * recently are named together.
   *
   * @param id The track's client id.
   * @returns Nothing.
   */
  row(id: string): void {
    if (this.#refused || !this.#due(id) || this.#batch.includes(id)) {
      return;
    }
    this.#batch.push(id);
    if (this.#timer === null) {
      this.#timer = setTimeout(() => this.#flush(), PREWARM_BATCH_MS);
    }
  }

  /**
   * Names the first remote tracks of a list a component holds, such as the
   * upcoming rows of the queue.
   *
   * @param ids The remote tracks, in the order they are shown.
   * @returns Nothing.
   */
  view(ids: readonly string[]): void {
    this.#send(ids.filter((id) => this.#due(id)).slice(0, PREWARM_PER_VIEW));
  }

  /**
   * Names one track at once, as the pointer or the keyboard focus reaching its
   * row does.
   *
   * @param id The track's client id.
   * @returns Nothing.
   */
  focus(id: string): void {
    if (this.#due(id)) {
      this.#send([id]);
    }
  }

  /** Names the batch that collected since its first row mounted. */
  #flush(): void {
    this.#timer = null;
    const ids = this.#batch.filter((id) => this.#due(id)).slice(0, PREWARM_PER_VIEW);
    this.#batch = [];
    this.#send(ids);
  }

  /**
   * Returns whether a track may be named now.
   *
   * @param id The track's client id.
   * @returns `true` when it was never named, or long enough ago.
   */
  #due(id: string): boolean {
    const at = this.#named.get(id);
    return at === undefined || this.#now() - at > PREWARM_REMEMBER_MS;
  }

  /**
   * Sends one request, unless there is nothing to name or the server refused.
   *
   * @param ids The tracks to name.
   */
  #send(ids: readonly string[]): void {
    if (this.#refused || ids.length === 0) {
      return;
    }
    const at = this.#now();
    for (const id of ids) {
      this.#named.set(id, at);
    }
    this.#api.prewarm(ids).catch((error: unknown) => {
      if (error instanceof SubsonicError && REFUSALS.has(error.code)) {
        this.#refused = true;
      }
    });
  }
}

/** The prewarmer of the client. */
export const prewarmer = new Prewarmer(vendor);
