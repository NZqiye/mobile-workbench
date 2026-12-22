const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createWatchPageHarness } = require("./helpers/watch-page-harness.cjs");
const root = path.resolve(__dirname, "..");
const source = file => fs.readFileSync(path.join(root, file), "utf8").replace(/^import .*;\r?\n/gm, "").replace(/export /g, "");

function harness() {
  const context = vm.createContext({ Blob, Date, Map, Set });
  vm.runInContext(source("lib/watch-import.js"), context);
  vm.runInContext(source("lib/trakt-client.js"), context);
  const runTraktSync = context.runTraktSync;
  context.runTraktSync = options => {
    const sourcePages = new Map();
    const convertedPages = new Set();
    return runTraktSync({ ...options, request: async body => {
      options.requestObserver?.(body);
      if (body.step === "convert") {
        const pages = body.pages.map(({ page, records }) => {
          const key = `${body.syncId}:${body.resource}:${page}`;
          convertedPages.add(key);
          return { page, recordCount: records.length,
            payload: sourcePages.get(key) || { consultations: [], watchCheckins: [] } };
        });
        const remaining = [...sourcePages.keys()].some(key => !convertedPages.has(key));
        return { pages, recordCount: body.pages.reduce((count, page) => count + page.records.length, 0),
          conversionComplete: !remaining };
      }
      const result = await options.request(body);
      if (body.step === "batch" && Array.isArray(result.pages)) {
        return { ...result, pages: result.pages.map(item => {
          const key = `${body.syncId}:${body.resource}:${item.page}`;
          sourcePages.set(key, item.payload);
          const records = Array.from({ length: item.recordCount }, () => ({}));
          return { ...item, records, payload: undefined };
        }) };
      }
      return result;
    } });
  };
  return context;
}

const startReply = { syncId: "test-sync", accountId: "trakt:account-1", activitiesHash: "activity-1" };
const receipt = { accountId: startReply.accountId, lastSyncedAt: "2026-12-20T08:05:29.486Z" };
const emptyPage = { pageCount: 1, itemCount: 0, recordCount: 0, payload: { consultations: [], watchCheckins: [] } };
const pageAt = (page, overrides = {}) => ({ page, ...emptyPage, ...overrides });
const batchAt = (pages, overrides = {}) => ({
  pages, pageCount: pages.at(-1)?.pageCount, itemCount: pages.at(-1)?.itemCount,
  recordCount: pages.reduce((count, page) => count + page.recordCount, 0), ...overrides,
});
function verification(overrides = {}) {
  return { sourceSnapshot: { version: 1, accountId: startReply.accountId, activitiesHash: startReply.activitiesHash,
    snapshotAt: "2026-12-06T00:00:00Z", complete: true, stable: true,
    resources: Object.fromEntries(["history", "movies", "shows", "seasons", "episodes"].map(resource => [resource,
      overrides[resource] || { pageCount: 1, itemCount: 0, pagesRead: [1] }])) } };
}

