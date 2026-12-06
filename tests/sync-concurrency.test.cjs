const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");
const fflate = require("fflate");

const source = file => fs.readFileSync(path.join(__dirname, "..", file), "utf8").replace(/^import .*;\r?\n/gm, "").replace(/export /g, "");
const clone = value => JSON.parse(JSON.stringify(value));

function harness(initial = [], options = {}) {
  const rows = clone(initial);
  const queries = [];
  let sequence = 0;
  class Query {
    constructor() { this.operation = "select"; this.filters = []; this.orders = []; }
    select() { return this; }
    eq(key, value) { this.filters.push([key, value]); return this; }
    like(key, value) { this.prefix = [key, value.slice(0, -1)]; return this; }
    order(key, value) { this.orders.push([key, value.ascending]); return this; }
    range(start, end) { this.bounds = [start, end]; return this; }
    limit(value) { this.count = value; return this; }
    insert(value) { this.operation = "insert"; this.value = value; return this; }
    update(value) { this.operation = "update"; this.value = value; return this; }
    delete() { throw new Error("snapshot deletion must never run"); }
    async then(resolve, reject) {
      try {
        queries.push({ operation: this.operation, filters: clone(this.filters), value: this.value && clone(this.value), bounds: this.bounds });
        if (options.beforeQuery) await options.beforeQuery(this);
        const error = options.failure?.(this);
        if (error) return resolve({ error });
        let matches = rows.filter(row => this.filters.every(([key, value]) => row[key] === value)
          && (!this.prefix || String(row[this.prefix[0]]).startsWith(this.prefix[1])));
        if (this.operation === "insert") {
          if (this.value.id && rows.some(row => row.id === this.value.id)) return resolve({ error: { code: "23505", message: "unique key" } });
          const row = { id: crypto.randomUUID(), created_at: new Date(1800000000000 + sequence++).toISOString(), ...clone(this.value) };
          rows.push(row);
          return resolve({ data: [{ id: row.id }] });
        }
        if (this.operation === "update") {
          for (const row of matches) Object.assign(row, clone(this.value));
          return resolve({ data: matches.map(row => ({ id: row.id })) });
        }
        matches.sort((left, right) => {
          for (const [key, ascending] of this.orders) {
            const result = String(left[key]).localeCompare(String(right[key]));
            if (result) return ascending ? result : -result;
          }
          return 0;
        });
        if (this.bounds) matches = matches.slice(this.bounds[0], this.bounds[1] + 1);
        if (this.count != null) matches = matches.slice(0, this.count);
        return resolve({ data: clone(matches) });
      } catch (error) { return reject(error); }
    }
  }
  const context = vm.createContext({ ...fflate, ...crypto, crypto, Buffer, Response, URL, process: { env: {
    WORKBENCH_SESSION_SECRET: "s".repeat(32), NEXT_PUBLIC_SUPABASE_URL: "https://database.invalid", SUPABASE_SERVICE_ROLE_KEY: "synthetic",
  } }, createClient: () => ({ from: table => { assert.equal(table, "workbench_records"); return new Query(); } }) });
  for (const file of ["lib/access-auth.js", "lib/watch-sync-codec.js", "lib/sync-server.js", "lib/novel-studio.js", "app/api/sync/route.js"]) vm.runInContext(source(file), context);
  const headers = owner => ({ Cookie: `workbench_session=${context.createSession(owner)}`, "Content-Type": "application/json", "X-Workbench-Account": owner });
  return {
    rows, queries, context,
    read: (owner = "personal-workbench") => context.GET(new Request("https://workbench.test/api/sync", { headers: headers(owner) })),
    write: (body, owner = "personal-workbench") => context.POST(new Request("https://workbench.test/api/sync", { method: "POST", headers: headers(owner), body: JSON.stringify(body) })),
  };
}

function legacy(name, value, index = 0, owner = "personal-workbench") {
  return { id: crypto.randomUUID(), page: "app_state", title: `${owner}:${name}`, meta: "old display time", note: JSON.stringify(value), created_at: new Date(1700000000000 + index).toISOString() };
}

const bundle = (id, expectedRevision = null, extra = {}) => ({ expectedRevision, items: {
  consultations: [{ id: `work-${id}` }], watchCheckins: [{ id: `event-${id}` }], ...extra,
} });

