const test = require('node:test');
const assert = require('node:assert/strict');

const fixture = () => ({
  consultations: [{ id: 'trakt-tv-10', tmdbId: 10, tmdbMediaType: 'tv', title: '节目', type: '综艺', status: '正在看', seasonProgress: { 1: [1, 2] }, seasonEpisodeCounts: { 1: 3 }, seasons: [{ seasonNumber: 1, episodeCount: 3 }] }],
  watchCheckins: [{ id: 'trakt-tv-10-1', consultationId: 'trakt-tv-10', type: '综艺', mode: 'season', season: '1', episodes: [1, 2], episodeCount: 3, date: '2026-11-27', time: '22:00:00', traktHistory: [{ id: '100', watchedAt: '2026-11-27T14:00:00.000Z', episode: 1 }, { id: '101', watchedAt: '2026-11-27T14:30:00.000Z', episode: 2 }] }],
});

test('Trakt merge preserves primary IDs, manual ratings and progress while relinking history', async () => {
  const { mergeWatchImport } = await import('../lib/watch-import.js');
  const incoming = fixture();
  incoming.consultations[0].rating = '7';
  const existing = { consultations: [{ ...incoming.consultations[0], id: 'phone-original', rating: '9', note: '我的感想', seasonProgress: { 1: [3] } }], watchCheckins: [] };
  const before = structuredClone(existing);
  const result = mergeWatchImport(existing, incoming, 123);
  assert.equal(result.consultations.length, 1);
  assert.equal(result.consultations[0].id, 'phone-original');
  assert.equal(result.watchCheckins[0].consultationId, 'phone-original');
  assert.deepEqual(result.consultations[0].seasonProgress[1], [1, 2, 3]);
  assert.equal(result.consultations[0].rating, '9');
  assert.equal(result.consultations[0].note, '我的感想');
  assert.equal(result.summary.ratingConflicts.length, 1);
  assert.deepEqual(existing, before);
});

test('reimport is idempotent and different-time rewatches remain separate events', async () => {
  const { mergeWatchImport } = await import('../lib/watch-import.js');
  const incoming = fixture();
  incoming.watchCheckins[0].traktHistory.push({ id: '102', watchedAt: '2026-11-28T14:00:00.000Z', episode: 1 });
  const first = mergeWatchImport({}, incoming, 100);
  const second = mergeWatchImport(first, incoming, 100);
  assert.equal(second.consultations.length, 1);
  assert.equal(second.watchCheckins.length, 1);
  assert.equal(second.watchCheckins[0].traktHistory.length, 3);
  assert.deepEqual(second.watchCheckins[0].episodes, [1, 2]);
  assert.equal(second.summary.addedHistory, 0);
  assert.equal(second.summary.matchedHistory, 3);
});

test('same numeric TMDB IDs in movies and television never merge', async () => {
  const { mergeWatchImport } = await import('../lib/watch-import.js');
  const result = mergeWatchImport({ consultations: [{ id: 'movie', tmdbId: 10, tmdbMediaType: 'movie', type: '电影', title: '同名作品' }] }, fixture(), 100);
  assert.equal(result.consultations.length, 2);
  assert.equal(result.watchCheckins[0].consultationId, 'trakt-tv-10');
});

test('deleted media and checkins are not resurrected, paused status remains intentional', async () => {
  const { mergeWatchImport } = await import('../lib/watch-import.js');
  const deleted = mergeWatchImport({ deletedTmdbWatchlist: [{ tmdbId: 10, mediaType: 'tv' }] }, fixture(), 100);
  assert.equal(deleted.consultations.length, 0);
  assert.equal(deleted.watchCheckins.length, 0);
  const existing = { consultations: [{ ...fixture().consultations[0], id: 'phone', status: '暂停/弃剧' }], 'deletedIds:watchCheckins': ['trakt-tv-10-1'] };
  const result = mergeWatchImport(existing, fixture(), 100);
  assert.equal(result.consultations[0].status, '暂停/弃剧');
  assert.equal(result.watchCheckins.length, 1);
  assert.equal(result.watchCheckins[0].traktHidden, true);
  assert.ok(result.watchCheckins[0].traktHistory.every(event => event.excluded));
});

test('absolute episode numbers complete a season without fabricating episodes 1-61', async () => {
  const { mergeWatchImport } = await import('../lib/watch-import.js');
  const incoming = fixture();
  incoming.consultations[0].seasonProgress = { 1: [62, 63] };
  incoming.consultations[0].seasonEpisodeNumbers = { 1: [62, 63, 64] };
  incoming.watchCheckins[0].episodes = [62, 63];
  incoming.watchCheckins[0].traktHistory.forEach((event, index) => Object.assign(event, { mappedSeason: 1, mappedEpisode: 62 + index }));
  const current = { ...incoming.consultations[0], id: 'phone', seasonProgress: { 1: [64] } };
  const result = mergeWatchImport({ consultations: [current] }, incoming, 100);
  assert.equal(result.consultations[0].status, '看过的剧');
  assert.deepEqual(result.consultations[0].seasonProgress[1], [62, 63, 64]);
});

test('unmapped original history remains intact and does not duplicate on reimport', async () => {
  const { mergeWatchImport } = await import('../lib/watch-import.js');
  const incoming = fixture();
  incoming.watchCheckins[0] = { ...incoming.watchCheckins[0], id: 'unmapped', mode: 'trakt-unmapped', season: '', episodes: [] };
  const first = mergeWatchImport({}, incoming, 100);
  const second = mergeWatchImport(first, incoming, 100);
  assert.equal(second.watchCheckins.length, 1);
  assert.equal(second.watchCheckins[0].traktHistory.length, 2);
});

test('blank season ratings do not hide imported ratings and episode ratings accumulate', async () => {
  const { mergeWatchImport } = await import('../lib/watch-import.js');
  const incoming = fixture();
  incoming.consultations[0].seasonRatings = { 1: '8', 2: '7' };
  incoming.consultations[0].traktEpisodeRatings = { 11: { rating: 8 }, 12: { rating: 7 } };
  const existing = { ...incoming.consultations[0], id: 'phone', seasonRatings: { 1: '', 2: '9' }, traktEpisodeRatings: { 12: { rating: 9 } } };
  const result = mergeWatchImport({ consultations: [existing] }, incoming, 100);
  assert.deepEqual(result.consultations[0].seasonRatings, { 1: '8', 2: '9' });
  assert.deepEqual(result.consultations[0].traktEpisodeRatings, { 11: { rating: 8 }, 12: { rating: 9 } });
});

test('Trakt IDs keep unmatched titles stable and later TMDB metadata preserves the primary ID', async () => {
  const { mergeWatchImport } = await import('../lib/watch-import.js');
  const incoming = fixture();
  incoming.consultations[0] = { ...incoming.consultations[0], id: 'trakt-tv-trakt-77', tmdbId: '', traktId: 77 };
  incoming.watchCheckins[0].consultationId = incoming.consultations[0].id;
  const first = mergeWatchImport({}, incoming, 100);
  const second = mergeWatchImport(first, incoming, 101);
  assert.equal(second.consultations.length, 1);
  assert.equal(second.watchCheckins[0].traktHistory.length, 2);
  const mapped = fixture();
  mapped.consultations[0].traktId = 77;
  const third = mergeWatchImport(second, mapped, 102);
  assert.equal(third.consultations.length, 1);
  assert.equal(third.consultations[0].id, incoming.consultations[0].id);
  assert.equal(third.consultations[0].tmdbId, 10);
  assert.equal(third.watchCheckins[0].consultationId, incoming.consultations[0].id);
});