test("Trakt sync follows server pagination, deduplicates events, and acknowledges only verified storage", async () => {
  const context = harness();
  const calls = [];
  let saved = false;
  const title = { id: "trakt-movie-1", tmdbMediaType: "movie", tmdbId: 1, type: "电影", title: "合成测试电影" };
  const event = { id: "event-1", watchedAt: "2020-01-02T01:00:00Z" };
  const request = async body => {
    calls.push(body);
    if (body.step === "start") return startReply;
    if (body.step === "verify") return verification({ history: { pageCount: 2, itemCount: 2, pagesRead: [1, 2] } });
    if (body.step === "complete") { assert.equal(saved, true); return { completed: true }; }
    if (body.resource === "history") return batchAt([
      pageAt(1, { pageCount: 2, itemCount: 2, recordCount: 1, payload: { consultations: [title], watchCheckins: [{ id: "checkin-1", consultationId: title.id, type: "电影", mode: "movie", traktHistory: [event] }] } }),
      pageAt(2, { pageCount: 2, itemCount: 2, recordCount: 1 }),
    ]);
    return batchAt([pageAt(1)]);
  };
  const result = await context.runTraktSync({ request, requestObserver: body => {
    if (body.step === "convert") calls.push(body);
  }, applyImport: async payload => {
    assert.equal(payload.consultations.length, 1);
    assert.equal(payload.watchCheckins.length, 1);
    assert.equal(payload.watchCheckins[0].traktHistory.length, 1);
    assert.equal(payload.watchCheckins[0].traktHistory[0].watchedAt, event.watchedAt);
    assert.equal(payload.sourceSnapshot.complete, true);
    assert.equal(payload.sourceSnapshot.accountId, startReply.accountId);
    saved = true;
    return { stored: true };
  } });
  assert.equal(result.stored, true);
  assert.deepEqual(calls.filter(call => call.step === "batch" && call.resource === "history").map(call => call.page), [1]);
  assert.deepEqual(calls.filter(call => call.step === "batch").map(call => call.resource), ["history", "movies", "shows", "seasons", "episodes"]);
  const lastBatch = calls.reduce((last, call, index) => call.step === "batch" ? index : last, -1);
  const verify = calls.findIndex(call => call.step === "verify");
  const firstConvert = calls.findIndex(call => call.step === "convert");
  const lastConvert = calls.reduce((last, call, index) => call.step === "convert" ? index : last, -1);
  assert.ok(lastBatch < firstConvert && lastConvert < verify);
  assert.ok(calls.filter(call => call.step === "convert").every(call => call.pages.length <= 3));
  assert.equal(calls.at(-1).step, "complete");
});

test("a source change during conversion saves a partial snapshot and retries before completion", async () => {
  const calls = [];
  const savedSnapshots = [];
  let starts = 0;
  let sourceChangedDuringConversion = false;
  let sourceChangeObserved = false;
  const result = await harness().runTraktSync({
    requestObserver: body => {
      calls.push(body);
      if (body.step === "convert" && starts === 1) {
        sourceChangedDuringConversion = true;
        sourceChangeObserved = true;
      }
    },
    request: async body => {
      if (body.step === "start") { starts++; return { ...startReply, syncId: `sync-${starts}` }; }
      if (body.step === "verify" && sourceChangedDuringConversion) {
        sourceChangedDuringConversion = false;
        return { sourceSnapshot: { ...verification().sourceSnapshot, complete: false, stable: false,
          partial: true, reason: "source_changed" } };
      }
      if (body.step === "verify") return verification();
      if (body.step === "complete") return { completed: true };
      return batchAt([pageAt(body.page)]);
    },
    applyImport: async payload => {
      savedSnapshots.push(payload.sourceSnapshot.complete);
      return { stored: true };
    },
  });
  const firstVerify = calls.findIndex(call => call.step === "verify");
  const secondStart = calls.findIndex((call, index) => index > 0 && call.step === "start");
  assert.equal(sourceChangeObserved, true);
  assert.ok(calls.findIndex(call => call.step === "convert") < firstVerify);
  assert.ok(firstVerify < secondStart);
  assert.equal(calls.slice(0, secondStart).some(call => call.step === "complete"), false);
  assert.deepEqual(savedSnapshots, [false, true]);
  assert.equal(calls.filter(call => call.step === "complete").length, 1);
  assert.equal(starts, 2);
  assert.equal(result.partial, undefined);
  assert.equal(result.automaticRetries, 1);
});

test("an 80-page history is read in three-page batches without changing its complete manifest", async () => {
  const calls = [];
  let applied = false;
  const result = await harness().runTraktSync({ request: async body => {
    calls.push(body);
    if (body.step === "start") return startReply;
    if (body.step === "verify") return verification({
      history: { pageCount: 80, itemCount: 80, pagesRead: Array.from({ length: 80 }, (_, index) => index + 1) },
    });
    if (body.step === "complete") return { completed: true };
    if (body.resource === "history") {
      const pages = [];
      for (let page = body.page; page <= Math.min(80, body.page + body.count - 1); page++) {
        pages.push(pageAt(page, { pageCount: 80, itemCount: 80, recordCount: 1 }));
      }
      return batchAt(pages);
    }
    return batchAt([pageAt(1)]);
  }, applyImport: async () => { applied = true; return {}; } });
  assert.equal(applied, true);
  assert.equal(result.imported, true);
  assert.equal(calls.filter(call => call.resource === "history").length, 27);
  assert.equal(calls.filter(call => call.step === "batch").length, 31);
});

