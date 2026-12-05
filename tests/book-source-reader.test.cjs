const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../app/components/book-source-browser.jsx'), 'utf8');

function storage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key),
  };
}

function readerContext(overrides = {}) {
  let deviceCount = 0;
  const context = vm.createContext({
    URL,
    window: { localStorage: storage(), sessionStorage: storage() },
    crypto: { randomUUID: () => `device-${++deviceCount}` },
    scopedAccountKey: 'primary',
    tokenStorageKey: 'book-source-token:primary',
    emailStorageKey: 'book-source-email:primary',
    requestSequence: { current: 0 },
    currentAccountRef: { current: 'primary' },
    lastInitialBookSignature: { current: '' },
    token: 'saved-token',
    email: 'reader@example.test',
    password: '',
    keyword: '',
    searchResult: null,
    selectedBook: null,
    bookDetail: null,
    chapters: [],
    error: '',
    busy: '',
    activeView: 'search',
    chapterContent: '',
    onProgress: undefined,
    onReadTime: undefined,
    ...overrides,
  });
  for (const name of ['token', 'email', 'password', 'busy', 'error', 'notice', 'searchResult', 'selectedBook', 'bookDetail', 'chapters', 'catalogError', 'activeChapter', 'activeChapterIndex', 'chapterContent', 'readerInitialPage', 'readerInitialOffset', 'readerPosition', 'activeView']) {
    context[`set${name[0].toUpperCase()}${name.slice(1)}`] = value => { context[name] = value; };
  }
  vm.runInContext(source.slice(source.indexOf('function textValue('), source.indexOf('\nfunction Icon(')), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../lib/reader-catalog.js'), 'utf8').replace(/export function/g, 'function'), context);
  vm.runInContext(source.slice(source.indexOf('  function isCurrentRequest('), source.indexOf('\n  function openAdjacentChapter(')), context);
  return context;
}

function freeChapter(ref, title = '测试章节') {
  return { title, isPay: false, isVip: false, ref };
}

test('free chapters can be located by an item id, content digest, or nonnegative source index without requiring all three', () => {
  const context = readerContext();
  for (const ref of [{ item_id: 'chapter-1' }, { content_md5: 'digest' }, { chapter_index: 0 }]) {
    assert.equal(context.hasChapterLocator(freeChapter(ref)), true);
    assert.equal(context.canReadChapter(freeChapter(ref)), true);
  }
  for (const chapter of [freeChapter({}), freeChapter({ chapter_index: -1 }), freeChapter({ chapter_index: 1.5 }), freeChapter({ item_id: ' ' }), { ...freeChapter({ item_id: '1' }), isPay: true }, { ...freeChapter({ item_id: '1' }), isVip: true }, { ...freeChapter({ item_id: '1' }), isVolume: true }, { ref: { item_id: '1' } }]) {
    assert.equal(context.canReadChapter(chapter), false);
  }
});

test('chapter filtering retains original directory indexes and original fallback chapter names', () => {
  const context = readerContext();
  const chapters = [{ title: '第一卷' }, freeChapter({ item_id: '1' }, 'Journey Begins'), freeChapter({ item_id: '2' }, '归来'), freeChapter({ item_id: '3' }, '')];
  const matching = context.matchingReaderChapters(chapters, '  JOURNEY  ', context.chapterTitle);
  assert.equal(matching.length, 1);
  assert.equal(matching[0].chapter, chapters[1]);
  assert.equal(matching[0].index, 1);
  assert.equal(context.matchingReaderChapters(chapters, '归来', context.chapterTitle)[0].index, 2);
  assert.equal(context.matchingReaderChapters(chapters, '第 4 章', context.chapterTitle)[0].index, 3);
  assert.deepEqual(Array.from(context.matchingReaderChapters(chapters, ' ', context.chapterTitle), item => item.index), [0, 1, 2, 3]);
  assert.equal(context.matchingReaderChapters(chapters, '不存在', context.chapterTitle).length, 0);
});

test('resume honors chapter zero before maximum progress and chooses the first readable chapter only for a new book', () => {
  const context = readerContext();
  const chapters = [{ title: '未验证的第一章' }, freeChapter({ item_id: '1' }), freeChapter({ chapter_index: 500 })];
  assert.equal(context.resumeChapterIndex({ lastReadChapterIndex: 0, currentChapter: 3 }, chapters), 0);
  assert.equal(context.resumeChapterIndex({ lastReadChapterIndex: 1, currentChapter: 3 }, chapters), 1);
  assert.equal(context.resumeChapterIndex({ currentChapter: '3' }, chapters), 2);
  assert.equal(context.resumeChapterIndex({ lastReadChapterIndex: 99 }, chapters), 2);
  assert.equal(context.resumeChapterIndex({ currentChapter: 99 }, chapters), 2);
  assert.equal(context.resumeChapterIndex({}, chapters), 1);
  assert.equal(context.resumeChapterIndex({}, [{ isVolume: true }]), -1);
  assert.equal(context.resumeChapterIndex({ lastReadChapterIndex: 0 }, []), -1);
});

test('real volume headers can collapse without renumbering chapters, and search finds chapters inside a collapsed volume', () => {
  const context = readerContext();
  const chapters = [{ title: '第一卷', isVolume: true }, freeChapter({ item_id: '1' }, 'Journey'), { title: '第二卷', isVolume: true }, freeChapter({ item_id: '2' }, '归来')];
  assert.deepEqual(Array.from(context.matchingReaderChapters(chapters, '', context.chapterTitle, [0]), entry => entry.index), [0, 2, 3]);
  assert.equal(context.matchingReaderChapters(chapters, 'journey', context.chapterTitle, [0])[0].index, 1);
  assert.equal(context.resumeChapterIndex({ lastReadChapterIndex: 0 }, chapters), 1);
  assert.equal(context.resumeChapterIndex({ lastReadChapterIndex: 2 }, chapters), 3);
  assert.equal(context.resumeChapterIndex({ lastReadChapterIndex: 4 }, [...chapters, { title: '尾卷', isVolume: true }]), 3);
});

test('saved sessions persist across reopening and old temporary sessions migrate without crossing accounts', () => {
  const localStorage = storage({ 'book-source-token:other': 'other-token' });
  const sessionStorage = storage({ 'book-source-token:primary': 'old-token' });
  const context = readerContext({ window: { localStorage, sessionStorage } });
  assert.equal(context.readSourceValue('book-source-token:primary'), 'old-token');
  assert.equal(localStorage.getItem('book-source-token:primary'), 'old-token');
  assert.equal(sessionStorage.getItem('book-source-token:primary'), null);
  const reopened = readerContext({ window: { localStorage, sessionStorage: storage() } });
  assert.equal(reopened.readSourceValue('book-source-token:primary'), 'old-token');
  assert.equal(reopened.readSourceValue('book-source-token:other'), 'other-token');
  reopened.clearSourceValue('book-source-token:primary');
  assert.equal(localStorage.getItem('book-source-token:primary'), null);
  assert.equal(localStorage.getItem('book-source-token:other'), 'other-token');
});

test('device ids survive reopening, migrate from temporary storage, and stay scoped to the workbench account', () => {
  const localStorage = storage();
  const context = readerContext({ window: { localStorage, sessionStorage: storage({ 'book-source-device:primary': 'existing-device' }) } });
  assert.equal(context.deviceIdFor('primary'), 'existing-device');
  assert.equal(context.window.sessionStorage.getItem('book-source-device:primary'), null);
  assert.equal(context.deviceIdFor('test'), 'device-1');
  assert.equal(context.deviceIdFor('test'), 'device-1');
  const reopened = readerContext({ window: { localStorage, sessionStorage: storage() } });
  assert.equal(reopened.deviceIdFor('primary'), 'existing-device');
  assert.equal(reopened.deviceIdFor('test'), 'device-1');
});

test('login remembers the normalized account and session, never the password; explicit logout preserves the device and email', async () => {
  const context = readerContext({ email: '  reader@example.test  ', password: 'private-password' });
  let request;
  context.requestBookSource = async (accountKey, payload) => { request = { accountKey, payload }; return { token: 'new-token' }; };
  await context.handleLogin({ preventDefault() {} });
  assert.equal(request.accountKey, 'primary');
  assert.equal(request.payload.email, 'reader@example.test');
  assert.equal(request.payload.password, 'private-password');
  assert.equal(context.password, '');
  assert.equal(context.token, 'new-token');
  assert.equal(context.window.localStorage.getItem(context.tokenStorageKey), 'new-token');
  assert.equal(context.window.localStorage.getItem(context.emailStorageKey), 'reader@example.test');
  assert.equal(context.window.sessionStorage.values.size, 0);
  assert.equal(JSON.stringify([...context.window.localStorage.values]).includes('private-password'), false);
  context.window.sessionStorage.setItem(context.tokenStorageKey, 'legacy-token');
  const sequenceBeforeLogout = context.requestSequence.current;
  context.logout();
  assert.equal(context.window.localStorage.getItem(context.tokenStorageKey), null);
  assert.equal(context.window.sessionStorage.getItem(context.tokenStorageKey), null);
  assert.equal(context.window.localStorage.getItem(context.emailStorageKey), 'reader@example.test');
  assert.equal(context.window.localStorage.getItem('book-source-device:primary'), request.payload.deviceId);
  assert.equal(context.token, '');
  assert.equal(context.password, '');
  assert.equal(context.requestSequence.current, sequenceBeforeLogout + 1);
});

test('network and generic authorization errors keep the saved session; only explicit session expiry logs out', () => {
  const context = readerContext();
  context.saveSourceValue(context.tokenStorageKey, 'saved-token');
  for (const requestError of [new Error('网络连接中断'), Object.assign(new Error('暂时无法访问'), { code: 'HTTP_401' })]) {
    context.handleRequestError(requestError, '加载失败');
    assert.equal(context.token, 'saved-token');
    assert.equal(context.readSourceValue(context.tokenStorageKey), 'saved-token');
    assert.equal(context.error, requestError.message);
  }
  context.handleRequestError(Object.assign(new Error('书源会话已失效'), { code: 'BOOK_SOURCE_SESSION_EXPIRED' }), '加载失败');
  assert.equal(context.token, '');
  assert.equal(context.readSourceValue(context.tokenStorageKey), '');
  assert.equal(context.error, '书源会话已失效');
});

test('a pending login cannot restore credentials after switching accounts or explicitly logging out', async () => {
  for (const invalidate of [context => { context.currentAccountRef.current = 'other-account'; }, context => context.logout()]) {
    const context = readerContext({ password: 'private-password' });
    let finishLogin;
    context.requestBookSource = () => new Promise(resolve => { finishLogin = resolve; });
    const pending = context.handleLogin({ preventDefault() {} });
    const requestId = context.requestSequence.current;
    assert.equal(context.isCurrentRequest(requestId), true);
    invalidate(context);
    assert.equal(context.isCurrentRequest(requestId), false);
    finishLogin({ token: 'late-token' });
    await pending;
    assert.equal(context.window.localStorage.getItem(context.tokenStorageKey), null);
    assert.notEqual(context.token, 'late-token');
  }
});

test('shelf opening resumes with detailed book metadata and progress uses the directory index rather than the source index', async () => {
  const context = readerContext();
  const ref = { source: 'test-source', book_id: 'book-1' };
  const book = { title: '原始书名', ref, currentChapter: 5, lastReadChapterIndex: 1, lastReadPageIndex: 4 };
  const chapters = [freeChapter({ chapter_index: 100 }), freeChapter({ item_id: 'second', chapter_index: 500 })];
  const calls = [];
  let progress;
  context.onProgress = value => { progress = value; };
  context.requestBookSource = async (accountKey, payload) => {
    calls.push(payload);
    if (payload.action === 'detail') return { book: { title: '完整书名', author: '作者' } };
    if (payload.action === 'catalog') return { chapters };
    return { content: '正文内容' };
  };
  await context.openBook(book, true);
  assert.deepEqual(calls.map(call => call.action), ['detail', 'catalog', 'content']);
  assert.equal(calls[2].bookRef.title, '完整书名');
  assert.equal(calls[2].bookRef.author, '作者');
  assert.equal(calls[2].bookRef.ref, ref);
  assert.equal(calls[2].chapterRef, chapters[1].ref);
  assert.equal(context.activeChapterIndex, 1);
  assert.equal(context.readerInitialPage, 4);
  assert.equal(context.chapterContent, '正文内容');
  assert.equal(progress.chapterIndex, 1);
  assert.equal(progress.pageIndex, 4);
  assert.equal(progress.sourceRef, ref);
});

test('restricted chapters never request content and stale content cannot overwrite the active reader or save progress', async () => {
  const context = readerContext({ selectedBook: { title: '小说', ref: { source: 'test', book_id: '1' } } });
  let calls = 0;
  let finishContent;
  let progressCalls = 0;
  context.requestBookSource = () => { calls += 1; return new Promise(resolve => { finishContent = resolve; }); };
  context.onProgress = () => { progressCalls += 1; };
  await context.openChapter({ ...freeChapter({ item_id: 'paid' }), isPay: true }, 0);
  assert.equal(calls, 0);
  assert.match(context.notice, /付费/);
  const pending = context.openChapter(freeChapter({ item_id: 'free' }), 1);
  assert.equal(calls, 1);
  context.requestSequence.current += 1;
  finishContent({ content: '旧请求正文' });
  await pending;
  assert.equal(context.chapterContent, '');
  assert.equal(progressCalls, 0);
});

test('resume pages belong to the saved chapter, while a clamped chapter starts at page zero', async () => {
  for (const [savedChapter, savedPage, expectedPage] of [[0, 6, 6], [0, -1, 0], [0, 1.5, 0], [20, 6, 0]]) {
    const context = readerContext();
    const chapter = freeChapter({ item_id: 'chapter-1' });
    context.requestBookSource = async (account, payload) => payload.action === 'catalog' ? { chapters: [chapter] } : payload.action === 'detail' ? { title: '小说' } : { content: '正文' };
    await context.openBook({ title: '小说', ref: { source: 'test', book_id: '1' }, lastReadChapterIndex: savedChapter, lastReadPageIndex: savedPage }, true);
    assert.equal(context.readerInitialPage, expectedPage);
  }
});

test('page navigation crosses chapters in directory order and opens the previous chapter on its last page', () => {
  const context = readerContext({ activeChapterIndex: 1, chapters: ['first', 'second', 'third'], selectedBook: { title: '小说' } });
  vm.runInContext(source.slice(source.indexOf('  function openAdjacentChapter('), source.indexOf('\n  function showCatalog(')), context);
  const calls = [];
  context.openChapter = (...args) => calls.push(args);
  context.openAdjacentChapter(-1);
  context.openAdjacentChapter(1);
  assert.deepEqual(Array.from(calls[0]), ['first', 0, context.selectedBook, -1]);
  assert.deepEqual(Array.from(calls[1]), ['third', 2, context.selectedBook, 0]);
  context.activeChapterIndex = 0;
  context.openAdjacentChapter(-1);
  assert.equal(calls.length, 2);
});

test('adjacent navigation skips volume separators but preserves paid-chapter restrictions', async () => {
  const paid = { ...freeChapter({ item_id: 'paid' }), isPay: true };
  const chapters = [{ title: '第一卷', isVolume: true }, freeChapter({ item_id: '1' }), { title: '第二卷', isVolume: true }, paid, { title: '第三卷', isVolume: true }];
  const context = readerContext({ activeChapterIndex: 1, chapters, selectedBook: { title: '小说', ref: { source: 'test', book_id: '1' } } });
  vm.runInContext(source.slice(source.indexOf('  function openAdjacentChapter('), source.indexOf('\n  function showCatalog(')), context);
  let requests = 0;
  context.requestBookSource = async () => { requests += 1; return { content: '正文' }; };
  context.openAdjacentChapter(1);
  assert.equal(context.activeChapterIndex, 3);
  assert.match(context.notice, /付费/);
  assert.equal(requests, 0);
  context.openAdjacentChapter(1);
  assert.equal(context.activeChapterIndex, 3, 'trailing volume titles must not open as chapters');
  context.openAdjacentChapter(-1);
  assert.equal(context.activeChapterIndex, 1);
  assert.equal(requests, 1);
});

test('bookmark openings pass a text offset separately from ordinary saved-page recovery', async () => {
  const context = readerContext({ selectedBook: { title: '小说', ref: { source: 'test', book_id: '1' } } });
  context.requestBookSource = async () => ({ content: '正文' });
  await context.openChapter(freeChapter({ item_id: '1' }), 0, context.selectedBook, 4, 320);
  assert.equal(context.readerInitialPage, 4);
  assert.equal(context.readerInitialOffset, 320);
  await context.openChapter(freeChapter({ item_id: '2' }), 1, context.selectedBook, 0);
  assert.equal(context.readerInitialOffset, undefined);
});

test('page saves and elapsed-time increments remain scoped to the reading book and account', () => {
  const sourceRef = { source: 'test', book_id: '1' };
  const progress = [];
  const time = [];
  const context = readerContext({
    selectedBook: { title: '小说', ref: sourceRef }, activeChapterIndex: 3,
    activeView: 'reader', chapterContent: '正文',
    onProgress: value => progress.push(value), onReadTime: value => time.push(value),
  });
  vm.runInContext(source.slice(source.indexOf('  function openAdjacentChapter('), source.indexOf('\n  function showCatalog(')), context);
  context.saveReaderPage(0);
  context.saveReaderPage(2, 360, 540);
  context.saveReaderTime(8);
  assert.equal(progress[0].pageIndex, 0);
  assert.equal(progress[1].chapterIndex, 3);
  assert.equal(progress[1].sourceRef, sourceRef);
  assert.equal(context.readerPosition.textOffset, 360);
  assert.equal(context.readerPosition.textEndOffset, 540);
  assert.equal(time[0].seconds, 8);
  assert.equal(time[0].sourceRef, sourceRef);
  context.busy = 'content';
  context.saveReaderPage(5);
  context.busy = '';
  context.activeView = 'detail';
  context.saveReaderPage(5);
  context.activeView = 'reader';
  context.saveReaderPage(-1);
  context.currentAccountRef.current = 'other';
  context.saveReaderPage(5);
  context.saveReaderTime(20);
  assert.equal(progress.length, 2);
  assert.equal(time.length, 1);
});

test('initial shelf entry preserves resume metadata, requests auto-resume, and is not reopened for the same signature', () => {
  const context = readerContext({
    initialBookRef: { title: '书架小说', sourceRef: { source: 'test', book_id: '1' }, lastReadChapterIndex: 0 },
    initialBookSignature: 'shelf-book-signature',
    sessionAccountKey: 'primary',
    shelfMode: true,
    linkBook: null,
  });
  const calls = [];
  context.openBookRef = { current: (...args) => calls.push(args) };
  context.useEffect = callback => callback();
  const start = source.indexOf('  useEffect(() => {', source.indexOf('  openBookRef.current = openBook;'));
  const end = source.indexOf('\n  const displayBook =', start);
  vm.runInContext(source.slice(start, end), context);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0].title, '书架小说');
  assert.equal(calls[0][0].lastReadChapterIndex, 0);
  assert.equal(calls[0][0].ref, context.initialBookRef.sourceRef);
  assert.equal(calls[0][1], true);
  vm.runInContext(source.slice(start, end), context);
  assert.equal(calls.length, 1);
  assert.match(source, /\(shelfMode \|\| linkBook\) && <BackButton onClick=\{onClose\}>返回我的书架/);
  assert.match(source, /!shelfMode && !linkBook && <form className=\{styles\.searchPanel\} role="search"/);
  assert.match(source, /!shelfMode && <button[^\n]+onClick=\{addSelectedBook\}/);
});
