const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { timingSafeEqual } = require("node:crypto");

function route(secret = "cron-test-secret", dependencies = {}) {
  const context = vm.createContext({
    Buffer,
    Request,
    Response,
    URL,
    timingSafeEqual,
    console: { error() {} },
    process: { env: { CRON_SECRET: secret } },
    ...dependencies,
  });
  const source = fs.readFileSync(path.join(__dirname, "..", "app/api/trakt/scheduled-sync/route.js"), "utf8")
    .replace(/^import .*;\r?\n/gm, "")
    .replace(/export /g, "");
  vm.runInContext(source, context);
  return context;
}

test("scheduled Trakt sync rejects requests without the Vercel cron secret", async () => {
  const context = route();
  const missing = await context.GET(new Request("https://workbench.test/api/trakt/scheduled-sync"));
  assert.equal(missing.status, 401);
  const wrong = await context.GET(new Request("https://workbench.test/api/trakt/scheduled-sync", {
    headers: { Authorization: "Bearer wrong" },
  }));
  assert.equal(wrong.status, 401);
});

test("daily 7 AM Beijing schedule keeps the existing reminder jobs", () => {
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "vercel.json"), "utf8"));
  assert.deepEqual(config.crons.map(({ path: cronPath, schedule }) => ({ path: cronPath, schedule })), [
    { path: "/api/push/cron", schedule: "0 2 * * *" },
    { path: "/api/push/cron", schedule: "0 7 * * *" },
    { path: "/api/trakt/scheduled-sync", schedule: "0 23 * * *" },
  ]);
});

test("authorized daily sync never forces a full refresh", async () => {
  let syncs = 0;
  const lastSyncedAt = "2026-12-06T23:00:00.000Z";
  const context = route("cron-test-secret", {
    createSession: () => "test-session",
    sessionCookieName: "workbench-session",
    syncConfig: () => ({}),
    runTraktSync: async options => {
      syncs++;
      assert.equal(options.force, false);
      return { imported: true, incremental: true };
    },
    traktStatus: async () => Response.json({ lastSyncedAt }),
  });
  const response = await context.GET(new Request("https://workbench.test/api/trakt/scheduled-sync", {
    headers: { Authorization: "Bearer cron-test-secret" },
  }));
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(syncs, 1);
  assert.equal(result.ok, true);
  assert.equal(result.incremental, true);
  assert.equal(result.lastSyncedAt, lastSyncedAt);
});
