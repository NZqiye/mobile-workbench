const test = require("node:test");
const assert = require("node:assert/strict");

test("recent watched media deduplicates check-ins and includes legacy watch dates", async () => {
  const { recentWatchedMedia } = await import("../lib/recent-watch-media.js");
  const records = recentWatchedMedia([
    { consultationId: "show", date: "2026-11-26", title: "旧标题", episode: "1" },
    { consultationId: "show", date: "2026-11-27", title: "旧标题", episode: "2" },
    { consultationId: "movie", date: "2026-11-25", title: "旧电影名" },
  ], [
    { id: "show", tmdbId: 42, tmdbMediaType: "tv", titleZh: "最新剧名", type: "电视剧", status: "正在看", watchedDate: "2026-11-20" },
    { id: "movie", tmdbId: 84, tmdbMediaType: "movie", titleZh: "电影名称", type: "电影", status: "看过的剧" },
    { id: "legacy", title: "历史电影", type: "电影", status: "看过的剧", watchedDate: "2026-11-24" },
    { id: "wishlist", title: "未看影片", type: "电影", status: "想看的剧", watchedDate: "2026-11-28" },
  ], "2026-11-28");

  assert.deepEqual(records.map(({ title, type, date }) => ({ title, type, date })), [
    { title: "最新剧名", type: "电视剧", date: "2026-11-27" },
    { title: "电影名称", type: "电影", date: "2026-11-25" },
    { title: "历史电影", type: "电影", date: "2026-11-24" },
  ]);
});

test("recent watched media ignores invalid and future dates and includes every recent title", async () => {
  const { recentWatchedMedia } = await import("../lib/recent-watch-media.js");
  const records = recentWatchedMedia([
    { id: "invalid", title: "无效日期", date: "2026-02-30" },
    { id: "future", title: "未来记录", date: "2026-11-29" },
    ...["甲", "乙", "丙", "丁"].map((title, index) => ({ id: title, title, type: "电视剧", date: `2026-11-${String(28 - index).padStart(2, "0")}` })),
  ], [], "2026-11-28");

  assert.deepEqual(records.map(({ title }) => title), ["甲", "乙", "丙", "丁"]);
});

test("recent Trakt progress uses the remapped check-in season and episode instead of stale title fields", async () => {
  const { recentWatchedMedia } = await import("../lib/recent-watch-media.js");
  const [record] = recentWatchedMedia([{
    consultationId: "show", date: "2026-12-11", mode: "season", season: "2", episodes: [62],
    traktHistory: [{ id: "event", watchedAt: "2026-12-11T12:00:00Z", mappedSeason: 2, mappedEpisode: 62 }],
  }], [{
    id: "show", title: "示例剧", titleZh: "示例剧", type: "电视剧", tmdbId: 42, tmdbMediaType: "tv",
    status: "正在看", season: "1", currentSeason: "1", currentEpisode: "8", watchedDate: "2026-12-05",
  }], "2026-12-12");

  assert.equal(record.title, "示例剧");
  assert.equal(record.season, "2");
  assert.equal(record.episode, "62");
  assert.equal(record.status, "正在看");
});

test("recent unmapped Trakt records do not display a guessed episode from stale title progress", async () => {
  const { recentWatchedMedia } = await import("../lib/recent-watch-media.js");
  const [record] = recentWatchedMedia([{
    consultationId: "show", date: "2026-12-11", mode: "trakt-unmapped", season: "", episodes: [],
    traktHistory: [{ id: "event", watchedAt: "2026-12-11T12:00:00Z", season: 2, episode: 3 }],
  }], [{
    id: "show", title: "示例剧", type: "电视剧", tmdbId: 42, tmdbMediaType: "tv",
    status: "正在看", currentSeason: "1", currentEpisode: "8",
  }], "2026-12-12");

  assert.equal(record.mode, "trakt-unmapped");
  assert.equal(record.season, "");
  assert.equal(record.episode, "");
});

test("recent Trakt progress ignores excluded and inactive history events", async () => {
  const { recentWatchedMedia } = await import("../lib/recent-watch-media.js");
  const [record] = recentWatchedMedia([{
    consultationId: "show", date: "2026-12-11", mode: "season", season: "2", episodes: [],
    traktHistory: [
      { id: "active", watchedAt: "2026-12-10T12:00:00Z", mappedSeason: 2, mappedEpisode: 8 },
      { id: "excluded", watchedAt: "2026-12-11T12:00:00Z", mappedSeason: 2, mappedEpisode: 99, excluded: true },
      { id: "inactive", watchedAt: "2026-12-12T12:00:00Z", mappedSeason: 2, mappedEpisode: 100, sourceActive: false },
    ],
  }], [{ id: "show", title: "示例剧", type: "电视剧", status: "正在看" }], "2026-12-12");

  assert.equal(record.episode, "8");
  assert.equal(record.date, "2026-12-10");
  assert.equal(record.time, "20:00:00");
});

test("Ducklog incremental watches outrank stale title progress and edit timestamps after a cloud merge", async () => {
  const { convertTraktImport } = await import("../lib/trakt-import.js");
  const { mergeWatchImport, mergeTraktWatchHistory } = await import("../lib/watch-import.js");
  const { recentWatchedMedia } = await import("../lib/recent-watch-media.js");
  const incoming = convertTraktImport({
    provider: "ducklog", sourceAccountId: "ducklog:demo",
    history: [{ id: 15, watched_at: "2026-12-26T11:15:00Z", type: "episode",
      show: { title: "测试剧", ids: { tmdb: 42 } }, episode: { season: 1, number: 15, ids: { tmdb: 115 } } }],
    seasons: { "42:1": { episodes: [{ id: 115, seasonNumber: 1, episodeNumber: 15 }] } },
  });
  const old = { id: "show", title: "测试剧", tmdbId: 42, tmdbMediaType: "tv", currentEpisode: "2",
    watchedDate: "2026-12-23", time: "12/26 21:35", status: "正在看" };
  const merged = mergeWatchImport({ consultations: [old] }, incoming);
  const records = mergeTraktWatchHistory(merged.watchCheckins.map(item => ({ ...item, date: "2026-12-23", time: "23:22:00" })));
  const [record] = recentWatchedMedia(records, merged.consultations, "2026-12-26");
  assert.deepEqual([record.date, record.time, record.season, record.episode], ["2026-12-26", "19:15:00", "1", "15"]);
});

