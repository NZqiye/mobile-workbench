const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../app/components/book-source-browser.jsx'), 'utf8');
const sourceStyles = fs.readFileSync(path.join(__dirname, '../app/components/book-source-browser.module.css'), 'utf8');
const shelfStyles = fs.readFileSync(path.join(__dirname, '../app/components/book-shelf.module.css'), 'utf8');

function declarations(styles, selector) {
  const start = styles.indexOf(`${selector} {`);
  assert.notEqual(start, -1, selector);
  const contents = styles.slice(start + selector.length + 2, styles.indexOf('}', start));
  return Object.fromEntries(contents.split(';').filter(value => value.trim()).map(value => {
    const separator = value.indexOf(':');
    return [value.slice(0, separator).trim(), value.slice(separator + 1).trim()];
  }));
}

test('online novel search matches the shelf field, focus, icon, and clear control styles', () => {
  for (const [sourceSelector, shelfSelector] of [
    ['.searchField', '.searchBox'],
    ['.searchField:focus-within', '.searchBox:focus-within'],
    ['.searchField > svg', '.searchIcon'],
    ['.browser .searchField > input', '.shelf .searchBox > input'],
    ['.searchField input::placeholder', '.searchBox input::placeholder'],
    ['.clearSearch', '.clearSearch'],
    ['.clearSearch:focus-visible', '.clearSearch:focus-visible'],
  ]) {
    assert.deepEqual(declarations(sourceStyles, sourceSelector), declarations(shelfStyles, shelfSelector), sourceSelector);
  }
  assert.doesNotMatch(sourceStyles, /\.loginPanel, \.searchPanel,/);
});

function searchContext(requestBookSource) {
  const context = vm.createContext({
    keyword: '', activeView: 'search', searchResult: null, busy: '', error: '',
    scopedAccountKey: 'test-account',
    currentAccountRef: { current: 'test-account' },
    token: 'source-token',
    requestSequence: { current: 0 },
    requestBookSource,
  });
  for (const name of ['keyword', 'activeView', 'searchResult', 'busy', 'error', 'notice', 'selectedBook']) {
    context[`set${name[0].toUpperCase()}${name.slice(1)}`] = value => { context[name] = value; };
  }
  vm.runInContext(source.slice(source.indexOf('function searchBookKey('), source.indexOf('function itemTitle(')), context);
  vm.runInContext(source.slice(source.indexOf('  function isCurrentRequest('), source.indexOf('  async function openBook(')), context);
  return context;
}

function book(title, bookId, source = '书源A', sing = '') {
  return { title, ref: { source, sing, book_id: bookId } };
}

test('typing and clearing do not search; submit sends one trimmed keyword and starts on page one', async () => {
  const calls = [];
  const ctx = searchContext(async (...args) => { calls.push(args); return { items: [], nextPage: null }; });
  ctx.editKeyword('测试');
  ctx.editKeyword('');
  ctx.editKeyword('  测试小说  ');
  assert.equal(calls.length, 0);
  await ctx.searchBooks(ctx.keyword);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'test-account');
  assert.deepEqual({ ...calls[0][1] }, { action: 'search', token: 'source-token', keyword: '测试小说', page: 1 });
  assert.equal(ctx.searchResult.keyword, '测试小说');
  ctx.editKeyword('   ');
  await ctx.searchBooks(ctx.keyword);
  assert.equal(calls.length, 1);
  assert.match(ctx.error, /输入书名/);
  assert.equal(ctx.searchResult, null);
});