test("an incremental rating change reads only the changed resource and saves a stable additive snapshot", async () => {
  const calls = [];
  let saved = false;
  let exportTime;
  const incrementalStart = {
    ...startReply,
    mode: "incremental",
    resourcesToRead: ["movies"],
    historyStartAt: "",
  };
  const result = await harness().runTraktSync({ request: async body => {
    calls.push(body);
    if (body.step === "start") return incrementalStart;
    if (body.step === "verify") return {
      sourceSnapshot: {
        version: 1,
        accountId: startReply.accountId,
        activitiesHash: startReply.activitiesHash,
        snapshotAt: "2026-12-06T00:00:00Z",
        mode: "incremental",
        complete: false,
        stable: true,
        incremental: true,
        resources: { movies: { pageCount: 1, itemCount: 0, pagesRead: [1] } },
      },
    };
    if (body.step === "complete") {
      assert.equal(saved, true);
      return { completed: true, ...receipt };
    }
    return batchAt([pageAt(body.page)]);
  }, applyImport: async payload => {
    assert.equal(payload.sourceSnapshot.complete, false);
    assert.equal(payload.sourceSnapshot.stable, true);
    assert.equal(payload.sourceSnapshot.incremental, true);
    saved = true;
    return { stored: true };
  }, exportTmdb: async details => { exportTime = details.lastSyncedAt; return { ok: true, exported: 0 }; } });
  assert.equal(exportTime, receipt.lastSyncedAt);
  assert.equal(result.lastSyncedAt, receipt.lastSyncedAt);
  assert.equal(result.incremental, true);
  assert.equal(result.imported, true);
  assert.deepEqual(calls.filter(call => call.step === "batch").map(call => call.resource), ["movies"]);
  assert.equal(calls.at(-1).step, "complete");
});

test("a source change during a long read saves the returned pages without verification or TMDB export", async () => {
  const calls = [];
  let savedSnapshot;
  const result = await harness().runTraktSync({ request: async body => {
    calls.push(body);
    if (body.step === "start") return startReply;
    if (body.step === "batch" && body.resource === "history") return {
      ...batchAt([pageAt(1, { pageCount: 80, itemCount: 80, recordCount: 1 })]),
      partial: true,
      sourceSnapshot: {
        version: 1, accountId: startReply.accountId, activitiesHash: startReply.activitiesHash,
        snapshotAt: "2026-12-06T00:00:00Z", complete: false, stable: false, partial: true,
      },
    };
    throw new Error("sync should stop after the partial snapshot");
  }, applyImport: async payload => {
    savedSnapshot = payload.sourceSnapshot;
    return { stored: true };
  }, exportTmdb: () => assert.fail("partial source must not update TMDB") });
  assert.equal(savedSnapshot.complete, false);
  assert.equal(result.partial, true);
  assert.equal(calls.some(call => call.step === "verify"), false);
  assert.equal(calls.some(call => call.step === "complete"), false);
});

test("unchanged activity performs no import and no completion write", async () => {
  const calls = [];
  const result = await harness().runTraktSync({ request: async body => { calls.push(body); return { unchanged: true }; }, applyImport: () => assert.fail("must not save unchanged data") });
  assert.equal(result.unchanged, true);
  assert.equal(calls.length, 1);
});

test("manual retry can request a full refresh when TMDB metadata has recovered", async () => {
  await harness().runTraktSync({ force: true, request: async body => {
    assert.equal(body.step, "start");
    assert.equal(body.force, true);
    return { unchanged: true };
  }, applyImport: () => assert.fail("must not save unchanged data") });
});

test("a failed history batch does not import a partial history or acknowledge completion", async () => {
  const calls = [];
  await assert.rejects(harness().runTraktSync({ request: async body => {
    calls.push(body);
    if (body.step === "start") return startReply;
    if (body.step === "batch" && body.resource === "history") throw new Error("synthetic network failure");
    return batchAt([pageAt(body.page)]);
  }, applyImport: () => assert.fail("partial data must not save") }), /synthetic network failure/);
  assert.equal(calls.some(call => call.step === "complete"), false);
});

