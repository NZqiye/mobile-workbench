import { archive2026HolidayRecords } from "./anniversary-archive.js";

const holidays2026 = [
  { id: "holiday-2026-new-year", title: "2026 元旦假期（1/1-1/3）", date: "2026-01-01", type: "festival", calendarType: "solar", archived: true },
  { id: "holiday-2026-spring-festival", title: "2026 春节假期（2/15-2/23）", date: "2026-02-15", type: "festival", calendarType: "solar", archived: true },
  { id: "holiday-2026-qingming", title: "2026 清明节假期（4/4-4/6）", date: "2026-04-04", type: "festival", calendarType: "solar", archived: true },
  { id: "holiday-2026-labor-day", title: "2026 劳动节假期（5/1-5/5）", date: "2026-05-01", type: "festival", calendarType: "solar", archived: true },
  { id: "holiday-2026-dragon-boat", title: "2026 端午节假期（6/19-6/21）", date: "2026-06-19", type: "festival", calendarType: "solar", archived: true },
  { id: "holiday-2026-mid-autumn", title: "2026 中秋节假期（9/25-9/27）", date: "2026-09-25", type: "festival", calendarType: "solar", archived: true },
  { id: "holiday-2026-national-day", title: "2026 国庆节假期（10/1-10/7）", date: "2026-10-01", type: "festival", calendarType: "solar", archived: true },
];

const holidays2027 = [
  { id: "holiday-2027-new-year", title: "2027 元旦假期（1/1-1/3）", date: "2027-01-01", type: "festival", calendarType: "solar" },
  { id: "holiday-2027-spring-festival", title: "2027 春节假期（2/5-2/13）", date: "2027-02-05", type: "festival", calendarType: "solar" },
  { id: "holiday-2027-qingming", title: "2027 清明节假期（4/3-4/5）", date: "2027-04-03", type: "festival", calendarType: "solar" },
  { id: "holiday-2027-labor-day", title: "2027 劳动节假期（5/1-5/5）", date: "2027-05-01", type: "festival", calendarType: "solar" },
  { id: "holiday-2027-dragon-boat", title: "2027 端午节（6/9）", date: "2027-06-09", type: "festival", calendarType: "solar" },
  { id: "holiday-2027-mid-autumn", title: "2027 中秋节（9/15）", date: "2027-09-15", type: "festival", calendarType: "solar" },
  { id: "holiday-2027-national-day", title: "2027 国庆节假期（10/1-10/7）", date: "2027-10-01", type: "festival", calendarType: "solar" },
];

const defaultChineseHolidays = [...holidays2027, ...holidays2026];
export const defaultChineseHolidayIds = defaultChineseHolidays.map(({ id }) => id);

export function withDefaultChineseHolidays(items, deletedIds = []) {
  const existingItems = archive2026HolidayRecords(items);
  const existingIds = new Set(existingItems.map((item) => item.id));
  const deleted = new Set(deletedIds);
  const missing = defaultChineseHolidays.filter((item) => !existingIds.has(item.id) && !deleted.has(item.id));
  return missing.length ? [...missing, ...existingItems] : existingItems;
}

export function restoreDefaultChineseHolidays(items, deletedIds = []) {
  const remainingDeletedIds = deletedIds.filter((id) => !defaultChineseHolidayIds.includes(id));
  return {
    items: withDefaultChineseHolidays(items, remainingDeletedIds),
    deletedIds: remainingDeletedIds,
  };
}
