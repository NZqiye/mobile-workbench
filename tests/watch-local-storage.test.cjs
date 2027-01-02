const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const fflate = require("fflate");

const root = path.resolve(__dirname, "..");
const page = fs.readFileSync(path.join(root, "app/page.jsx"), "utf8");

function functionSource(name) {
  const start = page.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `Page function ${name} must exist`);
  const end = page.indexOf("\n}", start) + 2;
  return page.slice(start, end);
}

function pageFunctionSource(name) {
  const start = page.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `Page function ${name} must exist`);
  const indent = page.slice(page.lastIndexOf("\n", start) + 1, start).match(/^\s*/)[0];
  const end = `\n${indent}}`;
  return `${page.slice(start - 6, start) === "async " ? "async " : ""}${page.slice(start, page.indexOf(end, start) + end.length)}`;
}

function pageEffect(context, marker) {
  const markerIndex = page.indexOf(marker);
  const start = page.lastIndexOf("  useEffect(() => {", markerIndex);
  const end = page.indexOf("\n  }, [", markerIndex);
  assert.ok(markerIndex >= 0 && start >= 0 && end > start, `Effect containing ${marker} must exist`);
  let effect;
  context.useEffect = callback => { effect = callback; };
  vm.runInContext(`${page.slice(start, end)}\n  }, []);`, context);
  return effect;
}

const storageBytes = (name, value) => (String(name).length + String(value).length) * 2;

function storageHarness(maxBytes = 5 * 1024 * 1024) {
  const values = new Map();
  const attempts = [];
  const localStorage = {
    getItem: name => values.get(name) ?? null,
    removeItem: name => { values.delete(name); },
    setItem(name, value) {
      name = String(name);
      value = String(value);
      attempts.push({ name, value });
      let bytes = storageBytes(name, value);
      for (const [storedName, storedValue] of values) {
        if (storedName !== name) bytes += storageBytes(storedName, storedValue);
      }
      if (bytes > maxBytes) {
        throw Object.assign(new Error("quota exceeded"), { name: "QuotaExceededError" });
      }
      values.set(name, value);
    },
  };
  const context = vm.createContext({
    ...fflate,
    Buffer,
    Blob,
    Uint8Array,
    DataView,
    JSON,
    localStorage,
    window: {},
    activeAccountId: () => "personal-workbench",
    key: name => `qiyeworkbench:${name}`,
  });
  const codec = fs.readFileSync(path.join(root, "lib/watch-sync-codec.js"), "utf8")
    .replace(/^import .*;\r?\n/gm, "")
    .replace(/export /g, "");
  vm.runInContext(codec, context);
  vm.runInContext(`${functionSource("readStorage")}\n${functionSource("writeStorage")}\n${functionSource("tryWriteStorage")}`, context);
  const fillQuota = () => {
    const used = [...values].reduce((bytes, [name, value]) => bytes + storageBytes(name, value), 0);
    localStorage.setItem("quota-filler", "x".repeat((maxBytes - used - storageBytes("quota-filler", "")) / 2));
  };
  return { context, values, attempts, localStorage, fillQuota };
}

test("large Trakt watch history is compressed in localStorage and remains readable", () => {
  const { context, values } = storageHarness();
  const events = Array.from({ length: 30000 }, (_, index) => ({
    id: `event-${index}`,
    watchedAt: "2020-01-02T03:04:05.000Z",
    season: 2,
    episode: index % 12 + 1,
    mappingNote: "Trakt episode mapped to the matching TMDB season and episode. ".repeat(2),
  }));
  const records = [{ id: "history", title: "测试剧集", traktHistory: events }];
  const rawSize = Buffer.byteLength(JSON.stringify(records), "utf8");
  assert.ok(rawSize > 5 * 1024 * 1024, "fixture must exceed the browser quota");

  context.writeStorage("watchCheckins", records);

  const stored = JSON.parse(values.get("qiyeworkbench:watchCheckins"));
  assert.equal(stored.storageEncoding, "gzip-base64");
  assert.ok(Buffer.byteLength(values.get("qiyeworkbench:watchCheckins"), "utf8") < 5 * 1024 * 1024);
  const restored = context.readStorage("watchCheckins", []);
  assert.equal(restored[0].traktHistory.length, events.length);
  assert.deepEqual(JSON.parse(JSON.stringify(restored[0].traktHistory.at(-1))), events.at(-1));
});

