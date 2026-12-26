const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { loadBindings, transform } = require("next/dist/build/swc");

const source = fs.readFileSync(path.join(__dirname, "../app/components/trakt-connection-panel.jsx"), "utf8");
const client = fs.readFileSync(path.join(__dirname, "../lib/trakt-client.js"), "utf8")
  .replace(/^import .*;\r?\n/gm, "").replace(/export /g, "");
const component = source
  .replace(/^import .*;\r?\n/gm, "")
  .replace("export default function", "function")
  .replace("  return <section", "  return { connection, busy, feedback, error, summary, refresh, synchronize, syncLabel, fullSyncLabel, tree: <section")
  .replace("</section>;", "</section> };");
const compiled = loadBindings().then(() => transform(component, {
  filename: "trakt-connection-panel.jsx",
  jsc: { parser: { syntax: "ecmascript", jsx: true }, target: "es2022", transform: { react: { runtime: "classic" } } },
}));
const connected = { configured: true, connected: true, pending: false, lastSyncedAt: "2026-12-05T00:00:00Z" };
const flush = () => new Promise(resolve => setImmediate(resolve));

function findButton(node, label) {
  if (!node || typeof node !== "object") return null;
  if (node.type === "button" && node.children.join("") === label) return node;
  return node.children?.map(child => findButton(child, label)).find(Boolean) || null;
}

function textContent(node) {
  if (typeof node === "string" || typeof node === "number") return String(node);
  return node?.children?.map(textContent).join("") || "";
}

async function harness({ statuses = [connected], owner = "personal-workbench", syncResult = { unchanged: true }, syncError, partialSaved = false,
  remapResult = { payload: { consultations: [], watchCheckins: [] }, summary: { mapped: 0, unmapped: 0 } },
  consultations = [], watchCheckins = [], applyResult = {}, onApply, onExport, syncRequest, runSync } = {}) {
  let cursor = 0, mounted = false, now = Date.parse("2026-12-06T00:00:00Z"), statusIndex = 0;
  const slots = [], effects = [], requests = [], syncs = [], listeners = new Map();
  const document = { visibilityState: "visible", addEventListener: (name, callback) => listeners.set(name, callback), removeEventListener: name => listeners.delete(name) };
  const context = vm.createContext({
    AbortController, AbortSignal, queueMicrotask,
    React: { createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) }), Fragment: "fragment" },
    styles: new Proxy({}, { get: (_, name) => name }),
    Date: class extends Date { static now() { return now; } },
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index], value => { slots[index] = typeof value === "function" ? value(slots[index]) : value; }];
    },
    useRef(initial) { const index = cursor++; return slots[index] ?? (slots[index] = { current: initial }); },
    useMemo(callback, dependencies) {
      const index = cursor++;
      const previous = slots[index];
      if (!previous || dependencies.some((dependency, item) => dependency !== previous.dependencies[item])) {
        slots[index] = { dependencies, value: callback() };
      }
      return slots[index].value;
    },
    useEffect(callback) { if (!mounted) effects.push(callback); },
    window: { addEventListener: (name, callback) => listeners.set(name, callback), removeEventListener: name => listeners.delete(name) },
    document,
    setTimeout(callback) { queueMicrotask(callback); return 1; },
    clearTimeout() {},
    async fetch(url, options) {
      requests.push({ url, options });
      if (url === "/api/trakt/sync" && syncRequest) return syncRequest(JSON.parse(options.body));
      const data = url.startsWith("/api/trakt/status")
        ? statuses[Math.min(statusIndex++, statuses.length - 1)]
        : url === "/api/trakt/remap" ? remapResult : {};
      if (data instanceof Error) throw data;
      return { ok: true, json: async () => data };
    },
    async runTraktSync(options) {
      syncs.push(options);
      if (runSync) return runSync(options);
      await options.request({ step: "start", force: options.force });
      if (partialSaved) options.onPartialSaved?.();
      if (syncError) throw syncError;
      return syncResult;
    },
  });
  const mockSync = context.runTraktSync;
  vm.runInContext(client, context);
  context.runTraktSync = mockSync;
  vm.runInContext((await compiled).code, context);
  const render = () => {
    cursor = 0;
    return context.TraktConnectionPanel({ session: { user: { id: owner } }, consultations, watchCheckins,
      onApply: async (...args) => { onApply?.(...args); return applyResult; }, onExport });
  };
  render();
  mounted = true;
  const cleanups = effects.map(effect => effect());
  await flush();
  return {
    render, requests, syncs, document,
    button(label) { const button = findButton(render().tree, label); assert.ok(button, `Button not found: ${label}`); return button; },
    advance(ms) { now += ms; },
    async emit(name) { listeners.get(name)?.(); await flush(); },
    unmount() { cleanups.forEach(cleanup => cleanup?.()); },
  };
}