test('mapped history migrates from the unmapped group exactly once and does not mutate input', async () => {
  const { mergeWatchImport } = await import('../lib/watch-import.js');
  const unmapped = fixture();
  unmapped.consultations[0].seasonProgress = {};
  unmapped.watchCheckins[0] = { ...unmapped.watchCheckins[0], id: 'unmapped', mode: 'trakt-unmapped', season: '', episodes: [] };
  const first = mergeWatchImport({}, unmapped, 100);
  const before = structuredClone(first);
  const second = mergeWatchImport(first, fixture(), 101);
  assert.equal(second.watchCheckins.length, 1);
  assert.equal(second.watchCheckins[0].mode, 'season');
  assert.equal(second.watchCheckins[0].traktHistory.length, 2);
  assert.equal(second.summary.addedHistory, 0);
  assert.equal(second.summary.matchedHistory, 2);
  assert.deepEqual(first, before);
  const stale = mergeWatchImport(second, unmapped, 102);
  assert.equal(stale.watchCheckins.length, 1);
  assert.equal(stale.watchCheckins[0].traktHistory.length, 2);
});

test('partial mapping leaves unrelated unresolved events intact and new history is counted once', async () => {
  const { mergeWatchImport } = await import('../lib/watch-import.js');
  const incoming = fixture();
  incoming.watchCheckins[0] = { ...incoming.watchCheckins[0], id: 'unmapped', mode: 'trakt-unmapped', season: '', episodes: [] };
  const first = mergeWatchImport({}, incoming, 100);
  const mapped = fixture();
  mapped.watchCheckins[0].traktHistory = [mapped.watchCheckins[0].traktHistory[0], { id: '102', watchedAt: '2026-11-28T14:00:00.000Z', episode: 3 }];
  const second = mergeWatchImport(first, mapped, 101);
  assert.equal(second.watchCheckins.length, 2);
  assert.equal(second.summary.addedHistory, 1);
  assert.equal(second.summary.matchedHistory, 1);
  assert.deepEqual(second.watchCheckins.find(record => record.mode === 'trakt-unmapped').traktHistory.map(event => event.id), ['101']);
  const allIds = second.watchCheckins.flatMap(record => record.traktHistory.map(event => event.id));
  assert.equal(new Set(allIds).size, 3);
  assert.equal(allIds.length, 3);
});

test('a degraded page cleans an existing duplicate unmapped event without deleting its mapped copy', async () => {
  const { mergeWatchImport } = await import('../lib/watch-import.js');
  const existing = fixture();
  existing.watchCheckins.push({ ...structuredClone(existing.watchCheckins[0]), id: 'unmapped', mode: 'trakt-unmapped', season: '', episodes: [] });
  const degraded = fixture();
  degraded.watchCheckins[0] = { ...degraded.watchCheckins[0], id: 'unmapped', mode: 'trakt-unmapped', season: '', episodes: [] };
  const result = mergeWatchImport(existing, degraded, 100);
  assert.equal(result.watchCheckins.length, 1);
  assert.equal(result.watchCheckins[0].mode, 'season');
  assert.equal(result.watchCheckins[0].traktHistory.length, 2);
});

test('Trakt source rating updates advance imported values while preserving manual overrides', async () => {
  const { mergeWatchImport } = await import('../lib/watch-import.js');
  const current = fixture();
  current.consultations[0] = {
    ...current.consultations[0], rating: '7', traktRatingApplied: '7', traktRating: { source: 'Trakt', rating: 7 },
    seasonRatings: { 1: '6', 2: '9' },
    traktSeasonRatingsApplied: { 1: '6', 2: '6' },
    traktSeasonRatings: { 11: { source: 'Trakt', rating: 6, mappedSeason: 1 }, 12: { source: 'Trakt', rating: 6, mappedSeason: 2 } },
    traktEpisodeRatings: { 101: { source: 'Trakt', rating: 5 }, 102: { rating: 9 }, 103: { rating: 4, ratedAt: '2026-11-01T00:00:00.000Z' } },
  };
  const incoming = fixture();
  incoming.consultations[0] = {
    ...incoming.consultations[0], rating: '8', traktRating: { source: 'Trakt', rating: 8 }, traktRatedAt: '2026-12-01T00:00:00.000Z',
    seasonRatings: { 1: '8', 2: '8' },
    traktSeasonRatings: { 11: { source: 'Trakt', rating: 8, mappedSeason: 1 }, 12: { source: 'Trakt', rating: 8, mappedSeason: 2 } },
    traktEpisodeRatings: { 101: { source: 'Trakt', rating: 8 }, 102: { source: 'Trakt', rating: 8 }, 103: { source: 'Trakt', rating: 8, ratedAt: '2026-12-01T00:00:00.000Z' } },
  };
  const result = mergeWatchImport(current, incoming, 100);
  assert.equal(result.consultations[0].rating, '8');
  assert.equal(result.consultations[0].traktRatedAt, incoming.consultations[0].traktRatedAt);
  assert.deepEqual(result.consultations[0].seasonRatings, { 1: '8', 2: '9' });
  assert.equal(result.consultations[0].traktSeasonRatings[12].rating, 8);
  assert.equal(result.consultations[0].traktEpisodeRatings[101].rating, 8);
  assert.equal(result.consultations[0].traktEpisodeRatings[102].rating, 9);
  assert.equal(result.consultations[0].traktEpisodeRatings[103].rating, 8);
  const manuallyRated = structuredClone(current);
  manuallyRated.consultations[0].rating = '10';
  const manualResult = mergeWatchImport(manuallyRated, incoming, 100);
  assert.equal(manualResult.consultations[0].rating, '10');
  assert.equal(manualResult.consultations[0].traktRating.rating, 8);
});

test('a source rating matching a manual override does not claim ownership of that override', async () => {
  const { mergeWatchImport } = await import('../lib/watch-import.js');
  const local = fixture();
  local.consultations[0] = { ...local.consultations[0], rating: '9', seasonRatings: { 1: '9' } };
  const incoming = fixture();
  incoming.consultations[0] = {
    ...incoming.consultations[0], rating: '9', traktRating: { source: 'Trakt', rating: 9 },
    seasonRatings: { 1: '9' }, traktSeasonRatings: { 11: { source: 'Trakt', rating: 9, mappedSeason: 1 } },
  };
  const first = mergeWatchImport(local, incoming, 100);
  incoming.consultations[0].rating = '7';
  incoming.consultations[0].traktRating.rating = 7;
  incoming.consultations[0].seasonRatings[1] = '7';
  incoming.consultations[0].traktSeasonRatings[11].rating = 7;
  const second = mergeWatchImport(first, incoming, 101);
  assert.equal(second.consultations[0].rating, '9');
  assert.equal(second.consultations[0].seasonRatings[1], '9');
  assert.equal(second.consultations[0].traktRating.rating, 7);
});

