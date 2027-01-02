export function assetUsageDays(item, today) {
  const end = item.status === "已出售" ? item.saleDate : item.status === "退役" ? item.retirementDate : today;
  if (!item.purchaseDate || !end) return null;
  const days = (Date.parse(end) - Date.parse(item.purchaseDate)) / 86400000 + 1;
  return Number.isInteger(days) && days > 0 ? days : null;
}

export function assetStats(items, today) {
  const stats = { total: 0, daily: 0, drop: 0, days: 0, dated: 0, sold: 0, saleCount: 0 };
  for (const item of items) {
    const price = Number(item.price) || 0;
    stats.total += price;
    const days = assetUsageDays(item, today);
    if (days) {
      stats.dated++;
      stats.days += days;
      stats.daily += price / days;
      stats.drop += price / days - price / (days + 1);
    }
    if (item.status === "已出售" && item.salePrice !== "" && item.salePrice != null && Number.isFinite(Number(item.salePrice))) {
      stats.sold += Number(item.salePrice);
      stats.saleCount++;
    }
  }
  return stats;
}
