const test = require("node:test");
const assert = require("node:assert/strict");

test("use days count both endpoints and stop at sale or retirement, including leap days", async () => {
  const { assetUsageDays } = await import("../lib/asset-stats.js");
  const item = { purchaseDate: "2024-02-28", saleDate: "2024-02-29", retirementDate: "2024-03-01" };
  const days = changes => assetUsageDays({ ...item, ...changes }, "2024-03-10");
  assert.equal(days({}), 12);
  assert.equal(days({ status: "已出售" }), 2);
  assert.equal(days({ status: "退役" }), 3);
  assert.equal(days({ status: "已出售", saleDate: "2024-02-28" }), 1);
  assert.equal(days({ status: "退役", retirementDate: "" }), null);
  assert.equal(days({ status: "已出售", saleDate: "2023-02-13" }), null);
  assert.equal(days({ purchaseDate: "" }), null);
  assert.equal(days({ purchaseDate: "2025-01-01" }), null);
});

test("asset totals use only the displayed list, with missing prices and dates distinct from zero", async () => {
  const { assetStats } = await import("../lib/asset-stats.js");
  const a = { price: 200, purchaseDate: "2026-01-01", status: "已出售", saleDate: "2026-01-10", salePrice: 0 };
  const stats = assetStats([a, { ...a, price: 100, salePrice: "50", saleDate: "" }, { ...a, salePrice: "" }], "2027-01-02");
  assert.equal(stats.total, 500);
  assert.equal(stats.sold, 50);
  assert.equal(stats.saleCount, 2);
  assert.equal(stats.dated, 2);
  assert.equal(stats.days, 20);
  const active = assetStats([{ price: 100, purchaseDate: "2027-01-01" }], "2027-01-02");
  assert.equal(active.daily, 50);
  assert.ok(Math.abs(active.drop - (50 - 100 / 3)) < 0.00001);
  assert.equal(assetStats([], "2027-01-02").total, 0);
});
