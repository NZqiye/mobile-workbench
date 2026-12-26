const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");
const { createWatchPageHarness } = require("./helpers/watch-page-harness.cjs");

const root = path.resolve(__dirname, "..");
const source = file => fs.readFileSync(path.join(root, file), "utf8").replace(/^import .*;\r?\n/gm, "").replace(/export /g, "");
const result = (data, status = 200, headers = {}) => Response.json(data, { status, headers });
const token = (access = "private-access", refresh = "private-refresh", expires = 3600) => ({
  access_token: access, refresh_token: refresh, expires_in: expires, token_type: "bearer", created_at: Math.floor(Date.now() / 1000),
});

function harness(overrides = {}) {
  const rows = [];
  const calls = [];
  const queries = [];
  const warnings = [];
  let sequence = 0;
  const state = { fetch: overrides.fetch || (async url => url.includes("/oauth/token") ? result(token()) : result({ user: { username: "viewer", ids: { uuid: "account-1" } } })), beforeQuery: null };
  class Query {
    constructor() { this.filters = []; this.orders = []; this.operation = "select"; }
    select() { return this; }
    eq(name, value) { this.filters.push([name, value]); return this; }
    order(name, { ascending }) { this.orders.push([name, ascending]); return this; }
    limit(value) { this.maximum = value; return this; }
    insert(value) { this.operation = "insert"; this.value = value; return this; }
    update(value) { this.operation = "update"; this.value = value; return this; }
    async execute() {
      queries.push(this);
      if (state.beforeQuery) await state.beforeQuery(this);
      if (this.operation === "insert") {
        const row = { ...this.value, id: crypto.randomUUID(), created_at: new Date(Date.now() + sequence++).toISOString() };
        rows.push(row);
        return { data: [{ ...row }], error: null };
      }
      let matches = rows.filter(row => this.filters.every(([name, value]) => row[name] === value));
      if (this.operation === "update") matches.forEach(row => Object.assign(row, this.value));
      matches = [...matches].sort((left, right) => {
        for (const [name, ascending] of this.orders) {
          const compared = String(left[name]).localeCompare(String(right[name]));
          if (compared) return ascending ? compared : -compared;
        }
        return 0;
      });
      if (this.maximum) matches = matches.slice(0, this.maximum);
      return { data: matches.map(row => ({ ...row })), error: null };
    }
    then(resolve, reject) { return this.execute().then(resolve, reject); }
  }
  const context = vm.createContext({
    ...crypto, Blob, Buffer, Request, Response, URL, AbortSignal, AbortController, setTimeout, clearTimeout,
    console: { warn: (...args) => warnings.push(args) },
    process: { env: { WORKBENCH_SESSION_SECRET: "s".repeat(32), TRAKT_CLIENT_ID: "public-client-id", TRAKT_REDIRECT_URI: "https://workbench.test/api/trakt/callback",
      NEXT_PUBLIC_SUPABASE_URL: "https://database.invalid", SUPABASE_SERVICE_ROLE_KEY: "service-role", ...overrides.env } },
    createClient: () => ({ from: table => { assert.equal(table, "workbench_records"); return new Query(); } }),
    fetch: async (url, options) => { calls.push({ url: String(url), options }); return state.fetch(String(url), options); },
    tmdbToken: "", imageBase: "https://image.tmdb.org/t/p/w342", mapTmdbResult: value => value,
    fetchTmdb: async () => { throw new Error("unexpected TMDB fetch"); },
    buildTraktImportPage: overrides.build || (async input => ({ version: 1, source: "trakt", consultations: [], watchCheckins: [], raw: input.history || input.ratings,
      importSummary: { sourceHistory: input.history?.length || 0, ratings: Object.values(input.ratings || {}).flat().length } })),
  });
  vm.runInContext(source("lib/access-auth.js"), context);
  vm.runInContext(source("lib/trakt-server.js"), context);
  const primary = context.createSession();
  function request(endpoint, body, options = {}) {
    const owner = options.owner || "personal-workbench";
    const session = options.session || primary;
    return new Request(`https://workbench.test/api/trakt/${endpoint}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { ...(options.unsigned ? {} : { Cookie: `workbench_session=${session}`, "X-Workbench-Account": owner }),
        ...(body === undefined ? {} : { "Content-Type": "application/json", Origin: "https://workbench.test" }), ...options.headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  const config = () => context.requireConfiguration();
  const read = () => context.currentCredential(config());
  const insert = document => context.insertCredential(config(), document);
  async function connected(values = {}) {
    return insert({ phase: "connected", connectionId: "connection-1", tokens: { accessToken: "old-access", refreshToken: "old-refresh", expiresAt: Date.now() + 3600000 },
      username: "viewer", accountId: "trakt:account-1", lastSyncedAt: "", lastActivitiesHash: "", ...values });
  }
  async function begin(options) {
    const response = await context.traktConnect(request("connect", {}, options));
    assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
    return response.json();
  }
  function callback(authorization, query = "code=official-code") {
    const state = new URL(authorization.authorizationUrl).searchParams.get("state");
    return new Request(`https://workbench.test/api/trakt/callback?state=${encodeURIComponent(state)}&${query}`);
  }
  return { context, state, rows, calls, queries, warnings, request, read, insert, connected, begin, callback, config, primary };
}

async function readAllResources(h, syncId, initial = {}, resources = ["history", "movies", "shows", "seasons", "episodes"], convert = true) {
  const collected = { ...initial };
  for (const resource of resources) {
    collected[resource] ||= [];
    let pageCount = collected[resource][0]?.pageCount || 1;
    let page = collected[resource].reduce((max, item) => Math.max(max, item.page), 0) + 1;
    for (; page <= pageCount; page++) {
      const response = await h.context.traktSync(h.request("sync", { step: "page", syncId, resource, page }));
      assert.equal(response.status, 200);
      const body = await response.json();
      pageCount = body.pageCount;
      collected[resource].push(body);
    }
  }
  if (convert) for (const [resource, pages] of Object.entries(collected)) {
    if (pages.length) await convertPages(h, syncId, resource, pages.map(({ page, records }) => ({ page, records })));
  }
  return collected;
}

async function convertPages(h, syncId, resource, pages) {
  for (let offset = 0; offset < pages.length; offset += 3) {
    const response = await h.context.traktSync(h.request("sync", { step: "convert", syncId, resource, pages: pages.slice(offset, offset + 3) }));
    assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
  }
}

async function readAndConvertPage(h, syncId, resource, page) {
  const response = await h.context.traktSync(h.request("sync", { step: "page", syncId, resource, page }));
  assert.equal(response.status, 200);
  const body = await response.json();
  await convertPages(h, syncId, resource, [{ page, records: body.records }]);
  return body;
}

test("Trakt endpoints enforce signed primary sessions and same-origin writes before storage or fetch", async () => {
  const h = harness();
  const testSession = h.context.createSession("test-workbench");
  for (const endpoint of ["Status", "Connect", "Disconnect", "Sync", "Watchlist"]) {
    const method = h.context[endpoint === "Watchlist" ? "traktWatchlistAdd" : `trakt${endpoint}`];
    const body = endpoint === "Status" ? undefined : { step: "start" };
    assert.equal((await method(h.request(endpoint.toLowerCase(), body, { unsigned: true }))).status, 401);
    assert.equal((await method(h.request(endpoint.toLowerCase(), body, { owner: "test-workbench", session: testSession }))).status, 403);
    assert.equal((await method(h.request(endpoint.toLowerCase(), body, { owner: "test-workbench" }))).status, 401);
    if (body) assert.equal((await method(h.request(endpoint.toLowerCase(), body, { headers: { Origin: "https://attacker.test" } }))).status, 403);
  }
  assert.equal(h.queries.length, 0);
  assert.equal(h.calls.length, 0);
});

test("missing or insecure callback configuration returns a safe status without opening storage", async () => {
  for (const env of [{ TRAKT_CLIENT_ID: "" }, { TRAKT_REDIRECT_URI: "http://workbench.test/api/trakt/callback" }, { TRAKT_REDIRECT_URI: "https://workbench.test/elsewhere" }]) {
    const h = harness({ env });
    const status = await h.context.traktStatus(h.request("status"));
    assert.equal(status.status, 200);
    const body = await status.json();
    assert.equal(body.configured, false);
    assert.equal(body.needsInitialSync, true);
    assert.equal((await h.context.traktConnect(h.request("connect", {}))).status, 503);
    assert.equal(h.queries.length, 0);
  }
});

test("Ducklog is selected explicitly or by its client id and reports incomplete configuration safely", async () => {
  const explicit = harness({ env: {
    WATCH_PROVIDER: "ducklog", DUCKLOG_CLIENT_ID: "ducklog-client",
    DUCKLOG_REDIRECT_URI: "https://workbench.test/api/trakt/callback",
  } });
  const explicitStatus = await (await explicit.context.traktStatus(explicit.request("status"))).json();
  assert.equal(explicitStatus.provider, "ducklog");
  assert.equal(explicitStatus.providerName, "Ducklog");
  assert.equal(explicitStatus.supportsRatings, false);
  assert.equal(explicitStatus.configured, true);
  assert.equal(explicit.config().clientId, "ducklog-client");

  const automatic = harness({ env: {
    WATCH_PROVIDER: "", DUCKLOG_CLIENT_ID: "ducklog-auto",
    DUCKLOG_REDIRECT_URI: "https://workbench.test/api/trakt/callback",
  } });
  assert.equal((await (await automatic.context.traktStatus(automatic.request("status"))).json()).provider, "ducklog");

  const missing = harness({ env: { WATCH_PROVIDER: "ducklog", DUCKLOG_CLIENT_ID: "" } });
  const response = await missing.context.traktStatus(missing.request("status"));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.provider, "ducklog");
  assert.equal(body.configured, false);
  assert.equal(missing.queries.length, 0);
});

test("Ducklog OAuth uses its own origins, full profile endpoint and no redirect URI on refresh", async () => {
  const h = harness({
    env: {
      WATCH_PROVIDER: "ducklog", DUCKLOG_CLIENT_ID: "ducklog-client",
      DUCKLOG_REDIRECT_URI: "https://workbench.test/api/trakt/callback",
      DUCKLOG_CLIENT_SECRET: "ducklog-secret",
    },
    fetch: async url => {
      if (url.endsWith("/oauth/token")) return result(token());
      if (url.includes("/users/me?extended=full")) return result({ username: "viewer", name: "Viewer", ids: { slug: "viewer" } });
      return result({});
    },
  });
  const authorization = await h.begin();
  const url = new URL(authorization.authorizationUrl);
  assert.equal(url.origin + url.pathname, "https://ducklog.feifeiduck.cn/oauth/authorize");
  assert.equal(url.searchParams.get("scope"), "public offline_access");
  const callback = await h.context.traktCallback(h.callback(authorization));
  assert.equal(callback.status, 200);
  assert.match(await callback.text(), /Ducklog 授权完成/);
  const exchange = h.calls.find(call => call.url.endsWith("/oauth/token"));
  assert.equal(exchange.url, "https://ducklog.feifeiduck.cn/oauth/token");
  assert.equal(JSON.parse(exchange.options.body).client_secret, "ducklog-secret");
  const profile = h.calls.find(call => call.url.includes("/users/me"));
  assert.equal(profile.url, "https://ducklog-api.feifeiduck.cn/users/me?extended=full");
  const connected = await h.read();
  assert.equal(connected.document.provider, "ducklog");
  assert.equal(connected.document.accountId, "ducklog:viewer");
  assert.equal(connected.document.username, "Viewer");

  const refreshed = harness({
    env: {
      WATCH_PROVIDER: "ducklog", DUCKLOG_CLIENT_ID: "ducklog-client",
      DUCKLOG_REDIRECT_URI: "https://workbench.test/api/trakt/callback",
      DUCKLOG_CLIENT_SECRET: "ducklog-secret",
    },
    fetch: async url => url.endsWith("/oauth/token")
      ? result(token("new-access", "new-refresh"))
      : result({ movies: { watched_at: "2026-12-05T00:00:00Z" } }),
  });
  await refreshed.connected({ provider: "ducklog", accountId: "ducklog:viewer",
    tokens: { accessToken: "old-access", refreshToken: "old-refresh", expiresAt: Date.now() - 1000 } });
  assert.equal((await refreshed.context.traktSync(refreshed.request("sync", { step: "start" }))).status, 200);
  const refreshBody = JSON.parse(refreshed.calls.find(call => call.url.endsWith("/oauth/token")).options.body);
  assert.equal(refreshBody.grant_type, "refresh_token");
  assert.equal("redirect_uri" in refreshBody, false);
  assert.equal(refreshBody.client_secret, "ducklog-secret");
});

