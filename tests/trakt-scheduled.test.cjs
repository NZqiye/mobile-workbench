const test = require("node:test");
const assert = require("node:assert/strict");

test("scheduled Trakt sync merges source records without dropping cloud tombstones", async () => {
  const { buildScheduledWatchState } = await import("../lib/trakt-scheduled.js");
  const current = {
    consultations: [{ id: "phone-show", tmdbId: 10, tmdbMediaType: "tv", title: "节目" }],
    watchCheckins: [],
    "deletedIds:consultations": ["old-show"],
    "deletedIds:watchCheckins": ["old-checkin"],
    deletedTmdbWatchlist: [{ tmdbId: 99, mediaType: "movie" }],
  };
  const incoming = {
    consultations: [{ id: "trakt-show", tmdbId: 10, tmdbMediaType: "tv", title: "节目", status: "正在看" }],
    watchCheckins: [{
      id: "trakt-event",
      consultationId: "trakt-show",
      tmdbId: 10,
      tmdbMediaType: "tv",
      title: "节目",
      type: "电视剧",
      mode: "season",
      season: "1",
      episodes: [1],
      traktHistory: [{ id: "1", watchedAt: "2026-12-06T00:00:00.000Z", mappedSeason: 1, mappedEpisode: 1 }],
    }],
  };

  const result = buildScheduledWatchState(current, incoming, {}, 123);
  assert.equal(result.items.consultations[0].id, "phone-show");
  assert.equal(result.items.watchCheckins.length, 1);
  assert.deepEqual(result.items["deletedIds:consultations"], current["deletedIds:consultations"]);
  assert.deepEqual(result.items["deletedIds:watchCheckins"], current["deletedIds:watchCheckins"]);
  assert.deepEqual(result.items.deletedTmdbWatchlist, current.deletedTmdbWatchlist);
});