test('ordinary sync keeps mapped history and removes stale unmapped copies from another device', async () => {
  const { mergeTraktWatchHistory } = await import('../lib/watch-import.js');
  const mapped = { ...fixture().watchCheckins[0], source: 'Trakt' };
  const unmapped = { ...structuredClone(mapped), id: 'unmapped', mode: 'trakt-unmapped', season: '', episodes: [] };
  for (const records of [[unmapped, mapped], [mapped, unmapped]]) {
    const before = structuredClone(records);
    const result = mergeTraktWatchHistory(records);
    assert.equal(result.length, 1);
    assert.equal(result[0].id, mapped.id);
    assert.deepEqual(result[0].traktHistory.map(event => event.id), ['100', '101']);
    assert.deepEqual(records, before);
  }
});

test('ordinary sync retains unresolved events and different-ID rewatches even at the same time', async () => {
  const { mergeTraktWatchHistory } = await import('../lib/watch-import.js');
  const mapped = { ...fixture().watchCheckins[0], source: 'Trakt' };
  mapped.traktHistory[1] = { ...mapped.traktHistory[0], id: '101' };
  const unmapped = { ...structuredClone(mapped), id: 'unmapped', mode: 'trakt-unmapped', season: '', episodes: [] };
  unmapped.traktHistory.push({ ...mapped.traktHistory[0], id: '102' });
  const otherUnmapped = { ...structuredClone(unmapped), id: 'other-unmapped' };
  const result = mergeTraktWatchHistory([unmapped, mapped, otherUnmapped]);
  assert.equal(result.length, 2);
  assert.deepEqual(result.find(record => record.mode === 'season').traktHistory.map(event => event.id), ['100', '101']);
  assert.deepEqual(result.find(record => record.mode === 'trakt-unmapped').traktHistory.map(event => event.id), ['102']);
});

test('ordinary sync unions same-record history from raw versions without resurrecting absent records', async () => {
  const { mergeTraktWatchHistory } = await import('../lib/watch-import.js');
  const primary = { ...fixture().watchCheckins[0], source: 'Trakt' };
  primary.traktHistory = [{ ...primary.traktHistory[0], mappedEpisode: 1 }, { id: '102', watchedAt: '2026-11-28T14:00:00.000Z', episode: 1 }];
  const older = { ...fixture().watchCheckins[0], source: 'Trakt' };
  older.traktHistory[0].mappedEpisode = 99;
  const missing = { ...fixture().watchCheckins[0], id: 'deleted-group', consultationId: 'deleted-title', source: 'Trakt' };
  missing.traktHistory = [{ id: '103' }];
  const records = [primary];
  const sources = [older, missing];
  const before = structuredClone({ records, sources });
  const result = mergeTraktWatchHistory(records, sources);
  assert.equal(result.length, 1);
  assert.equal(result[0].id, primary.id);
  assert.deepEqual(result[0].traktHistory.map(event => event.id).sort(), ['100', '101', '102']);
  assert.equal(result[0].traktHistory.find(event => event.id === '100').mappedEpisode, 1);
  assert.deepEqual({ records, sources }, before);
});

test('same-season history attaches to the first manual record before normal UI deduplication', async () => {
  const { mergeTraktWatchHistory } = await import('../lib/watch-import.js');
  const imported = { ...fixture().watchCheckins[0], source: 'Trakt' };
  const manual = { id: 'personal-season', consultationId: imported.consultationId, mode: 'season', season: '1', episodes: [3], episodeCount: 3, rating: '9', note: '个人记录' };
  const records = [manual, imported];
  const before = structuredClone(records);
  const result = mergeTraktWatchHistory(records);
  assert.equal(result.length, 1);
  assert.equal(result[0].id, manual.id);
  assert.equal(result[0].rating, '9');
  assert.equal(result[0].note, '个人记录');
  assert.deepEqual(result[0].episodes, [1, 2, 3]);
  assert.deepEqual(result[0].traktHistory.map(event => event.id), ['100', '101']);
  assert.deepEqual(records, before);
});

test('empty Trakt groups are removed while manual records and their fields remain intact', async () => {
  const { mergeTraktWatchHistory } = await import('../lib/watch-import.js');
  const records = [
    { id: 'manual', source: 'TMDB', traktHistory: [], note: '手动记录' },
    { id: 'legacy', note: '旧记录' },
    { id: 'empty-trakt', source: 'Trakt', traktHistory: [] },
    { id: 'empty-unmapped', mode: 'trakt-unmapped', traktHistory: [] },
  ];
  const before = structuredClone(records);
  const result = mergeTraktWatchHistory(records);
  assert.deepEqual(result, records.slice(0, 2));
  assert.deepEqual(records, before);
});

test('movie and unresolved legacy groups retain separate Trakt events before normal UI deduplication', async () => {
  const { mergeTraktWatchHistory } = await import('../lib/watch-import.js');
  for (const mode of ['movie', 'trakt-unmapped']) {
    const primary = { id: 'manual', consultationId: 'title', type: mode === 'movie' ? '电影' : '剧集', mode, title: 'Synthetic', date: '2026-12-05', note: '个人记录' };
    const first = { ...primary, id: 'device-a', source: 'Trakt', traktHistory: [{ id: '100', watchedAt: '2026-12-05T00:00:00.000Z' }] };
    const second = { ...first, id: 'device-b', traktHistory: [{ id: '101', watchedAt: '2026-12-05T00:00:00.000Z' }] };
    const nextDay = { ...first, id: 'next-day', date: '2026-12-06', traktHistory: [{ id: '102', watchedAt: '2026-12-06T00:00:00.000Z' }] };
    const records = [primary, first, second, nextDay];
    const before = structuredClone(records);
    const result = mergeTraktWatchHistory(records);
    assert.equal(result.length, 2);
    assert.equal(result[0].id, primary.id);
    assert.equal(result[0].note, '个人记录');
    assert.deepEqual(result[0].traktHistory.map(event => event.id), ['100', '101']);
    assert.deepEqual(result[1].traktHistory.map(event => event.id), ['102']);
    assert.deepEqual(records, before);
  }
});

test('real unmapped watches advance a planned title while intentional paused or archived states remain', async () => {
  const { mergeWatchImport } = await import('../lib/watch-import.js');
  const incoming = fixture();
  incoming.consultations[0] = { ...incoming.consultations[0], seasonProgress: {}, seasons: [], watchedDate: '2026-11-28' };
  incoming.watchCheckins[0] = { ...incoming.watchCheckins[0], id: 'unmapped', mode: 'trakt-unmapped', season: '', episodes: [] };
  for (const status of ['想看的剧', '暂停/弃剧', '已归档']) {
    const existing = { consultations: [{ ...incoming.consultations[0], id: 'phone', status, watchedDate: '' }] };
    const result = mergeWatchImport(existing, incoming, 100);
    assert.equal(result.consultations[0].status, status === '想看的剧' ? '正在看' : status);
    assert.equal(result.watchCheckins[0].traktHistory.length, 2);
  }
});

test('ratings-only imports leave planned titles unwatched', async () => {
  const { mergeWatchImport } = await import('../lib/watch-import.js');
  const incoming = fixture();
  incoming.consultations[0] = { ...incoming.consultations[0], status: '想看的剧', seasonProgress: {}, seasons: [], rating: '8', traktRating: { source: 'Trakt', rating: 8 } };
  incoming.watchCheckins = [];
  const existing = { consultations: [{ ...incoming.consultations[0], id: 'phone', rating: '', traktRating: undefined }] };
  const result = mergeWatchImport(existing, incoming, 100);
  assert.equal(result.consultations[0].status, '想看的剧');
  assert.equal(result.consultations[0].rating, '8');
  assert.equal(result.consultations[0].watchedDate, '');
  assert.equal(result.watchCheckins.length, 0);
});