test("fixed watch ids are UUIDs, stable per owner, and supported by the repository schema", () => {
  const { context } = harness();
  const primary = context.watchSyncHeadId("personal-workbench");
  assert.match(primary, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(context.watchSyncHeadId("personal-workbench"), primary);
  assert.notEqual(context.watchSyncHeadId("test-workbench"), primary);
  const schema = fs.readFileSync(path.join(__dirname, "../docs/复刻指南与踩坑记录.md"), "utf8");
  assert.match(schema, /id uuid primary key default gen_random_uuid\(\)/);
});

test("first concurrent watch commits compete on a unique id and never expose half a pair", async () => {
  const api = harness([legacy("plans", [{ id: "untouched" }])]);
  const results = await Promise.all([api.write(bundle("left")), api.write(bundle("right"))]);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
  assert.equal(api.rows.length, 2);
  const payload = await (await api.read()).json();
  const winner = payload.items.consultations[0].id.replace("work-", "");
  assert.equal(payload.items.watchCheckins[0].id, `event-${winner}`);
  assert.deepEqual(payload.items.plans, [{ id: "untouched" }]);
  assert.match(payload.revision, /^[0-9a-f-]{36}$/);
});

test("two devices using one revision get one success and one conflict via a short meta CAS", async () => {
  const api = harness();
  const { revision } = await (await api.write(bundle("base"))).json();
  const results = await Promise.all([api.write(bundle("left", revision)), api.write(bundle("right", revision))]);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
  assert.equal(api.rows.length, 1);
  const writes = api.queries.filter(query => query.operation === "update");
  assert.equal(writes.length, 2);
  for (const write of writes) {
    assert.ok(write.filters.some(([key, value]) => key === "meta" && value === revision));
    assert.ok(write.filters.every(([key, value]) => key !== "note" && String(value).length <= 64));
  }
  const payload = await (await api.read()).json();
  assert.equal(payload.items.consultations[0].id.replace("work-", ""), payload.items.watchCheckins[0].id.replace("event-", ""));
  assert.notEqual(payload.revision, revision);
});

test("conflicting device can reread, merge and retry without losing the first device", async () => {
  const api = harness();
  const { revision } = await (await api.write(bundle("base"))).json();
  const left = bundle("left", revision);
  assert.equal((await api.write(left)).status, 200);
  assert.equal((await api.write(bundle("right", revision))).status, 409);
  const current = await (await api.read()).json();
  const retry = bundle("right", current.revision);
  retry.items.consultations.push(...current.items.consultations);
  retry.items.watchCheckins.push(...current.items.watchCheckins);
  assert.equal((await api.write(retry)).status, 200);
  const saved = await (await api.read()).json();
  assert.deepEqual(saved.items.consultations.map(item => item.id).sort(), ["work-left", "work-right"]);
  assert.deepEqual(saved.items.watchCheckins.map(item => item.id).sort(), ["event-left", "event-right"]);
});

test("a failed database commit leaves the previous pair and all deletion markers intact", async () => {
  let fail = false;
  const api = harness([], { failure: query => fail && query.operation === "update" ? { message: "private database token" } : null });
  const markers = { "deletedIds:consultations": ["removed-work"], "deletedIds:watchCheckins": ["removed-event"], deletedTmdbWatchlist: [{ tmdbId: 7, mediaType: "movie" }] };
  const { revision } = await (await api.write(bundle("base", null, markers))).json();
  const before = clone(api.rows);
  fail = true;
  const failed = await api.write(bundle("next", revision, { "deletedIds:consultations": ["new-marker"] }));
  assert.equal(failed.status, 500);
  assert.ok(!(await failed.text()).includes("private database token"));
  assert.deepEqual(api.rows, before);
  const payload = await (await api.read()).json();
  assert.equal(payload.items.consultations[0].id, "work-base");
  assert.equal(payload.items.watchCheckins[0].id, "event-base");
  for (const [name, value] of Object.entries(markers)) assert.deepEqual(payload.items[name], value);
});

test("old snapshots migrate, optional deletion markers persist and stale legacy writers are rejected", async () => {
  const markers = { "deletedIds:consultations": ["deleted"], "deletedIds:watchCheckins": ["checkin-deleted"], deletedTmdbWatchlist: [{ tmdbId: 4 }] };
  const api = harness([
    legacy("consultations", [{ id: "older" }], 1), legacy("consultations", [{ id: "latest" }], 2),
    legacy("watchCheckins", [{ id: "history" }]), ...Object.entries(markers).map(([name, value]) => legacy(name, value)),
  ]);
  const initial = await (await api.read()).json();
  assert.equal(initial.revision, null);
  assert.deepEqual(initial.items.consultations, [{ id: "latest" }]);
  assert.equal((await api.write({ name: "consultations", value: [{ id: "stale" }] })).status, 409);
  assert.equal((await api.write({ name: "consultations", value: [{ id: "next" }], expectedRevision: null })).status, 200);
  const migrated = await (await api.read()).json();
  assert.deepEqual(migrated.items.watchCheckins, [{ id: "history" }]);
  for (const [name, value] of Object.entries(markers)) assert.deepEqual(migrated.items[name], value);
  const before = clone(api.rows);
  assert.equal((await api.write({ name: "watchCheckins", value: [] })).status, 409);
  assert.equal((await api.write({ name: "watchCheckins", value: [], expectedRevision: null })).status, 409);
  assert.deepEqual(api.rows, before);
  assert.equal((await api.write(bundle("bundle", migrated.revision))).status, 200);
  const after = await (await api.read()).json();
  for (const [name, value] of Object.entries(markers)) assert.deepEqual(after.items[name], value);
});

test("ordinary collection concurrent saves retain both snapshots for recovery", async () => {
  const api = harness([legacy("notes", [{ id: "old" }])]);
  const results = await Promise.all([api.write({ name: "notes", value: [{ id: "left" }] }), api.write({ name: "notes", value: [{ id: "right" }] })]);
  assert.deepEqual(results.map(result => result.status), [200, 200]);
  assert.equal(api.rows.length, 3);
  assert.deepEqual(api.rows.map(row => JSON.parse(row.note)[0].id).sort(), ["left", "old", "right"]);
  assert.deepEqual((await (await api.read()).json()).items.notes, [{ id: "right" }]);
});

test("read paginates beyond 1000 snapshots and still finds older collections and manuscripts", async () => {
  const oldManuscript = { id: "novel", kind: "chapter", content: "original", revision: "r1", updatedAt: 1 };
  const newManuscript = { id: "novel", kind: "chapter", content: "edited", revision: "r2", ancestors: ["r1"], updatedAt: 2 };
  const api = harness([
    legacy("plans", [{ id: "old-plan" }]), legacy("novelDocuments", [oldManuscript], 1), legacy("novelDocuments", [newManuscript], 2),
    ...Array.from({ length: 1101 }, (_, index) => legacy("notes", [{ id: index }], index + 10)),
  ]);
  const response = await api.read();
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.deepEqual(payload.items.plans, [{ id: "old-plan" }]);
  assert.equal(payload.items.notes[0].id, 1100);
  assert.equal(payload.items.novelDocuments[0].content, "edited");
  assert.equal(api.queries.filter(query => query.bounds).length, 5);
});

test("history limit and later-page failures never return a silently partial sync", async () => {
  const records = Array.from({ length: 10000 }, (_, index) => legacy("notes", [], index));
  const capped = harness(records);
  const response = await capped.read();
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, "SYNC_HISTORY_LIMIT");
  const failed = harness(records.slice(0, 251), { failure: query => query.bounds?.[0] === 250 ? { message: "secret" } : null });
  const error = await failed.read();
  assert.equal(error.status, 500);
  assert.ok(!(await error.text()).includes("secret"));
});

