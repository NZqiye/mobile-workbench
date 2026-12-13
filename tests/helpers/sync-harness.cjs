const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");
const fflate = require("fflate");

const source = file => fs.readFileSync(path.join(__dirname, "../..", file), "utf8").replace(/^import .*;\r?\n/gm, "").replace(/export /g, "");
const clone = value => JSON.parse(JSON.stringify(value));

function harness(initial = [], options = {}) {
  const rows = clone(initial);
  const queries = [];
  let sequence = 0;
  class Query {
    constructor() { this.operation = "select"; this.filters = []; this.orders = []; }
    select(fields) { this.fields = fields.split(",").map(field => field.trim()); return this; }
    in(key, values) { this.allowed = [key, new Set(values)]; return this; }
    eq(key, value) { this.filters.push([key, value]); return this; }
    like(key, value) { this.prefix = [key, value.slice(0, -1)]; return this; }
    order(key, value) { this.orders.push([key, value.ascending]); return this; }
    range(start, end) { this.bounds = [start, end]; return this; }
    limit(value) { this.count = value; return this; }
    insert(value) { this.operation = "insert"; this.value = value; return this; }
    update(value) { this.operation = "update"; this.value = value; return this; }
    delete() { this.operation = "delete"; return this; }
    async then(resolve, reject) {
      try {
        queries.push({
          operation: this.operation, filters: clone(this.filters), value: this.value && clone(this.value),
          bounds: this.bounds, fields: this.fields, allowed: this.allowed,
        });
        if (options.beforeQuery) await options.beforeQuery(this);
        const error = options.failure?.(this);
        if (error) return resolve({ error });
        let matches = rows.filter(row => this.filters.every(([key, value]) => row[key] === value)
          && (!this.allowed || this.allowed[1].has(row[this.allowed[0]]))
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
        if (this.operation === "delete") {
          for (const row of matches) rows.splice(rows.indexOf(row), 1);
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
        const data = matches.map(row => Object.fromEntries(this.fields.map(key => [key, row[key]])));
        return resolve({ data: clone(data) });
      } catch (error) { return reject(error); }
    }
  }
  const context = vm.createContext({ ...fflate, ...crypto, crypto, Buffer, Response, URL, process: { env: {
    WORKBENCH_SESSION_SECRET: "s".repeat(32), NEXT_PUBLIC_SUPABASE_URL: "https://database.invalid", SUPABASE_SERVICE_ROLE_KEY: "synthetic",
  } }, createClient: () => ({ from: table => { assert.equal(table, "workbench_records"); return new Query(); } }) });
  for (const file of ["lib/access-auth.js", "lib/watch-sync-codec.js", "lib/sync-server.js", "app/api/sync/route.js"]) vm.runInContext(source(file), context);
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

module.exports = { harness, legacy };