test("large Trakt title metadata is compressed and restored without losing source ratings", () => {
  const { context, values } = storageHarness();
  const records = Array.from({ length: 2500 }, (_, index) => ({
    id: `title-${index}`,
    title: `Movie ${index}`,
    tmdbId: index + 1,
    summary: "Repeatable metadata and source ratings. ".repeat(30),
    traktEpisodeRatings: { "1": { rating: 8, sourceAccountId: "trakt:account-1" } },
  }));
  const storageKey = "qiyeworkbench:consultations";
  assert.ok(storageBytes(storageKey, JSON.stringify(records)) > 5 * 1024 * 1024);

  context.writeStorage("consultations", records);

  assert.equal(JSON.parse(values.get(storageKey)).storageEncoding, "gzip-base64");
  assert.deepEqual(JSON.parse(JSON.stringify(context.readStorage("consultations", []))), records);
});

test("plain existing watch history remains readable", () => {
  const { context, values } = storageHarness();
  const existing = [{ id: "old", traktHistory: [{ id: "event-old" }] }];
  values.set("qiyeworkbench:watchCheckins", JSON.stringify(existing));

  assert.deepEqual(JSON.parse(JSON.stringify(context.readStorage("watchCheckins", []))), existing);
  context.writeStorage("watchCheckins", existing);
  assert.equal(JSON.parse(values.get("qiyeworkbench:watchCheckins")).storageEncoding, undefined);
});

test("quota pressure retries a smaller watch history representation", () => {
  const { context, values } = storageHarness(150 * 1024);
  const records = [{ id: "history", traktHistory: Array.from({ length: 1000 }, (_, index) => ({
    id: `event-${index}`,
    watchedAt: "2020-01-02T03:04:05.000Z",
    detail: "repeatable event metadata ".repeat(8),
  })) }];
  assert.ok(Buffer.byteLength(JSON.stringify(records), "utf8") > 150 * 1024);

  context.writeStorage("watchCheckins", records);

  const saved = JSON.parse(values.get("qiyeworkbench:watchCheckins"));
  assert.equal(saved.storageEncoding, "gzip-base64");
  assert.equal(context.readStorage("watchCheckins", [])[0].traktHistory.length, 1000);
});

test("replacing a stored history counts its replacement rather than both copies against the quota", () => {
  const { context, values, attempts, localStorage } = storageHarness(4096);
  const storageKey = "qiyeworkbench:watchCheckins";
  const previous = [{ id: "old", detail: "x".repeat(900) }];
  const next = [{ id: "new", detail: "y".repeat(1200) }];
  localStorage.setItem("another-collection", "z".repeat(500));
  context.writeStorage("watchCheckins", previous);
  const writesBefore = attempts.length;
  assert.ok(storageBytes(storageKey, JSON.stringify(previous))
    + storageBytes(storageKey, JSON.stringify(next))
    + storageBytes("another-collection", values.get("another-collection")) > 4096);

  context.writeStorage("watchCheckins", next);

  assert.equal(attempts.length, writesBefore + 1, "A replacement that fits must not need compressed retry");
  assert.deepEqual(JSON.parse(values.get(storageKey)), next);
  assert.equal(values.get("another-collection"), "z".repeat(500));
});

