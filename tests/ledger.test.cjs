const test = require("node:test");
const assert = require("node:assert/strict");

test("ledger keypad uses cents and rejects incomplete or invalid amounts", async () => {
  const { amountCents, keypadInput, validLedgerEntry } = await import("../lib/ledger.js");
  assert.equal(amountCents([..."29.90+.10"].reduce(keypadInput, "")), 3000);
  assert.equal(amountCents("0.30-0.20"), 10);
  assert.equal(amountCents("30+"), null);
  const item = { id: "1", date: "2027-01-01", type: "expense", category: "AI支出", cents: 1, account: "现金", note: "" };
  assert.equal(validLedgerEntry(item), true);
  for (const cents of [0, -1, 1.5]) assert.equal(validLedgerEntry({ ...item, cents }), false);
  assert.equal(validLedgerEntry({ ...item, type: "transfer", toAccount: "现金" }), false);
});

test("monthly and yearly chart categories reconcile with all spending, excluding transfers and income", async () => {
  const { ledgerSummary } = await import("../lib/ledger.js");
  const base = { date: "2027-01-01", type: "expense", category: "AI支出", cents: 150 };
  const records = [base, { ...base, date: "2027-12-31", category: "AI项目支出" },
    { ...base, category: "自定义", cents: 55 }, { ...base, type: "income" },
    { ...base, date: "2026-12-31" }, { ...base, type: "transfer" }, { ...base, deleted: true }];
  assert.deepEqual([...ledgerSummary(records, "2027-01").categories], [["AI支出", 150], ["自定义", 55]]);
  const year = ledgerSummary(records, "2027");
  assert.equal(year.expense, 355);
  assert.deepEqual([...year.categories], [["AI支出", 300], ["自定义", 55]]);
  assert.equal(ledgerSummary(records, "2027-02").categories.size, 0);
});

test("last 15 days include today, zero-spending days and AI spending across year boundaries", async () => {
  const { ledgerDailyExpenses } = await import("../lib/ledger.js");
  const base = { type: "expense", category: "AI支出", cents: 50, date: "2027-01-02" };
  const days = ledgerDailyExpenses([base, { ...base, category: "三餐", cents: 120 },
    { ...base, date: "2026-12-19" }, { ...base, date: "2026-12-18" },
    { ...base, date: "2027-01-03" }, { ...base, deleted: true },
    { ...base, type: "income" }, { ...base, type: "transfer" }], "2027-01-02");
  assert.equal(days.length, 15);
  assert.deepEqual(days[0], { date: "2026-12-19", cents: 50 });
  assert.deepEqual(days[1], { date: "2026-12-20", cents: 0 });
  assert.deepEqual(days.at(-1), { date: "2027-01-02", cents: 170 });
  assert.equal(days.reduce((sum, day) => sum + day.cents, 0), 220);
  assert.equal(ledgerDailyExpenses([], "2024-03-01").at(-2).date, "2024-02-29");
});

test("local widget receives category summaries but no individual bills, notes or accounts", async () => {
  const { widgetSnapshot } = await import("../lib/native-widgets.js");
  const { ledgerCategory } = await import("../lib/ledger.js");
  const item = { date: "2027-01-01", cents: 100, type: "expense", category: "AI支出", note: "private-note", account: "private-account" };
  assert.equal(ledgerCategory("income", "AI项目支出"), "AI项目支出");
  const records = [item, { ...item, category: "AI 项目支出" }, { ...item, category: "AI项目支出" },
    { ...item, deleted: true }, { ...item, date: "2026-12-31" }, { ...item, category: "三餐" },
    { ...item, type: "transfer" }, { ...item, type: "income" }];
  const snapshot = widgetSnapshot([], [], 2000, item.date, [], [], {}, [], records);
  assert.deepEqual(snapshot.ledger, { expense: 400, income: 100, ai: 300,
    slices: [{ name: "AI支出", cents: 300 }, { name: "三餐", cents: 100 }], icon: "/assets-icons/thiings/ledger/large-language-model.webp" });
  assert.deepEqual(snapshot.ledgerYear, snapshot.ledger);
  assert.doesNotMatch(JSON.stringify(snapshot), /private-note|private-account|AI项目支出/);
});

test("widget shows current month, current year and accounts for all smaller categories", async () => {
  const { widgetSnapshot } = await import("../lib/native-widgets.js");
  const records = ["住房", "三餐", "运动", "娱乐", "AI支出"].map((category, i) =>
    ({ category, type: "expense", cents: (5 - i) * 100, date: "2027-01-01" }));
  const snap = widgetSnapshot([], [], 2000, "2027-02-10", [], [], {}, [], records);
  assert.deepEqual(snap.ledger, { expense: 0, income: 0, ai: 0, slices: [], icon: "" });
  assert.deepEqual(snap.ledgerYear.slices, [{ name: "住房", cents: 500 }, { name: "三餐", cents: 400 }, { name: "其余", cents: 600 }]);
  assert.equal(snap.ledgerYear.ai, 100);
  assert.equal(snap.ledgerYear.expense, 1500);
});

test("widget month summaries span years, work offline and contain no individual bill fields", async () => {
  const { widgetSnapshot } = await import("../lib/native-widgets.js");
  const { widgetLedger } = await import("../lib/ledger.js");
  const item = { id: "bill-secret", date: "2024-02-29", cents: 125, type: "expense", category: "AI项目支出",
    account: "private-wallet", note: "receipt-secret", photo: "image-private" };
  const records = [item, { ...item, type: "income", cents: 390 }, { ...item, type: "transfer" },
    { ...item, deleted: true }, { ...item, date: "2024-03-03", deleted: true },
    { ...item, date: "2025-02-01", type: "income" }, { ...item, date: "2025-03-04", type: "transfer" },
    { ...item, date: "2027-01-02", category: "三餐" }, { ...item, date: "2026-12-31", category: "零食" }];
  const snapshot = rows => widgetSnapshot([], [], 2000, "2027-01-02", [], [], {}, [], rows);
  const { ledgerMonths, ledger, ledgerYear } = snapshot(records);
  assert.deepEqual(Object.keys(ledgerMonths).sort(), ["2024-02", "2025-02", "2026-12", "2027-01"]);
  for (const [month, totals] of Object.entries(ledgerMonths)) assert.deepEqual(totals, widgetLedger(records, month));
  assert.equal(ledgerMonths["2024-02"].income, 390);
  assert.equal(ledgerMonths["2024-02"].expense, 125);
  assert.equal(ledgerMonths["2025-02"].expense, 0);
  assert.deepEqual(ledgerMonths["2027-01"], ledger);
  assert.deepEqual(ledgerYear, ledger);
  assert.doesNotMatch(JSON.stringify(ledgerMonths), /secret|private|2024-02-29|AI项目支出/);
  assert.deepEqual(snapshot([]).ledgerMonths, {});
  assert.equal(Object.hasOwn(snapshot(undefined), "ledgerMonths"), false);
});
