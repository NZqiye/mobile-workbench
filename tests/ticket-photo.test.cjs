const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const sharp = require('sharp');

const site = 'https://workbench.test';
const sample = {
  isTicket: true, title: '《流浪地球２》', date: '2024年2月29日', time: '９：０５',
  cinema: '七夜影城（中心店）', language: '普通话', format: 'imax-3d',
  hall: '３号厅', row: '8 排', seat: '１２座', price: '￥55.00 元',
  phone: '12345678900', orderId: '123456', pickupCode: '000000',
};

function load(env = {}) {
  const context = vm.createContext({ ...crypto, Buffer, Response, URL, AbortSignal, sharp, process: { env: {
    NODE_ENV: 'production', WORKBENCH_SESSION_SECRET: 's'.repeat(32),
    CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32), CLOUDFLARE_API_TOKEN: 'test-token', ...env,
  } } });
  for (const file of ['lib/access-auth.js', 'lib/voice-access.js', 'lib/voice-server.js', 'lib/photo.js',
    'lib/photo-server.js', 'lib/ticket-photo.js', 'app/api/tickets/recognize/route.js']) {
    const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    vm.runInContext(source.replace(/^import .*;\r?\n/gm, '').replace(/export /g, ''), context);
  }
  return context;
}

function upload(context, image, origin = site) {
  const headers = { Origin: origin };
  if (context) headers.Cookie = 'workbench_session=' + context.createSession();
  const body = new FormData();
  body.append('photo', new Blob([image], { type: 'image/jpeg' }), 'ticket.jpg');
  return new Request(site + '/api/tickets/recognize', { method: 'POST', body, headers });
}

test('only screening fields survive a fenced JSON response with full-width punctuation', () => {
  const data = load().normalizeTicket('```json\n' + JSON.stringify(sample) + '\n```');
  assert.deepEqual({ ...data }, {
    title: '流浪地球2', date: '2024-02-29', time: '09:05', cinema: '七夜影城(中心店)',
    language: '普通话', format: 'IMAX 3D', hall: '3', row: '8', seat: '12', price: '55.00',
  });
});

test('named halls, zero price, lettered rows and IMAX 2D are retained', () => {
  const data = load().normalizeTicket({ ...sample, hall: '杜比厅', row: 'A排', seat: 3, price: 0, format: 'IMAX2D' });
  assert.equal(data.hall, '杜比厅');
  assert.equal(data.row, 'A');
  assert.equal(data.seat, '3');
  assert.equal(data.price, '0');
  assert.equal(data.format, 'IMAX 2D');
});

test('incomplete dates, invalid showtimes, multiple seats and personal details stay blank', () => {
  const { normalizeTicket } = load();
  for (const date of ['12月3日', '2026-02-29', '2025-04-31', '未知', null]) {
    assert.equal(normalizeTicket({ ...sample, date }).date, '');
  }
  for (const [field, value] of Object.entries({ time: '24:15', price: '-10', seat: '8,9', row: [1, 2],
    cinema: '手机号 12345678900', title: '取票码 1234', hall: '订单号 555', format: '未知格式' })) {
    assert.equal(normalizeTicket({ ...sample, [field]: value })[field], '');
  }
});

test('non-tickets, unreadable tickets and incomplete model responses require retry', () => {
  const { normalizeTicket } = load();
  assert.throws(() => normalizeTicket({ ...sample, isTicket: false }), /没有识别到电影票/);
  assert.throws(() => normalizeTicket({ isTicket: true }), /文字看不清/);
  for (const result of [undefined, {}, 'invalid JSON']) assert.throws(() => normalizeTicket(result), /结果不完整/);
});

test('ticket route checks access, configuration and decoded image before calling the model', async () => {
  const app = load();
  const missing = load({ CLOUDFLARE_API_TOKEN: '' });
  const invalid = Buffer.from('invalid');
  assert.equal((await app.POST(upload(null, invalid))).status, 401);
  assert.equal((await app.POST(upload(app, invalid, 'https://other.test'))).status, 403);
  assert.equal((await missing.POST(upload(missing, invalid))).status, 503);
  assert.equal((await app.POST(upload(app, invalid))).status, 400);
  assert.equal((await app.POST(upload(app, Buffer.alloc(2 * 1024 * 1024 + 1)))).status, 400);
});

test('ticket route sends a clean 1600px JPEG and returns structured fields only', async () => {
  const app = load();
  const original = await sharp({ create: { width: 2400, height: 1200, channels: 3, background: '#fff' } })
    .jpeg().withExif({ IFD0: { Artist: 'private-metadata' } }).toBuffer();
  let content;
  app.fetch = async (url, options) => {
    content = JSON.parse(options.body).messages[0].content;
    return Response.json({ success: true, result: { response: sample } });
  };
  const response = await app.POST(upload(app, original));
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.deepEqual(data, { ...app.normalizeTicket(sample) });
  assert.match(content[0].text, /放映日期和开场时间/);
  const photo = Buffer.from(content[1].image_url.url.split(',')[1], 'base64');
  const metadata = await sharp(photo).metadata();
  assert.equal(metadata.width, 1600);
  assert.equal(metadata.height, 800);
  assert.equal(metadata.format, 'jpeg');
  assert.equal(metadata.exif, undefined);
});

test('timeouts and upstream failures report retry information without provider details', async () => {
  const app = load();
  const image = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } }).jpeg().toBuffer();
  for (const [status, message] of [[429, /达到上限/], [500, /暂时不可用/], [0, /超时/]]) {
    app.fetch = async () => {
      if (status) return new Response('private details', { status });
      throw new DOMException('private details', 'TimeoutError');
    };
    const response = await app.POST(upload(app, image));
    assert.equal(response.status, 502);
    const { error } = await response.json();
    assert.match(error, message);
    assert.doesNotMatch(error, /private/);
  }
});
