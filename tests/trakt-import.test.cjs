const test = require('node:test');
const assert = require('node:assert/strict');

const show = { title: 'Synthetic series', year: 2024, ids: { trakt: 70, tmdb: 10 } };
const movie = { title: 'Synthetic movie', year: 2023, ids: { trakt: 80, tmdb: 20 } };
const watched = (id, episodeId = 101, season = 1, number = 1) => ({
  id, type: 'episode', action: 'scrobble', watched_at: '2026-11-28T16:30:45.000Z', show,
  episode: { season, number, ids: { trakt: episodeId + 1000, tmdb: episodeId } },
});
const metadata = { 'tv:10': { title: '测试剧集', tags: ['动画'], seasons: [{ id: 900, seasonNumber: 2, name: '第二季', episodeCount: 2 }] } };
const seasons = { '10:2': { id: 900, episodes: [{ id: 101, seasonNumber: 2, episodeNumber: 62 }, { id: 102, seasonNumber: 2, episodeNumber: 63 }] } };

test('Trakt conversion maps by episode TMDB IDs and preserves original times, numbering and rewatches', async () => {
  const { convertTraktImport } = await import('../lib/trakt-import.js');
  const history = [watched(1), watched(2, 102, 1, 2), { ...watched(3), watched_at: '2026-11-29T16:30:45.000Z' }, watched(1)];
  const before = structuredClone({ history, metadata, seasons });
  const result = convertTraktImport({ history, metadata, seasons }, 123);
  assert.equal(result.consultations[0].id, 'trakt-tv-10');
  assert.equal(result.consultations[0].type, '动漫');
  assert.equal(result.consultations[0].status, '看过的剧');
  assert.deepEqual(result.consultations[0].seasonProgress, { 2: [62, 63] });
  assert.deepEqual(result.consultations[0].seasonEpisodeNumbers, { 2: [62, 63] });
  assert.equal(result.consultations[0].watchedDate, '2026-11-30');
  assert.equal(result.watchCheckins[0].season, '2');
  assert.equal(result.watchCheckins[0].traktHistory.length, 3);
  assert.deepEqual(result.watchCheckins[0].traktHistory[0], {
    id: '1', watchedAt: history[0].watched_at, action: 'scrobble', episodeTmdbId: 101,
    episodeTraktId: 1101, season: 1, episode: 1, mappedSeason: 2, mappedEpisode: 62,
    sourceAccountId: 'legacy', sourceActive: true, sourceUpdatedAt: 123, mappingUpdatedAt: 123,
  });
  assert.equal(result.watchCheckins[0].date, '2026-11-30');
  assert.equal(result.watchCheckins[0].time, '00:30:45');
  assert.equal(result.importSummary.remappedEvents, 3);
  assert.deepEqual({ history, metadata, seasons }, before);
});

test('missing TMDB identifiers, specials and failed episode mappings retain original history without inventing progress', async () => {
  const { convertTraktImport } = await import('../lib/trakt-import.js');
  const history = [watched(1, 999, 0, 1), { ...watched(2), show: { ...show, ids: { trakt: 70 } } }];
  const result = convertTraktImport({ history: [history[1]] }, 123);
  assert.equal(result.consultations[0].id, 'trakt-tv-trakt-70');
  assert.equal(result.consultations[0].tmdbId, '');
  assert.equal(result.consultations[0].traktId, 70);
  assert.deepEqual(result.consultations[0].seasonProgress, {});
  assert.equal(result.watchCheckins[0].mode, 'trakt-unmapped');
  assert.equal(result.watchCheckins[0].traktHistory[0].watchedAt, history[1].watched_at);
  const special = convertTraktImport({ history: [history[0]], metadata, seasons }, 123);
  assert.equal(special.watchCheckins[0].mode, 'trakt-unmapped');
  assert.equal(special.watchCheckins[0].traktHistory[0].season, 0);
  assert.deepEqual(special.consultations[0].seasonProgress, {});
});

