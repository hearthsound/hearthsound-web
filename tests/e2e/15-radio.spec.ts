/**
 * Radio, autoplay and Recommended Stations in the web client.
 *
 * The spec puts the discovery and catalog fixtures back in service, makes the
 * album catalog's five tracks local, records three plays for Test Artist so
 * the stations have both an artist and a genre seed, then drives every visible
 * radio surface: song-menu Start Radio, the album, artist and playlist heroes,
 * the Home station cards, the pinned queue bar, the transport rules, skipping
 * away from remote songs, autoplay at the end of a long queue and the phone
 * layout.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

import { expect, test } from '@playwright/test';
import type { BrowserContext, Page } from '@playwright/test';

import {
  ACQUISITION_SLUG,
  ALBUM_CATALOG,
  CATALOG_ALBUM,
  CATALOG_ARTIST,
  CATALOG_SLUG,
  HELLO_SLUG,
  SCROBBLE_FIXTURE,
  SCROBBLE_SLUG,
  api,
  createPlaylist,
  createProvider,
  csrfToken,
  openNowPlaying,
  patchProvider,
  pressCentre,
  providerSlugs,
  restGet,
  searchSongs,
  setLayer,
  signIn,
  state,
  url,
  waitForLibrary
} from './support';

/** The five songs the album catalog fixture holds. */
const CATALOG_SONGS = [
  'Fixture Song 1',
  'Fixture Song 2',
  'Fixture Song 3',
  'Fixture Song 4',
  'Fixture Song 5'
];

/** The http catalog fixture's plugin id. */
const HTTP_CATALOG = 'com.example.http-catalog';

/** The fresh catalog instance slug whose tracks the skip test acquires. */
const RADIO_SKIP_SLUG = 'radioskip';

/** The artist the fresh HTTP catalog tracks credit. */
const RADIO_ARTIST = 'Radio Artist';

/** The five fresh titles the HTTP catalog endpoint serves. */
const RADIO_SONGS = [
  'Radio Song 1',
  'Radio Song 2',
  'Radio Song 3',
  'Radio Song 4',
  'Radio Song 5'
];

/** The five fresh titles only the autoplay test uses, never played earlier. */
const AUTOPLAY_SONGS = [
  'Autoplay Song 1',
  'Autoplay Song 2',
  'Autoplay Song 3',
  'Autoplay Song 4',
  'Autoplay Song 5'
];

/** The one-based candidate list that makes the acquisition fixture answer each song. */
function candidateConfig(): Record<string, unknown> {
  return {
    candidates: [...CATALOG_SONGS, ...RADIO_SONGS].map((title, index) => ({
      token: `radio-cand-${index + 1}`,
      title,
      path: `${CATALOG_ARTIST}/${CATALOG_ALBUM}/01 - ${title}.flac`,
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
      source: { key: 'peer-radio', speedBps: 1_250_000, queueLength: 0, freeSlot: true }
    })),
    scenario: 'normal',
    searchPolls: 2,
    downloadQueuedPolls: 0,
    downloadRunningPolls: 0,
    downloadBytesPerPoll: 4000,
    outputRoot: 'downloads',
    matchSuffix: '.flac'
  };
}

/** Puts the catalog and discovery fixtures back in service with the suite's layers. */
async function ensureLayers(context: BrowserContext): Promise<void> {
  const slugs = await providerSlugs(context);
  const catalogConfig = {
    searchResults: CATALOG_SONGS.map((title, index) => ({ text: title, track: index + 1 }))
  };
  if (!slugs.includes(CATALOG_SLUG)) {
    await createProvider(context, {
      slug: CATALOG_SLUG,
      pluginId: ALBUM_CATALOG,
      displayName: 'Album catalog',
      serverConfig: catalogConfig,
      hostConfig: null
    });
  }
  if (!slugs.includes(SCROBBLE_SLUG)) {
    await createProvider(context, {
      slug: SCROBBLE_SLUG,
      pluginId: SCROBBLE_FIXTURE,
      displayName: 'Scrobble fixture',
      serverConfig: state().scrobbleConfig,
      hostConfig: null
    });
  }
  await patchProvider(context, CATALOG_SLUG, { serverConfig: catalogConfig });
  await patchProvider(context, SCROBBLE_SLUG, { serverConfig: state().scrobbleConfig });
  await setLayer(context, 'catalog', [CATALOG_SLUG, HELLO_SLUG]);
  await setLayer(context, 'scrobble', [SCROBBLE_SLUG]);
  await setLayer(context, 'discovery', [SCROBBLE_SLUG]);
  await setLayer(context, 'acquisition', [ACQUISITION_SLUG]);
}

