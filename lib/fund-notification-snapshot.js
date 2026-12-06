function recordedNumber(value) {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function recordedShares(item) {
  if (item.trades != null && !Array.isArray(item.trades)) return null;
  const trades = Array.isArray(item.trades) ? item.trades : [];
  const value = recordedNumber(item.alipayValue);
  const hasValueInput = item.alipayValue != null && String(item.alipayValue).trim() !== "" && value !== 0;
  if (!trades.length) return hasValueInput && value !== 0 ? null : undefined;
  let bought = 0;
  let sold = 0;
  for (const trade of trades) {
    const shares = recordedNumber(trade?.shares);
    const amount = recordedNumber(trade?.amount);
    if (!["buy", "sell"].includes(trade?.type) || shares === null || shares < 0
      || (shares === 0 && (amount === null || amount !== 0))) return null;
    if (trade.type === "sell") sold += shares;
    else bought += shares;
  }
  const shares = bought - sold;
  const tolerance = Number.EPSILON * Math.max(1, bought, sold) * (trades.length + 1);
  if (!Number.isFinite(shares) || shares < -tolerance) return null;
  if (Math.abs(shares) <= tolerance) return value > 0 ? null : 0;
  return shares;
}

// Only recorded shares are copied; money amounts and old daily profits cannot establish shares.
export function fundNotificationSnapshot(portfolio, now = Date.now()) {
  const funds = new Map();
  for (const item of Array.isArray(portfolio) ? portfolio : []) {
    const code = ["string", "number"].includes(typeof item?.code) ? String(item.code).trim() : "";
    if (!/^\d{6}$/.test(code)) continue;
    const shares = recordedShares(item);
    if (shares === undefined) continue;
    const name = typeof item.name === "string"
      ? Array.from(item.name.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069<>]/g, " ").replace(/\s+/g, " ").trim()).slice(0, 80).join("")
      : "";
    const previous = funds.get(code);
    if (previous) {
      if (previous.shares !== shares) previous.shares = null;
      if (!previous.name) previous.name = name;
    } else funds.set(code, { code, name, shares });
  }
  return { funds: [...funds.values()].filter(item => item.shares !== 0).slice(0, 100), updatedAt: now };
}
