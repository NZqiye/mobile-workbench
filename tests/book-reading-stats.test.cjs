const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const modulePath = path.join(__dirname, '../lib/book-reading-stats.js');
const source = fs.readFileSync(modulePath, 'utf8').replace(/export function/g, 'function');
const context = vm.createContext({ Date });
vm.runInContext(source, context);
const { addReadingSeconds, periodReadingSeconds, readingStatistics } = context;
const plain = value => JSON.parse(JSON.stringify(value));

test('new reading seconds preserve metadata and old totals without inventing historical dates', () => {
  const original = { id: 'book-1', readingSeconds: 3600, readingByDate: { '2026-11-29': 120 }, sourceRef: { book_id: '1' } };
  const updated = addReadingSeconds(original, 30, new Date(2026, 10, 30, 12));
  assert.notEqual(updated, original);
  assert.notEqual(updated.readingByDate, original.readingByDate);
  assert.equal(updated.sourceRef, original.sourceRef);
  assert.equal(updated.readingSeconds, 3630);
  assert.deepEqual(plain(updated.readingByDate), { '2026-11-29': 120, '2026-11-30': 30 });
  assert.deepEqual(original.readingByDate, { '2026-11-29': 120 });
  assert.deepEqual(plain(periodReadingSeconds([updated], new Date(2026, 10, 30, 12))), { week: 30, month: 150, year: 150, untracked: 3480 });
});

test('an interval crossing local midnight splits seconds across both dates exactly once', () => {
  const updated = addReadingSeconds({ readingSeconds: 100 }, 15, new Date(2026, 10, 30, 0, 0, 5));
  assert.equal(updated.readingSeconds, 115);
  assert.deepEqual(plain(updated.readingByDate), { '2026-11-29': 10, '2026-11-30': 5 });
  assert.deepEqual(plain(periodReadingSeconds([updated], new Date(2026, 10, 30))), { week: 5, month: 15, year: 15, untracked: 100 });
});

test('month and year boundaries keep the previous year out of current month and year totals', () => {
  const updated = addReadingSeconds({}, 20, new Date(2027, 0, 1, 0, 0, 8));
  assert.deepEqual(plain(updated.readingByDate), { '2026-12-31': 12, '2027-01-01': 8 });
  assert.deepEqual(plain(periodReadingSeconds([updated], new Date(2027, 0, 1, 12))), { week: 20, month: 8, year: 8, untracked: 0 });
});

test('a natural week starts on Monday and includes Sunday until the next Monday', () => {
  const book = { readingSeconds: 60, readingByDate: { '2026-11-22': 5, '2026-11-23': 10, '2026-11-29': 20, '2026-11-30': 25 } };
  assert.deepEqual(plain(periodReadingSeconds([book], new Date(2026, 10, 29, 23))), { week: 30, month: 35, year: 35, untracked: 0 });
  assert.deepEqual(plain(periodReadingSeconds([book], new Date(2026, 10, 30, 0))), { week: 25, month: 60, year: 60, untracked: 0 });
});

test('natural month totals exclude the previous month while year totals retain it', () => {
  const book = { readingSeconds: 90, readingByDate: { '2026-10-31': 30, '2026-11-01': 60 } };
  assert.deepEqual(plain(periodReadingSeconds([book], new Date(2026, 10, 1))), { week: 90, month: 60, year: 90, untracked: 0 });
});

test('legacy-only books stay untracked and invalid or future dates do not enter period totals', () => {
  const books = [
    { readingSeconds: 3600 },
    { readingSeconds: 300, readingByDate: { '2026-11-30': 60, '2026-12-01': 120, '2026-02-30': 999, '2026-11-28': -20, invalid: 500, '2026-11-27': Infinity } },
  ];
  assert.deepEqual(plain(periodReadingSeconds(books, new Date(2026, 10, 30))), { week: 60, month: 60, year: 60, untracked: 3720 });
});

test('invalid increments or timestamps do not mutate the book or create reading dates', () => {
  const book = { readingSeconds: 100 };
  for (const seconds of [0, -1, 1.2, NaN, Infinity, '15']) assert.equal(addReadingSeconds(book, seconds), book);
  assert.equal(addReadingSeconds(book, 15, new Date('invalid')), book);
  assert.deepEqual(book, { readingSeconds: 100 });
});

test('a running session can be aggregated from a temporary copy without saving twice', () => {
  const book = { readingSeconds: 60, readingByDate: { '2026-11-30': 60 } };
  const now = new Date(2026, 10, 30, 12);
  const preview = addReadingSeconds(book, 15, now);
  assert.equal(periodReadingSeconds([preview], now).week, 75);
  assert.equal(periodReadingSeconds([book], now).week, 60);
  assert.equal(book.readingSeconds, 60);
});

function inTimezone(timezone, expression) {
  const script = `const vm = require('node:vm'); const ctx = vm.createContext({ Date }); vm.runInContext(${JSON.stringify(source)}, ctx); console.log(JSON.stringify(${expression}));`;
  return JSON.parse(execFileSync(process.execPath, ['-e', script], { env: { ...process.env, TZ: timezone }, encoding: 'utf8' }));
}