/** Records three delivered plays of the scanned Test Artist tracks. */
async function seedPlays(context: BrowserContext): Promise<void> {
  const songs = await searchSongs(context, 'Test Song');
  const played = songs
    .filter((song) => song.availability === 'local' || song.availability === 'cached')
    .slice(0, 3);
  for (const song of played) {
    await restGet(context, 'scrobble', { id: song.id });
  }
}

/** Signs in and prepares the fixtures, local tracks and station plays. */
async function prepare(page: Page, context: BrowserContext): Promise<void> {
  await signIn(page);
  await waitForLibrary(context);
  await ensureLayers(context);
  await seedPlays(context);
}

/** Opens the album page for the scanned Test Album through the library. */
async function openTestAlbum(page: Page): Promise<void> {
  await page.goto(`${state().baseUrl}/library/albums`);
  await expect(page.getByRole('heading', { name: 'Albums', exact: true })).toBeVisible();
  await page
    .getByRole('link', { name: /^Test Album/ })
    .first()
    .click();
  await expect(page).toHaveURL(/\/album\//);
  await expect(page.locator('.hs-hero h1')).toBeVisible();
}

/** Saves a server-side play queue for the next fresh page to restore. */
async function saveQueue(context: BrowserContext, ids: readonly string[]): Promise<void> {
  const body = new URLSearchParams({
    f: 'json',
    v: '1.16.1',
    c: 'hearthsound-web',
    hearthsound: '1',
    current: ids[0] ?? '',
    position: '0'
  });
  for (const id of ids) {
    body.append('id', id);
  }
  const response = await context.request.post(url('/rest/savePlayQueue'), {
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'x-hearthsound-csrf': await csrfToken(context)
    },
    data: body.toString()
  });
  expect(response.ok()).toBe(true);
}

