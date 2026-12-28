const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = readFileSync(path.join(__dirname, "../app/page.jsx"), "utf8");
const HOUR = 60 * 60 * 1000;
const START = Date.parse("2026-09-08T01:00:00Z");
const A = "sh600001", B = "sz000002", C = "sh600003", D = "sz000004";
const symbols = [A, B, C];
const quotes = (order = symbols, price = 10) => order.map((symbol) => ({ symbol, name: symbol, price, changePercent: 1 }));
const orderOf = (items) => Array.from(items, (item) => item.symbol);
const flush = () => new Promise((resolve) => setImmediate(resolve));

function functionSource(name) {
  const start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `${name} must exist in page.jsx`);
  return source.slice(start, source.indexOf("\n}", start) + 2);
}

const boards = {
  MarketBoard: { load: "loadQuotes", expose: "quotes, status, loading, stockList, loadQuotes, switchStockList, moveStockToOtherList, setStockInput, addStock, deleteStock, startQuoteDrag, moveDraggedQuote, finishQuoteDrag, moveQuoteWithKeyboard" },
  IndexTrackerBoard: { load: "loadTracker", expose: "trackerData, status, loadTracker, saveIndexItems" },
  FundBoard: { load: "loadFunds", expose: "funds, status, loadFunds" },
};