test('rating-only pages preserve all four rating types and never fabricate a viewing or completed status', async () => {
  const { convertTraktImport } = await import('../lib/trakt-import.js');
  const rated_at = '2026-11-20T12:30:00.000Z';
  const result = convertTraktImport({ ratings: {
    movies: [{ movie, rating: 9, rated_at }], shows: [{ show, rating: 8, rated_at }],
    seasons: [{ show, season: { number: 1, ids: { trakt: 90, tmdb: 900 } }, rating: 7, rated_at }],
    episodes: [{ show, episode: { season: 1, number: 1, ids: { trakt: 1101, tmdb: 101 } }, rating: 6, rated_at }],
  }, metadata, seasons }, 123);
  assert.equal(result.watchCheckins.length, 0);
  assert.equal(result.importSummary.ratings, 4);
  for (const item of result.consultations) {
    assert.equal(item.status, '想看的剧');
    assert.equal(item.watchedDate, '');
    assert.deepEqual(item.seasonProgress, {});
    assert.equal(item.traktRatedAt, rated_at);
  }
  const series = result.consultations.find(item => item.tmdbMediaType === 'tv');
  assert.equal(series.rating, '8');
  assert.deepEqual(series.seasonRatings, { 2: '7' });
  assert.equal(series.traktSeasonRatings[90].season, 1);
  assert.equal(series.traktSeasonRatings[90].mappedSeason, 2);
  assert.equal(series.traktEpisodeRatings[101].ratedAt, rated_at);
  assert.equal(series.traktEpisodeRatings[101].episode, 1);
  assert.equal(series.traktEpisodeRatings[101].mappedEpisode, 62);
  const uncertain = convertTraktImport({ ratings: { seasons: [{ show, season: { number: 1, ids: { trakt: 91 } }, rating: 5, rated_at }] }, metadata, seasons }, 123);
  assert.deepEqual(uncertain.consultations[0].seasonRatings, {});
  assert.equal(uncertain.consultations[0].traktSeasonRatings[91].rating, 5);
});

test('movie history groups preserve distinct event IDs even when watched times are identical', async () => {
  const { convertTraktImport } = await import('../lib/trakt-import.js');
  const record = { id: 1, movie, watched_at: '2026-11-28T10:00:00.000Z' };
  const result = convertTraktImport({ history: [record, { ...record, id: 2 }] }, 123);
  assert.equal(result.consultations[0].id, 'trakt-movie-20');
  assert.equal(result.consultations[0].status, '看过的剧');
  assert.equal(result.watchCheckins[0].mode, 'movie');
  assert.equal(result.watchCheckins[0].id, 'trakt-movie-20-movie');
  assert.equal(result.watchCheckins[0].traktHistory.length, 2);
});

test('page helper limits concurrent requests and reuses metadata across 100-event pages', async () => {
  const { buildTraktImportPage } = await import('../lib/trakt-import.js');
  let active = 0;
  let maxActive = 0;
  let calls = 0;
  const request = async result => {
    active++;
    maxActive = Math.max(maxActive, active);
    calls++;
    await new Promise(resolve => setTimeout(resolve, 3));
    active--;
    return result;
  };
  const cache = new Map();
  const history = Array.from({ length: 100 }, (_, id) => ({ ...watched(id), show: { ...show, ids: { trakt: id % 4 + 70, tmdb: id % 4 + 10 } } }));
  const options = {
    history, cache, concurrency: 2,
    resolveDetails: ({ signal }) => { assert.equal(signal.aborted, false); return request({ seasons: [{ seasonNumber: 1, episodeCount: 1 }] }); },
    resolveSeason: ({ signal }) => { assert.equal(signal.aborted, false); return request({ episodes: [{ id: 101, seasonNumber: 1, episodeNumber: 1 }] }); },
  };
  const first = await buildTraktImportPage(options, 123);
  assert.equal(first.importSummary.sourceHistory, 100);
  assert.equal(calls, 8);
  assert.ok(maxActive <= 2);
  const second = await buildTraktImportPage(options, 123);
  assert.deepEqual(second, first);
  assert.equal(calls, 8);
});

