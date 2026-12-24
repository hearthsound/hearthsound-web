/**
 * The lyrics panel of the now-playing view.
 *
 * A song with a sidecar `.lrc` file shows synced lyrics: the Lyrics | Queue
 * switch appears, the source line names the sidecar file, and the line marked
 * current follows playback. A song with embedded lyrics shows the unsynced
 * layout with its verses and the `embedded tags` source. Switching between
 * Lyrics and Queue keeps either panel available while the lyrics are there.
 */
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';

import { openNowPlaying, signIn, state, waitForLibrary } from './support';

/**
 * Selects one song row from the library songs list.
 *
 * @param page The page to look on.
 * @param title The song's title.
 * @returns The row's locator.
 */
function songRow(page: Page, title: string): Locator {
  return page.locator('.hs-track-row').filter({ hasText: title });
}

test('a sidecar file gives synced lyrics that follow playback', async ({ page, context }) => {
  await signIn(page);
  await waitForLibrary(context);
  await page.goto(`${state().baseUrl}/library/songs`);
  await songRow(page, 'Test Song 1').locator('.hs-track-row__lead').click({ force: true });
  await openNowPlaying(page);

  const view = page.locator('.hs-now-playing');
  await expect(view.locator('.hs-now-playing__switch')).toBeVisible();
  await expect(view.getByText('Lyrics from 01 - Test Song 1.lrc')).toBeVisible();

  const current = view.locator('.hs-lyrics-line[aria-current="true"]');
  await expect(current).toHaveText('First fixture line');
  await expect(current).toHaveText('Second fixture line', { timeout: 5000 });

  // The switch hands the right column to the queue and back.
  await view.getByRole('tab', { name: 'Queue' }).click();
  await expect(view.locator('.hs-now-playing__panel .hs-track-list')).toBeVisible();
  await view.getByRole('tab', { name: 'Lyrics' }).click();
  await expect(view.locator('.hs-lyrics')).toBeVisible();
});

test('embedded lyrics show the unsynced layout in verses', async ({ page, context }) => {
  await signIn(page);
  await waitForLibrary(context);
  await page.goto(`${state().baseUrl}/library/songs`);
  await songRow(page, 'Test Song 2').locator('.hs-track-row__lead').click({ force: true });
  await openNowPlaying(page);

  const view = page.locator('.hs-now-playing');
  await expect(view.locator('.hs-now-playing__switch')).toBeVisible();
  await expect(view.getByText('Lyrics from embedded tags')).toBeVisible();
  await expect(view.getByText('Not synced to the music')).toBeVisible();

  const verses = view.locator('.hs-lyrics--unsynced .hs-lyrics-line');
  await expect(verses).toHaveCount(2);
  await expect(verses.nth(0)).toContainText('Plain line one');
  await expect(verses.nth(0)).toContainText('Plain line two');
  await expect(verses.nth(1)).toContainText('Second verse line');
  await expect(view.locator('.hs-lyrics-line[aria-current="true"]')).toHaveCount(0);
});
