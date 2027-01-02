import { amountCents, ledgerCategory, ledgerTypes, validLedgerEntry } from "./ledger.js";

const headers = {
  date: ["日期", "时间", "交易日期", "交易时间", "记账日期", "记账时间", "消费日期", "发生时间", "date"],
  type: ["类型", "收支", "收/支", "收支类型", "收支方向", "交易类型", "type"],
  category: ["分类", "类别", "一级分类", "一级类别", "消费分类", "支出分类", "分类名称", "category"],
  amount: ["金额", "金额(元)", "交易金额", "收支金额", "金额(人民币)", "amount"],
  account: ["账户", "账号", "帐户", "账户名称", "支付方式", "付款方式", "转出账户", "account"],
  toAccount: ["转入账户", "转入帐户", "收款账户", "toaccount"],
  note: ["备注", "说明", "描述", "摘要", "note", "memo"],
  reimbursement: ["待报销", "报销"], flagged: ["标记"], id: ["七夜账单ID"],
};

export function exportLedgerCsv(records) {
  const quote = value => {
    const text = String(value ?? "").replace(/^\s*[=+@-]|^['\t\r\n]/, match => "'" + match);
    return '"' + text.replaceAll('"', '""') + '"';
  };
  const legacy = records.some(item => item.type === "transfer");
  const columns = Object.keys(headers).filter(key => key !== "toAccount" || legacy);
  const rows = records.map(item => [item.date, ledgerTypes[item.type], item.category, (item.cents / 100).toFixed(2),
    item.account, ...(legacy ? [item.toAccount] : []), item.note, item.reimbursement ? "是" : "", item.flagged ? "是" : "", item.id]);
  return "\uFEFF" + [columns.map(key => headers[key][0]), ...rows].map(row => row.map(quote).join(",")).join("\r\n") + "\r\n";
}

export async function readLedgerFile(file) {
  if (file.size > 12 * 1024 * 1024) throw new Error("文件超过 12 MB，请分批导入。");
  const bytes = await file.arrayBuffer();
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { return new TextDecoder("gb18030", { fatal: true }).decode(bytes); }
}

function csvRows(text) {
  const rows = [];
  let row = [], field = "", quoted = false, closed = false;
  const separator = text.split(/\r?\n/, 1)[0].match(/[,;\t]/)?.[0] || ",";
  for (let i = 0; i <= text.length; i++) {
    const c = text[i] ?? "\n";
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (c === separator || c === "\r" || c === "\n") {
      row.push(field);
      field = ""; closed = false;
      if (c !== separator) {
        if (row.some(value => value.trim())) rows.push(row);
        row = [];
        if (c === "\r" && text[i + 1] === "\n") i++;
      }
    } else if (c === '"' && !field && !closed) quoted = true;
    else if (closed || c === '"') throw new Error("CSV 引号格式不正确，请用表格软件重新另存为 CSV。");
    else field += c;
  }
  if (quoted) throw new Error("CSV 引号未闭合，请检查文件。");
  return rows;
}

function signature(item) {
  return JSON.stringify([item.date, item.type, ledgerCategory(item.type, item.category), item.cents,
    item.account, item.toAccount || "", item.note, !!item.reimbursement, !!item.flagged]);
}

export function previewLedgerCsv(text, existing) {
  const [columns = [], ...rows] = csvRows(text.trimStart());
  const names = columns.map(name => name.normalize("NFKC").trim().toLowerCase());
  const indexes = {};
  for (const [field, aliases] of Object.entries(headers)) {
    indexes[field] = aliases.map(alias => names.indexOf(alias.toLowerCase())).find(i => i >= 0) ?? -1;
  }
  const missing = ["date", "type", "category", "amount"].filter(key => indexes[key] < 0);
  if (missing.length) throw new Error("缺少列：" + missing.map(key => headers[key][0]).join("、") + "。请按模板修改表头。");
  if (!rows.length) throw new Error("没有找到可导入的账单。");
  const ids = new Map(existing.map(item => [item.id, signature(item)]));
  const remaining = new Map();
  for (const key of ids.values()) remaining.set(key, (remaining.get(key) || 0) + 1);
  const entries = [], errors = [];
  let duplicates = 0;
  rows.forEach((row, index) => {
    const invalid = reason => errors.push("第 " + (index + 2) + " 行：" + reason);
    if (row.length !== columns.length) return invalid("列数与表头不一致");
    const get = key => {
      const value = row[indexes[key]] ?? "";
      return indexes.id >= 0 ? value.replace(/^'(?=['\t\r\n]|\s*[=+@-])/, "") : value.trim();
    };
    const date = get("date").match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?$/);
    if (!date) return invalid("日期应为年、月、日");
    const type = { 支出: "expense", 支: "expense", 消费: "expense", 收入: "income", 收: "income", 转账: "transfer", 转帐: "transfer",
      expense: "expense", income: "income", transfer: "transfer" }[get("type").toLowerCase()];
    if (!type || typeof type !== "string" || (type === "transfer" && !get("id"))) return invalid("类型应为支出或收入");
    const amount = get("amount").replace(/^[¥￥]\s*/, "").replace(/元$/, "");
    if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(amount) || (amount.startsWith("-") && type === "income")) return invalid("金额格式不正确");
    const cents = amountCents(amount.replace(/^[+-]|,/g, ""));
    if (!cents) return invalid("金额应大于 0 且不超过 99,999,999.99 元");
    const category = type === "transfer" ? "转账" : ledgerCategory(type, get("category"));
    if (!category.trim()) return invalid("缺少分类");
    const entry = {
      id: get("id") || crypto.randomUUID(), type, cents, category,
      date: date[1] + "-" + date[2].padStart(2, "0") + "-" + date[3].padStart(2, "0"),
      account: get("account") || (type === "transfer" ? "" : "未指定"), note: get("note"),
      ...(type === "transfer" && { toAccount: get("toAccount") }),
      ...(type === "expense" && /^(是|待报销|1|true)$/i.test(get("reimbursement")) && { reimbursement: true }),
      ...(/^(是|已标记|1|true)$/i.test(get("flagged")) && { flagged: true }),
    };
    if (!validLedgerEntry(entry)) return invalid("请检查日期和账户");
    const key = signature(entry);
    if (ids.has(entry.id) && ids.get(entry.id) !== key) return invalid("账单 ID 已存在且内容不同");
    // Match existing rows one-for-one so two identical purchases in one file survive.
    if (ids.has(entry.id) || (!get("id") && remaining.get(key) > 0)) {
      duplicates++;
      remaining.set(key, (remaining.get(key) || 0) - 1);
      return;
    }
    ids.set(entry.id, key);
    entries.push(entry);
  });
  return { entries, duplicates, errors };
}
