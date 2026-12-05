"use client";

import { useEffect, useState } from "react";
import { localBookBody } from "../../lib/local-ebook";
import { readerBookmarkExcerpt } from "../../lib/reader-bookmarks";
import BookReader from "./book-reader";
import ReaderCatalog, { useReaderBookmarks } from "./reader-catalog";
import styles from "./book-source-browser.module.css";

function chapterTitle(chapter, index) {
  return chapter.title || `第 ${index + 1} 章`;
}

export default function LocalBookReader({ book, accountKey, onClose, onProgress, onReadTime, onRestore }) {
  const [chapters, setChapters] = useState(null);
  const [error, setError] = useState("");
  const [catalog, setCatalog] = useState(false);
  const [chapter, setChapter] = useState(book.lastReadChapterIndex ?? Math.max(0, (book.currentChapter || 1) - 1));
  const [initialPage, setInitialPage] = useState(book.lastReadPageIndex || 0);
  const [initialOffset, setInitialOffset] = useState(undefined);
  const [readerPosition, setReaderPosition] = useState({ pageIndex: book.lastReadPageIndex || 0 });
  const bookmarkState = useReaderBookmarks(accountKey, JSON.stringify(["local", book.id]));
  useEffect(() => {
    let current = true;
    setChapters(null);
    setError("");
    setInitialOffset(undefined);
    localBookBody(accountKey, book.id, "get").then(items => {
      if (!current) return;
      if (!items?.length) { setError("这台设备还没有正文，请重新导入原文件。"); return; }
      setChapters(items);
      setChapter(index => Math.min(Math.max(0, index), items.length - 1));
    }).catch(() => { if (current) setError("无法读取本机保存的正文。"); });
    return () => { current = false; };
  }, [accountKey, book.id]);
  const progress = (index, pageIndex) => onProgress({ provider: "local", sourceRef: book.sourceRef, chapterIndex: index, ...(pageIndex >= 0 ? { pageIndex } : {}) });
  function openChapter(index, page = 0, textOffset) {
    setChapter(index);
    setInitialPage(page);
    setInitialOffset(textOffset);
    setReaderPosition({ pageIndex: Math.max(0, page), ...(Number.isSafeInteger(textOffset) ? { textOffset } : {}) });
    setCatalog(false);
    progress(index, page);
  }
  function saveReaderPage(pageIndex, textOffset, textEndOffset) {
    setReaderPosition({ pageIndex, textOffset, textEndOffset });
    progress(chapter, pageIndex);
  }
  const bookmarkPosition = { ...readerPosition, chapterIndex: chapter, title: chapters?.[chapter]?.title || "" };
  if (!chapters || catalog) return <section className={styles.browser} aria-label="本地书籍目录">
    <div className={styles.readerCatalogHeader}><button type="button" className={styles.backButton} onClick={onClose}>返回我的书架</button>{chapters && <button type="button" className={styles.backButton} onClick={() => openChapter(chapter, readerPosition.pageIndex, readerPosition.textOffset)}>继续阅读</button>}</div><h3 className={styles.localBookTitle}>{book.title}</h3>
    {error ? <div className={styles.catalogPanel}><p role="alert">{error}</p><button type="button" className={styles.searchAction} onClick={() => onRestore(book)}>导入原文件</button></div> : !chapters ? <p className={styles.catalogPanel} role="status">正在读取本地正文…</p> : <ReaderCatalog chapters={chapters} activeChapterIndex={chapter} getChapterTitle={chapterTitle} bookmarks={bookmarkState.bookmarks} bookmarkError={bookmarkState.error} onOpenChapter={(_, index) => openChapter(index)} onOpenBookmark={(bookmark, index) => openChapter(index, bookmark.pageIndex, bookmark.textOffset)} onDeleteBookmark={bookmarkState.deleteBookmark} focusOnOpen />}
  </section>;
  return <BookReader bookTitle={book.title} chapterTitle={chapters[chapter].title} chapterIndex={chapter} chapterCount={chapters.length} content={chapters[chapter].content} initialPage={initialPage} initialOffset={initialOffset} onCatalog={() => setCatalog(true)} onClose={onClose} onChapterChange={offset => openChapter(chapter + offset, offset < 0 ? -1 : 0)} onPageChange={saveReaderPage} onReadTime={seconds => onReadTime({ provider: "local", sourceRef: book.sourceRef, seconds })} bookmarkActive={bookmarkState.hasBookmark(bookmarkPosition)} onBookmark={bookmarkState.ready && chapters[chapter].content ? (pageIndex, textOffset) => bookmarkState.toggleBookmark({ ...bookmarkPosition, pageIndex, ...(Number.isSafeInteger(textOffset) ? { textOffset } : {}), excerpt: readerBookmarkExcerpt(chapters[chapter].content, textOffset) }) : undefined} />;
}