test("cloud verification failure leaves the sync unacknowledged and retryable", async () => {
  const calls = [];
  await assert.rejects(harness().runTraktSync({ request: async body => {
    calls.push(body);
    return body.step === "start" ? startReply : body.step === "verify" ? verification() : batchAt([pageAt(body.page)]);
  }, applyImport: async () => { throw new Error("verification failed"); } }), /verification failed/);
  assert.equal(calls.some(call => call.step === "complete"), false);
});

test("cancelling after a save prevents completion from advancing the activity marker", async () => {
  const calls = [];
  const controller = new AbortController();
  await assert.rejects(harness().runTraktSync({ signal: controller.signal, request: async body => {
    calls.push(body);
    return body.step === "start" ? startReply : body.step === "verify" ? verification() : batchAt([pageAt(body.page)]);
  }, applyImport: async () => { controller.abort(); return {}; } }), { name: "AbortError" });
  assert.equal(calls.some(call => call.step === "complete"), false);
});

test("missing pagination or malformed payload never passes verification", async () => {
  await assert.rejects(harness().runTraktSync({ request: async body => body.step === "start" ? startReply : { payload: { consultations: [], watchCheckins: [] } }, applyImport: () => assert.fail("must reject incomplete data") }), /数据不完整/);
});

test("changing pagination totals aborts before apply, verification and completion", async () => {
  const calls = [];
  await assert.rejects(harness().runTraktSync({ request: async body => {
    calls.push(body);
    if (body.step === "start") return startReply;
    if (body.step === "batch" && body.resource === "history") return batchAt([
      pageAt(1, { pageCount: 3, itemCount: 41, recordCount: 20 }),
      pageAt(2, { pageCount: 2, itemCount: 40, recordCount: 20 }),
    ]);
    return batchAt([pageAt(body.page)]);
  }, applyImport: () => assert.fail("changing source must not apply") }), /分页读取期间发生变化/);
  assert.equal(calls.some(call => ["verify", "complete"].includes(call.step)), false);
});

test("a changed final total needs server reconciliation and an exact accumulated count", async () => {
  for (const scenario of ["unverified", "wrong count", "wrong page"]) {
    const calls = [];
    await assert.rejects(harness().runTraktSync({ request: async body => {
      calls.push(body);
      if (body.step === "start") return startReply;
      return batchAt([
        pageAt(1, { pageCount: 3, itemCount: 250, recordCount: 100 }),
        pageAt(2, { pageCount: 3, itemCount: 250, recordCount: 100 }),
        pageAt(3, { pageCount: scenario === "wrong page" ? 4 : 3, itemCount: scenario === "wrong count" ? 260 : 259,
          recordCount: 59, paginationReconciled: scenario !== "unverified" }),
      ]);
    }, applyImport: () => assert.fail("unverified source must not apply") }), /分页读取期间发生变化/);
    assert.equal(calls.some(call => ["verify", "complete"].includes(call.step)), false);
  }
});

test("a pagination change saves its pages and retries the full sync from a fresh snapshot", async () => {
  const calls = [];
  const appliedSnapshots = [];
  let starts = 0;
  const result = await harness().runTraktSync({ request: async body => {
    calls.push(body);
    if (body.step === "start") { starts++; return { ...startReply, syncId: `sync-${starts}` }; }
    if (body.step === "batch" && body.resource === "history" && starts === 1) return {
      ...batchAt([pageAt(1, { pageCount: 2, itemCount: 2, recordCount: 1 })]),
      partial: true,
      sourceSnapshot: {
        version: 1, accountId: startReply.accountId, activitiesHash: startReply.activitiesHash,
        snapshotAt: "2026-12-06T00:00:00Z", mode: "full", complete: false, stable: false,
        partial: true, reason: "pagination_changed",
      },
    };
    if (body.step === "verify") return verification();
    if (body.step === "complete") return { completed: true };
    return batchAt([pageAt(body.page)]);
  }, applyImport: async payload => {
    appliedSnapshots.push(payload.sourceSnapshot.complete);
    return { stored: true };
  } });
  assert.equal(starts, 2);
  assert.deepEqual(appliedSnapshots, [false, true]);
  assert.equal(result.imported, true);
  assert.equal(result.partial, undefined);
  assert.equal(result.automaticRetries, 1);
  assert.equal(calls.filter(call => call.step === "complete").length, 1);
});

