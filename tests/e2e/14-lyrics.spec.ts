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
import type { BrowserContext, Locator, Page } from '@playwright/test';

import { openNowPlaying, signIn, state, waitForLibrary } from './support';

declare global {
  interface Window {
    /** Scroll events the panel fired during the browsing test. */
    __lyricsScrolls?: number;
  }
}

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

/**
 * Signs in, plays one library song and opens the now-playing view.
 *
 * @param page The page to drive.
 * @param context The page's browser context.
 * @param title The song's title.
 * @returns Nothing.
 */
async function playSong(page: Page, context: BrowserContext, title: string): Promise<void> {
  await signIn(page);
  await waitForLibrary(context);
  await page.goto(`${state().baseUrl}/library/songs`);
  await songRow(page, title).locator('.hs-track-row__lead').click({ force: true });
  await openNowPlaying(page);
}

/** One line change sampled frame by frame. */
interface MotionSample {
  /** The column's translateY on each sampled frame, in px. */
  ty: number[];
  /** The new current line's opacity on each sampled frame. */
  curOpacity: number[];
  /** The previous line's opacity on each sampled frame. */
  prevOpacity: number[];
  /** How many scroll events the panel fired. */
  scrolls: number;
  /** The panel's scrollTop after the sample. */
  scrollTop: number;
  /** The panel's computed overflow-y after the sample. */
  overflowY: string;
}

/**
 * Samples the next synced-line change for 700 ms from a MutationObserver on
 * the current-line marker, recording the column transform, both lines'
 * opacities and the panel's scroll activity.
 *
 * @param page The page to sample in.
 * @returns The collected samples.
 */
async function sampleNextLine(page: Page): Promise<MotionSample> {
  return page.evaluate(async () => {
    const { promise, resolve, reject } = Promise.withResolvers<MotionSample>();
    const panel = document.querySelector<HTMLDivElement>('.hs-now-playing__panel');
    const column = document.querySelector<HTMLDivElement>('.hs-lyrics:not(.hs-lyrics--unsynced)');
    if (panel === null || column === null) {
      reject(new Error('the synced lyrics panel is missing'));
      return promise;
    }
    const prev = column.querySelector<HTMLElement>('.hs-lyrics-line[aria-current="true"]');
    if (prev === null) {
      reject(new Error('no lyric line is current'));
      return promise;
    }
    let scrolls = 0;
    panel.addEventListener('scroll', () => {
      scrolls += 1;
    });
    const observer = new MutationObserver(() => {
      const cur = column.querySelector<HTMLElement>('.hs-lyrics-line[aria-current="true"]');
      if (cur === null || cur === prev) {
        return;
      }
      observer.disconnect();
      clearTimeout(timer);
      const ty: number[] = [];
      const curOpacity: number[] = [];
      const prevOpacity: number[] = [];
      const start = performance.now();
      const step = () => {
        ty.push(new DOMMatrixReadOnly(getComputedStyle(column).transform).m42);
        curOpacity.push(Number.parseFloat(getComputedStyle(cur).opacity));
        prevOpacity.push(Number.parseFloat(getComputedStyle(prev).opacity));
        if (performance.now() - start < 700) {
          requestAnimationFrame(step);
          return;
        }
        resolve({
          ty,
          curOpacity,
          prevOpacity,
          scrolls,
          scrollTop: panel.scrollTop,
          overflowY: getComputedStyle(panel).overflowY
        });
      };
      requestAnimationFrame(step);
    });
    const timer = setTimeout(() => {
      observer.disconnect();
      reject(new Error('no lyric line changed within 6 s'));
    }, 6000);
    observer.observe(column, {
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-current']
    });
    return promise;
  });
}

/**
 * Filters samples strictly between the first and last sample.
 *
 * @param values The sampled values in order.
 * @returns The intermediate values.
 */
function intermediate(values: number[]): number[] {
  const first = values[0];
  const last = values[values.length - 1];
  if (first === undefined || last === undefined) {
    return [];
  }
  const low = Math.min(first, last);
  const high = Math.max(first, last);
  return values.filter((value) => value > low && value < high);
}

/**
 * Measures how far the current line's centre sits from the panel's centre.
 *
 * @param page The page to measure.
 * @returns The absolute distance in px.
 */
async function centreGap(page: Page): Promise<number> {
  return page.evaluate(() => {
    const panel = document.querySelector<HTMLElement>('.hs-now-playing__panel');
    const line = document.querySelector<HTMLElement>('.hs-lyrics-line[aria-current="true"]');
    if (panel === null || line === null) {
      throw new Error('the panel or its current line is missing');
    }
    const panelBox = panel.getBoundingClientRect();
    const lineBox = line.getBoundingClientRect();
    return Math.abs(lineBox.top + lineBox.height / 2 - (panelBox.top + panelBox.height / 2));
  });
}

