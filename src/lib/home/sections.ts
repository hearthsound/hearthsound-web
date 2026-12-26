/**
 * The Home page's sections.
 *
 * The list is the p07 order: the eight sections shown by default first, then
 * Most Played, Highest Rated, Random Albums, Liked Songs and Random Songs
 * (`layouts.md` 12.2). "Playing Now" is not among them: privacy-scope-2 removed
 * it from Home and from the Customize Home list, leaving 13 sections;
 * Recommended Stations brings the count to 14.
 *
 * Each section's id names its full-list page at `/home/<section-id>` (E8). The
 * Discovery sections - Recommended Albums, Recommended Stations, Because You
 * Listen to and Generated Playlists - are filled by the listening services and
 * the listener's plays. Mood Playlists has no data source, so it renders
 * nothing while it keeps its place in the list and its row in the dialog.
 */

/** What one section shows. */
export type HomeSectionKind = 'album' | 'artist' | 'playlist' | 'song' | 'station' | 'recent';

/** One section of the Home page. */
export interface HomeSection {
  /** The last segment of its full-list route, `/home/<id>`. */
  id: string;
  /** The shelf title and the dialog row title. */
  title: string;
  /** The shape of its items. */
  kind: HomeSectionKind;
  /** Whether the section is shown for a browser with nothing stored. */
  defaultOn: boolean;
  /** Whether it draws what the listening services answer and shows the data note. */
  discovery: boolean;
}

/** The 14 sections in the p07 order. */
export const HOME_SECTIONS: readonly HomeSection[] = [
  {
    id: 'recently-played',
    title: 'Recently Played',
    kind: 'recent',
    defaultOn: true,
    discovery: false
  },
  {
    id: 'recommended-albums',
    title: 'Recommended Albums',
    kind: 'album',
    defaultOn: true,
    discovery: true
  },
  {
    id: 'recommended-stations',
    title: 'Recommended Stations',
    kind: 'station',
    defaultOn: true,
    discovery: true
  },
  {
    id: 'recently-added',
    title: 'Recently Added',
    kind: 'album',
    defaultOn: true,
    discovery: false
  },
  {
    id: 'because-you-listen',
    title: 'Because You Listen to an Artist',
    kind: 'album',
    defaultOn: true,
    discovery: true
  },
  {
    id: 'liked-albums',
    title: 'Liked Albums',
    kind: 'album',
    defaultOn: true,
    discovery: false
  },
  {
    id: 'generated-playlists',
    title: 'Generated Playlists',
    kind: 'playlist',
    defaultOn: true,
    discovery: true
  },
  {
    id: 'liked-artists',
    title: 'Liked Artists',
    kind: 'artist',
    defaultOn: true,
    discovery: false
  },
  {
    id: 'mood-playlists',
    title: 'Mood Playlists',
    kind: 'playlist',
    defaultOn: true,
    discovery: true
  },
  {
    id: 'most-played',
    title: 'Most Played',
    kind: 'album',
    defaultOn: false,
    discovery: false
  },
  {
    id: 'highest-rated',
    title: 'Highest Rated',
    kind: 'album',
    defaultOn: false,
    discovery: false
  },
  {
    id: 'random-albums',
    title: 'Random Albums',
    kind: 'album',
    defaultOn: false,
    discovery: false
  },
  {
    id: 'liked-songs',
    title: 'Liked Songs',
    kind: 'song',
    defaultOn: false,
    discovery: false
  },
  {
    id: 'random-songs',
    title: 'Random Songs',
    kind: 'song',
    defaultOn: false,
    discovery: false
  }
];

/** The section ids in the p07 order, which is also the default Home order. */
export const DEFAULT_HOME_ORDER: readonly string[] = HOME_SECTIONS.map((section) => section.id);

/** The note a Discovery row carries in the Customize Home dialog (p07b). */
export const HOME_DISCOVERY_NOTE = 'Shown when it has something to show';

/**
 * Picks the Discovery sections out of a list of section ids.
 *
 * Home re-reads a Discovery shelf when the indexer stores an artist or an album,
 * and re-reads the rest of the page only when the library itself changes: a
 * shelf drawn by `ORDER BY RANDOM()` would otherwise reshuffle under the reader
 * on every indexed item, which during a first scan is several times a second.
 *
 * @param ids The section ids to filter, in the order to read them.
 * @returns The ids of the sections the listening services fill, in the same order.
 */
export function discoverySectionIds(ids: readonly string[]): string[] {
  return ids.filter((id) => HOME_SECTION_BY_ID[id]?.discovery === true);
}

/**
 * The sections by id, for a page that has only the id a URL or a stored layout
 * carries; an id this build no longer knows is simply absent.
 */
export const HOME_SECTION_BY_ID: Readonly<Record<string, HomeSection>> = Object.fromEntries(
  HOME_SECTIONS.map((section) => [section.id, section])
);
