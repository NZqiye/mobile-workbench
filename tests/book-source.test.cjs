const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

function load(env = {}, fetchImpl = async () => { throw new Error('unexpected fetch'); }, globals = {}) {
  const context = vm.createContext({
    ...crypto,
    Buffer,
    TextEncoder,
    TextDecoder,
    Request,
    Response,
    URL,
    URLSearchParams,
    AbortSignal,
    fetch: fetchImpl,
    process: { env: { NODE_ENV: 'test', WORKBENCH_SESSION_SECRET: 's'.repeat(32), ...env } },
    ...globals,
  });
  for (const file of ['lib/access-auth.js', 'lib/shushan-book-source.js', 'app/api/book-source/route.js']) {
    const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
      .replace(/^import .*;\r?\n/gm, '')
      .replace(/export /g, '');
    vm.runInContext(source, context, { filename: file });
  }
  return context;
}

function okJson(payload) {
  return Response.json(payload);
}

test('novel headers use decoded token, device id, and seconds timestamp', () => {
  const context = load();
  const headers = context.buildNovelHeaders('c2VjcmV0', 'device-1', 1700000000123);
  const timestamp = '1700000000';
  assert.equal(headers['x-novel-timestamap'], timestamp);
  assert.equal(headers['x-novel-public'], crypto.createHash('md5').update(`secretdevice-1${timestamp}`).digest('hex'));
  assert.equal(headers['x-novel-token'], 'c2VjcmV0');
  assert.equal(headers['x-novel-deviceid'], 'device-1');
});

test('search normalizes books and always calls the configured HTTPS host', async () => {
  const calls = [];
  const context = load({}, async (url, init) => {
    calls.push({ url: new URL(url), init });
    return okJson({ code: 0, data: { list: [
      { source: '书源A', sing: 'source-mark', book_id: '42', title: '测试小说', author: '作者', cover: 'http://img.example/book.jpg', desc: '简介', tags: ['玄幻'], latest_chapter_title: '第十章', word_count: 10000 },
      { source: '书源A', book_id: 'missing-title' },
    ] } });
  });
  const result = await context.handleShushanAction({
    action: 'search', token: 'login-token', deviceId: 'device-1', keyword: '测试小说', page: 2,
    upstream: 'https://attacker.example',
  }, { now: 1700000000000 });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.origin, 'https://v1.vossc.com');
  assert.equal(calls[0].url.pathname, '/api/search');
  assert.equal(calls[0].url.searchParams.get('keyword'), '测试小说');
  assert.equal(calls[0].url.searchParams.get('page'), '2');
  assert.equal(calls[0].url.searchParams.get('tab'), 'novel');
  assert.equal(calls[0].init.redirect, 'error');
  assert.equal(result.items.length, 1);
  assert.equal(result.nextPage, 3);
  assert.deepEqual(JSON.parse(JSON.stringify(result.items[0])), {
    title: '测试小说', author: '作者', cover: 'https://img.example/book.jpg', description: '简介', tags: ['玄幻'],
    source: '书源A', latestChapterTitle: '第十章', wordCount: '10000',
    ref: { source: '书源A', sing: 'source-mark', tab: 'novel', book_id: '42' },
  });
});

test('a missing or invalid main cover can use the alternate image field and a protocol-relative URL', () => {
  const ctx = load();
  const book = { source: 's', book_id: '1', title: '样书', cover: 'invalid', coverImg: '//img.example/cover.jpg' };
  assert.equal(ctx.normalizeBookFields(book, {}).cover, 'https://img.example/cover.jpg');
  assert.equal(ctx.normalizeBookFields({ ...book, coverImg: 'data:text/plain,invalid' }, {}).cover, '');
});

