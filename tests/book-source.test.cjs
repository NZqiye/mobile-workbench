const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

function load(env = {}, fetchImpl = async () => { throw new Error('unexpected fetch'); }) {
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
  assert.deepEqual(JSON.parse(JSON.stringify(result.items[0])), {
    title: '测试小说', author: '作者', cover: 'https://img.example/book.jpg', description: '简介', tags: ['玄幻'],
    source: '书源A', latestChapterTitle: '第十章', wordCount: '10000',
    ref: { source: '书源A', sing: 'source-mark', tab: 'novel', book_id: '42' },
  });
});

test('search rejects invalid paging and non-novel book types before making requests', async () => {
  let calls = 0;
  const context = load({}, async () => { calls += 1; return okJson({ code: 0, data: { list: [] } }); });
  await assert.rejects(context.handleShushanAction({ action: 'search', token: 't', deviceId: 'd', keyword: 'book', page: 1001 }), /页码无效/);
  await assert.rejects(context.handleShushanAction({ action: 'detail', token: 't', deviceId: 'd', book: { source: 's', book_id: '1', tab: 'comic' } }), /只支持小说内容/);
  assert.equal(calls, 0);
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
  assert.equal((await context.POST(signedOut)).status, 401);
  assert.equal(calls, 0);
});
