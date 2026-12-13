const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createWatchPageHarness, functionSource } = require("./helpers/watch-page-harness.cjs");
const { harness, legacy } = require("./helpers/sync-harness.cjs");
const page = fs.readFileSync(path.join(__dirname, "../app/page.jsx"), "utf8");
const ids = records => records.map(item => item.id).sort();

function device(api, initial, options = {}) {
  const { context, state } = createWatchPageHarness(initial);
  const storage = new Map();
  Object.assign(context, {
    session: context.currentSession.current, Event, window: new EventTarget(), key: name => name,
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
    withDefaultChineseHolidays: items => items,
    normalizeAssetOrder: value => value, mergeAssetOrder: (local, remote) => remote ?? local ?? [],
    buildFundPortfolioFromCodes: () => [], normalizeFundPortfolio: items => items,
    indexTrackerItems: [], normalizeIndexTrackerItems: items => items,
  });
  for (const [setter] of functionSource("applyCloud").matchAll(/\bset[A-Z]\w*(?=\()/g)) {
    context[setter] ??= () => {};
  }
  vm.runInContext(page.match(/^const (syncedCollections|defaultPetSupplies|defaultAssets|legacyDefaultAssets|stockDefaultAssets|defaultWaterTarget) = .*;/gm).join("\n"), context);
  vm.runInContext([
    "normalizePetSupplies", "mergePetSupplies", "mergePetRewardHistory", "normalizeSavedAssets", "normalizeStockSymbol",
    "readAssetRecords", "cloudAssetRecords", "writeDeletedIds", "mergeCloudWithLocal", "applyCloud", "syncFromCloud", "syncAll", "persistDeletedIds",
  ].map(functionSource).join("\n"), context);
  context.fetch = async (url, request) => {
    assert.equal(url, "/api/sync");
    const owner = request.headers["X-Workbench-Account"];
    if (request.method !== "POST") {
      state.reads++;
      const response = await api.read(owner);
      options.afterRead?.(state);
      return response;
    }
    const body = JSON.parse(request.body);
    const override = await options.beforeWrite?.(body, state);
    const response = override || await api.write(body, owner);
    state.writes.push({ body, status: response.status });
    return response;
  };
  return { context, state };
}

for (const action of ["syncFromCloud", "syncAll"]) {
  test(`${action} batches offline changes and travel deletions, then skips unchanged writes`, async () => {
    const api = harness([legacy("travelRecords", [{ id: "deleted" }, { id: "kept" }])]);
    const { context, state } = device(api, {
      notes: [{ id: "note" }], plans: [{ id: "plan" }], travelRecords: [{ id: "local" }], "deletedIds:travelRecords": ["deleted"],
    });
    await context[action]();
    assert.doesNotMatch(state.status, /失败/);
    const ordinary = state.writes.filter(({ body }) => body.changes || body.compressedChanges);
    assert.equal(ordinary.length, 1);
    assert.equal(ordinary[0].status, 200);
    assert.equal(ordinary[0].body.expectedOrdinaryRevision, null);
    const { items } = await (await api.read()).json();
    for (const cache of [items, state.local]) {
      assert.deepEqual(ids(cache.notes), ["note"]);
      assert.deepEqual(ids(cache.plans), ["plan"]);
      assert.deepEqual(ids(cache.travelRecords), ["kept", "local"]);
      assert.deepEqual(cache["deletedIds:travelRecords"], ["deleted"]);
    }
    state.writes.length = 0;
    await context[action]();
    assert.doesNotMatch(state.status, /失败/);
    assert.deepEqual(state.writes, []);
  });
}

test("a racing device gets 409, rereads and retains notes and plans from both devices", async () => {
  const api = harness();
  const records = id => ({ notes: [{ id }], plans: [{ id }] });
  const second = device(api, records("second"));
  let raced = false;
  const first = device(api, records("first"), { beforeWrite: async body => {
    if (body.changes && !raced) {
      raced = true;
      await second.context.syncAll();
    }
  } });
  await first.context.syncAll();
  assert.doesNotMatch(first.state.status, /失败/);
  assert.deepEqual(first.state.writes.filter(entry => entry.body.changes).map(entry => entry.status), [409, 200]);
  const { items } = await (await api.read()).json();
  for (const cache of [items, first.state.local]) {
    assert.deepEqual(ids(cache.notes), ["first", "second"]);
    assert.deepEqual(ids(cache.plans), ["first", "second"]);
  }
});

test("a failed save retains offline edits and allows manual retry", async () => {
  const api = harness();
  let fail = true;
  const { context, state } = device(api, { notes: [{ id: "offline" }] }, {
    beforeWrite: body => fail && body.changes && Response.json({ error: "offline" }, { status: 500 }),
  });
  await context.syncFromCloud();
  assert.match(state.status, /失败.*offline/);
  assert.deepEqual(ids(state.local.notes), ["offline"]);
  fail = false;
  await context.syncAll();
  assert.doesNotMatch(state.status, /失败/);
  assert.deepEqual(ids((await (await api.read()).json()).items.notes), ["offline"]);
});

test("switching accounts during the initial read prevents local and cloud writes", async () => {
  const api = harness([legacy("notes", [{ id: "private" }])]);
  const { context, state } = device(api, {}, { afterRead: current => { current.accountId = "test-workbench"; } });
  await context.syncFromCloud();
  assert.equal(state.reads, 1);
  assert.deepEqual(state.localWrites, []);
  assert.deepEqual(state.writes, []);
  assert.doesNotMatch(state.status, /完成|已连接/);
});

test("a combined GET accepts ordinary and watch snapshots of 17 MiB each", async () => {
  const api = harness();
  const { context } = device(api, {});
  const content = "x".repeat(17 * 1024 * 1024);
  const compressedChanges = context.encodeSyncPayload({ notes: [{ id: "note", content }] });
  const watchItems = context.encodeSyncPayload({ consultations: [{ id: "movie", content }], watchCheckins: [] });
  assert.equal((await api.write({ compressedChanges, expectedOrdinaryRevision: null })).status, 200);
  assert.equal((await api.write({ watchItems, watchEncoding: "gzip-base64", expectedRevision: null })).status, 200);
  const items = await context.loadCloudItems(context.session);
  assert.equal(items.notes[0].content.length, content.length);
  assert.equal(items.consultations[0].content.length, content.length);
});

test("individual collection saves merge records after a competing device commits", async () => {
  const api = harness();
  const second = device(api, {});
  let raced = false;
  const first = device(api, {}, { beforeWrite: async body => {
    if (body.changes && !raced) {
      raced = true;
      await second.context.saveCloudItem(second.context.session, "notes", [{ id: "second", updatedAt: 2 }]);
    }
  } });
  await first.context.saveCloudItem(first.context.session, "notes", [{ id: "first", updatedAt: 1 }]);
  assert.deepEqual(first.state.writes.map(entry => entry.status), [409, 200]);
  assert.deepEqual(ids((await (await api.read()).json()).items.notes), ["first", "second"]);
});

test("concurrent individual deletions retain markers from both devices", async () => {
  const api = harness();
  const second = device(api, {});
  let raced = false;
  const first = device(api, {}, { beforeWrite: async body => {
    if (body.changes && !raced) {
      raced = true;
      second.context.persistDeletedIds("notes", ["second"]);
      await vm.runInContext("cloudWriteQueue", second.context);
    }
  } });
  first.context.persistDeletedIds("notes", ["first"]);
  await vm.runInContext("cloudWriteQueue", first.context);
  assert.deepEqual(first.state.writes.map(entry => entry.status), [409, 200]);
  const { items } = await (await api.read()).json();
  assert.deepEqual(items["deletedIds:notes"].sort(), ["first", "second"]);
});

test("restoring a deleted holiday clears its marker and retains another device deletion", async () => {
  const api = harness([legacy("deletedIds:anniversaries", ["holiday", "old", "remote"])]);
  const { context } = device(api, { "deletedIds:anniversaries": ["holiday", "old"] });
  context.persistDeletedIds("anniversaries", ["old"]);
  await vm.runInContext("cloudWriteQueue", context);
  const { items } = await (await api.read()).json();
  assert.deepEqual(items["deletedIds:anniversaries"].sort(), ["old", "remote"]);
});
