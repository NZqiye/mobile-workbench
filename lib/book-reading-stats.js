function localDateKey(date) {
  return `${date.getFullYear().toString().padStart(4, "0")}-${(date.getMonth() + 1).toString().padStart(2, "0")}-${date.getDate().toString().padStart(2, "0")}`;
}

function safeSeconds(value) {
  return Number.isFinite(Number(value)) ? Math.max(0, Math.floor(Number(value))) : 0;
}

function validDateKey(key) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return false;
  const date = new Date(`${key}T12:00:00`);
  return Number.isFinite(date.getTime()) && localDateKey(date) === key;
}

export function addReadingSeconds(book, seconds, endedAt = Date.now()) {
  if (!Number.isSafeInteger(seconds) || seconds <= 0) return book;
  const end = new Date(endedAt).getTime();
  const start = end - seconds * 1000;
  if (!Number.isFinite(end) || !Number.isFinite(new Date(start).getTime())) return book;
  const readingByDate = { ...book.readingByDate };
  let cursor = start;
  let allocated = 0;
  while (cursor < end) {
    const date = new Date(cursor);
    const nextMidnight = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime();
    const boundary = Math.min(end, nextMidnight);
    const elapsed = Math.round((boundary - start) / 1000);
    const amount = elapsed - allocated;
    const key = localDateKey(date);
    if (amount > 0) readingByDate[key] = safeSeconds(readingByDate[key]) + amount;
    allocated = elapsed;
    cursor = boundary;
  }
  return { ...book, readingSeconds: safeSeconds(book.readingSeconds) + seconds, readingByDate };
}

export function periodReadingSeconds(books, now = new Date()) {
  const result = { week: 0, month: 0, year: 0, untracked: 0 };
  const date = new Date(now);
  if (!Number.isFinite(date.getTime())) return result;
  const today = localDateKey(date);
  const monday = new Date(date.getFullYear(), date.getMonth(), date.getDate() - (date.getDay() + 6) % 7);
  const weekStart = localDateKey(monday);
  const monthStart = `${today.slice(0, 7)}-01`;
  const yearStart = `${today.slice(0, 4)}-01-01`;
  for (const book of books) {
    let tracked = 0;
    for (const [key, value] of Object.entries(book.readingByDate || {})) {
      if (!validDateKey(key)) continue;
      const seconds = safeSeconds(value);
      tracked += seconds;
      if (key > today) continue;
      if (key >= weekStart) result.week += seconds;
      if (key >= monthStart) result.month += seconds;
      if (key >= yearStart) result.year += seconds;
    }
    result.untracked += Math.max(0, safeSeconds(book.readingSeconds) - tracked);
  }
  return result;
}

export function readingStatistics(books, now = new Date()) {
  const date = new Date(now);
  const periods = periodReadingSeconds(books, date);
  const result = { today: 0, ...periods, total: books.reduce((sum, book) => sum + safeSeconds(book.readingSeconds), 0), byDate: {}, activeDays: 0, currentStreak: 0, longestStreak: 0, series: { day: [], week: [], month: [], year: [] } };
  if (!Number.isFinite(date.getTime())) return result;
  const today = localDateKey(date);
  for (const book of books) {
    for (const [key, value] of Object.entries(book.readingByDate || {})) {
      const seconds = safeSeconds(value);
      if (seconds > 0 && validDateKey(key) && key <= today) result.byDate[key] = (result.byDate[key] || 0) + seconds;
    }
  }
  const dates = Object.keys(result.byDate).sort();
  result.today = result.byDate[today] || 0;
  result.activeDays = dates.length;
  let previous = "";
  let streak = 0;
  for (const key of dates) {
    const yesterday = new Date(`${key}T12:00:00`);
    yesterday.setDate(yesterday.getDate() - 1);
    streak = localDateKey(yesterday) === previous ? streak + 1 : 1;
    result.longestStreak = Math.max(result.longestStreak, streak);
    previous = key;
  }
  const cursor = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12);
  if (!result.today) cursor.setDate(cursor.getDate() - 1);
  while (result.byDate[localDateKey(cursor)]) {
    result.currentStreak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }

  function point(key, label, detail, start, end, future = false) {
    let seconds = 0;
    let activeDays = 0;
    for (const day of dates) {
      if (day >= start && day <= end) { seconds += result.byDate[day]; activeDays += 1; }
    }
    return { key, label, detail, seconds, activeDays, future };
  }

  for (let offset = 13; offset >= 0; offset -= 1) {
    const day = new Date(date.getFullYear(), date.getMonth(), date.getDate() - offset);
    const key = localDateKey(day);
    result.series.day.push(point(key, `${day.getMonth() + 1}/${day.getDate()}`, key, key, key));
  }
  const monday = new Date(date.getFullYear(), date.getMonth(), date.getDate() - (date.getDay() + 6) % 7);
  for (let offset = 7; offset >= 0; offset -= 1) {
    const start = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() - offset * 7);
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
    const key = localDateKey(start);
    const endKey = localDateKey(end);
    result.series.week.push(point(key, `${start.getMonth() + 1}/${start.getDate()}`, `${key} 至 ${endKey}`, key, endKey));
  }
  const year = date.getFullYear();
  for (let month = 0; month < 12; month += 1) {
    const start = localDateKey(new Date(year, month, 1));
    const end = localDateKey(new Date(year, month + 1, 0));
    result.series.month.push(point(start.slice(0, 7), `${month + 1}月`, `${year}年${month + 1}月`, start, end, month > date.getMonth()));
  }
  for (let value = year - 4; value <= year; value += 1) {
    result.series.year.push(point(String(value), String(value), `${value}年`, `${value}-01-01`, `${value}-12-31`));
  }
  return result;
}