function mappedFixture({ season = 1, episode = 1, at = 100, owner = 'legacy', historyId = '100' } = {}) {
  const incoming = fixture();
  const progress = { [season]: [episode] };
  Object.assign(incoming.consultations[0], {
    source: 'Trakt', traktId: 70, traktSourceAccountId: owner, sourceAccountUpdatedAt: at,
    seasonProgress: progress, traktSeasonProgress: structuredClone(progress), updatedAt: at,
    seasons: [{ id: 901, seasonNumber: 1, episodeCount: 2 }, { id: 902, seasonNumber: 2, episodeCount: 2 }],
  });
  Object.assign(incoming.watchCheckins[0], {
    id: `trakt-tv-10-${season}`, source: 'Trakt', season: String(season), episodes: [episode], updatedAt: at,
    traktHistory: [{ id: historyId, watchedAt: '2026-12-01T10:00:00.000Z', season: 1, episode: 1,
      mappedSeason: season, mappedEpisode: episode, episodeTmdbId: 101, sourceAccountId: owner,
      sourceActive: true, sourceUpdatedAt: at, mappingUpdatedAt: at }],
  });
  return incoming;
}

test('strong media identities keep same-title items and their histories separate', async () => {
  const { mergeWatchImport, mergeTraktWatchHistory } = await import('../lib/watch-import.js');
  const first = mappedFixture();
  const second = mappedFixture({ historyId: '200' });
  Object.assign(second.consultations[0], { id: 'other-title', tmdbId: 20, traktId: 80 });
  Object.assign(second.watchCheckins[0], { id: 'other-history', consultationId: 'other-title', tmdbId: 20 });
  const result = mergeWatchImport(first, second, 101);
  assert.equal(result.consultations.length, 2);
  assert.equal(mergeTraktWatchHistory(result.watchCheckins).length, 2);
  const unresolved = mergeTraktWatchHistory([
    { id: 'weak-a', title: '同名', traktId: 11, mode: 'trakt-unmapped', traktHistory: [{ id: '1' }] },
    { id: 'weak-b', title: '同名', traktId: 12, mode: 'trakt-unmapped', traktHistory: [{ id: '2' }] },
  ]);
  assert.equal(unresolved.length, 2);
});

test('confirmed episode remapping moves one event and subtracts its old source contribution only', async () => {
  const { mergeWatchImport } = await import('../lib/watch-import.js');
  const initial = mappedFixture();
  initial.consultations[0].seasonProgress[1].push(3);
  const first = mergeWatchImport({}, initial, 100);
  const before = structuredClone(first);
  const moved = mergeWatchImport(first, mappedFixture({ season: 2, at: 200 }), 200);
  assert.deepEqual(moved.consultations[0].seasonProgress, { 1: [3], 2: [1] });
  assert.deepEqual(moved.consultations[0].traktSeasonProgress, { 2: [1] });
  assert.equal(moved.watchCheckins.flatMap(record => record.traktHistory).length, 1);
  assert.equal(moved.watchCheckins[0].season, '2');
  assert.deepEqual(first, before);
});

test('metadata remaps preserve legacy event identity while applying a newly confirmed mapping', async () => {
  const { mergeWatchImport } = await import('../lib/watch-import.js');
  const existing = mappedFixture({ owner: 'legacy' });
  const original = existing.watchCheckins[0].traktHistory[0];
  delete original.mappedSeason;
  delete original.mappedEpisode;
  existing.watchCheckins[0].mode = 'trakt-unmapped';
  existing.watchCheckins[0].season = '';
  existing.watchCheckins[0].episodes = [];
  existing.consultations[0].seasonProgress = {};
  existing.consultations[0].traktSeasonProgress = {};
  existing.consultations[0].status = '想看的剧';

  const incoming = mappedFixture({ season: 2, owner: 'legacy', at: 200 });
  incoming.sourceSnapshot = { accountId: 'trakt:current-account', complete: false, stable: true,
    incremental: true, reason: 'metadata_remap', snapshotAt: '2026-12-12T00:00:00.000Z' };
  const result = mergeWatchImport(existing, incoming, 200);
  const history = result.watchCheckins.flatMap(record => record.traktHistory || []);
  assert.equal(history.length, 1);
  assert.equal(history[0].sourceAccountId, 'legacy');
  assert.equal(history[0].mappedSeason, 2);
  assert.equal(history[0].mappedEpisode, 1);
  assert.deepEqual(result.consultations[0].seasonProgress, { 2: [1] });
});

test('metadata remaps update watch status without changing Trakt rating ownership', async () => {
  const { mergeWatchImport } = await import('../lib/watch-import.js');
  const existing = mappedFixture({ owner: 'legacy' });
  const title = existing.consultations[0];
  title.traktSourceAccountId = 'account-a';
  title.traktRating = { source: 'Trakt', rating: 8, sourceAccountId: 'account-a', sourceUpdatedAt: 100 };
  title.traktRatingsByAccount = { 'account-a': { rating: { ...title.traktRating }, seasons: {}, episodes: {} } };
  const record = existing.watchCheckins[0];
  record.mode = 'trakt-unmapped';
  record.season = '';
  record.episodes = [];
  record.traktHistory[0].episodeTmdbId = 101;
  delete record.traktHistory[0].mappedSeason;
  delete record.traktHistory[0].mappedEpisode;
  existing.consultations[0].seasonProgress = {};
  existing.consultations[0].traktSeasonProgress = {};
  existing.consultations[0].status = '想看的剧';

  const incoming = {
    consultations: [structuredClone(title)],
    watchCheckins: [{ ...structuredClone(record), traktHistory: [{ ...record.traktHistory[0], mappedSeason: 2, mappedEpisode: 1, mappingUpdatedAt: 200 }] }],
    sourceSnapshot: { accountId: 'legacy', complete: false, stable: false, partial: true, reason: 'metadata_remap' },
  };
  const result = mergeWatchImport(existing, incoming, 200);

  assert.equal(result.consultations[0].status, '正在看');
  assert.deepEqual(result.consultations[0].seasonProgress, { 2: [1] });
  assert.equal(result.consultations[0].traktSourceAccountId, 'account-a');
  assert.equal(result.consultations[0].traktRating.sourceAccountId, 'account-a');
  assert.deepEqual(Object.keys(result.consultations[0].traktRatingsByAccount), ['account-a']);
  assert.equal(result.watchCheckins.flatMap(item => item.traktHistory)[0].sourceAccountId, 'legacy');
});

