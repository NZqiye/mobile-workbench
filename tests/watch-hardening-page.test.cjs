const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { createWatchPageHarness, functionSource, installLocalWatchActions, visibleWatchState } = require("./helpers/watch-page-harness.cjs");
const tick = () => new Promise(resolve => setImmediate(resolve));
const plain = value => JSON.parse(JSON.stringify(value));
const snapshot = timestamp => ({ complete: true, stable: true, accountId: "trakt:account-1", snapshotAt: new Date(timestamp).toISOString() });
const movie = { id: "movie", title: "测试电影", type: "电影", tmdbId: 20, tmdbMediaType: "movie", status: "想看的剧", updatedAt: 1 };

test("TMDB metadata refresh keeps a handwritten review in its original field", () => {
  const { context } = createWatchPageHarness();
  const original = { ...movie, review: "我的影评和推荐理由", reviewUpdatedAt: 10, rating: "9" };
  const refreshed = context.mergeTmdbFields(original, { tmdbId: 20, title: "最新片名", review: "TMDB剧情简介", tmdbRating: "7.2" });
  assert.equal(refreshed.review, original.review);
  assert.equal(refreshed.reviewUpdatedAt, 10);
  assert.equal(refreshed.rating, "9");
  assert.equal(refreshed.summary, "TMDB剧情简介");
  assert.equal(refreshed.tmdbRating, "7.2");
});

test("same-title movies with different authoritative IDs remain separate through local and cloud merge", () => {
  const first = { ...movie, id: "first", tmdbId: 20 };
  const second = { ...movie, id: "second", tmdbId: 21 };
  const third = { ...movie, id: "third", tmdbId: 22 };
  const { context } = createWatchPageHarness({ consultations: [first, second], watchCheckins: [] });
  const result = context.mergedWatchState({ consultations: [third, first], watchCheckins: [] });
  assert.deepEqual(plain(result.consultations.map(item => item.tmdbId)).sort(), [20, 21, 22]);
  assert.equal(result.consultations.length, 3);
});

test("a shared TMDB identity retains watch history when devices assigned different local title IDs", () => {
  const local = { ...movie, id: "phone-title", source: "Trakt", updatedAt: 2 };
  const { context } = createWatchPageHarness({ consultations: [local], watchCheckins: [] });
  const result = context.mergedWatchState({
    consultations: [{ ...local, id: "cloud-title", updatedAt: 1 }],
    watchCheckins: [{ id: "cloud-checkin", consultationId: "cloud-title", tmdbId: 20, tmdbMediaType: "movie", type: "电影", mode: "movie", source: "Trakt", traktHistory: [{ id: "watched-on-player", sourceAccountId: "trakt:account-1", watchedAt: "2026-12-01T00:00:00Z" }] }],
  });
  assert.equal(result.consultations.length, 1);
  assert.equal(result.consultations[0].status, "看过的剧");
  assert.equal(result.watchCheckins[0].traktHistory.length, 1);
});

test("watch saves serialize their reads, commit the whole state and skip an unchanged queued save", async () => {
  let release;
  const { context, state } = createWatchPageHarness({ consultations: [movie], watchCheckins: [] }, {
    onRead: current => current.reads === 1 ? new Promise(resolve => { release = resolve; }) : undefined,
  });
  const first = context.saveMergedCloudCollection(context.currentSession.current, "consultations", state.local.consultations);
  const second = context.saveMergedCloudCollection(context.currentSession.current, "watchCheckins", []);
  await tick();
  assert.equal(state.reads, 1, "The second save must not read before the first save completes");
  state.local.consultations.push({ ...movie, id: "new-title", tmdbId: 21, updatedAt: 2 });
  release();
  await Promise.all([first, second]);
  assert.equal(state.reads, 2);
  assert.deepEqual(state.writes.map(write => write.expectedRevision), [0]);
  assert.ok(state.writes.every(write => Array.isArray(write.items.consultations) && Array.isArray(write.items.watchCheckins)));
  assert.equal(state.cloud.consultations.length, 2);
});

test("a revision conflict re-reads both the newer remote state and the latest phone edit", async () => {
  const { context, state } = createWatchPageHarness({ consultations: [movie], watchCheckins: [] }, {
    onWrite: (_body, current) => {
      if (current.postAttempts !== 1) return;
      current.cloud.consultations.push({ ...movie, id: "remote", tmdbId: 21, updatedAt: 2 });
      current.local.consultations.push({ ...movie, id: "phone", tmdbId: 22, updatedAt: 3 });
      current.revision++;
    },
  });
  await context.saveMergedCloudCollection(context.currentSession.current, "consultations", state.local.consultations);
  assert.equal(state.postAttempts, 2);
  assert.equal(state.reads, 2);
  assert.deepEqual(state.cloud.consultations.map(item => item.id).sort(), ["movie", "phone", "remote"]);
  assert.equal(state.writes[0].expectedRevision, 1);
});

test("three consecutive revision conflicts stop without discarding local data", async () => {
  const initial = { consultations: [movie], watchCheckins: [] };
  const { context, state } = createWatchPageHarness(initial, {
    onWrite: () => ({ status: 409, payload: { code: "SYNC_CONFLICT" } }),
  });
  await assert.rejects(context.saveMergedCloudCollection(context.currentSession.current, "consultations", initial.consultations), /其他设备正在更新/);
  assert.equal(state.postAttempts, 3);
  assert.equal(state.reads, 3);
  assert.deepEqual(state.local, initial);
  assert.equal(state.writes.length, 0);
});

