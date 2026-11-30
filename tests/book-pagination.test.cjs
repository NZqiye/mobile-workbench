const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const context = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, '../lib/book-pagination.js'), 'utf8').replace(/export /g, ''), context);

test('column pagination counts actual measured columns without adding a page for rounded layout pixels', () => {
  assert.equal(context.readerPageCount(320, 320), 1);
  assert.equal(context.readerPageCount(1040, 320), 3);
  assert.equal(context.readerPageCount(1040.5, 320), 3);
  assert.equal(context.readerPageCount(1400, 320), 4);
  assert.equal(context.readerPageCount(0, 0), 1);
  assert.equal(context.readerPageCount(NaN, 320), 1);
});

test('restored pages stay in bounds and a previous chapter opens at its last page', () => {
  assert.equal(context.readerPageIndex(-1, 12), 11);
  assert.equal(context.readerPageIndex(99, 12), 11);
  assert.equal(context.readerPageIndex(-2, 12), 0);
  assert.equal(context.readerPageIndex(4.7, 12), 4);
  assert.equal(context.readerPageIndex(undefined, 12), 0);
  assert.equal(context.readerPageIndex(-1, 1), 0);
});

test('changing screen height or font size keeps the same approximate reading position', () => {
  assert.equal(context.resizedReaderPage(7, 10, 20), 14);
  assert.equal(context.resizedReaderPage(14, 20, 10), 7);
  assert.equal(context.resizedReaderPage(0, 10, 3), 0);
  assert.equal(context.resizedReaderPage(9, 10, 1), 0);
});

test('a swipe commits by deliberate distance or short flick velocity, while taps and cancelled distances settle back', () => {
  assert.equal(context.swipePageOffset(-85, -0.1, 320), 1);
  assert.equal(context.swipePageOffset(85, 0.1, 320), -1);
  assert.equal(context.swipePageOffset(-20, -0.8, 320), 1);
  assert.equal(context.swipePageOffset(20, 0.8, 320), -1);
  assert.equal(context.swipePageOffset(-20, -0.1, 320), 0);
  assert.equal(context.swipePageOffset(-5, -1.5, 320), 0);
  assert.equal(context.swipePageOffset(30, -0.8, 320), 1);
});