test("opening and reopening a connected Trakt panel checks status without synchronizing", async () => {
  for (let launch = 0; launch < 2; launch++) {
    const h = await harness();
    assert.equal(h.render().connection.connected, true);
    assert.equal(h.render().busy, "");
    assert.deepEqual(h.requests.map(request => request.url), ["/api/trakt/status"]);
    assert.equal(h.syncs.length, 0);
    await h.render().refresh();
    assert.equal(h.syncs.length, 0);
    assert.equal(h.requests.length, 2);
    h.unmount();
  }
});

test("a dropped history batch and truncated conversion resume the same sync", async () => {
  const calls = [];
  const initial = { ...connected, lastSyncedAt: "", needsInitialSync: true };
  const h = await harness({ statuses: [new TypeError("Failed to fetch"), initial, connected],
    syncRequest(body) {
      calls.push(body);
      if (calls.length === 1) throw new TypeError("Failed to fetch");
      if (calls.length === 3) return new Response('{"pages":');
      return Response.json({ received: body.step });
    },
    async runSync({ request, onProgress, onPartialSaved }) {
      onPartialSaved();
      onProgress("正在读取观看历史 · 第 28 页 / 77");
      const batch = { step: "batch", syncId: "current", resource: "history", page: 28, count: 3 };
      assert.equal((await request(batch)).received, "batch");
      onProgress("正在整理观看历史 · 第 28–30 页");
      const convert = { step: "convert", syncId: "current", resource: "history", pages: [{ page: 28, records: [] }] };
      assert.equal((await request(convert)).received, "convert");
      return { imported: true };
    },
  });
  await h.button("首次完整同步").props.onClick();
  assert.deepEqual(calls.map(body => body.step), ["batch", "batch", "convert", "convert"]);
  assert.deepEqual(calls[0], calls[1]);
  assert.deepEqual(calls[2], calls[3]);
  assert.equal(h.render().error, "");
  assert.equal(h.button("增量更新").props.disabled, false);
  h.unmount();
});

test("a longer outage pauses in place until the user resumes or stops the current batch", async () => {
  for (const action of ["继续同步", "停止本次同步", "unmount"]) {
    let calls = 0;
    const h = await harness({
      syncRequest(body) {
        assert.equal(body.page, 28);
        if (++calls <= 5) throw new TypeError("Failed to fetch");
        return Response.json({ received: true });
      },
      async runSync({ request, onProgress }) {
        onProgress("正在读取观看历史 · 第 28 页 / 77");
        await request({ step: "batch", page: 28, count: 3, resource: "history", syncId: "current" });
        return { imported: true };
      },
    });
    const pending = h.button("完整同步").props.onClick();
    await flush();
    assert.equal(calls, 5);
    assert.match(h.render().feedback, /28 页 .*77.*已暂停/);
    if (action === "unmount") h.unmount();
    else h.button(action).props.onClick();
    await pending;
    assert.equal(calls, action === "继续同步" ? 6 : 5);
    if (action === "继续同步") assert.match(h.render().feedback, /已保存/);
    if (action === "停止本次同步") assert.match(h.render().error, /已停止/);
    h.unmount();
  }
});