test('Beijing local dates do not move to the previous UTC date', () => {
  const dates = inTimezone('Asia/Shanghai', `ctx.addReadingSeconds({}, 5, new Date('2026-11-30T00:00:10+08:00')).readingByDate`);
  assert.deepEqual(dates, { '2026-11-30': 5 });
});

test('DST spring and fall calendar days allocate their actual 23 and 25 hours', () => {
  const totals = inTimezone('America/New_York', `({ spring: ctx.addReadingSeconds({}, 23 * 3600, new Date(2026, 2, 9)).readingByDate, fall: ctx.addReadingSeconds({}, 25 * 3600, new Date(2026, 10, 2)).readingByDate })`);
  assert.deepEqual(totals.spring, { '2026-03-08': 23 * 3600 });
  assert.deepEqual(totals.fall, { '2026-11-01': 25 * 3600 });
});

test('subsecond boundaries preserve the exact whole-second increment', () => {
  const updated = addReadingSeconds({}, 15, new Date(2026, 10, 30, 0, 0, 7, 500));
  assert.equal(Object.values(updated.readingByDate).reduce((sum, value) => sum + value, 0), 15);
  assert.equal(updated.readingSeconds, 15);
});

test('reading statistics merge books by date while keeping old undated totals separate', () => {
  const books = [
    { readingSeconds: 1000, readingByDate: { '2026-12-31': 120, '2027-01-01': 180, '2027-01-03': 60, '2027-01-04': 45 } },
    { readingSeconds: 200, readingByDate: { '2027-01-04': 30, '2027-01-02': 90, '2027-01-05': 40, '2027-02-30': 999 } },
  ];
  const result = readingStatistics(books, new Date(2027, 0, 4, 12));
  assert.deepEqual(plain({ today: result.today, week: result.week, month: result.month, year: result.year, total: result.total, untracked: result.untracked }), { today: 75, week: 75, month: 405, year: 405, total: 1200, untracked: 635 });
  assert.deepEqual(plain(result.byDate), { '2026-12-31': 120, '2027-01-01': 180, '2027-01-02': 90, '2027-01-03': 60, '2027-01-04': 75 });
  assert.equal(result.activeDays, 5);
  assert.equal(result.currentStreak, 5);
  assert.equal(result.longestStreak, 5);
  assert.deepEqual(plain(result.series.week.slice(-2)), [
    { key: '2026-12-28', label: '12/28', detail: '2026-12-28 至 2027-01-03', seconds: 450, activeDays: 4, future: false },
    { key: '2027-01-04', label: '1/4', detail: '2027-01-04 至 2027-01-10', seconds: 75, activeDays: 1, future: false },
  ]);
  assert.equal(result.series.year.find(point => point.key === '2026').seconds, 120);
  assert.equal(result.series.year.find(point => point.key === '2027').seconds, 405);
});

test('day and week series include zero-record intervals and end with the current natural period', () => {
  const result = readingStatistics([{ readingSeconds: 120, readingByDate: { '2026-12-22': 30, '2027-01-04': 90 } }], new Date(2027, 0, 4));
  assert.equal(result.series.day.length, 14);
  assert.deepEqual(plain(result.series.day[0]), { key: '2026-12-22', label: '12/22', detail: '2026-12-22', seconds: 30, activeDays: 1, future: false });
  assert.deepEqual(plain(result.series.day[1]), { key: '2026-12-23', label: '12/23', detail: '2026-12-23', seconds: 0, activeDays: 0, future: false });
  assert.deepEqual(plain(result.series.day.at(-1)), { key: '2027-01-04', label: '1/4', detail: '2027-01-04', seconds: 90, activeDays: 1, future: false });
  assert.equal(result.series.week.length, 8);
  assert.equal(result.series.week[0].key, '2026-11-16');
  assert.equal(result.series.week.at(-1).key, '2027-01-04');
  assert.equal(result.series.week.at(-1).seconds, result.week);
});

test('month and year series use this calendar year and five ascending years without admitting future records', () => {
  const book = { readingSeconds: 600, readingByDate: { '2021-01-01': 10, '2022-12-31': 20, '2025-12-31': 30, '2026-01-01': 40, '2026-07-10': 50, '2026-07-11': 60, '2026-08-01': 70, '2027-01-01': 80 } };
  const result = readingStatistics([book], new Date(2026, 6, 10));
  assert.equal(result.series.month.length, 12);
  assert.deepEqual(plain(result.series.month[6]), { key: '2026-07', label: '7月', detail: '2026年7月', seconds: 50, activeDays: 1, future: false });
  assert.deepEqual(plain(result.series.month[7]), { key: '2026-08', label: '8月', detail: '2026年8月', seconds: 0, activeDays: 0, future: true });
  assert.equal(result.series.month.filter(point => point.future).length, 5);
  assert.deepEqual(plain(result.series.year.map(point => point.key)), ['2022', '2023', '2024', '2025', '2026']);
  assert.deepEqual(plain(result.series.year.at(-1)), { key: '2026', label: '2026', detail: '2026年', seconds: 90, activeDays: 2, future: false });
  assert.deepEqual(plain(Object.keys(result.byDate).sort()), ['2021-01-01', '2022-12-31', '2025-12-31', '2026-01-01', '2026-07-10']);
  assert.equal(result.activeDays, 5);
});

