const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");
const fflate = require("fflate");

const code = file => fs.readFileSync(path.join(__dirname, "..", file), "utf8").replace(/^import .*;\r?\n/gm, "").replace(/export /g, "");
const clone = value => JSON.parse(JSON.stringify(value));
const reply = (value, status = 200) => Response.json(value, { status });

function harness(items = {}, options = {}) {
  const rows = [];
  const calls = [];
  const queries = [];
  const lists = new Map();
  class Query {
    constructor() { this.operation = "select"; this.filters = []; this.orders = []; }
    select() { return this; }
    eq(key, value) { this.filters.push([key, value]); return this; }
    like(key, value) { this.prefix = [key, value.slice(0, -1)]; return this; }
    order(key, settings) { this.orders.push([key, settings.ascending]); return this; }
    range(start, end) { this.bounds = [start, end]; return this; }
    limit(value) { this.count = value; return this; }
    insert(value) { this.operation = "insert"; this.value = value; return this; }
    update(value) { this.operation = "update"; this.value = value; return this; }
    abortSignal(signal) { this.signal = signal; return this; }
    async then(resolve, reject) {
      try {
        queries.push({ operation: this.operation, filters: clone(this.filters) });
        if (this.signal?.aborted) return resolve({ error: { message: "aborted" } });
        const error = options.storageFailure?.(this);
        if (error) return resolve({ error });
        const matches = rows.filter(row => this.filters.every(([key, value]) => row[key] === value)
          && (!this.prefix || String(row[this.prefix[0]]).startsWith(this.prefix[1])));
        if (this.operation === "insert") {
          if (rows.some(row => row.id === this.value.id)) return resolve({ error: { code: "23505" } });
          rows.push({ created_at: new Date().toISOString(), ...clone(this.value) });
          return resolve({ data: [{ id: this.value.id }] });
        }
        if (this.operation === "update") {
          for (const row of matches) Object.assign(row, clone(this.value));
          return resolve({ data: matches.map(row => ({ id: row.id })) });
        }
        matches.sort((left, right) => {
          for (const [key, ascending] of this.orders) {
            const result = String(left[key]).localeCompare(String(right[key]));
            if (result) return ascending ? result : -result;
          }
          return 0;
        });
        let data = matches;
        if (this.count != null) data = data.slice(0, this.count);
        if (this.bounds) data = data.slice(this.bounds[0], this.bounds[1] + 1);
        return resolve({ data: clone(data) });
      } catch (error) { return reject(error); }
    }
  }
  async function remote(url, settings = {}) {
    const parsed = new URL(url);
    const call = { pathname: parsed.pathname, method: settings.method || "GET", body: settings.body ? JSON.parse(settings.body) : null };
    if (parsed.searchParams.has("page")) call.page = Number(parsed.searchParams.get("page"));
    calls.push(call);
    const custom = await options.remote?.(call, settings);
    if (custom) return custom;
    if (call.pathname === "/3/account") return reply({ id: 432 });
    const listMatch = call.pathname.match(/^\/4\/list\/([^/]+)(\/items)?$/);
    if (listMatch) {
      if (!lists.has(listMatch[1])) lists.set(listMatch[1], new Set());
      const list = lists.get(listMatch[1]);
      if (!listMatch[2]) return reply({ results: [...list].map(key => { const [media_type, id] = key.split(":"); return { id: Number(id), media_type }; }), total_pages: 1 });
      const item = call.body.items[0];
      const key = `${item.media_type}:${item.media_id}`;
      if (call.method === "POST") list.add(key); else list.delete(key);
      return reply({ success: true, results: [{ ...item, success: true }] });
    }
    if (call.method === "GET" && /\/episode\//.test(call.pathname)) return reply({ id: options.episodeId || 101 });
    return reply({ success: true });
  }
  const env = { WORKBENCH_SESSION_SECRET: "s".repeat(32), NEXT_PUBLIC_SUPABASE_URL: "https://database.invalid", SUPABASE_SERVICE_ROLE_KEY: "synthetic",
    TMDB_SESSION_ID: "private-session", TMDB_ACCOUNT_ID: "432", ...options.env };
  const context = vm.createContext({ ...fflate, ...crypto, crypto, Buffer, Response, URL, AbortController, AbortSignal, setTimeout: options.setTimeout || setTimeout, clearTimeout,
    process: { env }, tmdbToken: options.token === undefined ? "private-token" : options.token, fetchTmdb: remote,
    createClient: () => ({ from: table => { assert.equal(table, "workbench_records"); return new Query(); } }),
  });
  for (const file of ["lib/access-auth.js", "lib/watch-sync-codec.js", "lib/sync-server.js", "app/api/sync/route.js", "lib/trakt-tmdb-export.js"]) vm.runInContext(code(file), context);
  const cloudRead = context.GET;
  vm.runInContext(code("app/api/tmdb/trakt-export/route.js"), context);
  function setHead(nextItems) {
    const id = context.watchSyncHeadId("personal-workbench");
    const row = { id, page: "app_state", title: "personal-workbench:__watch_sync_v1", meta: crypto.randomUUID(), note: JSON.stringify({ version: 1, items: {
      consultations: [], watchCheckins: [], "deletedIds:consultations": [], "deletedIds:watchCheckins": [], deletedTmdbWatchlist: [], ...clone(nextItems),
    } }), created_at: new Date().toISOString() };
    const index = rows.findIndex(row => row.id === id);
    if (index < 0) rows.push(row); else rows[index] = row;
  }
  if (!options.noHead) setHead(items);
  const request = (body = {}, owner = "personal-workbench", extraHeaders = {}) => new Request("https://workbench.test/api/tmdb/trakt-export", {
    method: "POST", headers: { Cookie: `workbench_session=${context.createSession(owner)}`, "Content-Type": "application/json", "X-Workbench-Account": owner, ...extraHeaders }, body: JSON.stringify(body),
  });
  return { rows, calls, queries, lists, context, setHead, request, run: (...args) => context.POST(request(...args)),
    receipt: () => { const row = rows.find(row => row.page === "integration_exports"); return row ? JSON.parse(row.note) : null; },
    cloudRead: () => cloudRead(new Request("https://workbench.test/api/sync", { headers: { Cookie: `workbench_session=${context.createSession()}` } })),
  };
}

const sourceRating = (rating = 8, extra = {}) => ({ source: "Trakt", rating, ratedAt: "2026-12-01T12:00:00Z", ids: { tmdb: 10 }, sourceActive: true, sourceAccountId: "u1", sourceUpdatedAt: 100, ...extra });
const movie = (extra = {}) => ({ id: "movie-10", tmdbId: 10, tmdbMediaType: "movie", rating: "1", ratingOverride: "1", status: "想看的剧", traktSourceAccountId: "u1", traktRating: sourceRating(), ...extra });
const event = (id, extra = {}) => ({ id, watchedAt: "2026-12-01T13:00:00Z", sourceActive: true, sourceAccountId: "u1", ...extra });
const history = (events, extra = {}) => ({ id: "history", consultationId: "movie-10", tmdbId: 10, tmdbMediaType: "movie", traktHistory: events, ...extra });
const series = (extra = {}) => ({ id: "show-20", tmdbId: 20, tmdbMediaType: "tv", traktSourceAccountId: "u1", seasons: [{ seasonNumber: 1, episodeCount: 2 }], seasonEpisodeNumbers: { 1: [1, 2] }, ...extra });

test("export writes only persisted active Trakt rating, ignoring caller arrays and APP display overrides", async () => {
  const api = harness({ consultations: [movie()] });
  const response = await api.run({ items: { consultations: [movie({ traktRating: sourceRating(2) })] }, rating: 2 });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.exported, 1);
  assert.equal(result.ok, true);
  assert.deepEqual(api.calls.map(call => [call.pathname, call.body]), [["/3/movie/10/rating", { value: 8 }]]);
  assert.equal(Object.keys(api.receipt().receipts).length, 1);
  assert.equal(api.receipt().lease, null);
  const repeat = await (await api.run()).json();
  assert.equal(repeat.exported, 0);
  assert.equal(repeat.unchanged, 1);
  assert.equal(api.calls.length, 1);
});