test('confirmed Ducklog remaps replace a wrong episode TMDB id and promote the event to a season', async () => {
  const { mergeWatchImport } = await import('../lib/watch-import.js');
  const existing = mappedFixture({ owner: 'ducklog:viewer' });
  existing.consultations[0].source = 'Ducklog';
  existing.consultations[0].platform = 'Ducklog';
  existing.consultations[0].watchSourceAccountId = 'ducklog:viewer';
  const record = existing.watchCheckins[0];
  record.source = 'Ducklog';
  record.mode = 'trakt-unmapped';
  record.season = '';
  record.episodes = [];
  record.traktHistory[0].episodeTmdbId = 999999;
  delete record.traktHistory[0].mappedSeason;
  delete record.traktHistory[0].mappedEpisode;
  existing.consultations[0].seasonProgress = {};
  existing.consultations[0].traktSeasonProgress = {};

  const incoming = {
    consultations: [structuredClone(existing.consultations[0])],
    watchCheckins: [{ ...structuredClone(record), traktHistory: [{ ...record.traktHistory[0], episodeTmdbId: 101,
      mappedSeason: 1, mappedEpisode: 1, mappingUpdatedAt: 200 }] }],
    sourceSnapshot: { provider: 'ducklog', supportsRatings: false, accountId: 'ducklog:viewer',
      complete: false, stable: false, partial: true, reason: 'metadata_remap' },
  };
  const result = mergeWatchImport(existing, incoming, 200);
  const event = result.watchCheckins.flatMap(item => item.traktHistory)[0];
  assert.equal(event.episodeTmdbId, 101);
  assert.equal(event.mappedSeason, 1);
  assert.equal(event.mappedEpisode, 1);
  assert.equal(result.watchCheckins[0].mode, 'season');
  assert.equal(result.watchCheckins[0].source, 'Ducklog');
});

test('season 0 specials move into their own record without completing regular seasons', async () => {
  const { mergeWatchImport } = await import('../lib/watch-import.js');
  const existing = mappedFixture({ season: 1, episode: 1, at: 100, owner: 'ducklog:viewer' });
  Object.assign(existing.consultations[0], {
    source: 'Ducklog', platform: 'Ducklog', watchSourceAccountId: 'ducklog:viewer',
    seasons: [{ id: 901, seasonNumber: 1, episodeCount: 2 }],
    seasonProgress: { 1: [1] }, traktSeasonProgress: { 1: [1] }, status: '正在看',
  });
  const unmapped = {
    id: 'trakt-tv-10-unmapped', consultationId: 'trakt-tv-10', tmdbId: 10, tmdbMediaType: 'tv', type: '综艺',
    mode: 'trakt-unmapped', season: '', episodes: [], source: 'Ducklog',
    traktHistory: [
      { id: 'special-1', watchedAt: '2026-12-01T10:00:00.000Z', season: 0, episode: 1, episodeTmdbId: 501,
        sourceAccountId: 'ducklog:viewer', sourceActive: true, sourceUpdatedAt: 100, mappingUpdatedAt: 100 },
      { id: 'old-trakt', watchedAt: '2026-11-01T10:00:00.000Z', season: 1, episode: 41, episodeTmdbId: 999,
        sourceAccountId: 'trakt:old', sourceActive: false, sourceUpdatedAt: 50, mappingUpdatedAt: 50 },
    ],
  };
  existing.watchCheckins.push(unmapped);
  const incoming = {
    consultations: [structuredClone(existing.consultations[0])],
    watchCheckins: [{ ...structuredClone(unmapped), traktHistory: [{ ...unmapped.traktHistory[0],
      mappedSeason: 0, mappedEpisode: 1, mappingUpdatedAt: 200 }] }],
    sourceSnapshot: { provider: 'ducklog', supportsRatings: false, accountId: 'ducklog:viewer',
      complete: false, stable: false, partial: true, reason: 'metadata_remap' },
  };
  const result = mergeWatchImport(existing, incoming, 200);
  const special = result.watchCheckins.find(item => item.mode === 'season' && item.season === '0');
  assert.ok(special);
  assert.deepEqual(special.episodes, [1]);
  assert.equal(special.traktHistory[0].mappedSeason, 0);
  assert.equal(special.traktHistory[0].mappedEpisode, 1);
  const archived = result.watchCheckins.find(item => item.mode === 'trakt-unmapped');
  assert.deepEqual(archived.traktHistory.map(event => event.id), ['old-trakt']);
  assert.equal(archived.traktHidden, true);
  assert.deepEqual(result.consultations[0].seasonProgress, { 1: [1], 0: [1] });
  assert.equal(result.consultations[0].status, '正在看');
});

test('cloud copies with two confirmed mappings retain only the newest mapping globally', async () => {
  const { mergeTraktWatchHistory } = await import('../lib/watch-import.js');
  const old = mappedFixture().watchCheckins[0];
  const newer = mappedFixture({ season: 2, episode: 2, at: 200 }).watchCheckins[0];
  for (const records of [[old, newer], [newer, old]]) {
    const result = mergeTraktWatchHistory(records);
    assert.equal(result.length, 1);
    assert.equal(result[0].season, '2');
    assert.deepEqual(result[0].episodes, [2]);
    assert.equal(result[0].traktHistory.length, 1);
  }
});

test('local exclusions survive reimport and corrected mappings while new rewatch IDs can count', async () => {
  const { mergeWatchImport } = await import('../lib/watch-import.js');
  const first = mergeWatchImport({}, mappedFixture(), 100);
  Object.assign(first.watchCheckins[0].traktHistory[0], { excluded: true, excludedAt: 150 });
  const corrected = mappedFixture({ episode: 2, at: 200 });
  const second = mergeWatchImport(first, corrected, 200);
  assert.deepEqual(second.consultations[0].seasonProgress, {});
  assert.equal(second.consultations[0].status, '想看的剧');
  assert.equal(second.watchCheckins[0].traktHidden, true);
  assert.equal(second.watchCheckins[0].traktHistory[0].mappedEpisode, 2);
  assert.equal(second.watchCheckins[0].traktHistory[0].excluded, true);
  corrected.watchCheckins[0].traktHistory.push({ ...corrected.watchCheckins[0].traktHistory[0], id: 'new-rewatch' });
  const third = mergeWatchImport(second, corrected, 201);
  assert.deepEqual(third.consultations[0].seasonProgress, { 1: [2] });
  assert.equal(third.watchCheckins[0].traktHistory.length, 2);
  assert.equal(third.watchCheckins[0].traktHidden, false);
});

test('newer explicit restoration wins over an older local exclusion', async () => {
  const { mergeTraktWatchHistory } = await import('../lib/watch-import.js');
  const old = mappedFixture().watchCheckins[0];
  Object.assign(old.traktHistory[0], { excluded: true, excludedAt: 200 });
  const restored = structuredClone(old);
  Object.assign(restored.traktHistory[0], { excluded: false, excludedAt: 300 });
  const result = mergeTraktWatchHistory([old], [restored]);
  assert.equal(result[0].traktHistory[0].excluded, false);
  assert.deepEqual(result[0].episodes, [1]);
});

test('legacy account history is claimed once, while two real accounts retain their own event IDs', async () => {
  const { mergeWatchImport, mergeTraktWatchHistory } = await import('../lib/watch-import.js');
  const first = mergeWatchImport({}, mappedFixture(), 100);
  const claimed = mergeWatchImport(first, mappedFixture({ owner: 'account-a', at: 200 }), 200);
  assert.equal(claimed.watchCheckins[0].traktHistory.length, 1);
  assert.equal(claimed.watchCheckins[0].traktHistory[0].sourceAccountId, 'account-a');
  assert.equal(claimed.summary.addedHistory, 0);
  const separate = mergeTraktWatchHistory([mappedFixture({ owner: 'account-a' }).watchCheckins[0], mappedFixture({ owner: 'account-b' }).watchCheckins[0]]);
  assert.equal(separate[0].traktHistory.length, 2);
  assert.deepEqual(separate[0].traktHistory.map(event => event.sourceAccountId).sort(), ['account-a', 'account-b']);
});