test("account changes cancel both an in-flight watch read and a queued save before posting", async () => {
  let release;
  const { context, state } = createWatchPageHarness({ consultations: [movie], watchCheckins: [] }, {
    onRead: () => new Promise(resolve => { release = resolve; }),
  });
  const first = context.saveMergedCloudCollection(context.currentSession.current, "consultations", state.local.consultations);
  const second = context.saveMergedCloudCollection(context.currentSession.current, "watchCheckins", []);
  const failures = Promise.allSettled([first, second]);
  await tick();
  state.accountId = "test-workbench";
  release();
  const results = await failures;
  assert.ok(results.every(result => result.status === "rejected" && /账号已切换/.test(result.reason.message)));
  assert.equal(state.reads, 1);
  assert.equal(state.postAttempts, 0);
  assert.equal(state.localWrites.length, 0);
});

test("an account change while an atomic POST is pending rejects its response before local restoration", async () => {
  let release;
  const initial = { consultations: [movie], watchCheckins: [] };
  const { context, state } = createWatchPageHarness(initial, {
    onWrite: () => new Promise(resolve => { release = resolve; }),
  });
  const pending = context.applyTraktSync({ consultations: [movie], watchCheckins: [] });
  await tick();
  assert.equal(state.postAttempts, 1);
  state.accountId = "test-workbench";
  context.currentSession.current = null;
  release();
  await assert.rejects(pending, /账号已切换|登录状态已改变/);
  assert.equal(state.writes.length, 1, "An already accepted remote write is retained for its original account");
  assert.equal(state.localWrites.length, 0);
  assert.equal(state.restored.length, 0);
  assert.deepEqual(state.local, initial);
});

test("a title added while Trakt awaits cloud verification remains in the displayed local collection", async () => {
  let release;
  const { context, state } = createWatchPageHarness({ consultations: [movie], watchCheckins: [] }, {
    onRead: current => current.reads === 2 ? new Promise(resolve => { release = resolve; }) : undefined,
  });
  const pending = context.applyTraktSync({ consultations: [{ ...movie, id: "trakt-movie", traktRating: { source: "Trakt", rating: 8, ratedAt: "2026-12-01T00:00:00Z" } }], watchCheckins: [] });
  await tick();
  assert.equal(state.reads, 2);
  state.local.consultations.push({ ...movie, id: "added-during-import", tmdbId: 21, review: "等待时新加的", updatedAt: Date.now() + 100 });
  release();
  await pending;
  assert.equal(state.local.consultations.length, 2);
  assert.equal(state.local.consultations.find(item => item.id === "added-during-import").review, "等待时新加的");
  assert.equal(state.local.consultations.find(item => item.id === movie.id).rating, "8");
});

test("an account change after the cloud save prevents writing verification results into another local account", async () => {
  const { context, state } = createWatchPageHarness({ consultations: [movie], watchCheckins: [] }, {
    onRead: (current, app) => { if (current.reads === 2) { current.accountId = "test-workbench"; app.currentSession.current = null; } },
  });
  await assert.rejects(context.applyTraktSync({ consultations: [movie], watchCheckins: [] }), /登录状态已改变/);
  assert.equal(state.writes.length, 1, "The first account's completed source save remains durable");
  assert.equal(state.localWrites.length, 0);
  assert.equal(state.restored.length, 0);
});

test("full ISO-dated Trakt snapshots preserve source versions and later source removal clears inherited ratings", async () => {
  const { context, state } = createWatchPageHarness({ consultations: [movie], watchCheckins: [] });
  const firstTime = Date.now() + 100;
  await context.applyTraktSync({ sourceSnapshot: snapshot(firstTime), consultations: [{ ...movie, id: "trakt-movie", traktRating: { source: "Trakt", rating: 8, ratedAt: "2026-12-01T00:00:00Z" } }], watchCheckins: [] });
  assert.equal(state.local.consultations[0].traktRating.sourceUpdatedAt, firstTime);
  assert.equal(state.local.consultations[0].rating, "8");
  await context.applyTraktSync({ sourceSnapshot: snapshot(firstTime + 1000), consultations: [], watchCheckins: [] });
  assert.equal(state.local.consultations[0].rating, "");
  assert.equal(state.local.consultations[0].traktRating.sourceActive, false);
  assert.equal(state.local.consultations[0].traktRating.sourceUpdatedAt, firstTime + 1000);
});

test("Trakt sync completes after cloud verification when the phone cache is full", async () => {
  const record = {
    id: "trakt-watch",
    consultationId: movie.id,
    tmdbId: movie.tmdbId,
    tmdbMediaType: "movie",
    type: "电影",
    mode: "movie",
    source: "Trakt",
    traktHistory: [{ id: "player-event", sourceAccountId: "trakt:account-1", watchedAt: "2026-12-01T00:00:00Z" }],
  };
  const { context, state } = createWatchPageHarness({ consultations: [], watchCheckins: [] }, {
    onLocalWrite: name => {
      if (name === "watchCheckins") throw Object.assign(new Error("quota exceeded"), { name: "QuotaExceededError" });
    },
  });

  const result = await context.applyTraktSync({
    sourceSnapshot: snapshot(Date.now()),
    consultations: [movie],
    watchCheckins: [record],
  });

  assert.equal(result.localCacheSaved, false);
  assert.equal(state.writes.length, 1, "The complete watch state must be durably saved to cloud");
  assert.equal(state.cloud.watchCheckins[0].traktHistory[0].id, "player-event");
  assert.match(state.status, /已保存到云端；本机缓存写入失败/);
  assert.equal(state.restored.find(entry => entry.name === "watchCheckins").value[0].traktHistory[0].id, "player-event");
});