/** Writes one short FLAC with an embedded cover into a scanned folder. */
function probeTrack(directory: string, title: string, album: string, frequency: number): void {
  mkdirSync(directory, { recursive: true });
  const stem = title.replaceAll(' ', '-');
  const cover = path.join(directory, `${stem}.png`);
  const file = path.join(directory, `${stem}.flac`);
  execFileSync(
    'ffmpeg',
    [
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=red:s=64x64:d=1',
      '-frames:v',
      '1',
      cover
    ],
    { stdio: 'pipe' }
  );
  execFileSync(
    'ffmpeg',
    [
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=${frequency}:duration=2`,
      '-i',
      cover,
      '-map',
      '0:a',
      '-map',
      '1',
      '-c:a',
      'flac',
      '-c:v',
      'png',
      '-disposition:v',
      'attached_pic',
      '-metadata',
      `title=${title}`,
      '-metadata',
      'artist=Recent Artist',
      '-metadata',
      `album=${album}`,
      '-metadata',
      'track=1',
      file
    ],
    { stdio: 'pipe' }
  );
}

/** Switches the now-playing right panel to the queue when lyrics opened first. */
async function showQueue(page: Page): Promise<void> {
  const view = page.locator('.hs-now-playing');
  const queueTab = view.locator('.hs-now-playing__switch').getByText('Queue', { exact: true });
  // The Lyrics | Queue switch appears once the current song's lyrics are known
  // to be loading or loaded; wait for that read so a late answer cannot replace
  // the queue under a test.
  await queueTab.waitFor({ state: 'visible', timeout: 2000 }).catch(() => undefined);
  if ((await queueTab.count()) > 0) {
    await queueTab.click();
  }
  await expect(view.locator('.hs-now-playing__panel')).toBeVisible();
}

test('Home shows Recommended Stations, starts and pauses a station, and the account keeps its Radio rows', async ({
  page,
  context
}) => {
  test.setTimeout(150_000);
  await prepare(page, context);
  await page.goto(`${state().baseUrl}/`);
  await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();

  const stations = page.getByRole('region', { name: 'Recommended Stations', exact: true });
  await expect(stations).toBeVisible({ timeout: 30_000 });
  await expect(stations.getByRole('button', { name: 'Start Test Artist Radio' })).toBeVisible();
  const genre = stations.getByRole('button', { name: 'Start Rock Radio' });
  await expect(genre).toBeVisible();

  await genre.click();
  await expect(stations.getByRole('button', { name: /^(Pause|Play) Rock Radio$/ })).toBeVisible({
    timeout: 30_000
  });
  await openNowPlaying(page);
  await showQueue(page);
  const view = page.locator('.hs-now-playing');
  await expect(view.locator('.hs-now-playing__queue-heading h3')).toContainText('Rock Radio');
  await expect(view.locator('.hs-now-playing__context')).toContainText('Rock Radio');
  await expect(view.locator('.hs-now-playing__queue-bar')).toHaveCount(0);
  await expect(view.getByRole('button', { name: 'Stop Radio' })).toHaveCount(0);

  await openTestAlbum(page);
  await page.getByRole('button', { name: /^Play Test Album/ }).click();
  await page.goto(`${state().baseUrl}/`);
  await expect(stations.getByRole('button', { name: 'Start Rock Radio' })).toBeVisible();

  await page.goto(`${state().baseUrl}/account`);
  await expect(page.getByRole('heading', { name: 'Radio', exact: true })).toBeVisible();
  await expect(
    page.getByText('When the queue ends, keep playing songs like the ones you played.').first()
  ).toBeVisible();
  await expect(
    page.getByText('How many songs play on a station before the same artist comes back.')
  ).toBeVisible();
  await expect(page.getByRole('button', { name: /^Artist Spacing/ })).toBeVisible();
});

test('other song menus and the Recommended Stations full list start radios', async ({
  page,
  context
}) => {
  test.setTimeout(60_000);
  await prepare(page, context);

  await page.goto(`${state().baseUrl}/library/songs`);
  const songRow = page.locator('.hs-track-row', { hasText: 'Test Song 2' }).first();
  await songRow.hover();
  await songRow.getByRole('button', { name: 'More Actions' }).click();
  await page.getByRole('menuitem', { name: 'Start Radio', exact: true }).click();
  await expect(page.locator('.player-bar .hs-player__title')).toHaveText('Test Song 2');

  await openNowPlaying(page);
  await showQueue(page);
  const view = page.locator('.hs-now-playing');
  await view.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(view.locator('.hs-now-playing__context')).toContainText('Test Song 2 Radio');

  await openTestAlbum(page);
  await page.getByRole('button', { name: /^Play Test Album/ }).click();

  await page.goto(`${state().baseUrl}/library/songs`);
  await songRow.hover();
  await songRow.getByRole('button', { name: 'More Actions' }).click();
  await page.getByRole('menuitem', { name: 'Start Radio', exact: true }).click();
  await expect(page.locator('.player-bar .hs-player__title')).toHaveText('Test Song 2');
  await openNowPlaying(page);
  await showQueue(page);
  await view.getByRole('button', { name: 'More Actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Start Radio', exact: true }).click();
  await expect(view.locator('.hs-now-playing__context')).toContainText('Test Song 2 Radio');

  await openTestAlbum(page);
  await page.getByRole('button', { name: /^Play Test Album/ }).click();
  await page.goto(`${state().baseUrl}/home/recommended-stations`);
  await expect(
    page.getByRole('heading', { name: 'Recommended Stations', exact: true })
  ).toBeVisible({
    timeout: 30_000
  });
  const card = page.getByRole('button', { name: 'Start Test Artist Radio' });
  await expect(card).toBeVisible();
  await card.click();
  const active = page.getByRole('button', { name: /^(Pause|Play) Test Artist Radio$/ });
  await expect(active).toBeVisible({ timeout: 30_000 });
  await active.click();
  await expect(
    page.getByRole('button', { name: /^(Pause|Play) Test Artist Radio$/ })
  ).toBeVisible();
  await openNowPlaying(page);
  await showQueue(page);
  await expect(view.locator('.hs-now-playing__queue-heading h3')).toContainText(
    'Test Artist Radio'
  );
  await openTestAlbum(page);
  await page.getByRole('button', { name: /^Play Test Album/ }).click();
});

test('a song menu starts a track station and the queue follows the radio rules', async ({
  page,
  context
}) => {
  test.setTimeout(150_000);
  await prepare(page, context);
  await openTestAlbum(page);

  const declared: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname === '/rest/hsSetQueue') {
      declared.push(request.postData() ?? '');
    }
  });

  const row = page.locator('.hs-track-row', { hasText: 'Test Song 1' }).first();
  await row.hover();
  await row.getByRole('button', { name: 'More Actions' }).click();
  await page.getByRole('menuitem', { name: 'Start Radio', exact: true }).click();
  await expect(page.locator('.player-bar .hs-player__title')).toHaveText('Test Song 1');
  await expect.poll(() => declared.length).toBeGreaterThan(0);
  expect(declared.join('\n')).toMatch(/current=tr_.*next=tr_/);

  await openNowPlaying(page);
  await showQueue(page);
  const view = page.locator('.hs-now-playing');
  await expect(view.locator('.hs-now-playing__queue-heading h3')).toContainText(
    'Test Song 1 Radio'
  );
  await expect(view.locator('.hs-now-playing__context')).toContainText('Test Song 1 Radio');
  await expect(view.locator('.hs-now-playing__queue-note')).toHaveText(
    'Songs from this station appear here as they play.'
  );
  const rows = view.locator('.hs-track-row--queue');
  await expect(rows).toHaveCount(1);

  await view.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(rows).toHaveCount(2);
  await view.getByRole('button', { name: 'Previous', exact: true }).click();
  await expect(rows).toHaveCount(2);

  const shuffle = view.getByRole('button', { name: 'Shuffle Off', exact: true });
  await expect(shuffle).toBeDisabled();
  const repeat = view.getByRole('button', { name: 'Repeat Off', exact: true });
  await repeat.click();
  await expect(view.getByRole('button', { name: 'Repeat Song', exact: true })).toBeVisible();
  await view.getByRole('button', { name: 'Repeat Song', exact: true }).click();
  await expect(view.getByRole('button', { name: 'Repeat Off', exact: true })).toBeVisible();

  await openTestAlbum(page);
  await page.getByRole('button', { name: /^Play Test Album/ }).click();
  await openNowPlaying(page);
  await showQueue(page);
  await expect(view.locator('.hs-now-playing__queue-heading')).toHaveCount(0);
});

test('the album, artist and playlist heroes start their radios', async ({ page, context }) => {
  test.setTimeout(180_000);
  await prepare(page, context);

  // Album hero.
  await openTestAlbum(page);
  await page.getByRole('button', { name: 'Start Radio', exact: true }).click();
  await openNowPlaying(page);
  await expect(page.locator('.hs-now-playing__context')).toContainText('Test Album Radio');
  await page.locator('.hs-now-playing').getByRole('button', { name: 'Close' }).click();

  // Artist hero.
  await page.goto(`${state().baseUrl}/library/artists`);
  await page
    .getByRole('link', { name: /^Test Artist/ })
    .first()
    .click();
  await expect(page).toHaveURL(/\/artist\//);
  await page.getByRole('button', { name: 'Start Radio', exact: true }).click();
  await openNowPlaying(page);
  await expect(page.locator('.hs-now-playing__context')).toContainText('Test Artist Radio');
  await page.locator('.hs-now-playing').getByRole('button', { name: 'Close' }).click();

  // Playlist hero.
  const songs = await searchSongs(context, 'Test Song');
  const first = songs.find((song) => song.title === 'Test Song 1');
  if (first === undefined) {
    throw new Error('the scanned library holds no Test Song 1');
  }
  const playlist = await createPlaylist(context, 'Hero Radio Playlist', [first.id]);
  await page.goto(`${state().baseUrl}/playlist/${playlist.id}`);
  await page.getByRole('button', { name: 'Start Radio', exact: true }).click();
  await openNowPlaying(page);
  await expect(page.locator('.hs-now-playing__context')).toContainText('Hero Radio Playlist Radio');
});

test('skipping far ahead abandons the skipped remote acquisitions and keeps the landed song loading normally', async ({
  page,
  context
}) => {
  test.setTimeout(180_000);
  await prepare(page, context);

  const slugs = await providerSlugs(context);
  if (!slugs.includes(RADIO_SKIP_SLUG)) {
    await createProvider(context, {
      slug: RADIO_SKIP_SLUG,
      pluginId: HTTP_CATALOG,
      displayName: 'Radio HTTP catalog',
      serverConfig: { url: `${state().sinkUrl}/catalog` },
      hostConfig: null
    });
  }
  await setLayer(context, 'catalog', [RADIO_SKIP_SLUG]);
  const discovery = {
    ...state().scrobbleConfig,
    similarTracks: RADIO_SONGS.map((title) => ({ title, artists: [RADIO_ARTIST] })),
    similarArtists: [],
    genreTracks: RADIO_SONGS.map((title) => ({ title, artists: [RADIO_ARTIST] })),
    genreArtists: [],
    topTracks: RADIO_SONGS.map((title) => ({ title, artists: [RADIO_ARTIST] })),
    recommended: RADIO_SONGS.map((title) => ({ title, artists: [RADIO_ARTIST] }))
  };
  await patchProvider(context, SCROBBLE_SLUG, { serverConfig: discovery });
  await setLayer(context, 'discovery', [SCROBBLE_SLUG]);
  await patchProvider(context, ACQUISITION_SLUG, {
    serverConfig: { ...candidateConfig(), searchPolls: 6000 }
  });

  const abandoned: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/rest/hsAbandonAcquisition') {
      abandoned.push(request.postData() ?? '');
    }
  });

  await openTestAlbum(page);
  const row = page.locator('.hs-track-row', { hasText: 'Test Song 2' }).first();
  await row.hover();
  await row.getByRole('button', { name: 'More Actions' }).click();
  await page.getByRole('menuitem', { name: 'Start Radio', exact: true }).click();
  await expect(page.locator('.player-bar .hs-player__title')).toHaveText('Test Song 2');
  await openNowPlaying(page);
  await showQueue(page);
  const view = page.locator('.hs-now-playing');
  await expect(view.locator('.hs-now-playing__context')).toContainText('Test Song 2 Radio');

  // Reach the station's first remote item, then skip past it onto the next.
  await expect
    .poll(
      async () => {
        if ((await view.locator('.hs-now-playing__artist').textContent()) === RADIO_ARTIST) {
          return true;
        }
        await view.getByRole('button', { name: 'Next', exact: true }).click();
        return false;
      },
      { timeout: 15_000 }
    )
    .toBe(true);
  await expect(view.locator('.hs-play-button .hs-spinner')).toBeVisible({ timeout: 15_000 });
  await view.getByRole('button', { name: 'Next', exact: true }).click();
  await expect.poll(() => abandoned.length, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  await expect(view.locator('.hs-play-button .hs-spinner')).toBeVisible({ timeout: 5000 });
  await expect(view.locator('.hs-now-playing__title')).not.toBeEmpty();
  await expect(view.locator('.hs-now-playing__artist')).toHaveText(RADIO_ARTIST);
  await expect(view.getByText('Failed', { exact: true })).toHaveCount(0);

  await openTestAlbum(page);
  await page.getByRole('button', { name: /^Play Test Album/ }).click();
  await patchProvider(context, ACQUISITION_SLUG, { serverConfig: candidateConfig() });
  await patchProvider(context, SCROBBLE_SLUG, { serverConfig: state().scrobbleConfig });
  await setLayer(context, 'catalog', [CATALOG_SLUG, HELLO_SLUG]);
  await setLayer(context, 'discovery', [SCROBBLE_SLUG]);
});

test('autoplay continues after a long queue and the queue bar stays pinned while scrolling', async ({
  page,
  context
}) => {
  test.setTimeout(180_000);
  await prepare(page, context);

  // Earlier radio specs may already have played every album-catalog fixture
  // song, and the last 50 played songs are excluded from a station. Point the
  // autoplay station at catalog tracks only this test plays.
  const slugs = await providerSlugs(context);
  if (!slugs.includes(RADIO_SKIP_SLUG)) {
    await createProvider(context, {
      slug: RADIO_SKIP_SLUG,
      pluginId: HTTP_CATALOG,
      displayName: 'Radio HTTP catalog',
      serverConfig: { url: `${state().sinkUrl}/catalog` },
      hostConfig: null
    });
  }
  const suggestions = AUTOPLAY_SONGS.map((title) => ({ title, artists: [RADIO_ARTIST] }));
  await patchProvider(context, SCROBBLE_SLUG, {
    serverConfig: {
      ...state().scrobbleConfig,
      similarTracks: suggestions,
      similarArtists: [],
      genreTracks: suggestions,
      genreArtists: [],
      topTracks: suggestions,
      recommended: suggestions
    }
  });
  await setLayer(context, 'catalog', [RADIO_SKIP_SLUG, HELLO_SLUG]);
  await setLayer(context, 'discovery', [SCROBBLE_SLUG]);

  const locals = (await searchSongs(context, 'Test Song'))
    .filter(
      (song) =>
        typeof song.title === 'string' &&
        song.title.startsWith('Test Song') &&
        (song.availability === 'local' || song.availability === 'cached')
    )
    .sort((left, right) => (left.title ?? '').localeCompare(right.title ?? ''));
  if (locals.length === 0) {
    throw new Error('the library holds no local tracks for a long queue');
  }
  const ordered = Array.from({ length: 12 }, (_, index) => locals[index % locals.length]);
  await saveQueue(
    context,
    ordered.map((song) => song.id)
  );
  page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.addInitScript(() => window.localStorage.clear());
  await page.goto(`${state().baseUrl}/`);
  await expect(page.locator('.player-bar .hs-player__title')).not.toBeEmpty();
  await openNowPlaying(page);
  await showQueue(page);

  const view = page.locator('.hs-now-playing');
  const panel = view.locator('.hs-now-playing__panel');
  await panel.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  const bar = view.locator('.hs-now-playing__queue-bar');
  await expect(bar).toBeVisible();
  const pinned = await page.evaluate(() => {
    const panelEl = document.querySelector('.hs-now-playing__panel');
    const barEl = document.querySelector('.hs-now-playing__queue-bar');
    if (panelEl === null || barEl === null) {
      return null;
    }
    return {
      panelTop: panelEl.getBoundingClientRect().top,
      barTop: barEl.getBoundingClientRect().top
    };
  });
  expect(pinned).not.toBeNull();
  expect(Math.abs((pinned?.barTop ?? 0) - (pinned?.panelTop ?? 0))).toBeLessThanOrEqual(2);

  const autoplay = bar.getByRole('switch', { name: 'Autoplay' });
  await autoplay.click();
  await expect(autoplay).toHaveAttribute('aria-checked', 'true');

  const rows = view.locator('.hs-track-row--queue');
  await expect(rows).toHaveCount(ordered.length);
  await pressCentre(page, rows.last().locator('.hs-track-row__text'));
  await view
    .getByRole('button', { name: 'Pause', exact: true })
    .click({ timeout: 1500 })
    .catch(() => {});
  await expect(view.locator('.hs-now-playing__queue-note')).toHaveText(
    'Autoplay will keep playing similar songs after this.'
  );

  await view.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(view.locator('.hs-now-playing__queue-heading h3')).toContainText('Autoplay', {
    timeout: 30_000
  });
  await expect(view.locator('.hs-now-playing__context')).toContainText('Autoplay');

  await patchProvider(context, SCROBBLE_SLUG, { serverConfig: state().scrobbleConfig });
  await setLayer(context, 'catalog', [CATALOG_SLUG, HELLO_SLUG]);
  await setLayer(context, 'discovery', [SCROBBLE_SLUG]);
});

test('at phone width a station starts from Home and the queue bar stays usable', async ({
  page,
  context
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await prepare(page, context);
  await page.goto(`${state().baseUrl}/`);
  const stations = page.getByRole('region', { name: 'Recommended Stations', exact: true });
  await expect(stations).toBeVisible({ timeout: 30_000 });
  await stations.getByRole('button', { name: 'Start Test Artist Radio' }).click();
  await expect(
    stations.getByRole('button', { name: /^(Pause|Play) Test Artist Radio$/ })
  ).toBeVisible({
    timeout: 30_000
  });

  await page.locator('.player-mini .hs-player__now-playing').click();
  const view = page.locator('.hs-now-playing');
  await expect(view).toBeVisible();
  await showQueue(page);
  await expect(view.locator('.hs-now-playing__queue-bar')).toHaveCount(0);
  await expect(view.getByRole('button', { name: 'Stop Radio' })).toHaveCount(0);
  await expect(view.locator('.hs-now-playing__queue-heading h3')).toContainText(
    'Test Artist Radio'
  );
  await view.getByRole('button', { name: 'Close', exact: true }).click();

  await page.goto(`${state().baseUrl}/library/albums`);
  await page
    .getByRole('link', { name: /^Test Album/ })
    .first()
    .click();
  await page.getByRole('button', { name: /^Play Test Album/ }).click();
  await page.getByRole('button', { name: 'Start Radio', exact: true }).click();
  await page.locator('.player-mini .hs-player__now-playing').click();
  await expect(view.locator('.hs-now-playing__context')).toContainText('Test Album Radio');
});

test('Recently Played shows a station without its album, and a four-album playlist draws four covers', async ({
  page,
  context
}) => {
  test.setTimeout(180_000);
  await prepare(page, context);
  for (const number of [1, 2, 3, 4]) {
    probeTrack(
      path.join(state().musicDir, 'Recent Artist', `Grid Album ${number}`),
      `Grid Song ${number}`,
      `Grid Album ${number}`,
      320 + number * 20
    );
  }
  const folders = (await (await api(context, 'GET', '/api/v1/admin/folders')).json()) as {
    folders: { id: string; path: string }[];
  };
  const folder = folders.folders.find((entry) => entry.path === state().musicDir);
  expect(folder).toBeDefined();
  if (folder === undefined) {
    return;
  }
  await api(context, 'POST', `/api/v1/admin/folders/${folder.id}/scan`, { full: false });
  await expect
    .poll(
      async () =>
        (await searchSongs(context, 'Grid Song')).filter((song) =>
          song.title.startsWith('Grid Song')
        ).length,
      { timeout: 60_000 }
    )
    .toBe(4);
  const gridSongs = (await searchSongs(context, 'Grid Song'))
    .filter((song) => song.title.startsWith('Grid Song'))
    .map((song) => song.id);

  /** Waits for the recently-played record the client sends. */
  const recorded = (): Promise<unknown> =>
    page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/v1/me/recently-played') &&
        response.request().method() === 'POST'
    );

  // A station started from a song records the station, not its album.
  await page.goto(`${state().baseUrl}/library/songs`);
  const stationRow = page.locator('.hs-track-row', { hasText: 'Grid Song 1' }).first();
  await stationRow.hover();
  await stationRow.getByRole('button', { name: 'More Actions' }).click();
  const stationRecorded = recorded();
  await page.getByRole('menuitem', { name: 'Start Radio', exact: true }).click();
  await stationRecorded;
  await expect(page.locator('.player-bar .hs-player__title')).toHaveText('Grid Song 1');
  await page.goto(`${state().baseUrl}/`);
  const recent = page.getByRole('region', { name: 'Recently Played', exact: true });
  await expect(
    recent.getByRole('button', { name: /^(Pause|Play) Grid Song 1 Radio$/ })
  ).toBeVisible({ timeout: 30_000 });
  await expect(recent.getByRole('link', { name: /Grid Album 1/ })).toHaveCount(0);

  // A playlist of four albums draws four covers and has a play disc.
  const playlist = await createPlaylist(context, 'Grid Mix', gridSongs);
  await page.goto(`${state().baseUrl}/playlist/${playlist.id}`);
  const playlistRecorded = recorded();
  await page.getByRole('button', { name: 'Play Grid Mix', exact: true }).click();
  await playlistRecorded;
  await expect(page.locator('.player-bar .hs-player__title')).toHaveText(/Grid Song \d/);
  await page.goto(`${state().baseUrl}/`);
  const card = recent.locator('.hs-card--playlist', { hasText: 'Grid Mix' });
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card.getByRole('button', { name: 'Play Grid Mix', exact: true })).toBeVisible();
  const images = card.locator('.hs-mosaic img');
  await expect(images).toHaveCount(4);
  await expect
    .poll(() =>
      images.evaluateAll(
        (nodes) =>
          nodes.filter(
            (node) => node instanceof HTMLImageElement && node.complete && node.naturalWidth > 0
          ).length
      )
    )
    .toBe(4);
});