test("Ducklog sync reads history only and records a non-rating source snapshot", async () => {
  const h = harness({
    env: {
      WATCH_PROVIDER: "ducklog", DUCKLOG_CLIENT_ID: "ducklog-client",
      DUCKLOG_REDIRECT_URI: "https://workbench.test/api/trakt/callback",
    },
    fetch: async url => {
      if (url.includes("/sync/last_activities")) return result({
        movies: { watched_at: "2026-12-05T00:00:00Z" }, episodes: { watched_at: "2026-12-05T00:00:00Z" },
      });
      if (url.includes("/sync/history")) return result([], 200, {
        "X-Pagination-Page": "1", "X-Pagination-Page-Count": "0", "X-Pagination-Item-Count": "0",
      });
      throw new Error(`Unexpected Ducklog request: ${url}`);
    },
  });
  await h.connected({ provider: "ducklog", accountId: "ducklog:viewer" });
  const start = await (await h.context.traktSync(h.request("sync", { step: "start", verifyHistory: true }))).json();
  assert.deepEqual(start.resourcesToRead, ["history"]);
  assert.equal(start.supportsRatings, false);
  await readAllResources(h, start.syncId, {}, ["history"]);
  const verified = await h.context.traktSync(h.request("sync", { step: "verify", syncId: start.syncId }));
  assert.equal(verified.status, 200);
  const snapshot = (await verified.json()).sourceSnapshot;
  assert.equal(snapshot.provider, "ducklog");
  assert.equal(snapshot.supportsRatings, false);
  assert.deepEqual(Object.keys(snapshot.resources), ["history"]);
  assert.equal((await h.context.traktSync(h.request("sync", { step: "complete", syncId: start.syncId }))).status, 200);
  assert.equal(h.calls.some(call => call.url.includes("/sync/ratings/")), false);
  assert.equal(h.calls.some(call => call.url.includes("/users/settings")), false);
  assert.ok((await h.read()).document.syncWatermarks["ducklog:viewer"]);
});

test("Ducklog incremental sync reads the bounded history window even when activity timestamps stay unchanged", async () => {
  const historyRequests = [];
  const h = harness({
    env: {
      WATCH_PROVIDER: "ducklog", DUCKLOG_CLIENT_ID: "ducklog-client",
      DUCKLOG_REDIRECT_URI: "https://workbench.test/api/trakt/callback",
    },
    fetch: async url => {
      if (url.includes("/sync/last_activities")) return result({
        movies: { watched_at: "2026-12-05T00:00:00Z" }, episodes: { watched_at: "2026-12-05T00:00:00Z" },
      });
      if (url.includes("/sync/history")) {
        historyRequests.push(new URL(url));
        return result([], 200, {
          "X-Pagination-Page": "1", "X-Pagination-Page-Count": "0", "X-Pagination-Item-Count": "0",
        });
      }
      throw new Error(`Unexpected Ducklog request: ${url}`);
    },
  });
  await h.connected({ provider: "ducklog", accountId: "ducklog:viewer" });
  const first = await (await h.context.traktSync(h.request("sync", { step: "start", verifyHistory: true }))).json();
  assert.equal(first.mode, "full");
  await readAllResources(h, first.syncId, {}, ["history"]);
  assert.equal((await h.context.traktSync(h.request("sync", { step: "verify", syncId: first.syncId }))).status, 200);
  assert.equal((await h.context.traktSync(h.request("sync", { step: "complete", syncId: first.syncId }))).status, 200);
  historyRequests.length = 0;
  const next = await (await h.context.traktSync(h.request("sync", { step: "start", verifyHistory: true }))).json();
  assert.equal(next.unchanged, undefined);
  assert.equal(next.mode, "incremental");
  assert.ok(next.historyStartAt);
  assert.ok(next.historyEndAt);
  await readAllResources(h, next.syncId, {}, ["history"]);
  const verified = await (await h.context.traktSync(h.request("sync", { step: "verify", syncId: next.syncId }))).json();
  assert.equal(verified.sourceSnapshot.incremental, true);
  assert.equal((await h.context.traktSync(h.request("sync", { step: "complete", syncId: next.syncId }))).status, 200);
  const lastHistory = historyRequests.at(-1);
  assert.equal(lastHistory.searchParams.get("start_at"), next.historyStartAt);
  assert.equal(lastHistory.searchParams.get("end_at"), next.historyEndAt);
});

test("legacy Trakt credentials are never reported as a connected Ducklog account", async () => {
  const h = harness({ env: {
    WATCH_PROVIDER: "ducklog", DUCKLOG_CLIENT_ID: "ducklog-client",
    DUCKLOG_REDIRECT_URI: "https://workbench.test/api/trakt/callback",
  } });
  await h.connected();
  const status = await (await h.context.traktStatus(h.request("status"))).json();
  assert.equal(status.provider, "ducklog");
  assert.equal(status.connected, false);
  assert.equal(status.needsAuthorization, true);
  const authorization = await h.begin();
  assert.equal(new URL(authorization.authorizationUrl).hostname, "ducklog.feifeiduck.cn");
  assert.equal(h.calls.length, 0);
  assert.equal((await h.read()).document.provider, "ducklog");
});

test("Ducklog real-world empty 403 and invalid_client 401 point to app credentials without retry loops", async () => {
  const env = {
    WATCH_PROVIDER: "ducklog", DUCKLOG_CLIENT_ID: "bad-client",
    DUCKLOG_REDIRECT_URI: "https://workbench.test/api/trakt/callback",
  };
  const empty403 = harness({ env, fetch: async () => new Response(null, { status: 403 }) });
  await empty403.connected({ provider: "ducklog", accountId: "ducklog:viewer" });
  const apiError = await empty403.context.traktSync(empty403.request("sync", { step: "start" }));
  assert.equal(apiError.status, 403);
  assert.equal((await apiError.json()).code, "permission_denied");

  const invalidClient = harness({ env: { ...env, DUCKLOG_CLIENT_SECRET: "wrong-secret" }, fetch: async url =>
    url.endsWith("/oauth/token") ? result({ error: "invalid_client", error_description: "private-detail" }, 401)
      : result({ movies: { watched_at: "2026-12-05T00:00:00Z" } }) });
  await invalidClient.connected({ provider: "ducklog", accountId: "ducklog:viewer",
    tokens: { accessToken: "expired-access", refreshToken: "old-refresh", expiresAt: Date.now() - 1000 } });
  const refreshError = await invalidClient.context.traktSync(invalidClient.request("sync", { step: "start" }));
  assert.equal(refreshError.status, 401);
  const refreshBody = await refreshError.json();
  assert.equal(refreshBody.code, "invalid_client");
  assert.equal(refreshBody.retryable, false);
  assert.doesNotMatch(refreshBody.error, /private-detail/);
  assert.equal((await invalidClient.read()).document.needsAuthorization, undefined);

  const user401 = harness({ env, fetch: async () => result({ error: "unauthorized" }, 401) });
  await user401.connected({ provider: "ducklog", accountId: "ducklog:viewer" });
  const userError = await user401.context.traktSync(user401.request("sync", { step: "start" }));
  assert.equal((await userError.json()).code, "needs_authorization");
});

test("status preserves legacy display time without counting it as a current-account sync watermark", async () => {
  const h = harness();
  await h.connected({ lastSyncedAt: "2026-12-05T16:20:00.000Z", syncWatermarks: {} });
  const response = await h.context.traktStatus(h.request("status"));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.lastSyncedAt, "2026-12-05T16:20:00.000Z");
  assert.equal(body.needsInitialSync, true);
});

test("owner diagnostics expose pagination counts without credentials or raw viewing records", async () => {
  const h = harness();
  await h.connected({ activeSync: { startedAt: 123, partialReason: "pagination_changed", sessionDigest: "private-session",
    resources: { history: { pageCount: 77, itemCount: 7693, pages: { 1: { recordCount: 100, digest: "private-digest" } } } },
    lastBatch: { resource: "history", page: 76, result: { pages: [{ page: 76, pageCount: 77, itemCount: 7693,
      recordCount: 100, records: [{ id: "private-history" }] }] } },
  } });
  assert.equal((await (await h.context.traktStatus(h.request("status"))).json()).diagnostics, undefined);
  const body = await (await h.context.traktStatus(h.request("status?diagnostics=1"))).json();
  assert.equal(body.diagnostics.reason, "pagination_changed");
  assert.equal(body.diagnostics.resources.history.recordsRead, 100);
  assert.equal(body.diagnostics.lastBatch.pages[0].page, 76);
  assert.doesNotMatch(JSON.stringify(body), /private-|accessToken|refreshToken|records"/);
  assert.equal((await h.context.traktStatus(h.request("status?diagnostics=1", undefined, { unsigned: true }))).status, 401);
});

test("initial sync status requires a valid watermark for the current immutable account", async () => {
  const valid = { lastSyncedAt: "2026-10-01T07:00:00.000Z" };
  for (const [accountId, syncWatermarks, expected] of [
    ["trakt:account-1", { "trakt:another-account": valid }, true],
    ["", { "trakt:account-1": valid }, true],
    ["trakt:account-1", { "trakt:account-1": { lastSyncedAt: "invalid" } }, true],
    ["trakt:account-1", { "trakt:account-1": valid }, false],
  ]) {
    const h = harness();
    await h.connected({ accountId, lastSyncedAt: "2026-12-05T16:20:00.000Z", syncWatermarks });
    const response = await h.context.traktStatus(h.request("status"));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).needsInitialSync, expected);
  }
});

test("connected accounts can add searched movies and shows to the Trakt watchlist", async () => {
  const h = harness({ fetch: async () => result({ added: { movies: 1, shows: 0 }, existing: { movies: 0, shows: 1 } }, 201) });
  await h.connected();

  const added = await h.context.traktWatchlistAdd(h.request("watchlist", { mediaId: 550, mediaType: "movie" }));
  assert.equal(added.status, 200);
  assert.deepEqual(await added.json(), { ok: true, added: 1, existing: 0, alreadyAdded: false });
  assert.equal(h.calls.at(-1).url, "https://api.trakt.tv/sync/watchlist");
  assert.equal(h.calls.at(-1).options.method, "POST");
  assert.deepEqual(JSON.parse(h.calls.at(-1).options.body), { movies: [{ ids: { tmdb: 550 } }] });

  const existing = await h.context.traktWatchlistAdd(h.request("watchlist", { mediaId: 1396, mediaType: "tv" }));
  assert.deepEqual(await existing.json(), { ok: true, added: 0, existing: 1, alreadyAdded: true });
  assert.deepEqual(JSON.parse(h.calls.at(-1).options.body), { shows: [{ ids: { tmdb: 1396 } }] });
});

test("Trakt watchlist writes reject invalid input, missing connections and unmatched items", async () => {
  const h = harness();
  const invalid = await h.context.traktWatchlistAdd(h.request("watchlist", { mediaId: 0, mediaType: "movie" }));
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).code, "invalid_request");

  const disconnected = await h.context.traktWatchlistAdd(h.request("watchlist", { mediaId: 550, mediaType: "movie" }));
  assert.equal(disconnected.status, 409);
  assert.equal((await disconnected.json()).code, "not_connected");

  await h.connected();
  h.state.fetch = async () => result({ added: {}, existing: {}, not_found: { movies: 1 } }, 201);
  const missing = await h.context.traktWatchlistAdd(h.request("watchlist", { mediaId: 550, mediaType: "movie" }));
  assert.equal(missing.status, 422);
  assert.equal((await missing.json()).code, "not_found");
});

test("PKCE stores its verifier encrypted and returns only the official authorization URL", async () => {
  const h = harness();
  const authorization = await h.begin();
  const url = new URL(authorization.authorizationUrl);
  assert.equal(url.origin + url.pathname, "https://auth.trakt.tv/oauth/authorize");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  const row = await h.read();
  assert.match(row.document.verifier, /^[A-Za-z0-9_-]{43,128}$/);
  assert.equal(url.searchParams.get("code_challenge"), crypto.createHash("sha256").update(row.document.verifier).digest("base64url"));
  assert.equal(row.page, "integration_credentials");
  assert.equal(row.title, "personal-workbench:trakt");
  for (const secret of [row.document.verifier, row.document.state, row.document.sessionDigest]) {
    assert.equal(row.note.includes(secret), false);
    assert.equal(JSON.stringify({ attemptId: authorization.attemptId, expiresAt: authorization.expiresAt }).includes(secret), false);
  }
  const writes = h.queries.filter(query => query.operation === "insert");
  assert.equal(writes.length, 1);
  assert.equal(h.calls.length, 0);
});

