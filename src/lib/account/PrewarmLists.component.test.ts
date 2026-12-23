/**
 * The list prewarming row: it shows the stored choice, saves a change the
 * moment it happens and tells the prewarmer, and puts the switch back when the
 * server refuses.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { prewarmer } from '#lib/player/prewarm';

import PrewarmLists from './PrewarmLists.svelte';
import { readPrewarmLists, writePrewarmLists } from './playback';

vi.mock('./playback', async (importOriginal) => {
  const actual = await importOriginal<typeof Playback>();
  return {
    ...actual,
    readPrewarmLists: vi.fn(),
    writePrewarmLists: vi.fn()
  };
});

import type * as Playback from './playback';

afterEach(() => {
  cleanup();
  vi.mocked(readPrewarmLists).mockReset();
  vi.mocked(writePrewarmLists).mockReset();
  prewarmer.setLists(false);
});

/** Returns the row's switch once the stored choice was read. */
async function loadedSwitch(): Promise<HTMLButtonElement> {
  const control = screen.getByRole<HTMLButtonElement>('switch', {
    name: 'Prepare every song in a list'
  });
  await waitFor(() => expect(control.disabled).toBe(false));
  return control;
}

describe('list prewarming', () => {
  it('shows the stored choice', async () => {
    vi.mocked(readPrewarmLists).mockResolvedValue({ ok: true, value: true });
    render(PrewarmLists);

    expect((await loadedSwitch()).getAttribute('aria-checked')).toBe('true');
  });

  it('saves a change and tells the prewarmer', async () => {
    vi.mocked(readPrewarmLists).mockResolvedValue({ ok: true, value: false });
    vi.mocked(writePrewarmLists).mockResolvedValue({ ok: true, value: undefined });
    render(PrewarmLists);

    await fireEvent.click(await loadedSwitch());

    await waitFor(() => expect(writePrewarmLists).toHaveBeenCalledWith(true));
    await waitFor(() => expect(prewarmer.lists).toBe(true));
  });

  it('puts the switch back and says why when the server refuses', async () => {
    vi.mocked(readPrewarmLists).mockResolvedValue({ ok: true, value: false });
    vi.mocked(writePrewarmLists).mockResolvedValue({ ok: false, message: 'Not allowed.' });
    render(PrewarmLists);

    const control = await loadedSwitch();
    await fireEvent.click(control);

    expect((await screen.findByRole('alert')).textContent).toContain('Not allowed.');
    expect(control.getAttribute('aria-checked')).toBe('false');
    expect(prewarmer.lists).toBe(false);
  });
});
