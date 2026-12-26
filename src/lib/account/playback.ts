/**
 * The playback preferences of the signed-in account.
 *
 * Prewarming every song of a list (`acquisition.fast_start.prewarm_lists`) is
 * a per-account setting: by default only the song the pointer or the focus
 * reaches is prepared, because each prepared song spends one of the server's
 * hourly searches. The account page turns it on or off here, and the layout
 * reads it once per signed-in account so the prewarmer knows what to send.
 * Every call answers the account area's {@link LinkResult}, including a
 * request the network refused.
 */
import { nativeClient } from '#lib/api/native';
import { problemMessage } from '#lib/admin/problem';

import type { LinkResult } from './services';

/** The setting key list prewarming is stored under. */
export const PREWARM_LISTS_SETTING = 'acquisition.fast_start.prewarm_lists';

/** The setting key autoplay is stored under. */
export const AUTOPLAY_SETTING = 'radio.autoplay';

/** The setting key artist spacing is stored under. */
export const ARTIST_SPACING_SETTING = 'radio.artist_spacing';

/**
 * Reads whether every song of a list is prepared for the caller.
 *
 * The settings answer carries every overridable setting with the value in
 * effect for the caller, which is the server's default when the account has
 * no override; anything but `true` counts as off.
 *
 * @returns Whether list prewarming is on, or the refusal.
 */
export async function readPrewarmLists(): Promise<LinkResult<boolean>> {
  try {
    const answer = await nativeClient.GET('/api/v1/me/settings');
    if (answer.data === undefined) {
      return { ok: false, message: problemMessage(answer.error, 'Could not load the settings.') };
    }
    const entry = answer.data.settings.find((setting) => setting.key === PREWARM_LISTS_SETTING);
    const value: unknown = entry?.value;
    return { ok: true, value: value === true };
  } catch {
    return { ok: false, message: 'Could not read the settings.' };
  }
}

/**
 * Stores whether every song of a list is prepared for the caller.
 *
 * @param on Whether list prewarming is on.
 * @returns Nothing, or the refusal.
 */
export async function writePrewarmLists(on: boolean): Promise<LinkResult<void>> {
  try {
    // The document types a setting's value as a free-form object, because a
    // setting may be one; this one is a boolean, so the body is named as the
    // one member it carries.
    const body = { settings: { [PREWARM_LISTS_SETTING]: on } } as unknown as {
      settings: Record<string, never>;
    };
    const answer = await nativeClient.PATCH('/api/v1/me/settings', { body });
    if (answer.data === undefined) {
      return { ok: false, message: problemMessage(answer.error, 'Could not save the setting.') };
    }
    return { ok: true, value: undefined };
  } catch {
    return { ok: false, message: 'Could not save this setting.' };
  }
}

/**
 * Reads whether Autoplay is on for the caller.
 *
 * The settings answer carries the value in effect, which is the server's
 * default when the account has no override; anything but `true` counts as off.
 *
 * @returns Whether Autoplay is on, or the refusal.
 */
export async function readAutoplay(): Promise<LinkResult<boolean>> {
  try {
    const answer = await nativeClient.GET('/api/v1/me/settings');
    if (answer.data === undefined) {
      return { ok: false, message: problemMessage(answer.error, 'Could not load the settings.') };
    }
    const entry = answer.data.settings.find((setting) => setting.key === AUTOPLAY_SETTING);
    const value: unknown = entry?.value;
    return { ok: true, value: value === true };
  } catch {
    return { ok: false, message: 'Could not read the settings.' };
  }
}

/**
 * Stores whether Autoplay is on for the caller.
 *
 * @param on Whether Autoplay is on.
 * @returns Nothing, or the refusal.
 */
export async function writeAutoplay(on: boolean): Promise<LinkResult<void>> {
  try {
    const body = { settings: { [AUTOPLAY_SETTING]: on } } as unknown as {
      settings: Record<string, never>;
    };
    const answer = await nativeClient.PATCH('/api/v1/me/settings', { body });
    if (answer.data === undefined) {
      return { ok: false, message: problemMessage(answer.error, 'Could not save the setting.') };
    }
    return { ok: true, value: undefined };
  } catch {
    return { ok: false, message: 'Could not save this setting.' };
  }
}

/**
 * Reads how many songs play on a station before the same artist comes back.
 *
 * @returns The spacing from 1 to 10, or the refusal.
 */
export async function readArtistSpacing(): Promise<LinkResult<number>> {
  try {
    const answer = await nativeClient.GET('/api/v1/me/settings');
    if (answer.data === undefined) {
      return { ok: false, message: problemMessage(answer.error, 'Could not load the settings.') };
    }
    const entry = answer.data.settings.find((setting) => setting.key === ARTIST_SPACING_SETTING);
    const value: unknown = entry?.value;
    const spacing = typeof value === 'number' ? Math.round(value) : 4;
    return { ok: true, value: Math.min(10, Math.max(1, Number.isFinite(spacing) ? spacing : 4)) };
  } catch {
    return { ok: false, message: 'Could not read the settings.' };
  }
}

/**
 * Stores how many songs play on a station before the same artist comes back.
 *
 * @param spacing The spacing from 1 to 10.
 * @returns Nothing, or the refusal.
 */
export async function writeArtistSpacing(spacing: number): Promise<LinkResult<void>> {
  try {
    const body = { settings: { [ARTIST_SPACING_SETTING]: spacing } } as unknown as {
      settings: Record<string, never>;
    };
    const answer = await nativeClient.PATCH('/api/v1/me/settings', { body });
    if (answer.data === undefined) {
      return { ok: false, message: problemMessage(answer.error, 'Could not save the setting.') };
    }
    return { ok: true, value: undefined };
  } catch {
    return { ok: false, message: 'Could not save this setting.' };
  }
}