test("callback needs no workbench cookie, exchanges PKCE once, and never exposes its code or tokens", async () => {
  const h = harness();
  const authorization = await h.begin();
  const pending = await h.read();
  const response = await h.context.traktCallback(h.callback(authorization));
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /授权成功/);
  const exchange = h.calls.find(call => call.url.endsWith("/oauth/token"));
  const body = JSON.parse(exchange.options.body);
  assert.equal(body.code_verifier, pending.document.verifier);
  assert.equal(body.redirect_uri, "https://workbench.test/api/trakt/callback");
  assert.equal(body.grant_type, "authorization_code");
  assert.equal("client_secret" in body, false);
  const connected = await h.read();
  assert.equal(connected.document.phase, "connected");
  assert.equal(connected.document.verifier, undefined);
  assert.equal(connected.document.state, undefined);
  for (const secret of ["official-code", "private-access", "private-refresh", pending.document.state, pending.document.verifier]) {
    assert.equal(html.includes(secret), false);
    assert.equal(connected.note.includes(secret), false);
  }
  assert.equal((await h.context.traktCallback(h.callback(authorization))).status, 400);
  assert.equal(h.calls.filter(call => call.url.endsWith("/oauth/token")).length, 1);
  const status = await h.context.traktStatus(h.request(`status?attemptId=${authorization.attemptId}`));
  assert.equal(status.headers.get("cache-control"), "private, no-store");
  const publicStatus = await status.json();
  assert.equal(publicStatus.connected, true);
  assert.equal(publicStatus.username, "viewer");
  assert.equal(publicStatus.attemptId, authorization.attemptId);
  assert.equal(JSON.stringify(publicStatus).includes("private-"), false);
});

test("callback preserves safe permission and account-limit errors for the original workbench polling status", async () => {
  for (const [status, message] of [[403, /访问权限/], [420, /官方使用限制/]]) {
    const h = harness({ fetch: async () => result({ error: "private-access database-secret https://private.invalid" }, status) });
    const authorization = await h.begin();
    const response = await h.context.traktCallback(h.callback(authorization));
    assert.equal(response.status, status);
    const html = await response.text();
    const publicStatus = await (await h.context.traktStatus(h.request(`status?attemptId=${authorization.attemptId}`))).json();
    assert.equal(publicStatus.connected, false);
    assert.equal(publicStatus.pending, false);
    assert.match(publicStatus.error, message);
    assert.ok(html.includes(publicStatus.error));
    assert.equal((await h.read()).document.error, publicStatus.error);
    for (const secret of ["private-access", "database-secret", "https://private.invalid", "official-code"]) {
      assert.equal(html.includes(secret), false);
      assert.equal(JSON.stringify(publicStatus).includes(secret), false);
    }
  }
});

test("Trakt API, OAuth exchange and revocation identify the actual application", async () => {
  const h = harness();
  await h.context.upstream(h.config(), "/users/settings", { token: "private-access" });
  await h.context.upstream(h.config(), "/oauth/token", { oauth: true, body: { grant_type: "authorization_code", code: "official-code" } });
  await h.context.revokeToken(h.config(), "private-access");
  assert.deepEqual(h.calls.map(call => call.url), ["https://api.trakt.tv/users/settings", "https://auth.trakt.tv/oauth/token", "https://auth.trakt.tv/oauth/revoke"]);
  for (const call of h.calls) assert.equal(call.options.headers["User-Agent"], "QiyeOnline/1.1.27 (+https://qiyeonline.cc.cd)");
  assert.equal(h.warnings.length, 0);
});

test("token 403 classifies HTML, challenges, JSON and unknown responses without leaking diagnostics", async () => {
  const cases = [
    { contentType: "text/html; charset=utf-8", responseKind: "html", challenge: false, status: 502, code: "upstream_blocked" },
    { contentType: "application/xhtml+xml", responseKind: "html", challenge: false, status: 502, code: "upstream_blocked" },
    { contentType: "application/json", responseKind: "json", challenge: true, status: 502, code: "upstream_blocked" },
    { contentType: "application/json; charset=utf-8", responseKind: "json", challenge: false, status: 403, code: "permission_denied" },
    { contentType: "application/problem+json", responseKind: "json", challenge: false, status: 403, code: "permission_denied" },
    { contentType: "text/plain", responseKind: "other", challenge: false, status: 502, code: "upstream_unavailable" },
  ];
  for (const item of cases) {
    const h = harness({ fetch: async () => new Response("private-response private-access private-refresh https://private.invalid", { status: 403,
      headers: { "Content-Type": item.contentType, "cf-mitigated": item.challenge ? "challenge" : "none", "Set-Cookie": "private-cookie" } }) });
    await assert.rejects(h.context.upstream(h.config(), "/oauth/token", { oauth: true, body: {
      code: "private-code", code_verifier: "private-verifier", client_id: "private-client", refresh_token: "private-refresh",
    } }), error => {
      assert.equal(error.status, item.status);
      assert.equal(error.code, item.code);
      assert.equal(error.retryable, false);
      if (item.code === "permission_denied") assert.match(error.message, /访问权限/);
      else assert.doesNotMatch(error.message, /账号|权限/);
      assert.equal(error.message.includes("private-"), false);
      return true;
    });
    assert.equal(h.calls.length, 1);
    assert.equal(JSON.stringify(h.warnings), JSON.stringify([[{ phase: "oauth_token", status: 403, responseKind: item.responseKind, challenge: item.challenge }]]));
  }
});

test("only token 403 produces the restricted diagnostic", async () => {
  for (const [oauth, path, status] of [[false, "/sync/last_activities", 403], [true, "/oauth/token", 400], [true, "/oauth/token", 503]]) {
    const h = harness({ fetch: async () => result({ error: "private-response" }, status) });
    await assert.rejects(h.context.upstream(h.config(), path, { oauth }));
    assert.equal(h.warnings.length, 0);
  }
});

test("database failures report only the stage, safe code and status", async () => {
  const h = harness();
  h.state.beforeQuery = async query => {
    if (query.operation === "update") {
      return Promise.reject({ code: "42501", status: 403, message: "private-access", details: "private-refresh" });
    }
  };
  const authorization = await h.begin();
  const response = await h.context.traktCallback(h.callback(authorization));
  assert.equal(response.status, 503);
  assert.equal(JSON.stringify(h.warnings.at(-1)), JSON.stringify([{ phase: "trakt_database", operation: "replace_connection", code: "42501", status: 403 }]));
  assert.equal(JSON.stringify(h.warnings).includes("private-"), false);
});

test("credential updates use a short revision instead of the encrypted note in the query", async () => {
  const h = harness();
  const row = await h.connected();
  assert.match(row.meta, /^[a-f0-9]{32}$/);
  const before = h.queries.length;
  const replaced = await h.context.replaceCredential(h.config(), row, { ...row.document, phase: "disconnected" });
  assert.notEqual(replaced.meta, row.meta);
  assert.match(replaced.meta, /^[a-f0-9]{32}$/);
  const update = h.queries.slice(before).find(query => query.operation === "update");
  assert.ok(update.filters.some(([name, value]) => name === "meta" && value === row.meta));
  assert.equal(update.filters.some(([name]) => name === "note"), false);
});

test("disconnect appends a tombstone when a legacy credential row cannot be replaced", async () => {
  const h = harness();
  await h.connected();
  let failedUpdate = false;
  h.state.beforeQuery = async query => {
    if (query.operation === "update" && !failedUpdate) {
      failedUpdate = true;
      h.rows[0].meta = "concurrent-update";
    }
  };
  const response = await h.context.traktDisconnect(h.request("disconnect", {}));
  assert.equal(response.status, 200);
  assert.equal((await h.read()).document.phase, "disconnected");
  assert.equal(failedUpdate, true);
});

test("blocked token exchange preserves a safe callback and polling error without retrying", async () => {
  const h = harness({ fetch: async () => new Response("<html>private-response private-access official-code</html>", {
    status: 403, headers: { "Content-Type": "text/html", "cf-mitigated": "challenge" },
  }) });
  const authorization = await h.begin();
  const response = await h.context.traktCallback(h.callback(authorization));
  assert.equal(response.status, 502);
  const html = await response.text();
  const publicStatus = await (await h.context.traktStatus(h.request(`status?attemptId=${authorization.attemptId}`))).json();
  assert.equal(publicStatus.connected, false);
  assert.equal(publicStatus.pending, false);
  assert.doesNotMatch(publicStatus.error, /账号|权限/);
  assert.ok(html.includes(publicStatus.error));
  assert.equal((await h.read()).document.error, publicStatus.error);
  for (const secret of ["private-response", "private-access", "official-code"]) {
    assert.equal(html.includes(secret), false);
    assert.equal(JSON.stringify(publicStatus).includes(secret), false);
    assert.equal(JSON.stringify(h.warnings).includes(secret), false);
  }
  assert.equal(h.calls.length, 1);
});

test("unexpected callback exceptions persist only the safe fallback message", async () => {
  const h = harness();
  const authorization = await h.begin();
  h.context.assertCurrent = async () => { throw new Error("database-secret https://private.invalid"); };
  const response = await h.context.traktCallback(h.callback(authorization));
  const html = await response.text();
  const publicStatus = await (await h.context.traktStatus(h.request(`status?attemptId=${authorization.attemptId}`))).json();
  assert.equal(response.status, 500);
  assert.match(publicStatus.error, /授权未完成/);
  assert.ok(html.includes(publicStatus.error));
  for (const secret of ["database-secret", "https://private.invalid"]) {
    assert.equal(html.includes(secret), false);
    assert.equal(JSON.stringify(publicStatus).includes(secret), false);
  }
});

test("random state, expired pending, callback cancellation and superseded attempts cannot exchange tokens", async () => {
  const h = harness();
  const first = await h.begin();
  assert.equal((await h.context.traktCallback(new Request("https://workbench.test/api/trakt/callback?state=wrong&code=secret"))).status, 400);
  const otherSession = h.context.createSession();
  const privateStatus = await h.context.traktStatus(h.request("status", undefined, { session: otherSession }));
  assert.equal("attemptId" in await privateStatus.json(), false);
  const second = await h.begin();
  assert.equal((await h.context.traktCallback(h.callback(first))).status, 400);
  assert.equal((await h.context.traktCallback(h.callback(second, "error=access_denied"))).status, 200);
  assert.equal((await h.read()).document.phase, "cancelled");
  const cancellation = await (await h.context.traktStatus(h.request(`status?attemptId=${second.attemptId}`))).json();
  assert.equal(cancellation.pending, false);
  assert.match(cancellation.error, /取消/);
  const third = await h.begin();
  const expired = await h.read();
  await h.context.replaceCredential(h.config(), expired, { ...expired.document, expiresAt: Date.now() - 1 });
  assert.equal((await h.context.traktCallback(h.callback(third))).status, 400);
  assert.equal(h.calls.length, 0);
});

test("concurrent callbacks have a single CAS claimant and disconnect prevents a late exchange from reconnecting", async () => {
  const h = harness();
  const authorization = await h.begin();
  let release;
  let started;
  const start = new Promise(resolve => { started = resolve; });
  h.state.fetch = async (url) => {
    if (url.endsWith("/oauth/token")) { started(); await new Promise(resolve => { release = resolve; }); return result(token()); }
    return result({ user: { username: "viewer" } });
  };
  const active = h.context.traktCallback(h.callback(authorization));
  await start;
  const duplicate = await h.context.traktCallback(h.callback(authorization));
  assert.equal(duplicate.status, 400);
  const disconnect = await h.context.traktDisconnect(h.request("disconnect", {}));
  assert.equal(disconnect.status, 200);
  release();
  assert.equal((await active).status, 409);
  assert.equal((await h.read()).document.phase, "disconnected");
  assert.equal(h.calls.filter(call => call.url.endsWith("/oauth/token")).length, 1);
  assert.equal(h.calls.some(call => call.url === "https://auth.trakt.tv/oauth/revoke"), true);
  for (const query of h.queries.filter(value => value.operation === "update")) {
    assert.equal(query.filters.some(([name]) => name === "id"), true);
    assert.equal(query.filters.some(([name]) => name === "meta"), true);
  }
});

