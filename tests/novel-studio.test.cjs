const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const backup = {};
vm.createContext(backup);
vm.runInContext(fs.readFileSync(path.join(__dirname, "../lib/markdown-backup.js"), "utf8").replaceAll("export function", "function"), backup);

const backupCollections = [
  "plans", "notes", "consultations", "watchCheckins", "assetRecords",
  "subscriptionRecords", "travelRecords", "dietRecords", "exerciseRecords",
  "weightRecords", "anniversaries", "lifeGoals", "habits", "deletedHabitIds",
  "fundPortfolio", "indexTrackerItems", "bookShelf",
];

function completeBackup(extra = {}) {
  const payload = { version: 1 };
  for (const field of backupCollections) payload[field] = [];
  return { ...payload, ...extra };
}

test("七夜书屋保留书架、阅读统计、书源搜索和阅读入口", () => {
  const source = fs.readFileSync(path.join(__dirname, "../app/components/book-shelf.jsx"), "utf8");
  assert.doesNotMatch(source, /NovelStudio|小说创作|novelDocuments|onSaveNovel/);
  for (const feature of ["我的书架", "搜小说", "阅读统计", "BookSourceBrowser", "BookReadingStatistics", "LocalBookReader"]) {
    assert.ok(source.includes(feature), "书屋缺少原有功能：" + feature);
  }
});

test("新备份不导出稿件或稿件删除标记", () => {
  const payload = completeBackup({
    notes: [{ id: "note", content: "保留的笔记" }],
    novelDocuments: [{ id: "chapter", content: "旧稿件", deleted: true }],
    "deletedIds:novelDocuments": ["chapter"],
  });
  const markdown = backup.encodeMarkdownBackup("# 七夜online", payload);
  assert.ok(!markdown.includes("旧稿件"));
  assert.ok(!markdown.includes("novelDocuments"));
  assert.ok(!markdown.includes("deletedIds:novelDocuments"));
  const restored = JSON.parse(JSON.stringify(backup.decodeMarkdownBackup(markdown)));
  assert.equal(restored.novelDocuments, undefined);
  assert.equal(restored["deletedIds:novelDocuments"], undefined);
  assert.deepEqual(restored.notes, payload.notes);
});

test("旧版 JSON 和 Markdown 导入时丢弃稿件及稿件删除标记", () => {
  const legacyPayload = completeBackup({
    notes: [],
    novelDocuments: [{ id: "old", content: "不应恢复的稿件" }],
    "deletedIds:novelDocuments": ["old"],
  });
  for (const source of [
    JSON.stringify(legacyPayload),
    backup.encodeMarkdownBackup("# 旧备份", legacyPayload),
  ]) {
    const restored = JSON.parse(JSON.stringify(backup.decodeMarkdownBackup(source)));
    assert.equal(restored.novelDocuments, undefined);
    assert.equal(restored["deletedIds:novelDocuments"], undefined);
    assert.deepEqual(restored.notes, []);
  }
});

test("写作组件及其独立逻辑文件已移除", () => {
  for (const file of [
    "../app/components/novel-studio.jsx",
    "../app/components/novel-studio.module.css",
    "../lib/novel-studio.js",
  ]) {
    assert.equal(fs.existsSync(path.join(__dirname, file)), false, file + " 应已移除");
  }
});
