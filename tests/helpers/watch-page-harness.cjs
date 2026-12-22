const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const fflate = require("fflate");
const root = path.resolve(__dirname, "../..");
const page = fs.readFileSync(path.join(root, "app/page.jsx"), "utf8");
const clone = value => structuredClone(value);

function functionSource(name) {
  const start = page.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `Page function ${name} must exist`);
  const indent = page.slice(page.lastIndexOf("\n", start) + 1, start).match(/^\s*/)[0];
  const end = `\n${indent}}`;
  return `${page.slice(start - 6, start) === "async " ? "async " : ""}${page.slice(start, page.indexOf(end, start) + end.length)}`;
}

function createWatchPageHarness(initial = {}, options = {}) {
  const state = {
    local: clone(initial), cloud: clone(initial), revision: 0,
    reads: 0, postAttempts: 0, writes: [], localWrites: [], restored: [],
    accountId: "personal-workbench",
  };
  const context = vm.createContext({
    ...fflate, Blob, Buffer, Date, Map, Set, AbortController, AbortSignal, setTimeout, clearTimeout,
    crypto: { randomUUID: () => "test-record" },
    currentSession: { current: { user: { id: "personal-workbench" } } },
    cloudCollectionSaveRef: { current: {} },
    activeAccountId: () => state.accountId,
    readStorage: (name, fallback) => state.local[name] ?? fallback,
    writeStorage: (name, value) => {
      options.onLocalWrite?.(name, value, state);
      state.local[name] = clone(value);
      state.localWrites.push({ name, value: clone(value) });
    },
    consultations: clone(initial.consultations || []), watchCheckins: clone(initial.watchCheckins || []),
    setConsultations: value => { context.consultations = clone(value); state.restored.push({ name: "consultations", value: clone(value) }); },
    setWatchCheckins: value => { context.watchCheckins = clone(value); state.restored.push({ name: "watchCheckins", value: clone(value) }); },
    setSyncStatus: value => { state.status = value; }, nowText: () => "test", todayKey: () => "2026-12-06",
    fetch: async (url, request = {}) => {
      assert.equal(url, "/api/sync", "The page harness must never access a real API");
      const userId = request.headers["X-Workbench-Account"];
      const reply = (status, payload) => ({ ok: status >= 200 && status < 300, status, json: async () => clone(payload) });
      if (request.method !== "POST") {
        state.reads++;
        let items = clone(state.cloud), revision = state.revision;
        const override = await options.onRead?.(state, context);
        if (override) { items = override.items ?? items; revision = override.revision ?? revision; }
        if (state.writes.length && options.verify) items = options.verify(items, state);
        return reply(200, { userId, items, revision });
      }
      state.postAttempts++;
      const wireBody = JSON.parse(request.body);
      if (wireBody.watchEncoding) state.encodedPosts = (state.encodedPosts || 0) + 1;
      const body = wireBody.watchEncoding
        ? { items: context.decodeSyncPayload(wireBody.watchItems), expectedRevision: wireBody.expectedRevision }
        : wireBody;
      const override = await options.onWrite?.(body, state, context);
      if (override) return reply(override.status, override.payload || {});
      if (body.items && body.expectedRevision !== state.revision) return reply(409, { code: "SYNC_CONFLICT" });
      state.cloud = { ...state.cloud, ...(body.items || { [body.name]: body.value }) };
      state.revision++;
      state.writes.push(clone(body));
      return reply(200, { revision: state.revision });
    },
  });
  context.tryWriteStorage = (name, value) => {
    try {
      context.writeStorage(name, value);
      return true;
    } catch {
      return false;
    }
  };
  vm.runInContext(fs.readFileSync(path.join(root, "lib/watch-sync-codec.js"), "utf8").replace(/^import .*;\r?\n/gm, "").replace(/export /g, ""), context);
  vm.runInContext(fs.readFileSync(path.join(root, "lib/watch-import.js"), "utf8").replace(/export /g, ""), context);
  vm.runInContext(fs.readFileSync(path.join(root, "lib/trakt-client.js"), "utf8").replace(/^import .*;\r?\n/gm, "").replace(/export /g, ""), context);
  const helpers = [
    "hasChineseText", "mediaTitle", "syncDeletedKey", "itemUpdatedAt", "stampItems", "mergeById", "mergeConsultations",
    "uniqueIds", "readDeletedIds", "mergeDeletedIds", "mergeSyncedItems", "mediaKind", "tmdbMediaType", "tmdbItemKey",
    "consultationKey", "hasCompleteEpisodeSet", "mediaAliasKeys", "watchStatusRank", "mergeConsultationRecord",
    "canMergeConsultations", "dedupeConsultations", "syncConsultationStatusFromWatchCheckins", "normalizeDeletedTmdbWatchlist",
    "sanitizeConsultations", "filterDeletedTmdbConsultations", "mergeTmdbFields", "isDeletedTmdbItem", "dedupeWatchCheckins", "watchCheckinIdentity", "upsertWatchCheckin",
  ];
  vm.runInContext(helpers.map(functionSource).join("\n"), context);
  vm.runInContext(page.slice(page.indexOf("async function loadCloudItems("), page.indexOf("\nfunction StatButton(")), context);
  vm.runInContext(["applyTraktSync", "exportTraktToTmdb"].map(functionSource).join("\n"), context);
  return { context, state };
}

function installLocalWatchActions(context, state) {
  context.session = null;
  context.syncedCollections = ["consultations", "watchCheckins"];
  context.cloudCollectionSaveRef = { current: {} };
  context.petSupplies = {};
  context.setPetSupplies = update => { context.petSupplies = typeof update === "function" ? update(context.petSupplies) : update; };
  context.setPetAction = value => { state.petAction = clone(value); };
  vm.runInContext(page.match(/const defaultPetSupplies = .*;/)[0], context);
  vm.runInContext(["persist", "normalizePetSupplies", "changePetSupply", "rewardPetOnce", "rewardWatchedMovie", "checkinWatchItem", "deleteWatchCheckin", "deleteConsultation"].map(functionSource).join("\n"), context);
}

function visibleWatchState(context) {
  context.useMemo = read => read();
  const start = page.indexOf("  const visibleConsultations = useMemo(");
  const end = page.indexOf("\n  function persist(", start);
  assert.ok(start > 0 && end > start);
  return vm.runInContext(`(() => { ${page.slice(start, end)}; return { consultations: visibleConsultations, watchCheckins: visibleWatchCheckins }; })()`, context);
}

module.exports = { createWatchPageHarness, functionSource, installLocalWatchActions, visibleWatchState };