for (const name of ["consultations", "watchCheckins"]) {
  test(`a new ${name} record reaches cloud and stays visible when an existing local cache cannot be replaced`, async () => {
    const addedTitle = { ...movie, id: "added-title", tmdbId: 21, review: "new phone review", reviewUpdatedAt: 10, updatedAt: 10 };
    const existingWatch = { id: "old-watch", consultationId: movie.id, tmdbId: movie.tmdbId, tmdbMediaType: "movie", type: "电影", mode: "movie", manualWatched: true, updatedAt: 1 };
    const addedWatch = { ...existingWatch, id: "added-watch", consultationId: addedTitle.id, tmdbId: addedTitle.tmdbId, rating: "9", updatedAt: 10 };
    const initial = { consultations: name === "consultations" ? [movie] : [movie, addedTitle], watchCheckins: [existingWatch] };
    const { context, state } = createWatchPageHarness(initial, {
      onLocalWrite: collection => {
        if (collection === name) throw Object.assign(new Error("quota exceeded"), { name: "QuotaExceededError" });
      },
    });
    installLocalWatchActions(context, state);
    context.session = context.currentSession.current;
    const added = name === "consultations" ? addedTitle : addedWatch;
    const next = [...initial[name], added];
    context[name === "consultations" ? "setConsultations" : "setWatchCheckins"](next);

    context.persist(name, next);
    await tick();

    assert.equal(state.writes.length, 1);
    assert.ok(state.cloud[name].some(item => item.id === added.id), "The submitted record must not be replaced by stale local cache data");
    assert.deepEqual(plain(context[name].map(item => item.id)).sort(), next.map(item => item.id).sort());
    assert.deepEqual(state.local[name], initial[name], "A failed cache replacement must retain its previous contents");
    assert.match(state.status, /已保存到云端；本机缓存写入失败/);
  });
}

test("watch state merges submitted values with existing cache and newer cloud fields", () => {
  const localTitle = { ...movie, review: "old cached review", reviewUpdatedAt: 1 };
  const cachedOnly = { ...movie, id: "cached-only", tmdbId: 22 };
  const submittedTitle = { ...movie, review: "submitted review", reviewUpdatedAt: 20, updatedAt: 20 };
  const submittedOnly = { ...movie, id: "submitted-only", tmdbId: 21, updatedAt: 20 };
  const cloudTitle = { ...movie, review: "newer cloud review", reviewUpdatedAt: 30, updatedAt: 30 };
  const cloudOnly = { ...movie, id: "cloud-only", tmdbId: 23, updatedAt: 30 };
  const record = events => ({ id: "history", consultationId: movie.id, tmdbId: movie.tmdbId, tmdbMediaType: "movie", type: "电影", mode: "movie", source: "Trakt", traktHistory: events });
  const event = id => ({ id, sourceAccountId: "trakt:account-1", watchedAt: "2026-12-01T00:00:00Z" });
  const { context } = createWatchPageHarness({ consultations: [localTitle, cachedOnly], watchCheckins: [record([event("cached-event")])] });

  const merged = context.mergedWatchState({
    consultations: [cloudTitle, cloudOnly], watchCheckins: [record([event("cloud-event")])],
  }, {
    consultations: [submittedTitle, submittedOnly], watchCheckins: [record([event("submitted-event")])],
  });

  assert.deepEqual(plain(merged.consultations.map(item => item.id)).sort(), ["cached-only", "cloud-only", "movie", "submitted-only"]);
  assert.equal(merged.consultations.find(item => item.id === movie.id).review, "newer cloud review");
  assert.deepEqual(plain(merged.watchCheckins.flatMap(item => item.traktHistory || []).map(item => item.id)).sort(), ["cached-event", "cloud-event", "submitted-event"]);
});

test("TMDB detail refresh merges onto the latest local edits made while requests are pending", async () => {
  const original = { ...movie, id: "show", tmdbId: 30, type: "电视剧", tmdbMediaType: "tv", review: "旧影评" };
  const { context, state } = createWatchPageHarness({ consultations: [original], watchCheckins: [] });
  let release;
  context.fetch = () => new Promise(resolve => { release = resolve; });
  context.setTmdbStatus = () => {};
  context.session = null;
  context.syncedCollections = ["consultations", "watchCheckins"];
  vm.runInContext(["persist", "refreshTmdbTrackedItems"].map(functionSource).join("\n"), context);
  const pending = context.refreshTmdbTrackedItems();
  state.local.consultations = [
    { ...original, review: "等待期间修改的影评", reviewUpdatedAt: 20, updatedAt: 20 },
    { ...movie, id: "new", tmdbId: 22, updatedAt: 10 },
  ];
  release({ ok: true, text: async () => JSON.stringify({ tmdbId: 30, title: "新片名", review: "TMDB简介" }) });
  await pending;
  assert.equal(state.local.consultations.length, 2);
  assert.equal(state.local.consultations.find(item => item.id === "show").review, "等待期间修改的影评");
  assert.equal(state.local.consultations.find(item => item.id === "show").title, "新片名");
});