// Run the real component logic before its JSX. Only hooks, IO and unrelated
// display/portfolio helpers are replaced; loaders, sorting and timers are not copied.
function harness(name = "MarketBoard", { storage = new Map(), cached = false } = {}) {
  let now = START, cursor = 0, hover = "", mounted = false;
  const slots = [], effects = [], timers = [], requests = [], savedOrders = [], savedLists = [];
  const listeners = new Map();
  const frames = new Map();
  let frameId = 0;
  const rows = new Map(symbols.map(symbol => [symbol, {
    dataset: { marketSymbol: symbol }, offset: 0,
    style: { setProperty(name, value) { rows.get(symbol).offset = parseFloat(value); }, removeProperty() { rows.get(symbol).offset = 0; } },
    getBoundingClientRect() { const top = slots[0].findIndex(q => q.symbol === symbol) * 100 + this.offset; return { top, bottom: top + 100, height: 100, left: 0, right: 400 }; },
  }]));
  const list = {
    parentElement: null, setPointerCapture() {}, hasPointerCapture: () => true, releasePointerCapture() {},
    getBoundingClientRect: () => ({ top: 0, bottom: 300, left: 0, right: 400 }),
    querySelectorAll: () => slots[0].map(q => rows.get(q.symbol)).filter(Boolean),
  };
  const key = (value) => `qiyeworkbench:${value}`;
  const localStorage = {
    getItem: (value) => storage.get(value) ?? null,
    setItem: (value, data) => storage.set(value, String(data)),
    removeItem: (value) => storage.delete(value),
  };
  const readStorage = (name, fallback) => JSON.parse(localStorage.getItem(key(name)) ?? JSON.stringify(fallback));
  const writeStorage = (name, value) => localStorage.setItem(key(name), JSON.stringify(value));
  if (!storage.has(key("assets"))) localStorage.setItem(key("assets"), symbols.join(","));
  if (!storage.has(key("fundPortfolio"))) writeStorage("fundPortfolio", [{ code: "000001", trades: [] }]);
  const versions = {};
  for (const value of ["marketCacheVersion", "indexTrackerCacheVersion", "fundCacheVersion"]) {
    versions[value] = Number(source.match(new RegExp(`const ${value} = (\\d+)`))[1]);
  }
  if (cached) writeStorage("marketCache", { version: versions.marketCacheVersion, savedAt: START, quotes: quotes() });
  const context = vm.createContext({
    ...versions, localStorage, readStorage, writeStorage, key, URLSearchParams, console,
    activeAccountId: () => "personal-workbench",
    Date: class extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } },
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], (next) => { slots[index] = typeof next === "function" ? next(slots[index]) : next; }];
    },
    useRef(initial) { const index = cursor++; return slots[index] ?? (slots[index] = { current: initial }); },
    useEffect(callback) { if (!mounted) effects.push(callback); },
    useLayoutEffect() {},
    useMemo(callback) { return callback(); },
    setInterval(callback, delay) { const timer = { callback, delay, next: now + delay }; timers.push(timer); return timer; },
    clearInterval(timer) { timer.active = false; },
    requestAnimationFrame(callback) { frames.set(++frameId, callback); return frameId; },
    cancelAnimationFrame(id) { frames.delete(id); },
    getComputedStyle: () => ({ overflowY: "visible" }),
    window: { innerHeight: 800, addEventListener(name, callback) { listeners.set(name, callback); }, removeEventListener(name) { listeners.delete(name); } },
    fetch(url) { return new Promise((resolve, reject) => requests.push({ url, resolve, reject })); },
    document: { scrollingElement: { scrollTop: 0 }, querySelector: () => null, elementFromPoint: () => hover ? { closest: () => rows.get(hover) } : null },
    marketRefreshInterval: HOUR, marketSymbolNames: {}, defaultAssets: symbols.join(","), legacyDefaultAssets: "legacy", stockDefaultAssets: "legacy-stocks",
    nowText: () => String(now), touchItems: (items) => items, itemUpdatedAt: () => 0,
    indexTrackerItems: [{ id: "one", name: "One", marketSymbol: A }], defaultIndexTrackerDraft: {}, indexTrackerPresets: [], buildIndexTrackerRows: () => [],
    defaultFundCodes: "000001", normalizeFundPortfolio: (items) => items,
    buildFundPortfolioFromCodes: (codes) => (codes || "").split(",").filter(Boolean).map((code) => ({ code, trades: [] })),
    mergeFundBoardData: (data, portfolio) => portfolio.map((item) => ({ ...item, ...data.find((quote) => quote.code === item.code) })),
  });
  for (const helper of ["normalizeSavedAssets", "normalizeStockSymbol", "normalizeMarketQuote", "normalizeIndexTrackerItems", "buildIndexTrackerUrl"]) {
    vm.runInContext(functionSource(helper), context);
  }
  const component = functionSource(name);
  const jsx = component.indexOf("\n  return (");
  assert.ok(jsx > 0, `${name} JSX boundary must be found`);
  const renderComponent = vm.runInContext(`(${component.slice(0, jsx)}\nreturn { ${boards[name].expose} };\n})`, context);
  function render() { cursor = 0; return renderComponent({ onAssetsChange: (value, name) => { savedOrders.push(value); savedLists.push({ name, value }); } }); }
  render();
  mounted = true;
  effects.forEach((effect) => effect());
  return {
    render, requests, storage, savedOrders, savedLists, readStorage, writeStorage, timers,
    reloadLists: () => listeners.get("stock-lists-changed")(),
    assets: () => localStorage.getItem(key("assets")),
    hover(symbol) { hover = symbol; const center = rows.get(symbol).getBoundingClientRect().top + 50; this.event.clientY = center + (this.event.clientY > center ? -6 : 6); },
    handle(symbol) { this.event.clientY = rows.get(symbol).getBoundingClientRect().top + 50; this.event.currentTarget.closest = selector => selector === ".quote-list" ? list : rows.get(symbol); return this.event; },
    async respond(index, data, ok = true) { requests[index].resolve({ ok, json: async () => data }); await flush(); },
    setTime(time) { now = time; },
    tick(time) { now = time; for (const timer of timers) if (timer.active !== false && now >= timer.next) { timer.next += timer.delay; timer.callback(); } },
    event: { button: 0, isPrimary: true, pointerId: 1, clientX: 50, clientY: 50, preventDefault() {}, currentTarget: { ...list, closest(selector) { return selector === ".quote-list" ? list : rows.get(A); } } },
  };
}

