const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const context = vm.createContext({ URL });
vm.runInContext(fs.readFileSync(path.join(__dirname, '../lib/book-shelf.js'), 'utf8').replace(/export function/g, 'function'), context);

test('book shelf only accepts HTTP and HTTPS cover and source links', () => {
  assert.equal(context.safeBookUrl('https://wenku.example/book/1'), 'https://wenku.example/book/1');
  assert.equal(context.safeBookUrl('http://wenku.example/book/1'), 'http://wenku.example/book/1');
  for (const value of ['javascript:alert(1)', 'data:text/html,alert(1)', 'file:///etc/passwd', '/book/1', 'not a URL']) {
    assert.equal(context.safeBookUrl(value), '', value);
  }
});

test('long book titles are shortened to fit narrow shelf spines', () => {
  assert.equal(context.getBookSpineTitle('刀剑神域'), '刀剑神域');
  assert.equal(context.getBookSpineTitle('关于我转生变成史莱姆这档事'), '关于我转生变成史莱…');
});

test('external search sends only the encoded title to the configured HTTPS site', () => {
  assert.equal(context.zLibrarySearchUrl('https://catalog.example/path?private=1', '召唤万岁 霞飞双颊'), 'https://catalog.example/s/' + encodeURIComponent('召唤万岁 霞飞双颊'));
  for (const site of ['javascript:alert(0)', 'http://catalog.example', 'https://user:secret@catalog.example', '']) assert.equal(context.zLibrarySearchUrl(site, '书'), '');
});

test('reading time is formatted as Chinese day, hour, and minute totals', () => {
  assert.equal(context.formatReadingTime(0), '0分钟');
  assert.equal(context.formatReadingTime(3599), '59分钟');
  assert.equal(context.formatReadingTime(7380), '2小时 3分钟');
  assert.equal(context.formatReadingTime(176400), '2天 1小时');
  assert.equal(context.formatReadingTime(-10), '0分钟');
});

test('reading time parts retain numeric values and Chinese units for display', () => {
  const parts = context.getReadingTimeParts(176400).map(({ value, unit }) => `${value}:${unit}`).join(',');
  assert.equal(parts, '2:天,1:小时');
});