test('search keeps books after row 50 and allows another page until an empty upstream page or the page limit', async () => {
  const rows = Array.from({ length: 56 }, (_, index) => ({ source: '书源A', book_id: String(index), title: `书${index}` }));
  const context = load({}, async url => {
    const page = Number(new URL(url).searchParams.get('page'));
    const list = page === 2 ? [{ title: '缺少书籍编号' }] : page === 3 ? [] : rows;
    return okJson({ code: 0, data: { list } });
  });
  const fetchPage = page => context.handleShushanAction({ action: 'search', token: 't', deviceId: 'd', keyword: '书', page });
  const first = await fetchPage(1);
  assert.equal(first.items.length, 56);
  assert.equal(first.items[55].title, '书55');
  assert.equal(first.nextPage, 2);
  const filtered = await fetchPage(2);
  assert.equal(filtered.items.length, 0);
  assert.equal(filtered.nextPage, 3);
  assert.equal((await fetchPage(3)).nextPage, null);
  assert.equal((await fetchPage(1000)).nextPage, null);
});

test('search rejects invalid paging and non-novel book types before making requests', async () => {
  let calls = 0;
  const context = load({}, async () => { calls += 1; return okJson({ code: 0, data: { list: [] } }); });
  await assert.rejects(context.handleShushanAction({ action: 'search', token: 't', deviceId: 'd', keyword: 'book', page: 1001 }), /页码无效/);
  await assert.rejects(context.handleShushanAction({ action: 'detail', token: 't', deviceId: 'd', book: { source: 's', book_id: '1', tab: 'comic' } }), /只支持小说内容/);
  assert.equal(calls, 0);
});

test('transport failures switch to an approved backup and remember the responsive host', async () => {
  const hosts = [];
  const context = load({}, async (url) => {
    const host = new URL(url).origin;
    hosts.push(host);
    if (host === 'https://v1.vossc.com') throw new TypeError('fetch failed');
    return okJson({ code: 0, data: { list: [] } });
  });
  const payload = { action: 'search', token: 't', deviceId: 'd', keyword: 'book' };
  await context.handleShushanAction(payload);
  await context.handleShushanAction(payload);
  assert.deepEqual(hosts, ['https://v1.vossc.com', 'https://v2.vossc.com', 'https://v2.vossc.com']);
});

test('temporary server errors use a backup but authentication and rate limits never retry', async () => {
  let calls = 0;
  const context = load({}, async () => {
    calls += 1;
    return calls === 1 ? new Response('unavailable', { status: 503 }) : okJson({ code: 0, data: { list: [] } });
  });
  await context.handleShushanAction({ action: 'search', token: 't', deviceId: 'd', keyword: 'book' });
  assert.equal(calls, 2);

  for (const status of [401, 403, 429]) {
    for (const damagedBody of [false, true]) {
      let requests = 0;
      const denied = load({}, async () => {
        requests += 1;
        const body = damagedBody ? new ReadableStream({ start(controller) { controller.error(new Error('damaged body')); } }) : '';
        return new Response(body, { status });
      });
      await assert.rejects(denied.handleShushanAction({ action: 'search', token: 't', deviceId: 'd', keyword: 'book' }), error => error.status === status);
      assert.equal(requests, 1);
    }
  }
  let logins = 0;
  const invalidLogin = load({}, async () => { logins += 1; return okJson({ code: 40102, message: 'invalid' }); });
  await assert.rejects(invalidLogin.handleShushanAction({ action: 'login', email: 'reader@example.test', password: 'invalid' }), error => error.status === 401);
  assert.equal(logins, 1);
});