test("temporary responses retry but a permission denial stops the request", async () => {
  let calls = 0;
  const h = await harness({ syncRequest() {
    calls++;
    if (calls === 1) return Response.json({ retryable: true, retryAfter: 2, code: "rate_limit" }, { status: 429 });
    if (calls === 2) return new Response("gateway timeout", { status: 504 });
    return Response.json({ code: "permission_denied", error: "Trakt 拒绝了访问" }, { status: 403 });
  } });
  await h.button("完整同步").props.onClick();
  assert.equal(calls, 3);
  assert.equal(h.render().error, "Trakt 拒绝了访问");
  h.unmount();
});

test("returning from the background only refreshes status and retains the five-minute check limit", async () => {
  const h = await harness();
  h.requests.length = 0;
  h.syncs.length = 0;
  await h.emit("focus");
  assert.equal(h.requests.length, 0);
  h.advance(5 * 60 * 1000);
  h.document.visibilityState = "hidden";
  await h.emit("visibilitychange");
  assert.equal(h.requests.length, 0);
  h.document.visibilityState = "visible";
  await h.emit("visibilitychange");
  await h.emit("focus");
  assert.deepEqual(h.requests.map(request => request.url), ["/api/trakt/status"]);
  assert.equal(h.syncs.length, 0);
  h.unmount();
});

test("manual incremental update does not force a full import", async () => {
  const h = await harness();
  h.syncs.length = 0;
  h.requests.length = 0;
  assert.equal(h.button("增量更新").props.disabled, false);
  assert.equal(h.button("完整同步").props.disabled, false);
  await h.button("增量更新").props.onClick();
  assert.deepEqual(h.syncs.map(options => options.force), [false]);
  assert.deepEqual(h.requests.filter(request => request.url === "/api/trakt/sync").map(request => JSON.parse(request.options.body).force), [false]);
  assert.equal(h.render().busy, "");
  assert.equal(h.render().error, "");
  assert.match(h.render().feedback, /Trakt 记录已是最新/);
  assert.doesNotMatch(textContent(h.render().tree), /新增作品|新增观看|重复观看记录|重新匹配|当前未匹配/);
  h.unmount();
});

test("both actions stay visible while incremental updates wait for the first complete import", async () => {
  const initial = await harness({ statuses: [{ ...connected, lastSyncedAt: "" }, connected] });
  assert.equal(initial.button("增量更新").props.disabled, true);
  assert.match(initial.button("增量更新").props.title, /先完成首次完整同步/);
  assert.equal(initial.button("首次完整同步").props.disabled, false);
  assert.equal(initial.syncs.length, 0);
  await initial.button("首次完整同步").props.onClick();
  assert.equal(initial.syncs.length, 1);
  assert.equal(initial.syncs[0].force, true);
  assert.equal(initial.button("增量更新").props.disabled, false);
  assert.equal(initial.button("完整同步").props.disabled, false);
  initial.unmount();

  const previous = await harness();
  assert.equal(previous.render().syncLabel, "增量更新");
  assert.equal(previous.syncs.length, 0);
  previous.unmount();
});

