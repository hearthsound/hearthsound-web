/**
 * Media Source Extensions playback of a growing stream.
 *
 * The server streams a growing file (a progressive yt-dlp download or a
 * fast-start copy) as MP3 bytes that end when the file stops growing. With MSE
 * the player feeds those bytes into a `SourceBuffer`, so it can start at once,
 * show the received range on the seek bar, and seek inside it. Where MSE or
 * MP3 in MSE is unsupported the attachment returns `null` and the player falls
 * back to a plain audio element fed the same URL.
 */
import type { AudioLike } from './audio';

/** Seconds of audio ahead of the playhead to fetch before pausing the fetcher. */
const AHEAD_PAUSE_SECS = 120;

/** Seconds of audio ahead of the playhead to resume fetching at. */
const AHEAD_RESUME_SECS = 60;

/** Seconds of played audio to keep behind the playhead. */
const BEHIND_KEEP_SECS = 30;

/** How often backpressure rechecks the playhead without a `timeupdate`. */
const ROOM_POLL_MS = 250;

/** A growing stream fed into a media element through Media Source Extensions. */
export interface GrowingStream {
  /** Start of the buffered range holding the playhead, in element seconds. */
  bufferedStart(): number;
  /** End of that buffered range, in element seconds. */
  bufferedEnd(): number;
  /** Stops fetching, detaches the source and revokes its object URL. */
  close(): void;
}

/** What the player shows about a growing stream it is playing. */
export interface GrowingView {
  /** The track the growing stream belongs to. */
  id: string;
  /** Whether the growing stream is a fast-start copy or the download itself. */
  kind: 'fast-start' | 'progressive';
  /** The download's percentage, when the server reported one. */
  percent: number | null;
  /** Whether the stored file is ready to switch to. */
  stored: boolean;
  /** How far the element has received audio, in seconds. */
  receivedSecs: number;
}

/** Attaches a growing stream URL to an element, or returns null when MSE cannot play it. */
export type AttachGrowing = (
  element: AudioLike,
  url: string,
  onFailed: () => void
) => GrowingStream | null;

/** The constructor of a MediaSource implementation, managed or standard. */
interface MediaSourceConstructor {
  /** Creates a new, closed MediaSource. */
  new (): MediaSource;
  /** Reports whether a MIME type can be appended. */
  isTypeSupported(type: string): boolean;
}

/**
 * Picks the MediaSource implementation the browser offers.
 *
 * Managed Media Source (Safari on iOS) is preferred when present; standard
 * Media Source is the fallback.
 *
 * @returns The constructor, or `null` when neither exists.
 */
function mediaSourceConstructor(): MediaSourceConstructor | null {
  const scope = globalThis as typeof globalThis & {
    ManagedMediaSource?: MediaSourceConstructor;
  };
  if (scope.ManagedMediaSource !== undefined) {
    return scope.ManagedMediaSource;
  }
  if (typeof MediaSource !== 'undefined') {
    return MediaSource;
  }
  return null;
}

/**
 * Attaches a growing stream URL to an audio element through Media Source
 * Extensions.
 *
 * On `null` the caller must load the URL as a plain element source instead.
 * When MSE is used, each fetched chunk is appended and the fetch pauses while
 * more than two minutes are buffered ahead, evicting audio more than thirty
 * seconds behind the playhead when the buffer quota is exceeded. The body
 * ending ends the source; a fetch, read or append failure ends it with a
 * network error and calls `onFailed`.
 *
 * @param element The audio element to attach to.
 * @param url The same-origin growing stream URL.
 * @param onFailed Called once when the stream fails after it was attached.
 * @returns The handle on the growing stream, or `null` when MSE cannot be used.
 */