for (const name of Object.keys(boards)) {
  test(`${name}: hourly callback fetches with a younger cache; manual refresh bypasses cache`, async () => {
    const h = harness(name);
    assert.equal(h.requests.length, 1);
    h.setTime(START + 250);
    const data = name === "IndexTrackerBoard" ? { markets: quotes(), funds: [] } : { quotes: name === "FundBoard" ? [{ code: "000001", nav: 1 }] : quotes() };
    await h.respond(0, data);
    h.tick(START + HOUR);
    assert.equal(h.requests.length, 2, "first hourly tick must fetch rather than wait another hour");
    await h.respond(1, data);
    h.render()[boards[name].load](true);
    assert.equal(h.requests.length, 3, "manual refresh must bypass a just-written cache");
    await h.respond(2, data);
  });
}

test("rapid repeated drag target and immediate pointer-up persist the latest order", () => {
  const h = harness("MarketBoard", { cached: true });
  const view = h.render();
  view.startQuoteDrag(h.event, A);
  h.hover(B);
  view.moveDraggedQuote(h.event, A);
  view.moveDraggedQuote(h.event, A);
  view.moveDraggedQuote(h.event, A);
  view.finishQuoteDrag(h.event);
  assert.deepEqual(orderOf(h.render().quotes), [B, A, C]);
  assert.equal(h.assets(), [B, A, C].join(","));
  assert.equal(h.savedOrders.at(-1), [B, A, C].join(","));
});

test("pressing or slightly moving the handle does not write a new order", () => {
  const h = harness("MarketBoard", { cached: true });
  const view = h.render();
  view.startQuoteDrag(h.event, A);
  h.event.clientY += 3;
  view.moveDraggedQuote(h.event);
  view.finishQuoteDrag(h.event);
  assert.equal(h.savedOrders.length, 0);
  assert.deepEqual(orderOf(h.render().quotes), symbols);
});

test("a different pointer cannot move or finish the current drag", () => {
  const h = harness("MarketBoard", { cached: true });
  const view = h.render();
  view.startQuoteDrag(h.event, A);
  h.hover(C);
  view.moveDraggedQuote({ ...h.event, pointerId: 2 });
  view.finishQuoteDrag({ ...h.event, pointerId: 2 });
  assert.deepEqual(orderOf(h.render().quotes), symbols);
  assert.equal(h.savedOrders.length, 0);
  view.moveDraggedQuote(h.event);
  view.finishQuoteDrag(h.event);
  assert.equal(h.assets(), [B, C, A].join(","));
});

test("cancelled drag restores its initial order while retaining refreshed prices", async () => {
  const h = harness("MarketBoard", { cached: true });
  h.render().loadQuotes(true);
  const view = h.render();
  view.startQuoteDrag(h.event, A);
  h.hover(C);
  view.moveDraggedQuote(h.event);
  await h.respond(0, { quotes: quotes(symbols, 20) });
  h.render().finishQuoteDrag(h.event, true);
  assert.deepEqual(orderOf(h.render().quotes), symbols);
  assert.ok(h.render().quotes.every(q => q.price === 20));
  assert.equal(h.assets(), symbols.join(","));
  assert.equal(h.savedOrders.length, 0);
  assert.deepEqual(orderOf(h.readStorage("marketCache").quotes), symbols);
});

test("moving loaded quotes preserves the slots of symbols without data", () => {
  const h = harness("MarketBoard", { cached: true });
  h.storage.set("qiyeworkbench:assets", [A, D, B, C].join(","));
  h.render().moveQuoteWithKeyboard(A, 1);
  assert.equal(h.assets(), [B, D, A, C].join(","));
});

test("hovering near a row midpoint does not repeatedly swap rows", () => {
  const h = harness("MarketBoard", { cached: true });
  const view = h.render();
  view.startQuoteDrag(h.event, A);
  h.hover(B);
  view.moveDraggedQuote(h.event);
  for (const y of [49, 51, 48, 52]) {
    h.event.clientY = y;
    h.render().moveDraggedQuote(h.event);
    assert.deepEqual(orderOf(h.render().quotes), [B, A, C]);
  }
  h.render().finishQuoteDrag(h.event);
  assert.equal(h.savedOrders.length, 1);
});

test("moving back to the original position does not persist an unchanged order", () => {
  const h = harness("MarketBoard", { cached: true });
  h.render().startQuoteDrag(h.event, A);
  h.hover(B);
  h.render().moveDraggedQuote(h.event);
  h.event.clientY = 40;
  h.render().moveDraggedQuote(h.event);
  h.render().finishQuoteDrag(h.event);
  assert.deepEqual(orderOf(h.render().quotes), symbols);
  assert.equal(h.savedOrders.length, 0);
});

