/**
 * Play-while-downloading from the web client.
 *
 * The acquisition fixture reports a progressive file while its download runs
 * and completes only once a marker appears beside it. The spec places the
 * generated audio in the acquisition's staging directory, presses play on the
 * catalog song, and checks that the player starts and shows the received range
 * before the marker exists. Writing the marker then lets the download complete.
 */
import { execFileSync } from 'node:child_process';
import { readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { expect, test } from '@playwright/test';
import type { BrowserContext } from '@playwright/test';

import {
  ACQUISITION_SLUG,
  api,
  availabilityOf,
  catalogAlbum,
  createProvider,
  openNowPlaying,
  patchProvider,
  setLayer,
  signIn,
  sleep,
  state,
  waitForLibrary
} from './support';

/** The discography catalog fixture's plugin id. */
const DISCOGRAPHY_CATALOG = 'com.example.discography-catalog';

/** The dedicated catalog instance slug this spec creates. */
const PROGRESSIVE_CATALOG_SLUG = 'progressivedisco';

/**
 * Builds the acquisition fixture's candidate for one catalog song.
 *
 * @param title The song's title, as the catalog reports it.
 * @returns The fixture's server configuration.
 */
function progressiveConfig(title: string): Record<string, unknown> {
  return {
    candidates: [
      {
        token: 'cand-1',
        title,
        path: `Fixture Artist/Fixture Album/01 - ${title}.flac`,
        files: [
          {
            name: `01 - ${title}.flac`,
            size: 4000,
            format: 'flac',
            bitrateKbps: 900,
            sampleRate: 44100,
            bitDepth: 16,
            durationMs: 180_000,
            trackIndex: 0
          }
        ],
        source: { key: 'peer-1', speedBps: 1_250_000, queueLength: 0, freeSlot: true }
      }
    ],
    scenario: 'normal',
    searchPolls: 2,
    downloadQueuedPolls: 1,
    downloadRunningPolls: 20,
    downloadBytesPerPoll: 4000,
    outputRoot: 'staging',
    matchSuffix: '.flac',
    progressive: true,
    progressiveFile: 'progressive.flac',
    completeWhen: 'done.marker'
  };
}

/**
 * Waits for a new acquisition staging directory under the server's storage.
 *
 * @param root The staging root.
 * @param before The directory names that were there before play was pressed.
 * @returns The absolute path of the new directory.
 */
async function waitForStagingDir(root: string, before: ReadonlySet<string>): Promise<string> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    let entries: string[] = [];
    try {
      entries = await readdir(root);
    } catch {
      // The root does not exist until an acquisition has been admitted.
    }
    const fresh = entries.find((name) => name !== 'orphaned' && !before.has(name));
    if (fresh !== undefined) {
      return path.join(root, fresh);
    }
    if (Date.now() > deadline) {
      throw new Error(`no staging directory appeared in ${root}: ${entries.join(', ')}`);
    }
    await sleep(50);
  }
}

/**
 * Sets the acquisition fixture to download progressively and wait for a marker.
 *
 * @param context The browser context.
 * @param serverConfig The fixture configuration.
 * @returns Nothing.
 */
async function configureProgressive(
  context: BrowserContext,
  serverConfig: Record<string, unknown>
): Promise<void> {
  await patchProvider(context, ACQUISITION_SLUG, { serverConfig });
}

test('plays a growing download before the download completes', async ({ page, context }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await waitForLibrary(context);
  // A dedicated catalog instance guarantees the album's tracks are still
  // remote, whichever songs the earlier specs have stored.
  const listed = (await (await api(context, 'GET', '/api/v1/admin/providers')).json()) as {
    providers?: { slug: string }[];
  };
  if (!(listed.providers ?? []).some((provider) => provider.slug === PROGRESSIVE_CATALOG_SLUG)) {
    await createProvider(context, {
      slug: PROGRESSIVE_CATALOG_SLUG,
      pluginId: DISCOGRAPHY_CATALOG,
      displayName: 'Progressive discography',
      serverConfig: {},
      hostConfig: null
    });
  }
  await setLayer(context, 'catalog', [PROGRESSIVE_CATALOG_SLUG]);
  await setLayer(context, 'acquisition', [ACQUISITION_SLUG]);

  let album;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      album = await catalogAlbum(context, 'First Light');
      break;
    } catch {
      await sleep(250);
    }
  }
  if (album === undefined) {
    throw new Error('the progressive catalog answered no album');
  }
  let requested;
  for (const song of album.tracks) {
    if ((await availabilityOf(context, song.id)) === 'remote') {
      requested = song;
      break;
    }
  }
  if (requested === undefined) {
    throw new Error('the catalog album holds no remote track');
  }
  const requestedId = requested.id;
  await configureProgressive(context, progressiveConfig(requested.title));

  await page.goto(`${state().baseUrl}/album/${album.id}`);
  await expect(page.getByRole('heading', { name: 'First Light' })).toBeVisible();

  const stagingRoot = path.join(state().tmpDir, 'data', 'storage', 'staging');
  let before = new Set<string>();
  try {
    before = new Set(await readdir(stagingRoot));
  } catch {
    // No acquisition has run yet.
  }

  await page.getByRole('button', { name: new RegExp(`^${requested.title}`) }).click();
  await expect(page.locator('.player-title')).toHaveText(requested.title);

  // The generated lossless source is already playable: copy it into the
  // acquisition's staging directory while the download is still running.
  const stagingDir = await waitForStagingDir(stagingRoot, before);
  const growingFile = path.join(stagingDir, 'progressive.flac');
  const partialFile = path.join(stagingDir, 'progressive.part');
  execFileSync(
    'ffmpeg',
    [
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=180',
      '-metadata',
      `title=${requested.title}`,
      '-metadata',
      'artist=Fixture Artist',
      '-c:a',
      'flac',
      '-f',
      'flac',
      partialFile
    ],
    { stdio: 'pipe' }
  );
  // Publish the file whole: the server must not announce a half-written copy.
  await rename(partialFile, growingFile);

  // Playback starts while the download cannot complete: its completion marker
  // does not exist yet.
  await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible({
    timeout: 45_000
  });
  await expect
    .poll(
      async () =>
        await page
          .locator('.hs-player__seek-row .hs-slider__buffer')
          .evaluateAll((elements) =>
            elements.some((element) => parseFloat((element as HTMLElement).style.width) > 0)
          ),
      { timeout: 45_000 }
    )
    .toBe(true);

  await openNowPlaying(page);
  await expect(
    page
      .locator('.hs-now-playing .hs-pill')
      .filter({ hasText: /Downloading \d+%/ })
      .first()
  ).toBeVisible({ timeout: 45_000 });

  // Let the download complete and the import bring the track into the library.
  await writeFile(path.join(stagingDir, 'done.marker'), '');
  await expect
    .poll(async () => availabilityOf(context, requestedId), { timeout: 30_000 })
    .toMatch(/^(local|cached)$/);
});
