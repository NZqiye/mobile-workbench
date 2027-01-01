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
    "persist", "saveCinemaTicket", "restoreCinemaTickets", "deleteCinemaTicket",
  ].map(functionSource).join("\n"), context);
  context.cinemaTickets = state.local.cinemaTickets || [];
  context.setCinemaTickets = tickets => { context.cinemaTickets = structuredClone(tickets); };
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

test("signed-in ledger edits and imports stay local across automatic and manual sync", async () => {
  const api = harness();
  const { context, state } = device(api, { notes: [{ id: "synced-note" }] });
  vm.runInContext(["saveLedgerEntry", "importLedgerEntries"].map(functionSource).join("\n"), context);
  context.setLedgerRecords = records => { context.ledgerRecords = structuredClone(records); };
  context.localStorage.getItem = key => JSON.stringify(state.local[key]) ?? null;
  const entry = { id: "private-id", date: "2027-01-01", type: "expense", category: "AI支出", cents: 3900, account: "现金", note: "private-note" };
  context.saveLedgerEntry(entry);
  context.importLedgerEntries([{ ...entry, id: "private-import", note: "CSV-only" }]);
  await context.syncFromCloud();
  context.saveLedgerEntry({ ...entry, cents: 4000 });
  context.applyCloud({ ledgerRecords: [{ id: "remote" }] });
  await context.syncAll();
  assert.doesNotMatch(state.status, /失败/);
  assert.equal(state.local.ledgerRecords[0].cents, 4000);
  assert.equal(state.local.ledgerRecords[1].note, "CSV-only");
  assert.deepEqual(context.ledgerRecords, state.local.ledgerRecords);
  context.saveLedgerEntry({ id: entry.id, deleted: true });
  context.saveLedgerEntry({ id: "private-import", deleted: true });
  assert.deepEqual(state.local.ledgerRecords, []);
  await context.syncAll();
  assert.doesNotMatch(JSON.stringify(state.writes), /ledgerRecords|private-id|private-note|private-import|CSV-only/);
  state.local.ledgerRecords.push(entry);
  assert.throws(() => context.importLedgerEntries([{ ...entry, id: "stale-import" }]), /本机账单有变化/);
  assert.deepEqual(ids(state.local.ledgerRecords), [entry.id]);
  const { items } = await (await api.read()).json();
  assert.deepEqual(ids(items.notes), ["synced-note"]);
  assert.equal(items.ledgerRecords, undefined);
});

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

test("two devices keep separate tickets for one film and delete only the chosen screening", async () => {
  const api = harness();
  const first = device(api, {});
  const second = device(api, {});
  const film = { title: "电影", tmdbId: 157336, date: "2026-12-13" };
  first.context.saveCinemaTicket({ ...film, id: "early", time: "12:30", updatedAt: 1 });
  second.context.saveCinemaTicket({ ...film, id: "late", time: "20:00", updatedAt: 2 });
  await Promise.all([first, second].map(device => vm.runInContext("cloudWriteQueue", device.context)));
  await first.context.syncAll();
  assert.deepEqual(ids(first.context.cinemaTickets), ["early", "late"]);
  first.context.saveCinemaTicket({ ...film, id: "late", time: "20:00", format: "IMAX 3D", updatedAt: 3 });
  first.context.deleteCinemaTicket("early");
  await vm.runInContext("cloudWriteQueue", first.context);
  await second.context.syncAll();
  for (const cache of [first.state.local, second.state.local, (await (await api.read()).json()).items]) {
    assert.deepEqual(ids(cache.cinemaTickets.filter(item => !item.deleted)), ["late"]);
    assert.equal(cache.cinemaTickets.find(item => item.id === "late").format, "IMAX 3D");
    assert.deepEqual(Object.keys(cache.cinemaTickets.find(item => item.deleted)).sort(), ["deleted", "id", "updatedAt"]);
  }
});

test("a second device syncing old deletions keeps a restored ticket and other deletions", async () => {
  const api = harness();
  const film = { title: "电影", tmdbId: 157336, date: "2026-12-13", updatedAt: 1 };
  const backup = [{ ...film, id: "early" }, { ...film, id: "late" }];
  const first = device(api, { cinemaTickets: backup });
  const second = device(api, {});
  await first.context.syncAll();
  await second.context.syncAll();
  first.context.deleteCinemaTicket("early");
  await vm.runInContext("cloudWriteQueue", first.context);
  await second.context.syncAll();
  assert.deepEqual(ids(second.context.cinemaTickets.filter(item => !item.deleted)), ["late"]);
  first.context.restoreCinemaTickets(backup);
  await vm.runInContext("cloudWriteQueue", first.context);
  assert.deepEqual(ids((await (await api.read()).json()).items.cinemaTickets.filter(item => !item.deleted)), ["early", "late"]);
  second.context.deleteCinemaTicket("late");
  await vm.runInContext("cloudWriteQueue", second.context);
  await second.context.syncAll();
  await first.context.syncAll();
  for (const cache of [first.state.local, second.state.local, (await (await api.read()).json()).items]) {
    assert.deepEqual(ids(cache.cinemaTickets.filter(item => !item.deleted)), ["early"]);
    assert.deepEqual(ids(cache.cinemaTickets.filter(item => item.deleted)), ["late"]);
  }
});

test("retrying offline ticket changes and importing a backup twice keeps newer seats and other screenings", async () => {
  const api = harness();
  const ticket = { id: "saved", title: "电影", seat: "8", updatedAt: 1 };
  let offline = false;
  const { context, state } = device(api, { cinemaTickets: [ticket] }, {
    beforeWrite: () => offline && Response.json({ error: "offline" }, { status: 500 }),
  });
  await context.syncAll();
  offline = true;
  context.deleteCinemaTicket(ticket.id);
  await vm.runInContext("cloudWriteQueue", context);
  assert.equal(state.writes.at(-1).status, 500);
  assert.equal(state.local.cinemaTickets[0].deleted, true);
  offline = false;
  await context.syncAll();
  assert.equal((await (await api.read()).json()).items.cinemaTickets[0].deleted, true);
  offline = true;
  context.restoreCinemaTickets([ticket]);
  context.saveCinemaTicket({ ...ticket, seat: "10" });
  context.saveCinemaTicket({ ...ticket, id: "other" });
  context.restoreCinemaTickets([ticket]);
  await vm.runInContext("cloudWriteQueue", context);
  offline = false;
  await context.syncAll();
  for (const cache of [state.local, (await (await api.read()).json()).items]) {
    assert.deepEqual(ids(cache.cinemaTickets), ["other", "saved"]);
    assert.equal(cache.cinemaTickets.find(item => item.id === ticket.id).seat, "10");
  }
});

test("a failed local ticket save or removal must leave the collection and cloud unchanged", async () => {
  const ticket = { id: "saved", title: "电影", updatedAt: 1 };
  const { context, state } = device(harness(), { cinemaTickets: [ticket] });
  context.writeStorage = () => { throw new Error("quota"); };
  assert.throws(() => context.saveCinemaTicket({ id: "new" }), /quota/);
  assert.throws(() => context.deleteCinemaTicket("saved"), /quota/);
  assert.throws(() => context.restoreCinemaTickets([{ id: "new" }]), /quota/);
  assert.deepEqual(context.cinemaTickets, [ticket]);
  assert.deepEqual(state.local.cinemaTickets, [ticket]);
  await vm.runInContext("cloudWriteQueue", context);
  assert.deepEqual(state.writes, []);
});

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