for (const completion of ["during", "after"]) {
  test(`in-flight refresh completing ${completion} drag cannot restore the old order`, async () => {
    const h = harness("MarketBoard", { cached: true });
    let view = h.render();
    view.loadQuotes(true);
    view = h.render();
    view.startQuoteDrag(h.event, A);
    h.hover(C);
    view.moveDraggedQuote(h.event, A);
    if (completion === "after") view.finishQuoteDrag(h.event);
    await h.respond(0, { quotes: quotes(symbols, 20) });
    assert.deepEqual(orderOf(h.render().quotes), [B, C, A]);
    if (completion === "during") h.render().finishQuoteDrag(h.event);
    assert.equal(h.assets(), [B, C, A].join(","));
    assert.deepEqual(orderOf(h.readStorage("marketCache").quotes), [B, C, A]);
  });
}

test("re-entering the market uses the saved drag order without a network request", () => {
  const h = harness("MarketBoard", { cached: true });
  const view = h.render();
  view.startQuoteDrag(h.handle(C), C);
  h.hover(A);
  view.moveDraggedQuote(h.event, C);
  view.finishQuoteDrag(h.event);
  const reopened = harness("MarketBoard", { storage: h.storage });
  assert.equal(reopened.requests.length, 0);
  assert.deepEqual(orderOf(reopened.render().quotes), [C, A, B]);
});

test("adding then deleting while requests overlap accepts only the newest response", async () => {
  const h = harness("MarketBoard", { cached: true });
  h.render().setStockInput(D);
  h.render().addStock(h.event);
  h.render().deleteStock(A);
  assert.equal(h.requests.length, 2);
  assert.match(decodeURIComponent(h.requests[1].url), new RegExp([B, C, D].join(",")));
  await h.respond(1, { quotes: quotes([B, C, D], 20) });
  await h.respond(0, { quotes: quotes([A, B, C, D], 10) });
  assert.deepEqual(orderOf(h.render().quotes), [B, C, D]);
  assert.ok(h.render().quotes.every((quote) => quote.price === 20));
  assert.deepEqual(orderOf(h.readStorage("marketCache").quotes), [B, C, D]);
});

test("obsolete response does not re-enable refresh while newest request is pending", async () => {
  const h = harness("MarketBoard", { cached: true });
  h.render().loadQuotes(true);
  h.render().loadQuotes(true);
  await h.respond(0, { quotes: quotes() });
  assert.equal(h.render().loading, true);
  await h.respond(1, { quotes: quotes(symbols, 20) });
  assert.equal(h.render().loading, false);
  assert.equal(h.render().quotes[0].price, 20);
});

test("existing stocks remain self-selected and the observation list starts empty", () => {
  const h = harness("MarketBoard", { cached: true });
  h.render().switchStockList("watchAssets");
  assert.equal(h.render().stockList, "watchAssets");
  assert.deepEqual(orderOf(h.render().quotes), []);
  assert.equal(h.storage.get("qiyeworkbench:watchAssets"), "");
  assert.match(h.render().status, /观察股/);
  assert.equal(h.render().loading, false);
  assert.equal(h.assets(), symbols.join(","));
  h.render().switchStockList("assets");
  assert.deepEqual(orderOf(h.render().quotes), symbols);
  assert.equal(h.requests.length, 0);
});

test("adding, duplicate detection and removing observation stocks leave self-selected stocks intact", async () => {
  const h = harness("MarketBoard", { cached: true });
  h.render().switchStockList("watchAssets");
  h.render().setStockInput(D);
  h.render().addStock(h.event);
  await h.respond(0, { quotes: quotes([D]) });
  assert.equal(h.storage.get("qiyeworkbench:watchAssets"), D);
  assert.equal(h.assets(), symbols.join(","));
  assert.deepEqual(h.savedLists.at(-1), { name: "watchAssets", value: D });
  h.render().setStockInput(D);
  h.render().addStock(h.event);
  assert.equal(h.requests.length, 1);
  assert.match(h.render().status, /已在观察股/);
  h.render().deleteStock(D);
  assert.equal(h.storage.get("qiyeworkbench:watchAssets"), "");
  assert.deepEqual(orderOf(h.render().quotes), []);
  assert.equal(h.assets(), symbols.join(","));
});

