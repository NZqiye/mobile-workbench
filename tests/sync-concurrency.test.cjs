const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { harness, legacy } = require("./helpers/sync-harness.cjs");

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
  const before = structuredClone(api.rows);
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
  const before = structuredClone(api.rows);
  assert.equal((await api.write({ name: "watchCheckins", value: [] })).status, 409);
  assert.equal((await api.write({ name: "watchCheckins", value: [], expectedRevision: null })).status, 409);
  assert.deepEqual(api.rows, before);
  assert.equal((await api.write(bundle("bundle", migrated.revision))).status, 200);
  const after = await (await api.read()).json();
  for (const [name, value] of Object.entries(markers)) assert.deepEqual(after.items[name], value);
});

test("first ordinary commits compete for one row and each later revision admits one writer", async () => {
  const api = harness();
  const save = (id, expectedOrdinaryRevision) => api.write({ changes: { notes: [{ id }], plans: [{ id }] }, expectedOrdinaryRevision });
  let version = null;
  for (const pair of [["left", "right"], ["first", "second"]]) {
    const results = await Promise.all(pair.map(id => save(id, version)));
    assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
    const winner = results.findIndex(result => result.status === 200);
    const saved = await results[winner].json();
    assert.equal(saved.ok, true);
    assert.match(saved.ordinaryRevision, /^[0-9a-f-]{36}$/);
    assert.notEqual(saved.ordinaryRevision, version);
    assert.equal((await results[1 - winner].json()).code, "SYNC_CONFLICT");
    const current = await (await api.read()).json();
    assert.equal(current.ordinaryRevision, saved.ordinaryRevision);
    assert.deepEqual(current.items.notes, [{ id: pair[winner] }]);
    assert.deepEqual(current.items.plans, current.items.notes);
    assert.equal(api.rows.length, 1);
    version = current.ordinaryRevision;
  }
  const updates = api.queries.filter(query => query.operation === "update");
  assert.ok(updates.length);
  for (const write of updates) assert.ok(write.filters.some(([key]) => key === "meta"));
});

test("ordinary retries preserve unrelated fields, support explicit clears and leave watch revisions independent", async () => {
  const api = harness();
  const watch = await (await api.write(bundle("watch"))).json();
  const changes = { notes: [{ id: "existing" }], plans: [{ id: "old" }], "deletedIds:notes": ["removed"], waterTarget: 2000 };
  const first = await (await api.write({ changes, expectedOrdinaryRevision: null })).json();
  const edit = { name: "plans", value: [] };
  assert.equal((await api.write({ ...edit, expectedOrdinaryRevision: null })).status, 409);
  const current = await (await api.read()).json();
  assert.equal(current.ordinaryRevision, first.ordinaryRevision);
  const retry = await api.write({ ...edit, expectedOrdinaryRevision: current.ordinaryRevision });
  assert.equal(retry.status, 200);
  const after = await (await api.read()).json();
  assert.equal(after.ordinaryRevision, (await retry.json()).ordinaryRevision);
  assert.notEqual(after.ordinaryRevision, current.ordinaryRevision);
  assert.equal(after.revision, watch.revision);
  assert.equal(after.items.consultations[0].id, "work-watch");
  assert.deepEqual(after.items.plans, []);
  for (const key of ["notes", "deletedIds:notes", "waterTarget"]) assert.deepEqual(after.items[key], changes[key]);
  assert.equal(api.rows.length, 2);
});

test("ordinary writes require a version, reject invalid and watch fields, and isolate accounts", async () => {
  const api = harness();
  assert.equal((await api.write({ name: "notes", value: [] })).status, 409);
  assert.equal((await api.write({ changes: { notes: [] } })).status, 409);
  for (const key of ["unknown", "__proto__", "consultations", "watchCheckins", "deletedIds:watchCheckins",
    "deletedTmdbWatchlist", "novelDocuments", "deletedIds:novelDocuments"]) {
    assert.equal((await api.write({ changes: { notes: [], [key]: [] }, expectedOrdinaryRevision: null })).status, 400);
  }
  assert.equal((await api.write({ compressedChanges: "invalid", expectedOrdinaryRevision: null })).status, 400);
  assert.equal(api.rows.length, 0);
  for (const owner of ["personal-workbench", "test-workbench"]) {
    const response = await api.write({ changes: { notes: [{ id: owner }] }, expectedOrdinaryRevision: null, owner: "personal-workbench" }, owner);
    assert.equal(response.status, 200);
  }
  assert.equal(api.rows.length, 2);
  for (const owner of ["personal-workbench", "test-workbench"]) {
    assert.deepEqual((await (await api.read(owner)).json()).items.notes, [{ id: owner }]);
  }
});

