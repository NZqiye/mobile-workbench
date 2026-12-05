export function readerBookmarkStorageKey(accountKey, bookKey) {
  return `qiye-reader-bookmarks:${JSON.stringify([String(accountKey || "default"), String(bookKey)])}`;
}

export function readerChapterKey(chapter) {
  const ref = chapter?.ref;
  const itemId = typeof ref?.item_id === "string" ? ref.item_id.trim() : "";
  const contentMd5 = typeof ref?.content_md5 === "string" ? ref.content_md5.trim() : "";
  const sourceIndex = Number.isSafeInteger(ref?.chapter_index) && ref.chapter_index >= 0 ? ref.chapter_index : null;
  return itemId || contentMd5 || sourceIndex !== null ? JSON.stringify([itemId, contentMd5, sourceIndex]) : "";
}

export function readerBookmarkExcerpt(content, textOffset) {
  return typeof content === "string" && Number.isSafeInteger(textOffset) && textOffset >= 0
    ? content.slice(textOffset, textOffset + 90).replace(/\s+/gu, " ").trim()
    : "";
}

function validIndex(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function bookmarkId(position) {
  return JSON.stringify([position.chapterKey || position.chapterIndex, validIndex(position.textOffset) ? `text:${position.textOffset}` : `page:${position.pageIndex}`]);
}

export function normalizeReaderBookmarks(value) {
  if (!Array.isArray(value)) return [];
  const bookmarks = new Map();
  for (const entry of value) {
    if (!entry || !validIndex(entry.chapterIndex) || !validIndex(entry.pageIndex) || typeof entry.title !== "string") continue;
    const bookmark = {
      chapterIndex: entry.chapterIndex,
      chapterKey: typeof entry.chapterKey === "string" ? entry.chapterKey : "",
      pageIndex: entry.pageIndex,
      ...(validIndex(entry.textOffset) ? { textOffset: entry.textOffset } : {}),
      title: entry.title,
      ...(typeof entry.excerpt === "string" && entry.excerpt.trim() ? { excerpt: entry.excerpt.trim().slice(0, 120) } : {}),
      createdAt: typeof entry.createdAt === "string" && Number.isFinite(Date.parse(entry.createdAt)) ? entry.createdAt : "",
    };
    bookmark.id = bookmarkId(bookmark);
    if (!bookmarks.has(bookmark.id)) bookmarks.set(bookmark.id, bookmark);
  }
  return [...bookmarks.values()];
}

export function bookmarkMatchesPage(bookmark, position) {
  const sameChapter = bookmark.chapterKey || position.chapterKey
    ? bookmark.chapterKey === position.chapterKey
    : bookmark.chapterIndex === position.chapterIndex;
  if (!sameChapter) return false;
  if (validIndex(bookmark.textOffset) && validIndex(position.textOffset)) {
    return validIndex(position.textEndOffset) && position.textEndOffset > position.textOffset
      ? bookmark.textOffset >= position.textOffset && bookmark.textOffset < position.textEndOffset
      : bookmark.textOffset === position.textOffset;
  }
  return bookmark.pageIndex === position.pageIndex;
}

export function toggleReaderBookmark(bookmarks, position, now = new Date()) {
  if (!validIndex(position?.chapterIndex) || !validIndex(position?.pageIndex) || typeof position.title !== "string") return bookmarks;
  if (bookmarks.some(bookmark => bookmarkMatchesPage(bookmark, position))) return bookmarks.filter(bookmark => !bookmarkMatchesPage(bookmark, position));
  const bookmark = normalizeReaderBookmarks([{ ...position, createdAt: now.toISOString() }])[0];
  return [bookmark, ...bookmarks];
}

export function resolveReaderBookmarkChapter(bookmark, chapters) {
  if (bookmark.chapterKey) return chapters.findIndex(chapter => readerChapterKey(chapter) === bookmark.chapterKey);
  return validIndex(bookmark.chapterIndex) && bookmark.chapterIndex < chapters.length ? bookmark.chapterIndex : -1;
}

export function readReaderBookmarks(storage, storageKey) {
  return normalizeReaderBookmarks(JSON.parse(storage.getItem(storageKey) || "[]"));
}

export function writeReaderBookmarks(storage, storageKey, bookmarks) {
  storage.setItem(storageKey, JSON.stringify(bookmarks));
}