test("watch heads are isolated by the signed owner and hostile batch keys cannot escape the allowlist", async () => {
  const api = harness();
  assert.equal((await api.write(bundle("primary"))).status, 200);
  assert.equal((await api.write({ ...bundle("test"), owner: "personal-workbench" }, "test-workbench")).status, 200);
  assert.equal(api.rows.length, 2);
  assert.equal((await (await api.read()).json()).items.consultations[0].id, "work-primary");
  assert.equal((await (await api.read("test-workbench")).json()).items.consultations[0].id, "work-test");
  for (const items of [{ consultations: [] }, { consultations: [], watchCheckins: [], notes: [] }, JSON.parse('{"consultations":[],"watchCheckins":[],"__proto__":[]}')]) {
    assert.equal((await api.write({ items, expectedRevision: null })).status, 400);
  }
  assert.equal(api.rows.length, 2);
});

test("large watch snapshots use compressed transport and can be read back above the plain request limit", async () => {
  const api = harness();
  const large = bundle("large");
  large.items.consultations[0].body = "x".repeat(4 * 1024 * 1024);
  const encoded = api.context.encodeSyncPayload(large.items);
  assert.ok(encoded.length < 4 * 1024 * 1024);
  const response = await api.write({ watchEncoding: "gzip-base64", watchItems: encoded, expectedRevision: null });
  assert.equal(response.status, 200);
  assert.ok(Buffer.byteLength(api.rows[0].note, "utf8") < 4 * 1024 * 1024);
  const payload = await (await api.read()).json();
  const items = api.context.decodeSyncPayload(payload.compressedItems).items;
  assert.equal(items.consultations[0].id, "work-large");
  assert.equal(items.consultations[0].body.length, 4 * 1024 * 1024);
  assert.equal(items.watchCheckins[0].id, "event-large");
  assert.equal((await api.write({ name: "notes", value: "x".repeat(4 * 1024 * 1024) })).status, 413);
});
