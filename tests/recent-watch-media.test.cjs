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

test("recent watched media ignores invalid and future dates and limits results to three", async () => {
  const { recentWatchedMedia } = await import("../lib/recent-watch-media.js");
  const records = recentWatchedMedia([
    { id: "invalid", title: "无效日期", date: "2026-02-30" },
    { id: "future", title: "未来记录", date: "2026-11-29" },
    ...["甲", "乙", "丙", "丁"].map((title, index) => ({ id: title, title, type: "电视剧", date: `2026-11-${String(28 - index).padStart(2, "0")}` })),
  ], [], "2026-11-28");

  assert.deepEqual(records.map(({ title }) => title), ["甲", "乙", "丙"]);
});
