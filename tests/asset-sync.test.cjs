const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { functionSource } = require("./helpers/watch-page-harness.cjs");

const source = readFileSync(path.join(__dirname, "../app/page.jsx"), "utf8");

test("asset merge prefers the cloud record when legacy timestamps tie", () => {
  const context = vm.createContext({ Map, Array, Number, crypto: { randomUUID: () => "generated" } });
  vm.runInContext(`${functionSource("itemUpdatedAt")}\n${functionSource("mergeById")}`, context);
  const local = [{ id: "asset-1", icon: "old-icon", updatedAt: 100 }];
  const cloud = [{ id: "asset-1", icon: "new-icon", updatedAt: 100 }];

  assert.equal(context.mergeById(local, cloud, true)[0].icon, "new-icon");
  assert.equal(context.mergeById(local, cloud)[0].icon, "old-icon");
});

test("asset mutations refresh timestamps and record deletions", () => {
  const addAsset = functionSource("addAsset");
  const updateAsset = functionSource("updateAsset");
  const deleteAsset = functionSource("deleteAsset");

  assert.match(addAsset, /const item = stampItem\(\{/);
  assert.match(updateAsset, /stampItem\(\{ \.\.\.item, \.\.\.updates/);
  assert.match(deleteAsset, /markDeleted\("assetRecords", id\)/);
});

test("plan and life-goal changes survive merging cloud records newer than the previous local edit", () => {
  let now = 200;
  const context = vm.createContext({
    Date: { now: () => now }, crypto: { randomUUID: () => "step" },
    plans: [{ id: "plan", status: "未完成", updatedAt: 100 }],
    lifeGoals: [{ id: "goal", items: [], updatedAt: 100 }],
    FormData: class { get() { return "Read"; } },
    setPlans() {}, setLifeGoals() {}, rewardPetOnce() {}, mergeDeletedIds: () => [],
    persist(name, items) {
      const cloud = [{ ...context[name][0], updatedAt: now - 1 }];
      assert.equal(items[0].updatedAt, now);
      context[name] = context.mergeSyncedItems(name, items, cloud, {});
      now += 10;
    },
  });
  const handlers = ["itemUpdatedAt", "stampItem", "mergeById", "mergeSyncedItems", "togglePlan",
    "addLifeItem", "updateLifeItem", "toggleLifeItem", "deleteLifeItem"];
  vm.runInContext(handlers.map(functionSource).join("\n"), context);
  context.togglePlan("plan");
  assert.equal(context.plans[0].status, "已完成");
  context.togglePlan("plan");
  assert.equal(context.plans[0].status, "未完成");
  context.addLifeItem({ preventDefault() {}, currentTarget: { reset() {} } }, "goal");
  assert.equal(context.lifeGoals[0].items[0].title, "Read");
  context.updateLifeItem("goal", "step", "Read daily");
  assert.equal(context.lifeGoals[0].items[0].title, "Read daily");
  context.toggleLifeItem("goal", "step");
  assert.equal(context.lifeGoals[0].items[0].completed, true);
  context.deleteLifeItem("goal", "step");
  assert.equal(context.lifeGoals[0].items.length, 0);
});

test("asset icon clears its failed-load state when the icon changes", () => {
  assert.match(functionSource("AssetIcon"), /useEffect\(\(\) => setErr\(false\), \[name\]\)/);
});

test("subscription records use the same timestamped sync and deletion flow", () => {
  assert.match(source, /subscriptionRecords: mergeSyncedItems\("subscriptionRecords"/);
  assert.match(functionSource("addSubscription"), /stampItem\(\{/);
  assert.match(functionSource("updateSubscription"), /stampItem\(\{ \.\.\.item, \.\.\.updates/);
  assert.match(functionSource("deleteSubscription"), /markDeleted\("subscriptionRecords", id\)/);
});

test("subscription end date is only stored for recurring memberships", () => {
  const component = functionSource("SubscriptionBoard");
  assert.match(component, /billingCycle: purchaseType === "订阅会员" \? billingCycle : ""/);
  assert.match(component, /endDate: purchaseType === "订阅会员" \? endDate : ""/);
  assert.match(component, /purchaseType === "订阅会员" &&/);
});
