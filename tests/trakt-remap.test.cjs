const test = require('node:test');
const assert = require('node:assert/strict');

const source = { id: 'local-series', tmdbId: 10, tmdbMediaType: 'tv', traktId: 70,
  traktSourceAccountId: 'account-1', title: 'Synthetic series' };
const unmapped = {
  id: 'trakt-tv-10-unmapped', consultationId: source.id, tmdbId: 10, tmdbMediaType: 'tv',
  traktId: 70, title: 'Synthetic series', mode: 'trakt-unmapped', season: '', episodes: [],
};

test('remap matches by episode TMDB id, preserves the full source record, and returns merge references', async () => {
  const { buildTraktRemapPayload } = await import('../lib/trakt-remap.js');
  const calls = [];
  const history = [
    { id: 'event-1', watchedAt: '2026-12-10T00:00:00Z', season: 1, episode: 1,
      episodeTmdbId: 101, episodeTraktId: 1001, sourceAccountId: 'account-1', sourceActive: false,
      sourceUpdatedAt: 123, excluded: true, excludedAt: 456 },
    { id: 'event-2', watchedAt: '2026-12-10T00:00:00Z', season: 1, episode: 2,
      sourceAccountId: 'account-1', note: 'missing reliable episode id' },
  ];
  const result = await buildTraktRemapPayload({
    consultations: [source],
    watchCheckins: [{ ...unmapped, traktHistory: history }],
    resolveDetails: async () => ({ title: 'Synthetic series', seasons: [{ seasonNumber: 1, episodeCount: 1 }, { seasonNumber: 2, episodeCount: 1 }] }),
    resolveSeason: async ({ seasonNumber }) => {
      calls.push(seasonNumber);
      return { episodes: seasonNumber === 1 ? [] : [{ id: 101, seasonNumber: 2, episodeNumber: 62 }] };
    },
  }, 999);
  assert.deepEqual(calls, [1, 2]);
  assert.deepEqual(result.summary, { mapped: 1, unmapped: 1, tmdbLookupFailures: 0, episodeIdNotFound: 0 });
  assert.equal(result.payload.sourceSnapshot.complete, false);
  assert.equal(result.payload.sourceSnapshot.stable, false);
  assert.equal(result.payload.sourceSnapshot.partial, true);
  assert.equal(result.payload.sourceSnapshot.reason, 'metadata_remap');
  assert.deepEqual(result.payload.consultations, [source]);
  assert.equal(result.payload.watchCheckins.length, 1);
  const output = result.payload.watchCheckins[0];
  assert.equal(output.consultationId, source.id);
  assert.equal(output.traktHistory.length, 2);
  assert.equal(output.traktHistory[0].mappedSeason, 2);
  assert.equal(output.traktHistory[0].mappedEpisode, 62);
  assert.equal(output.traktHistory[0].sourceAccountId, 'account-1');
  assert.equal(output.traktHistory[0].sourceActive, false);
  assert.equal(output.traktHistory[0].excluded, true);
  assert.equal(output.traktHistory[0].excludedAt, 456);
  assert.equal(output.traktHistory[0].mappingUpdatedAt, 999);
  assert.equal(output.traktHistory[1].mappedSeason, undefined);
  assert.equal(output.traktHistory[1].note, 'missing reliable episode id');
});

test('season and episode numbers never substitute for a missing episode TMDB id', async () => {
  const { buildTraktRemapPayload } = await import('../lib/trakt-remap.js');
  let called = false;
  const result = await buildTraktRemapPayload({
    consultations: [source],
    watchCheckins: [{ ...unmapped, traktHistory: [{ id: 'event-3', watchedAt: '2026-12-10T00:00:00Z', season: 1, episode: 2 }] }],
    resolveDetails: async () => { called = true; return { seasons: [] }; },
    resolveSeason: async () => { called = true; return { episodes: [] }; },
  });
  assert.equal(called, false);
  assert.deepEqual(result.summary, { mapped: 0, unmapped: 1, tmdbLookupFailures: 0, episodeIdNotFound: 0 });
  assert.deepEqual(result.payload.watchCheckins, []);
});

test('existing event account identity is used when matching remap results', async () => {
  const { buildTraktRemapPayload } = await import('../lib/trakt-remap.js');
  const result = await buildTraktRemapPayload({
    consultations: [{ ...source, traktSourceAccountId: 'new-account' }],
    watchCheckins: [{ ...unmapped, traktHistory: [{ id: 'event-4', watchedAt: '2026-12-10T00:00:00Z',
      episodeTmdbId: 101, sourceAccountId: 'legacy' }] }],
    resolveDetails: async () => ({ seasons: [{ seasonNumber: 1, episodeCount: 1 }] }),
    resolveSeason: async () => ({ episodes: [{ id: 101, seasonNumber: 1, episodeNumber: 1 }] }),
  }, 1234);
  assert.equal(result.summary.mapped, 1);
  assert.equal(result.payload.watchCheckins[0].traktHistory[0].sourceAccountId, 'legacy');
});