test("inactive ratings, other accounts and manual ratings never create remote operations", async () => {
  const api = harness({ consultations: [movie({ traktRating: sourceRating(8, { sourceActive: false }) }), movie({ id: "manual", tmdbId: 11, traktRating: null, rating: "9" }), movie({ id: "other", tmdbId: 12, traktRating: sourceRating(7, { ids: { tmdb: 12 }, sourceAccountId: "other-user" }) })] });
  const result = await (await api.run()).json();
  assert.equal(result.ok, true);
  assert.equal(result.empty, true);
  assert.equal(api.calls.length, 0);
});

test("selected source archive exports the real episode rating when a manual legacy direct value occupies its key", async () => {
  const raw = sourceRating(7, { ids: { tmdb: 101 }, mappedSeason: 1, mappedEpisode: 1 });
  const api = harness({ consultations: [series({ traktEpisodeRatings: { 101: { rating: 9 } }, traktRatingsByAccount: {
    u1: { rating: null, seasons: {}, episodes: { 101: raw } },
    other: { episodes: { 101: { ...raw, rating: 3, sourceAccountId: "other" } } },
  } })] });
  const result = await (await api.run()).json();
  assert.equal(result.exported, 1);
  assert.equal(api.calls.find(call => call.method === "POST").body.value, 7);
  const manual = harness({ consultations: [series({ traktEpisodeRatings: { 101: { rating: 9 } } })] });
  assert.equal((await (await manual.run()).json()).exported, 0);
  assert.equal(manual.calls.length, 0);
});