test("cinema ticket archives persist in ordinary snapshots with deletion markers", async () => {
  const api = harness();
  const ticket = { id: "ticket-1", title: "电影", date: "2026-12-14", format: "IMAX 3D", seat: "12 座" };
  const saved = await api.write({
    changes: { cinemaTickets: [ticket] },
    expectedOrdinaryRevision: null,
  });
  assert.equal(saved.status, 200);
  const snapshot = await (await api.read()).json();
  assert.deepEqual(snapshot.items.cinemaTickets, [ticket]);
  const marker = { id: ticket.id, deleted: true, updatedAt: 2 };
  const deleted = await api.write({
    changes: { cinemaTickets: [marker] },
    expectedOrdinaryRevision: snapshot.ordinaryRevision,
  });
  assert.equal(deleted.status, 200);
  const afterDelete = await (await api.read()).json();
  assert.deepEqual(afterDelete.items.cinemaTickets, [marker]);
});

test("failed ordinary updates retain the previous revision and can be retried", async () => {
  let fail = true;
  const api = harness([], { failure: query => fail && query.operation === "update" ? { message: "private details" } : null });
  const { ordinaryRevision } = await (await api.write({ changes: { notes: [{ id: "saved" }] }, expectedOrdinaryRevision: null })).json();
  const before = structuredClone(api.rows);
  const patch = { changes: { plans: [{ id: "retry" }] }, expectedOrdinaryRevision: ordinaryRevision };
  const failed = await api.write(patch);
  assert.equal(failed.status, 500);
  assert.ok(!(await failed.text()).includes("private details"));
  assert.deepEqual(api.rows, before);
  fail = false;
  assert.equal((await api.write(patch)).status, 200);
  const saved = await (await api.read()).json();
  assert.deepEqual(saved.items.notes, [{ id: "saved" }]);
  assert.deepEqual(saved.items.plans, [{ id: "retry" }]);
});

test("legacy migration scans metadata past 10000 snapshots, filters manuscripts and cleans primary history", async () => {
  const records = [
    legacy("plans", [{ id: "old-plan" }]),
    legacy("novelDocuments", [{ id: "chapter", content: "old" }], 1),
    legacy("deletedIds:novelDocuments", ["chapter"], 2),
    ...Array.from({ length: 10001 }, (_, index) => legacy("notes", [{ id: index }], index + 10)),
    { ...legacy("novelDocuments", [{ id: "other-owner" }], 20020, "test-workbench") },
    { ...legacy("novelDocuments", [{ id: "other-page" }], 20021), page: "other_page" },
  ];
  const api = harness(records);
  const response = await api.read();
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.ordinaryRevision, null);
  assert.deepEqual(payload.items.plans, [{ id: "old-plan" }]);
  assert.equal(payload.items.notes[0].id, 10000);
  assert.equal(Object.hasOwn(payload.items, "novelDocuments"), false);
  assert.equal(Object.hasOwn(payload.items, "deletedIds:novelDocuments"), false);
  const pages = api.queries.filter(query => query.bounds);
  assert.ok(pages.length > 1);
  for (const page of pages) assert.deepEqual(page.fields.slice().sort(), ["created_at", "id", "title"]);
  const requestedIds = api.queries.filter(query => query.allowed?.[0] === "id").flatMap(query => [...query.allowed[1]]);
  assert.deepEqual(requestedIds.sort(), [records[0].id, records.at(-3).id].sort());
  const deleted = api.queries.filter(query => query.operation === "delete");
  assert.equal(deleted.length, 1);
  assert.deepEqual(deleted[0].filters, [["page", "app_state"]]);
  assert.deepEqual([...deleted[0].allowed[1]].sort(), ["personal-workbench:novelDocuments", "personal-workbench:deletedIds:novelDocuments"].sort());
  assert.equal(api.rows.some(row => row.page === "app_state" && row.title === "personal-workbench:novelDocuments"), false);
  assert.equal(api.rows.some(row => row.page === "app_state" && row.title === "personal-workbench:deletedIds:novelDocuments"), false);
  assert.equal(api.rows.some(row => row.title === "test-workbench:novelDocuments"), true);
  assert.equal(api.rows.some(row => row.page === "other_page"), true);
  const saved = await api.write({ changes: { waterTarget: 1500 }, expectedOrdinaryRevision: null });
  assert.equal(saved.status, 200);
  api.queries.length = 0;
  const migrated = await (await api.read()).json();
  assert.equal(migrated.ordinaryRevision, (await saved.json()).ordinaryRevision);
  assert.deepEqual(migrated.items, { ...payload.items, waterTarget: 1500 });
  assert.ok(api.queries.some(query => query.operation === "delete"));
});