test("other collections sharing the quota trigger compression for a small watch history", () => {
  const maxBytes = 16 * 1024;
  const { context, values, attempts } = storageHarness(maxBytes);
  const other = [{ id: "notes", text: "x".repeat(6000) }];
  context.writeStorage("notes", other);
  const storageKey = "qiyeworkbench:watchCheckins";
  const records = [{ id: "history", traktHistory: Array.from({ length: 10 }, (_, index) => ({
    id: `event-${index}`,
    watchedAt: "2020-01-02T03:04:05.000Z",
    detail: "repeatable event metadata ".repeat(8),
  })) }];
  const raw = JSON.stringify(records);
  assert.ok(raw.length < 512 * 1024, "The proactive compression threshold must not be reached");
  assert.ok(storageBytes(storageKey, raw) < maxBytes, "This collection fits on its own");
  assert.ok(storageBytes(storageKey, raw)
    + storageBytes("qiyeworkbench:notes", values.get("qiyeworkbench:notes")) > maxBytes);
  const writesBefore = attempts.length;

  context.writeStorage("watchCheckins", records);

  assert.equal(attempts.length, writesBefore + 2, "A failed plain write must retry with compression");
  assert.equal(JSON.parse(values.get(storageKey)).storageEncoding, "gzip-base64");
  assert.deepEqual(JSON.parse(JSON.stringify(context.readStorage("watchCheckins", []))), records);
  assert.deepEqual(JSON.parse(values.get("qiyeworkbench:notes")), other);
});

test("other localStorage collections keep their existing JSON format", () => {
  const { context, values } = storageHarness();
  const records = [{ id: "meal", calories: 350 }];
  context.writeStorage("dietRecords", records);
  assert.deepEqual(JSON.parse(values.get("qiyeworkbench:dietRecords")), records);
});

test("watch cache storage failure is reported without throwing after compressed retry", () => {
  const { context, values } = storageHarness(0);

  const saved = context.tryWriteStorage("watchCheckins", [{ id: "large", traktHistory: [{ id: "event" }] }]);

  assert.equal(saved, false);
  assert.equal(values.has("qiyeworkbench:watchCheckins"), false);
});

test("a large ticket collection compresses and restores all showtimes and seats", () => {
  const { context, values } = storageHarness();
  const tickets = Array.from({ length: 3000 }, (_, index) => ({
    id: `ticket-${index}`, title: "星际穿越", originalTitle: "Interstellar", tmdbId: 157336,
    cinema: "城南电影艺术中心", date: "2026-11-28", time: "19:15", format: "IMAX 3D",
    language: "英语", hall: "3", row: "8", seat: String(index % 20 + 1), rating: 9.5,
  }));
  context.writeStorage("cinemaTickets", tickets);
  assert.equal(JSON.parse(values.get("qiyeworkbench:cinemaTickets")).storageEncoding, "gzip-base64");
  assert.deepEqual(JSON.parse(JSON.stringify(context.readStorage("cinemaTickets", []))), tickets);
});