test("newer inactive source events win over older duplicates while local visibility does not revoke source", async () => {
  const newer = event(1, { sourceActive: false, sourceUpdatedAt: 200 });
  const older = event(1, { sourceActive: true, sourceUpdatedAt: 100 });
  const revoked = harness({ consultations: [movie({ traktRating: null })], watchCheckins: [history([newer]), history([older], { id: "stale-copy" })] });
  assert.equal((await (await revoked.run()).json()).exported, 0);
  assert.equal(revoked.calls.length, 0);
  const hidden = harness({ consultations: [movie({ traktRating: null, traktHidden: true, watchVisibility: { hidden: true, updatedAt: 500 } })], watchCheckins: [history([event(1, { excluded: true })], { traktHidden: true })] });
  assert.equal((await (await hidden.run()).json()).exported, 2);
});

test("source movie history completes without adding watchlist and local exclusions do not change source authority", async () => {
  const api = harness({ consultations: [movie({ traktRating: null })], watchCheckins: [history([event(1, { excluded: true })])], "deletedIds:watchCheckins": ["history"] });
  const result = await (await api.run()).json();
  assert.equal(result.ok, true);
  assert.equal(result.exported, 2);
  assert.deepEqual(api.calls.find(call => call.pathname.endsWith("/watchlist")).body, { media_type: "movie", media_id: 10, watchlist: false });
  assert.ok(api.lists.get("8692633").has("movie:10"));
  assert.ok(!api.calls.some(call => call.body?.watchlist === true));
  assert.ok(!api.calls.some(call => call.pathname.includes("8692632")));
});

test("partial source series goes only to watching; manual completion and manual progress are ignored", async () => {
  const api = harness({ consultations: [series({ status: "看过的剧", seasonProgress: { 1: [1, 2] } })], watchCheckins: [history([event(1, { episodeTmdbId: 101, mappedSeason: 1, mappedEpisode: 1 })], { consultationId: "show-20", tmdbId: 20, tmdbMediaType: "tv" })] });
  const result = await (await api.run()).json();
  assert.equal(result.exported, 1);
  assert.ok(api.lists.get("8692632").has("tv:20"));
  assert.ok(!api.calls.some(call => call.pathname.endsWith("/watchlist") || call.pathname.includes("8692633")));
});

test("only full precisely mapped source coverage completes a series and removes an integration-owned watching membership", async () => {
  const first = event(1, { episodeTmdbId: 101, mappedSeason: 1, mappedEpisode: 1 });
  const second = event(2, { episodeTmdbId: 102, mappedSeason: 1, mappedEpisode: 2 });
  const items = { consultations: [series()], watchCheckins: [history([first], { consultationId: "show-20", tmdbId: 20, tmdbMediaType: "tv" })] };
  const api = harness(items);
  assert.equal((await (await api.run()).json()).exported, 1);
  assert.equal(api.receipt().receipts["list:8692632:tv:20"].owned, true);
  api.setHead({ ...items, watchCheckins: [history([first, second], { consultationId: "show-20", tmdbId: 20, tmdbMediaType: "tv" })] });
  const complete = await (await api.run()).json();
  assert.equal(complete.exported, 3);
  assert.ok(api.lists.get("8692633").has("tv:20"));
  assert.ok(!api.lists.get("8692632").has("tv:20"));
});

