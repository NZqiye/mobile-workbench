"use client";

import { useEffect, useState } from "react";
import { localBookBody } from "../../lib/local-ebook";
import BookReader from "./book-reader";
import styles from "./book-source-browser.module.css";

export default function LocalBookReader({ book, accountKey, onClose, onProgress, onReadTime, onRestore }) {
  const [chapters, setChapters] = useState(null);
  const [error, setError] = useState("");
  const [catalog, setCatalog] = useState(false);
  const [chapter, setChapter] = useState(book.lastReadChapterIndex ?? Math.max(0, (book.currentChapter || 1) - 1));
  const [initialPage, setInitialPage] = useState(book.lastReadPageIndex || 0);
  useEffect(() => {
    let current = true;
    localBookBody(accountKey, book.id, "get").then(items => {
      if (!current) return;
      if (!items?.length) { setError("这台设备还没有正文，请重新导入原文件。"); return; }
      setChapters(items);
      setChapter(index => Math.min(Math.max(0, index), items.length - 1));
    }).catch(() => { if (current) setError("无法读取本机保存的正文。"); });
    return () => { current = false; };
  }, [accountKey, book.id]);
  const progress = (index, pageIndex) => onProgress({ provider: "local", sourceRef: book.sourceRef, chapterIndex: index, ...(pageIndex >= 0 ? { pageIndex } : {}) });
  function openChapter(index, page) {
    setChapter(index);
    setInitialPage(page);
    setCatalog(false);
    progress(index, page);
  }
  if (!chapters || catalog) return <section className={styles.catalogPanel} aria-label="本地书籍目录">
    <button type="button" className={styles.backButton} onClick={onClose}>返回我的书架</button><h3>{book.title}</h3>
    {error ? <><p role="alert">{error}</p><button type="button" className={styles.searchAction} onClick={() => onRestore(book)}>导入原文件</button></> : !chapters ? <p role="status">正在读取本地正文…</p> : <ol className={styles.chapterList}>{chapters.map((entry, index) => <li key={index}><button type="button" className={styles.chapterButton} onClick={() => openChapter(index, 0)}>{entry.title}</button></li>)}</ol>}
  </section>;
  return <BookReader bookTitle={book.title} chapterTitle={chapters[chapter].title} chapterIndex={chapter} chapterCount={chapters.length} content={chapters[chapter].content} initialPage={initialPage} onCatalog={() => setCatalog(true)} onClose={onClose} onChapterChange={offset => openChapter(chapter + offset, offset < 0 ? -1 : 0)} onPageChange={page => progress(chapter, page)} onReadTime={seconds => onReadTime({ provider: "local", sourceRef: book.sourceRef, seconds })} />;
}