for (const name of ["refreshTmdbTrackedItems", "syncTmdbWatchlist"]) {
  test(`${name} saves fresh metadata and pending phone edits when a new Trakt show has no writable local cache`, async () => {
    const show = {
      id: "trakt-show", title: "导入的新剧", type: "电视剧", tmdbId: 30, tmdbMediaType: "tv", source: "Trakt",
      summary: "旧简介", nextAirDate: "2026-12-01", review: "手写影评", reviewUpdatedAt: 10,
      seasons: [{ seasonNumber: 1, episodeCount: 3 }],
      traktRating: { source: "Trakt", rating: 8, ratedAt: "2026-12-01T00:00:00Z" },
      traktSeasonRatings: { "trakt-season-1": { source: "Trakt", rating: 7, ratedAt: "2026-12-01T00:00:00Z", mappedSeason: 1 } },
    };
    const history = {
      id: "trakt-history", consultationId: show.id, tmdbId: 30, tmdbMediaType: "tv", type: "电视剧", mode: "season", season: "1", source: "Trakt",
      traktHistory: [{ id: "player-episode", sourceAccountId: "trakt:account-1", watchedAt: "2026-12-01T00:00:00Z", mappedSeason: 1, mappedEpisode: 1 }],
    };
    let releaseManualSave;
    const { context, state } = createWatchPageHarness({ consultations: [], watchCheckins: [] }, {
      onLocalWrite: collection => {
        if (["consultations", "watchCheckins"].includes(collection)) throw Object.assign(new Error("quota exceeded"), { name: "QuotaExceededError" });
      },
      onWrite: (_body, current) => current.postAttempts === 2 ? new Promise(resolve => { releaseManualSave = resolve; }) : undefined,
    });
    await context.applyTraktSync({ sourceSnapshot: snapshot(Date.now()), consultations: [show], watchCheckins: [history] });
    assert.deepEqual(state.local.consultations, []);
    assert.deepEqual(state.local.watchCheckins, []);
    assert.equal(context.consultations.length, 1);
    assert.equal(state.cloud.consultations.length, 1);

    installLocalWatchActions(context, state);
    context.session = context.currentSession.current;
    let displayed = plain(context.consultations);
    // A React setter does not replace the array captured by an in-flight render.
    context.setConsultations = value => { displayed = plain(value); };
    const syncFetch = context.fetch;
    let releaseMetadata;
    context.fetch = (url, request) => {
      if (url === "/api/sync") return syncFetch(url, request);
      assert.equal(url, name === "syncTmdbWatchlist" ? "/api/tmdb/watchlist" : "/api/tmdb/details?id=30&type=tv");
      return new Promise(resolve => { releaseMetadata = resolve; });
    };
    context.setTmdbStatus = value => { state.tmdbStatus = value; };
    vm.runInContext(functionSource(name), context);
    const pending = context[name]();
    const editedAt = Date.now() + 1000;
    const phoneAdded = { ...movie, id: "phone-added", tmdbId: 21, review: "请求期间新增作品", reviewUpdatedAt: editedAt, updatedAt: editedAt };
    const latest = [
      ...context.consultations.map(item => ({ ...item, review: "请求期间修改的手写影评", reviewUpdatedAt: editedAt, updatedAt: editedAt })),
      phoneAdded,
    ];
    context.setConsultations(latest);
    context.persist("consultations", latest);
    await tick();
    assert.equal(state.postAttempts, 2, "The newer phone edit must be in flight while TMDB responds");
    const fresh = { tmdbId: 30, tmdbMediaType: "tv", type: "电视剧", title: "新片名", summary: "最新剧情简介", nextAirDate: "2026-12-20", tmdbRating: "7.2" };
    releaseMetadata({ ok: true, text: async () => JSON.stringify(name === "syncTmdbWatchlist" ? { items: [fresh] } : fresh) });
    await pending;

    const assertShow = items => {
      const actual = items.find(item => item.id === show.id);
      assert.ok(actual, "The imported Trakt show must remain present");
      assert.equal(actual.summary, fresh.summary);
      assert.equal(actual.nextAirDate, fresh.nextAirDate);
      assert.equal(actual.tmdbRating, "7.2");
      assert.equal(actual.review, "请求期间修改的手写影评");
      assert.equal(actual.reviewUpdatedAt, editedAt);
      assert.equal(actual.traktRating.rating, 8);
      assert.equal(actual.rating, "8");
      assert.equal(actual.traktSeasonRatings["trakt-season-1"].rating, 7);
      assert.equal(actual.seasonRatings[1], "7");
      assert.deepEqual(plain(actual.seasonProgress || {})[1], [1]);
      assert.equal(items.find(item => item.id === phoneAdded.id)?.review, phoneAdded.review);
    };
    assertShow(displayed);
    releaseManualSave();
    await vm.runInContext("cloudWriteQueue", context);
    await tick();
    assert.equal(state.writes.length, 3, "The import, phone edit, and fresh metadata must all reach cloud");
    assertShow(state.cloud.consultations);
    assertShow(displayed);
    for (const records of [state.cloud.watchCheckins, context.watchCheckins]) {
      assert.equal(records.flatMap(record => record.traktHistory || []).find(event => event.id === "player-episode")?.mappedEpisode, 1);
    }
    assert.deepEqual(state.local.consultations, [], "Quota pressure must persist throughout the metadata refresh");
    assert.deepEqual(state.local.watchCheckins, []);
    assert.match(state.status, /已保存到云端；本机缓存写入失败/);
  });
}

test("automatic TMDB refresh caps a large library to recently active shows", async () => {
  const shows = Array.from({ length: 40 }, (_, index) => ({
    ...movie,
    id: `show-${index}`,
    tmdbId: 100 + index,
    type: "电视剧",
    tmdbMediaType: "tv",
    status: index < 30 ? "正在看" : "看过的剧",
    updatedAt: index,
  }));
  const { context, state } = createWatchPageHarness({ consultations: shows, watchCheckins: [] });
  const urls = [];
  context.fetch = async (url) => {
    urls.push(url);
    const id = Number(new URL(url, "http://localhost").searchParams.get("id"));
    return { ok: true, text: async () => JSON.stringify({ tmdbId: id, title: `更新-${id}` }) };
  };
  context.setTmdbStatus = () => {};
  context.session = null;
  context.syncedCollections = ["consultations", "watchCheckins"];
  vm.runInContext(["persist", "refreshTmdbTrackedItems"].map(functionSource).join("\n"), context);

  await context.refreshTmdbTrackedItems({ automatic: true });

  assert.equal(urls.length, 24, "An automatic startup refresh must not request the whole Trakt history");
  assert.equal(state.localWrites.length, 1);
});

