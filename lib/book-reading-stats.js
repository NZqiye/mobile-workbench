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
