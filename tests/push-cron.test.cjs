const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { timingSafeEqual } = require("node:crypto");
const { harness, legacy } = require("./helpers/sync-harness.cjs");

// Vercel evaluates unzoned dates in UTC, independently of the user's device.
process.env.TZ = "UTC";

function route(plans = [], options = {}) {
  const now = Date.parse(options.now || "2026-12-07T02:00:00Z");
  class ServerDate extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  const sent = [], updates = [], removed = [], reads = [];
  const api = harness([...(options.history || []), legacy("plans", plans, 1)]);
  const database = api.context.createClient();
  let configReads = 0;
  const subscriptions = options.subscriptions || [{ user_id: "personal-workbench", endpoint: "device-1", subscription: { endpoint: "device-1", valid: true } }];
  const supabase = {
    from(table) {
      if (table === "workbench_records") return database.from(table);
      assert.equal(table, "push_subscriptions");
      return {
        select: async () => ({ data: subscriptions }),
        delete: () => ({ eq: async (field, endpoint) => { removed.push({ field, endpoint }); return {}; } }),
      };
    },
  };
  const context = vm.createContext({
    Buffer, Request, Response, timingSafeEqual, Date: ServerDate,
    process: { env: { CRON_SECRET: options.secret === undefined ? "cron-test-secret" : options.secret } },
    pushConfig: () => { configReads++; return { supabase }; },
    validSubscription: value => value?.valid === true,
    syncPage: "app_state",
    readOrdinaryState: async config => {
      reads.push(config.userId);
      return api.context.readOrdinaryState(config);
    },
    writeOrdinaryState: async (config, current, patch) => {
      updates.push({ userId: config.userId, revision: current.revision, patch: structuredClone(patch) });
      return api.context.writeOrdinaryState(config, current, patch);
    },
    webpush: { sendNotification: async (subscription, payload) => {
      if (options.send) await options.send(subscription);
      sent.push({ endpoint: subscription.endpoint, payload: JSON.parse(payload) });
    } },
  });
  const source = fs.readFileSync(path.join(__dirname, "..", "app/api/push/cron/route.js"), "utf8")
    .replace(/^import .*;\r?\n/gm, "")
    .replace(/export /g, "");
  vm.runInContext(source, context);
  const request = (authorization = "Bearer cron-test-secret") => new Request("https://workbench.test/api/push/cron", {
    headers: authorization ? { Authorization: authorization } : {},
  });
  return { context, request, sent, updates, removed, reads, api, configReads: () => configReads };
}

test("the 10 AM Beijing batch sends a 9 AM unzoned reminder on a UTC server", async () => {
  const h = route([{ id: "morning", title: "Morning task", reminderAt: "2026-12-07T09:00" }]);
  const response = await h.context.GET(h.request());
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, sent: 1 });
  assert.equal(h.sent[0].payload.body, "Morning task");
  const saved = h.updates[0].patch.plans;
  assert.equal(saved[0].reminderSentAt, "2026-12-07T02:00:00.000Z");
});

test("date-only reminders start at Beijing midnight and future dates are not sent", async () => {
  for (const now of ["2026-12-07T00:00:00+08:00", "2026-12-07T09:00:00+08:00"]) {
    const h = route([
      { id: "past-date", title: "Past date", reminderAt: "2020-01-01" },
      { id: "today", title: "Today", reminderAt: "2026-12-07" },
      { id: "future-date", title: "Future date", reminderAt: "2026-12-08" },
    ], { now });
    assert.deepEqual(await (await h.context.GET(h.request())).json(), { ok: true, sent: 2 });
    assert.deepEqual(h.sent.map(item => item.payload.body), ["Past date", "Today"]);
    assert.equal(h.updates[0].patch.plans.at(-1).reminderSentAt, undefined);
  }
});

test("explicit Z and positive or negative offsets retain their absolute time", async () => {
  const reminders = ["2026-12-07T01:00:00Z", "2026-12-07T09:00+08:00", "2026-12-07T09:00+0800", "2026-12-06T20:00-05:00"];
  const h = route(reminders.map((reminderAt, index) => ({ id: String(index), title: String(index), reminderAt }))
    .concat({ id: "later-utc", title: "Later UTC", reminderAt: "2026-12-07T09:00:00Z" }));
  assert.equal((await h.context.GET(h.request())).status, 200);
  assert.deepEqual(h.sent.map(item => item.payload.body), ["0", "1", "2", "3"]);
  assert.equal(h.updates[0].patch.plans.at(-1).reminderSentAt, undefined);
});

test("not-yet-due, completed, sent and invalid reminders are skipped", async () => {
  const h = route([
    { id: "later", title: "Later", reminderAt: "2026-12-07T10:01" },
    { id: "done", title: "Done", reminderAt: "2026-12-07T09:00", status: "已完成" },
    { id: "sent", title: "Sent", reminderAt: "2026-12-07T09:00", reminderSentAt: "2026-12-07T01:00:00Z" },
    { id: "invalid", title: "Invalid", reminderAt: "invalid" },
    { id: "missing", title: "No reminder" },
  ]);
  assert.deepEqual(await (await h.context.GET(h.request())).json(), { ok: true, sent: 0 });
  assert.equal(h.updates.length, 0);
  assert.equal(h.sent.length, 0);
});

test("the cron rejects missing, invalid or unconfigured authorization before storage", async () => {
  for (const authorization of [null, "Bearer wrong", "Bearer cron-test-secreu"]) {
    const h = route();
    assert.equal((await h.context.GET(h.request(authorization))).status, 401);
    assert.equal(h.configReads(), 0);
    assert.equal(h.sent.length, 0);
  }
  const h = route([], { secret: "" });
  assert.equal((await h.context.GET(h.request())).status, 401);
  assert.equal(h.configReads(), 0);
});

