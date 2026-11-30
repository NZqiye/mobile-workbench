const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../app/components/book-shelf.jsx'), 'utf8');
const statsSource = fs.readFileSync(path.join(__dirname, '../lib/book-reading-stats.js'), 'utf8');
const readingStats = vm.runInNewContext(`(() => { ${statsSource.replace(/export /g, '')}; return { addReadingSeconds }; })()`);

function navigationContext(overrides = {}) {
  const state = { readerBook: null, view: 'shelf', selectedBookId: 'book-1', notice: 'old notice', paused: 0 };
  const context = vm.createContext({
    accountKey: 'personal-workbench',
    timerRef: { current: null },
    setReaderAccountKey: value => { state.readerAccountKey = value; },
    setReaderBook: value => { state.readerBook = value; },
    setSelectedBookId: value => { state.selectedBookId = value; },
    setNotice: value => { state.notice = value; },
    setView: value => { state.view = value; },
    pauseReading: () => { state.paused += 1; },
    ...overrides,
  });
  const start = source.indexOf('  function openShelfBook(');
  const end = source.indexOf('\n  return (', start);
  vm.runInContext(source.slice(start, end), context);
  return { state, context };
}

test('reading an existing book stays in the shelf and carries its complete resume metadata', () => {
  const { state, context } = navigationContext();
  const book = { id: 'book-2', title: '测试小说', sourceProvider: 'shushan', sourceRef: { source: 'source-a', book_id: '2' }, currentChapter: 12, lastReadChapterIndex: 4 };
  context.openShelfBook(book);
  assert.equal(state.view, 'shelf');
  assert.equal(state.readerAccountKey, 'personal-workbench');
  assert.equal(state.readerBook, book);
  assert.equal(state.readerBook.title, '测试小说');
  assert.equal(state.readerBook.lastReadChapterIndex, 4);
  assert.equal(state.selectedBookId, 'book-2');
  assert.equal(state.notice, '');
  assert.match(source, /mode=\{readerBook\.sourceProvider === "shushan" \? "shelf" : "link"\} accountKey=\{accountKey\} initialBookRef=\{readerBook\}/);
  assert.match(source, /onClick=\{\(\) => openShelfBook\(selectedBook\)\}/);
});

test('closing the reader returns to the same selected shelf book without switching to search', () => {
  const { state, context } = navigationContext();
  context.openShelfBook({ id: 'book-3', title: '测试小说' });
  context.closeShelfBook();
  assert.equal(state.readerBook, null);
  assert.equal(state.view, 'shelf');
  assert.equal(state.selectedBookId, 'book-3');
  assert.match(source, /aria-pressed=\{view === "shelf"\}[^\n]+onClick=\{closeShelfBook\}>我的书架/);
});

test('search remains an explicit separate action and pauses the existing manual timer', () => {
  const { state, context } = navigationContext({ timerRef: { current: { bookId: 'book-1' } } });
  context.openShelfBook({ id: 'book-1', title: '测试小说' });
  assert.equal(state.paused, 1);
  context.showSourceSearch();
  assert.equal(state.readerBook, null);
  assert.equal(state.view, 'source');
  assert.equal(state.paused, 2);
  assert.match(source, /onClick=\{showSourceSearch\}>搜小说/);
  assert.doesNotMatch(source, /sourceBookRef|setSourceBookRef/);
});

test('account switches hide the old reader immediately and reset the saved reader state', () => {
  const { state, context } = navigationContext();
  context.openShelfBook({ id: 'primary-book', title: '主账号小说' });
  assert.match(source, /readerBook && readerAccountKey === accountKey/);
  const effect = source.match(/useEffect\(\(\) => \{\s*setReaderBook\(null\);\s*setReaderAccountKey\(accountKey\);[^]*?\}, \[accountKey\]\)/);
  assert.ok(effect);
  context.accountKey = 'test-workbench';
  context.setReaderBook(null);
  context.setReaderAccountKey(context.accountKey);
  assert.equal(state.readerBook, null);
  assert.equal(state.readerAccountKey, 'test-workbench');
});

test('search and shelf readers have separate stable identities so mode switches do not reuse state or pending requests', () => {
  assert.match(source, /<BookSourceBrowser accountKey=\{accountKey\} onAddBook=\{addSourceBook\} onProgress=\{saveSourceProgress\} onReadTime=\{saveSourceReadingTime\} key="source-search" \/>/);
  const readerKey = source.match(/<BookSourceBrowser mode=[^\n]+key=\{(`shelf-reader-\$\{readerBook\.id\}`)\}/)?.[1];
  assert.ok(readerKey);
  const firstBookKey = vm.runInNewContext(readerKey, { readerBook: { id: 'book-1' } });
  assert.equal(firstBookKey, vm.runInNewContext(readerKey, { readerBook: { id: 'book-1' } }));
  assert.notEqual(firstBookKey, 'source-search');
  assert.notEqual(firstBookKey, vm.runInNewContext(readerKey, { readerBook: { id: 'book-2' } }));
});

test('source reading saves the last opened chapter while preserving highest progress and unrelated books', () => {
  const matching = { id: 'book-1', sourceProvider: 'shushan', sourceRef: { source: 'source-a', sing: '', book_id: '1' }, currentChapter: 12, readingSeconds: 90 };
  const other = { id: 'book-2', sourceProvider: 'shushan', sourceRef: { source: 'source-a', sing: '', book_id: '2' }, currentChapter: 3 };
  let saved;
  const context = vm.createContext({ accountKey: 'primary', accountKeyRef: { current: 'primary' }, booksRef: { current: [matching, other] }, onSave: value => { saved = value; }, addReadingSeconds: readingStats.addReadingSeconds, Date });
  const start = source.indexOf('  function saveSourceProgress(');
  const end = source.indexOf('\n  function advance(', start);
  vm.runInContext(source.slice(start, end), context);
  context.saveSourceProgress({ sourceRef: matching.sourceRef, chapterIndex: 4 });
  assert.equal(saved[0].currentChapter, 12);
  assert.equal(saved[0].lastReadChapterIndex, 4);
  assert.equal(saved[0].readingSeconds, 90);
  assert.equal(saved[0].status, '在读');
  assert.equal(saved[1], other);
  context.saveSourceProgress({ sourceRef: matching.sourceRef, chapterIndex: 15 });
  assert.equal(saved[0].currentChapter, 16);
  assert.equal(saved[0].lastReadChapterIndex, 15);
  context.saveSourceProgress({ sourceRef: matching.sourceRef, chapterIndex: 0 });
  assert.equal(saved[0].currentChapter, 16);
  assert.equal(saved[0].lastReadChapterIndex, 0);
  const prior = saved;
  context.saveSourceProgress({ sourceRef: matching.sourceRef, chapterIndex: -1 });
  assert.equal(saved, prior);
});