test("TMDB detail refresh limits concurrent requests while processing a large library", async () => {
  const shows = Array.from({ length: 10 }, (_, index) => ({
    ...movie,
    id: `show-${index}`,
    tmdbId: 200 + index,
    type: "电视剧",
    tmdbMediaType: "tv",
    status: "正在看",
  }));
  const { context } = createWatchPageHarness({ consultations: shows, watchCheckins: [] });
  const releases = [];
  let active = 0;
  let maximumActive = 0;
  context.fetch = (url) => {
    const id = Number(new URL(url, "http://localhost").searchParams.get("id"));
    active++;
    maximumActive = Math.max(maximumActive, active);
    return new Promise((resolve) => {
      releases.push(() => {
        active--;
        resolve({ ok: true, text: async () => JSON.stringify({ tmdbId: id }) });
      });
    });
  };
  context.setTmdbStatus = () => {};
  context.session = null;
  context.syncedCollections = ["consultations", "watchCheckins"];
  vm.runInContext(["persist", "refreshTmdbTrackedItems"].map(functionSource).join("\n"), context);

  const pending = context.refreshTmdbTrackedItems();
  for (let wave = 0; wave < 10; wave++) {
    await tick();
    const ready = releases.splice(0);
    ready.forEach((release) => release());
    await tick();
  }
  await pending;

  assert.equal(maximumActive, 4);
});

test("TMDB watchlist reads keep pending phone edits and respect local removals without remote mutation", async () => {
  const original = { ...movie, review: "原影评" };
  const { context, state } = createWatchPageHarness({ consultations: [original], watchCheckins: [], deletedTmdbWatchlist: [{ tmdbId: "99", mediaType: "movie" }] });
  let release, requests = 0;
  context.fetch = (url, request) => {
    assert.equal(url, "/api/tmdb/watchlist");
    assert.equal(request?.method, undefined, "A metadata read must not mutate the remote watchlist");
    requests++;
    return new Promise(resolve => { release = resolve; });
  };
  context.setTmdbStatus = value => { state.tmdbStatus = value; };
  context.session = null;
  context.syncedCollections = ["consultations", "watchCheckins"];
  vm.runInContext(["persist", "syncTmdbWatchlist"].map(functionSource).join("\n"), context);
  const pending = context.syncTmdbWatchlist();
  state.local.consultations = [{ ...original, review: "期间新写的影评", rating: "9", reviewUpdatedAt: 20, updatedAt: 20 }, { ...movie, id: "phone-added", tmdbId: 21 }];
  release({ ok: true, text: async () => JSON.stringify({ items: [{ ...movie, title: "TMDB新片名", review: "TMDB简介" }, { ...movie, id: "new-source-title", tmdbId: 22 }, { ...movie, id: "removed-source-title", tmdbId: 99 }] }) });
  await pending;
  assert.equal(requests, 1);
  assert.deepEqual(state.local.consultations.map(item => item.tmdbId).sort(), [20, 21, 22]);
  assert.equal(state.local.consultations.find(item => item.id === movie.id).review, "期间新写的影评");
  assert.equal(state.local.consultations.find(item => item.id === movie.id).rating, "9");
});

test("TMDB metadata responses from the previous account cannot update the newly selected account", async () => {
  for (const name of ["syncTmdbWatchlist", "refreshTmdbTrackedItems"]) {
    const tracked = { ...movie, tmdbId: 30, type: "电视剧", tmdbMediaType: "tv" };
    const { context, state } = createWatchPageHarness({ consultations: [tracked], watchCheckins: [] });
    let release;
    context.fetch = () => new Promise(resolve => { release = resolve; });
    context.setTmdbStatus = value => { state.tmdbStatus = value; };
    context.session = null;
    context.syncedCollections = ["consultations", "watchCheckins"];
    vm.runInContext(["persist", name].map(functionSource).join("\n"), context);
    const pending = context[name]();
    state.accountId = "test-workbench";
    release({ ok: true, text: async () => JSON.stringify(name === "syncTmdbWatchlist" ? { items: [tracked] } : tracked) });
    await pending;
    assert.equal(state.localWrites.length, 0, name);
    assert.equal(state.restored.length, 0, name);
  }
});

test("a Trakt reimport retains explicit phone exclusions and manual season ratings while adding new events", async () => {
  const show = { id: "trakt-show", title: "剧集测试", type: "电视剧", tmdbId: 30, tmdbMediaType: "tv", seasons: [{ seasonNumber: 1, episodeCount: 3 }] };
  const rating = { source: "Trakt", rating: 7, ratedAt: "2026-12-01T00:00:00Z", mappedSeason: 1 };
  const history = [1, 2].map(episode => ({ id: `event-${episode}`, watchedAt: `2026-12-0${episode}T00:00:00Z`, mappedSeason: 1, mappedEpisode: episode, season: 1, episode }));
  const payload = {
    consultations: [{ ...show, traktSeasonRatings: { "trakt-season-1": rating } }],
    watchCheckins: [{ id: "trakt-season", consultationId: show.id, type: "电视剧", mode: "season", season: "1", traktHistory: history }],
  };
  const { context, state } = createWatchPageHarness({ consultations: [], watchCheckins: [] });
  await context.applyTraktSync({ ...payload, sourceSnapshot: snapshot(Date.now()) });
  installLocalWatchActions(context, state);
  context.checkinWatchItem({ id: show.id, mode: "season-rating", season: 1, episodes: [2], episodeCount: 3, rating: "9" });
  assert.equal(state.local.watchCheckins[0].traktHistory.find(event => event.id === "event-1").excluded, true);
  assert.equal(state.local.consultations[0].seasonRatingOverrides[1].mode, "manual");
  const updated = structuredClone(payload);
  updated.consultations[0].traktSeasonRatings["trakt-season-1"] = { ...rating, rating: 6, ratedAt: "2026-12-03T00:00:00Z" };
  updated.watchCheckins[0].traktHistory.push({ id: "event-3", watchedAt: "2026-12-03T00:00:00Z", mappedSeason: 1, mappedEpisode: 3, season: 1, episode: 3 });
  await context.applyTraktSync({ ...updated, sourceSnapshot: snapshot(Date.now() + 1000) });
  assert.deepEqual(state.local.consultations[0].seasonProgress[1], [2, 3]);
  assert.equal(state.local.consultations[0].seasonRatings[1], "9");
  assert.equal(state.local.consultations[0].traktSeasonRatings["trakt-season-1"].rating, 6);
  assert.equal(state.local.watchCheckins.flatMap(record => record.traktHistory || []).find(event => event.id === "event-1").excluded, true);
});