test("a failed automatic retry preserves the original error and reports the earlier save", async () => {
  const failure = Object.assign(new Error("Trakt 请求过于频繁，请稍后重试。"), { code: "rate_limit" });
  const events = [];
  await assert.rejects(harness().runTraktSync({
    request: async body => {
      if (body.step === "start") {
        if (events.length) throw failure;
        return startReply;
      }
      if (body.step === "batch") return batchAt([pageAt(1)], {
        partial: true,
        sourceSnapshot: { ...verification().sourceSnapshot, complete: false, stable: false, reason: "source_changed" },
      });
      assert.fail(body.step);
    },
    applyImport: async () => { events.push("saved"); },
    onPartialSaved: () => events.push("reported"),
  }), error => error === failure);
  assert.deepEqual(events, ["saved", "reported"]);
});

test("repeated pagination changes stop after two automatic retries without acknowledging completion", async () => {
  const calls = [];
  let starts = 0;
  let saves = 0;
  const result = await harness().runTraktSync({ request: async body => {
    calls.push(body);
    if (body.step === "start") { starts++; return { ...startReply, syncId: `sync-${starts}` }; }
    if (body.step === "batch" && body.resource === "history") return {
      ...batchAt([pageAt(1, { pageCount: 2, itemCount: 2, recordCount: 1 })]),
      partial: true,
      sourceSnapshot: {
        version: 1, accountId: startReply.accountId, activitiesHash: startReply.activitiesHash,
        snapshotAt: "2026-12-06T00:00:00Z", mode: "full", complete: false, stable: false,
        partial: true, reason: "pagination_changed",
      },
    };
    return batchAt([pageAt(body.page)]);
  }, applyImport: async () => { saves++; return { stored: true }; } });
  assert.equal(starts, 3);
  assert.equal(saves, 3);
  assert.equal(result.partial, true);
  assert.equal(result.automaticRetries, 2);
  assert.equal(calls.some(call => ["verify", "complete"].includes(call.step)), false);
});

test("an unstable verification returns an additive snapshot without source deletion or completion", async () => {
  const calls = [];
  let saved = false;
  const result = await harness().runTraktSync({ request: async body => {
    calls.push(body);
    if (body.step === "start") return startReply;
    if (body.step === "verify") return {
      partial: true,
      sourceSnapshot: { ...verification().sourceSnapshot, complete: false, stable: false },
    };
    return batchAt([pageAt(body.page)]);
  }, applyImport: async payload => {
    assert.equal(payload.sourceSnapshot.complete, false);
    assert.equal(payload.sourceSnapshot.stable, false);
    saved = true;
    return { stored: true };
  }, exportTmdb: () => assert.fail("partial source must not update TMDB") });
  assert.equal(saved, true);
  assert.equal(result.partial, true);
  assert.equal(calls.some(call => call.step === "complete"), false);
});

test("an in-flight Trakt change is retried once from a fresh stable snapshot", async () => {
  const calls = [];
  let starts = 0;
  let changed = true;
  let saved = 0;
  const result = await harness().runTraktSync({
    request: async body => {
      calls.push(body);
      if (body.step === "start") { starts++; return startReply; }
      if (body.step === "batch" && body.resource === "history" && changed) {
        changed = false;
        throw Object.assign(new Error("Trakt 记录在读取期间发生变化"), { code: "source_changed" });
      }
      if (body.step === "verify") return verification();
      if (body.step === "complete") return { completed: true };
      return batchAt([pageAt(body.page)]);
    },
    applyImport: async () => { saved++; return {}; },
  });
  assert.equal(starts, 2);
  assert.equal(saved, 1);
  assert.equal(result.imported, true);
  assert.equal(calls.at(-1).step, "complete");
});

test("only a complete stable manifest for the same source account may reach apply", async () => {
  for (const change of [{ stable: false }, { complete: false, stable: true }, { accountId: "trakt:another-account" }, { resources: {} }]) {
    await assert.rejects(harness().runTraktSync({ request: async body => {
      if (body.step === "start") return startReply;
      if (body.step === "verify") return { sourceSnapshot: { ...verification().sourceSnapshot, ...change } };
      return batchAt([pageAt(body.page)]);
    }, applyImport: () => assert.fail("unverified source must not apply absence changes") }), /完整性核对未通过/);
  }
});