for (const name of ["consultations", "watchCheckins", "cinemaTickets"]) {
  test(`failed plain and compressed ${name} writes retain the existing readable cache`, () => {
    const maxBytes = 2048;
    const { context, values, attempts, localStorage } = storageHarness(maxBytes);
    const storageKey = `qiyeworkbench:${name}`;
    const previous = [{ id: "old" }];
    context.writeStorage(name, previous);
    const original = values.get(storageKey);
    const filler = "x".repeat((maxBytes - storageBytes(storageKey, original) - storageBytes("other", "")) / 2);
    localStorage.setItem("other", filler);
    const next = Array.from({ length: 50 }, (_, index) => ({ id: `new-${index}`, detail: `updated-${index}` }));
    const writesBefore = attempts.length;

    const saved = context.tryWriteStorage(name, next);

    assert.equal(saved, false);
    assert.equal(attempts.length, writesBefore + 2);
    assert.equal(values.get(storageKey), original);
    assert.deepEqual(JSON.parse(JSON.stringify(context.readStorage(name, []))), previous);
    assert.equal(values.get("other"), filler);
  });

  test(`${name} data above the decoded size limit cannot replace the existing readable cache`, () => {
    const { context, values } = storageHarness();
    const storageKey = `qiyeworkbench:${name}`;
    const previous = [{ id: "old", title: "readable record" }];
    context.writeStorage(name, previous);
    const original = values.get(storageKey);
    const limit = vm.runInContext("watchSyncDecodedLimit", context);
    const next = [{ id: "too-large", detail: "\u4e2d".repeat(Math.ceil(limit / 3)) }];
    const serialized = JSON.stringify(next);
    assert.ok(new Blob([serialized]).size > limit);
    assert.ok(serialized.length < limit, "The decoded limit must count UTF-8 bytes rather than JavaScript characters");

    const saved = context.tryWriteStorage(name, next);

    assert.equal(saved, false, "An entry that cannot be decoded must never be reported as saved");
    assert.equal(values.get(storageKey), original);
    assert.deepEqual(JSON.parse(JSON.stringify(context.readStorage(name, []))), previous);
  });
}

test("cloud restore continues when local cache writes fail from quota pressure", () => {
  const restored = [];
  const context = vm.createContext({
    activeAccountId: () => "personal-workbench",
    normalizeDeletedTmdbWatchlist: () => [],
    syncDeletedKey: name => `deletedIds:${name}`,
    filterDeletedTmdbConsultations: items => items,
    dedupeWatchCheckins: items => items,
    syncedCollections: [],
    todayKey: () => "2026-12-11",
    writeStorage: () => { throw Object.assign(new Error("quota exceeded"), { name: "QuotaExceededError" }); },
    setNotes: value => restored.push(["notes", value]),
    setConsultations: value => restored.push(["consultations", value]),
    setWatchCheckins: value => restored.push(["watchCheckins", value]),
  });
  vm.runInContext(pageFunctionSource("applyCloud"), context);

  const localCacheSaved = context.applyCloud({ notes: [], consultations: [], watchCheckins: [] });

  assert.equal(localCacheSaved, false);
  assert.deepEqual(restored.map(([name]) => name), ["notes", "consultations", "watchCheckins"]);
});

test("legacy migration survives a full origin quota and retains every original records collection", () => {
  const { context, values, attempts, localStorage, fillQuota } = storageHarness(8192);
  for (const name of ["food", "review", "treehole", "todo", "chat"]) {
    localStorage.setItem(`qiyeworkbench:records:${name}`, JSON.stringify([{ id: `legacy-${name}`, title: name, note: "original text" }]));
  }
  fillQuota();
  const previous = new Map(values);
  Object.assign(context, {
    todayKey: () => "2026-12-12",
    nowText: () => "12:00",
    splitTags: value => value ? [value] : [],
  });
  vm.runInContext(functionSource("migrateLegacyData"), context);
  const writesBefore = attempts.length;

  assert.doesNotThrow(() => context.migrateLegacyData());

  assert.deepEqual(values, previous, "Failed migration must never discard or rewrite its original source records");
  const targets = new Set(attempts.slice(writesBefore).map(({ name }) => name));
  for (const name of ["notes", "plans", "consultations"]) {
    assert.ok(targets.has(`qiyeworkbench:${name}`), "Each migration must still be attempted after another cache write fails");
  }
});