test("deleting a source checkin hides its existing events but allows a later new viewing event", async () => {
  const now = Date.now();
  const title = { ...movie, source: "Trakt" };
  const payload = {
    consultations: [title],
    watchCheckins: [{ id: "source-record", consultationId: title.id, tmdbId: 20, type: "电影", mode: "movie", source: "Trakt", traktHistory: [{ id: "old-event", watchedAt: "2026-12-01T00:00:00Z" }] }],
  };
  const { context, state } = createWatchPageHarness({ consultations: [], watchCheckins: [] });
  await context.applyTraktSync({ ...payload, sourceSnapshot: snapshot(now) });
  installLocalWatchActions(context, state);
  context.deleteWatchCheckin(state.local.watchCheckins[0].id);
  assert.equal(state.local.consultations[0].status, "想看的剧");
  assert.equal(state.local.watchCheckins[0].traktHistory[0].excluded, true);
  const updated = structuredClone(payload);
  updated.watchCheckins[0].traktHistory.push({ id: "new-event", watchedAt: "2026-12-02T00:00:00Z" });
  await context.applyTraktSync({ ...updated, sourceSnapshot: snapshot(now + 1000) });
  assert.equal(state.local.consultations[0].status, "看过的剧");
  const events = state.local.watchCheckins.flatMap(record => record.traktHistory || []);
  assert.equal(events.find(event => event.id === "old-event").excluded, true);
  assert.notEqual(events.find(event => event.id === "new-event").excluded, true);
});

test("manually rechecking an episode removed at the source becomes independent local progress", async () => {
  const now = Date.now();
  const title = { id: "show", title: "手动观看测试", type: "电视剧", tmdbId: 30, tmdbMediaType: "tv", source: "Trakt", seasons: [{ seasonNumber: 1, episodeCount: 2 }] };
  const { context, state } = createWatchPageHarness({ consultations: [], watchCheckins: [] });
  await context.applyTraktSync({ sourceSnapshot: snapshot(now), consultations: [title], watchCheckins: [{ id: "season", consultationId: title.id, type: "电视剧", mode: "season", season: "1", traktHistory: [{ id: "removed-episode", watchedAt: "2026-12-01T00:00:00Z", mappedSeason: 1, mappedEpisode: 1 }] }] });
  await context.applyTraktSync({ sourceSnapshot: snapshot(now + 100), consultations: [title], watchCheckins: [] });
  assert.deepEqual(state.local.consultations[0].seasonProgress, {});
  installLocalWatchActions(context, state);
  context.checkinWatchItem({ id: title.id, mode: "season-progress", season: 1, episodes: [1], episodeCount: 2 });
  assert.deepEqual(state.local.consultations[0].manualSeasonProgress[1].episodes, [1]);
  await context.applyTraktSync({ sourceSnapshot: snapshot(now + 200), consultations: [title], watchCheckins: [] });
  assert.deepEqual(state.local.consultations[0].seasonProgress[1], [1]);
});

test("hiding a source title keeps its raw data, never mutates TMDB, and leaves unrelated manual watches visible", async () => {
  const now = Date.now();
  const manual = { id: "manual-title", title: "另一部电影", type: "电影", status: "看过的剧", manualWatched: { value: true, updatedAt: 1 } };
  const manualRecord = { id: "manual-watch", consultationId: manual.id, title: manual.title, type: "电影", mode: "movie", manualWatched: true };
  const payload = {
    consultations: [{ ...movie, source: "Trakt" }],
    watchCheckins: [{ id: "source-watch", consultationId: movie.id, tmdbId: 20, type: "电影", mode: "movie", source: "Trakt", traktHistory: [{ id: "source-event", watchedAt: "2026-12-01T00:00:00Z" }] }],
  };
  const { context, state } = createWatchPageHarness({ consultations: [manual], watchCheckins: [manualRecord] });
  await context.applyTraktSync({ ...payload, sourceSnapshot: snapshot(now) });
  installLocalWatchActions(context, state);
  const previousWrites = state.writes.length;
  context.deleteConsultation(movie.id);
  assert.equal(state.writes.length, previousWrites, "Hiding locally must not make any remote request");
  assert.equal(state.local.consultations.length, 2);
  assert.equal(state.local.watchCheckins.length, 2);
  assert.equal(state.local.consultations.find(item => item.id === movie.id).watchVisibility.hidden, true);
  assert.equal(state.local["deletedIds:consultations"]?.length || 0, 0);
  assert.equal(state.local.deletedTmdbWatchlist?.length || 0, 0);
  await context.applyTraktSync({ ...payload, sourceSnapshot: snapshot(now + 1000) });
  assert.equal(state.local.consultations.find(item => item.id === movie.id).watchVisibility.hidden, true);
  assert.equal(state.local.watchCheckins.flatMap(record => record.traktHistory || []).length, 1);
  const visible = visibleWatchState(context);
  assert.deepEqual(plain(visible.consultations.map(item => item.id)), [manual.id]);
  assert.deepEqual(plain(visible.watchCheckins.map(record => record.id)), [manualRecord.id]);
});