test('old group-only tombstones migrate one batch without blocking future rewatch IDs forever', async () => {
  const { mergeWatchImport } = await import('../lib/watch-import.js');
  // Legacy tombstones contain no event IDs: the first received batch is the
  // conservative migration boundary, after which only those raw IDs stay excluded.
  const initial = { 'deletedIds:watchCheckins': ['trakt-tv-10-1'] };
  const first = { ...mergeWatchImport(initial, mappedFixture(), 100), ...initial };
  assert.equal(first.watchCheckins[0].traktHidden, true);
  const fresh = mappedFixture({ at: 200 });
  fresh.watchCheckins[0].traktHistory.push({ ...fresh.watchCheckins[0].traktHistory[0], id: 'new-rewatch' });
  const second = mergeWatchImport(first, fresh, 200);
  assert.equal(second.watchCheckins[0].traktHistory.find(event => event.id === '100').excluded, true);
  assert.equal(!!second.watchCheckins[0].traktHistory.find(event => event.id === 'new-rewatch').excluded, false);
  assert.deepEqual(second.consultations[0].seasonProgress, { 1: [1] });
});

test('only a complete stable source snapshot retracts missing events and retains raw evidence', async () => {
  const { mergeWatchImport } = await import('../lib/watch-import.js');
  const first = mergeWatchImport({}, mappedFixture({ owner: 'account-a' }), 100);
  const partial = mergeWatchImport(first, { consultations: [], watchCheckins: [], sourceSnapshot: { complete: true, stable: false, accountId: 'account-a', snapshotAt: 200 } }, 200);
  assert.deepEqual(partial.consultations[0].seasonProgress, { 1: [1] });
  const before = structuredClone(first);
  const removed = mergeWatchImport(first, { consultations: [], watchCheckins: [], sourceSnapshot: { complete: true, stable: true, accountId: 'account-a', snapshotAt: 200 } }, 200);
  assert.equal(removed.watchCheckins[0].traktHistory.length, 1);
  assert.equal(removed.watchCheckins[0].traktHistory[0].sourceActive, false);
  assert.equal(removed.watchCheckins[0].traktHidden, true);
  assert.deepEqual(removed.consultations[0].seasonProgress, {});
  assert.equal(removed.consultations[0].status, '想看的剧');
  assert.deepEqual(first, before);
});

test('movie source removal respects independent manual watched state and intentional statuses', async () => {
  const { mergeWatchImport } = await import('../lib/watch-import.js');
  const movie = mappedFixture({ owner: 'account-a' });
  Object.assign(movie.consultations[0], { type: '电影', tmdbMediaType: 'movie', seasonProgress: {}, traktSeasonProgress: {} });
  Object.assign(movie.watchCheckins[0], { type: '电影', tmdbMediaType: 'movie', mode: 'movie', season: '', episodes: [] });
  const first = mergeWatchImport({}, movie, 100);
  const empty = { consultations: [], watchCheckins: [], sourceSnapshot: { complete: true, stable: true, accountId: 'account-a', snapshotAt: 200 } };
  const removed = mergeWatchImport(first, empty, 200);
  assert.equal(removed.consultations[0].status, '想看的剧');
  first.consultations[0].manualWatched = { value: true, updatedAt: 150 };
  assert.equal(mergeWatchImport(first, empty, 200).consultations[0].status, '看过的剧');
  first.consultations[0].status = '已归档';
  assert.equal(mergeWatchImport(first, empty, 200).consultations[0].status, '已归档');
});

test('source ratings use each target ratedAt, independently of a newer personal note', async () => {
  const { mergeWatchSourceFields, traktSourceRating } = await import('../lib/watch-import.js');
  const old = { rating: '8', traktRatingApplied: '8', updatedAt: 99999,
    traktRating: { source: 'Trakt', rating: 8, ratedAt: '2026-12-02T00:00:00Z', sourceUpdatedAt: 200 },
    traktSeasonRatings: { 10: { source: 'Trakt', rating: 7, mappedSeason: 1, ratedAt: '2026-12-02T00:00:00Z' } },
    traktEpisodeRatings: { 101: { source: 'Trakt', rating: 9, ratedAt: '2026-12-02T00:00:00Z' } } };
  const stale = { updatedAt: 100000, traktRating: { source: 'Trakt', rating: 3, ratedAt: '2026-12-01T00:00:00Z', sourceUpdatedAt: 300 },
    traktSeasonRatings: { 10: { source: 'Trakt', rating: 2, mappedSeason: 1, ratedAt: '2026-12-01T00:00:00Z' } },
    traktEpisodeRatings: { 101: { source: 'Trakt', rating: 1, ratedAt: '2026-12-01T00:00:00Z' } } };
  const merged = mergeWatchSourceFields(old, stale);
  assert.equal(merged.rating, '8');
  assert.equal(traktSourceRating(merged, 1), '7');
  assert.equal(merged.traktEpisodeRatings[101].rating, 9);
});

test('manual same-value ratings and explicit blank overrides survive while source mode resumes following', async () => {
  const { mergeWatchSourceFields, traktSourceRating } = await import('../lib/watch-import.js');
  const source = { rating: '8', traktRatingApplied: '8', traktRating: { source: 'Trakt', rating: 8, sourceUpdatedAt: 100 } };
  const manual = mergeWatchSourceFields({ ...source, ratingOverride: { mode: 'manual', value: '8', updatedAt: 200 } }, { traktRating: { source: 'Trakt', rating: 9, sourceUpdatedAt: 300 } });
  assert.equal(manual.rating, '8');
  assert.equal(traktSourceRating(manual), '9');
  const cleared = mergeWatchSourceFields(manual, { ratingOverride: { mode: 'manual', value: '', updatedAt: 400 } });
  assert.equal(cleared.rating, '');
  const followed = mergeWatchSourceFields(cleared, { ratingOverride: { mode: 'source', value: '', updatedAt: 500 } });
  assert.equal(followed.rating, '9');
  const cautious = mergeWatchSourceFields({ rating: '8', traktRating: { source: 'Trakt', rating: 8 } }, { traktRating: { source: 'Trakt', rating: 9, sourceUpdatedAt: 300 } });
  assert.equal(cautious.rating, '8');
});

test('complete rating retractions preserve personal overrides and source account archives', async () => {
  const { mergeWatchImport, traktSourceRating } = await import('../lib/watch-import.js');
  const incoming = mappedFixture({ owner: 'account-a' });
  Object.assign(incoming.consultations[0], { rating: '8', traktRatingApplied: '8', traktRating: { source: 'Trakt', rating: 8, ratedAt: '2026-12-02T00:00:00Z' } });
  const first = mergeWatchImport({}, incoming, 100);
  first.consultations[0].ratingOverride = { mode: 'manual', value: '10', updatedAt: 150 };
  const before = structuredClone(first);
  const removed = mergeWatchImport(first, { consultations: [], watchCheckins: [] }, 200, { complete: true, sourceAccountId: 'account-a', snapshotAt: 200 });
  assert.equal(traktSourceRating(removed.consultations[0]), '');
  assert.equal(removed.consultations[0].rating, '10');
  assert.equal(removed.consultations[0].traktRating.rating, 8);
  assert.equal(removed.consultations[0].traktRating.sourceActive, false);
  assert.deepEqual(first, before);
  const another = mappedFixture({ owner: 'account-b', at: 300 });
  Object.assign(another.consultations[0], { rating: '6', traktRatingApplied: '6', traktRating: { source: 'Trakt', rating: 6, ratedAt: '2026-12-01T00:00:00Z' } });
  const switched = mergeWatchImport(removed, another, 300);
  assert.equal(switched.consultations[0].traktRating.sourceAccountId, 'account-b');
  assert.equal(traktSourceRating(switched.consultations[0]), '6');
  assert.equal(switched.consultations[0].traktRatingsByAccount['account-a'].rating.rating, 8);
  assert.equal(switched.consultations[0].rating, '10');
});

