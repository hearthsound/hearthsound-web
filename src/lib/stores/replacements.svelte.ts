/**
 * Replacement content types as the client last heard them.
 *
 * A `track.upgraded` event names the MIME type of the replacement file, which
 * may differ from the stored file a list reported (an MP3 replaced by a FLAC).
 * The store keeps those types by track id, so a queue item built after the
 * upgrade streams the replacement with the right source choice.
 */
import { SvelteMap } from 'svelte/reactivity';

import type { EventOf, EventStream } from './events.svelte';
import { events } from './events.svelte';

/** The replacement content types the client knows, by track id. */
export class ReplacementStore {
  /** The MIME type of each upgraded track's replacement file. */
  #types = new SvelteMap<string, string>();

  /**
   * Records the replacement's content type from a `track.upgraded` event.
   *
   * @param event The event to apply.
   * @returns Nothing.
   */
  apply(event: EventOf<'track.upgraded'>): void {
    const contentType = event.data.contentType;
    if (contentType === undefined) {
      return;
    }
    this.#types.set(event.data.trackId, contentType);
  }

  /**
   * Returns the replacement content type of a track.
   *
   * @param id The track's client id.
   * @returns The MIME type, or `undefined` when no upgrade was heard of.
   */
  contentType(id: string): string | undefined {
    return this.#types.get(id);
  }

  /**
   * Follows a stream, applying every upgrade event it publishes.
   *
   * @param stream The stream to follow.
   * @returns A function that stops following.
   */
  follow(stream: EventStream): () => void {
    return stream.on('track.upgraded', (event) => this.apply(event));
  }
}

/** The replacement content types the client knows, by track id. */
export const replacements = new ReplacementStore();

replacements.follow(events);