test("a new connection generation wins over an older callback even though database ids are UUIDs", async () => {
  const h = harness();
  const first = await h.begin();
  let release;
  let started;
  const start = new Promise(resolve => { started = resolve; });
  h.state.fetch = async url => {
    if (url.endsWith("/oauth/token")) { started(); await new Promise(resolve => { release = resolve; }); return result(token()); }
    return result({ user: { username: "viewer" } });
  };
  const callback = h.context.traktCallback(h.callback(first));
  await start;
  const second = await h.begin();
  release();
  assert.equal((await callback).status, 409);
  const latest = await h.read();
  assert.equal(latest.document.attemptId, second.attemptId);
  assert.equal(latest.document.phase, "pending");
  const query = h.queries.find(value => value.orders.length);
  assert.deepEqual(query.orders, [["created_at", false], ["id", false]]);
});

test("refresh rotates both tokens under a durable CAS lock and includes the registered redirect URI", async () => {
  const h = harness();
  await h.connected({ tokens: { accessToken: "old-access", refreshToken: "old-refresh", expiresAt: Date.now() - 1 } });
  let refreshStarted;
  let release;
  const started = new Promise(resolve => { refreshStarted = resolve; });
  h.state.fetch = async url => {
    if (url.endsWith("/oauth/token")) { refreshStarted(); await new Promise(resolve => { release = resolve; }); return result(token("new-access", "new-refresh")); }
    return result({ movies: { watched_at: "2026-12-05T00:00:00Z", rated_at: "2026-12-05T00:00:00Z" } });
  };
  const sync = h.context.traktSync(h.request("sync", { step: "start" }));
  await started;
  const locked = await h.read();
  assert.ok(locked.document.refreshLock.expiresAt > Date.now());
  const contender = await h.context.traktSync(h.request("sync", { step: "start" }));
  assert.equal(contender.status, 409);
  assert.equal((await contender.json()).code, "busy");
  release();
  assert.equal((await sync).status, 200);
  const refreshed = await h.read();
  assert.equal(refreshed.document.tokens.accessToken, "new-access");
  assert.equal(refreshed.document.tokens.refreshToken, "new-refresh");
  assert.equal(refreshed.document.refreshLock, undefined);
  const calls = h.calls.filter(call => call.url.endsWith("/oauth/token"));
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].options.body), { grant_type: "refresh_token", client_id: "public-client-id", redirect_uri: "https://workbench.test/api/trakt/callback", refresh_token: "old-refresh" });
  assert.equal(h.calls.find(call => call.url.includes("last_activities")).options.headers.Authorization, "Bearer new-access");
});

test("temporary refresh failures preserve old credentials, while invalid_grant requires fresh authorization", async () => {
  for (const [status, upstreamBody, expectedCode] of [[503, { secret: "do-not-leak" }, "upstream_unavailable"], [400, { error: "invalid_grant", error_description: "do-not-leak" }, "needs_authorization"]]) {
    const h = harness({ fetch: async () => result(upstreamBody, status) });
    await h.connected({ tokens: { accessToken: "old-access", refreshToken: "old-refresh", expiresAt: Date.now() - 1 } });
    const response = await h.context.traktSync(h.request("sync", { step: "start" }));
    assert.equal((await response.json()).code, expectedCode);
    const current = await h.read();
    assert.equal(current.document.tokens.refreshToken, "old-refresh");
    assert.equal(current.document.refreshLock, undefined);
    assert.equal(Boolean(current.document.needsAuthorization), status === 400);
    assert.equal(current.note.includes("old-refresh"), false);
  }
});

test("disconnect during token refresh never restores the disconnected connection", async () => {
  const h = harness();
  await h.connected({ tokens: { accessToken: "old-access", refreshToken: "old-refresh", expiresAt: Date.now() - 1 } });
  let release;
  let started;
  const start = new Promise(resolve => { started = resolve; });
  h.state.fetch = async url => {
    if (url.endsWith("/oauth/token")) { started(); await new Promise(resolve => { release = resolve; }); return result(token("new-access", "new-refresh")); }
    return new Response(null, { status: 204 });
  };
  const sync = h.context.traktSync(h.request("sync", { step: "start" }));
  await start;
  assert.equal((await h.context.traktDisconnect(h.request("disconnect", {}))).status, 200);
  release();
  assert.equal((await sync).status, 409);
  assert.equal((await h.read()).document.phase, "disconnected");
  assert.equal(h.calls.filter(call => call.url.endsWith("/oauth/revoke")).length, 2);
});

test("reconnecting clears and revokes the previous credentials before inserting the new pending generation", async () => {
  const h = harness();
  const first = await h.connected();
  const authorization = await h.begin();
  const previous = h.rows.find(row => row.id === first.id);
  const retired = h.context.decryptCredential(h.config(), previous.note);
  assert.equal(retired.phase, "disconnected");
  assert.equal(retired.tokens, undefined);
  assert.equal(h.calls.filter(call => call.url.endsWith("/oauth/revoke")).length, 1);
  assert.equal(JSON.parse(h.calls[0].options.body).token, "old-access");
  assert.equal((await h.read()).document.attemptId, authorization.attemptId);
  assert.equal((await h.read()).document.phase, "pending");
});

test("disconnect reports a replaced generation instead of claiming it cancelled a newer connection", async () => {
  const h = harness();
  await h.connected();
  let injected = false;
  h.state.beforeQuery = async query => {
    if (query.operation === "update" && !injected) {
      injected = true;
      await h.insert({ phase: "pending", attemptId: "new-attempt", state: "new-state", expiresAt: Date.now() + 60000 });
    }
  };
  const response = await h.context.traktDisconnect(h.request("disconnect", {}));
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, "busy");
  const current = await h.read();
  assert.equal(current.document.phase, "pending");
  assert.equal(current.document.attemptId, "new-attempt");
});

test("sync reads authoritative pagination, preserves backfilled old history and acknowledges only complete", async () => {
  const oldEvent = { id: 7, type: "movie", watched_at: "2001-01-02T00:00:00Z", movie: { title: "Old film", ids: { trakt: 9, tmdb: 11 } } };
  const events = Array.from({ length: 41 }, (_, index) => ({ ...oldEvent, id: index + 1 }));
  const h = harness({ fetch: async url => url.includes("last_activities")
    ? result({ movies: { watched_at: "2026-12-05T00:00:00Z", rated_at: "2026-12-05T00:00:00Z" } })
    : url.includes("/sync/history")
      ? result(events.slice((Number(new URL(url).searchParams.get("page")) - 1) * 20, Number(new URL(url).searchParams.get("page")) * 20), 200,
        { "X-Pagination-Page": new URL(url).searchParams.get("page"), "X-Pagination-Page-Count": "3", "X-Pagination-Item-Count": "41" })
      : result([], 200, { "X-Pagination-Page-Count": "0", "X-Pagination-Item-Count": "0" }) });
  await h.connected();
  const start = await (await h.context.traktSync(h.request("sync", { step: "start" }))).json();
  assert.ok(start.syncId);
  assert.equal((await h.read()).document.lastSyncedAt, "");
  const pageResponse = await h.context.traktSync(h.request("sync", { step: "page", syncId: start.syncId, resource: "history", page: 1 }));
  assert.equal(pageResponse.status, 200);
  const page = await pageResponse.json();
  assert.equal(page.pageCount, 3);
  assert.equal(page.itemCount, 41);
  assert.equal(page.records[0].watched_at, "2001-01-02T00:00:00Z");
  const url = new URL(h.calls.find(call => call.url.includes("/sync/history")).url);
  assert.equal(url.searchParams.get("limit"), "100");
  assert.equal(url.searchParams.has("start_at"), false);
  assert.equal((await h.read()).document.lastSyncedAt, "");
  assert.equal((await h.context.traktSync(h.request("sync", { step: "complete", syncId: start.syncId }))).status, 409);
  const remainingHistoryPages = [];
  for (const pageNumber of [2, 3]) {
    const response = await h.context.traktSync(h.request("sync", { step: "page", syncId: start.syncId, resource: "history", page: pageNumber }));
    assert.equal(response.status, 200);
    remainingHistoryPages.push(await response.json());
  }
  await readAllResources(h, start.syncId, { history: [page, ...remainingHistoryPages] });
  const verified = await h.context.traktSync(h.request("sync", { step: "verify", syncId: start.syncId }));
  assert.equal(verified.status, 200);
  const { sourceSnapshot } = await verified.json();
  assert.equal(sourceSnapshot.accountId, "trakt:account-1");
  assert.equal(sourceSnapshot.complete, true);
  assert.deepEqual(sourceSnapshot.resources.history.pagesRead, [1, 2, 3]);
  const completed = await h.context.traktSync(h.request("sync", { step: "complete", syncId: start.syncId }));
  assert.equal(completed.status, 200);
  assert.ok((await h.read()).document.lastSyncedAt);
  assert.equal((await h.read()).document.activeSync, undefined);
  const next = await (await h.context.traktSync(h.request("sync", { step: "start" }))).json();
  assert.equal(next.unchanged, true);
  assert.equal((await h.context.traktSync(h.request("sync", { step: "complete", syncId: start.syncId }))).status, 409);
});

test("sync conversion accepts three full history pages above the generic JSON body limit", async () => {
  const events = Array.from({ length: 300 }, (_, index) => ({
    id: index + 1,
    type: "movie",
    watched_at: "2026-12-05T00:00:00Z",
    movie: { title: `Film ${index + 1}`, ids: { tmdb: index + 1, trakt: index + 1 } },
    extra: "x".repeat(300),
  }));
  const h = harness({ fetch: async url => url.includes("last_activities")
    ? result({ movies: { watched_at: "2026-12-05T00:00:00Z" } })
    : url.includes("/sync/history")
      ? result(events.slice((Number(new URL(url).searchParams.get("page")) - 1) * 100, Number(new URL(url).searchParams.get("page")) * 100), 200,
        { "X-Pagination-Page-Count": "3", "X-Pagination-Item-Count": "300" })
      : result([], 200, { "X-Pagination-Page-Count": "0", "X-Pagination-Item-Count": "0" }) });
  await h.connected();
  const { syncId } = await (await h.context.traktSync(h.request("sync", { step: "start" }))).json();
  const collected = await readAllResources(h, syncId, {}, undefined, false);
  const pages = collected.history.map(({ page, records }) => ({ page, records }));
  assert.ok(Buffer.byteLength(JSON.stringify({ step: "convert", syncId, resource: "history", pages })) > 64 * 1024);

  await convertPages(h, syncId, "history", pages);
  const active = (await h.read()).document.activeSync;
  assert.equal(Object.keys(active.convertedPages.history).length, 3);
});

test("later activity changes read only the affected resource and history uses a bounded incremental cutoff", async () => {
  const activity = {
    movies: { watched_at: "2026-12-05T00:00:00Z", rated_at: "2026-12-05T00:00:00Z" },
    episodes: { watched_at: "2026-12-05T00:00:00Z", rated_at: "2026-12-05T00:00:00Z" },
    shows: { rated_at: "2026-12-05T00:00:00Z" },
    seasons: { rated_at: "2026-12-05T00:00:00Z" },
  };
  const h = harness({ fetch: async url => url.endsWith("/users/settings")
    ? result({ user: { username: "viewer", ids: { uuid: "account-1" } } })
    : url.includes("last_activities")
      ? result(activity)
      : result([], 200, { "X-Pagination-Page-Count": "0", "X-Pagination-Item-Count": "0" }) });
  await h.connected();

  const full = await (await h.context.traktSync(h.request("sync", { step: "start" }))).json();
  assert.equal(full.mode, "full");
  assert.deepEqual(full.resourcesToRead, ["history", "movies", "shows", "seasons", "episodes"]);
  await readAllResources(h, full.syncId);
  assert.equal((await h.context.traktSync(h.request("sync", { step: "verify", syncId: full.syncId }))).status, 200);
  assert.equal((await h.context.traktSync(h.request("sync", { step: "complete", syncId: full.syncId }))).status, 200);

  activity.movies.rated_at = "2026-12-06T00:00:00Z";
  const ratingChange = await (await h.context.traktSync(h.request("sync", { step: "start" }))).json();
  assert.equal(ratingChange.mode, "incremental");
  assert.deepEqual(ratingChange.resourcesToRead, ["movies"]);
  assert.equal(ratingChange.historyStartAt, "");
  await readAllResources(h, ratingChange.syncId, {}, ["movies"]);
  const ratingVerified = await (await h.context.traktSync(h.request("sync", { step: "verify", syncId: ratingChange.syncId }))).json();
  assert.equal(ratingVerified.sourceSnapshot.complete, false);
  assert.equal(ratingVerified.sourceSnapshot.stable, true);
  assert.equal(ratingVerified.sourceSnapshot.incremental, true);
  assert.deepEqual(Object.keys(ratingVerified.sourceSnapshot.resources), ["movies"]);
  assert.equal((await h.context.traktSync(h.request("sync", { step: "complete", syncId: ratingChange.syncId }))).status, 200);

  activity.movies.watched_at = "2026-12-06T00:05:00Z";
  const historyChange = await (await h.context.traktSync(h.request("sync", { step: "start" }))).json();
  assert.equal(historyChange.mode, "incremental");
  assert.deepEqual(historyChange.resourcesToRead, ["history"]);
  assert.ok(historyChange.historyStartAt);
  await readAllResources(h, historyChange.syncId, {}, ["history"]);
  const historyUrl = new URL(h.calls.filter(call => call.url.includes("/sync/history")).at(-1).url);
  assert.equal(historyUrl.searchParams.get("start_at"), historyChange.historyStartAt);
});