test('retry keeps the first page, finds a book on page two, deduplicates by source, signature and ID, and stops on an empty page', async () => {
  const first = book('旧书', '1');
  const target = book('目标书', '2');
  const variant = book('另一版本', '1', '书源A', '版本二');
  const another = book('另一书源', '1', '书源B');
  const pages = [];
  const ctx = searchContext(async (_, { page }) => {
    pages.push(page);
    if (pages.length === 2) throw new Error('书源线路响应较慢');
    const items = page === 1 ? [first, first] : page === 2 ? [first, target, target, variant, another] : [];
    return { items, nextPage: items.length ? page + 1 : null };
  });
  const more = () => ctx.searchBooks(ctx.searchResult.keyword, ctx.searchResult.nextPage);
  await ctx.searchBooks('书');
  await more();
  assert.match(ctx.error, /响应较慢/);
  assert.deepEqual([...ctx.searchResult.items], [first]);
  await more();
  assert.equal(ctx.error, '');
  await more();
  assert.deepEqual([...ctx.searchResult.items], [first, target, variant, another]);
  assert.equal(ctx.searchResult.nextPage, null);
  assert.deepEqual(pages, [1, 2, 2, 3]);
});

test('a late page cannot replace a new search or update a different account', async () => {
  let finishPage;
  const ctx = searchContext(async (_, { page, keyword }) => page === 2
    ? new Promise(resolve => { finishPage = resolve; })
    : { items: [book(keyword, keyword)], nextPage: 2 });
  ctx.editKeyword('旧书');
  await ctx.searchBooks(ctx.keyword);
  const oldPage = ctx.searchBooks(ctx.keyword, 2);
  ctx.editKeyword('新书');
  assert.equal(ctx.busy, '');
  assert.equal(ctx.searchResult, null);
  await ctx.searchBooks(ctx.keyword);
  finishPage({ items: [book('迟到的旧书', '3')], nextPage: 3 });
  await oldPage;
  assert.deepEqual(Array.from(ctx.searchResult.items, b => b.title), ['新书']);
  const saved = ctx.searchResult;
  const oldAccount = ctx.searchBooks(ctx.keyword, 2);
  ctx.currentAccountRef.current = '另一个账号';
  finishPage({ items: [], nextPage: null });
  await oldAccount;
  assert.equal(ctx.searchResult, saved);
});

test('exact title mode finds all namesakes ahead of related titles across pages without confusing sequels, subtitles, or authors', async () => {
  const similar = book('星海 2', '1');
  const authorOnly = { ...book('另一本小说', '2'), author: '星海' };
  const subtitle = book('星海：归航', '3');
  const firstExact = book('《星海》', '4');
  const secondExact = book('星海', '5');
  const ctx = searchContext(async (_, { keyword, page }) => {
    assert.equal(keyword, '星海');
    return page === 1 ? { items: [similar, authorOnly, subtitle], nextPage: 2 } : { items: [firstExact, similar, secondExact], nextPage: 3 };
  });
  await ctx.searchBooks('  《 星海 》  ');
  assert.deepEqual([...ctx.matchingBooks(ctx.searchResult, true)], []);
  await ctx.searchBooks(ctx.searchResult.keyword, ctx.searchResult.nextPage);
  assert.deepEqual([...ctx.matchingBooks(ctx.searchResult, true)], [firstExact, secondExact]);
  assert.deepEqual([...ctx.matchingBooks(ctx.searchResult, false)], [firstExact, secondExact, similar, authorOnly, subtitle]);
  const latin = book('ＡＢＣ　１２', '1');
  const joined = book('ABC12', '2');
  const punctuation = book('ABC-12', '3');
  assert.deepEqual([...ctx.matchingBooks({ keyword: '《abc  12》', items: [joined, punctuation, latin] }, true)], [latin]);
});

test('only a successful empty search records zero results, never timeout or a damaged response', async () => {
  const ctx = searchContext(async () => ({ items: [], nextPage: null }));
  ctx.editKeyword('三体');
  await ctx.searchBooks(ctx.keyword);
  assert.equal(ctx.searchResult.items.length, 0);
  assert.equal(ctx.searchResult.keyword, ctx.keyword);
  for (const response of [async () => { throw new Error('书源线路响应较慢'); }, async () => ({ unexpected: [] })]) {
    ctx.requestBookSource = response;
    await ctx.searchBooks(ctx.keyword);
    assert.equal(ctx.searchResult, null);
    assert.match(ctx.error, /响应较慢|格式无效/);
  }
});