test('page helper aborts timed out metadata, preserves history, and allows a later retry', async () => {
  const { buildTraktImportPage } = await import('../lib/trakt-import.js');
  const cache = new Map();
  let signal;
  const result = await buildTraktImportPage({
    history: [watched(1)], cache, timeoutMs: 5,
    resolveDetails: args => { signal = args.signal; return new Promise(() => {}); },
    resolveSeason: async () => { throw new Error('Synthetic failure'); },
  }, 123);
  assert.equal(signal.aborted, true);
  assert.equal(result.watchCheckins[0].mode, 'trakt-unmapped');
  assert.equal(result.watchCheckins[0].traktHistory[0].watchedAt, watched(1).watched_at);
  assert.equal(result.tmdbLookupFailures, 2);
  assert.equal(result.episodeIdNotFound, 0);
  assert.equal(cache.size, 0);
  const retried = await buildTraktImportPage({
    history: [watched(1)], cache,
    resolveDetails: async () => ({ seasons: [{ seasonNumber: 1, episodeCount: 1 }] }),
    resolveSeason: async () => ({ episodes: [{ id: 101, seasonNumber: 1, episodeNumber: 1 }] }),
  }, 123);
  assert.equal(retried.watchCheckins[0].mode, 'season');
  assert.equal(retried.tmdbLookupFailures, 0);
  assert.equal(retried.episodeIdNotFound, 0);
});

test('page helper counts a missing exact episode ID only after all relevant TMDB lookups succeed', async () => {
  const { buildTraktImportPage } = await import('../lib/trakt-import.js');
  const result = await buildTraktImportPage({
    history: [watched(1, 999)],
    resolveDetails: async () => ({ seasons: [{ seasonNumber: 1, episodeCount: 1 }] }),
    resolveSeason: async () => ({ episodes: [] }),
  }, 123);

  assert.equal(result.tmdbLookupFailures, 0);
  assert.equal(result.episodeIdNotFound, 1);
  assert.equal(result.watchCheckins[0].traktHistory[0].episodeTmdbId, 999);
});

test('page helper does not treat a longer TMDB ID lookup as an incomplete lookup for a shorter ID', async () => {
  const { buildTraktImportPage } = await import('../lib/trakt-import.js');
  const history = [
    { ...watched(1, 999, 1, 1), show: { ...show, ids: { trakt: 70, tmdb: 12 } } },
    { ...watched(2, 998, 1, 1), show: { ...show, ids: { trakt: 71, tmdb: 123 } } },
  ];
  const result = await buildTraktImportPage({
    history,
    resolveDetails: async ({ tmdbId }) => {
      if (tmdbId === 123) throw new Error('Synthetic metadata failure');
      return { seasons: [{ seasonNumber: 1, episodeCount: 1 }] };
    },
    resolveSeason: async () => ({ episodes: [] }),
  }, 123);

  assert.equal(result.tmdbLookupFailures, 1);
  assert.equal(result.episodeIdNotFound, 1);
});

test('page helper checks the source season first and only expands to other seasons when episode IDs require it', async () => {
  const { buildTraktImportPage } = await import('../lib/trakt-import.js');
  const calls = [];
  const options = {
    history: [watched(1)],
    resolveDetails: async () => ({ seasons: [{ seasonNumber: 1, episodeCount: 1 }, { seasonNumber: 2, episodeCount: 1 }] }),
    resolveSeason: async ({ seasonNumber }) => {
      calls.push(seasonNumber);
      return { episodes: [{ id: seasonNumber === 1 ? 101 : 102, seasonNumber, episodeNumber: 1 }] };
    },
  };
  const direct = await buildTraktImportPage(options, 123);
  assert.deepEqual(calls, [1]);
  assert.equal(direct.watchCheckins[0].season, '1');
  calls.length = 0;
  const remapped = await buildTraktImportPage({ ...options, history: [watched(2, 102)] }, 123);
  assert.deepEqual(calls, [1, 2]);
  assert.equal(remapped.watchCheckins[0].season, '2');
  assert.equal(remapped.watchCheckins[0].traktHistory[0].season, 1);
});

