/**
 * Tests for the toast stack: identity, dismissal and notices.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeEventStream, noticeEvent } from '#lib/testing/event-stream';
import { ToastStore, splitSentence, toasts } from './toasts.svelte';

describe('toast stack', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('adds messages with an identity each and keeps them in order', () => {
    const stack = new ToastStore();

    const first = stack.push('Uploading a file');
    const second = stack.push('Could not get this song', 'error');

    expect(first).not.toBe(second);
    expect(stack.items.map((toast) => toast.message)).toEqual([
      'Uploading a file',
      'Could not get this song'
    ]);
    expect(stack.items[1].level).toBe('error');
  });

  it('keeps a message until it is dismissed, without a lifetime of its own', () => {
    const stack = new ToastStore();

    const kept = stack.push('Still here');
    const dropped = stack.push('Gone soon');
    stack.dismiss(dropped);
    expect(stack.items.map((toast) => toast.id)).toEqual([kept]);

    // The view owns the five-second lifetime (k20-r3): the store itself never
    // drops a message, because only the view knows whether it is paused.
    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(stack.items.map((toast) => toast.id)).toEqual([kept]);
  });

  it('shows the notice a save-folder failure publishes, on the live stack', () => {
    // The report of a background write has no request to answer, so the notice
    // the server publishes is the only way the reader hears about it: the
    // running stack follows the stream and shows every notice.
    const items = toasts.items.length;
    toasts.apply(
      noticeEvent(
        'Your save folder could not be written; the file was kept in the managed library.',
        'save-folder-unavailable',
        'warn'
      )
    );

    expect(toasts.items.length).toBe(items + 1);
    expect(toasts.items.at(-1)).toEqual(
      expect.objectContaining({
        level: 'warn',
        message: 'Your save folder could not be written; the file was kept in the managed library.'
      })
    );
    toasts.items = [];
  });

  it('follows a stream and shows every notice it publishes', () => {
    const stack = new ToastStore();
    const stream = new FakeEventStream();
    const stop = stack.follow(stream);

    stream.emit(noticeEvent('Save folder unavailable', 'save-folder-unavailable', 'warn'));
    stop();
    stream.emit(noticeEvent('The server is restarting', undefined, 'info'));

    expect(stack.items.map((toast) => toast.message)).toEqual(['Save folder unavailable']);
  });

  it('shows a notice with the severity it carries', () => {
    const stack = new ToastStore();

    stack.apply(noticeEvent('The server is restarting', undefined, 'info'));
    stack.apply(noticeEvent('Events were lost', 'events-lost', 'warn'));
    stack.apply(noticeEvent('Storage is full', undefined, 'error'));

    expect(stack.items.map((toast) => toast.level)).toEqual(['info', 'warn', 'error']);
  });
});

describe('one-sentence toasts', () => {
  it('splits a long message at its first sentence boundary', () => {
    const stack = new ToastStore();

    stack.push('Could not get this song: no source has it. Searched A: found 0.', 'error');

    expect(stack.items.at(-1)).toEqual(
      expect.objectContaining({
        message: 'Could not get this song: no source has it.',
        details: 'Searched A: found 0.'
      })
    );
  });

  it('keeps a single sentence whole without details', () => {
    const stack = new ToastStore();

    stack.push('Plugin 0.4.1 installed.');

    expect(stack.items.at(-1)).toEqual(
      expect.objectContaining({ message: 'Plugin 0.4.1 installed.' })
    );
    expect(stack.items.at(-1)?.details).toBeUndefined();
  });

  it('appends explicit details after the rest of the message', () => {
    const stack = new ToastStore();

    stack.push('Could not save the playlist. It was locked.', 'error', 'The folder is read-only.');

    expect(stack.items.at(-1)).toEqual(
      expect.objectContaining({
        message: 'Could not save the playlist.',
        details: 'It was locked. The folder is read-only.'
      })
    );
  });

  it('does not split a dotted number or abbreviation', () => {
    expect(splitSentence('Plugin 0.4.1 installed.')).toEqual({
      sentence: 'Plugin 0.4.1 installed.',
      rest: ''
    });
    expect(splitSentence('e.g. this stays whole.')).toEqual({
      sentence: 'e.g. this stays whole.',
      rest: ''
    });
  });
});
