const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { timingSafeEqual } = require("node:crypto");

// Vercel evaluates unzoned dates in UTC, independently of the user's device.
process.env.TZ = "UTC";

function route(plans = [], options = {}) {
  const now = Date.parse(options.now || "2026-12-07T02:00:00Z");
  class ServerDate extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  const sent = [], updates = [], removed = [];
  let configReads = 0;
  const subscriptions = options.subscriptions || [{ user_id: "test-account", endpoint: "device-1", subscription: { endpoint: "device-1", valid: true } }];
  const supabase = {
    from(table) {
      if (table === "workbench_records") return {
        select: () => ({ eq: () => ({ like: async () => ({ data: [{ id: "plans-row", title: "test-account:plans", note: JSON.stringify(plans) }] }) }) }),
        update: value => ({ eq: async (field, id) => { updates.push({ field, id, value }); return {}; } }),
      };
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
  return { context, request, sent, updates, removed, configReads: () => configReads };
}

test("the 10 AM Beijing batch sends a 9 AM unzoned reminder on a UTC server", async () => {
  const h = route([{ id: "morning", title: "Morning task", reminderAt: "2026-12-07T09:00" }]);
  const response = await h.context.GET(h.request());
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, sent: 1 });
  assert.equal(h.sent[0].payload.body, "Morning task");
  const saved = JSON.parse(h.updates[0].value.note);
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
    assert.equal(JSON.parse(h.updates[0].value.note).at(-1).reminderSentAt, undefined);
  }
});

test("explicit Z and positive or negative offsets retain their absolute time", async () => {
  const reminders = ["2026-12-07T01:00:00Z", "2026-12-07T09:00+08:00", "2026-12-07T09:00+0800", "2026-12-06T20:00-05:00"];
  const h = route(reminders.map((reminderAt, index) => ({ id: String(index), title: String(index), reminderAt }))
    .concat({ id: "later-utc", title: "Later UTC", reminderAt: "2026-12-07T09:00:00Z" }));
  assert.equal((await h.context.GET(h.request())).status, 200);
  assert.deepEqual(h.sent.map(item => item.payload.body), ["0", "1", "2", "3"]);
  assert.equal(JSON.parse(h.updates[0].value.note).at(-1).reminderSentAt, undefined);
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
    { user_id: "test-account", endpoint: "device-1", subscription: { endpoint: "device-1", valid: true } },
    { user_id: "test-account", endpoint: "device-2", subscription: { endpoint: "device-2", valid: true } },
    { user_id: "other-account", endpoint: "other", subscription: { endpoint: "other", valid: true } },
    { user_id: "test-account", endpoint: "invalid", subscription: { endpoint: "invalid", valid: false } },
  ];
  const h = route([{ id: "due", title: "Due", reminderAt: "2026-12-07T01:00:00Z" }], { subscriptions });
  assert.deepEqual(await (await h.context.GET(h.request())).json(), { ok: true, sent: 2 });
  assert.deepEqual(h.sent.map(item => item.endpoint), ["device-1", "device-2"]);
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