test("a legacy group tombstone retains excluded source evidence while a new history ID can count", async () => {
  const title = { id: "show", title: "旧删除迁移", type: "电视剧", tmdbId: 30, tmdbMediaType: "tv", source: "Trakt", seasons: [{ seasonNumber: 1, episodeCount: 3 }] };
  const oldEvent = { id: "old-history", watchedAt: "2026-12-01T00:00:00Z", mappedSeason: 1, mappedEpisode: 1 };
  const record = { id: "old-group", consultationId: title.id, tmdbId: 30, type: "电视剧", mode: "season", season: "1", source: "Trakt", traktHistory: [oldEvent] };
  const initial = { consultations: [title], watchCheckins: [record], "deletedIds:watchCheckins": [record.id] };
  const { context, state } = createWatchPageHarness(initial);
  const migrated = context.mergedWatchState(state.cloud);
  assert.equal(migrated.watchCheckins.length, 1);
  assert.equal(migrated.watchCheckins[0].traktHistory[0].excluded, true);
  assert.ok(migrated.watchCheckins[0].traktHistory[0].excludedAt > 0);
  state.local.consultations = plain(migrated.consultations);
  state.local.watchCheckins = plain(migrated.watchCheckins);
  const nextRecord = { ...record, traktHistory: [oldEvent, { id: "new-history", watchedAt: "2026-12-02T00:00:00Z", mappedSeason: 1, mappedEpisode: 2 }] };
  await context.applyTraktSync({ sourceSnapshot: snapshot(Date.now() + 1000), consultations: [title], watchCheckins: [nextRecord] });
  assert.deepEqual(state.local.consultations[0].seasonProgress[1], [2]);
  const events = state.local.watchCheckins.flatMap(item => item.traktHistory || []);
  assert.equal(events.length, 2);
  assert.equal(events.find(event => event.id === oldEvent.id).excluded, true);
  assert.notEqual(events.find(event => event.id === "new-history").excluded, true);
});

test("a legacy Trakt backup shows confirmed TMDB progress and never claims an unconfirmed zero", async () => {
  const { context } = createWatchPageHarness({ consultations: [], watchCheckins: [] });
  const messages = [];
  Object.assign(context, {
    session: context.currentSession.current, URL, document: { createElement: () => ({ click() {} }) },
    decodeMarkdownBackup: () => ({ source: "trakt" }), setBackupStatus: text => messages.push(text),
    applyTraktSync: async () => ({ summary: { addedTitles: 1, addedHistory: 1, matchedTitles: 0, matchedHistory: 0 } }),
    exportTraktToTmdb: async ({ onProgress }) => {
      onProgress("TMDB 已确认 5 项，正在继续更新…");
      return { ok: false, exported: 5, pending: null, errors: [{ code: "export_unconfirmed" }] };
    },
  });
  vm.runInContext(functionSource("importBackup"), context);
  const upload = () => context.importBackup({ target: { files: [{ text: async () => "backup" }] } });
  await upload();
  assert.match(messages.at(-2), /Trakt.*已保存.*TMDB 已确认 5 项/);
  assert.match(messages.at(-1), /TMDB 已确认 5 项.*重试/);
  context.exportTraktToTmdb = async () => { throw new Error("offline"); };
  await upload();
  assert.match(messages.at(-1), /Trakt.*已保存.*TMDB.*未确认/);
  assert.doesNotMatch(messages.at(-1), /TMDB.*0 项/);
});

test("TMDB source export drains successive 20 and 2 item batches using an empty request body", async () => {
  const { context, state } = createWatchPageHarness();
  const requests = [];
  const replies = [
    { ok: true, exported: 20, pending: 2, failed: 0, errors: [] },
    { ok: true, exported: 2, pending: 0, failed: 0, errors: [] },
  ];
  context.fetch = async (url, request) => {
    assert.equal(url, "/api/tmdb/trakt-export");
    assert.equal(request.method, "POST");
    assert.equal(request.headers["X-Workbench-Account"], "personal-workbench");
    assert.ok(request.signal instanceof AbortSignal);
    assert.ok(requests.length < replies.length, "Export must stop after the pending batch is drained");
    requests.push(request);
    return { ok: true, json: async () => replies[requests.length - 1] };
  };
  const result = await context.exportTraktToTmdb();
  assert.equal(result.exported, 22);
  assert.equal(result.pending, 0);
  assert.equal(result.failed, 0);
  assert.deepEqual(requests.map(request => request.body), ["{}", "{}"]);
  assert.equal(state.localWrites.length, 0);
});

test("TMDB source export opens up to two new batches after a timeout with confirmed progress", async () => {
  const { context } = createWatchPageHarness();
  const replies = [
    { ok: false, exported: 4, pending: 7, failed: 1, errors: [{ code: "export_timeout", message: "timeout" }] },
    { ok: false, exported: 3, pending: 4, failed: 1, errors: [{ code: "export_timeout", message: "timeout" }] },
    { ok: false, exported: 2, pending: 1, failed: 1, errors: [{ code: "export_timeout", message: "timeout" }] },
  ];
  let calls = 0;
  context.fetch = async () => ({ ok: true, json: async () => replies[calls++] });
  const result = await context.exportTraktToTmdb();
  assert.equal(calls, 3);
  assert.equal(result.exported, 9);
  assert.equal(result.pending, 1);
  assert.equal(result.errors[0].code, "export_timeout");
});

test("TMDB source export retries a busy lease before reporting failure", async () => {
  const { context } = createWatchPageHarness();
  let calls = 0;
  let waitedMs = 0;
  context.setTimeout = (callback, ms) => { waitedMs += ms; queueMicrotask(callback); return 0; };
  context.fetch = async () => {
    calls++;
    if (calls < 3) return { ok: false, status: 409, json: async () => ({ errors: [{ code: "export_busy", retryAfter: 54 }] }) };
    return { ok: true, status: 200, json: async () => ({ ok: true, exported: 1, pending: 0, failed: 0, errors: [] }) };
  };
  const result = await context.exportTraktToTmdb();
  assert.equal(calls, 3);
  assert.equal(waitedMs, 108000);
  assert.equal(result.exported, 1);
  assert.equal(result.pending, 0);
});

test("TMDB source export keeps confirmed progress when a later batch stays busy", async () => {
  const { context } = createWatchPageHarness();
  let calls = 0;
  let waitedMs = 0;
  context.setTimeout = (callback, ms) => { waitedMs += ms; queueMicrotask(callback); return 0; };
  context.fetch = async () => {
    calls++;
    if (calls === 1) return { ok: true, status: 200, json: async () => ({ ok: true, exported: 5, pending: 2, failed: 0, errors: [] }) };
    return { ok: false, status: 409, json: async () => ({ errors: [{ code: "export_busy", retryAfter: 30 }] }) };
  };
  const result = await context.exportTraktToTmdb();
  assert.equal(calls, 5);
  assert.equal(waitedMs, 90000);
  assert.equal(result.exported, 5);
  assert.equal(result.pending, null);
  assert.equal(result.errors[0].code, "export_busy");
});

