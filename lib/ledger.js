export const aiCategory = "AI支出";

export function ledgerCategory(type, name) {
  return type === "expense" && (name === "AI 项目支出" || name === "AI项目支出") ? aiCategory : name;
}
export const ledgerCategories = {
  expense: ["三餐", "零食", "衣服", "交通", "旅行", "孩子", "宠物", "话费网费", "烟酒", "学习", "日用品", "住房", "美妆", "医疗", "发红包", "汽车/加油", "娱乐", "请客送礼", "电器数码", "运动", aiCategory, "其它"],
  income: ["工资", "生活费", "收红包", "外快", "股票基金", "其它"],
};
export const ledgerEntryTypes = { expense: "支出", income: "收入" };
// 历史转账只用于读取旧账单和备份还原。
export const ledgerTypes = { ...ledgerEntryTypes, transfer: "转账" };

const icons = {
  三餐: "food/noodle", 零食: "food/popcorn", 衣服: "fashion/t-shirt", 交通: "sport/subway-car", 旅行: "fashion/suitcase",
  孩子: "ledger/teddy-bear", 宠物: "ledger/shiba-inu", 话费网费: "digital/smartphone", 烟酒: "food/beer-glass", 学习: "leisure/book",
  日用品: "home/shopping-basket", 住房: "home/house", 美妆: "health/lipstick", 医疗: "health/sports-first-aid-kit", 发红包: "dates/red-envelope",
  "汽车/加油": "ledger/gas-pump", 娱乐: "leisure/game-controller", 请客送礼: "dates/gift", 电器数码: "digital/laptop", 运动: "sport/basketball",
  [aiCategory]: "ledger/large-language-model", 其它: "home/box",
  工资: "finance/money-bag", 生活费: "finance/wallet", 收红包: "dates/red-envelope", 外快: "finance/cash", 股票基金: "finance/stock-trading-candlestick",
  转账: "finance/global-payments",
};

export function categoryImage(name) {
  const icon = Object.hasOwn(icons, name) ? icons[name] : icons.其它;
  return `/assets-icons/thiings/${icon}.webp`;
}

export function moneyText(cents) {
  return (cents / 100).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// Parse the keypad's addition and subtraction directly in cents, including 0.01.
export function amountCents(expression) {
  if (!/^\d{1,8}(\.\d{0,2})?([+-]\d{1,8}(\.\d{0,2})?)*$/.test(expression)) return null;
  let sum = 0;
  for (const part of expression.match(/[+-]?[\d.]+/g)) {
    const [whole, fraction = ""] = part.replace(/^[+-]/, "").split(".");
    sum += (part.startsWith("-") ? -1 : 1) * (Number(whole) * 100 + Number(fraction.padEnd(2, "0")));
  }
  return Math.abs(sum) <= 9999999999 ? sum : null;
}

export function keypadInput(expression, key) {
  if (key === "退格") return expression.slice(0, -1);
  if (key === "清空") return "";
  if (expression.length >= 48) return expression;
  const last = expression.split(/[+-]/).at(-1);
  if (key === "+" || key === "-") return expression ? expression.replace(/[+-]$/, "") + key : "";
  if (key === ".") return last.includes(".") ? expression : expression + (last ? "." : "0.");
  if (!/^\d$/.test(key) || (last.includes(".") ? /\.\d{2}$/.test(last) : last.length >= 8)) return expression;
  return (last === "0" ? expression.slice(0, -1) : expression) + key;
}

export function validLedgerEntry(entry) {
  if (!entry || typeof entry.id !== "string" || !entry.id || !Object.hasOwn(ledgerTypes, entry.type)) return false;
  const date = new Date(entry.date + "T00:00:00Z");
  return Number.isInteger(entry.cents) && entry.cents > 0 && entry.cents <= 9999999999
    && Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === entry.date
    && [entry.category, entry.account].every(value => typeof value === "string" && value.trim())
    && typeof entry.note === "string"
    && (entry.type !== "transfer" || (typeof entry.toAccount === "string" && entry.toAccount.trim() && entry.account !== entry.toAccount));
}

export function ledgerSummary(records, period) {
  let expense = 0, income = 0;
  const categories = new Map();
  for (const record of records) {
    if (record.deleted || !record.date?.startsWith(period)) continue;
    if (record.type === "expense") {
      expense += record.cents;
      const category = ledgerCategory(record.type, record.category);
      categories.set(category, (categories.get(category) || 0) + record.cents);
    } else if (record.type === "income") income += record.cents;
  }
  return { expense, income, ai: categories.get(aiCategory) || 0, categories };
}

export function ledgerDailyExpenses(records, today) {
  const end = new Date(today + "T00:00:00Z");
  const days = Array.from({ length: 15 }, (_, i) => ({
    date: new Date(end.getTime() - (14 - i) * 86400000).toISOString().slice(0, 10), cents: 0,
  }));
  const byDate = new Map(days.map(day => [day.date, day]));
  for (const record of records) {
    const day = byDate.get(record.date);
    if (day && !record.deleted && record.type === "expense") day.cents += record.cents;
  }
  return days;
}

export function widgetLedger(records, period) {
  const { expense, income, ai, categories } = ledgerSummary(records, period);
  const ranked = [...categories].sort((a, b) => b[1] - a[1]);
  const slices = ranked.slice(0, 3).map(([name, cents]) => ({ name, cents }));
  if (ranked.length > 3) slices[2] = { name: "其余", cents: expense - slices[0].cents - slices[1].cents };
  return { expense, income, ai, slices, icon: slices.length ? categoryImage(slices[0].name) : "" };
}