test("unmapped history can be retried using only records with episode TMDB ids", async () => {
  const title = { id: "trakt-tv-10", tmdbId: 10, tmdbMediaType: "tv", traktId: 70, source: "Trakt" };
  const duplicateTitle = { ...title, tmdbMediaType: "movie" };
  const record = { id: "trakt-tv-10-trakt-unmapped", consultationId: title.id,
    mode: "trakt-unmapped", traktHistory: [
      { id: "event-with-id", season: 1, episode: 1, episodeTmdbId: 101 },
      { id: "event-without-id", season: 1, episode: 2 },
    ] };
  const payload = { consultations: [title], watchCheckins: [{ ...record, mode: "season", season: "2",
    traktHistory: [{ ...record.traktHistory[0], mappedSeason: 2, mappedEpisode: 62 }] }],
    sourceSnapshot: { complete: false, incremental: true } };
  const applied = [];
  const alreadyMapped = { ...record, id: "already-mapped", traktHistory: payload.watchCheckins[0].traktHistory };
  const h = await harness({ consultations: [title, duplicateTitle], watchCheckins: [record, alreadyMapped], remapResult: {
    payload, summary: { mapped: 1, unmapped: 1 },
  }, applyResult: { localCacheSaved: true, unmapped: 266 }, onApply: value => applied.push(value) });
  assert.equal(h.button("尝试映射（1）").props.disabled, false);
  assert.doesNotMatch(textContent(h.render().tree), /其中 1 条带有未映射的单集 TMDB ID|已保留 1 条/);
  await h.button("尝试映射（1）").props.onClick();
  const request = h.requests.find(item => item.url === "/api/trakt/remap");
  assert.ok(request);
  const body = JSON.parse(request.options.body);
  assert.deepEqual(body.consultations, [title]);
  assert.deepEqual(body.watchCheckins, [record]);
  assert.equal(applied.length, 1);
  assert.deepEqual(applied[0], payload);
  assert.match(h.render().feedback, /匹配 1 次观看；当前仍有 266 条观看记录未匹配/);
  assert.equal(h.render().summary.unresolved, 266);
  assert.match(textContent(h.render().tree), /重新匹配1 次观看当前未匹配266 次观看/);
  assert.equal(h.render().error, "");
  h.unmount();
});

test("zero confirmed mappings keep all 266 unmatched Trakt history records and explain the candidate count", async () => {
  const title = { id: "trakt-tv-10", tmdbId: 10, tmdbMediaType: "tv", traktId: 70, source: "Trakt" };
  const record = { id: "trakt-tv-10-trakt-unmapped", consultationId: title.id, tmdbId: 10, tmdbMediaType: "tv",
    mode: "trakt-unmapped", traktHistory: [{ id: "event-1", season: 1, episode: 1, episodeTmdbId: 101 }] };
  const h = await harness({ consultations: [title], watchCheckins: [record], remapResult: {
    payload: { consultations: [title], watchCheckins: [record] }, summary: { mapped: 0, unmapped: 266 },
  }, applyResult: { localCacheSaved: true, unmapped: 266 } });
  assert.doesNotMatch(textContent(h.render().tree), /其中 1 条带有未映射的单集 TMDB ID|其余 0 条|已保留 1 条/);
  await h.button("尝试映射（1）").props.onClick();
  assert.match(h.render().feedback, /本次尝试未找到可确认的对应集数，仍有 266 条观看记录未匹配；原始记录已保留/);
  assert.equal(h.render().summary.remapped, 0);
  assert.equal(h.render().summary.unresolved, 266);
  assert.equal(h.render().error, "");
  h.unmount();
});

test("Ducklog unmapped events without episode TMDB ids can retry by season and episode number", async () => {
  const ducklog = { ...connected, provider: "ducklog", providerName: "Ducklog", supportsRatings: false };
  const title = { id: "trakt-tv-10", tmdbId: 10, tmdbMediaType: "tv", title: "Ducklog series", source: "Ducklog", platform: "Ducklog" };
  const record = { id: "trakt-tv-10-unmapped", consultationId: title.id, tmdbId: 10, tmdbMediaType: "tv",
    mode: "trakt-unmapped", season: "", episodes: [],
    traktHistory: [{ id: "duck-event", season: 1, episode: 2, sourceAccountId: "ducklog:viewer" }] };
  const payload = { consultations: [title], watchCheckins: [{ ...record, mode: "season", season: "1",
    traktHistory: [{ ...record.traktHistory[0], episodeTmdbId: 102, mappedSeason: 1, mappedEpisode: 2 }] }],
    sourceSnapshot: { provider: "ducklog", complete: false, incremental: true } };
  const h = await harness({ statuses: [ducklog], consultations: [title], watchCheckins: [record],
    remapResult: { payload, summary: { mapped: 1, unmapped: 0 } }, applyResult: { localCacheSaved: true, unmapped: 0 } });
  assert.equal(h.button("尝试映射（1）").props.disabled, false);
  await h.button("尝试映射（1）").props.onClick();
  const request = h.requests.find(item => item.url === "/api/trakt/remap");
  assert.equal(JSON.parse(request.options.body).provider, "ducklog");
  assert.match(h.render().feedback, /匹配 1 次观看；当前仍有 0 条观看记录未匹配/);
  assert.equal(h.render().summary.remapped, 1);
  h.unmount();
});