test("unchanged activity does not repeat a full read merely because metadata was pending", async () => {
  const activity = { movies: { watched_at: "2026-12-05T00:00:00Z" } };
  const h = harness({ fetch: async () => result(activity) });
  const hash = h.context.activitiesHash(activity);
  const resourceHashes = h.context.activitySnapshot(activity).resources;
  await h.connected({ lastSyncedAt: "2026-12-05T00:10:00Z", lastActivitiesHash: hash,
    syncWatermarks: { "trakt:account-1": { lastSyncedAt: "2026-12-05T00:10:00Z", activitiesHash: hash,
      resourceHashes, metadataPending: true } } });
  const start = await (await h.context.traktSync(h.request("sync", { step: "start" }))).json();
  assert.equal(start.unchanged, true);
});

test("a completed sync older than thirty days stays unchanged when Trakt activity is unchanged", async () => {
  const activity = { movies: { watched_at: "2026-10-01T00:00:00Z" } };
  const h = harness({ fetch: async () => result(activity) });
  const lastSyncedAt = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
  await h.connected({ syncWatermarks: { "trakt:account-1": {
    lastSyncedAt, activitiesHash: h.context.activitiesHash(activity),
    resourceHashes: h.context.activitySnapshot(activity).resources,
  } } });
  const response = await h.context.traktSync(h.request("sync", { step: "start" }));
  assert.equal(response.status, 200);
  const start = await response.json();
  assert.equal(start.unchanged, true);
  assert.equal(start.syncId, undefined);
  assert.equal(h.calls.length, 1);
});

test("activity after thirty days still uses an additive incremental snapshot unless explicitly forced", async () => {
  const previousActivity = { movies: { watched_at: "2026-10-01T00:00:00Z" } };
  const currentActivity = { movies: { watched_at: "2026-12-06T00:00:00Z" } };
  const h = harness({ fetch: async url => url.includes("last_activities") ? result(currentActivity)
    : result([], 200, { "X-Pagination-Page-Count": "0", "X-Pagination-Item-Count": "0" }) });
  const lastSyncedAt = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
  await h.connected({ syncWatermarks: { "trakt:account-1": {
    lastSyncedAt, activitiesHash: h.context.activitiesHash(previousActivity),
    resourceHashes: h.context.activitySnapshot(previousActivity).resources,
  } } });
  const start = await (await h.context.traktSync(h.request("sync", { step: "start" }))).json();
  assert.equal(start.mode, "incremental");
  assert.deepEqual(start.resourcesToRead, ["history"]);
  assert.equal(start.historyStartAt, new Date(Date.parse(lastSyncedAt) - 10 * 60 * 1000).toISOString());
  await readAllResources(h, start.syncId, {}, ["history"]);
  const verified = await (await h.context.traktSync(h.request("sync", { step: "verify", syncId: start.syncId }))).json();
  assert.equal(verified.sourceSnapshot.complete, false);
  assert.equal(verified.sourceSnapshot.incremental, true);
  assert.equal((await h.context.traktSync(h.request("sync", { step: "complete", syncId: start.syncId }))).status, 200);
  const forced = await (await h.context.traktSync(h.request("sync", { step: "start", force: true }))).json();
  assert.equal(forced.mode, "full");
  assert.equal(forced.historyStartAt, "");
  assert.deepEqual(forced.resourcesToRead, ["history", "movies", "shows", "seasons", "episodes"]);
});

test("an older watermark without resource hashes upgrades to an additive incremental sync", async () => {
  const previousActivity = { movies: { watched_at: "2026-12-05T00:00:00Z" } };
  const currentActivity = { movies: { watched_at: "2026-12-06T00:00:00Z" } };
  const h = harness({ fetch: async () => result(currentActivity) });
  await h.connected({ lastSyncedAt: "2026-12-05T00:10:00Z",
    lastActivitiesHash: h.context.activitiesHash(previousActivity),
    syncWatermarks: { "trakt:account-1": { lastSyncedAt: "2026-12-05T00:10:00Z",
      activitiesHash: h.context.activitiesHash(previousActivity), metadataPending: true } } });
  const start = await (await h.context.traktSync(h.request("sync", { step: "start" }))).json();
  assert.equal(start.mode, "incremental");
  assert.deepEqual(start.resourcesToRead, ["history", "movies", "shows", "seasons", "episodes"]);
  assert.ok(start.historyStartAt);
});

test("batch sync reads three pages and persists them in one credential revision", async () => {
  const events = Array.from({ length: 241 }, (_, index) => ({ id: index + 1, type: "movie", watched_at: "2026-12-05T00:00:00Z",
    movie: { title: "Batch film", ids: { trakt: index + 1, tmdb: index + 1000 } } }));
  const h = harness({ fetch: async url => {
    if (url.includes("last_activities")) return result({ movies: { watched_at: "2026-12-05T00:00:00Z" } });
    if (!url.includes("/sync/history")) return result([], 200, { "X-Pagination-Page-Count": "0", "X-Pagination-Item-Count": "0" });
    const page = Number(new URL(url).searchParams.get("page"));
    return result(events.slice((page - 1) * 100, page * 100), 200, {
      "X-Pagination-Page": String(page), "X-Pagination-Page-Count": "3", "X-Pagination-Item-Count": "241",
    });
  } });
  await h.connected();
  const { syncId } = await (await h.context.traktSync(h.request("sync", { step: "start" }))).json();
  const writesBefore = h.queries.filter(query => query.operation === "update").length;
  const response = await h.context.traktSync(h.request("sync", {
    step: "batch", syncId, resource: "history", page: 1, count: 3,
  }));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.pages.map(page => page.page), [1, 2, 3]);
  assert.deepEqual(body.pages.map(page => page.recordCount), [100, 100, 41]);
  assert.equal(body.pageCount, 3);
  assert.equal(body.itemCount, 241);
  assert.equal(h.queries.filter(query => query.operation === "update").length - writesBefore, 1);
});

test("a source change after a batch returns its pages as a safe partial snapshot", async () => {
  let activity = "2026-12-05T00:00:00Z";
  const h = harness({ fetch: async url => {
    if (url.includes("last_activities")) return result({ movies: { watched_at: activity } });
    if (!url.includes("/sync/history")) return result([], 200, { "X-Pagination-Page-Count": "0", "X-Pagination-Item-Count": "0" });
    const page = Number(new URL(url).searchParams.get("page"));
    return result([{ id: page, type: "movie", watched_at: "2026-12-05T00:00:00Z",
      movie: { title: "Changing film", ids: { trakt: page, tmdb: page + 100 } } }], 200, {
      "X-Pagination-Page": String(page), "X-Pagination-Page-Count": "15", "X-Pagination-Item-Count": "15",
    });
  } });
  await h.connected();
  const { syncId } = await (await h.context.traktSync(h.request("sync", { step: "start" }))).json();
  const batches = [];
  for (const page of [1, 4, 7, 10]) {
    const response = await h.context.traktSync(h.request("sync", {
      step: "batch", syncId, resource: "history", page, count: 3,
    }));
    assert.equal(response.status, 200);
    const batch = await response.json();
    assert.notEqual(batch.partial, true);
    batches.push(batch.pages);
  }
  activity = "2026-12-06T00:00:00Z";
  const response = await h.context.traktSync(h.request("sync", {
    step: "batch", syncId, resource: "history", page: 13, count: 3,
  }));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.partial, true);
  assert.equal(body.sourceSnapshot.complete, false);
  assert.equal(body.sourceSnapshot.stable, false);
  assert.deepEqual(body.pages.map(page => page.page), [13, 14, 15]);
  assert.equal((await h.read()).document.activeSync.partial, true);
  assert.equal((await h.read()).document.lastSyncedAt, "");
  batches.push(body.pages);
  for (const [index, batch] of batches.entries()) {
    const pages = batch.map(({ page, records }) => ({ page, records }));
    const converted = await h.context.traktSync(h.request("sync", { step: "convert", syncId, resource: "history", pages }));
    assert.equal(converted.status, 200);
    assert.equal((await converted.json()).conversionComplete, index === batches.length - 1);
  }
  assert.equal((await h.read()).document.activeSync, undefined);
  assert.equal((await h.read()).document.lastSyncedAt, "");
});

test("resumable batches replay the saved pages when the source changes after a lost response", async () => {
  for (const partial of [false, true]) {
    let activity = "2026-12-05T00:00:00Z";
    let pageCount = 6;
    const h = harness({ fetch: async url => {
      if (url.includes("last_activities")) return result({ movies: { watched_at: activity } });
      const page = Number(new URL(url).searchParams.get("page"));
      return result([{ id: page, version: pageCount }], 200, {
        "X-Pagination-Page": String(page), "X-Pagination-Page-Count": String(pageCount),
        "X-Pagination-Item-Count": String(pageCount),
      });
    } });
    await h.connected();
    const start = await (await h.context.traktSync(h.request("sync", { step: "start", resumable: true }))).json();
    const send = body => h.context.traktSync(h.request("sync", { syncId: start.syncId, ...body }));
    assert.equal((await send({ step: "batch", page: 1, count: 3 })).status, 400);
    const first = await (await send({ step: "batch", resource: "history", page: 1, count: 3 })).json();
    if (partial) activity = "2026-12-06T00:00:00Z";
    const request = { step: "batch", resource: "history", page: 4, count: 3 };
    const writes = h.queries.filter(query => query.operation === "update").length;
    const saved = await (await send(request)).json();
    assert.equal(h.queries.filter(query => query.operation === "update").length - writes, 1, "save the checked batch and its final status together");
    assert.equal(saved.partial === true, partial);
    pageCount = 4;
    const reads = h.calls.length;
    assert.deepEqual(await (await send(request)).json(), saved);
    assert.equal(h.calls.length, reads, "a replay must not read a different source page");
    if (!partial) {
      assert.equal((await h.read()).document.lastSyncedAt, "");
      continue;
    }
    const convert = pages => send({ step: "convert", resource: "history",
      pages: pages.map(({ page, records }) => ({ page, records })) });
    const firstConversion = await convert(first.pages);
    assert.equal(firstConversion.status, 200);
    assert.equal((await firstConversion.json()).conversionComplete, false);
    const revision = (await h.read()).meta;
    assert.deepEqual(await (await send(request)).json(), saved);
    assert.equal((await h.read()).meta, revision, "replay preserves conversion progress");
    if (partial) {
      assert.equal((await (await convert(saved.pages)).json()).conversionComplete, true);
      assert.equal((await (await convert(saved.pages)).json()).conversionComplete, true);
      assert.equal((await send({ step: "complete" })).status, 409);
    }
    assert.equal((await h.read()).document.lastSyncedAt, "");
  }
});

