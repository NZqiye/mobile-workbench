const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function route(options = {}) {
  const calls = [];
  const timeouts = [];
  const signal = options.signal || new AbortController().signal;
  const context = vm.createContext({
    NextResponse: Response,
    AbortSignal: { timeout(milliseconds) { timeouts.push(milliseconds); return signal; } },
    fetch: async (url, init) => {
      calls.push({ url: new URL(url), init });
      if (options.fetch) return options.fetch(url, init);
      return { ok: true, json: async () => ({ data: options.data || [] }) };
    },
  });
  const source = fs.readFileSync(path.join(__dirname, "..", "app/api/fund-quotes/route.js"), "utf8")
    .replace(/^import .*;\r?\n/gm, "")
    .replace(/export /g, "");
  vm.runInContext(source, context);
  return {
    calls, timeouts, signal,
    get(codes) {
      const nextUrl = new URL("https://workbench.test/api/fund-quotes");
      if (codes !== undefined) nextUrl.searchParams.set("codes", codes);
      return context.GET({ nextUrl });
    },
  };
}

function fund(values = {}) {
  return { FCODE: "161725", SHORTNAME: "测试基金", NAV: "1.2500", PDATE: "2026-12-04", GSZ: "1.2625", GSZZL: "1.00", GZTIME: "2026-12-07 14:40", ...values };
}

test("missing codes retain defaults and use the fixed uncached source with a ten-second timeout", async () => {
  const h = route();
  assert.equal((await h.get()).status, 200);
  assert.equal(h.calls.length, 1);
  const { url, init } = h.calls[0];
  assert.equal(url.origin, "https://fundcomapi.tiantianfunds.com");
  assert.equal(url.pathname, "/mm/newCore/FundValuationLast");
  assert.equal(url.searchParams.get("FCODES"), "161725,003096,110011");
  assert.equal(init.cache, "no-store");
  assert.equal(init.signal, h.signal);
  assert.deepEqual(h.timeouts, [10000]);
});

test("explicitly empty or wholly invalid codes are rejected without fetching", async () => {
  for (const codes of ["", " ,bad,12345,1234567,https://example.com"]) {
    const h = route();
    const response = await h.get(codes);
    assert.equal(response.status, 400);
    const body = await response.json();
    assert.deepEqual(body.quotes, []);
    assert.equal(body.errors.length, 1);
    assert.equal(h.calls.length, 0);
    assert.equal(h.timeouts.length, 0);
  }
});

test("codes are normalized and deduplicated before the one hundred fund limit", async () => {
  const h = route();
  assert.equal((await h.get("161725, 003096,161725,bad, 003096 ")).status, 200);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].url.searchParams.get("FCODES"), "161725,003096");
  const duplicates = route();
  assert.equal((await duplicates.get(Array(101).fill("161725").join(","))).status, 200);
  assert.equal(duplicates.calls[0].url.searchParams.get("FCODES"), "161725");
});

test("one hundred distinct valid funds are allowed and one hundred one are rejected without fetching", async () => {
  const codes = Array.from({ length: 101 }, (_, index) => String(index).padStart(6, "0"));
  const allowed = route();
  assert.equal((await allowed.get(codes.slice(0, 100).join(","))).status, 200);
  assert.equal(allowed.calls[0].url.searchParams.get("FCODES").split(",").length, 100);
  const rejected = route();
  const response = await rejected.get(codes.join(","));
  assert.equal(response.status, 400);
  assert.deepEqual((await response.json()).quotes, []);
  assert.equal(rejected.calls.length, 0);
});

test("valid zero and negative changes remain available and preserve existing quote fields", async () => {
  for (const rate of [0, "0", "-1.25"]) {
    const h = route({ data: [fund({ GSZZL: rate })] });
    const response = await h.get("161725");
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.errors, []);
    assert.deepEqual(body.quotes[0], {
      code: "161725", name: "测试基金", navDate: "2026-12-04", nav: 1.25,
      estimate: 1.2625, estimateRate: Number(rate), estimateTime: "2026-12-07 14:40",
      estimateAvailable: true, source: "天天基金",
    });
  }
});

test("missing, blank or nonfinite estimates cannot masquerade as usable zero returns", async () => {
  for (const field of ["GSZ", "GSZZL"]) {
    for (const value of [undefined, null, "", " ", "bad", Infinity, "Infinity", NaN, true, false, []]) {
      const h = route({ data: [fund({ [field]: value })] });
      const body = await (await h.get("161725")).json();
      assert.equal(body.quotes[0].estimateAvailable, false, `${field}: ${String(value)}`);
    }
  }
  for (const value of [0, "0", -1]) {
    const h = route({ data: [fund({ GSZ: value })] });
    assert.equal((await (await h.get("161725")).json()).quotes[0].estimateAvailable, false);
  }
  const fallback = route({ data: [fund({ GSZ: "", GSZZL: "" })] });
  const quote = (await (await fallback.get("161725")).json()).quotes[0];
  assert.equal(quote.estimate, 1.25);
  assert.equal(quote.estimateRate, 0);
  assert.equal(quote.estimateAvailable, false);
});

test("missing upstream quotes remain explicit errors rather than zero-profit rows", async () => {
  const h = route({ data: [fund()] });
  const body = await (await h.get("161725,003096")).json();
  assert.equal(body.quotes.length, 1);
  assert.equal(body.errors.length, 1);
  assert.match(body.errors[0], /003096/);
});

test("upstream errors, malformed replies and timeouts return no countable quotes or private error detail", async () => {
  const privateDetail = "private upstream response detail";
  const failures = [
    async () => ({ ok: false }),
    async () => { throw new Error(privateDetail); },
    async () => ({ ok: true, json: async () => { throw new SyntaxError(privateDetail); } }),
    async () => { throw Object.assign(new Error(privateDetail), { name: "TimeoutError" }); },
    async () => { throw Object.assign(new Error(privateDetail), { name: "AbortError" }); },
  ];
  for (const fetch of failures) {
    const h = route({ fetch });
    const response = await h.get("161725");
    assert.equal(response.status, 502);
    const body = await response.json();
    assert.deepEqual(body.quotes, []);
    assert.equal(body.errors.length, 1);
    assert.ok(!body.errors[0].includes(privateDetail));
  }
});