export function attachMediaSource(
  element: AudioLike,
  url: string,
  onFailed: () => void
): GrowingStream | null {
  if (typeof HTMLMediaElement === 'undefined' || !(element instanceof HTMLMediaElement)) {
    return null;
  }
  const ctor = mediaSourceConstructor();
  if (ctor === null || !ctor.isTypeSupported('audio/mpeg')) {
    return null;
  }
  let source: MediaSource;
  try {
    source = new ctor();
  } catch {
    return null;
  }
  if ('disableRemotePlayback' in element) {
    (element as HTMLMediaElement & { disableRemotePlayback: boolean }).disableRemotePlayback = true;
  }
  let objectUrl: string;
  try {
    objectUrl = URL.createObjectURL(source);
  } catch {
    return null;
  }
  element.src = objectUrl;

  const media = element;
  const abort = new AbortController();
  let closed = false;
  let failed = false;
  let started = false;
  let buffer: SourceBuffer | null = null;

  /** Returns the buffered range holding the playhead, else the last, else zeros. */
  const rangeAtPlayhead = (): [number, number] => {
    if (buffer === null || buffer.buffered.length === 0) {
      return [0, 0];
    }
    for (let index = 0; index < buffer.buffered.length; index += 1) {
      if (
        media.currentTime >= buffer.buffered.start(index) &&
        media.currentTime <= buffer.buffered.end(index)
      ) {
        return [buffer.buffered.start(index), buffer.buffered.end(index)];
      }
    }
    const last = buffer.buffered.length - 1;
    return [buffer.buffered.start(last), buffer.buffered.end(last)];
  };

  /** Ends the source when it is open. */
  const endOfStream = (error?: EndOfStreamError): void => {
    if (source.readyState !== 'open') {
      return;
    }
    try {
      source.endOfStream(error);
    } catch {
      // The source buffer is still updating; the end of the fetch still ends it
      // once the last append settles, or the error path has already failed.
    }
  };

  /** Fails the stream once, ending the source and telling the player. */
  const fail = (): void => {
    if (closed || failed) {
      return;
    }
    failed = true;
    endOfStream('network');
    onFailed();
  };

  /** Resolves when the source buffer finishes its pending update. */
  const waitUpdate = (target: SourceBuffer): Promise<void> => {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const cleanup = (): void => {
      target.removeEventListener('updateend', onUpdate);
      target.removeEventListener('error', onError);
    };
    const onUpdate = (): void => {
      cleanup();
      resolve();
    };
    const onError = (): void => {
      cleanup();
      reject(new Error('the audio buffer failed'));
    };
    target.addEventListener('updateend', onUpdate);
    target.addEventListener('error', onError);
    return promise;
  };

  /** Waits one tick for the playhead to move, or a quarter second. */
  const waitTick = (): Promise<void> => {
    const { promise, resolve } = Promise.withResolvers<void>();
    let timer = 0;
    const done = (): void => {
      window.clearTimeout(timer);
      media.removeEventListener('timeupdate', done);
      resolve();
    };
    timer = window.setTimeout(done, ROOM_POLL_MS);
    media.addEventListener('timeupdate', done);
    return promise;
  };

  /** Waits while more than {@link AHEAD_PAUSE_SECS} are buffered ahead. */
  const waitForRoom = async (target: SourceBuffer): Promise<void> => {
    let paused = false;
    while (!closed && !failed) {
      const end = target.buffered.length > 0 ? target.buffered.end(target.buffered.length - 1) : 0;
      const ahead = end - media.currentTime;
      if (!paused && ahead <= AHEAD_PAUSE_SECS) {
        return;
      }
      if (paused && ahead <= AHEAD_RESUME_SECS) {
        return;
      }
      if (ahead > AHEAD_PAUSE_SECS) {
        paused = true;
      }
      await waitTick();
    }
  };

  /** Appends one chunk, evicting played audio once when the buffer is full. */
  const appendChunk = async (target: SourceBuffer, chunk: Uint8Array): Promise<void> => {
    const append = async (): Promise<void> => {
      target.appendBuffer(chunk as unknown as BufferSource);
      await waitUpdate(target);
    };
    try {
      await append();
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'QuotaExceededError')) {
        throw error;
      }
      const end = target.buffered.length > 0 ? target.buffered.end(target.buffered.length - 1) : 0;
      const start = Math.max(0, media.currentTime - BEHIND_KEEP_SECS);
      if (end > start && !target.updating) {
        const { promise, resolve } = Promise.withResolvers<void>();
        const done = (): void => {
          target.removeEventListener('updateend', done);
          resolve();
        };
        target.addEventListener('updateend', done);
        target.remove(start, end);
        await promise;
      }
      await append();
    }
  };

  /** Reads the stream and appends it until the body ends or the stream fails. */
  const open = async (): Promise<void> => {
    if (closed || failed) {
      return;
    }
    const target = source.addSourceBuffer('audio/mpeg');
    target.mode = 'sequence';
    buffer = target;
    let response: Response;
    try {
      response = await fetch(url, { credentials: 'same-origin', signal: abort.signal });
    } catch {
      if (!closed) {
        fail();
      }
      return;
    }
    if (!response.ok || response.body === null) {
      fail();
      return;
    }
    const reader = response.body.getReader();
    try {
      for (;;) {
        await waitForRoom(target);
        if (closed || failed) {
          await reader.cancel().catch(() => undefined);
          return;
        }
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (closed || failed) {
          await reader.cancel().catch(() => undefined);
          return;
        }
        if (value !== undefined) {
          await appendChunk(target, value);
        }
      }
      if (closed || failed) {
        return;
      }
      if (target.updating) {
        await waitUpdate(target);
      }
      endOfStream();
    } catch {
      if (!closed) {
        fail();
      }
    }
  };

  source.addEventListener('sourceopen', () => {
    if (started || closed || failed) {
      return;
    }
    started = true;
    void open();
  });

  return {
    bufferedStart: () => rangeAtPlayhead()[0],
    bufferedEnd: () => rangeAtPlayhead()[1],
    close: () => {
      if (closed) {
        return;
      }
      closed = true;
      abort.abort();
      endOfStream();
      if (media.src === objectUrl) {
        media.pause();
        media.removeAttribute('src');
        media.load();
      }
      try {
        URL.revokeObjectURL(objectUrl);
      } catch {
        // The URL was already revoked.
      }
    }
  };
}

/** The estimator constants exposed for tests. */
export const GROWING_CONSTANTS = {
  aheadPauseSecs: AHEAD_PAUSE_SECS,
  aheadResumeSecs: AHEAD_RESUME_SECS,
  behindKeepSecs: BEHIND_KEEP_SECS
} as const;