test('ISO snapshot timestamps preserve independent versions and cannot retract newer source data', async () => {
  const { mergeWatchImport } = await import('../lib/watch-import.js');
  const at = Date.parse('2026-12-01T00:00:00Z');
  const first = mergeWatchImport({}, mappedFixture({ owner: 'account-a', at }), at);
  const removed = mergeWatchImport(first, { consultations: [], watchCheckins: [],
    sourceSnapshot: { complete: true, stable: true, accountId: 'account-a', snapshotAt: '2026-12-02T00:00:00Z' } }, at);
  assert.equal(removed.watchCheckins[0].traktHistory[0].sourceUpdatedAt, Date.parse('2026-12-02T00:00:00Z'));
  assert.equal(removed.watchCheckins[0].traktHistory[0].sourceActive, false);
  const stale = mergeWatchImport(first, { consultations: [], watchCheckins: [],
    sourceSnapshot: { complete: true, stable: true, accountId: 'account-a', snapshotAt: '2026-11-30T00:00:00Z' } }, at);
  assert.equal(stale.watchCheckins[0].traktHistory[0].sourceActive, true);
});

test('legacy personal episode ratings are not converted into source-owned ratings during account claim', async () => {
  const { mergeWatchImport } = await import('../lib/watch-import.js');
  const current = mappedFixture();
  current.consultations[0].traktRating = { source: 'Trakt', rating: 8 };
  current.consultations[0].traktEpisodeRatings = { 101: { rating: 10 } };
  const incoming = mappedFixture({ owner: 'account-a', at: 200 });
  incoming.consultations[0].traktEpisodeRatings = { 101: { source: 'Trakt', rating: 6, ratedAt: '2026-12-01T00:00:00Z' } };
  const claimed = mergeWatchImport(current, incoming, 200);
  assert.deepEqual(claimed.consultations[0].traktEpisodeRatings[101], { rating: 10 });
  assert.equal(claimed.consultations[0].traktRatingsByAccount['account-a'].episodes[101].rating, 6);
  const removed = mergeWatchImport(claimed, { consultations: [], watchCheckins: [] }, 300, { complete: true, sourceAccountId: 'account-a' });
  assert.deepEqual(removed.consultations[0].traktEpisodeRatings[101], { rating: 10 });
  assert.equal(removed.consultations[0].traktRatingsByAccount['account-a'].episodes[101].sourceActive, false);
});

test('explicit manual progress remains authoritative over a stale group manual episode cache', async () => {
  const { reconcileWatchProgress } = await import('../lib/watch-import.js');
  const input = mappedFixture();
  input.watchCheckins[0].manualEpisodes = [3];
  input.watchCheckins[0].traktHistory[0].excluded = true;
  input.consultations[0].manualSeasonProgress = { 1: { episodes: [], updatedAt: 200 } };
  const result = reconcileWatchProgress(input.consultations, input.watchCheckins);
  assert.deepEqual(result[0].seasonProgress, {});
  assert.deepEqual(result[0].manualSeasonProgress[1].episodes, []);
  delete input.consultations[0].manualSeasonProgress;
  const migrated = reconcileWatchProgress(input.consultations, input.watchCheckins);
  assert.deepEqual(migrated[0].seasonProgress, { 1: [3] });
  assert.deepEqual(migrated[0].manualSeasonProgress[1].episodes, [3]);
  assert.deepEqual(reconcileWatchProgress(migrated, input.watchCheckins)[0].seasonProgress, { 1: [3] });
});

test('APP visibility has its own version and source reimports preserve hidden raw records', async () => {
  const { mergeWatchImport, mergeWatchSourceFields } = await import('../lib/watch-import.js');
  const original = mergeWatchImport({}, mappedFixture(), 100);
  original.consultations[0].watchVisibility = { hidden: true, updatedAt: 200 };
  const reimported = mergeWatchImport(original, mappedFixture({ at: 300 }), 300);
  assert.deepEqual(reimported.consultations[0].watchVisibility, { hidden: true, updatedAt: 200 });
  assert.equal(reimported.watchCheckins[0].traktHistory.length, 1);
  const stale = mergeWatchSourceFields(reimported.consultations[0], { updatedAt: 9999, watchVisibility: { hidden: false, updatedAt: 100 } });
  assert.equal(stale.watchVisibility.hidden, true);
  const restored = mergeWatchSourceFields(stale, { watchVisibility: { hidden: false, updatedAt: 400 } });
  assert.equal(restored.watchVisibility.hidden, false);
});

test('history reconciliation leaves unrelated manual-only records and their ordering intact', async () => {
  const { mergeTraktWatchHistory } = await import('../lib/watch-import.js');
  const records = [
    { id: 'one', consultationId: 'manual-show', mode: 'season', season: '1', episodes: [1], note: '第一条' },
    { id: 'two', consultationId: 'manual-show', mode: 'season', season: '1', episodes: [2], note: '第二条' },
  ];
  const before = structuredClone(records);
  assert.deepEqual(mergeTraktWatchHistory(records), before);
  assert.deepEqual(records, before);
});

test('strong media IDs relink progress after cloud title deduplication changes the retained internal ID', async () => {
  const { reconcileWatchProgress, mergeWatchImport } = await import('../lib/watch-import.js');
  const old = mappedFixture();
  old.watchCheckins[0].consultationId = 'cloud-title-id';
  old.watchCheckins[0].tmdbId = 10;
  old.consultations[0].id = 'phone-title-id';
  assert.deepEqual(reconcileWatchProgress(old.consultations, old.watchCheckins)[0].seasonProgress, { 1: [1] });
  const corrected = mergeWatchImport(old, mappedFixture({ season: 2, at: 200 }), 200);
  assert.deepEqual(corrected.consultations[0].seasonProgress, { 2: [1] });
  const incompatible = structuredClone(old.watchCheckins);
  incompatible[0].tmdbId = 20;
  assert.deepEqual(reconcileWatchProgress(old.consultations, incompatible)[0].traktSeasonProgress, {});
  const movie = { id: 'phone', tmdbId: 20, tmdbMediaType: 'movie', type: '电影', source: 'Trakt', status: '想看的剧' };
  const movieHistory = { id: 'cloud-record', consultationId: 'cloud', tmdbId: 20, tmdbMediaType: 'movie', mode: 'movie', source: 'Trakt', traktHistory: [{ id: 'movie-event', sourceActive: true }] };
  assert.equal(reconcileWatchProgress([movie], [movieHistory])[0].status, '看过的剧');
});