test("archived unmapped events are ignored while active season 0 specials remain retryable", async () => {
  const ducklog = { ...connected, provider: "ducklog", providerName: "Ducklog", supportsRatings: false };
  const title = { id: "trakt-tv-10", tmdbId: 10, tmdbMediaType: "tv", title: "Ducklog series", source: "Ducklog", platform: "Ducklog" };
  const record = { id: "trakt-tv-10-unmapped", consultationId: title.id, tmdbId: 10, tmdbMediaType: "tv",
    mode: "trakt-unmapped", season: "", episodes: [], traktHistory: [
      { id: "special-1", season: 0, episode: 1, episodeTmdbId: 501, sourceAccountId: "ducklog:viewer", sourceActive: true },
      { id: "archived-1", season: 1, episode: 41, episodeTmdbId: 999, sourceAccountId: "trakt:old", sourceActive: false },
    ] };
  const archivedOnly = await harness({ statuses: [ducklog], consultations: [title],
    watchCheckins: [{ ...record, traktHistory: [record.traktHistory[1]] }] });
  assert.doesNotMatch(textContent(archivedOnly.render().tree), /尝试映射/);
  archivedOnly.unmount();

  const payload = { consultations: [title], watchCheckins: [{ ...record, traktHistory: [
    { ...record.traktHistory[0], mappedSeason: 0, mappedEpisode: 1 },
  ] }], sourceSnapshot: { provider: "ducklog", complete: false, incremental: true } };
  const h = await harness({ statuses: [ducklog], consultations: [title], watchCheckins: [record],
    remapResult: { payload, summary: { mapped: 1, unmapped: 0 } }, applyResult: { localCacheSaved: true, unmapped: 0 } });
  assert.equal(h.button("尝试映射（1）").props.disabled, false);
  await h.button("尝试映射（1）").props.onClick();
  const request = h.requests.find(item => item.url === "/api/trakt/remap");
  const body = JSON.parse(request.options.body);
  assert.deepEqual(body.watchCheckins[0].traktHistory.map(event => event.id), ["special-1"]);
  assert.match(h.render().feedback, /匹配 1 次观看；当前仍有 0 条观看记录未匹配/);
  h.unmount();
});

test("sync progress is visible only while the operation is running", async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const h = await harness({
    runSync: async options => {
      options.onProgress("正在读取观看历史 · 第 1 页 / 2");
      await gate;
      return { imported: true, lastSyncedAt: "2026-12-06T00:00:00Z" };
    },
  });
  const pending = h.button("增量更新").props.onClick();
  await flush();
  assert.match(textContent(h.render().tree), /正在读取观看历史 · 第 1 页 \/ 2/);
  release();
  await pending;
  assert.doesNotMatch(textContent(h.render().tree), /正在读取观看历史/);
  assert.equal(h.render().busy, "");
  h.unmount();
});