test("switching lists during an outstanding request isolates cache and loading", async () => {
  const h = harness("MarketBoard");
  h.storage.set("qiyeworkbench:watchAssets", D);
  h.render().switchStockList("watchAssets");
  assert.deepEqual(orderOf(h.render().quotes), []);
  assert.match(decodeURIComponent(h.requests[1].url), new RegExp(D));
  await h.respond(0, { quotes: quotes() });
  assert.equal(h.render().loading, true);
  assert.deepEqual(orderOf(h.render().quotes), []);
  await h.respond(1, { quotes: quotes([D], 25) });
  assert.deepEqual(orderOf(h.render().quotes), [D]);
  assert.equal(h.render().loading, false);
  assert.deepEqual(orderOf(h.readStorage("watchMarketCache").quotes), [D]);
  assert.equal(h.readStorage("marketCache", null), null);
});

test("switching back to cached self-selected stocks rejects later observation results", async () => {
  const h = harness("MarketBoard", { cached: true });
  h.storage.set("qiyeworkbench:watchAssets", D);
  h.render().switchStockList("watchAssets");
  h.render().switchStockList("assets");
  await h.respond(0, { quotes: quotes([D]) });
  assert.deepEqual(orderOf(h.render().quotes), symbols);
  assert.deepEqual(orderOf(h.readStorage("marketCache").quotes), symbols);
  assert.equal(h.readStorage("watchMarketCache", null), null);
});

test("moving a stock transfers membership and deduplicates the destination", () => {
  const h = harness("MarketBoard", { cached: true });
  h.storage.set("qiyeworkbench:watchAssets", [D, A].join(","));
  h.render().moveStockToOtherList(A);
  assert.equal(h.assets(), [B, C].join(","));
  assert.equal(h.storage.get("qiyeworkbench:watchAssets"), [D, A].join(","));
  assert.deepEqual(h.savedLists.slice(-2), [
    { name: "watchAssets", value: [D, A].join(",") },
    { name: "assets", value: [B, C].join(",") },
  ]);
  assert.deepEqual(orderOf(h.render().quotes), [B, C]);
  h.render().switchStockList("watchAssets");
  h.render().moveStockToOtherList(A);
  assert.equal(h.assets(), [B, C, A].join(","));
  assert.equal(h.storage.get("qiyeworkbench:watchAssets"), D);
});

test("observation sorting survives switching lists and reopening without sharing caches", async () => {
  const h = harness("MarketBoard", { cached: true });
  h.storage.set("qiyeworkbench:watchAssets", [A, B].join(","));
  h.render().switchStockList("watchAssets");
  await h.respond(0, { quotes: quotes([A, B], 25) });
  h.render().moveQuoteWithKeyboard(A, 1);
  assert.equal(h.storage.get("qiyeworkbench:watchAssets"), [B, A].join(","));
  assert.equal(h.assets(), symbols.join(","));
  h.render().switchStockList("assets");
  assert.ok(h.render().quotes.every((quote) => quote.price === 10));
  const reopened = harness("MarketBoard", { storage: h.storage });
  reopened.render().switchStockList("watchAssets");
  assert.deepEqual(orderOf(reopened.render().quotes), [B, A]);
  assert.ok(reopened.render().quotes.every((quote) => quote.price === 25));
  assert.equal(reopened.requests.length, 0);
});

test("hourly refresh follows the active list after switching", async () => {
  const h = harness("MarketBoard", { cached: true });
  h.storage.set("qiyeworkbench:watchAssets", D);
  h.render().switchStockList("watchAssets");
  await h.respond(0, { quotes: quotes([D]) });
  h.tick(START + HOUR);
  assert.match(decodeURIComponent(h.requests[1].url), new RegExp(D));
  await h.respond(1, { quotes: quotes([D], 30) });
  assert.equal(h.render().quotes[0].price, 30);
});