test('newer movie identity mappings move raw events just as confirmed episode mappings do', async () => {
  const { mergeTraktWatchHistory } = await import('../lib/watch-import.js');
  const old = { id: 'old-movie-group', consultationId: 'old-title', tmdbId: 10, type: '电影', mode: 'movie', source: 'Trakt',
    traktHistory: [{ id: 'movie-event', sourceAccountId: 'account-a', sourceUpdatedAt: 100, mappingUpdatedAt: 100 }] };
  const next = { ...old, id: 'new-movie-group', consultationId: 'new-title', tmdbId: 20,
    traktHistory: [{ ...old.traktHistory[0], sourceUpdatedAt: 200, mappingUpdatedAt: 200 }] };
  for (const records of [[old, next], [next, old]]) {
    const result = mergeTraktWatchHistory(records);
    assert.equal(result.length, 1);
    assert.equal(result[0].consultationId, 'new-title');
    assert.equal(result[0].tmdbId, 20);
    assert.equal(result[0].traktHistory.length, 1);
  }
});

test('manual movie watches keep source archive groups visible until the manual watch is removed', async () => {
  const { mergeTraktWatchHistory, reconcileWatchProgress } = await import('../lib/watch-import.js');
  for (const sourceState of [{ sourceActive: false }, { sourceActive: true, excluded: true, excludedAt: 200 }]) {
    const item = { id: 'movie', tmdbId: 20, tmdbMediaType: 'movie', type: '电影', source: 'Trakt',
      status: '看过的剧', manualWatched: { value: true, updatedAt: 300 } };
    const record = { id: 'movie-history', consultationId: 'movie', tmdbId: 20, tmdbMediaType: 'movie',
      type: '电影', mode: 'movie', source: 'Trakt', manualWatched: true,
      traktHistory: [{ id: 'source-watch', ...sourceState }] };
    const visible = mergeTraktWatchHistory([record]);
    assert.equal(visible.length, 1);
    assert.equal(visible[0].traktHidden, false);
    assert.equal(visible[0].traktHistory.length, 1);
    assert.equal(reconcileWatchProgress([item], visible)[0].status, '看过的剧');
    const deleted = mergeTraktWatchHistory([{ ...visible[0], manualWatched: false }]);
    assert.equal(deleted[0].traktHidden, true);
    assert.equal(deleted[0].traktHistory.length, 1);
    assert.equal(reconcileWatchProgress([{ ...item, manualWatched: { value: false, updatedAt: 400 } }], deleted)[0].status, '想看的剧');
  }
});

test('Ducklog history takes over progress while preserving Trakt ratings, reviews and manual fields', async () => {
  const { mergeWatchImport } = await import('../lib/watch-import.js');
  const existing = mappedFixture({ owner: 'trakt:old', at: 100 });
  const traktRating = { source: 'Trakt', rating: 9, ratedAt: '2026-12-01T12:00:00Z', ids: { tmdb: 10 },
    sourceAccountId: 'trakt:old', sourceActive: true, sourceUpdatedAt: 100 };
  Object.assign(existing.consultations[0], {
    source: 'Trakt', platform: 'Trakt', note: '我的影评', rating: '9', traktRatingApplied: '9',
    traktSourceAccountId: 'trakt:old', sourceAccountUpdatedAt: 100, traktRating,
    traktRatingsByAccount: { 'trakt:old': { rating: traktRating, seasons: {}, episodes: {} } },
  });
  const event = (id, watchedAt) => ({ id, watchedAt, season: 1, episode: 1, episodeTmdbId: 101,
    mappedSeason: 1, mappedEpisode: 1, sourceAccountId: 'ducklog:viewer', sourceActive: true,
    sourceUpdatedAt: 500, mappingUpdatedAt: 500 });
  const incoming = {
    consultations: [{ id: 'trakt-tv-10', tmdbId: 10, tmdbMediaType: 'tv', title: '节目', type: '综艺',
      status: '正在看', source: 'Ducklog', platform: 'Ducklog', seasonProgress: { 1: [1] },
      traktSeasonProgress: { 1: [1] }, seasons: [{ seasonNumber: 1, episodeCount: 2 }],
      seasonEpisodeCounts: { 1: 2 }, watchSourceAccountId: 'ducklog:viewer', watchSourceUpdatedAt: 500, updatedAt: 500 }],
    watchCheckins: [{ id: 'trakt-tv-10-1', consultationId: 'trakt-tv-10', tmdbId: 10, tmdbMediaType: 'tv',
      type: '综艺', mode: 'season', season: '1', episodes: [1], episodeCount: 2, source: 'Ducklog', updatedAt: 500,
      traktHistory: [event('duck-1', '2026-12-01T10:00:00Z'), event('duck-2', '2026-12-02T10:00:00Z')] }],
    sourceSnapshot: { provider: 'ducklog', supportsRatings: false, accountId: 'ducklog:viewer',
      complete: true, stable: true, snapshotAt: 500 },
  };
  const result = mergeWatchImport(existing, incoming, 500, {
    provider: 'ducklog', supportsRatings: false, complete: true,
    sourceAccountId: 'ducklog:viewer', snapshotAt: 500,
  });
  const title = result.consultations[0];
  assert.equal(title.source, 'Ducklog');
  assert.equal(title.platform, 'Ducklog');
  assert.equal(title.watchSourceAccountId, 'ducklog:viewer');
  assert.equal(title.traktSourceAccountId, 'trakt:old');
  assert.equal(title.traktRating.rating, 9);
  assert.equal(title.traktRating.sourceActive, true);
  assert.equal(title.rating, '9');
  assert.equal(title.note, '我的影评');
  const history = result.watchCheckins[0].traktHistory;
  assert.equal(history.length, 3);
  const oldTrakt = history.find(entry => entry.sourceAccountId === 'trakt:old');
  const ducklog = history.filter(entry => entry.sourceAccountId === 'ducklog:viewer');
  assert.equal(oldTrakt.sourceActive, false);
  assert.equal(ducklog.length, 2);
  assert.ok(ducklog.every(entry => entry.sourceActive === true));
  assert.deepEqual(title.seasonProgress, { 1: [1] });
  assert.deepEqual(title.traktSeasonProgress, { 1: [1] });
});

test('complete Trakt history takes back progress and archives Ducklog events', async () => {
  const { mergeWatchImport } = await import('../lib/watch-import.js');
  const ducklog = mappedFixture({ owner: 'ducklog:viewer', at: 200, historyId: 'duck-1' });
  Object.assign(ducklog.consultations[0], { source: 'Ducklog', platform: 'Ducklog' });
  const existing = mergeWatchImport({}, ducklog, 200, {
    provider: 'ducklog', supportsRatings: false, complete: true,
    sourceAccountId: 'ducklog:viewer', snapshotAt: 200,
  });
  const incoming = mappedFixture({ owner: 'trakt:new', at: 300, historyId: 'trakt-2' });
  incoming.sourceSnapshot = { provider: 'trakt', supportsRatings: true, accountId: 'trakt:new',
    complete: true, stable: true, snapshotAt: 300 };
  const result = mergeWatchImport(existing, incoming, 300, {
    provider: 'trakt', supportsRatings: true, complete: true,
    sourceAccountId: 'trakt:new', snapshotAt: 300,
  });
  const title = result.consultations[0];
  assert.equal(title.source, 'Trakt');
  assert.equal(title.platform, 'Trakt');
  assert.equal(title.watchSourceAccountId, 'trakt:new');
  assert.equal(title.watchSourceUpdatedAt, 300);
  assert.deepEqual(title.seasonProgress, { 1: [1] });
  const history = result.watchCheckins[0].traktHistory;
  assert.equal(history.find(entry => entry.id === 'duck-1').sourceActive, false);
  assert.equal(history.find(entry => entry.id === 'trakt-2').sourceActive, true);
});