test('legacy cumulative time never becomes a dated reading day or an invented streak', () => {
  const result = readingStatistics([{ readingSeconds: 7200 }, { readingSeconds: '60.9' }, { readingSeconds: Infinity }, { readingSeconds: -20 }], new Date(2026, 11, 5));
  assert.equal(result.total, 7260);
  assert.equal(result.untracked, 7260);
  assert.equal(result.today, 0);
  assert.equal(result.week, 0);
  assert.equal(result.activeDays, 0);
  assert.equal(result.currentStreak, 0);
  assert.equal(result.longestStreak, 0);
  assert.deepEqual(plain(result.byDate), {});
  assert.ok(Object.values(result.series).flat().every(point => point.seconds === 0 && point.activeDays === 0));
});

test('a streak can end yesterday but a missed yesterday breaks the current streak', () => {
  const book = { readingSeconds: 6, readingByDate: { '2026-11-27': 1, '2026-11-28': 1, '2026-11-29': 1, '2026-12-02': 1, '2026-12-03': 1, '2026-12-04': 1 } };
  const beforeReadingToday = readingStatistics([book], new Date(2026, 11, 5));
  assert.equal(beforeReadingToday.currentStreak, 3);
  assert.equal(beforeReadingToday.longestStreak, 3);
  assert.equal(readingStatistics([book], new Date(2026, 11, 6)).currentStreak, 0);
  const withToday = addReadingSeconds(book, 10, new Date(2026, 11, 5, 12));
  const afterReadingToday = readingStatistics([withToday], new Date(2026, 11, 5, 12));
  assert.equal(afterReadingToday.currentStreak, 4);
  assert.equal(afterReadingToday.longestStreak, 4);
});

test('streaks and daily series accept leap day and reject dates that did not exist', () => {
  const book = { readingSeconds: 300, readingByDate: { '2023-02-28': 10, '2023-02-29': 999, '2023-03-01': 20, '2024-02-28': 30, '2024-02-29': 40, '2024-03-01': 50, '2024-03-02': 60, 'invalid': 999, '2024-02-27': -1, '2024-02-26': Infinity } };
  const result = readingStatistics([book], new Date(2024, 2, 1));
  assert.equal(result.currentStreak, 3);
  assert.equal(result.longestStreak, 3);
  assert.equal(result.activeDays, 5);
  assert.equal(result.byDate['2023-02-29'], undefined);
  assert.equal(result.byDate['2024-03-02'], undefined);
  assert.deepEqual(plain(result.series.day.slice(-3).map(point => ({ key: point.key, seconds: point.seconds }))), [{ key: '2024-02-28', seconds: 30 }, { key: '2024-02-29', seconds: 40 }, { key: '2024-03-01', seconds: 50 }]);
});

test('empty statistics retain complete zero series and do not claim any activity', () => {
  const result = readingStatistics([], new Date(2026, 11, 5));
  for (const key of ['today', 'week', 'month', 'year', 'total', 'untracked', 'activeDays', 'currentStreak', 'longestStreak']) assert.equal(result[key], 0);
  assert.deepEqual(plain(result.byDate), {});
  assert.deepEqual(plain(Object.fromEntries(Object.entries(result.series).map(([key, value]) => [key, value.length]))), { day: 14, week: 8, month: 12, year: 5 });
  assert.ok(Object.values(result.series).flat().every(point => point.seconds === 0 && point.activeDays === 0 && point.future === false));
});

test('statistics do not mutate stored books and a running preview is added exactly once', () => {
  const original = Object.freeze({ id: 'a', readingSeconds: 120, readingByDate: Object.freeze({ '2026-12-04': 60, '2026-12-05': 60 }) });
  const books = Object.freeze([original]);
  const now = new Date(2026, 11, 5, 12);
  const before = JSON.stringify(books);
  const base = readingStatistics(books, now);
  const preview = readingStatistics([addReadingSeconds(original, 15, now)], now);
  assert.equal(preview.today, base.today + 15);
  assert.equal(preview.total, base.total + 15);
  assert.equal(preview.untracked, base.untracked);
  preview.byDate['2026-12-05'] = 999;
  assert.equal(readingStatistics(books, now).today, 60);
  assert.equal(JSON.stringify(books), before);
});

test('DST transitions retain consecutive local dates in day and week series', () => {
  const result = inTimezone('America/New_York', `ctx.readingStatistics([{ readingSeconds: 3, readingByDate: { '2026-03-07': 1, '2026-03-08': 1, '2026-03-09': 1 } }], new Date(2026, 2, 9))`);
  assert.deepEqual(result.series.day.slice(-3).map(point => point.key), ['2026-03-07', '2026-03-08', '2026-03-09']);
  assert.equal(result.currentStreak, 3);
  assert.equal(result.longestStreak, 3);
  assert.equal(result.series.week.at(-1).key, '2026-03-09');
  assert.equal(result.series.week.at(-2).key, '2026-03-02');
});