test("switching lists cancels an active drag without changing either saved order", () => {
  const h = harness("MarketBoard", { cached: true });
  h.render().startQuoteDrag(h.event, A);
  h.hover(C);
  h.render().moveDraggedQuote(h.event);
  h.render().switchStockList("watchAssets");
  assert.equal(h.assets(), symbols.join(","));
  assert.equal(h.savedOrders.length, 0);
  h.render().switchStockList("assets");
  assert.deepEqual(orderOf(h.render().quotes), symbols);
});

test("cloud or backup changes reload the active list and invalidate old requests", async () => {
  const h = harness("MarketBoard", { cached: true });
  h.render().switchStockList("watchAssets");
  h.storage.set("qiyeworkbench:watchAssets", D);
  h.reloadLists();
  await h.respond(0, { quotes: quotes([D]) });
  assert.deepEqual(orderOf(h.render().quotes), [D]);
  assert.equal(h.assets(), symbols.join(","));
});

test("an externally updated list cancels dragging before loading its new membership", async () => {
  const h = harness("MarketBoard", { cached: true });
  h.render().startQuoteDrag(h.event, A);
  h.hover(C);
  h.render().moveDraggedQuote(h.event);
  h.storage.set("qiyeworkbench:assets", D);
  h.storage.delete("qiyeworkbench:marketCache");
  h.reloadLists();
  await h.respond(0, { quotes: quotes([D]) });
  h.render().finishQuoteDrag(h.event);
  assert.deepEqual(orderOf(h.render().quotes), [D]);
  assert.equal(h.assets(), D);
  assert.equal(h.savedOrders.length, 0);
});

test("FundBoard: failed refresh keeps the previous cache and reports stale data", async () => {
  const cacheKey = "qiyeworkbench:fundCache";
  const previous = { version: 2, savedAt: START - 2 * HOUR, quotes: [{ code: "000001", nav: 1.5 }] };
  const storage = new Map([[cacheKey, JSON.stringify(previous)]]);
  const h = harness("FundBoard", { storage });
  await h.respond(0, { quotes: [], errors: ["000001 没有可用估值"] });
  const view = h.render();
  assert.deepEqual(JSON.parse(storage.get(cacheKey)), previous);
  assert.equal(view.funds[0].nav, 1.5);
  assert.match(view.status, /显示上次数据/);
});

test("FundBoard: first refresh failure without cache reports unavailable and writes no empty cache", async () => {
  const h = harness("FundBoard");
  await h.respond(0, { error: "本地演示，暂时无法获取" }, false);
  assert.equal(h.storage.get("qiyeworkbench:fundCache"), undefined);
  assert.match(h.render().status, /基金持仓暂时不可用/);
});

test("FundBoard: partial refresh updates returned quotes and keeps previous quotes for the rest", async () => {
  const cacheKey = "qiyeworkbench:fundCache";
  const storage = new Map([
    ["qiyeworkbench:fundPortfolio", JSON.stringify([{ code: "000001", trades: [] }, { code: "000002", trades: [] }])],
    [cacheKey, JSON.stringify({ version: 2, savedAt: START - 2 * HOUR, quotes: [{ code: "000001", nav: 1.5 }, { code: "000002", nav: 1.2 }] })],
  ]);
  const h = harness("FundBoard", { storage });
  await h.respond(0, { quotes: [{ code: "000001", nav: 2.0 }], errors: ["000002 没有可用估值"] });
  const saved = JSON.parse(storage.get(cacheKey));
  assert.equal(saved.quotes.find((quote) => quote.code === "000001").nav, 2.0);
  assert.equal(saved.quotes.find((quote) => quote.code === "000002").nav, 1.2);
  assert.match(h.render().status, /部分估值已更新/);
});

