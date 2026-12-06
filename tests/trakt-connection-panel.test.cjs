const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { loadBindings, transform } = require("next/dist/build/swc");

const source = fs.readFileSync(path.join(__dirname, "../app/components/trakt-connection-panel.jsx"), "utf8");
const component = source
  .replace(/^import .*;\r?\n/gm, "")
  .replace("export default function", "function")
  .replace("  return <section", "  return { connection, busy, error, refresh, synchronize, syncLabel, tree: <section")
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

async function harness({ statuses = [connected], owner = "personal-workbench" } = {}) {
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
    useEffect(callback) { if (!mounted) effects.push(callback); },
    window: { addEventListener: (name, callback) => listeners.set(name, callback), removeEventListener: name => listeners.delete(name) },
    document,
    setTimeout(callback) { queueMicrotask(callback); return 1; },
    clearTimeout() {},
    async fetch(url, options) {
      requests.push({ url, options });
      const data = url.startsWith("/api/trakt/status")
        ? statuses[Math.min(statusIndex++, statuses.length - 1)] : {};
      return { ok: true, json: async () => data };
    },
    async runTraktSync(options) {
      syncs.push(options);
      await options.request({ step: "start", force: options.force });
      return { unchanged: true };
    },
  });
  vm.runInContext((await compiled).code, context);
  const render = () => {
    cursor = 0;
    return context.TraktConnectionPanel({ session: { user: { id: owner } }, onApply() {}, onExport() {} });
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
  await h.button("增量更新").props.onClick();
  assert.deepEqual(h.syncs.map(options => options.force), [false]);
  assert.deepEqual(h.requests.filter(request => request.url === "/api/trakt/sync").map(request => JSON.parse(request.options.body).force), [false]);
  assert.equal(h.render().busy, "");
  assert.equal(h.render().error, "");
  h.unmount();
});

test("manual action distinguishes the first complete import from later incremental updates", async () => {
  const initial = await harness({ statuses: [{ ...connected, lastSyncedAt: "" }, connected] });
  assert.equal(initial.render().syncLabel, "首次完整同步");
  assert.equal(initial.syncs.length, 0);
  await initial.button("首次完整同步").props.onClick();
  assert.equal(initial.syncs.length, 1);
  assert.equal(initial.syncs[0].force, false);
  assert.equal(initial.render().syncLabel, "增量更新");
  initial.unmount();

  const previous = await harness();
  assert.equal(previous.render().syncLabel, "增量更新");
  assert.equal(previous.syncs.length, 0);
  previous.unmount();
});

test("account-scoped initial sync status takes priority over legacy sync timestamps", async () => {
  const initial = await harness({ statuses: [{ ...connected, needsInitialSync: true }] });
  assert.equal(initial.button("首次完整同步").props.disabled, false);
  await initial.button("首次完整同步").props.onClick();
  assert.deepEqual(initial.requests.filter(request => request.url === "/api/trakt/sync").map(request => JSON.parse(request.options.body).force), [false]);
  initial.unmount();

  const ready = await harness({ statuses: [{ ...connected, lastSyncedAt: "", needsInitialSync: false }] });
  assert.equal(ready.button("增量更新").props.disabled, false);
  await ready.button("增量更新").props.onClick();
  assert.deepEqual(ready.requests.filter(request => request.url === "/api/trakt/sync").map(request => JSON.parse(request.options.body).force), [false]);
  ready.unmount();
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