test("a due reminder still reaches every valid subscription belonging to its account", async () => {
  const subscriptions = [
    { user_id: "personal-workbench", endpoint: "device-1", subscription: { endpoint: "device-1", valid: true } },
    { user_id: "personal-workbench", endpoint: "device-2", subscription: { endpoint: "device-2", valid: true } },
    { user_id: "test-workbench", endpoint: "other", subscription: { endpoint: "other", valid: true } },
    { user_id: "personal-workbench", endpoint: "invalid", subscription: { endpoint: "invalid", valid: false } },
    { user_id: "invalid-account", endpoint: "invalid-2", subscription: { endpoint: "invalid-2", valid: false } },
  ];
  const h = route([{ id: "due", title: "Due", reminderAt: "2026-12-07T01:00:00Z" }], { subscriptions });
  assert.deepEqual(await (await h.context.GET(h.request())).json(), { ok: true, sent: 2 });
  assert.deepEqual(h.sent.map(item => item.endpoint), ["device-1", "device-2"]);
  assert.deepEqual(h.reads, ["personal-workbench", "test-workbench"]);
  assert.equal(h.updates[0].userId, "personal-workbench");
  assert.equal(h.updates.length, 1);
});

test("expired subscriptions are removed without marking an undelivered reminder as sent", async () => {
  for (const statusCode of [404, 410, 503]) {
    const h = route([{ id: "due", title: "Due", reminderAt: "2026-12-07T01:00:00Z" }], {
      send: async () => { throw Object.assign(new Error("Synthetic push failure"), { statusCode }); },
    });
    assert.deepEqual(await (await h.context.GET(h.request())).json(), { ok: true, sent: 0 });
    assert.equal(h.updates.length, 0);
    assert.equal(h.removed.length, statusCode === 503 ? 0 : 1);
  }
});

test("only current plans with no deletion marker are sent once across batches", async () => {
  const h = route([
    { id: "keep", title: "Active", reminderAt: "2026-12-07" },
    { id: "gone", title: "Deleted", reminderAt: "2026-12-07" },
    { id: "old", title: "Completed", status: "已完成", reminderAt: "2026-12-07" },
  ], { history: [
    legacy("plans", [{ id: "old", title: "Outdated", reminderAt: "2026-12-07" }]),
    legacy("deletedIds:plans", ["gone"]),
  ] });
  const oldRows = structuredClone(h.api.rows);
  assert.deepEqual(await (await h.context.GET(h.request())).json(), { ok: true, sent: 1 });
  assert.deepEqual(await (await h.context.GET(h.request())).json(), { ok: true, sent: 0 });
  assert.deepEqual(h.sent.map(item => item.payload.body), ["Active"]);
  assert.equal(h.updates.length, 1);
  assert.equal(h.updates[0].patch.plans[1].reminderSentAt, undefined);
  assert.deepEqual(h.api.rows.slice(0, oldRows.length), oldRows);
  const { items } = await (await h.api.read()).json();
  assert.equal(items.plans[2].status, "已完成");
  assert.deepEqual(items["deletedIds:plans"], ["gone"]);
});

test("receipt conflicts preserve edits, changed times, deletions and other receipts without resending", async () => {
  const plans = ["edited", "later", "gone", "removed", "sent"].map(id => ({ id, title: id, reminderAt: "2026-12-07" }));
  const newer = {
    plans: [
      { ...plans[0], title: "Revised", updatedAt: 300 },
      { ...plans[1], reminderAt: "2026-12-09" },
      plans[2],
      { ...plans[4], reminderSentAt: "2026-12-07T01:59:00Z" },
      { id: "new", title: "New", reminderAt: "2026-12-07" },
    ],
    "deletedIds:plans": ["gone"],
    notes: [{ id: "concurrent" }],
  };
  let concurrentRevision;
  const h = route(plans, { send: async () => {
    if (h.sent.length !== plans.length - 1) return;
    const saved = await h.api.write({ changes: newer, expectedOrdinaryRevision: null });
    concurrentRevision = (await saved.json()).ordinaryRevision;
  } });
  assert.deepEqual(await (await h.context.GET(h.request())).json(), { ok: true, sent: 5 });
  assert.equal(h.sent.length, 5);
  assert.ok(concurrentRevision);
  assert.deepEqual(h.updates.map(update => update.revision), [null, concurrentRevision]);
  const expected = structuredClone(newer);
  expected.plans[0].reminderSentAt = "2026-12-07T02:00:00.000Z";
  assert.deepEqual(h.updates[1].patch, { plans: expected.plans });
  assert.deepEqual((await (await h.api.read()).json()).items, expected);
});

test("conflict exhaustion and storage failures report errors without repeating delivery", async () => {
  for (const failure of ["conflict", "read", "write"]) {
    const h = route([{ id: "due", reminderAt: "2026-12-07" }]);
    const fail = async () => { throw new Error("internal database details"); };
    if (failure === "read") h.context.readOrdinaryState = fail;
    if (failure === "write") h.context.writeOrdinaryState = fail;
    if (failure === "conflict") h.context.writeOrdinaryState = async () => null;
    const response = await h.context.GET(h.request());
    assert.equal(response.status, failure === "conflict" ? 409 : 500);
    const { error } = await response.json();
    assert.match(error, /提醒/);
    assert.doesNotMatch(error, /internal database details/);
    assert.equal(h.reads.length, { conflict: 3, read: 0, write: 1 }[failure]);
    assert.equal(h.sent.length, failure === "read" ? 0 : 1);
  }
});