test('a sidecar file gives synced lyrics that follow playback', async ({ page, context }) => {
  await playSong(page, context, 'Test Song 1');

  const view = page.locator('.hs-now-playing');
  await expect(view.locator('.hs-now-playing__switch')).toBeVisible();
  await expect(view.getByText('Lyrics from 01 - Test Song 1.lrc')).toBeVisible();

  const current = view.locator('.hs-lyrics-line[aria-current="true"]');
  await expect(current).toHaveText('First fixture line');
  await expect(current).toHaveText('Second fixture line', { timeout: 5000 });

  const sample = await sampleNextLine(page);
  expect(sample.scrolls).toBe(0);
  expect(sample.scrollTop).toBe(0);
  expect(sample.overflowY).toBe('hidden');
  expect(sample.ty.length).toBeGreaterThan(3);
  for (let index = 1; index < sample.ty.length; index += 1) {
    expect(sample.ty[index]!).toBeLessThanOrEqual(sample.ty[index - 1]! + 0.01);
  }
  expect(intermediate(sample.ty).length).toBeGreaterThanOrEqual(3);
  expect(sample.curOpacity.some((value) => value > 0.55 && value < 1)).toBe(true);
  expect(sample.prevOpacity.some((value) => value > 0.55 && value < 1)).toBe(true);
  expect(sample.curOpacity.at(-1)).toBe(1);
  await expect.poll(() => centreGap(page)).toBeLessThanOrEqual(1);

  // The switch hands the right column to the queue and back.
  await view.getByRole('tab', { name: 'Queue' }).click();
  await expect(view.locator('.hs-now-playing__panel .hs-track-list')).toBeVisible();
  await view.getByRole('tab', { name: 'Lyrics' }).click();
  await expect(view.locator('.hs-lyrics')).toBeVisible();
});

test('the reader can browse synced lyrics and they return at the next line', async ({
  page,
  context
}) => {
  await playSong(page, context, 'Test Song 1');
  const view = page.locator('.hs-now-playing');
  const current = view.locator('.hs-lyrics-line[aria-current="true"]');
  await expect(current).toHaveText('First fixture line');

  const initial = await page.evaluate(() => {
    const panel = document.querySelector<HTMLDivElement>('.hs-now-playing__panel');
    const column = document.querySelector<HTMLDivElement>('.hs-lyrics:not(.hs-lyrics--unsynced)');
    if (panel === null || column === null) {
      throw new Error('the synced lyrics panel is missing');
    }
    const initialOffset = Number.parseFloat(column.style.getPropertyValue('--hs-lyrics-offset'));
    window.__lyricsScrolls = 0;
    panel.addEventListener('scroll', () => {
      window.__lyricsScrolls = (window.__lyricsScrolls ?? 0) + 1;
    });
    const box = panel.getBoundingClientRect();
    return { initialOffset, x: box.left + box.width / 2, y: box.top + box.height / 2 };
  });

  await page.mouse.move(initial.x, initial.y);
  await page.mouse.wheel(0, 60);

  const browsed = await page.evaluate(() => {
    const panel = document.querySelector<HTMLDivElement>('.hs-now-playing__panel');
    const column = document.querySelector<HTMLDivElement>('.hs-lyrics:not(.hs-lyrics--unsynced)');
    if (panel === null || column === null) {
      throw new Error('the synced lyrics panel is missing');
    }
    return {
      offset: Number.parseFloat(column.style.getPropertyValue('--hs-lyrics-offset')),
      instant: column.classList.contains('hs-lyrics--instant'),
      scrolls: window.__lyricsScrolls ?? 0
    };
  });
  expect(browsed.offset).toBeCloseTo(initial.initialOffset - 60, 1);
  expect(browsed.instant).toBe(true);
  expect(browsed.scrolls).toBe(0);

  await expect(current).toHaveText('Second fixture line', { timeout: 5000 });
  await expect.poll(() => centreGap(page)).toBeLessThanOrEqual(1);
  const settled = await page.evaluate(
    () =>
      document
        .querySelector<HTMLElement>('.hs-lyrics:not(.hs-lyrics--unsynced)')
        ?.classList.contains('hs-lyrics--instant') ?? true
  );
  expect(settled).toBe(false);
});

test('reduced motion makes synced line changes instant', async ({ page, context }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await playSong(page, context, 'Test Song 1');
  const current = page.locator('.hs-lyrics-line[aria-current="true"]');
  await expect(current).toHaveText('First fixture line');

  const sample = await sampleNextLine(page);
  expect(new Set(intermediate(sample.ty)).size).toBeLessThanOrEqual(1);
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
