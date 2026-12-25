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
    console: { error() {}, info() {} },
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
      await options.request({ step: "start", force: false });
      return { imported: true, incremental: true, lastSyncedAt };
    },
    traktSync: async (request, options) => {
      assert.equal(options?.scheduled, true);
      return Response.json({});
    },
    traktStatus: async () => Response.json({ connected: true, needsInitialSync: false, lastSyncedAt }),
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

async function scheduledResult(result, status) {
  const logs = [];
  const context = route("cron-test-secret", {
    createSession: () => "test-session",
    sessionCookieName: "workbench-session",
    syncConfig: () => ({}),
    runTraktSync: async () => result,
    traktStatus: async () => Response.json({ username: "private-name", connected: true, ...status }),
    console: { info: message => logs.push(JSON.parse(message)), error: error => logs.push(error) },
  });
  const response = await context.GET(new Request("https://workbench.test/api/trakt/scheduled-sync", {
    headers: { Authorization: "Bearer cron-test-secret" },
  }));
  assert.doesNotMatch(JSON.stringify(logs), /private-|cron-test-secret|test-session/);
  return { status: response.status, body: await response.json(), log: logs[0] };
}

test("daily sync reports a partial save as incomplete even with an older successful watermark", async () => {
  const previous = "2026-12-06T23:00:00.000Z";
  const result = await scheduledResult({ imported: true, partial: true, summary: { addedHistory: 3 },
    sourceSnapshot: { mode: "incremental", reason: "activity_check_unavailable", accountId: "private-id" },
  }, { lastSyncedAt: previous, needsInitialSync: false });
  assert.equal(result.status, 503);
  assert.equal(result.body.ok, false);
  assert.equal(result.body.imported, true);
  assert.equal(result.body.lastSyncedAt, previous);
  assert.equal(result.log.mode, "incremental");
  assert.equal(result.log.partial, true);
  assert.equal(result.log.watermarkConfirmed, false);
  assert.equal(result.log.lastSyncedAt, null);
  assert.equal(result.log.addedHistory, 3);
  assert.equal(result.log.code, "activity_check_unavailable");
  assert.equal(result.log.tmdb, null);
});

test("daily sync records confirmed Trakt progress separately from unfinished TMDB work", async () => {
  const lastSyncedAt = "2026-12-06T23:00:00.000Z";
  for (const mode of ["full", "incremental", "unchanged"]) {
    const result = await scheduledResult({ lastSyncedAt, imported: mode !== "unchanged", unchanged: mode === "unchanged",
      incremental: mode === "incremental", accountId: "private-id", summary: { addedHistory: 2, titles: ["private-title"] },
      tmdb: { ok: false, exported: 8, unchanged: 109, pending: 14, failed: 1, errors: [{ code: "export_timeout", operation: "private-operation", message: "private-error" }] },
    }, { lastSyncedAt, needsInitialSync: false });
    assert.equal(result.status, 200);
    assert.equal(result.body.ok, true);
    assert.equal(result.log.phase, "scheduled_trakt_sync");
    assert.equal(result.log.mode, mode);
    assert.equal(result.log.partial, false);
    assert.equal(result.log.watermarkConfirmed, true);
    assert.equal(result.log.lastSyncedAt, lastSyncedAt);
    assert.deepEqual(result.log.tmdb, { ok: false, exported: 8, unchanged: 109, pending: 14, failed: 1, code: "export_timeout" });
  }
});

test("a missing first sync watermark cannot be reported as verified, and unknown error details stay out of logs", async () => {
  const result = await scheduledResult({ imported: true, tmdb: { ok: false, errors: [{ code: "private-code" }] } },
    { lastSyncedAt: "", needsInitialSync: true });
  assert.equal(result.status, 503);
  assert.equal(result.body.ok, false);
  assert.equal(result.log.watermarkConfirmed, false);
  assert.equal(result.log.tmdb.code, "unknown");
});

test("daily sync requires matching completion and account status receipts", async () => {
  const lastSyncedAt = "2026-12-06T23:00:00.000Z";
  const status = { lastSyncedAt, needsInitialSync: false };
  const saved = { imported: true, lastSyncedAt };
  for (const [receipt, readback] of [
    [{ imported: true }, status],
    [{ unchanged: true, lastSyncedAt: "" }, status],
    [saved, { lastSyncedAt }],
    [saved, { ...status, connected: undefined }],
    [saved, { ...status, connected: false }],
    [saved, { ...status, needsInitialSync: true }],
    [saved, { ...status, lastSyncedAt: "2026-12-05T23:00:00.000Z" }],
    [saved, { ...status, lastSyncedAt: "2026-12-07T23:00:00.000Z" }],
  ]) {
    const result = await scheduledResult(receipt, readback);
    assert.equal(result.status, 503);
    assert.equal(result.body.ok, false);
    assert.equal(result.log.watermarkConfirmed, false);
    assert.equal(result.log.lastSyncedAt, null);
    assert.equal(result.log.code, "sync_incomplete");
  }
});

test("scheduled Ducklog snapshots keep provider and non-rating merge options", async () => {
  const lastSyncedAt = "2026-12-06T23:00:00.000Z";
  const snapshot = { provider: "ducklog", supportsRatings: false, complete: true, stable: true,
    accountId: "ducklog:viewer", snapshotAt: "2026-12-06T23:00:00.000Z" };
  let applied;
  const context = route("cron-test-secret", {
    createSession: () => "test-session",
    sessionCookieName: "workbench-session",
    syncConfig: () => ({}),
    runTraktSync: async ({ applyImport, exportTmdb }) => {
      await applyImport({ consultations: [], watchCheckins: [], sourceSnapshot: snapshot }, new AbortController().signal);
      await exportTmdb();
      return { imported: true, lastSyncedAt, sourceSnapshot: snapshot };
    },
    applyScheduledTraktImport: async (config, payload, options) => {
      applied = { payload, options };
      return { summary: {} };
    },
    exportTraktToTmdb: async () => ({ ok: true, exported: 0, unchanged: 0, pending: 0, failed: 0, errors: [] }),
    traktStatus: async () => Response.json({ connected: true, needsInitialSync: false, lastSyncedAt }),
  });
  const response = await context.GET(new Request("https://workbench.test/api/trakt/scheduled-sync", {
    headers: { Authorization: "Bearer cron-test-secret" },
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(JSON.stringify(applied.options)), {
    provider: "ducklog", supportsRatings: false, complete: true,
    sourceAccountId: "ducklog:viewer", snapshotAt: snapshot.snapshotAt,
  });
});
