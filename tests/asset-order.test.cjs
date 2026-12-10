const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const order = vm.createContext({});
vm.runInContext(readFileSync(path.join(__dirname, "../lib/asset-order.js"), "utf8").replaceAll("export function", "function"), order);
const plain = value => JSON.parse(JSON.stringify(value));

test("saved IDs reorder the current records without changing their contents or reviving deleted records", () => {
  const items = [{ id: "a", price: 900, updatedAt: 20 }, { id: "b", price: 200, updatedAt: 40 }, { id: "new", price: 300 }];
  const sorted = order.applyAssetOrder(items, ["deleted", "b", "a"]);
  assert.deepEqual(plain(sorted), [items[1], items[0], items[2]]);
  assert.equal(sorted[0], items[1]);
  assert.deepEqual(items.map(item => item.id), ["a", "b", "new"]);
});

test("reordering one status only replaces its existing slots and ignores stale or repeated IDs", () => {
  const items = [{ id: "a", status: "服役中" }, { id: "sold", status: "已出售" }, { id: "b", status: "服役中" }, { id: "retired", status: "退役" }, { id: "new" }];
  const result = order.reorderAssetIds(items, ["a", "sold", "b", "retired", "new"], ["b", "deleted", "b", "a"], "服役中");
  assert.deepEqual(plain(result), ["b", "sold", "a", "retired", "new"]);
  assert.deepEqual(items.map(item => item.id), ["a", "sold", "b", "retired", "new"]);
});

test("the newer order wins independently of content updates; a missing cloud setting preserves local order", () => {
  const local = { ids: ["b", "a", "b"], updatedAt: 200 };
  const cloud = { ids: ["a", "b"], updatedAt: 100 };
  assert.deepEqual(plain(order.mergeAssetOrder(local, cloud)), { ids: ["b", "a"], updatedAt: 200 });
  assert.deepEqual(plain(order.mergeAssetOrder(local)), { ids: ["b", "a"], updatedAt: 200 });
  assert.deepEqual(plain(order.mergeAssetOrder(cloud, local)), { ids: ["b", "a"], updatedAt: 200 });
  assert.deepEqual(plain(order.mergeAssetOrder(local, { ids: ["a"], updatedAt: 200 })), { ids: ["a"], updatedAt: 200 });
});

test("normalization keeps only unique nonempty string IDs and a valid timestamp", () => {
  assert.deepEqual(plain(order.normalizeAssetOrder({ ids: ["a", "", 1, null, "a", "b"], updatedAt: -2 })), { ids: ["a", "b"], updatedAt: 0 });
  assert.deepEqual(plain(order.normalizeAssetOrder(null)), { ids: [], updatedAt: 0 });
});

test("the sorting save path writes only the independent order setting", () => {
  const source = readFileSync(path.join(__dirname, "../app/page.jsx"), "utf8");
  const start = source.indexOf("  function reorderAssets(");
  const handler = source.slice(start, source.indexOf("\n  }", start) + 4);
  assert.match(handler, /persist\("assetOrder", next\)/);
  assert.doesNotMatch(handler, /persist\("assetRecords"|setAssetItems|stampItem/);
});