test("a preexisting user watching membership is never claimed or removed by completion", async () => {
  const first = event(1, { episodeTmdbId: 101, mappedSeason: 1, mappedEpisode: 1 });
  const items = { consultations: [series()], watchCheckins: [history([first], { consultationId: "show-20", tmdbId: 20, tmdbMediaType: "tv" })] };
  const api = harness(items);
  api.lists.set("8692632", new Set(["tv:20"]));
  assert.equal((await (await api.run()).json()).exported, 1);
  assert.equal(api.receipt().receipts["list:8692632:tv:20"].owned, false);
  api.setHead({ ...items, watchCheckins: [history([first, event(2, { episodeTmdbId: 102, mappedSeason: 1, mappedEpisode: 2 })], { consultationId: "show-20", tmdbId: 20, tmdbMediaType: "tv" })] });
  assert.equal((await (await api.run()).json()).exported, 2);
  assert.ok(api.lists.get("8692632").has("tv:20"));
});

test("one verified list scan serves the batch and keeps preexisting shows user-owned", async () => {
  const ids = [20, 21, 22];
  const items = {
    consultations: ids.map(id => series({ id: "show-" + id, tmdbId: id })),
    watchCheckins: ids.map(id => history([event(id)], { consultationId: "show-" + id, tmdbId: id, tmdbMediaType: "tv" })),
  };
  const api = harness(items, { remote: call => {
    if (call.method === "GET") return reply({ page: call.page, total_pages: 2, total_results: 2,
      results: [call.page === 1 ? { id: 20, media_type: "movie" } : { id: 21, media_type: "tv" }] });
  } });
  const result = await (await api.run()).json();
  assert.equal(result.exported, 3);
  assert.deepEqual(api.calls.filter(call => call.method === "GET").map(call => call.page), [1, 2]);
  assert.deepEqual(api.calls.filter(call => call.method === "POST").map(call => call.body.items[0].media_id), [20, 22]);
  assert.equal(api.receipt().receipts["list:8692632:tv:21"].owned, false);
});

test("an incomplete TMDB list scan cannot prove absence or create an ownership receipt", async () => {
  const items = { consultations: [series()], watchCheckins: [history([event(1)], { consultationId: "show-20", tmdbId: 20, tmdbMediaType: "tv" })] };
  for (const badPage of [
    { page: 2, total_pages: 1, results: [] },
    { page: 1, total_pages: 1, total_results: 2, results: [] },
    { page: 1, total_pages: 0, results: [{ id: 19, media_type: "tv" }] },
    { page: 1, total_pages: 1, total_results: 1, results: [{ id: 19, media_type: "tv" }, { id: 19, media_type: "tv" }] },
    { page: 1, total_pages: 1, results: [{ id: 20 }] },
  ]) {
    const api = harness(items, { remote: call => call.method === "GET" ? reply(badPage) : null });
    const result = await (await api.run()).json();
    assert.equal(result.exported, 0);
    assert.equal(result.errors[0].code, "tmdb_list_unconfirmed");
    assert.ok(api.calls.every(call => call.method === "GET"));
    assert.deepEqual(api.receipt().receipts, {});
  }
});

test("an ambiguous list write rechecks fresh membership before saving an unowned receipt", async () => {
  let present = false;
  const items = { consultations: [series()], watchCheckins: [history([event(1)], { consultationId: "show-20", tmdbId: 20, tmdbMediaType: "tv" })] };
  const api = harness(items, { remote: call => {
    if (call.method === "GET") return reply({ total_pages: 1, results: present ? [{ id: 20, media_type: "tv" }] : [] });
    present = true;
    return reply({ success: true, results: [] });
  } });
  const result = await (await api.run()).json();
  assert.equal(result.exported, 1);
  assert.deepEqual(api.calls.map(call => call.method), ["GET", "POST", "GET"]);
  assert.equal(api.receipt().receipts["list:8692632:tv:20"].owned, false);
});