test('separate history and rating pages retain ratings when aggregated and merged again with local data', async () => {
  const { convertTraktImport } = await import('../lib/trakt-import.js');
  const { mergeWatchImport } = await import('../lib/watch-import.js');
  const first = convertTraktImport({ history: [watched(1)], metadata, seasons }, 123);
  const second = convertTraktImport({ ratings: { shows: [{ show, rating: 8, rated_at: '2026-11-20T12:30:00.000Z' }] }, metadata, seasons }, 124);
  const aggregate = mergeWatchImport(mergeWatchImport({}, first, 123), second, 124);
  assert.equal(aggregate.consultations[0].rating, '8');
  assert.equal(aggregate.consultations[0].traktRating.rating, 8);
  const local = { consultations: [{ ...first.consultations[0], id: 'local', rating: '9' }], watchCheckins: [] };
  const final = mergeWatchImport(local, aggregate, 125);
  assert.equal(final.consultations[0].rating, '9');
  assert.equal(final.consultations[0].traktRating.rating, 8);
  assert.equal(final.watchCheckins[0].consultationId, 'local');
});

test('conversion stamps source provenance and preserves TMDB season identity and projected progress', async () => {
  const { buildTraktImportPage } = await import('../lib/trakt-import.js');
  const result = await buildTraktImportPage({ history: [watched(1)], sourceAccountId: 'synthetic-account',
    ratings: { shows: [{ show, rating: 8, rated_at: '2026-12-01T00:00:00Z' }] },
    resolveDetails: async () => metadata['tv:10'], resolveSeason: async () => seasons['10:2'],
  }, 200);
  const item = result.consultations[0];
  assert.equal(item.traktSourceAccountId, 'synthetic-account');
  assert.equal(item.traktRating.sourceAccountId, 'synthetic-account');
  assert.equal(item.traktRating.sourceActive, true);
  assert.equal(item.traktRating.sourceUpdatedAt, 200);
  assert.equal(item.seasons[0].id, 900);
  assert.deepEqual(item.traktSeasonProgress, { 2: [62] });
  assert.notEqual(item.traktSeasonProgress[2], item.seasonProgress[2]);
  assert.equal(result.watchCheckins[0].traktHistory[0].mappingUpdatedAt, 200);
});

test('conflicting strong IDs cannot join works through a shared alias', async () => {
  const { convertTraktImport } = await import('../lib/trakt-import.js');
  const result = convertTraktImport({ history: [watched(1), { ...watched(2), show: { ...show, ids: { trakt: 70, tmdb: 20 } } }] }, 100);
  assert.equal(result.consultations.length, 2);
  assert.deepEqual(result.consultations.map(item => item.tmdbId), [10, 20]);
  assert.equal(result.watchCheckins.flatMap(record => record.traktHistory).length, 2);
});

test('Ducklog treats ids.trakt as TMDB IDs and keeps history separate from Trakt ratings', async () => {
  const { buildTraktImportPage } = await import('../lib/trakt-import.js');
  const detailsCalls = [];
  const seasonCalls = [];
  const result = await buildTraktImportPage({
    provider: 'ducklog', sourceAccountId: 'ducklog:viewer',
    history: [{
      id: 501, action: 'scrobble', watched_at: '2026-12-01T12:00:00.000Z',
      show: { title: 'Ducklog series', year: 2024, ids: { trakt: 10 } },
      episode: { season: 1, number: 1, ids: { trakt: 101 } },
    }],
    resolveDetails: async ({ tmdbId }) => {
      detailsCalls.push(tmdbId);
      return { title: 'Ducklog series', seasons: [{ id: 900, seasonNumber: 1, episodeCount: 1 }] };
    },
    resolveSeason: async ({ tmdbId, seasonNumber }) => {
      seasonCalls.push([tmdbId, seasonNumber]);
      return { episodes: [{ id: 101, seasonNumber: 1, episodeNumber: 1 }] };
    },
  }, 200);
  assert.deepEqual(detailsCalls, [10]);
  assert.deepEqual(seasonCalls, [[10, 1]]);
  const title = result.consultations[0];
  assert.equal(title.tmdbId, 10);
  assert.equal(title.traktId, '');
  assert.equal(title.source, 'Ducklog');
  assert.equal(title.platform, 'Ducklog');
  assert.equal(title.watchSourceAccountId, 'ducklog:viewer');
  assert.equal(title.traktSourceAccountId, undefined);
  assert.equal(title.traktRating, undefined);
  assert.equal(title.rating, '');
  assert.equal(result.watchCheckins[0].source, 'Ducklog');
  assert.equal(result.watchCheckins[0].traktHistory[0].episodeTmdbId, 101);
  assert.equal(result.watchCheckins[0].traktHistory[0].episodeTraktId, '');
  assert.equal(result.importSummary.ratings, 0);
});