test("startup rebuilds holidays and restores the signed account when the origin quota is full", async () => {
  const { context, values, attempts, fillQuota } = storageHarness(8192);
  for (const name of ["notes", "plans", "consultations", "watchCheckins"]) context.writeStorage(name, []);
  context.writeStorage("cinemaTickets", [{ id: "ticket-1" }]);
  context.writeStorage("ledgerRecords", [{ id: "ledger-1" }]);
  fillQuota();
  const state = {};
  const listeners = new Map();
  const cloudRestores = [];
  Object.assign(context, {
    AbortController,
    AbortSignal,
    pages: [{ id: "today" }],
    ponyThemes: [{ id: "jade" }],
    navigator: { userAgent: "QiyeAndroid/test" },
    defaultWaterTarget: 2000,
    defaultPetSupplies: {},
    activeAccountStorageKey: "qiyeworkbench:activeAccount",
    todayKey: () => "2026-12-12",
    nowText: () => "12:00",
    clockText: () => "12:00:00",
    splitTags: value => value ? [value] : [],
    dedupeWatchCheckins: items => items,
    filterDeletedTmdbConsultations: items => items,
    syncConsultationStatusFromWatchCheckins: items => items,
    readAssetRecords: () => [],
    normalizeAssetOrder: value => value,
    readDeletedIds: () => [],
    doneDayRef: { current: "" },
    setInterval: () => 1,
    clearInterval: () => {},
    fetch: async url => {
      assert.equal(url, "/api/access");
      return { ok: true, json: async () => ({ authenticated: true, user: { id: "personal-workbench" }, username: "test" }) };
    },
    syncFromCloud: async session => { cloudRestores.push(session); },
  });
  for (const name of ["ActivePage", "Plans", "Notes", "Consultations", "DietRecords", "ExerciseRecords", "WeightRecords", "WatchCheckins", "CinemaTickets", "LedgerRecords", "AssetItems", "AssetOrder", "SubscriptionRecords", "TravelRecords", "Anniversaries", "LifeGoals", "BookShelf", "WaterTarget", "Habits", "Done", "PetSupplies", "StorageLoaded", "AndroidApp", "DisplayMode", "ConsultationView", "NativeConnection", "PonyTheme", "Clock", "AccountState", "AccountUsername", "Session", "SyncStatus"]) {
    context[`set${name}`] = value => { state[name] = value; };
  }
  Object.assign(context.window, {
    innerWidth: 393,
    addEventListener: (name, callback) => { listeners.set(name, callback); },
    removeEventListener: name => { listeners.delete(name); },
    location: { reload: () => { state.reloaded = true; } },
  });
  for (const file of ["lib/account-storage.js", "lib/anniversary-archive.js", "lib/china-holidays.js"]) {
    vm.runInContext(fs.readFileSync(path.join(root, file), "utf8").replace(/^import .*;\r?\n/gm, "").replace(/export /g, ""), context);
  }
  vm.runInContext(["migrateLegacyData", "restoreAccount", "switchAccount"].map(pageFunctionSource).join("\n"), context);
  const boot = pageEffect(context, "const accountController = new AbortController()");
  let cleanup;

  assert.doesNotThrow(() => { cleanup = boot(); });
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(state.StorageLoaded, true);
  assert.equal(state.CinemaTickets[0].id, "ticket-1");
  assert.equal(state.LedgerRecords[0].id, "ledger-1");
  assert.equal(state.AndroidApp, true);
  assert.ok(state.Anniversaries.some(item => item.id === "holiday-2027-new-year"));
  assert.equal(values.has("qiyeworkbench:anniversaries"), false, "The rebuilt holiday list must remain usable without a new cache entry");
  assert.equal(state.Session.user.id, "personal-workbench");
  assert.equal(cloudRestores.length, 1, "Quota pressure must not block signed account cloud restoration");
  assert.notEqual(state.reloaded, true, "Restoring the same account must not reload the page");
  const writesBefore = attempts.length;
  assert.doesNotThrow(() => listeners.get("resize")());
  assert.equal(state.DisplayMode, "mobile");
  assert.equal(attempts.at(-1).value, "mobile", "Preferences must preserve their existing plain string storage format");
  assert.equal(attempts.length, writesBefore + 1);
  cleanup();
});