test("a changing source is applied as an incomplete snapshot and never acknowledged as complete", async () => {
  const calls = [];
  let saved;
  const result = await harness().runTraktSync({ request: async body => {
    calls.push(body);
    if (body.step === "start") return startReply;
    if (body.step === "verify") return {
      partial: true,
      sourceSnapshot: { ...verification().sourceSnapshot, complete: false, stable: false },
    };
    return batchAt([pageAt(body.page)]);
  }, applyImport: async payload => {
    saved = payload.sourceSnapshot;
    return { stored: true };
  }, exportTmdb: () => assert.fail("partial source must not update TMDB") });
  assert.equal(saved.complete, false);
  assert.equal(saved.stable, false);
  assert.equal(result.partial, true);
  assert.equal(result.pendingReconcile, true);
  assert.equal(calls.some(call => call.step === "complete"), false);
});

test("a completion receipt for a different Trakt account cannot start an export", async () => {
  let exports = 0;
  await assert.rejects(harness().runTraktSync({
    request: async body => {
      if (body.step === "start") return startReply;
      if (body.step === "verify") return verification();
      if (body.step === "complete") return { completed: true, ...receipt, accountId: "trakt:other" };
      return batchAt([pageAt(body.page)]);
    },
    applyImport: async () => ({ stored: true }),
    exportTmdb: async () => { exports++; },
  }), /账号/);
  assert.equal(exports, 0);
});

test("TMDB export runs after durable import and completion and fails independently", async () => {
  let saved = false;
  let completed = false;
  let exportTime;
  const value = await harness().runTraktSync({ request: async body => {
    if (body.step === "start") return startReply;
    if (body.step === "verify") return verification();
    if (body.step === "complete") { assert.equal(saved, true); completed = true; return { completed: true, ...receipt }; }
    return batchAt([pageAt(body.page)]);
  }, applyImport: async () => { saved = true; return { stored: true }; }, exportTmdb: async details => {
    exportTime = details.lastSyncedAt;
    assert.equal(completed, true);
    assert.equal(details.payload.sourceSnapshot.accountId, startReply.accountId);
    throw new Error("TMDB temporarily unavailable");
  } });
  assert.equal(value.stored, true);
  assert.equal(exportTime, receipt.lastSyncedAt);
  assert.equal(value.lastSyncedAt, receipt.lastSyncedAt);
  assert.equal(value.imported, true);
  assert.equal(value.tmdb.ok, false);
});

test("unchanged Trakt activity still retries export from saved source", async () => {
  let exported = false;
  const value = await harness().runTraktSync({ request: async () => ({ unchanged: true, ...receipt }),
    applyImport: () => assert.fail("unchanged source must not import"), exportTmdb: async details => {
      assert.equal(details.lastSyncedAt, receipt.lastSyncedAt);
      assert.equal(details.accountId, startReply.accountId);
      assert.equal(details.payload, undefined);
      exported = true;
      return { ok: true, exported: 2, failed: 0 };
    } });
  assert.equal(exported, true);
  assert.equal(value.unchanged, true);
  assert.equal(value.lastSyncedAt, receipt.lastSyncedAt);
  assert.equal(value.tmdb.exported, 2);
});

test("changing workbench session while reading cloud prevents all local and cloud writes", async () => {
  const { context, state } = createWatchPageHarness({}, {
    onRead: (_state, app) => { app.currentSession.current = null; },
  });
  await assert.rejects(context.applyTraktSync({ consultations: [], watchCheckins: [] }), /登录状态已改变/);
  assert.equal(state.writes.length, 0);
  assert.equal(state.localWrites.length, 0);
});

test("large merged watch state is compressed before upload", async () => {
  const body = "x".repeat(4 * 1024 * 1024);
  const { context, state } = createWatchPageHarness({
    consultations: [{ id: "large", title: "Large", body }],
    watchCheckins: [],
  });
  await context.saveWatchCloudState(context.currentSession.current);
  assert.equal(state.encodedPosts, 1);
  assert.equal(state.writes[0].items.consultations[0].body.length, body.length);
});

function applyHarness(initial, verify = value => value) {
  return createWatchPageHarness(initial, { verify }).context;
}