test('book-source route distinguishes expired sessions, denied access, and failed login', async () => {
  const cases = [
    { action: 'search', status: 401, expectedStatus: 401, expectedCode: 'BOOK_SOURCE_SESSION_EXPIRED' },
    { action: 'search', status: 403, expectedStatus: 403, expectedCode: 'BOOK_SOURCE_ACCESS_DENIED' },
    { action: 'search', payload: { code: 401 }, expectedStatus: 401, expectedCode: 'BOOK_SOURCE_SESSION_EXPIRED' },
    { action: 'search', payload: { code: 40102 }, expectedStatus: 401, expectedCode: 'BOOK_SOURCE_SESSION_EXPIRED' },
    { action: 'login', status: 401, expectedStatus: 401, expectedCode: 'BOOK_SOURCE_LOGIN_FAILED' },
    { action: 'login', status: 403, expectedStatus: 403, expectedCode: 'BOOK_SOURCE_ACCESS_DENIED' },
    { action: 'login', payload: { code: 401 }, expectedStatus: 401, expectedCode: 'BOOK_SOURCE_LOGIN_FAILED' },
    { action: 'login', payload: { code: 40102 }, expectedStatus: 401, expectedCode: 'BOOK_SOURCE_LOGIN_FAILED' },
    { action: 'login', payload: { code: 0, data: {} }, expectedStatus: 401, expectedCode: 'BOOK_SOURCE_LOGIN_FAILED' },
  ];
  for (const item of cases) {
    let calls = 0;
    const context = load({}, async () => {
      calls += 1;
      return item.status ? new Response('', { status: item.status }) : okJson(item.payload);
    });
    const payload = item.action === 'login'
      ? { action: 'login', email: 'reader@example.test', password: 'invalid' }
      : { action: 'search', token: 't', deviceId: 'd', keyword: 'book' };
    const request = new Request('https://workbench.test/api/book-source', {
      method: 'POST', headers: { Cookie: `workbench_session=${context.createSession()}`, 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
    const response = await context.POST(request);
    const result = await response.json();
    assert.equal(response.status, item.expectedStatus);
    assert.equal(result.code, item.expectedCode);
    assert.equal(calls, 1);
  }
});

test('book-source route never exposes error codes from untrusted or uncoded errors', async () => {
  const context = load();
  const request = () => new Request('https://workbench.test/api/book-source', {
    method: 'POST', headers: { Cookie: `workbench_session=${context.createSession()}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'unsupported' }),
  });
  const invalidInput = await context.POST(request());
  assert.equal(invalidInput.status, 400);
  assert.equal(Object.hasOwn(await invalidInput.json(), 'code'), false);

  vm.runInContext("handleShushanAction = async () => { throw { status: 401, message: 'untrusted', code: 'BOOK_SOURCE_SESSION_EXPIRED' }; };", context);
  const untrusted = await context.POST(request());
  assert.equal(untrusted.status, 502);
  assert.deepEqual(await untrusted.json(), { error: '书源暂时无法连接，请稍后重试' });
});

test('response body timeouts can recover on a backup without reporting a format error', async () => {
  let calls = 0;
  const context = load({}, async () => {
    calls += 1;
    if (calls === 1) return new Response(new ReadableStream({
      start(controller) { controller.error(Object.assign(new Error('body timed out'), { name: 'TimeoutError' })); },
    }));
    return okJson({ code: 0, data: { list: [] } });
  });
  await context.handleShushanAction({ action: 'search', token: 't', deviceId: 'd', keyword: 'book' });
  assert.equal(calls, 2);
});

test('exhausted login timeouts remain 504 rather than an incorrect password error', async () => {
  const hosts = [];
  const context = load({}, async (url) => {
    hosts.push(new URL(url).origin);
    throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
  });
  await assert.rejects(context.handleShushanAction({ action: 'login', email: 'reader@example.test', password: 'password' }), error => error.status === 504 && /超时/.test(error.message));
  assert.equal(new Set(hosts).size, 5);
  assert.ok(hosts.every(host => /^https:\/\/v[1-5]\.vossc\.com$/.test(host)));
});

test('catalog and content share one deadline below the route limit', async () => {
  let clock = 1000;
  const timeouts = [];
  const calls = [];
  const context = load({}, async (url) => {
    calls.push(new URL(url).pathname);
    if (calls.length === 1) {
      clock += 48000;
      return okJson({ code: 0, data: [{ title: '免费章', item_id: '1', content_md5: 'md5', chapter_index: 0, is_pay: false, is_vip: false }] });
    }
    clock += 2000;
    throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
  }, { Date: { now: () => clock }, AbortSignal: { timeout: milliseconds => { timeouts.push(milliseconds); return AbortSignal.timeout(milliseconds); } } });
  const book = { source: 's', sing: '', book_id: '1', title: 'book' };
  await assert.rejects(context.handleShushanAction({ action: 'content', token: 't', deviceId: 'd', bookRef: book, chapterRef: { ...book, item_id: '1', content_md5: 'md5', chapter_index: 0 } }), error => error.status === 504);
  assert.deepEqual(calls, ['/api/catalog', '/api/content']);
  assert.deepEqual(timeouts, [15000, 2000]);
});

test('AES-GCM encrypted book-source responses are authenticated and decoded', () => {
  const key = Buffer.from('aB3#dE7$gH1!jK5mNp9@rS2%tU6&vW0x', 'utf8');
  const iv = Buffer.from('00112233445566778899aabb', 'hex');
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify({ list: [{ title: '加密结果' }] }), 'utf8'), cipher.final()]);
  const context = load();
  const result = context.decryptShushanResponse({
    code: 0,
    data: { alg: 'aes-256-gcm', data: encrypted.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64') },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { code: 0, data: { list: [{ title: '加密结果' }] } });
  assert.throws(() => context.decryptShushanResponse({
    alg: 'aes-256-gcm', data: encrypted.toString('base64'), iv: iv.toString('base64'), tag: Buffer.alloc(16).toString('base64'),
  }), /无法解密/);
});

test('catalog preserves paid flags and content refuses paid chapters without a request', async () => {
  const calls = [];
  const context = load({}, async (url, init) => {
    const call = { url: new URL(url), body: JSON.parse(init.body) };
    calls.push(call);
    if (call.url.pathname === '/api/catalog') return okJson({ code: 0, data: [
      { title: '免费章', item_id: '1', content_md5: 'md5-1', chapter_index: 0, is_pay: 0, is_vip: 'false' },
      { title: '付费章', item_id: '2', content_md5: 'md5-2', chapter_index: 1, is_pay: 1, is_vip: false },
      { title: '会员章', item_id: '3', content_md5: 'md5-3', chapter_index: 2, is_pay: false, is_vip: true },
      { title: '分卷', item_id: 'volume', content_md5: 'md5-volume', chapter_index: 3, is_volume: 'true', is_pay: false, is_vip: false },
      { title: '未知状态', item_id: '4', content_md5: 'md5-4', chapter_index: 4 },
    ] });
    return okJson({ code: 0, data: { title: '免费章', content: '免费章节正文' } });
  });
  const book = { source: '书源A', sing: '', book_id: '42', title: '测试小说' };
  const result = await context.handleShushanAction({ action: 'catalog', token: 't', deviceId: 'd', book });
  assert.deepEqual(JSON.parse(JSON.stringify(result.chapters.map(({ isPay, isVip, isVolume }) => [isPay, isVip, isVolume]))), [
    [false, false, false], [true, false, false], [false, true, false], [false, false, true], [null, null, false],
  ]);
  assert.equal(calls[0].body.token, '');
  assert.equal(calls[0].body.tab, 'novel');

  const free = await context.handleShushanAction({ action: 'content', token: 't', deviceId: 'd', bookRef: book, chapterRef: result.chapters[0].ref });
  assert.equal(free.content, '免费章节正文');
  assert.deepEqual(calls.map(({ url }) => url.pathname), ['/api/catalog', '/api/catalog', '/api/content']);

  const forgedFreeFlags = (chapter) => ({ ...chapter.ref, isPay: false, isVip: false, isVolume: false });
  await assert.rejects(context.handleShushanAction({ action: 'content', token: 't', deviceId: 'd', bookRef: book, chapterRef: forgedFreeFlags(result.chapters[1]) }), /付费或会员内容/);
  await assert.rejects(context.handleShushanAction({ action: 'content', token: 't', deviceId: 'd', bookRef: book, chapterRef: forgedFreeFlags(result.chapters[2]) }), /付费或会员内容/);
  await assert.rejects(context.handleShushanAction({ action: 'content', token: 't', deviceId: 'd', bookRef: book, chapterRef: forgedFreeFlags(result.chapters[3]) }), /分卷/);
  await assert.rejects(context.handleShushanAction({ action: 'content', token: 't', deviceId: 'd', bookRef: book, chapterRef: forgedFreeFlags(result.chapters[4]) }), /状态不明确/);
  await assert.rejects(context.handleShushanAction({ action: 'content', token: 't', deviceId: 'd', bookRef: book, chapterRef: forgedFreeFlags({ ref: { ...result.chapters[0].ref, item_id: 'not-in-catalog' } }) }), /目录已变化/);
  assert.equal(calls.filter(({ url }) => url.pathname === '/api/content').length, 1);
});

test('free chapters use their available source locator without requiring every optional field', async () => {
  const contentBodies = [];
  const context = load({}, async (url, init) => {
    if (new URL(url).pathname === '/api/catalog') return okJson({ code: 0, data: [
      { title: '编号章节', item_id: 17, is_pay: false, is_vip: false },
      { title: '校验章节', content_md5: 'md5-only', is_pay: false, is_vip: false },
      { title: '序号章节', chapter_index: 2, is_pay: false, is_vip: false },
      { title: '无校验章节', item_id: '18', chapter_index: '3', is_pay: false, is_vip: false },
    ] });
    contentBodies.push(JSON.parse(init.body));
    return okJson({ code: 0, data: { content: '可阅读的免费正文' } });
  });
  const book = { source: '书源A', sing: '', book_id: '42', title: '测试小说' };
  const catalog = await context.handleShushanAction({ action: 'catalog', token: 't', deviceId: 'd', book });
  for (const chapter of catalog.chapters) {
    const result = await context.handleShushanAction({ action: 'content', token: 't', deviceId: 'd', bookRef: book, chapterRef: chapter.ref });
    assert.equal(result.content, '可阅读的免费正文');
  }
  assert.equal(contentBodies.length, 4);
  assert.equal(contentBodies[0].item_id, '17');
  assert.equal(contentBodies[0].content_md5, '');
  assert.equal(Object.hasOwn(contentBodies[0], 'chapter_index'), false);
  assert.equal(contentBodies[1].item_id, '');
  assert.equal(contentBodies[1].content_md5, 'md5-only');
  assert.equal(Object.hasOwn(contentBodies[1], 'chapter_index'), false);
  assert.equal(contentBodies[2].item_id, '');
  assert.equal(contentBodies[2].content_md5, '');
  assert.equal(contentBodies[2].chapter_index, 2);
  assert.equal(contentBodies[3].chapter_index, 3);
});

test('content fills missing locator fields from the fresh catalog but rejects supplied mismatches', async () => {
  const contentBodies = [];
  const context = load({}, async (url, init) => {
    if (new URL(url).pathname === '/api/catalog') return okJson({ code: 0, data: [
      { title: '免费章', item_id: 'server-id', content_md5: 'server-md5', chapter_index: 2, is_pay: false, is_vip: false },
    ] });
    contentBodies.push(JSON.parse(init.body));
    return okJson({ code: 0, data: { content: '目录核对后的正文' } });
  });
  const book = { source: '书源A', sing: '', book_id: '42', title: '测试小说' };
  const request = chapterRef => context.handleShushanAction({ action: 'content', token: 't', deviceId: 'd', bookRef: book, chapterRef: { ...book, ...chapterRef } });
  await request({ chapter_index: 2 });
  assert.equal(contentBodies[0].item_id, 'server-id');
  assert.equal(contentBodies[0].content_md5, 'server-md5');
  assert.equal(contentBodies[0].chapter_index, 2);
  await assert.rejects(request({ chapter_index: 2, item_id: 'wrong-id' }), /目录已变化/);
  await assert.rejects(request({ chapter_index: 2, content_md5: 'wrong-md5' }), /目录已变化/);
  await assert.rejects(request({ item_id: 'server-id', chapter_index: 3 }), /目录已变化/);
  assert.equal(contentBodies.length, 1);
});

test('missing, malformed, or ambiguous chapter locators never request content', async () => {
  let catalogCalls = 0;
  let contentCalls = 0;
  const context = load({}, async (url) => {
    if (new URL(url).pathname === '/api/catalog') {
      catalogCalls += 1;
      return okJson({ code: 0, data: [
        { title: '第一章', item_id: 'duplicate', content_md5: 'duplicate-md5', chapter_index: 0, is_pay: false, is_vip: false },
        { title: '第二章', item_id: 'duplicate', content_md5: 'duplicate-md5', chapter_index: 0, is_pay: false, is_vip: false },
      ] });
    }
    contentCalls += 1;
    return okJson({ code: 0, data: { content: '不应读取' } });
  });
  const book = { source: '书源A', sing: '', book_id: '42', title: '测试小说' };
  const request = chapterRef => context.handleShushanAction({ action: 'content', token: 't', deviceId: 'd', bookRef: book, chapterRef: { ...book, ...chapterRef } });
  await assert.rejects(request({}), /章节定位信息不完整/);
  await assert.rejects(request({ item_id: 'duplicate', chapter_index: -1 }), /章节序号无效/);
  assert.equal(catalogCalls, 0);
  await assert.rejects(request({ item_id: 'duplicate' }), /目录已变化/);
  await assert.rejects(request({ content_md5: 'duplicate-md5' }), /目录已变化/);
  await assert.rejects(request({ chapter_index: 0 }), /目录已变化/);
  assert.equal(catalogCalls, 3);
  assert.equal(contentCalls, 0);
});

test('optional chapter locators never weaken paid, membership, volume, or unknown-status checks', async () => {
  let contentCalls = 0;
  const context = load({}, async (url) => {
    if (new URL(url).pathname === '/api/catalog') return okJson({ code: 0, data: [
      { title: '付费章', item_id: 'paid', is_pay: true, is_vip: false },
      { title: '会员章', content_md5: 'vip', is_pay: false, is_vip: true },
      { title: '分卷', chapter_index: 2, is_volume: true, is_pay: false, is_vip: false },
      { title: '未知状态', item_id: 'unknown' },
    ] });
    contentCalls += 1;
    return okJson({ code: 0, data: { content: '不应读取' } });
  });
  const book = { source: '书源A', sing: '', book_id: '42', title: '测试小说' };
  const request = chapterRef => context.handleShushanAction({ action: 'content', token: 't', deviceId: 'd', bookRef: book, chapterRef: { ...book, ...chapterRef, isPay: false, isVip: false, isVolume: false } });
  await assert.rejects(request({ item_id: 'paid' }), /付费或会员内容/);
  await assert.rejects(request({ content_md5: 'vip' }), /付费或会员内容/);
  await assert.rejects(request({ chapter_index: 2 }), /分卷/);
  await assert.rejects(request({ item_id: 'unknown' }), /状态不明确/);
  assert.equal(contentCalls, 0);
});

test('book-source route rejects cross-origin and unauthenticated requests', async () => {
  let calls = 0;
  const context = load({}, async () => { calls += 1; return okJson({ code: 0, data: { list: [] } }); });
  const crossOrigin = new Request('https://workbench.test/api/book-source', {
    method: 'POST', headers: { Origin: 'https://attacker.test', 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'search' }),
  });
  assert.equal((await context.POST(crossOrigin)).status, 403);

  const signedOut = new Request('https://workbench.test/api/book-source', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'search' }),
  });
  const response = await context.POST(signedOut);
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: '请先在工作台设置中登录账号' });
  assert.equal(calls, 0);
});