test("IndexTrackerBoard: failed refresh keeps the previous cache and reports stale data", async () => {
  const cacheKey = "qiyeworkbench:indexTrackerCache";
  const previous = { version: 2, requestUrl: `/api/index-tracker?symbols=${A}`, savedAt: START - 2 * HOUR, data: { markets: quotes(), funds: [] } };
  const storage = new Map([[cacheKey, JSON.stringify(previous)]]);
  const h = harness("IndexTrackerBoard", { storage });
  assert.equal(h.requests[0].url, previous.requestUrl);
  await h.respond(0, { error: "本地演示，暂时无法获取" }, false);
  const view = h.render();
  assert.deepEqual(JSON.parse(storage.get(cacheKey)), previous);
  assert.equal(view.trackerData.markets.length, symbols.length);
  assert.match(view.status, /显示上次数据/);
});

test("IndexTrackerBoard: first refresh failure without cache reports unavailable and writes no error payload", async () => {
  const h = harness("IndexTrackerBoard");
  await h.respond(0, { error: "本地演示，暂时无法获取" }, false);
  assert.equal(h.storage.get("qiyeworkbench:indexTrackerCache"), undefined);
  assert.equal(h.render().trackerData, null);
  assert.match(h.render().status, /指数追踪暂时不可用/);
});

test("IndexTrackerBoard: partial refresh reports partial data", async () => {
  const h = harness("IndexTrackerBoard");
  const payload = { markets: quotes([A]), funds: [], errors: ["指数代理基金读取失败"] };
  await h.respond(0, payload);
  const view = h.render();
  assert.equal(view.trackerData.markets.length, 1);
  assert.match(view.status, /部分数据已更新/);
  assert.deepEqual(JSON.parse(h.storage.get("qiyeworkbench:indexTrackerCache")).data, payload);
});

test("IndexTrackerBoard: partial responses retain missing symbols and funds without making stale quotes fresh", async () => {
  const storage = new Map([["qiyeworkbench:indexTrackerItems", JSON.stringify([{ marketSymbol: A }, { marketSymbol: B, fundCode: "513500" }])]]);
  const h = harness("IndexTrackerBoard", { storage });
  const fund = { code: "513500", nav: 1.1 };
  await h.respond(0, { markets: quotes([A, B]), funds: [fund] });
  h.tick(START + HOUR);
  await h.respond(1, { markets: quotes([A], 20), funds: [], errors: ["代理基金读取失败"] });
  const saved = h.readStorage("indexTrackerCache");
  assert.deepEqual(saved.data.markets, [...quotes([A], 20), ...quotes([B])]);
  assert.deepEqual(saved.data.funds, [fund]);
  assert.equal(saved.savedAt, START);
  assert.equal(h.render().trackerData.funds[0].nav, 1.1);
  assert.match(h.render().status, /部分数据已更新/);
});

test("IndexTrackerBoard: unrelated default quotes cannot replace missing requested prices", async () => {
  const h = harness("IndexTrackerBoard");
  await h.respond(0, { markets: quotes([A]), funds: [] });
  const previous = h.readStorage("indexTrackerCache");
  h.tick(START + HOUR);
  await h.respond(1, { markets: [], funds: [{ code: "513500", nav: 1.2 }], errors: [] });
  assert.deepEqual(h.readStorage("indexTrackerCache"), previous);
  assert.match(h.render().status, /显示上次数据/);
});

test("FundBoard: an empty response without errors is not a successful update", async () => {
  const h = harness("FundBoard");
  await h.respond(0, { quotes: [], errors: [] });
  assert.equal(h.storage.has("qiyeworkbench:fundCache"), false);
  assert.match(h.render().status, /暂时不可用/);
});

test("quote boards retry immediately when the previous version cached an error", async () => {
  const storage = new Map([
    ["qiyeworkbench:indexTrackerCache", JSON.stringify({ version: 2, requestUrl: "/api/index-tracker?symbols=" + A, savedAt: START, data: { error: "failed" } })],
    ["qiyeworkbench:fundCache", JSON.stringify({ version: 2, savedAt: START, quotes: [] })],
  ]);
  for (const board of ["FundBoard", "IndexTrackerBoard"]) {
    const h = harness(board, { storage });
    assert.equal(h.requests.length, 1, board);
    await h.respond(0, { error: "failed" }, false);
    assert.match(h.render().status, /暂时不可用/);
  }
});
