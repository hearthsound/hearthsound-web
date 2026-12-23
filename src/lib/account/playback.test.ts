/**
 * Tests for the list prewarming calls: the value the settings answer holds,
 * the body a change sends, and how a refused request is worded.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { nativeClient } from '#lib/api/native';

import { PREWARM_LISTS_SETTING, readPrewarmLists, writePrewarmLists } from './playback';

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * Answers the settings read with one value for list prewarming.
 *
 * @param value The value in effect, or `undefined` for no entry.
 */
function settingsAnswer(value: unknown): void {
  vi.spyOn(nativeClient, 'GET').mockResolvedValue({
    data: {
      settings:
        value === undefined
          ? []
          : [
              {
                key: PREWARM_LISTS_SETTING,
                value,
                source: 'server',
                serverValue: false,
                description: ''
              }
            ]
    },
    response: new Response()
  } as never);
}

describe('list prewarming', () => {
  it('reads the value in effect for the account', async () => {
    settingsAnswer(true);
    expect(await readPrewarmLists()).toEqual({ ok: true, value: true });
  });

  it('counts a missing entry as off', async () => {
    settingsAnswer(undefined);
    expect(await readPrewarmLists()).toEqual({ ok: true, value: false });
  });

  it('stores the choice under the setting key', async () => {
    const patch = vi.spyOn(nativeClient, 'PATCH').mockResolvedValue({
      data: { settings: [] },
      response: new Response()
    } as never);

    expect(await writePrewarmLists(true)).toEqual({ ok: true, value: undefined });
    expect(patch).toHaveBeenCalledWith('/api/v1/me/settings', {
      body: { settings: { [PREWARM_LISTS_SETTING]: true } }
    });
  });

  it('answers the refusal the server worded', async () => {
    vi.spyOn(nativeClient, 'PATCH').mockResolvedValue({
      data: undefined,
      error: { code: 'invalid-setting', detail: 'This setting cannot be changed.' },
      response: new Response(null, { status: 400 })
    } as never);

    expect(await writePrewarmLists(true)).toEqual({
      ok: false,
      message: 'This setting cannot be changed.'
    });
  });

  it('answers a refusal for a request that never reached the server', async () => {
    vi.spyOn(nativeClient, 'GET').mockRejectedValue(new Error('offline'));
    vi.spyOn(nativeClient, 'PATCH').mockRejectedValue(new Error('offline'));

    expect(await readPrewarmLists()).toEqual({
      ok: false,
      message: 'Could not read the settings.'
    });
    expect(await writePrewarmLists(false)).toEqual({
      ok: false,
      message: 'Could not save this setting.'
    });
  });
});
