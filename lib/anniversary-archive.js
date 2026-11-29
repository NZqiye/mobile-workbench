const archivedHolidayPrefix = "holiday-2026-";

export function isAnniversaryArchived(item) {
  const seededHoliday = String(item?.id || "").startsWith(archivedHolidayPrefix);
  return item?.archived === true || (seededHoliday && item?.archived !== false);
}

export function archive2026HolidayRecords(items) {
  if (!Array.isArray(items)) return [];
  let changed = false;
  const archived = items.map((item) => {
    const seededHoliday = String(item?.id || "").startsWith(archivedHolidayPrefix);
    const hasArchiveState = item?.archived !== undefined && item?.archived !== null;
    if (!seededHoliday || hasArchiveState) return item;
    changed = true;
    return { ...item, archived: true };
  });
  return changed ? archived : items;
}