test("a lost final response can be recovered only by the same sync without moving its watermark twice", async () => {
  let activity = "2026-12-05T00:00:00Z";
  const h = harness({ fetch: async url => url.includes("last_activities") ? result({ movies: { watched_at: activity } })
    : result([], 200, { "X-Pagination-Page-Count": "0", "X-Pagination-Item-Count": "0" }) });
  await h.connected();
  const start = async () => (await h.context.traktSync(h.request("sync", { step: "start", force: true, resumable: true }))).json();
  const send = (body, options) => h.context.traktSync(h.request("sync", body, options));
  const first = await start();
  activity = "2026-12-06T00:00:00Z";
  const batch = { step: "batch", syncId: first.syncId, resource: "history", page: 1, count: 3 };
  const partial = await (await send(batch)).json();
  assert.equal(partial.partial, true);
  assert.equal((await (await send(batch)).json()).partial, true);
  const conversion = { step: "convert", syncId: first.syncId, resource: "history", pages: [{ page: 1, records: [] }] };
  assert.equal((await (await send(conversion)).json()).conversionComplete, true);
  assert.equal((await (await send(conversion)).json()).conversionComplete, true);
  assert.equal((await send({ step: "complete", syncId: first.syncId })).status, 409);
  assert.equal((await h.read()).document.lastSyncedAt, "");

  const second = await start();
  await readAllResources(h, second.syncId);
  activity = "2026-12-07T00:00:00Z";
  const check = { step: "verify", syncId: second.syncId };
  const verified = await (await send(check)).json();
  assert.equal(verified.sourceSnapshot.stable, false);
  assert.deepEqual((await (await send(check)).json()).sourceSnapshot, verified.sourceSnapshot);
  assert.equal((await h.read()).document.lastSyncedAt, "");

  const { syncId } = await start();
  await readAllResources(h, syncId);
  assert.equal((await send({ step: "verify", syncId })).status, 200);
  const finish = { step: "complete", syncId };
  const saved = await (await send(finish)).json();
  assert.equal(saved.completed, true);
  const revision = (await h.read()).meta;
  assert.deepEqual(await (await send(finish)).json(), saved);
  assert.equal((await h.read()).meta, revision);
  assert.equal((await send(finish, { session: h.context.createSession() })).status, 409);
  await start();
  assert.equal((await send(finish)).status, 409);
});

test("signed sync sessions reject tampering, another signed browser, cancelled or replaced connections", async () => {
  const h = harness({ fetch: async () => result({ movies: { watched_at: "2026-12-05T00:00:00Z" } }) });
  await h.connected();
  const start = await (await h.context.traktSync(h.request("sync", { step: "start" }))).json();
  const page = { step: "page", syncId: start.syncId, resource: "history", page: 1 };
  assert.equal((await h.context.traktSync(h.request("sync", { ...page, syncId: start.syncId + "x" }))).status, 409);
  assert.equal((await h.context.traktSync(h.request("sync", page, { session: h.context.createSession() }))).status, 409);
  await h.begin();
  assert.equal((await h.context.traktSync(h.request("sync", page))).status, 409);
  assert.equal(h.calls.filter(call => call.url.startsWith("https://api.trakt.tv")).length, 1);
});

test("all four rating resources use fixed read-only paths and require valid pagination metadata", async () => {
  const h = harness({ fetch: async url => url.includes("last_activities") ? result({ movies: { watched_at: "2026-12-05T00:00:00Z" } })
    : result([], 200, { "X-Pagination-Page-Count": "0", "X-Pagination-Item-Count": "0" }) });
  await h.connected();
  const { syncId } = await (await h.context.traktSync(h.request("sync", { step: "start" }))).json();
  for (const resource of ["movies", "shows", "seasons", "episodes"]) {
    const response = await h.context.traktSync(h.request("sync", { step: "page", syncId, resource, page: 1 }));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).pageCount, 1);
    assert.equal(h.calls.at(-1).url, `https://api.trakt.tv/sync/ratings/${resource}?page=1&limit=100`);
  }
  for (const invalid of [{ resource: "../users/settings", page: 1 }, { resource: "movies", page: 0 }, { resource: "movies", page: 1.5 }]) {
    assert.equal((await h.context.traktSync(h.request("sync", { step: "page", syncId, ...invalid }))).status, 400);
  }
  h.state.fetch = async () => result([]);
  assert.equal((await h.context.traktSync(h.request("sync", { step: "page", syncId, resource: "history", page: 1 }))).status, 502);
  assert.equal(h.calls.every(call => !call.options.body), true);
});

test("metadata caches are scoped to one sync generation and cannot hide newer episode metadata", async () => {
  const cached = [];
  const h = harness({ fetch: async url => url.includes("last_activities") ? result({ movies: { watched_at: String(Date.now()) } })
    : result([], 200, { "X-Pagination-Page-Count": "1", "X-Pagination-Item-Count": "0" }),
    build: async ({ cache }) => { cached.push(cache.has("details:1")); cache.set("details:1", "stored"); return { consultations: [], watchCheckins: [], importSummary: { sourceHistory: 0 } }; } });
  await h.connected();
  const first = await (await h.context.traktSync(h.request("sync", { step: "start" }))).json();
  const firstPages = await readAllResources(h, first.syncId, {}, undefined, false);
  const historyPages = firstPages.history.map(({ page, records }) => ({ page, records }));
  await convertPages(h, first.syncId, "history", historyPages);
  await convertPages(h, first.syncId, "history", historyPages);
  const next = await (await h.context.traktSync(h.request("sync", { step: "start", force: true }))).json();
  const nextPages = await readAllResources(h, next.syncId, {}, undefined, false);
  await convertPages(h, next.syncId, "history", nextPages.history.map(({ page, records }) => ({ page, records })));
  assert.deepEqual(cached, [false, true, false]);
});

test("a single history cutoff avoids cached 77-to-78-page drift and anchors the next incremental read", async () => {
  let changed = false;
  let verifyActivityReads = 0;
  const h = harness({ fetch: async url => {
    if (url.includes("last_activities")) return result({ movies: { watched_at: changed ? "2026-12-21T00:00:00Z" : "2026-12-20T00:00:00Z" } });
    if (!url.includes("/sync/history")) return result([], 200, { "X-Pagination-Page-Count": "0", "X-Pagination-Item-Count": "0" });
    const query = new URL(url).searchParams;
    const page = Number(query.get("page"));
    const bounded = Boolean(query.get("end_at"));
    return result(Array.from({ length: page === 78 ? 1 : 100 }, (_, index) => ({ id: (page - 1) * 100 + index + 1 })), 200,
      { "X-Pagination-Page": String(page), "X-Pagination-Page-Count": String(bounded || page >= 77 ? 78 : 77),
        "X-Pagination-Item-Count": String(bounded || page >= 77 ? 7701 : 7694) });
  } });
  vm.runInContext(source("lib/watch-import.js"), h.context);
  vm.runInContext(source("lib/trakt-client.js"), h.context);
  await h.connected();
  const completed = await h.context.runTraktSync({
    request: async body => {
      const before = h.calls.length;
      const response = await h.context.traktSync(h.request("sync", { ...body, ...(body.step === "start" ? { resumable: true } : {}) }));
      if (body.step === "verify") verifyActivityReads += h.calls.slice(before).filter(call => call.url.includes("last_activities")).length;
      const data = await response.json();
      assert.equal(response.status, 200, JSON.stringify(data));
      return data;
    },
    applyImport: async payload => {
      assert.equal(payload.sourceSnapshot.complete, true);
      assert.equal(payload.sourceSnapshot.resources.history.itemCount, 7701);
      return { stored: true };
    },
  });
  assert.equal(completed.partial, undefined);
  const reads = h.calls.filter(call => call.url.includes("/sync/history")).map(call => new URL(call.url));
  assert.equal(reads.length, 156);
  assert.equal(verifyActivityReads, 2, "check rating activity at both ends of the full history verification");
  const cutoff = reads[0].searchParams.get("end_at");
  assert.ok(Number.isFinite(Date.parse(cutoff)));
  assert.ok(reads.every(url => url.searchParams.get("end_at") === cutoff));
  assert.equal((await h.read()).document.syncWatermarks["trakt:account-1"].historyEndAt, cutoff);
  changed = true;
  const next = await (await h.context.traktSync(h.request("sync", { step: "start" }))).json();
  assert.equal(next.mode, "incremental");
  assert.equal(next.historyStartAt, new Date(Date.parse(cutoff) - 10 * 60 * 1000).toISOString());
});

test("a watch reported during the initial activity lookup is inside the fixed history window", async () => {
  const h = harness({ fetch: async url => {
    if (url.includes("last_activities")) {
      now += 3000;
      return result({ movies: { watched_at: watchedAt } });
    }
    const cutoff = new URL(url).searchParams.get("end_at");
    const records = url.includes("/sync/history") && Date.parse(cutoff) >= Date.parse(watchedAt)
      ? [{ id: 70001, watched_at: watchedAt }] : [];
    return result(records, 200, { "X-Pagination-Page-Count": String(records.length), "X-Pagination-Item-Count": String(records.length) });
  } });
  await h.connected();
  let now = Date.now();
  const watchedAt = new Date(now + 1500).toISOString();
  h.context.Date = class extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  };
  const sync = async body => (await h.context.traktSync(h.request("sync", body))).json();
  const { syncId } = await sync({ step: "start", verifyHistory: true });
  const pages = await readAllResources(h, syncId);
  assert.equal((await sync({ step: "verify", syncId })).sourceSnapshot.complete, true);
  assert.equal((await sync({ step: "complete", syncId })).completed, true);
  assert.equal((await sync({ step: "start" })).unchanged, true);
  assert.deepEqual(pages.history[0].records.map(record => record.id), [70001]);
});

test("a temporary activity check error keeps resumable batches and verification retryable", async () => {
  let failureStatus = 0;
  const h = harness({ fetch: async url => {
    if (url.includes("last_activities")) return failureStatus ? result({}, failureStatus, { "Retry-After": "8" })
      : result({ movies: { watched_at: "2026-12-05T00:00:00Z" } });
    return result([], 200, { "X-Pagination-Page-Count": "1", "X-Pagination-Item-Count": "0" });
  } });
  await h.connected();
  const start = await (await h.context.traktSync(h.request("sync", { step: "start", resumable: true, verifyHistory: true }))).json();
  const send = body => h.context.traktSync(h.request("sync", { ...body, syncId: start.syncId }));
  const batch = { step: "batch", resource: "history", page: 1, count: 3 };
  failureStatus = 429;
  const limited = await send(batch);
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).retryAfter, 8);
  failureStatus = 0;
  const pages = await (await send(batch)).json();
  assert.equal(pages.partial, undefined);
  await readAllResources(h, start.syncId, { history: pages.pages });
  failureStatus = 503;
  const unavailable = await send({ step: "verify" });
  assert.equal(unavailable.status, 502);
  assert.equal((await unavailable.json()).retryable, true);
  const saved = (await h.read()).document;
  assert.equal(saved.activeSync.partial, undefined);
  assert.equal(saved.lastSyncedAt, "");
  assert.equal((await send({ step: "complete" })).status, 409);
  failureStatus = 0;
  assert.equal((await (await send({ step: "verify" })).json()).sourceSnapshot.stable, true);
  assert.equal((await (await send({ step: "complete" })).json()).completed, true);
});

test("scheduled sync cannot replace an active manual read and can resume after it completes or expires", async () => {
  const h = harness({ fetch: async url => url.includes("last_activities")
    ? result({ movies: { watched_at: "2026-12-05T00:00:00Z" } })
    : result([], 200, { "X-Pagination-Page-Count": "1", "X-Pagination-Item-Count": "0" }) });
  await h.connected();
  const manual = async () => (await h.context.traktSync(h.request("sync", { step: "start", force: true, resumable: true }))).json();
  const schedule = () => h.context.traktSync(h.request("sync", { step: "start" }, { session: h.context.createSession() }), { scheduled: true });
  const { syncId } = await manual();
  const blocked = await schedule();
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).code, "busy");
  await readAllResources(h, syncId);
  for (const step of ["verify", "complete"]) assert.equal((await h.context.traktSync(h.request("sync", { step, syncId }))).status, 200);
  assert.equal((await (await schedule()).json()).unchanged, true);
  await manual();
  const stale = await h.read();
  stale.document.activeSync.startedAt = Date.now() - 3 * 60 * 60 * 1000;
  await h.context.replaceCredential(h.config(), stale, stale.document);
  assert.equal((await (await schedule()).json()).unchanged, true);
});

test("a rate limit on the last activity check retains earlier verified pages and retries the same sync", async () => {
  const pages = [];
  let limited = false;
  const h = harness({ fetch: async url => {
    if (url.includes("last_activities")) return limited ? result({}, 429, { "Retry-After": "9" })
      : result({ movies: { watched_at: "2026-12-05T00:00:00Z" } });
    if (!url.includes("/sync/history")) return result([], 200, { "X-Pagination-Page-Count": "1", "X-Pagination-Item-Count": "0" });
    const page = Number(new URL(url).searchParams.get("page"));
    pages.push(page);
    return result([{ id: page }], 200, { "X-Pagination-Page-Count": "7", "X-Pagination-Item-Count": "7" });
  } });
  await h.connected();
  const { syncId } = await (await h.context.traktSync(h.request("sync", { step: "start", resumable: true, verifyHistory: true }))).json();
  await readAllResources(h, syncId);
  pages.length = 0;
  const send = step => h.context.traktSync(h.request("sync", { step, syncId }));
  assert.equal((await (await send("verify")).json()).page, 3);
  assert.equal((await (await send("verify")).json()).page, 6);
  limited = true;
  const blocked = await send("verify");
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get("Retry-After"), "9");
  assert.equal((await h.read()).document.activeSync.historyCheckedThrough, 6);
  assert.equal((await send("complete")).status, 409);
  limited = false;
  assert.equal((await (await send("verify")).json()).sourceSnapshot.stable, true);
  assert.deepEqual(pages, [1, 2, 3, 4, 5, 6, 7, 7]);
  assert.equal((await (await send("complete")).json()).completed, true);
});

