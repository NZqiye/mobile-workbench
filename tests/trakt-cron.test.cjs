const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function route(secret = "cron-test-secret") {
  const context = vm.createContext({
    Buffer,
    Request,
    Response,
    URL,
    console: { error() {} },
    process: { env: { CRON_SECRET: secret } },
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

test("Sunday midnight Beijing schedule keeps the existing reminder jobs", () => {
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "vercel.json"), "utf8"));
  assert.deepEqual(config.crons.map(({ path: cronPath, schedule }) => ({ path: cronPath, schedule })), [
    { path: "/api/push/cron", schedule: "0 2 * * *" },
    { path: "/api/push/cron", schedule: "0 7 * * *" },
    { path: "/api/trakt/scheduled-sync", schedule: "0 16 * * 0" },
  ]);
});