test("primary manuscript cleanup retries without blocking other sync data or touching other accounts", async () => {
  let fail = true;
  const primary = [
    legacy("plans", [{ id: "kept" }]), legacy("novelDocuments", [{ id: "primary" }], 1),
    legacy("deletedIds:novelDocuments", ["primary"], 2),
  ];
  const other = [legacy("novelDocuments", [{ id: "other" }], 3, "test-workbench")];
  const api = harness([...primary, ...other], { failure: query => fail && query.operation === "delete" ? { message: "private" } : null });
  const firstRead = await api.read();
  assert.equal(firstRead.status, 200);
  assert.deepEqual((await firstRead.json()).items.plans, [{ id: "kept" }]);
  assert.deepEqual(api.rows, [...primary, ...other]);
  const firstWrite = await api.write({ changes: { notes: [{ id: "saved" }] }, expectedOrdinaryRevision: null });
  assert.equal(firstWrite.status, 200);
  assert.equal((await (await api.read()).json()).items.plans[0].id, "kept");
  fail = false;
  const retried = await api.read();
  assert.equal(retried.status, 200);
  assert.equal(api.rows.some(row => row.title === "personal-workbench:novelDocuments"), false);
  assert.equal(api.rows.some(row => row.title === "personal-workbench:deletedIds:novelDocuments"), false);
  assert.equal(api.rows.some(row => row.title === "test-workbench:novelDocuments"), true);
  const retained = await retried.json();
  assert.deepEqual(retained.items.notes, [{ id: "saved" }]);
  assert.deepEqual(retained.items.plans, [{ id: "kept" }]);
});

test("unpublished manuscript fields in an ordinary head are filtered on read and write", async () => {
  const api = harness();
  const saved = await api.write({ changes: { notes: [{ id: "note" }] }, expectedOrdinaryRevision: null });
  assert.equal(saved.status, 200);
  const head = api.rows.find(row => row.title === "personal-workbench:__ordinary_sync_v1");
  const document = JSON.parse(head.note);
  document.items.novelDocuments = [{ id: "private-manuscript" }];
  document.items["deletedIds:novelDocuments"] = ["private-manuscript"];
  head.note = JSON.stringify(document);
  const payload = await (await api.read()).json();
  assert.equal(Object.hasOwn(payload.items, "novelDocuments"), false);
  assert.equal(Object.hasOwn(payload.items, "deletedIds:novelDocuments"), false);
  assert.equal((await api.write({ changes: { plans: [] }, expectedOrdinaryRevision: payload.ordinaryRevision })).status, 200);
  const stored = JSON.parse(head.note);
  assert.equal(Object.hasOwn(stored.items, "novelDocuments"), false);
  assert.equal(Object.hasOwn(stored.items, "deletedIds:novelDocuments"), false);
});

test("migration aborts on a failed metadata page or a failed payload batch", async () => {
  const records = Array.from({ length: 1100 }, (_, index) => legacy("notes", [], index));
  for (const fails of [query => query.bounds?.[0] > 0, query => query.allowed?.[0] === "id"]) {
    const api = harness(records, { failure: query => fails(query) ? { message: "secret" } : null });
    const response = await api.read();
    assert.equal(response.status, 500);
    assert.ok(!(await response.text()).includes("secret"));
    assert.equal((await api.write({ changes: { plans: [] }, expectedOrdinaryRevision: null })).status, 500);
    assert.deepEqual(api.rows, records);
  }
});

test("large ordinary batches round-trip compressed with a separate ordinary revision", async () => {
  const api = harness();
  const changes = { notes: [{ id: "large", body: "x".repeat(4 * 1024 * 1024) }], plans: [{ id: "plan" }] };
  const compressedChanges = api.context.encodeSyncPayload(changes);
  const response = await api.write({ compressedChanges, expectedOrdinaryRevision: null });
  assert.equal(response.status, 200);
  const payload = await (await api.read()).json();
  assert.equal(payload.ordinaryRevision, (await response.json()).ordinaryRevision);
  assert.equal(payload.revision, null);
  const items = api.context.decodeSyncPayload(payload.compressedItems).items;
  assert.equal(items.notes[0].body.length, changes.notes[0].body.length);
  assert.equal(items.plans[0].id, "plan");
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
