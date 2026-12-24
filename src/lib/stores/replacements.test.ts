/**
 * Tests for the replacement store: the content types it reports and the
 * upgrade events it follows.
 */
import { describe, expect, it } from 'vitest';

import { FakeEventStream, upgradedEvent } from '#lib/testing/event-stream';
import { ReplacementStore } from './replacements.svelte';

describe('replacement store', () => {
  it('reports nothing about an id it never heard of', () => {
    const store = new ReplacementStore();

    expect(store.contentType('tr_1')).toBeUndefined();
  });

  it('records the replacement content type of an upgraded track', () => {
    const store = new ReplacementStore();

    store.apply(upgradedEvent('tr_1', 'lossless', 1200, 'audio/flac'));
    store.apply(upgradedEvent('tr_2', 'lossless'));

    expect(store.contentType('tr_1')).toBe('audio/flac');
    expect(store.contentType('tr_2')).toBeUndefined();
  });

  it('follows a stream and stops following when the subscription ends', () => {
    const store = new ReplacementStore();
    const stream = new FakeEventStream();

    const stop = store.follow(stream);
    stream.emit(upgradedEvent('tr_1', 'lossless', undefined, 'audio/flac'));
    expect(store.contentType('tr_1')).toBe('audio/flac');

    stop();
    stream.emit(upgradedEvent('tr_2', 'lossless', undefined, 'audio/flac'));
    expect(store.contentType('tr_2')).toBeUndefined();
  });
});