test("a manual full sync forces a full import and uses its button label in partial feedback", async () => {
  const h = await harness({
    syncResult: { imported: true, partial: true, sourceSnapshot: { mode: "full", reason: "activity_check_unavailable" } },
  });
  await h.button("完整同步").props.onClick();
  assert.deepEqual(h.syncs.map(options => options.force), [true]);
  assert.deepEqual(h.requests.filter(request => request.url === "/api/trakt/sync").map(request => JSON.parse(request.options.body).force), [true]);
  assert.match(h.render().feedback, /^完整同步未完成：暂时无法核对 Trakt 的最新状态/);
  assert.match(h.render().feedback, /稍后重试“完整同步”/);
  assert.equal(h.render().busy, "");
  assert.equal(h.render().error, "");
  h.unmount();
});

test("an incomplete full sync reports how many automatic retries were attempted", async () => {
  const initial = { ...connected, lastSyncedAt: "", needsInitialSync: true };
  const h = await harness({
    statuses: [initial],
    syncResult: {
      partial: true,
      automaticRetries: 2,
      sourceSnapshot: { mode: "full", reason: "pagination_changed" },
    },
  });

  await h.button("首次完整同步").props.onClick();

  assert.match(h.render().feedback, /首次完整同步未完成：Trakt 在分页读取期间更新了记录（已自动重试 2 次）/);
  assert.equal(h.render().connection.needsInitialSync, true);
  h.unmount();
});

test("both actions are disabled while either kind of synchronization is pending", async () => {
  for (const full of [false, true]) {
    let complete;
    const syncResult = new Promise(resolve => { complete = resolve; });
    const h = await harness({ syncResult });
    const pending = h.button(full ? "完整同步" : "增量更新").props.onClick();
    assert.equal(h.button(full ? "增量更新" : "更新中…").props.disabled, true);
    assert.equal(h.button(full ? "同步中…" : "完整同步").props.disabled, true);
    complete({ unchanged: true });
    await pending;
    assert.equal(h.button("增量更新").props.disabled, false);
    assert.equal(h.button("完整同步").props.disabled, false);
    h.unmount();
  }
});

test("account-scoped initial sync status takes priority over legacy sync timestamps", async () => {
  const initial = await harness({ statuses: [{ ...connected, needsInitialSync: true }] });
  assert.equal(initial.button("首次完整同步").props.disabled, false);
  assert.equal(initial.button("增量更新").props.disabled, true);
  await initial.button("首次完整同步").props.onClick();
  assert.deepEqual(initial.requests.filter(request => request.url === "/api/trakt/sync").map(request => JSON.parse(request.options.body).force), [true]);
  initial.unmount();

  const ready = await harness({ statuses: [{ ...connected, lastSyncedAt: "", needsInitialSync: false }] });
  assert.equal(ready.button("增量更新").props.disabled, false);
  await ready.button("增量更新").props.onClick();
  assert.deepEqual(ready.requests.filter(request => request.url === "/api/trakt/sync").map(request => JSON.parse(request.options.body).force), [false]);
  ready.unmount();
});

test("a verified cloud save with a failed phone cache shows a recovery message without a sync error", async () => {
  const h = await harness({ syncResult: { imported: true, localCacheSaved: false } });
  await h.button("增量更新").props.onClick();
  assert.match(h.render().feedback, /云端保存已完成，但本机缓存写入失败；重新打开可从云端恢复/);
  assert.equal(h.render().error, "");
  assert.equal(h.button("增量更新").props.disabled, false);
  h.unmount();
});

