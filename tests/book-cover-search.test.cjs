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

test('cover candidates include source and edition details, omit records without covers, and dedupe ISBNs', () => {
  const results = context.normalizeCoverResults({
    items: [
      { id: 'g1', volumeInfo: { title: '刀剑神域 1', authors: ['川原礫'], publisher: '角川', publishedDate: '2009-04', industryIdentifiers: [{ type: 'ISBN_13', identifier: '9781234567890' }], imageLinks: { thumbnail: 'http://books.google.test/cover.jpg' } } },
      { id: 'g2', volumeInfo: { title: 'No cover', authors: ['Writer'] } },
    ],
  }, {
    docs: [
      { key: '/works/OL1W', title: 'Duplicate', author_name: ['Writer'], isbn: ['9781234567890'], cover_i: 123 },
      { key: '/works/OL2W', title: 'Other book', author_name: ['Writer'], isbn: ['9780987654321'], cover_i: 456, first_publish_year: 2001, publisher: ['Press'] },
      { key: '/works/OL3W', title: 'No cover', author_name: ['Writer'] },
    ],
  });

  assert.equal(results.length, 2);
  assert.equal(results[0].source, 'Google Books');
  assert.equal(results[0].coverUrl, 'https://books.google.test/cover.jpg');
  assert.equal(results[0].isbn, '9781234567890');
  assert.equal(results[1].source, 'Open Library');
  assert.equal(results[1].year, '2001');
  assert.equal(results[1].publisher, 'Press');
  assert.equal(results.some((item) => item.title === 'No cover'), false);
});

test('cover URL normalization rejects unsupported protocols', () => {
  const results = context.normalizeCoverResults({
    items: [{ id: 'g1', volumeInfo: { title: 'Bad URL', imageLinks: { thumbnail: 'javascript:alert(1)' } } }],
  }, { docs: [] });
  assert.equal(results.length, 0);
});