test("MarketBoard quote loading survives quota failure while normalizing its default asset cache", async () => {
  const { context, attempts } = storageHarness(0);
  const assets = JSON.parse(page.match(/^const defaultAssets = (.*);$/m)[1]);
  const requests = [];
  const loading = [];
  let status;
  Object.assign(context, {
    marketRequestRef: { current: 0 },
    stockListRef: { current: "assets" },
    stockCacheKey: () => "marketCache",
    savedStockList: () => assets,
    marketCacheVersion: 5,
    marketRefreshInterval: 60 * 60 * 1000,
    setLoading: value => { loading.push(value); },
    setStatus: value => { status = value; },
    fetch: async url => {
      requests.push(url);
      return { ok: false, status: 503, json: async () => ({ error: "market offline" }) };
    },
  });
  vm.runInContext(pageFunctionSource("loadQuotes"), context);

  await assert.doesNotReject(() => context.loadQuotes());

  assert.deepEqual(attempts, [{ name: "qiyeworkbench:assets", value: assets }]);
  assert.deepEqual(requests, [`/api/market-quotes?symbols=${encodeURIComponent(assets)}`]);
  assert.deepEqual(loading, [true, false], "A failed optional cache write must not interrupt fetch or leave loading active");
  assert.equal(status, "行情暂时不可用");
});

test("page navigation still completes when its last-page preference cannot be persisted", () => {
  const { context, attempts } = storageHarness(0);
  const state = {};
  Object.assign(context, {
    androidApp: true,
    setActivePage: value => { state.page = value; },
    setLedgerDraft: value => { state.ledgerDraft = value; },
    setLedgerView: value => { state.ledgerView = value; },
    setConsultationView: value => { state.view = value; },
    setMenuOpen: value => { state.menuOpen = value; },
    document: { querySelector: () => ({ scrollTo: value => { state.scroll = value; } }) },
  });
  vm.runInContext(pageFunctionSource("switchPage"), context);

  assert.doesNotThrow(() => context.switchPage("consultations"));

  assert.equal(state.page, "consultations");
  assert.equal(state.ledgerDraft, null);
  assert.equal(state.ledgerView, null);
  assert.equal(state.view, "today");
  assert.equal(state.menuOpen, false);
  assert.equal(state.scroll.top, 0);
  assert.deepEqual(attempts.at(-1), { name: "qiyeworkbench:activePage", value: "consultations" });
});

test("automatic TMDB startup refresh runs even when its daily preference cannot be persisted", () => {
  const { context, attempts } = storageHarness(0);
  const refreshes = [];
  Object.assign(context, {
    storageLoaded: true,
    activePage: "consultations",
    androidApp: true,
    consultations: [{ tmdbId: 30, tmdbMediaType: "tv" }],
    todayKey: () => "2026-12-12",
    refreshTmdbTrackedItems: options => { refreshes.push(options); },
  });
  const refresh = pageEffect(context, 'const refreshKey = key("tmdbTrackedRefreshDate:v2")');

  assert.doesNotThrow(() => refresh());

  assert.equal(refreshes.length, 1);
  assert.equal(refreshes[0].automatic, true);
  assert.deepEqual(attempts.at(-1), { name: "qiyeworkbench:tmdbTrackedRefreshDate:v2", value: "2026-12-12" });
});

test("same-account restoration needs no storage write while a failed account switch retains the current owner", () => {
  const { context, attempts, values } = storageHarness(0);
  vm.runInContext(fs.readFileSync(path.join(root, "lib/account-storage.js"), "utf8").replace(/export /g, ""), context);

  assert.equal(context.selectAccountStorage("personal-workbench"), false);
  assert.equal(attempts.length, 0);
  assert.throws(() => context.selectAccountStorage("test-workbench"), { name: "QuotaExceededError" });
  assert.equal(context.activeAccountId(), "personal-workbench");
  assert.equal(context.accountStorageKey("plans"), "qiyeworkbench:plans");
  assert.equal(values.has("qiyeworkbench:activeAccount"), false);
});