test("Trakt completion and server time appear while a later TMDB batch is still pending", async () => {
  const lastSyncedAt = "2026-12-20T08:05:29.486Z";
  const applyResult = { summary: { addedTitles: 1, addedHistory: 3, matchedHistory: 7659 } };
  const batch = Promise.withResolvers();
  const h = await harness({
    statuses: [{ ...connected, lastSyncedAt: "", needsInitialSync: true }, new Error("status unavailable")],
    async runSync({ exportTmdb, signal }) {
      const tmdb = await exportTmdb({ applyResult, lastSyncedAt, signal });
      return { ...applyResult, imported: true, lastSyncedAt, tmdb };
    },
    onExport({ onProgress }) {
      onProgress?.("TMDB 已确认 5 项，正在继续更新…");
      return batch.promise;
    },
  });
  const operation = h.button("首次完整同步").props.onClick();
  await flush();
  assert.equal(h.render().connection.lastSyncedAt, lastSyncedAt);
  assert.equal(h.render().connection.needsInitialSync, false);
  assert.equal(h.render().summary.summary.addedHistory, 3);
  assert.match(h.render().feedback, /Trakt.*已保存.*TMDB.*5 项/);
  assert.equal(h.button("完整同步").props.disabled, true);
  assert.equal(h.button("增量更新").props.disabled, true);
  batch.resolve({ ok: false, exported: 5, errors: [{ message: "TMDB 本批次未确认" }] });
  await operation;
  assert.equal(h.render().connection.lastSyncedAt, lastSyncedAt);
  assert.equal(h.button("增量更新").props.disabled, false);
  assert.match(h.render().feedback, /TMDB.*5 项/);
  assert.match(h.render().error, /本批次未确认.*连接状态暂时无法刷新/);
  h.unmount();
});

test("a status refresh failure preserves saved results and enables incremental updates after completion", async () => {
  for (const syncResult of [
    { imported: true, localCacheSaved: false },
    { imported: true, incremental: true, localCacheSaved: false },
    { unchanged: true },
  ]) {
    const h = await harness({
      statuses: [{ ...connected, lastSyncedAt: "", needsInitialSync: true }, new Error("status unavailable"), connected],
      syncResult,
    });
    await h.button("首次完整同步").props.onClick();
    assert.match(h.render().feedback, syncResult.unchanged ? /Trakt 记录已是最新/ : /云端保存已完成，但本机缓存写入失败/);
    assert.match(h.render().error, /连接状态暂时无法刷新/);
    assert.equal(h.render().connection.needsInitialSync, false);
    assert.equal(h.button("增量更新").props.disabled, false);
    assert.equal(h.button("完整同步").props.disabled, false);
    await h.button("重新检查连接").props.onClick();
    assert.equal(h.render().error, "");
    assert.equal(h.render().connection.lastSyncedAt, connected.lastSyncedAt);
    h.unmount();
  }
});

test("a partial saved import keeps incremental updates disabled when the status refresh fails", async () => {
  const h = await harness({
    statuses: [{ ...connected, lastSyncedAt: "", needsInitialSync: true }, new Error("status unavailable")],
    syncResult: { imported: true, partial: true, sourceSnapshot: { reason: "pagination_changed" }, localCacheSaved: false },
  });
  await h.button("首次完整同步").props.onClick();
  assert.match(h.render().feedback, /^首次完整同步未完成：Trakt 在分页读取期间更新了记录/);
  assert.match(h.render().feedback, /稍后重试“首次完整同步”，重复记录会自动跳过/);
  assert.match(h.render().feedback, /云端保存已完成，但本机缓存写入失败/);
  assert.match(h.render().error, /连接状态暂时无法刷新/);
  assert.equal(h.render().connection.needsInitialSync, true);
  assert.equal(h.button("增量更新").props.disabled, true);
  assert.equal(h.button("首次完整同步").props.disabled, false);
  h.unmount();
});

test("a partial incremental update recommends retrying the incremental update", async () => {
  const h = await harness({
    statuses: [connected, connected],
    syncResult: { imported: true, partial: true, sourceSnapshot: { mode: "incremental", reason: "pagination_changed" } },
  });
  await h.button("增量更新").props.onClick();
  assert.match(h.render().feedback, /增量更新未完成：Trakt 在分页读取期间更新了记录/);
  assert.match(h.render().feedback, /稍后重试“增量更新”，重复记录会自动跳过/);
  assert.doesNotMatch(h.render().feedback, /完整同步未完成/);
  h.unmount();
});