test("rating changes during the final history page prevent a completion receipt", async () => {
  let reads = 0;
  const h = harness({ fetch: async url => {
    if (url.includes("last_activities")) return result({ movies: { rated_at: reads < 8 ? "2026-12-05T00:00:00Z" : "2026-12-06T00:00:00Z" } });
    const history = url.includes("/sync/history");
    if (history) reads++;
    const page = Number(new URL(url).searchParams.get("page"));
    return result(history ? [{ id: page }] : [], 200, { "X-Pagination-Page-Count": history ? "4" : "1", "X-Pagination-Item-Count": history ? "4" : "0" });
  } });
  await h.connected();
  const { syncId } = await (await h.context.traktSync(h.request("sync", { step: "start", resumable: true, verifyHistory: true }))).json();
  await readAllResources(h, syncId);
  const verify = () => h.context.traktSync(h.request("sync", { step: "verify", syncId }));
  assert.equal((await (await verify()).json()).page, 3);
  const final = await (await verify()).json();
  assert.equal(final.sourceSnapshot.reason, "source_changed");
  assert.equal(final.sourceSnapshot.stable, false);
  assert.equal((await h.context.traktSync(h.request("sync", { step: "complete", syncId }))).status, 409);
  assert.equal((await h.read()).document.lastSyncedAt, "");
});

test("bounded history completes during new activity while edits inside the window and rating changes stay incomplete", async t => {
  for (const scenario of ["newer activity", "history edited", "rating edited"]) await t.test(scenario, async () => {
    let activities = 0;
    const pageReads = new Map();
    const h = harness({ fetch: async url => {
      if (url.includes("last_activities")) {
        activities++;
        return result({ movies: { watched_at: `2026-12-20T00:${String(activities).padStart(2, "0")}:00Z`,
          rated_at: scenario === "rating edited" ? `2026-12-20T00:${String(activities).padStart(2, "0")}:00Z` : "" } });
      }
      if (!url.includes("/sync/history")) return result([], 200, { "X-Pagination-Page-Count": "0", "X-Pagination-Item-Count": "0" });
      const page = Number(new URL(url).searchParams.get("page"));
      pageReads.set(page, (pageReads.get(page) || 0) + 1);
      const records = Array.from({ length: page === 5 ? 1 : 100 }, (_, index) => ({ id: (page - 1) * 100 + index + 1 }));
      if (scenario === "history edited" && page === 2 && pageReads.get(page) % 2 === 0) records[0].id = 90000;
      return result(records, 200, { "X-Pagination-Page": String(page), "X-Pagination-Page-Count": "5", "X-Pagination-Item-Count": "401" });
    } });
    vm.runInContext(source("lib/watch-import.js"), h.context);
    vm.runInContext(source("lib/trakt-client.js"), h.context);
    await h.connected();
    const snapshots = [];
    let checks = 0;
    const completed = await h.context.runTraktSync({
      request: async body => {
        const response = await h.context.traktSync(h.request("sync", { ...body, ...(body.step === "start" ? { resumable: true } : {}) }));
        const data = await response.json();
        assert.equal(response.status, 200, JSON.stringify(data));
        if (data.checking) checks++;
        return data;
      },
      applyImport: async payload => { snapshots.push(payload.sourceSnapshot); return { saved: true }; },
    });
    if (scenario === "newer activity") {
      assert.equal(completed.partial, undefined);
      assert.equal(snapshots[0].complete, true);
      assert.equal(checks, 1);
      assert.ok((await h.read()).document.lastSyncedAt);
    } else {
      assert.equal(completed.partial, true);
      assert.ok(snapshots.every(snapshot => snapshot.complete === false));
      assert.equal((await h.read()).document.lastSyncedAt, "");
    }
  });
});

test("a stable 77-page history reconciles its final total through the complete client and server flow", async () => {
  const h = harness({ fetch: async url => {
    if (url.includes("last_activities")) return result({ movies: { watched_at: "2026-12-05T00:00:00Z" } });
    if (!url.includes("/sync/history")) return result([], 200, { "X-Pagination-Page-Count": "0", "X-Pagination-Item-Count": "0" });
    const page = Number(new URL(url).searchParams.get("page"));
    return result(Array.from({ length: page === 77 ? 59 : 100 }, (_, index) => ({ id: (page - 1) * 100 + index + 1 })), 200,
      { "X-Pagination-Page": String(page), "X-Pagination-Page-Count": "77", "X-Pagination-Item-Count": page === 77 ? "7659" : "7650" });
  } });
  vm.runInContext(source("lib/watch-import.js"), h.context);
  vm.runInContext(source("lib/trakt-client.js"), h.context);
  await h.connected();
  let saved = false;
  const completed = await h.context.runTraktSync({
    request: async body => {
      const response = await h.context.traktSync(h.request("sync", { ...body, ...(body.step === "start" ? { resumable: true } : {}) }));
      const data = await response.json();
      assert.equal(response.status, 200, JSON.stringify(data));
      if (body.step === "complete") assert.equal(saved, true);
      return data;
    },
    applyImport: async payload => {
      assert.equal(payload.sourceSnapshot.complete, true);
      assert.equal(payload.sourceSnapshot.stable, true);
      assert.equal(payload.sourceSnapshot.resources.history.itemCount, 7659);
      assert.equal(payload.sourceSnapshot.resources.history.pagesRead.length, 77);
      saved = true;
      return { stored: true };
    },
  });
  assert.equal(completed.imported, true);
  assert.equal(completed.partial, undefined);
  assert.equal(saved, true);
  const historyPages = h.calls.filter(call => call.url.includes("/sync/history"))
    .map(call => Number(new URL(call.url).searchParams.get("page")));
  assert.deepEqual(historyPages, [...Array.from({ length: 77 }, (_, index) => index + 1), 1, 76, 77,
    ...Array.from({ length: 77 }, (_, index) => index + 1)]);
  assert.ok((await h.read()).document.lastSyncedAt);
});

test("final count reconciliation works within a batch, across batches, and for single pages", async t => {
  for (const mode of ["one batch", "separate batches", "single pages"]) await t.test(mode, async () => {
    const h = harness({ fetch: async url => {
      if (url.includes("last_activities")) return result({ movies: { watched_at: "2026-12-05T00:00:00Z" } });
      const page = Number(new URL(url).searchParams.get("page"));
      return result(Array.from({ length: page === 3 ? 59 : 100 }, (_, index) => ({ id: (page - 1) * 100 + index + 1 })), 200,
        { "X-Pagination-Page": String(page), "X-Pagination-Page-Count": "3", "X-Pagination-Item-Count": page === 3 ? "259" : "250" });
    } });
    await h.connected();
    const { syncId } = await (await h.context.traktSync(h.request("sync", { step: "start", resumable: true }))).json();
    const batches = mode === "one batch" ? [{ page: 1, count: 3 }]
      : mode === "separate batches" ? [{ page: 1, count: 2 }, { page: 3, count: 1 }]
        : [{ page: 1 }, { page: 2 }, { page: 3 }];
    let lastBody;
    let lastRequest;
    for (const batch of batches) {
      lastRequest = { step: mode === "single pages" ? "page" : "batch", syncId, resource: "history", ...batch };
      const response = await h.context.traktSync(h.request("sync", lastRequest));
      assert.equal(response.status, 200);
      lastBody = await response.json();
      assert.equal(lastBody.partial, undefined);
    }
    assert.equal((lastBody.pages?.at(-1) || lastBody).paginationReconciled, true);
    const active = (await h.read()).document.activeSync;
    assert.equal(active.resources.history.itemCount, 259);
    assert.equal(Object.keys(active.resources.history.pages).length, 3);
    if (mode !== "single pages") {
      const reads = h.calls.length;
      assert.deepEqual(await (await h.context.traktSync(h.request("sync", lastRequest))).json(), lastBody);
      assert.equal(h.calls.length, reads);
    }
    assert.equal((await h.read()).document.lastSyncedAt, "");
  });
});

test("final count reconciliation refuses unstable boundaries, missing records, and changing activity", async t => {
  for (const scenario of ["first page changed", "previous page changed", "last page changed", "last total changed",
    "page count changed", "short earlier page", "missing page", "wrong final count", "activity changed"]) await t.test(scenario, async () => {
    const reads = new Map();
    let activityReads = 0;
    const h = harness({ fetch: async url => {
      if (url.includes("last_activities")) {
        activityReads++;
        return result({ movies: { watched_at: scenario === "activity changed" && activityReads > 1 ? "2026-12-06T00:00:00Z" : "2026-12-05T00:00:00Z" } });
      }
      const page = Number(new URL(url).searchParams.get("page"));
      reads.set(page, (reads.get(page) || 0) + 1);
      const repeated = reads.get(page) > 1;
      const changedPage = scenario === "first page changed" ? 1 : scenario === "previous page changed" ? 2
        : scenario === "last page changed" ? 3 : 0;
      const length = page === 3 ? (scenario === "wrong final count" ? 58 : 59)
        : scenario === "short earlier page" && page === 1 ? 99 : 100;
      const records = Array.from({ length }, (_, index) => ({ id: (page - 1) * 100 + index + 1 }));
      if (repeated && page === changedPage) records[0].id = 1000;
      return result(records, 200, { "X-Pagination-Page": String(page),
        "X-Pagination-Page-Count": scenario === "page count changed" && page === 3 && repeated ? "4" : "3",
        "X-Pagination-Item-Count": page === 3 ? (scenario === "last total changed" && repeated ? "260" : "259") : "250" });
    } });
    await h.connected();
    const { syncId } = await (await h.context.traktSync(h.request("sync", { step: "start", resumable: true }))).json();
    for (const page of scenario === "missing page" ? [1, 3] : [1, 2, 3]) {
      const response = await h.context.traktSync(h.request("sync", { step: "batch", syncId, resource: "history", page, count: 1 }));
      assert.equal(response.status, 200);
      const body = await response.json();
      if (page === 3) {
        assert.equal(body.partial, true);
        assert.equal(body.sourceSnapshot.reason, scenario === "activity changed" ? "source_changed" : "pagination_changed");
      }
    }
    assert.equal((await h.context.traktSync(h.request("sync", { step: "complete", syncId }))).status, 409);
    assert.equal((await h.read()).document.lastSyncedAt, "");
    assert.equal((await h.read()).document.syncWatermarks, undefined);
  });
});

test("source pagination shrinking from 41 to 40 invalidates the server read and never advances its watermark", async () => {
  const h = harness({ fetch: async url => {
    if (url.includes("last_activities")) return result({ movies: { watched_at: "2026-12-05T00:00:00Z" } });
    const page = Number(new URL(url).searchParams.get("page"));
    return result(Array.from({ length: 20 }, (_, index) => ({ id: (page === 1 ? 41 : 20) - index })), 200,
      { "X-Pagination-Page": String(page), "X-Pagination-Page-Count": page === 1 ? "3" : "2", "X-Pagination-Item-Count": page === 1 ? "41" : "40" });
  } });
  await h.connected();
  const { syncId } = await (await h.context.traktSync(h.request("sync", { step: "start" }))).json();
  assert.equal((await h.context.traktSync(h.request("sync", { step: "page", syncId, resource: "history", page: 1 }))).status, 200);
  const changed = await h.context.traktSync(h.request("sync", { step: "page", syncId, resource: "history", page: 2 }));
  assert.equal(changed.status, 200);
  const partial = await changed.json();
  assert.equal(partial.partial, true);
  assert.equal(partial.sourceSnapshot.reason, "pagination_changed");
  assert.equal((await h.read()).document.lastSyncedAt, "");
  assert.equal((await h.read()).document.activeSync.partial, true);
  assert.equal((await h.context.traktSync(h.request("sync", { step: "complete", syncId }))).status, 409);
});