test('default metadata cache is scoped to one remap request while injected caches remain reusable', async () => {
  const { buildTraktRemapPayload } = await import('../lib/trakt-remap.js');
  const requestSource = { ...source, id: 'cache-series', tmdbId: 987654 };
  const requestWatch = [{ ...unmapped, id: 'cache-watch', consultationId: requestSource.id,
    tmdbId: requestSource.tmdbId, traktHistory: [{ id: 'cache-event', watchedAt: '2026-12-10T00:00:00Z',
      season: 1, episode: 1, episodeTmdbId: 987655, sourceAccountId: 'account-1' }] }];
  const options = { consultations: [requestSource], watchCheckins: requestWatch,
    resolveDetails: async () => ({ seasons: [{ seasonNumber: 1, episodeCount: 1 }] }) };
  let seasonCalls = 0;
  const resolveSeason = async () => {
    seasonCalls++;
    return { episodes: [{ id: 987655, seasonNumber: 1, episodeNumber: seasonCalls }] };
  };

  await buildTraktRemapPayload({ ...options, resolveSeason });
  const secondRequest = await buildTraktRemapPayload({ ...options, resolveSeason });
  assert.equal(seasonCalls, 2);
  assert.equal(secondRequest.payload.watchCheckins[0].traktHistory[0].mappedEpisode, 2);

  const injectedCache = new Map();
  let injectedSeasonCalls = 0;
  const injectedResolveSeason = async () => {
    injectedSeasonCalls++;
    return { episodes: [{ id: 987655, seasonNumber: 1, episodeNumber: injectedSeasonCalls }] };
  };
  await buildTraktRemapPayload({ ...options, resolveSeason: injectedResolveSeason, cache: injectedCache });
  const cachedRequest = await buildTraktRemapPayload({ ...options, resolveSeason: injectedResolveSeason, cache: injectedCache });
  assert.equal(injectedSeasonCalls, 1);
  assert.equal(cachedRequest.payload.watchCheckins[0].traktHistory[0].mappedEpisode, 1);
});

test('remap summary separates failed TMDB lookups from exact episode IDs absent in complete results', async () => {
  const { buildTraktRemapPayload } = await import('../lib/trakt-remap.js');
  const secondSource = { ...source, id: 'local-series-2', tmdbId: 11, traktId: 71 };
  const result = await buildTraktRemapPayload({
    consultations: [source, secondSource],
    watchCheckins: [
      { ...unmapped, traktHistory: [{ id: 'failed-event', watchedAt: '2026-12-10T00:00:00Z',
        season: 1, episode: 1, episodeTmdbId: 101, sourceAccountId: 'account-1' }] },
      { ...unmapped, id: 'trakt-tv-11-unmapped', consultationId: secondSource.id, tmdbId: 11, traktId: 71,
        traktHistory: [{ id: 'missing-event', watchedAt: '2026-12-10T00:00:00Z',
          season: 1, episode: 1, episodeTmdbId: 111, sourceAccountId: 'account-2' }] },
      { ...unmapped, id: 'trakt-tv-10-account-3', traktHistory: [{ id: 'failed-event-2', watchedAt: '2026-12-10T00:00:00Z',
        season: 1, episode: 2, episodeTmdbId: 102, sourceAccountId: 'account-3' }] },
    ],
    resolveDetails: async ({ tmdbId }) => {
      if (tmdbId === 10) throw new Error('Synthetic TMDB failure');
      return { seasons: [{ seasonNumber: 1, episodeCount: 1 }] };
    },
    resolveSeason: async ({ tmdbId }) => {
      if (tmdbId === 10) throw new Error('Synthetic TMDB failure');
      return { episodes: [] };
    },
  });

  assert.deepEqual(result.summary, { mapped: 0, unmapped: 3, tmdbLookupFailures: 2, episodeIdNotFound: 1 });
});

