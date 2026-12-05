const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../lib/reader-bookmarks.js'), 'utf8').replace(/export function/g, 'function');
const context = vm.createContext({ Date });
vm.runInContext(source, context);
const { readerBookmarkStorageKey, readerChapterKey, readerBookmarkExcerpt, normalizeReaderBookmarks, bookmarkMatchesPage, toggleReaderBookmark, resolveReaderBookmarkChapter, readReaderBookmarks, writeReaderBookmarks } = context;
const plain = value => JSON.parse(JSON.stringify(value));
const position = { chapterIndex: 2, chapterKey: '["chapter-3","",null]', pageIndex: 4, textOffset: 800, textEndOffset: 1000, title: 'Chapter 3' };

test('bookmarks are isolated by both account and book without ambiguous separators', () => {
  const keys = [['a', 'b:c'], ['a:b', 'c'], ['a', 'b'], ['other', 'b']].map(([account, book]) => readerBookmarkStorageKey(account, book));
  assert.equal(new Set(keys).size, 4);
  assert.equal(readerBookmarkStorageKey('', 'book'), readerBookmarkStorageKey('default', 'book'));
});

test('adding and removing a bookmark retains an exact chapter, page and text offset', () => {
  const now = new Date('2026-12-05T10:00:00Z');
  const added = toggleReaderBookmark([], position, now);
  assert.equal(added.length, 1);
  assert.deepEqual(plain(added[0]), { chapterIndex: 2, chapterKey: position.chapterKey, pageIndex: 4, textOffset: 800, title: 'Chapter 3', createdAt: now.toISOString(), id: JSON.stringify([position.chapterKey, 'text:800']) });
  assert.equal(toggleReaderBookmark(added, position).length, 0);
  assert.equal(added.length, 1);
});

test('font and viewport changes match a saved offset within its newly paginated page', () => {
  const bookmark = toggleReaderBookmark([], position)[0];
  const resized = { ...position, pageIndex: 7, textOffset: 740, textEndOffset: 900 };
  assert.equal(bookmarkMatchesPage(bookmark, resized), true);
  assert.equal(bookmarkMatchesPage(bookmark, { ...resized, textEndOffset: 800 }), false);
  assert.equal(toggleReaderBookmark([bookmark], resized).length, 0);
  assert.equal(bookmarkMatchesPage(bookmark, { ...resized, chapterKey: 'another' }), false);
});

test('several bookmarks in one chapter remain distinct while the same page toggles', () => {
  const first = toggleReaderBookmark([], position);
  const second = toggleReaderBookmark(first, { ...position, pageIndex: 5, textOffset: 1000, textEndOffset: 1200 });
  assert.equal(second.length, 2);
  assert.equal(toggleReaderBookmark(second, position).length, 1);
  assert.equal(toggleReaderBookmark(second, { ...position, chapterIndex: 3, chapterKey: 'next' }).length, 3);
});

test('stable chapter locators survive catalog reordering and never jump to a different missing chapter', () => {
  const chapters = [{ ref: { item_id: 'chapter-3' } }, { ref: { item_id: 'chapter-1' } }];
  assert.equal(resolveReaderBookmarkChapter(position, chapters), 0);
  assert.equal(resolveReaderBookmarkChapter({ ...position, chapterKey: '["missing","",null]' }, chapters), -1);
  assert.equal(readerChapterKey({ ref: { content_md5: 'body-hash', chapter_index: 10 } }), '["","body-hash",10]');
  assert.equal(readerChapterKey({ ref: { chapter_index: 0 } }), '["","",0]');
});

