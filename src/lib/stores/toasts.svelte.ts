/**
 * The toast stack.
 *
 * Short-lived messages the shell renders in its corner: a failed upload, an
 * acquisition that could not be completed, a server notice. Each toast carries
 * a severity the shell styles; the view that draws a message owns its lifetime
 * and dismisses it, because only the view knows whether the pointer or focus
 * is holding it open.
 */
import { events } from './events.svelte';
import type { EventOf, EventStream } from './events.svelte';

/** How much attention a toast asks for. */
export type ToastLevel = 'info' | 'warn' | 'error';

/** One message in the stack. */
export interface Toast {
  /** The toast's identity, unique within the stack. */
  id: number;
  /** The severity the shell styles. */
  level: ToastLevel;
  /** The message shown, one sentence when the text had more. */
  message: string;
  /** The rest of the text, shown through the toast's Details action. */
  details?: string;
}

/**
 * Splits a message at the first sentence boundary.
 *
 * A boundary is a period, exclamation mark or question mark followed by
 * whitespace and a capital letter, digit, quote or opening parenthesis, so
 * version numbers (`0.4.1`) and abbreviations (`e.g.`) stay whole. Text with
 * no boundary stays one sentence with no rest.
 *
 * @param text The message to split.
 * @returns The first sentence and the remaining text, trimmed.
 */
export function splitSentence(text: string): { sentence: string; rest: string } {
  const trimmed = text.trim();
  const match = /[.!?](?=\s+[A-Z0-9"'(])/.exec(trimmed);
  if (match === null) {
    return { sentence: trimmed, rest: '' };
  }
  const end = match.index + 1;
  return { sentence: trimmed.slice(0, end).trim(), rest: trimmed.slice(end).trim() };
}

/** How long a toast stays on screen, in milliseconds (k20-r3). */
export const TOAST_LIFETIME_MS = 5000;

/** The toast stack. */
export class ToastStore {
  /** The messages on screen, oldest first. */
  items = $state<Toast[]>([]);

  #nextId = 1;

  /**
   * Adds a message.
   *
   * The toast shows the first sentence of the message; any further sentences,
   * and the explicit details after them, are kept for the Details action. The
   * message stays until it is dismissed; the view that draws it runs its
   * lifetime (k20-r3).
   *
   * @param message The message shown; only its first sentence is on the toast.
   * @param level The severity to style it with.
   * @param details Additional explanation kept behind the Details action.
   * @returns The new toast's id.
   */
  push(message: string, level: ToastLevel = 'info', details?: string): number {
    const id = this.#nextId++;
    const split = splitSentence(message);
    const detail = [split.rest, (details ?? '').trim()].filter((part) => part !== '').join(' ');
    const toast: Toast = { id, level, message: split.sentence };
    if (detail !== '') {
      toast.details = detail;
    }
    this.items = [...this.items, toast];
    return id;
  }

  /**
   * Removes a message.
   *
   * Dismissing a toast the stack no longer holds changes nothing.
   *
   * @param id The id the toast was pushed with.
   * @returns Nothing.
   */
  dismiss(id: number): void {
    this.items = this.items.filter((toast) => toast.id !== id);
  }

  /**
   * Shows a server notice as a toast.
   *
   * @param event The notice to show.
   * @returns Nothing.
   */
  apply(event: EventOf<'system.notice'>): void {
    const level = event.data.level;
    this.push(event.data.message, level === 'error' ? 'error' : level === 'warn' ? 'warn' : 'info');
  }

  /**
   * Follows a stream, showing every notice it publishes.
   *
   * @param stream The stream to follow.
   * @returns A function that stops following.
   */
  follow(stream: EventStream): () => void {
    return stream.on('system.notice', (event) => this.apply(event));
  }
}

/** The toast stack of the running client. */
export const toasts = new ToastStore();

// Every notice the server publishes is shown, which is how a save that could not
// be written into the account's folder reaches the reader
// (`save-folder-unavailable`, UR4): the report of a background write has no
// request to answer.
toasts.follow(events);
