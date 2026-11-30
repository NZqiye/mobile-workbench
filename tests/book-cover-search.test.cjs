const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const context = vm.createContext({ URL });
const source = fs.readFileSync(path.join(__dirname, '../lib/book-cover-search.js'), 'utf8').replace(/export function/g, 'function');
vm.runInContext(source, context);

test('cover search prefers ISBN and encodes title and author queries', () => {
  const isbn = context.normalizeIsbn('978-7-5327-0000-X');
  const google = new URL(context.buildGoogleBooksUrl({ isbn, title: 'ignored', author: '' }));
  const openLibrary = new URL(context.buildOpenLibraryUrl({ isbn, title: 'ignored', author: '' }));
  assert.equal(isbn, '978753270000X');
  assert.equal(google.searchParams.get('q'), 'isbn:978753270000X');
  assert.equal(openLibrary.searchParams.get('isbn'), '978753270000X');

  const titleSearch = new URL(context.buildGoogleBooksUrl({ isbn: '', title: '刀剑神域', author: '川原礫' }));
  assert.equal(titleSearch.searchParams.get('q'), 'intitle:刀剑神域 inauthor:川原礫');
});

test('cover candidates retain different images for the same ISBN and deduplicate identical images', () => {
  const results = context.normalizeCoverResults({
    items: [
      { id: 'g1', volumeInfo: { title: '刀剑神域 1', authors: ['川原礫'], publisher: '角川', publishedDate: '2009-04', industryIdentifiers: [{ type: 'ISBN_13', identifier: '9781234567890' }], imageLinks: { thumbnail: 'http://books.google.test/cover.jpg' } } },
      { id: 'g2', volumeInfo: { title: 'No cover', authors: ['Writer'] } },
      { id: 'g3', volumeInfo: { title: 'Same image', imageLinks: { thumbnail: 'https://books.google.test/cover.jpg' } } },
    ],
  }, {
    docs: [
      { key: '/works/OL1W', title: 'Duplicate', author_name: ['Writer'], isbn: ['9781234567890'], cover_i: 123 },
      { key: '/works/OL2W', title: 'Other book', author_name: ['Writer'], isbn: ['9780987654321'], cover_i: 456, first_publish_year: 2001, publisher: ['Press'] },
      { key: '/works/OL3W', title: 'No cover', author_name: ['Writer'] },
    ],
  });

  assert.equal(results.length, 3);
  assert.equal(results[0].source, 'Google Books');
  assert.equal(results[0].coverUrl, 'https://books.google.test/cover.jpg');
  assert.equal(results[0].isbn, '9781234567890');
  assert.equal(results[1].source, 'Open Library');
  assert.equal(results[1].isbn, results[0].isbn);
  assert.notEqual(results[1].coverUrl, results[0].coverUrl);
  assert.equal(results[2].year, '2001');
  assert.equal(results[2].publisher, 'Press');
  assert.equal(results.some((item) => item.title === 'No cover'), false);
});

test('a Chinese novel only offers its own title and known author, even if a different author ranks first', () => {
  const rows = [['召唤万岁', '诸熏'], ['召唤万岁续', '霞飞双颊'], ['召唤万岁', '霞飞双颊'], ['召唤万岁', '']].map(([bName, bAuth], i) => ({ bName, bAuth, bid: i, imgUrl: `//bookcover.yuewen.com/qdbimg/349573/${i}/180` }));
  const html = `<script id="vite-plugin-ssr_pageContext" type="application/json">${JSON.stringify({ pageContext: { pageProps: { pageData: { bookInfo: { records: rows } } } } })}</script>`;
  const candidates = context.qidianCovers(html);
  const results = context.normalizeCoverResults(null, null, candidates, { title: '《召唤万岁》', author: '霞飞双颊' });
  assert.deepEqual(Array.from(results, r => [r.title, r.author, r.coverUrl]), [['召唤万岁', '霞飞双颊', 'https://bookcover.yuewen.com/qdbimg/349573/2/600']]);
  assert.equal(context.normalizeCoverResults(null, null, candidates, { title: '召唤万岁', author: '另一位作者' }).length, 0);
  assert.throws(() => context.qidianCovers('<html>不可用</html>'));
});

test('cover URL normalization rejects unsupported protocols', () => {
  const results = context.normalizeCoverResults({
    items: [{ id: 'g1', volumeInfo: { title: 'Bad URL', imageLinks: { thumbnail: 'javascript:alert(1)' } } }],
  }, { docs: [] });
  assert.equal(results.length, 0);
});