const ratedMovie = {
  id: "local-movie", title: "评分测试", type: "电影", tmdbId: 20, tmdbMediaType: "movie",
  status: "想看的剧", rating: "7", traktRating: { source: "Trakt", rating: 7, ratedAt: "2020-01-01T00:00:00Z" },
  traktRatingApplied: "7", updatedAt: 1,
};
const newRating = { ...ratedMovie, id: "trakt-movie-20", rating: "8", traktRating: { source: "Trakt", rating: 8, ratedAt: "2020-02-01T00:00:00Z" }, traktRatedAt: "2020-02-01T00:00:00Z" };

test("a ratings-only sync rejects a successful write response when cloud still holds the old rating", async () => {
  const initial = { consultations: [ratedMovie], watchCheckins: [] };
  const context = applyHarness(initial, cloud => ({ ...cloud, consultations: [ratedMovie] }));
  await assert.rejects(context.applyTraktSync({ consultations: [newRating], watchCheckins: [] }), /云端保存核对未完成/);
});

test("cloud verification checks the displayed status and applied rating snapshots", async () => {
  for (const field of ["status", "traktRatingApplied"]) {
    const context = applyHarness({ consultations: [ratedMovie], watchCheckins: [] }, cloud => {
      cloud.consultations[0][field] = field === "status" ? "已归档" : "corrupted";
      return cloud;
    });
    await assert.rejects(context.applyTraktSync({ consultations: [newRating], watchCheckins: [] }), /云端保存核对未完成/);
  }
});

test("cloud verification preserves seasonal and episode ratings, including their source dates", async () => {
  const incoming = { ...newRating, seasonRatings: { "2": "7" }, traktSeasonRatingsApplied: { "2": "7" },
    traktSeasonRatings: { "100": { rating: 7, ratedAt: "2020-03-01T00:00:00Z", mappedSeason: 2 } },
    traktEpisodeRatings: { "200": { rating: 6, ratedAt: "2020-04-01T00:00:00Z", mappedSeason: 2, mappedEpisode: 1 } } };
  for (const field of ["seasonRatings", "traktSeasonRatingsApplied", "traktSeasonRatings", "traktEpisodeRatings"]) {
    const context = applyHarness({ consultations: [], watchCheckins: [] }, cloud => {
      cloud.consultations[0][field] = {};
      return cloud;
    });
    await assert.rejects(context.applyTraktSync({ consultations: [incoming], watchCheckins: [] }), /云端保存核对未完成/);
  }
});

test("history IDs must be unique and retain their title, mapped season, and original viewing date", async () => {
  const title = { id: "trakt-tv-10", title: "位置测试", type: "电视剧", tmdbId: 10, tmdbMediaType: "tv", seasonProgress: { "2": [1] } };
  const record = { id: "trakt-tv-10-2", consultationId: title.id, mode: "season", type: "电视剧", season: "2", traktHistory: [
    { id: "100", watchedAt: "2020-01-02T01:00:00Z", season: 1, episode: 1, mappedSeason: 2, mappedEpisode: 1 },
  ] };
  const corruptions = [
    cloud => { cloud.watchCheckins[0].mode = "trakt-unmapped"; },
    cloud => { cloud.watchCheckins[0].season = "1"; },
    cloud => { cloud.watchCheckins[0].consultationId = "other-title"; },
    cloud => { cloud.watchCheckins[0].traktHistory[0].watchedAt = "2021-01-02T01:00:00Z"; },
    cloud => { cloud.watchCheckins.push(structuredClone(cloud.watchCheckins[0])); },
  ];
  for (const corrupt of corruptions) {
    const context = applyHarness({ consultations: [], watchCheckins: [] }, cloud => { corrupt(cloud); return cloud; });
    await assert.rejects(context.applyTraktSync({ consultations: [title], watchCheckins: [record] }), /云端保存核对未完成/);
  }
});

test("a newer manual edit can coexist with verified Trakt source ratings", async () => {
  const context = applyHarness({ consultations: [ratedMovie], watchCheckins: [] }, cloud => {
    Object.assign(cloud.consultations[0], { rating: "9", status: "已归档", review: "新写的笔记", updatedAt: Date.now() + 10000 });
    return cloud;
  });
  const result = await context.applyTraktSync({ consultations: [newRating], watchCheckins: [] });
  assert.equal(result.summary.matchedTitles, 1);
});