test("verify requires all resource pages and exact source totals rather than trusting client completion", async () => {
  const h = harness({ fetch: async url => url.includes("last_activities")
    ? result({ movies: { watched_at: "2026-12-05T00:00:00Z" } })
    : result([], 200, { "X-Pagination-Page-Count": "1", "X-Pagination-Item-Count": url.includes("/sync/history") ? "1" : "0" }) });
  await h.connected();
  const { syncId } = await (await h.context.traktSync(h.request("sync", { step: "start" }))).json();
  assert.equal((await h.context.traktSync(h.request("sync", { step: "complete", syncId }))).status, 409);
  await readAllResources(h, syncId, {}, undefined, false);
  const verified = await h.context.traktSync(h.request("sync", { step: "verify", syncId, complete: true }));
  assert.equal(verified.status, 409);
  assert.equal((await verified.json()).code, "sync_incomplete");
  assert.equal((await h.read()).document.lastSyncedAt, "");
});

test("a source record rejected by the converter cannot be recorded as a complete page", async () => {
  const h = harness({ fetch: async url => url.includes("last_activities")
    ? result({ movies: { watched_at: "2026-12-05T00:00:00Z" } })
    : result([{ id: 1, watched_at: "2026-12-05T00:00:00Z", movie: { title: "Missing identifiers", ids: {} } }], 200,
      { "X-Pagination-Page-Count": "1", "X-Pagination-Item-Count": "1" }) });
  vm.runInContext(source("lib/trakt-import.js"), h.context);
  await h.connected();
  const { syncId } = await (await h.context.traktSync(h.request("sync", { step: "start" }))).json();
  const pages = await readAllResources(h, syncId, {}, undefined, false);
  const page = pages.history[0];
  const converted = await h.context.traktSync(h.request("sync", { step: "convert", syncId, resource: "history",
    pages: [{ page: page.page, records: page.records }] }));
  assert.equal(converted.status, 502);
  assert.equal((await h.context.traktSync(h.request("sync", { step: "verify", syncId }))).status, 200);
  assert.equal((await h.context.traktSync(h.request("sync", { step: "complete", syncId }))).status, 409);
  assert.equal((await h.read()).document.lastSyncedAt, "");
});

test("activity changes before verify return a safe partial snapshot, while later changes stay for the next sync", async () => {
  let activity = "2026-12-05T00:00:00Z";
  const before = harness({ fetch: async url => url.includes("last_activities") ? result({ movies: { watched_at: activity } })
    : result([], 200, { "X-Pagination-Page-Count": "0", "X-Pagination-Item-Count": "0" }) });
  await before.connected();
  const first = await (await before.context.traktSync(before.request("sync", { step: "start" }))).json();
  await readAllResources(before, first.syncId);
  activity = "2026-12-06T00:00:00Z";
  const partial = await before.context.traktSync(before.request("sync", { step: "verify", syncId: first.syncId }));
  assert.equal(partial.status, 200);
  const partialBody = await partial.json();
  assert.equal(partialBody.partial, true);
  assert.equal(partialBody.sourceSnapshot.complete, false);
  assert.equal(partialBody.sourceSnapshot.stable, false);
  assert.equal((await before.read()).document.lastSyncedAt, "");
  assert.equal(partialBody.conversionComplete, true);
  assert.equal((await before.read()).document.activeSync, undefined);

  activity = "2026-12-05T00:00:00Z";
  const after = harness({ fetch: async url => url.includes("last_activities") ? result({ movies: { watched_at: activity } })
    : result([], 200, { "X-Pagination-Page-Count": "0", "X-Pagination-Item-Count": "0" }) });
  await after.connected();
  const second = await (await after.context.traktSync(after.request("sync", { step: "start" }))).json();
  await readAllResources(after, second.syncId);
  assert.equal((await after.context.traktSync(after.request("sync", { step: "verify", syncId: second.syncId }))).status, 200);
  activity = "2026-12-06T00:00:00Z";
  assert.equal((await after.context.traktSync(after.request("sync", { step: "complete", syncId: second.syncId }))).status, 200);
  assert.ok((await after.read()).document.lastSyncedAt);
  const next = await (await after.context.traktSync(after.request("sync", { step: "start" }))).json();
  assert.ok(next.syncId);
});

test("overlapping history and rating page numbers survive a partial sync, a failed verification and a retry", async () => {
  let activity = "2026-12-05T00:00:00Z";
  let unavailable = false;
  const movie = { title: "Changing film", ids: { trakt: 9, tmdb: 11 } };
  const h = harness({ fetch: async url => {
    if (url.includes("last_activities")) return unavailable ? result({}, 503) : result({ movies: { watched_at: activity } });
    const records = url.includes("/sync/history") ? [{ id: 7, type: "movie", watched_at: activity, movie }]
      : url.includes("/ratings/movies") ? [{ rating: 8, rated_at: activity, movie }] : [];
    return result(records, 200, { "X-Pagination-Page-Count": "1", "X-Pagination-Item-Count": String(records.length) });
  } });
  vm.runInContext(source("lib/trakt-import.js"), h.context);
  const { context, state } = createWatchPageHarness();
  await h.connected();
  const snapshots = [];
  const sync = () => context.runTraktSync({
    request: async body => {
      if (body.step === "batch" && body.resource === "movies") activity = "2026-12-06T00:00:00Z";
      unavailable = body.step === "verify" && snapshots.length === 1;
      const response = await h.context.traktSync(h.request("sync", body));
      assert.equal(response.status, 200, body.step);
      return response.json();
    },
    applyImport: async payload => {
      snapshots.push(payload.sourceSnapshot.reason || "complete");
      return context.applyTraktSync(payload);
    },
  });
  const partial = await sync();
  assert.deepEqual(snapshots, ["source_changed", "activity_check_unavailable"]);
  assert.equal(partial.automaticRetries, 1);
  assert.equal(partial.partial, true);
  assert.equal((await h.read()).document.lastSyncedAt, "");
  assert.equal((await h.read()).document.activeSync, undefined);
  assert.equal(state.cloud.watchCheckins[0].traktHistory.length, 1);
  assert.equal(state.cloud.consultations[0].traktRating.rating, 8);

  const completed = await sync();
  assert.equal(completed.imported, true);
  assert.equal(snapshots.at(-1), "complete");
  assert.ok((await h.read()).document.lastSyncedAt);
  assert.equal(state.cloud.watchCheckins[0].traktHistory.length, 1);
});

test("final checks preserve a partial snapshot for incomplete data but expose authorization and account errors", async () => {
  for (const [status, code] of [[200, null], [401, "needs_authorization"], [403, "permission_denied"], [420, "account_limit"]]) {
    let verifying = false;
    const h = harness({ fetch: async url => {
      if (url.includes("last_activities")) return verifying ? result({}, status) : result({ movies: { watched_at: "2026-12-05T00:00:00Z" } });
      return result([], 200, { "X-Pagination-Page-Count": "0", "X-Pagination-Item-Count": "0" });
    } });
    await h.connected();
    const { syncId } = await (await h.context.traktSync(h.request("sync", { step: "start" }))).json();
    await readAllResources(h, syncId);
    verifying = true;
    const response = await h.context.traktSync(h.request("sync", { step: "verify", syncId }));
    assert.equal(response.status, status);
    const body = await response.json();
    if (code) assert.equal(body.code, code);
    else assert.equal(body.sourceSnapshot.reason, "activity_check_unavailable");
    assert.equal((await h.read()).document.lastSyncedAt, "");
  }
});

test("sync watermarks are scoped to the immutable Trakt account id", async () => {
  const activity = { movies: { watched_at: "2026-12-05T00:00:00Z" } };
  for (const accountId of ["trakt:another-account", "trakt:account-1"]) {
    const h = harness({ fetch: async () => result(activity) });
    const hash = h.context.activitiesHash(activity);
    await h.connected({ lastSyncedAt: "legacy-unscoped", lastActivitiesHash: hash,
      syncWatermarks: { [accountId]: { lastSyncedAt: "2026-12-05T00:00:00Z", activitiesHash: hash } } });
    const start = await (await h.context.traktSync(h.request("sync", { step: "start" }))).json();
    assert.equal(start.unchanged === true, accountId === "trakt:account-1");
    if (accountId !== "trakt:account-1") assert.equal(start.mode, "full");
  }
});

test("legacy credentials resolve an immutable account identity before recording a source snapshot", async () => {
  const h = harness({ fetch: async url => url.endsWith("/users/settings")
    ? result({ user: { ids: { uuid: "stable-uuid" } } }) : result({ movies: { watched_at: "2026-12-05T00:00:00Z" } }) });
  await h.connected({ accountId: "" });
  const start = await (await h.context.traktSync(h.request("sync", { step: "start" }))).json();
  assert.equal(start.accountId, "trakt:stable-uuid");
  assert.equal((await h.read()).document.accountId, start.accountId);
});

test("pending TMDB metadata does not force another Trakt history read", async () => {
  const h = harness({ fetch: async url => url.includes("last_activities") ? result({ movies: { watched_at: "2026-12-05T00:00:00Z" } })
    : url.includes("/sync/history")
      ? result([{ id: 1, watched_at: "2026-12-05T00:00:00Z", movie: { title: "Synthetic movie", ids: { tmdb: 1, trakt: 2 } } }], 200,
        { "X-Pagination-Page-Count": "1", "X-Pagination-Item-Count": "1" })
      : result([], 200, { "X-Pagination-Page-Count": "0", "X-Pagination-Item-Count": "0" }) });
  vm.runInContext(source("lib/trakt-import.js"), h.context);
  await h.connected();
  const { syncId } = await (await h.context.traktSync(h.request("sync", { step: "start" }))).json();
  await readAllResources(h, syncId);
  assert.equal((await h.context.traktSync(h.request("sync", { step: "verify", syncId }))).status, 200);
  assert.equal((await h.context.traktSync(h.request("sync", { step: "complete", syncId }))).status, 200);
  assert.equal((await h.read()).document.syncWatermarks["trakt:account-1"].metadataPending, true);
  const retry = await (await h.context.traktSync(h.request("sync", { step: "start" }))).json();
  assert.equal(retry.unchanged, true);
  assert.equal(retry.syncId, undefined);
});

test("upstream auth, account limits, rate limits and server errors return safe actionable responses", async () => {
  for (const [status, code] of [[401, "needs_authorization"], [403, "permission_denied"], [420, "account_limit"], [429, "rate_limit"], [503, "upstream_unavailable"]]) {
    const h = harness({ fetch: async () => result({ error: "private-access private-refresh database-secret" }, status, { "Retry-After": "12" }) });
    await h.connected();
    const response = await h.context.traktSync(h.request("sync", { step: "start" }));
    const body = await response.json();
    assert.equal(body.code, code);
    assert.equal(JSON.stringify(body).includes("private-"), false);
    assert.equal(JSON.stringify(body).includes("database-secret"), false);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    if (status === 403) {
      assert.equal(response.status, 403);
      assert.equal(body.retryable, false);
      assert.match(body.error, /访问权限/);
      assert.equal(Boolean((await h.read()).document.needsAuthorization), false);
    }
    if (status === 429) assert.equal(body.retryAfter, 12);
    if (status === 401) assert.equal((await h.read()).document.needsAuthorization, true);
  }
});

test("encrypted credential corruption or database exceptions never expose server details", async () => {
  const h = harness();
  await h.connected();
  h.rows[0].note += "corrupt";
  const invalid = await h.context.traktStatus(h.request("status"));
  assert.equal(invalid.status, 503);
  assert.equal((await invalid.json()).code, "credentials_unavailable");
  h.state.beforeQuery = () => { throw new Error("database password do-not-leak"); };
  const response = await h.context.traktStatus(h.request("status"));
  assert.equal(response.status, 503);
  assert.equal((await response.text()).includes("do-not-leak"), false);
});

test("only explicit server routes expose the six handlers using the Node runtime", () => {
  for (const [route, method, handler] of [["status", "GET", "Status"], ["connect", "POST", "Connect"], ["callback", "GET", "Callback"], ["disconnect", "POST", "Disconnect"], ["sync", "POST", "Sync"], ["watchlist", "POST", "WatchlistAdd"]]) {
    const code = fs.readFileSync(path.join(root, `app/api/trakt/${route}/route.js`), "utf8");
    assert.match(code, /export const runtime = "nodejs"/);
    assert.ok(code.includes(`export async function ${method}(request)`));
    assert.ok(code.includes(`return trakt${handler}(request)`));
  }
  assert.equal(fs.readFileSync(path.join(root, "lib/sync-server.js"), "utf8").includes('"integration_credentials"'), false);
});