test("season ratings are reported unsupported and an episode rating verifies the exact TMDB episode first", async () => {
  const api = harness({ consultations: [series({ traktSeasonRatings: { 90: sourceRating(7, { ids: { tmdb: 90 }, mappedSeason: 1 }) }, traktEpisodeRatings: {
    101: sourceRating(9, { ids: { tmdb: 101 }, mappedSeason: 1, mappedEpisode: 1 }),
    unresolved: sourceRating(6, { ids: { trakt: 999 } }),
  } })] });
  const result = await (await api.run()).json();
  assert.equal(result.exported, 1);
  assert.equal(result.skippedUnsupported, 2);
  assert.deepEqual(api.calls.map(call => [call.method, call.pathname]), [["GET", "/3/tv/20/season/1/episode/1"], ["POST", "/3/tv/20/season/1/episode/1/rating"]]);
  const mismatch = harness({ consultations: [series({ traktEpisodeRatings: { 101: sourceRating(9, { ids: { tmdb: 101 }, mappedSeason: 1, mappedEpisode: 1 }) } })] }, { episodeId: 666 });
  const failed = await (await mismatch.run()).json();
  assert.equal(failed.failed, 1);
  assert.equal(failed.errors[0].code, "episode_mapping_changed");
  assert.equal(mismatch.calls.length, 1);
  assert.deepEqual(mismatch.receipt().receipts, {});
});

test("individual remote failure persists a failure fingerprint and successful retry clears only that failure", async () => {
  let fail = true;
  const api = harness({ consultations: [movie()] }, { remote: call => fail && call.pathname.endsWith("/rating") ? reply({ success: false, status_message: "private session token" }, 401) : null });
  const failed = await (await api.run()).json();
  assert.equal(failed.ok, false);
  assert.equal(failed.failed, 1);
  assert.ok(!JSON.stringify(failed).includes("private session token"));
  assert.deepEqual(api.receipt().receipts, {});
  assert.match(api.receipt().failures["rating:movie:10"].fingerprint, /^[0-9a-f]{64}$/);
  fail = false;
  const retry = await (await api.run()).json();
  assert.equal(retry.exported, 1);
  assert.deepEqual(api.receipt().failures, {});
  assert.ok(api.receipt().receipts["rating:movie:10"]);
});

test("unconfirmed per-item list responses are verified before any receipt is recorded", async () => {
  const api = harness({ consultations: [movie({ traktRating: null })], watchCheckins: [history([event(1)])] }, { remote: call => call.pathname.endsWith("/items") ? reply({ success: true, results: [{ media_id: 10, media_type: "movie", success: false }] }) : null });
  const result = await (await api.run()).json();
  assert.equal(result.exported, 1);
  assert.equal(result.failed, 1);
  assert.ok(api.receipt().receipts["watchlist:movie:10"]);
  assert.ok(!api.receipt().receipts["list:8692633:movie:10"]);
  assert.ok(api.receipt().failures["list:8692633:movie:10"]);
});

test("concurrent export calls compete on the database lease and only one writes remotely", async () => {
  let release;
  let reached;
  const started = new Promise(resolve => { reached = resolve; });
  const blocked = new Promise(resolve => { release = resolve; });
  const api = harness({ consultations: [movie()] }, { remote: async call => { if (call.pathname.endsWith("/rating")) { reached(); await blocked; } } });
  const first = api.run();
  await started;
  const competing = await api.run();
  assert.equal(competing.status, 409);
  const busy = (await competing.json()).errors[0];
  assert.equal(busy.code, "export_busy");
  assert.ok(busy.retryAfter >= 1 && busy.retryAfter <= 60);
  release();
  assert.equal((await (await first).json()).exported, 1);
  assert.equal(api.calls.length, 1);
  const mutations = api.queries.filter(query => query.operation === "update");
  assert.ok(mutations.every(query => query.filters.some(([key]) => key === "meta")));
  assert.ok(mutations.every(query => query.filters.every(([key, value]) => key !== "note" && String(value).length < 100)));
});