test('Ducklog maps episodes by season and episode number when the episode ids do not match TMDB', async () => {
  const { buildTraktImportPage } = await import('../lib/trakt-import.js');
  const result = await buildTraktImportPage({
    provider: 'ducklog', sourceAccountId: 'ducklog:viewer',
    history: [
      { id: 502, action: 'scrobble', watched_at: '2026-12-01T12:00:00.000Z',
        show: { title: 'Ducklog series', year: 2024, ids: { trakt: 10 } },
        episode: { season: 2, number: 3, ids: { trakt: 999999 } } },
      { id: 503, action: 'scrobble', watched_at: '2026-12-02T12:00:00.000Z',
        show: { title: 'Ducklog series', year: 2024, ids: { trakt: 10 } },
        episode: { season: 2, number: 1, ids: {} } },
    ],
    resolveDetails: async () => ({ title: 'Ducklog series', seasons: [{ id: 900, seasonNumber: 2, episodeCount: 3 }] }),
    resolveSeason: async () => ({ episodes: [
      { id: 201, seasonNumber: 2, episodeNumber: 1 },
      { id: 999999, seasonNumber: 2, episodeNumber: 2 },
      { id: 203, seasonNumber: 2, episodeNumber: 3 },
    ] }),
  }, 300);
  assert.equal(result.importSummary.unresolvedEvents, 0);
  const record = result.watchCheckins.find(item => item.mode === 'season');
  assert.equal(record.season, '2');
  assert.deepEqual(record.episodes, [1, 3]);
  const events = record.traktHistory;
  assert.equal(events[0].episodeTmdbId, 203);
  assert.equal(events[0].mappedSeason, 2);
  assert.equal(events[0].mappedEpisode, 3);
  assert.equal(events[1].episodeTmdbId, 201);
  assert.equal(events[1].mappedEpisode, 1);
  assert.deepEqual(result.consultations[0].seasonProgress['2'], [1, 3]);
});

test('Ducklog season 0 specials map without joining regular seasons or completion', async () => {
  const { buildTraktImportPage } = await import('../lib/trakt-import.js');
  const seasonCalls = [];
  const result = await buildTraktImportPage({
    provider: 'ducklog', sourceAccountId: 'ducklog:viewer',
    history: [{
      id: 601, action: 'scrobble', watched_at: '2026-12-03T12:00:00.000Z',
      show: { title: 'Ducklog series', year: 2024, ids: { trakt: 10 } },
      episode: { season: 0, number: 2, ids: { trakt: 9002 } },
    }],
    resolveDetails: async () => ({ title: 'Ducklog series', seasons: [
      { id: 900, seasonNumber: 1, episodeCount: 1 }, { id: 9000, seasonNumber: 0, episodeCount: 3 },
    ] }),
    resolveSeason: async ({ seasonNumber }) => {
      seasonCalls.push(seasonNumber);
      return { episodes: [
        { id: 9001, seasonNumber: 0, episodeNumber: 1 },
        { id: 9002, seasonNumber: 0, episodeNumber: 2 },
      ] };
    },
  }, 400);
  assert.deepEqual(seasonCalls, [0]);
  assert.equal(result.importSummary.unresolvedEvents, 0);
  assert.equal(result.episodeIdNotFound, 0);
  const record = result.watchCheckins.find(item => item.mode === 'season');
  assert.equal(record.season, '0');
  assert.deepEqual(record.episodes, [2]);
  assert.equal(record.traktHistory[0].mappedSeason, 0);
  assert.equal(record.traktHistory[0].mappedEpisode, 2);
  assert.deepEqual(result.consultations[0].seasonProgress['0'], [2]);
  assert.ok(!result.consultations[0].seasons.some(season => Number(season.seasonNumber) === 0));
});