test("TMDB source export keeps confirmed writes after network, HTTP or malformed response failures", async t => {
  const failures = {
    offline: () => { throw new TypeError("Failed to fetch"); },
    timeout: () => { throw new DOMException("timeout", "TimeoutError"); },
    truncated: () => new Response('{"exported":20,'),
    incomplete: () => Response.json({ ok: true, exported: 12 }),
    invalid: () => Response.json({ ok: true, exported: -1, failed: 0, pending: 0, errors: [] }),
    contradictory: () => Response.json({ ok: true, exported: 6, failed: 1, pending: 0, errors: [{ code: "export_timeout" }] }),
    missingError: () => Response.json({ ok: false, exported: 6, failed: 0, pending: 0, errors: [] }),
    oversizedBatch: () => Response.json({ ok: true, exported: 21, failed: 0, pending: 0, errors: [] }),
    unavailable: () => new Response("Gateway timeout", { status: 504 }),
    forbidden: () => Response.json({ error: "请先登录" }, { status: 403 }),
  };
  for (const [kind, fail] of Object.entries(failures)) await t.test(kind, async () => {
    const { context } = createWatchPageHarness();
    const progress = [];
    let calls = 0;
    context.setTimeout = callback => queueMicrotask(callback);
    context.fetch = async () => ++calls === 1
      ? Response.json({ ok: false, exported: 5, pending: 2, failed: 0, errors: [] }) : fail();
    const result = await context.exportTraktToTmdb({ onProgress: message => progress.push(message) });
    assert.equal(result.ok, false);
    assert.equal(result.exported, 5);
    assert.equal(result.pending, null);
    assert.equal(calls, kind === "forbidden" ? 2 : 4);
    assert.match(result.errors[0].message, kind === "forbidden" ? /请先登录/ : /未确认|无法确认/);
    assert.ok(progress.some(message => message.includes("5 项")));
  });
});

test("TMDB source export honors Retry-After and counts only complete receipts after reconnecting", async () => {
  const { context } = createWatchPageHarness();
  const waits = [];
  context.setTimeout = (callback, ms) => { waits.push(ms); queueMicrotask(callback); };
  const replies = [
    Response.json({ ok: false, exported: 5, pending: 4, failed: 0, errors: [] }),
    new Response('{"exported":2,'),
    new Response("Too Many Requests", { status: 429, headers: { "Retry-After": "9" } }),
    Response.json({ ok: true, exported: 2, pending: 0, failed: 0, errors: [] }),
  ];
  context.fetch = async () => replies.shift();
  const result = await context.exportTraktToTmdb();
  assert.equal(result.ok, true);
  assert.equal(result.exported, 7);
  assert.equal(result.pending, 0);
  assert.deepEqual(waits, [2000, 9000]);
});

test("leaving the Trakt panel cancels TMDB lease and network backoff immediately", async () => {
  for (const status of [409, 503]) {
    const { context } = createWatchPageHarness();
    const controller = new AbortController();
    let calls = 0, cleared = false;
    context.fetch = async () => { calls++; return Response.json({}, { status }); };
    context.setTimeout = callback => {
      queueMicrotask(() => controller.abort());
      setImmediate(() => { if (!cleared) callback(); });
      return 42;
    };
    context.clearTimeout = id => { cleared = id === 42; };
    await assert.rejects(context.exportTraktToTmdb({ signal: controller.signal }), { name: "AbortError" });
    assert.equal(cleared, true);
    assert.equal(calls, 1);
  }
});

test("TMDB source export stops on pending work without progress instead of looping", async () => {
  const { context } = createWatchPageHarness();
  let calls = 0;
  context.fetch = async (url, request) => {
    assert.equal(url, "/api/tmdb/trakt-export");
    assert.equal(request.body, "{}");
    assert.equal(++calls, 1, "A zero-export response must not be retried in this loop");
    return { ok: true, json: async () => ({ ok: true, exported: 0, pending: 2, failed: 0, errors: [] }) };
  };
  const result = await context.exportTraktToTmdb();
  assert.equal(calls, 1);
  assert.equal(result.exported, 0);
  assert.equal(result.pending, 2);
  assert.equal(result.ok, false);
});

test("a switch during a lease or network retry prevents all subsequent TMDB requests", async () => {
  for (const status of [409, 503]) {
    const { context, state } = createWatchPageHarness();
    let calls = 0;
    context.fetch = async () => { calls++; return Response.json({}, { status }); };
    context.setTimeout = callback => { state.accountId = "test-workbench"; queueMicrotask(callback); };
    await assert.rejects(context.exportTraktToTmdb(), /账号已切换|登录状态已改变/);
    assert.equal(calls, 1);
  }
});

test("TMDB source export stops subsequent batches when the account changes during an awaited request", async () => {
  const { context, state } = createWatchPageHarness();
  let release, calls = 0;
  context.fetch = (url, request) => {
    assert.equal(url, "/api/tmdb/trakt-export");
    assert.equal(request.body, "{}");
    assert.equal(++calls, 1, "No batch may be sent after switching accounts");
    return new Promise(resolve => { release = resolve; });
  };
  const pending = context.exportTraktToTmdb();
  state.accountId = "test-workbench";
  context.currentSession.current = null;
  release({ ok: true, json: async () => ({ ok: true, exported: 20, pending: 2, failed: 0, errors: [] }) });
  await assert.rejects(pending, /账号已切换|登录状态已改变/);
  assert.equal(calls, 1);
  assert.equal(state.localWrites.length, 0);
});
