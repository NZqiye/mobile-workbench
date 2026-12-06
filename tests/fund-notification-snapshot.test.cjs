const test = require("node:test");
const assert = require("node:assert/strict");

const load = () => import("../lib/fund-notification-snapshot.js");
const buy = (shares, amount = 100) => ({ type: "buy", shares, amount });
const sell = (shares, amount = 100) => ({ type: "sell", shares, amount });
const fund = (code, trades, extra = {}) => ({ code, trades, ...extra });

test("recorded shares sum buys and sells without reading prices or dates", async () => {
  const { fundNotificationSnapshot } = await load();
  const result = fundNotificationSnapshot([
    fund("000001", [{ ...buy("120.5"), date: "12/5 15:00" }, { ...sell(20.25), date: "2026-12-06" }], { name: " Fund A " }),
  ], 42);
  assert.deepEqual(result, { funds: [{ code: "000001", name: "Fund A", shares: 100.25 }], updatedAt: 42 });
});

test("code collections and confirmed empty positions do not create assets", async () => {
  const { fundNotificationSnapshot } = await load();
  const result = fundNotificationSnapshot([
    { code: "000001" }, fund("000002", []), fund("000003", [], { alipayValue: 0 }),
    fund("000004", [], { alipayValue: "0" }), fund("000005", [buy(0, 0)]),
    fund("000006", [buy(100), sell(100)]), fund("000007", [buy(0.1), buy(0.2), sell(0.3)]),
    fund("000008", [], { alipayValue: " " }),
  ]);
  assert.deepEqual(result.funds, []);
});

test("money-only holdings and unusable share inputs stay unknown rather than becoming zero", async () => {
  const { fundNotificationSnapshot } = await load();
  const items = [
    fund("000001", [], { alipayValue: 1000 }), fund("000002", [{ type: "buy", amount: 100 }]),
    fund("000003", [buy(0)]), fund("000004", [buy(null)]), fund("000005", [buy("")]),
    fund("000006", [buy(-1)]), fund("000007", [buy(Infinity)]), fund("000008", [buy(NaN)]),
    fund("000009", [buy(10), sell(20)]), fund("000010", [{ type: "other", shares: 10 }]),
    fund("000011", [buy(0), buy(10)]), fund("000012", [buy(1e308), buy(1e308)]),
    fund("000013", [], { alipayValue: -10 }), fund("000014", [], { alipayValue: Infinity }),
    fund("000015", { amount: 100 }),
  ];
  assert.deepEqual(fundNotificationSnapshot(items).funds.map(item => item.shares), items.map(() => null));
});

test("a positive calibrated value contradicting a sold-out ledger remains unknown", async () => {
  const { fundNotificationSnapshot } = await load();
  assert.deepEqual(fundNotificationSnapshot([fund("000001", [buy(10), sell(10)], { alipayValue: 100 })]).funds,
    [{ code: "000001", name: "", shares: null }]);
});

test("duplicate codes are never double counted and conflicting ledgers are unknown", async () => {
  const { fundNotificationSnapshot } = await load();
  const result = fundNotificationSnapshot([
    fund("000001", [buy(10)]), fund("000001", [buy(10)], { name: "A" }),
    fund("000002", [buy(10)]), fund("000002", [buy(20)]),
    fund("000003", [buy(10), sell(10)]), fund("000003", [buy(10)]),
    fund("000004", [buy(10)]), fund("000004", [], { alipayValue: 100 }),
  ]);
  assert.deepEqual(result.funds, [
    { code: "000001", name: "A", shares: 10 }, { code: "000002", name: "", shares: null },
    { code: "000003", name: "", shares: null }, { code: "000004", name: "", shares: null },
  ]);
});

test("old manual profits do not establish shares or alter a valid ledger", async () => {
  const { fundNotificationSnapshot } = await load();
  const result = fundNotificationSnapshot([
    fund("000001", [], { alipayProfit: 500, alipayTodayProfit: 80, alipayCalibratedAt: "12/5 15:00" }),
    fund("000002", [buy(100)], { alipayProfit: 500, alipayTodayProfit: 80, alipayCalibratedAt: "2025-12-05" }),
  ]);
  assert.deepEqual(result.funds, [{ code: "000002", name: "", shares: 100 }]);
});

test("invalid codes are excluded, names are short plain text and only 100 funds remain", async () => {
  const { fundNotificationSnapshot } = await load();
  const result = fundNotificationSnapshot([
    fund("not-a-code", [buy(1)]), fund("12345", [buy(1)]), fund("1234567", [buy(1)]),
    fund(12345, [buy(1)]),
    ...Array.from({ length: 105 }, (_, index) => fund(String(index).padStart(6, "0"), [buy(1)], {
      name: index ? "A" : " <Fund>\n\u202e" + "x".repeat(100),
    })),
  ]);
  assert.equal(result.funds.length, 100);
  assert.equal(new Set(result.funds.map(item => item.code)).size, 100);
  assert.equal(result.funds[0].name.length, 80);
  assert.equal(/[<>\n\u202e]/.test(result.funds[0].name), false);
  assert.equal(result.funds.at(-1).code, "000099");
  assert.equal(fundNotificationSnapshot([fund(123456, [buy(1)])]).funds[0].code, "123456");
});

test("snapshot construction does not mutate the source objects", async () => {
  const { fundNotificationSnapshot } = await load();
  const portfolio = [fund("000001", [buy(10)], { name: " A " }), fund("000001", [buy(20)])];
  const before = structuredClone(portfolio);
  const snapshot = fundNotificationSnapshot(portfolio, 10);
  snapshot.funds[0].name = "Changed";
  assert.deepEqual(portfolio, before);
  assert.deepEqual(fundNotificationSnapshot(null, 10), { funds: [], updatedAt: 10 });
});
