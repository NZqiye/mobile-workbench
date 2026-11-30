const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../app/components/book-shelf.jsx'), 'utf8');
const statsSource = fs.readFileSync(path.join(__dirname, '../lib/book-reading-stats.js'), 'utf8');
const readingStats = vm.runInNewContext(`(() => { ${statsSource.replace(/export /g, '')}; return { addReadingSeconds }; })()`);

function deletionContext(confirmed, activeBookId = 'book-1') {
  const session = { bookId: activeBookId, startedAt: 1000 };
  const state = { activeBookId, elapsedSeconds: 37, deleted: [], notice: '' };
  const timerRef = { current: session };
  const context = vm.createContext({
    window: { confirm: message => { state.confirmation = message; return confirmed; } },
    timerRef,
    setActiveBookId: value => { state.activeBookId = value; },
    setElapsedSeconds: value => { state.elapsedSeconds = value; },
    setNotice: value => { state.notice = value; },
    onDelete: id => { state.deleted.push(id); },
  });
  const start = source.indexOf('  function deleteBook(');
  assert.notEqual(start, -1, 'book removal must have a guarded action');
  const end = source.indexOf('\n  function ', start + 1);
  vm.runInContext(source.slice(start, end), context);
  return { state, timerRef, session, context };
}

test('cancelling book removal preserves the book and running reading timer', () => {
  const { state, timerRef, session, context } = deletionContext(false);
  context.deleteBook({ id: 'book-1', title: '测试书名' });
  assert.match(state.confirmation, /测试书名/);
  assert.deepEqual(state.deleted, []);
  assert.equal(timerRef.current, session);
  assert.equal(state.activeBookId, 'book-1');
  assert.equal(state.elapsedSeconds, 37);
  assert.equal(state.notice, '');
});

test('confirmed removal deletes only the selected book and clears its timer', () => {
  const { state, timerRef, context } = deletionContext(true);
  context.deleteBook({ id: 'book-1', title: '测试书名' });
  assert.deepEqual(state.deleted, ['book-1']);
  assert.equal(timerRef.current, null);
  assert.equal(state.activeBookId, null);
  assert.equal(state.elapsedSeconds, 0);
  assert.match(state.notice, /测试书名/);
});

test('removing a different book does not reset the active reading session', () => {
  const { state, timerRef, session, context } = deletionContext(true, 'book-2');
  context.deleteBook({ id: 'book-1', title: '测试书名' });
  assert.deepEqual(state.deleted, ['book-1']);
  assert.equal(timerRef.current, session);
  assert.equal(state.activeBookId, 'book-2');
  assert.equal(state.elapsedSeconds, 37);
});

test('pausing a manual session records only its new seconds across midnight and settles once', () => {
  const endedAt = new Date(2026, 10, 30, 0, 0, 10).getTime();
  const booksRef = { current: [{ id: 'book-1', title: '测试书名', readingSeconds: 100 }] };
  const timerRef = { current: { bookId: 'book-1', startedAt: endedAt - 20000 } };
  let saves = 0;
  const context = vm.createContext({
    Date: { now: () => endedAt }, booksRef, timerRef,
    addReadingSeconds: readingStats.addReadingSeconds,
    setActiveBookId() {}, setElapsedSeconds() {},
    onSave() { saves += 1; },
  });
  const start = source.indexOf('  function pauseReading(');
  const end = source.indexOf('\n  pauseReadingRef.current', start);
  vm.runInContext(source.slice(start, end), context);
  context.pauseReading();
  context.pauseReading();
  assert.equal(booksRef.current[0].readingSeconds, 120);
  assert.equal(booksRef.current[0].readingByDate['2026-11-29'], 10);
  assert.equal(booksRef.current[0].readingByDate['2026-11-30'], 10);
  assert.equal(timerRef.current, null);
  assert.equal(saves, 1);
});