function requestContext(fetchImpl) {
  const timers = [];
  const cleared = [];
  const context = vm.createContext({
    AbortController,
    API_PATH: '/api/book-source',
    deviceIdFor: () => 'test-device',
    fetch: fetchImpl,
    window: {
      setTimeout: (callback, delay) => { timers.push({ callback, delay }); return timers.length; },
      clearTimeout: value => cleared.push(value),
    },
  });
  const start = source.indexOf('async function requestBookSource(');
  const end = source.indexOf('\nfunction Icon(', start);
  vm.runInContext(source.slice(start, end), context);
  return { context, timers, cleared };
}

test('book-source requests keep account isolation and clear the bounded wait after success', async () => {
  const calls = [];
  const { context, timers, cleared } = requestContext(async (...args) => {
    calls.push(args);
    return Response.json({ data: { items: [] } });
  });
  const result = await context.requestBookSource('test-account', { action: 'search', token: 'source-token', keyword: '书名' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], '/api/book-source');
  assert.equal(calls[0][1].headers['x-workbench-account'], 'test-account');
  assert.equal(calls[0][1].credentials, 'same-origin');
  assert.equal(calls[0][1].cache, 'no-store');
  assert.equal(JSON.parse(calls[0][1].body).deviceId, 'test-device');
  assert.equal(timers[0].delay, 65000);
  assert.equal(calls[0][1].signal.aborted, false);
  assert.deepEqual(cleared, [1]);
  assert.equal(result.items.length, 0);
});

test('request errors preserve explicit source session expiry without confusing workbench authorization or access denial', async () => {
  for (const [status, code] of [[401, 'BOOK_SOURCE_SESSION_EXPIRED'], [403, 'BOOK_SOURCE_ACCESS_DENIED'], [401, undefined], [429, undefined]]) {
    const { context, cleared } = requestContext(async () => Response.json({ error: '本地错误用例', ...(code ? { code } : {}) }, { status }));
    await assert.rejects(context.requestBookSource('account', { action: 'search', token: 'source-token', keyword: '小说' }), error => {
      assert.equal(error.code, code);
      assert.equal(error.message, '本地错误用例');
      return true;
    });
    assert.deepEqual(cleared, [1]);
  }
});

test('non-JSON gateway timeouts, interrupted networks, and invalid success bodies are recoverable', async () => {
  const cases = [
    [async () => new Response('<html>Gateway Timeout</html>', { status: 504 }), /书源线路响应较慢/],
    [async () => new Response('', { status: 408 }), /书源线路响应较慢/],
    [async () => { throw new TypeError('private network diagnostic'); }, /工作台网络连接中断/],
    [async () => ({ ok: true, status: 200, json: async () => { throw new TypeError('body interrupted'); } }), /工作台网络连接中断/],
    [async () => new Response('<html>unavailable</html>', { status: 502 }), /书源暂时无法连接/],
    [async () => Response.json({ unexpected: true }), /书源返回内容无法识别/],
  ];
  for (const [fetchImpl, expected] of cases) {
    let calls = 0;
    const { context, cleared } = requestContext((...args) => { calls += 1; return fetchImpl(...args); });
    await assert.rejects(context.requestBookSource('account', { action: 'login', email: 'user@example.test', password: 'test' }), expected);
    assert.equal(calls, 1);
    assert.deepEqual(cleared, [1]);
  }
});

test('the client stops waiting after its timeout and clears the timer without resending a login', async () => {
  let calls = 0;
  const { context, timers, cleared } = requestContext(async (url, init) => {
    calls += 1;
    return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
  });
  const pending = context.requestBookSource('account', { action: 'login', email: 'user@example.test', password: 'test' });
  timers[0].callback();
  await assert.rejects(pending, /本次等待已结束/);
  assert.equal(calls, 1);
  assert.deepEqual(cleared, [1]);
});