test('duplicate item ids retain all available source locators and never match or remove another chapter bookmark', () => {
  const chapters = [{ ref: { item_id: 'same', content_md5: 'first-body', chapter_index: 500 } }, { ref: { item_id: 'same', content_md5: 'second-body', chapter_index: 750 } }];
  const first = { ...position, chapterIndex: 0, chapterKey: readerChapterKey(chapters[0]) };
  const second = { ...position, chapterIndex: 1, chapterKey: readerChapterKey(chapters[1]) };
  assert.notEqual(first.chapterKey, second.chapterKey);
  const bookmark = toggleReaderBookmark([], second)[0];
  assert.equal(resolveReaderBookmarkChapter(bookmark, chapters), 1);
  assert.equal(resolveReaderBookmarkChapter(bookmark, chapters.slice().reverse()), 0);
  assert.equal(bookmarkMatchesPage(bookmark, first), false);
  const both = toggleReaderBookmark([bookmark], first);
  assert.equal(both.length, 2);
  assert.equal(both[1].id, bookmark.id);
  assert.equal(toggleReaderBookmark(both, first)[0].id, bookmark.id);
  assert.notEqual(readerChapterKey({ ref: { item_id: 'same', chapter_index: 0 } }), readerChapterKey({ ref: { item_id: 'same', chapter_index: 1 } }));
});

test('local and legacy page-only bookmarks keep their chapter and exact page', () => {
  const legacyPosition = { chapterIndex: 1, pageIndex: 6, title: 'Local chapter' };
  const bookmark = toggleReaderBookmark([], legacyPosition)[0];
  assert.equal(resolveReaderBookmarkChapter(bookmark, [{}, {}]), 1);
  assert.equal(resolveReaderBookmarkChapter(bookmark, [{}]), -1);
  assert.equal(bookmarkMatchesPage(bookmark, { ...legacyPosition, textOffset: 1200 }), true);
  assert.equal(bookmarkMatchesPage(bookmark, { ...legacyPosition, pageIndex: 5 }), false);
});

test('bookmark excerpts come from the actual saved text position and survive storage normalization', () => {
  const excerpt = readerBookmarkExcerpt('Previous page\nSaved paragraph\n  next line', 14);
  assert.equal(excerpt, 'Saved paragraph next line');
  const bookmark = toggleReaderBookmark([], { ...position, excerpt })[0];
  assert.equal(normalizeReaderBookmarks([bookmark])[0].excerpt, excerpt);
  assert.equal(readerBookmarkExcerpt('text', undefined), '');
  assert.equal(readerBookmarkExcerpt('text', -1), '');
});

test('invalid saved positions are rejected and repeated positions do not accumulate', () => {
  const bookmark = toggleReaderBookmark([], position)[0];
  const parsed = normalizeReaderBookmarks([null, {}, { ...bookmark, pageIndex: -1 }, { ...bookmark, chapterIndex: 1.5 }, bookmark, { ...bookmark, id: 'forged', title: 'duplicate' }]);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].id, bookmark.id);
  assert.equal(toggleReaderBookmark(parsed, { ...position, pageIndex: -1 }), parsed);
  assert.equal(normalizeReaderBookmarks({ items: [bookmark] }).length, 0);
});

test('storage roundtrips preserve positions and propagate failures for visible feedback', () => {
  const data = new Map();
  const storage = { getItem: key => data.get(key) || null, setItem: (key, value) => data.set(key, value) };
  const key = readerBookmarkStorageKey('reader', 'book');
  assert.deepEqual(plain(readReaderBookmarks(storage, key)), []);
  const bookmarks = toggleReaderBookmark([], position);
  writeReaderBookmarks(storage, key, bookmarks);
  assert.deepEqual(plain(readReaderBookmarks(storage, key)), plain(bookmarks));
  writeReaderBookmarks(storage, key, []);
  assert.deepEqual(plain(readReaderBookmarks(storage, key)), []);
  assert.throws(() => writeReaderBookmarks({ setItem() { throw new Error('quota'); } }, key, bookmarks), /quota/);
  assert.throws(() => readReaderBookmarks({ getItem() { return 'broken'; } }, key), error => error.name === 'SyntaxError');
});