test("a failed retry displays the saved partial result alongside the original error", async () => {
  const syncError = Object.assign(new Error("Trakt 授权已失效，请重新连接。"), { code: "needs_authorization" });
  const h = await harness({ syncError, partialSaved: true });
  await h.button("完整同步").props.onClick();
  assert.match(h.render().feedback, /上一轮.*已保存/);
  assert.equal(h.render().error, syncError.message);
  assert.equal(h.render().connection.needsAuthorization, true);
  assert.equal(h.render().connection.lastSyncedAt, connected.lastSyncedAt);
  h.unmount();
});

test("a failed synchronization keeps the initial watermark and does not refresh status", async () => {
  const h = await harness({
    statuses: [{ ...connected, lastSyncedAt: "", needsInitialSync: true }],
    syncError: new Error("cloud verification failed"),
  });
  await h.button("首次完整同步").props.onClick();
  assert.equal(h.render().error, "cloud verification failed");
  assert.equal(h.render().feedback, "");
  assert.equal(h.render().connection.needsInitialSync, true);
  assert.equal(h.button("增量更新").props.disabled, true);
  assert.equal(h.requests.filter(request => request.url === "/api/trakt/status").length, 1);
  h.unmount();
});

test("status refresh failure retains an independent TMDB export error", async () => {
  const h = await harness({
    statuses: [connected, new Error("status unavailable")],
    syncResult: { imported: true, tmdb: { ok: false, failed: 1, errors: ["TMDB unavailable"] } },
  });
  await h.button("增量更新").props.onClick();
  assert.match(h.render().feedback, /Trakt 观影记录与评分已保存/);
  assert.match(h.render().error, /TMDB unavailable/);
  assert.match(h.render().error, /连接状态暂时无法刷新/);
  h.unmount();
});

test("an incomplete TMDB batch reports the remaining count and directs a saved Trakt user to incremental retry", async () => {
  const h = await harness({ statuses: [connected], syncResult: { imported: true,
    tmdb: { ok: false, exported: 5, pending: 6, failed: 1, errors: [{ code: "export_timeout", message: "本次 TMDB 出口已到时限" }] } } });
  await h.button("完整同步").props.onClick();
  assert.match(h.render().feedback, /Trakt.*已保存.*TMDB.*5 项.*7 项待处理/);
  assert.match(h.render().error, /时限.*增量更新/);
  assert.equal(h.button("增量更新").props.disabled, false);
  h.unmount();
});

test("resuming pending authorization synchronizes once after authorization succeeds", async () => {
  const h = await harness({ statuses: [
    { configured: true, connected: false, pending: true, attemptId: "attempt-1" },
    connected,
  ] });
  assert.deepEqual(h.requests.map(request => request.url), [
    "/api/trakt/status", "/api/trakt/status?attemptId=attempt-1", "/api/trakt/sync", "/api/trakt/status",
  ]);
  assert.equal(h.syncs.length, 1);
  assert.equal(h.syncs[0].force, false);
  assert.equal(h.render().connection.connected, true);
  assert.equal(h.render().busy, "");
  h.unmount();
});

test("Ducklog status uses Ducklog labels and does not claim ratings were saved", async () => {
  const ducklog = { ...connected, provider: "ducklog", providerName: "Ducklog", supportsRatings: false };
  const h = await harness({
    statuses: [ducklog],
    syncResult: { imported: true, unchanged: false,
      sourceSnapshot: { provider: "ducklog", supportsRatings: false },
      summary: { addedTitles: 0, matchedTitles: 0, addedHistory: 0, matchedHistory: 0 } },
  });
  const text = textContent(h.render().tree);
  assert.match(text, /Ducklog 观影同步/);
  assert.doesNotMatch(text, /Trakt 观影同步/);
  await h.button("增量更新").props.onClick();
  assert.match(h.render().feedback, /Ducklog 观影记录已保存/);
  assert.doesNotMatch(h.render().feedback, /评分/);
  h.unmount();
});
