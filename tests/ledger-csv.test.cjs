const test = require("node:test");
const assert = require("node:assert/strict");
const { exportLedgerCsv, previewLedgerCsv, readLedgerFile } = require("../lib/ledger-csv.js");

test("only income and expense are offered for new entries and imports", () => {
  const { ledgerEntryTypes, ledgerCategories } = require("../lib/ledger.js");
  assert.deepEqual(Object.keys(ledgerEntryTypes), ["expense", "income"]);
  assert.deepEqual(Object.keys(ledgerCategories), ["expense", "income"]);
  assert.doesNotMatch(exportLedgerCsv([]), /转入账户/);
  const result = previewLedgerCsv("日期,类型,金额,分类,账户,转入账户\n2027-01-01,转账,5,转账,现金,微信", []);
  assert.equal(result.entries.length, 0);
  assert.equal(result.errors.length, 1);
});

test("old software: map headers, exact cents, preserve distinct purchases and reject invalid rows", () => {
  const text = '\uFEFF交易时间,收支,类别,金额（元）,支付方式,备注\r\n' +
    '2026/12/3 10:40,支出,AI项目支出,"-1,234.50",信用卡,"模型,订阅"\r\n' +
    '2026-12-03,支出,奶茶,13.20,现金,下午茶\r\n'.repeat(2) +
    '2026-02-29,收入,工资,5000,卡,\r\n2026-12-31,转账,转账,50,银行卡,\r\n2026-12-01,支出,三餐,0,微信,\r\n';
  const first = previewLedgerCsv(text, []);
  assert.equal(first.entries.length, 3);
  assert.equal(first.errors.length, 3);
  assert.equal(first.entries[0].category, "AI支出");
  assert.equal(first.entries[0].cents, 123450);
  assert.equal(first.entries[0].note, "模型,订阅");
  const repeat = previewLedgerCsv(text, first.entries);
  assert.equal(repeat.entries.length, 0);
  assert.equal(repeat.duplicates, 3);
  assert.equal(previewLedgerCsv(text, first.entries.slice(0, 2)).entries.length, 1);
});

test("spreadsheet CSV round trip: quotes, newlines, formula text, flags, transfers and ID conflicts", async () => {
  const entry = { id: "bill1", date: "2027-01-01", category: "AI支出", cents: 1, type: "expense", account: "银行卡", note: '=SUM(1,2)\n"会员"', reimbursement: true, flagged: true };
  const rows = [entry, { id: "bill2", date: "2026-12-31", category: "转账", type: "transfer", cents: 222, account: "银行卡", toAccount: "微信", note: "'原文" }];
  const csv = exportLedgerCsv(rows);
  assert.ok(csv.startsWith("\uFEFF"));
  assert.match(csv, /"'=SUM/);
  const text = await readLedgerFile(new Blob([csv]));
  assert.deepEqual(previewLedgerCsv(text, []).entries, rows);
  const check = previewLedgerCsv(text, [{ ...entry, cents: 20 }, rows[1]]);
  assert.equal(check.entries.length, 0);
  assert.equal(check.duplicates, 1);
  assert.match(check.errors[0], /ID/);
});

test("reject unrelated data, unclosed quotes, bad money and mismatched columns", () => {
  assert.throws(() => previewLedgerCsv("date,amount\n2027-01-01,3", []), /缺少列/);
  const head = "日期,金额,类型,分类\n";
  assert.throws(() => previewLedgerCsv(head + '2027-01-01,1,收入,"工资', []), /引号/);
  const result = previewLedgerCsv(head + "2027-01-01,1+2,收入,工资\n2027-01-01,6,000,收入,工资", []);
  assert.equal(result.errors.length, 2);
  assert.equal(result.entries.length, 0);
});

test("old Excel Chinese CSV encoding is read locally", async () => {
  const bytes = Buffer.from("c8d5c6da2cc0e0d0cd2cb7d6c0e02cbdf0b6ee", "hex");
  assert.equal(await readLedgerFile(new Blob([bytes])), "日期,类型,分类,金额");
});
