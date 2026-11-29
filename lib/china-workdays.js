const range = (start, end) => {
  const dates = [];
  for (let time = Date.parse(`${start}T00:00:00Z`), last = Date.parse(`${end}T00:00:00Z`); time <= last; time += 86400000) {
    dates.push(new Date(time).toISOString().slice(0, 10));
  }
  return dates;
};

const calendars = {
  2026: {
    holidayDates: new Set([
      ...range("2026-01-01", "2026-01-03"),
      ...range("2026-02-15", "2026-02-23"),
      ...range("2026-04-04", "2026-04-06"),
      ...range("2026-05-01", "2026-05-05"),
      ...range("2026-06-19", "2026-06-21"),
      ...range("2026-09-25", "2026-09-27"),
      ...range("2026-10-01", "2026-10-07"),
    ]),
    makeupWorkdays: new Set([
      "2026-01-04",
      "2026-02-14",
      "2026-02-28",
      "2026-05-09",
      "2026-09-20",
      "2026-10-10",
    ]),
  },
  2027: {
    holidayDates: new Set([
      ...range("2027-01-01", "2027-01-03"),
      ...range("2027-02-05", "2027-02-13"),
      ...range("2027-04-03", "2027-04-05"),
      ...range("2027-05-01", "2027-05-05"),
      "2027-06-09",
      "2027-09-15",
      ...range("2027-10-01", "2027-10-07"),
    ]),
    makeupWorkdays: new Set([
      "2027-01-31",
      "2027-02-14",
      "2027-05-08",
      "2027-09-26",
      "2027-10-09",
    ]),
  },
};

export function chinaWorkdayCalendar(year) {
  return calendars[Number(year)] || { holidayDates: new Set(), makeupWorkdays: new Set() };
}

export function isChinaWorkday(date, calendar = chinaWorkdayCalendar(String(date).slice(0, 4))) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) return false;
  if (calendar.makeupWorkdays?.has(date)) return true;
  if (calendar.holidayDates?.has(date)) return false;
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return weekday !== 0 && weekday !== 6;
}

export function adjustToPreviousWorkday(date, calendar = chinaWorkdayCalendar(String(date).slice(0, 4))) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) return date;
  let current = date;
  for (let index = 0; index < 31 && !isChinaWorkday(current, calendar); index += 1) {
    const time = Date.parse(`${current}T00:00:00Z`) - 86400000;
    current = new Date(time).toISOString().slice(0, 10);
  }
  return current;
}
