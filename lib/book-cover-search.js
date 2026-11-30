function normalizeCoverUrl(value) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    url.protocol = 'https:';
    return url.href;
  } catch {
    return '';
  }
}

export function normalizeIsbn(value) {
  return String(value || '').replace(/[^0-9x]/gi, '').toUpperCase();
}

export function buildGoogleBooksUrl({ isbn, title, author }) {
  const url = new URL('https://www.googleapis.com/books/v1/volumes');
  const query = isbn
    ? `isbn:${isbn}`
    : [`intitle:${title}`, author ? `inauthor:${author}` : ''].filter(Boolean).join(' ');
  url.searchParams.set('q', query);
  url.searchParams.set('maxResults', '8');
  url.searchParams.set('printType', 'books');
  return url.href;
}

export function buildOpenLibraryUrl({ isbn, title, author }) {
  const url = new URL('https://openlibrary.org/search.json');
  if (isbn) {
    url.searchParams.set('isbn', isbn);
  } else {
    url.searchParams.set('title', title);
    if (author) url.searchParams.set('author', author);
  }
  url.searchParams.set('limit', '8');
  url.searchParams.set('fields', 'key,title,author_name,publisher,first_publish_year,isbn,cover_i');
  return url.href;
}

function preferredIsbn(identifiers = []) {
  const valid = (Array.isArray(identifiers) ? identifiers : [])
    .filter((item) => item?.type && item?.identifier)
    .map((item) => ({ type: item.type.toUpperCase(), identifier: normalizeIsbn(item.identifier) }))
    .filter((item) => item.identifier);
  return valid.find((item) => item.type.includes('ISBN_13'))?.identifier
    || valid.find((item) => item.type.includes('ISBN_10'))?.identifier
    || '';
}

function mapGoogleBooks(data) {
  return (Array.isArray(data?.items) ? data.items : []).map((item) => {
    const details = item?.volumeInfo || {};
    const coverUrl = normalizeCoverUrl(details.imageLinks?.thumbnail || details.imageLinks?.smallThumbnail);
    if (!details.title || !coverUrl) return null;
    return {
      id: `google:${item.id || coverUrl}`,
      source: 'Google Books',
      title: details.title,
      author: Array.isArray(details.authors) ? details.authors.join('、') : '',
      publisher: details.publisher || '',
      year: String(details.publishedDate || '').slice(0, 4),
      isbn: preferredIsbn(details.industryIdentifiers),
      coverUrl,
    };
  }).filter(Boolean);
}

function mapOpenLibrary(data) {
  return (Array.isArray(data?.docs) ? data.docs : []).map((item) => {
    const isbn = Array.isArray(item.isbn)
      ? item.isbn.map(normalizeIsbn).find((value) => value.startsWith('978')) || item.isbn.map(normalizeIsbn).find(Boolean) || ''
      : '';
    const coverId = /^\d+$/.test(String(item.cover_i || '')) ? item.cover_i : '';
    const coverUrl = normalizeCoverUrl(coverId
      ? `https://covers.openlibrary.org/b/id/${coverId}-L.jpg?default=false`
      : isbn ? `https://covers.openlibrary.org/b/isbn/${isbn}-L.jpg?default=false` : '');
    if (!item.title || !coverUrl) return null;
    return {
      id: `openlibrary:${item.key || isbn || coverUrl}`,
      source: 'Open Library',
      title: item.title,
      author: Array.isArray(item.author_name) ? item.author_name.join('、') : '',
      publisher: Array.isArray(item.publisher) ? item.publisher[0] || '' : '',
      year: item.first_publish_year ? String(item.first_publish_year) : '',
      isbn,
      coverUrl,
    };
  }).filter(Boolean);
}

export function qidianCovers(html) {
  const json = html.match(/<script\b[^>]*\bid="vite-plugin-ssr_pageContext"[^>]*>([\s\S]*?)<\/script>/)?.[1];
  const records = json && JSON.parse(json)?.pageContext?.pageProps?.pageData?.bookInfo?.records;
  if (!Array.isArray(records)) throw new Error('起点目录暂不可用');
  return records.flatMap(({ bid, bName, bAuth, imgUrl }) => {
    const coverUrl = normalizeCoverUrl(imgUrl?.startsWith('//') ? `https:${imgUrl}` : imgUrl);
    if (!bName || !/^https:\/\/bookcover\.yuewen\.com\/qdbimg\//.test(coverUrl)) return [];
    return [{ id: `qidian:${bid}`, title: bName, author: bAuth || '', source: '起点中文网', coverUrl: coverUrl.replace(/\/180$/, '/600') }];
  });
}

function matchText(value) {
  return String(value || '').normalize('NFKC').trim().replace(/^《(.*)》$/u, '$1').replace(/\s+/gu, ' ').toLowerCase();
}

export function normalizeCoverResults(googleBooks, openLibrary, qidian = [], query = {}) {
  const results = [...qidian, ...mapGoogleBooks(googleBooks), ...mapOpenLibrary(openLibrary)];
  const title = matchText(query.title);
  const author = matchText(query.author);
  const seen = new Set();
  return results.filter((item) => {
    if (!query.isbn && title && matchText(item.title) !== title) return false;
    if (!query.isbn && author && matchText(item.author) !== author && !item.author.split('、').some(name => matchText(name) === author)) return false;
    const key = item.coverUrl;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