test("same-day title edits never replace a midnight rewatch and manual times sort as clocks", async () => {
  const { recentWatchedMedia } = await import("../lib/recent-watch-media.js");
  const checkins = [
    { consultationId: "series", date: "2026-12-26", time: "00:00:00", mode: "season", season: "1", traktHistory: [
      { watchedAt: "2026-12-25T16:00:00Z", mappedSeason: 1, mappedEpisode: 6 },
      { watchedAt: "2026-12-25T23:50:00+08:00", mappedSeason: 1, mappedEpisode: 9 },
    ] },
    { id: "manual", title: "手动打卡", date: "2026-12-26", time: "12/26 08:09", episode: "3" },
  ];
  const titles = [{ id: "series", title: "重看", watchedDate: "2026-12-26", time: "12/26 21:20", currentEpisode: "3" }];
  const before = structuredClone({ checkins, titles });
  const records = recentWatchedMedia(checkins, titles, "2026-12-26");
  assert.deepEqual(records.map(row => [row.title, row.time, row.episode]), [["手动打卡", "08:09", "3"], ["重看", "00:00:00", "6"]]);
  assert.deepEqual({ checkins, titles }, before);
});

test("legacy episode groups and later manual check-ins retain their own date and progress", async () => {
  const { recentWatchedMedia } = await import("../lib/recent-watch-media.js");
  const titles = [{ id: "show", tmdbId: 42, title: "旧剧", watchedDate: "2026-12-26", currentEpisode: "1" }];
  const checkin = { consultationId: "show", tmdbId: "", date: "2026-12-26", time: "12/26 19:30", mode: "season", season: "1",
    traktHistory: [{ mappedEpisode: 4 }, { mappedEpisode: 9, sourceActive: false }] };
  const records = recentWatchedMedia([checkin], titles, "2026-12-26");
  assert.deepEqual(records.map(row => [row.time, row.episode]), [["19:30", "4"]]);
  const mixed = { ...checkin, manualEpisodes: [5], traktHistory: [{ watchedAt: "2026-12-26T11:00:00Z", mappedEpisode: 4 }] };
  assert.equal(recentWatchedMedia([mixed], titles, "2026-12-26")[0].episode, "5");
});

test("archived or excluded watches cannot put an expired title back in the recent list", async () => {
  const { recentWatchedMedia } = await import("../lib/recent-watch-media.js");
  const titles = [{ id: "show", title: "旧剧", status: "正在看", watchedDate: "2026-12-26" }];
  const checkins = [{ consultationId: "show", date: "2026-12-26", mode: "season", season: "1", traktHistory: [
    { watchedAt: "2026-12-19T15:59:59Z", mappedEpisode: 1 },
    { watchedAt: "2026-12-26T06:00:00Z", mappedEpisode: 2, sourceActive: false },
    { watchedAt: "2026-12-26T07:00:00Z", mappedEpisode: 3, excluded: true },
  ] }];
  assert.deepEqual(recentWatchedMedia(checkins, titles, "2026-12-26"), []);
});

for (const [today, firstDay, previousDay, nextDay] of [
  ["2026-12-06", "2026-11-30", "2026-11-29", "2026-12-07"],
  ["2027-01-03", "2026-12-28", "2026-12-27", "2027-01-04"],
  ["2028-03-01", "2028-02-24", "2028-02-23", "2028-03-02"],
]) {
  test(`recent watched media includes exactly seven calendar days ending ${today}`, async () => {
    const { recentWatchedMedia } = await import("../lib/recent-watch-media.js");
    const records = recentWatchedMedia([
      { id: "old", title: "八天前", date: previousDay },
      { id: "first", title: "第七天", date: firstDay },
      { id: "today", title: "今天", date: today },
      { id: "future", title: "明天", date: nextDay },
    ], [], today);

    assert.deepEqual(records.map(({ title }) => title), ["今天", "第七天"]);
  });
}

test("finished titles expire from recent results and reappear on rewatch without changing history", async () => {
  const { recentWatchedMedia } = await import("../lib/recent-watch-media.js");
  const consultations = [{ id: "movie", title: "已看电影", type: "电影", status: "看过的剧", watchedDate: "2026-12-01" }];
  const checkins = [{ consultationId: "movie", title: "已看电影", date: "2026-12-01", mode: "movie" }];
  const original = structuredClone({ consultations, checkins });

  assert.equal(recentWatchedMedia(checkins, consultations, "2026-12-07")[0].status, "看过的剧");
  assert.deepEqual(recentWatchedMedia(checkins, consultations, "2026-12-08"), []);
  const rewatched = recentWatchedMedia([
    ...checkins,
    { consultationId: "movie", title: "已看电影", date: "2026-12-08", time: "21:30" },
  ], consultations, "2026-12-08");
  assert.equal(rewatched.length, 1);
  assert.equal(rewatched[0].date, "2026-12-08");
  assert.deepEqual({ consultations, checkins }, original);
});