test("a stale cloud read after save is retried with a fresh snapshot", async () => {
  const title = { id: "trakt-tv-10", title: "回读测试", type: "电视剧", tmdbId: 10, tmdbMediaType: "tv", seasonProgress: { "2": [1] } };
  const record = { id: "trakt-tv-10-2", consultationId: title.id, mode: "season", type: "电视剧", season: "2", traktHistory: [
    { id: "100", watchedAt: "2020-01-02T01:00:00Z", season: 1, episode: 1, mappedSeason: 2, mappedEpisode: 1 },
  ] };
  let staleReadReturned = false;
  const { context } = createWatchPageHarness({ consultations: [], watchCheckins: [] }, {
    onRead: state => {
      if (state.writes.length && !staleReadReturned) {
        staleReadReturned = true;
        return { items: { consultations: [], watchCheckins: [] }, revision: 0 };
      }
    },
  });
  const result = await context.applyTraktSync({ consultations: [title], watchCheckins: [record] });
  assert.equal(staleReadReturned, true);
  assert.equal(result.summary.addedHistory, 1);
});

test("ordinary cloud refresh retains paused and archived titles after Trakt viewing history is added", () => {
  const context = harness();
  const workbench = fs.readFileSync(path.join(root, "app/page.jsx"), "utf8");
  const start = workbench.indexOf("function syncConsultationStatusFromWatchCheckins(");
  const end = workbench.indexOf("\nfunction normalizeDeletedTmdbWatchlist(", start);
  Object.assign(context, {
    mediaAliasKeys: item => [item.id], tmdbMediaType: item => item.type === "电影" ? "movie" : "tv",
    itemUpdatedAt: item => item.updatedAt || 0,
    hasCompleteEpisodeSet: (episodes, count) => new Set(episodes).size === count,
  });
  vm.runInContext(workbench.slice(start, end), context);
  for (const status of ["暂停/弃剧", "已归档"]) {
    for (const type of ["电影", "电视剧"]) {
      const title = { id: "local-title", type, status, seasons: [{ seasonNumber: 1, episodeCount: 1 }] };
      const record = { consultationId: title.id, type, mode: type === "电影" ? "movie" : "season", season: "1", episodes: [1], episodeCount: 1 };
      assert.equal(context.syncConsultationStatusFromWatchCheckins([title], [record])[0].status, status);
    }
  }
});

test("ordinary cloud merge does not resurrect matched events from an older device or discard same-group rewatches", () => {
  const context = harness();
  const workbench = fs.readFileSync(path.join(root, "app/page.jsx"), "utf8");
  const start = workbench.indexOf("function mergeById(");
  const end = workbench.indexOf("\nfunction normalizePetSupplies(", start);
  Object.assign(context, { readStorage: () => [], syncDeletedKey: name => `deletedIds:${name}`, itemUpdatedAt: item => Number(item?.updatedAt) || 0 });
  vm.runInContext(workbench.slice(start, end), context);
  const event = { id: "100", watchedAt: "2020-01-02T01:00:00Z", episode: 1 };
  const mapped = { id: "mapped", consultationId: "title", source: "Trakt", mode: "season", season: "2", traktHistory: [event], updatedAt: 2 };
  const unmapped = { ...mapped, id: "unmapped", mode: "trakt-unmapped", season: "", updatedAt: 1 };
  const result = context.mergeSyncedItems("watchCheckins", [unmapped], [mapped], {});
  assert.deepEqual(Array.from(result, record => record.mode), ["season"]);
  assert.equal(result[0].traktHistory.length, 1);
  const otherDevice = { ...mapped, updatedAt: 1, traktHistory: [{ ...event, id: "101" }] };
  const repeated = context.mergeSyncedItems("watchCheckins", [otherDevice], [mapped], {});
  assert.deepEqual(Array.from(repeated[0].traktHistory, entry => entry.id).sort(), ["100", "101"]);
  const deletedMapped = context.mergeSyncedItems("watchCheckins", [unmapped], [mapped], { "deletedIds:watchCheckins": [mapped.id] });
  assert.equal(deletedMapped.length, 1);
  assert.equal(deletedMapped[0].mode, "season");
  assert.equal(deletedMapped[0].traktHistory[0].excluded, true);
  assert.equal(deletedMapped[0].traktHidden, true);
});