test("a source head revision change stops the remaining old operations and the next run uses the new rating", async () => {
  let changed = false;
  let api;
  const first = { consultations: [movie()], watchCheckins: [history([event(1)])] };
  api = harness(first, { remote: call => {
    if (!changed && call.pathname.endsWith("/rating")) { changed = true; api.setHead({ ...first, consultations: [movie({ traktRating: sourceRating(6, { ratedAt: "2026-12-02T00:00:00Z" }) })] }); }
  } });
  const stopped = await (await api.run()).json();
  assert.equal(stopped.exported, 1);
  assert.equal(stopped.pending, 2);
  assert.equal(stopped.errors[0].code, "source_changed");
  assert.equal(api.calls.length, 1);
  const retry = await (await api.run()).json();
  assert.equal(retry.exported, 3);
  assert.deepEqual(api.calls.filter(call => call.pathname.endsWith("/rating")).map(call => call.body.value), [8, 6]);
});

test("bounded batches leave pending work retryable instead of reporting all operations successful", async () => {
  const api = harness({ consultations: Array.from({ length: 21 }, (_, index) => movie({ id: `movie-${index + 1}`, tmdbId: index + 1, traktRating: sourceRating(8, { ids: { tmdb: index + 1 } }) })) });
  const first = await (await api.run()).json();
  assert.equal(first.ok, false);
  assert.equal(first.exported, 20);
  assert.equal(first.pending, 1);
  const next = await (await api.run()).json();
  assert.equal(next.ok, true);
  assert.equal(next.exported, 1);
  assert.equal(next.unchanged, 20);
});

test("a late batch defers the next write and resumes from the last confirmed receipt", async () => {
  const start = Date.now();
  let now = start;
  const api = harness({ consultations: [movie()], watchCheckins: [history([event(1)])] }, {
    storageFailure: query => {
      if (query.operation === "update" && query.value.note.includes('"succeededAt"')) now = start + 17000;
    },
  });
  api.context.Date = class extends Date { static now() { return now; } };
  const first = await (await api.run()).json();
  assert.equal(first.exported, 1);
  assert.equal(first.pending, 2);
  assert.equal(first.failed, 0);
  assert.deepEqual(first.errors, []);
  assert.equal(api.receipt().lease, null);
  assert.deepEqual(api.calls.map(call => call.pathname), ["/3/movie/10/rating"]);
  const next = await (await api.run()).json();
  assert.equal(next.ok, true);
  assert.equal(next.exported, 2);
  assert.equal(next.unchanged, 1);
  assert.equal(api.calls.filter(call => call.pathname.endsWith("/rating")).length, 1);
});

test("slow list and episode lookups cannot start a write without time for its receipt", async () => {
  const episode = sourceRating(9, { ids: { tmdb: 101 }, mappedSeason: 1, mappedEpisode: 1 });
  for (const items of [
    { consultations: [series()], watchCheckins: [history([event(1)], { consultationId: "show-20", tmdbId: 20, tmdbMediaType: "tv" })] },
    { consultations: [series({ traktEpisodeRatings: { 101: episode } })] },
  ]) {
    let now = Date.now();
    const api = harness(items, {
      storageFailure: query => { if (query.operation === "insert") now += 12000; },
      remote: call => { if (call.method === "GET") now += 3500; },
    });
    api.context.Date = class extends Date { static now() { return now; } };
    const first = await (await api.run()).json();
    assert.deepEqual(api.calls.map(call => call.method), ["GET"]);
    assert.equal(first.ok, false);
    assert.equal(first.pending, 1);
    assert.equal(first.failed, 0);
    assert.deepEqual(first.errors, []);
    assert.deepEqual(api.receipt().receipts, {});
    const next = await (await api.run()).json();
    assert.equal(next.ok, true);
    assert.equal(next.exported, 1);
    assert.deepEqual(api.calls.map(call => call.method), ["GET", "GET", "POST"]);
  }
});