test('Ducklog remaps keep Ducklog provenance and never turn into a Trakt rating snapshot', async () => {
  const { buildTraktRemapPayload } = await import('../lib/trakt-remap.js');
  const duckSource = { id: 'trakt-tv-10', tmdbId: 10, tmdbMediaType: 'tv', title: 'Ducklog series',
    source: 'Ducklog', platform: 'Ducklog', watchSourceAccountId: 'ducklog:viewer' };
  const result = await buildTraktRemapPayload({
    consultations: [duckSource],
    watchCheckins: [{ id: 'trakt-tv-10-unmapped', consultationId: 'trakt-tv-10', tmdbId: 10,
      tmdbMediaType: 'tv', title: 'Ducklog series', mode: 'trakt-unmapped', season: '', episodes: [],
      traktHistory: [{ id: 'duck-event', watchedAt: '2026-12-10T00:00:00Z', season: 1, episode: 1,
        episodeTmdbId: 101, sourceAccountId: 'ducklog:viewer' }] }],
    resolveDetails: async () => ({ seasons: [{ seasonNumber: 1, episodeCount: 1 }] }),
    resolveSeason: async () => ({ episodes: [{ id: 101, seasonNumber: 1, episodeNumber: 1 }] }),
  }, 999);
  assert.equal(result.summary.mapped, 1);
  assert.equal(result.payload.source, 'ducklog');
  assert.equal(result.payload.sourceSnapshot.provider, 'ducklog');
  assert.equal(result.payload.sourceSnapshot.supportsRatings, false);
  assert.equal(result.payload.watchCheckins[0].traktHistory[0].sourceAccountId, 'ducklog:viewer');
  assert.equal(result.payload.watchCheckins[0].traktHistory[0].mappedEpisode, 1);
});

test('Ducklog remaps fall back to season and episode numbers and correct the episode TMDB id', async () => {
  const { buildTraktRemapPayload } = await import('../lib/trakt-remap.js');
  const duckSource = { id: 'trakt-tv-10', tmdbId: 10, tmdbMediaType: 'tv', title: 'Ducklog series',
    source: 'Ducklog', platform: 'Ducklog', watchSourceAccountId: 'ducklog:viewer' };
  const result = await buildTraktRemapPayload({
    consultations: [duckSource],
    watchCheckins: [{ id: 'trakt-tv-10-unmapped', consultationId: 'trakt-tv-10', tmdbId: 10,
      tmdbMediaType: 'tv', title: 'Ducklog series', mode: 'trakt-unmapped', season: '', episodes: [],
      traktHistory: [
        { id: 'duck-event-1', watchedAt: '2026-12-10T00:00:00Z', season: 1, episode: 2,
          episodeTmdbId: 999999, sourceAccountId: 'ducklog:viewer' },
        { id: 'duck-event-2', watchedAt: '2026-12-10T00:00:00Z', season: 1, episode: 1,
          sourceAccountId: 'ducklog:viewer' },
      ] }],
    resolveDetails: async () => ({ seasons: [{ seasonNumber: 1, episodeCount: 2 }] }),
    resolveSeason: async () => ({ episodes: [
      { id: 101, seasonNumber: 1, episodeNumber: 1 },
      { id: 102, seasonNumber: 1, episodeNumber: 2 },
      { id: 999999, seasonNumber: 1, episodeNumber: 9 },
    ] }),
  }, 999);
  assert.equal(result.summary.mapped, 2);
  assert.equal(result.summary.unmapped, 0);
  assert.equal(result.payload.source, 'ducklog');
  const events = result.payload.watchCheckins[0].traktHistory;
  assert.equal(events[0].episodeTmdbId, 102);
  assert.equal(events[0].mappedSeason, 1);
  assert.equal(events[0].mappedEpisode, 2);
  assert.equal(events[1].episodeTmdbId, 101);
  assert.equal(events[1].mappedEpisode, 1);
});

test('Ducklog remaps season 0 specials and does not count them as unresolved', async () => {
  const { buildTraktRemapPayload } = await import('../lib/trakt-remap.js');
  const duckSource = { id: 'trakt-tv-10', tmdbId: 10, tmdbMediaType: 'tv', title: 'Ducklog series',
    source: 'Ducklog', platform: 'Ducklog', watchSourceAccountId: 'ducklog:viewer' };
  const seasonCalls = [];
  const result = await buildTraktRemapPayload({
    consultations: [duckSource],
    watchCheckins: [{ id: 'trakt-tv-10-unmapped', consultationId: 'trakt-tv-10', tmdbId: 10,
      tmdbMediaType: 'tv', title: 'Ducklog series', mode: 'trakt-unmapped', season: '', episodes: [],
      traktHistory: [{ id: 'duck-special', watchedAt: '2026-12-10T00:00:00Z', season: 0, episode: 1,
        episodeTmdbId: 501, sourceAccountId: 'ducklog:viewer', sourceActive: true }] }],
    resolveDetails: async () => ({ seasons: [{ seasonNumber: 0, episodeCount: 1 }] }),
    resolveSeason: async ({ seasonNumber }) => {
      seasonCalls.push(seasonNumber);
      return { episodes: [{ id: 501, seasonNumber: 0, episodeNumber: 1 }] };
    },
  }, 999);
  assert.deepEqual(seasonCalls, [0]);
  assert.equal(result.summary.mapped, 1);
  assert.equal(result.summary.unmapped, 0);
  const event = result.payload.watchCheckins[0].traktHistory[0];
  assert.equal(event.mappedSeason, 0);
  assert.equal(event.mappedEpisode, 1);
});

