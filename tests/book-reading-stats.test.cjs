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
const { addReadingSeconds, periodReadingSeconds } = context;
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