test("the total deadline aborts an in-flight request, releases the lease and does not create a receipt", async () => {
  const api = harness({ consultations: [movie(), movie({ id: "movie-11", tmdbId: 11, traktRating: sourceRating(6, { ids: { tmdb: 11 } }) })] }, {
    setTimeout: (callback, ms) => setTimeout(callback, ms === 20000 ? 15 : ms),
    remote: (call, settings) => new Promise((resolve, reject) => settings.signal.addEventListener("abort", () => reject(new DOMException("secret timeout URL", "AbortError")), { once: true })),
  });
  const started = Date.now();
  const result = await (await api.run()).json();
  assert.ok(Date.now() - started < 1000);
  assert.equal(result.ok, false);
  assert.equal(result.failed, 1);
  assert.equal(result.pending, 1);
  assert.equal(result.errors[0].code, "export_timeout");
  assert.deepEqual(api.receipt().receipts, {});
  assert.equal(api.receipt().lease, null);
  assert.ok(!JSON.stringify(result).includes("secret timeout URL"));
});

test("failed receipt persistence never reports a confirmed export or mutates the source", async () => {
  let fail = true;
  const api = harness({ consultations: [movie()] }, { storageFailure: query => fail && query.operation === "update" && query.value.note?.includes('"succeededAt"') ? { message: "private schema secret" } : null });
  const before = clone(api.rows[0]);
  const failed = await (await api.run()).json();
  assert.equal(failed.exported, 0);
  assert.equal(failed.failed, 1);
  assert.deepEqual(api.rows[0], before);
  assert.deepEqual(api.receipt().receipts, {});
  assert.ok(!JSON.stringify(failed).includes("private schema secret"));
  fail = false;
  assert.equal((await (await api.run()).json()).exported, 1);
});

test("empty and unconfigured results are clear and integration receipts never appear in ordinary cloud items", async () => {
  const empty = harness({}, { noHead: true });
  const none = await (await empty.run()).json();
  assert.equal(none.empty, true);
  assert.equal(empty.calls.length, 0);
  const unconfigured = harness({ consultations: [movie()] }, { token: "" });
  const skipped = await (await unconfigured.run()).json();
  assert.equal(skipped.errors[0].code, "tmdb_unconfigured");
  assert.equal(unconfigured.rows.length, 1);
  assert.equal(unconfigured.calls.length, 0);
  const api = harness({ consultations: [movie()] });
  await api.run();
  const cloud = await (await api.cloudRead()).json();
  assert.ok(!JSON.stringify(cloud).includes("receipts"));
  assert.ok(!JSON.stringify(cloud).includes("private-token"));
  assert.equal(Object.keys(cloud.items).length, 5);
});

test("same-origin signed primary authentication is enforced before all export storage or remote calls", async () => {
  const api = harness({ consultations: [movie()] });
  assert.equal((await api.run({}, "test-workbench")).status, 403);
  assert.equal((await api.run({}, "personal-workbench", { Origin: "https://other.test" })).status, 403);
  assert.equal((await api.context.POST(new Request("https://workbench.test/api/tmdb/trakt-export", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }))).status, 401);
  assert.equal((await api.run({ private: "x".repeat(5000) })).status, 413);
  assert.equal(api.queries.length, 0);
  assert.equal(api.calls.length, 0);
});

test("Ducklog history drives TMDB lists while the archived Trakt rating still exports", async () => {
  const ducklogEvent = event("duck-1", {
    episodeTmdbId: 101, mappedSeason: 1, mappedEpisode: 1,
    sourceAccountId: "ducklog:viewer", sourceUpdatedAt: 200,
  });
  const oldTraktEvent = event("trakt-2", {
    episodeTmdbId: 102, mappedSeason: 1, mappedEpisode: 2,
    sourceAccountId: "u1", sourceUpdatedAt: 100,
  });
  const api = harness({
    consultations: [series({
      traktRating: sourceRating(8, { ids: { tmdb: 20 } }),
      watchSourceAccountId: "ducklog:viewer", watchSourceUpdatedAt: 200,
    })],
    watchCheckins: [history([ducklogEvent, oldTraktEvent], {
      consultationId: "show-20", tmdbId: 20, tmdbMediaType: "tv",
    })],
  });
  const result = await (await api.run()).json();
  assert.equal(result.ok, true);
  assert.equal(result.exported, 2);
  assert.equal(api.calls.find(call => call.pathname.endsWith("/rating")).body.value, 8);
  assert.ok(api.lists.get("8692632").has("tv:20"));
  assert.ok(!api.lists.get("8692633")?.has("tv:20"));
  assert.equal(api.calls.some(call => call.pathname.includes("8692633")), false);
});
