"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import NovelStudio from "./novel-studio";
import BookSourceBrowser from "./book-source-browser";
import ArchiveBookRail from "./archive-book-rail";
import BookCoverPicker from "./book-cover-picker";
import LocalBookReader from "./local-book-reader";
import { localBookBody, parseLocalBook } from "../../lib/local-ebook";
import { formatReadingTime, getReadingTimeParts, safeBookUrl } from "../../lib/book-shelf";
import { addReadingSeconds, periodReadingSeconds } from "../../lib/book-reading-stats";
import styles from "./book-shelf.module.css";

const statuses = ["想读", "在读", "已读", "搁置"];
const categories = ["玄幻", "仙侠", "都市", "武侠", "科幻", "悬疑", "其他"];
const filters = ["全部", ...statuses];

function emptyDraft() {
  return { title: "", author: "", isbn: "", category: "", status: "想读", currentChapter: "", totalChapters: "", coverUrl: "", coverSource: "", sourceUrl: "" };
}

function formatElapsedClock(seconds) {
  const safeSeconds = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor(safeSeconds % 3600 / 60).toString().padStart(2, "0");
  const remainder = (safeSeconds % 60).toString().padStart(2, "0");
  return hours ? `${hours}:${minutes}:${remainder}` : `${minutes}:${remainder}`;
}

function ReadingTime({ seconds, className }) {
  return <strong className={className} aria-label={formatReadingTime(seconds)}>
    {getReadingTimeParts(seconds).map(({ value, unit }) => <span className={styles.timePart} key={unit}><b>{value}</b><small>{unit}</small></span>)}
  </strong>;
}

function BookForm({ value, onChange, onSubmit, onCancel, submitLabel }) {
  const update = (field) => (event) => onChange((current) => ({ ...current, [field]: event.target.value }));
  const [showOptionalFields, setShowOptionalFields] = useState(Boolean(value.id));
  return (
    <form className={styles.form} onSubmit={onSubmit}>
      <BookCoverPicker book={value} onSelect={candidate => onChange(current => ({ ...current, coverUrl: candidate.coverUrl, coverSource: candidate.source, isbn: current.isbn || candidate.isbn || "", author: current.author.trim() || candidate.author || "" }))}>
        <label className={styles.titleField}>书名<input value={value.title} onChange={update("title")} autoFocus required maxLength={120} placeholder="输入小说名称" /></label>
      </BookCoverPicker>
      <details className={styles.optionalFields} open={showOptionalFields} onToggle={(event) => setShowOptionalFields(event.currentTarget.open)}>
        <summary className={styles.optionalSummary}><strong>补充信息（选填）</strong><span>作者、分类、进度、ISBN 和链接</span></summary>
        <div className={styles.optionalGrid}>
          <label>作者<input value={value.author} onChange={update("author")} maxLength={80} placeholder="作者" /></label>
          <label>分类<select value={value.category} onChange={update("category")}><option value="">未分类</option>{categories.map((category) => <option key={category}>{category}</option>)}</select></label>
          <label>阅读状态<select value={value.status} onChange={update("status")}>{statuses.map((status) => <option key={status}>{status}</option>)}</select></label>
          <label>当前章节<input type="number" min="0" step="1" inputMode="numeric" value={value.currentChapter} onChange={update("currentChapter")} placeholder="0" /></label>
          <label>总章节<input type="number" min="0" step="1" inputMode="numeric" value={value.totalChapters} onChange={update("totalChapters")} placeholder="未知" /></label>
          <label>ISBN<input type="text" inputMode="text" autoComplete="off" value={value.isbn || ""} onChange={update("isbn")} maxLength={24} placeholder="书籍标准编号，可不填" /></label>
          <label className={`${styles.wideField} ${styles.coverUrlField}`}>封面图片链接<div className={styles.coverUrlRow}><input type="url" value={value.coverUrl} onChange={update("coverUrl")} placeholder="可粘贴图片链接" /></div></label>
          <label className={styles.wideField}>原文链接<input type="url" value={value.sourceUrl} onChange={update("sourceUrl")} placeholder="选填，保存书籍页面地址" /></label>
        </div>
      </details>
      <div className={styles.formActions}>
        <button type="button" className={styles.cancelButton} onClick={onCancel}>取消</button>
        <button type="submit" className={styles.primaryButton}>{submitLabel}</button>
      </div>
    </form>
  );
}

export default function BookShelf({ items = [], onSave, onDelete, accountKey, novelDocuments = [], onSaveNovel, novelSyncStatus }) {
  const [view, setView] = useState("shelf");
  const [showAddOptions, setShowAddOptions] = useState(false);
  const [deleteCandidate, setDeleteCandidate] = useState(null);
  const [notice, setNotice] = useState("");
  const [filter, setFilter] = useState("全部");
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState(null);
  const [selectedBookId, setSelectedBookId] = useState(null);
  const [readerBook, setReaderBook] = useState(null);
  const [readerAccountKey, setReaderAccountKey] = useState(accountKey);
  const [activeBookId, setActiveBookId] = useState(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [importing, setImporting] = useState(false);
  const fileInputRef = useRef(null);
  const fileChoiceRef = useRef(null);
  const bookRailRef = useRef(null);
  const revealBookRef = useRef(null);
  const booksRef = useRef([]);
  const accountKeyRef = useRef(accountKey);
  const timerRef = useRef(null);
  const pauseReadingRef = useRef(() => {});
  const books = useMemo(() => items.filter((item) => item && typeof item === "object" && typeof item.title === "string"), [items]);
  booksRef.current = books;
  accountKeyRef.current = accountKey;
  const counts = useMemo(() => Object.fromEntries(statuses.map((status) => [status, books.filter((book) => book.status === status).length])), [books]);
  const visibleBooks = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return books.filter((book) => {
      const matchesFilter = filter === "全部" || book.status === filter;
      const matchesQuery = !needle || `${book.title} ${book.author || ""} ${book.category || ""}`.toLocaleLowerCase().includes(needle);
      return matchesFilter && matchesQuery;
    }).sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
  }, [books, filter, query]);

  const selectedBook = visibleBooks.find((book) => book.id === selectedBookId) || visibleBooks[0] || null;
  const readingSeconds = books.reduce((sum, book) => sum + Math.max(0, Math.floor(Number(book.readingSeconds) || 0)), 0);
  const totalReadingSeconds = readingSeconds + (activeBookId ? elapsedSeconds : 0);
  const statisticsAt = new Date();
  const readingPeriods = periodReadingSeconds(activeBookId ? books.map((book) => book.id === activeBookId ? addReadingSeconds(book, elapsedSeconds, statisticsAt) : book) : books, statisticsAt);

  useEffect(() => {
    setReaderBook(null);
    setReaderAccountKey(accountKey);
    setShowAddOptions(false);
    setDeleteCandidate(null);
    setImporting(false);
    setNotice("");
    return () => { fileChoiceRef.current = null; };
  }, [accountKey]);

  useEffect(() => {
    const clearOldCredentials = () => {
      for (const owner of ["personal-workbench", "test-workbench"]) window.QiyeNative?.bookCredentials?.("delete", owner).catch(() => {});
    };
    for (const owner of ["personal-workbench", "test-workbench"]) {
      for (const prefix of ["zlibrary-email:", "book-external-site:"]) localStorage.removeItem(prefix + owner);
    }
    clearOldCredentials();
    window.addEventListener("qiye-native-ready", clearOldCredentials);
    fetch("/api/zlibrary", { method: "POST", credentials: "same-origin" }).catch(() => {});
    return () => window.removeEventListener("qiye-native-ready", clearOldCredentials);
  }, []);

  function centerBook(id) {
    const rail = bookRailRef.current;
    const target = Array.from(rail?.children || []).find((element) => element.dataset.bookId === String(id));
    if (!rail || !target) return;
    const targetBounds = target.getBoundingClientRect();
    const railBounds = rail.getBoundingClientRect();
    const left = rail.scrollLeft + targetBounds.left - railBounds.left + targetBounds.width / 2 - rail.clientWidth / 2;
    rail.scrollTo({ left, behavior: "instant" });
  }

  useLayoutEffect(() => {
    const id = revealBookRef.current;
    if (!id || readerBook || view !== "shelf" || !visibleBooks.some(book => book.id === id)) return;
    revealBookRef.current = null;
    centerBook(id);
  }, [visibleBooks, view, readerBook]);

  function revealBook(id) {
    revealBookRef.current = id;
    setDraft(null);
    setQuery("");
    setFilter("全部");
    setSelectedBookId(id);
    closeShelfBook();
  }

  useEffect(() => {
    if (visibleBooks.some((book) => book.id === selectedBookId)) return;
    const nextBook = visibleBooks[0] || null;
    if (timerRef.current && (!nextBook || timerRef.current.bookId !== nextBook.id)) pauseReadingRef.current();
    setSelectedBookId(nextBook?.id || null);
    if (nextBook) requestAnimationFrame(() => centerBook(nextBook.id));
  }, [visibleBooks, selectedBookId]);

  useEffect(() => {
    if (!activeBookId) return undefined;
    const updateElapsed = () => {
      const session = timerRef.current;
      if (session?.bookId === activeBookId) setElapsedSeconds(Math.floor((Date.now() - session.startedAt) / 1000));
    };
    updateElapsed();
    const interval = window.setInterval(updateElapsed, 1000);
    return () => window.clearInterval(interval);
  }, [activeBookId]);

  useEffect(() => {
    const pauseWhenHidden = () => {
      if (document.visibilityState === "hidden") pauseReadingRef.current();
    };
    const pauseOnPageHide = () => pauseReadingRef.current();
    document.addEventListener("visibilitychange", pauseWhenHidden);
    window.addEventListener("pagehide", pauseOnPageHide);
    return () => {
      document.removeEventListener("visibilitychange", pauseWhenHidden);
      window.removeEventListener("pagehide", pauseOnPageHide);
      pauseReadingRef.current();
    };
  }, []);

  function startEditing(book) {
    if (timerRef.current) pauseReading();
    setDraft({ ...emptyDraft(), ...book, currentChapter: String(book.currentChapter ?? ""), totalChapters: String(book.totalChapters ?? "") });
  }

  function saveBook(event) {
    event.preventDefault();
    const title = draft.title.trim();
    if (!title) return;
    const totalChapters = Math.max(0, Math.floor(Number(draft.totalChapters) || 0));
    const currentChapter = Math.max(0, Math.floor(Number(draft.currentChapter) || 0));
    const book = {
      ...draft,
      id: draft.id || crypto.randomUUID(),
      title,
      author: draft.author.trim(),
      isbn: String(draft.isbn || "").trim(),
      currentChapter: totalChapters ? Math.min(currentChapter, totalChapters) : currentChapter,
      totalChapters,
      readingSeconds: Math.max(0, Math.floor(Number(draft.readingSeconds) || 0)),
      coverUrl: safeBookUrl(draft.coverUrl.trim()),
      coverSource: String(draft.coverSource || ""),
      sourceUrl: safeBookUrl(draft.sourceUrl.trim()),
      updatedAt: Date.now(),
    };
    const nextBooks = draft.id ? books.map((item) => item.id === book.id ? book : item) : [book, ...books];
    booksRef.current = nextBooks;
    onSave(nextBooks);
    setDraft(null);
  }

  function addSourceBook(bookRef, targetId) {
    if (accountKeyRef.current !== accountKey) return "账号已切换，请重新选书。";
    const title = String(bookRef?.title || "").trim();
    const sourceRef = bookRef?.sourceRef;
    if (!title || !sourceRef?.source || !sourceRef.book_id) return "该版本缺少书源信息，请换一个版本。";
    const current = booksRef.current;
    const target = targetId ? current.find((book) => book.id === targetId) : null;
    if (targetId && (!target || target.sourceProvider || target.title !== readerBook?.title || target.author !== readerBook?.author)) return "原书记录已更改，请返回书架重新选择。";
    const existingBook = current.find((book) => book.sourceProvider === "shushan" && book.sourceRef?.source === sourceRef.source && (book.sourceRef.sing || "") === (sourceRef.sing || "") && book.sourceRef.book_id === sourceRef.book_id);
    if (target && existingBook) return "这个版本已收在另一本书架记录中。";
    const category = String(bookRef.category || "").trim();
    const book = existingBook || {
      id: target?.id || crypto.randomUUID(),
      title,
      isbn: "",
      category: categories.includes(category) ? category : category ? "其他" : "",
      status: "想读",
      currentChapter: 0,
      readingSeconds: 0,
      sourceUrl: "",
      ...target,
      author: target?.author || String(bookRef.author || "").trim(),
      totalChapters: bookRef.totalChapters,
      coverUrl: (bookRef.coverSource && safeBookUrl(bookRef.coverUrl)) || safeBookUrl(target?.coverUrl) || safeBookUrl(bookRef.coverUrl),
      coverSource: bookRef.coverSource || (safeBookUrl(target?.coverUrl) ? target.coverSource : "书源"),
      sourceProvider: "shushan",
      sourceRef,
      intro: String(bookRef.intro || "").slice(0, 2000),
      updatedAt: Date.now(),
    };
    if (!existingBook) {
      const nextBooks = target ? current.map((item) => item.id === target.id ? book : item) : [book, ...current];
      booksRef.current = nextBooks;
      onSave(nextBooks);
    }
    revealBook(book.id);
    setNotice(target ? `《${title}》已关联正文。` : existingBook ? `《${title}》已经在书架中。` : `《${title}》已加入书架，可以开始阅读。`);
  }

  function saveShelfCover(id, candidate) {
    if (accountKeyRef.current !== accountKey || !booksRef.current.some(book => book.id === id)) return;
    const next = booksRef.current.map(book => book.id === id ? { ...book, coverUrl: candidate.coverUrl, coverSource: candidate.source, updatedAt: Date.now() } : book);
    if (view === "shelf" && !readerBook) revealBookRef.current = id;
    booksRef.current = next;
    onSave(next);
  }

  function saveSourceProgress({ provider = "shushan", sourceRef, chapterIndex, pageIndex }) {
    if (accountKeyRef.current !== accountKey || !sourceRef || !Number.isSafeInteger(chapterIndex) || chapterIndex < 0) return;
    const nextBooks = booksRef.current.map((book) => {
      const ref = book.sourceRef;
      if (book.sourceProvider !== provider || ref?.source !== sourceRef.source || ref?.sing !== sourceRef.sing || ref?.book_id !== sourceRef.book_id) return book;
      const lastReadPageIndex = Number.isSafeInteger(pageIndex) && pageIndex >= 0 ? pageIndex : book.lastReadChapterIndex === chapterIndex ? book.lastReadPageIndex || 0 : 0;
      return { ...book, status: "在读", currentChapter: Math.max(Number(book.currentChapter) || 0, chapterIndex + 1), lastReadChapterIndex: chapterIndex, lastReadPageIndex, updatedAt: Date.now() };
    });
    if (nextBooks.every((book, index) => book === booksRef.current[index])) return;
    booksRef.current = nextBooks;
    onSave(nextBooks);
  }

  function saveSourceReadingTime({ provider = "shushan", sourceRef, seconds }) {
    if (accountKeyRef.current !== accountKey || !sourceRef || !Number.isSafeInteger(seconds) || seconds <= 0) return;
    const endedAt = Date.now();
    const nextBooks = booksRef.current.map((book) => {
      const ref = book.sourceRef;
      if (book.sourceProvider !== provider || ref?.source !== sourceRef.source || ref?.sing !== sourceRef.sing || ref?.book_id !== sourceRef.book_id) return book;
      return { ...addReadingSeconds(book, seconds, endedAt), updatedAt: endedAt };
    });
    if (nextBooks.every((book, index) => book === booksRef.current[index])) return;
    booksRef.current = nextBooks;
    onSave(nextBooks);
  }

  function advance(book) {
    const currentChapter = Math.min(Number(book.currentChapter || 0) + 1, Number(book.totalChapters || Infinity));
    const nextBooks = booksRef.current.map((item) => item.id === book.id ? { ...item, currentChapter, updatedAt: Date.now() } : item);
    booksRef.current = nextBooks;
    onSave(nextBooks);
  }

  function pauseReading() {
    const session = timerRef.current;
    if (!session) return;
    const endedAt = Date.now();
    const seconds = Math.max(0, Math.floor((endedAt - session.startedAt) / 1000));
    timerRef.current = null;
    setActiveBookId(null);
    setElapsedSeconds(0);
    if (!seconds) return;
    const nextBooks = booksRef.current.map((book) => book.id === session.bookId ? { ...addReadingSeconds(book, seconds, endedAt), updatedAt: endedAt } : book);
    booksRef.current = nextBooks;
    onSave(nextBooks);
  }

  pauseReadingRef.current = pauseReading;

  function toggleReading(book) {
    if (timerRef.current?.bookId === book.id) {
      pauseReading();
      return;
    }
    if (timerRef.current) pauseReading();
    timerRef.current = { bookId: book.id, startedAt: Date.now() };
    setElapsedSeconds(0);
    setActiveBookId(book.id);
  }

  function focusShelfBook(id) {
    if (timerRef.current && timerRef.current.bookId !== id) pauseReading();
    setSelectedBookId(id);
  }

  function deleteBook(book, confirmed = false) {
    if (!confirmed) { setDeleteCandidate(book.id); return; }
    setDeleteCandidate(null);
    if (timerRef.current?.bookId === book.id) {
      timerRef.current = null;
      setActiveBookId(null);
      setElapsedSeconds(0);
    }
    onDelete(book.id);
    if (book.sourceProvider === "local") localBookBody(accountKey, book.id, "delete").catch(() => setNotice("书已移出书架，本地正文清理失败。"));
    setNotice(`《${book.title}》已移出书架。`);
  }

  function openShelfBook(book) {
    if (timerRef.current) pauseReading();
    setReaderAccountKey(accountKey);
    setReaderBook(book);
    setSelectedBookId(book.id);
    setNotice("");
    setView("shelf");
  }

  function closeShelfBook() {
    revealBookRef.current ??= selectedBookId;
    setReaderBook(null);
    setView("shelf");
  }

  function showSourceSearch() {
    if (timerRef.current) pauseReading();
    setReaderBook(null);
    setView("source");
  }

  function chooseFile(book = null) {
    if (timerRef.current) pauseReading();
    fileChoiceRef.current = { book, accountKey };
    fileInputRef.current.click();
  }

  async function importFile(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    const choice = fileChoiceRef.current;
    if (!file || !choice || choice.accountKey !== accountKey) return;
    const current = () => choice === fileChoiceRef.current && accountKeyRef.current === accountKey;
    setImporting(true);
    setNotice("正在读取电子书…");
    try {
      const parsed = await parseLocalBook(file);
      if (!current()) return;
      const books = booksRef.current;
      const target = choice.book && books.find(item => item.id === choice.book.id);
      if (choice.book && (!target || target.sourceProvider !== choice.book.sourceProvider)) throw new Error("书架记录已更改，请重新选择。");
      const sameFile = books.find(item => item.sourceProvider === "local" && item.sourceRef?.book_id === parsed.hash);
      if (target?.sourceProvider === "local" && sameFile?.id !== target.id) throw new Error("请选择原来导入的同一个文件，以保留阅读位置。");
      if (target && sameFile && target.id !== sameFile.id) throw new Error("这个文件已经在另一本书架记录中。");
      if (target && !target.sourceProvider && ((parsed.author && target.author && parsed.author !== target.author) || (/\.epub$/i.test(file.name) && parsed.title !== target.title))) throw new Error("EPUB 的书名或作者与这本记录不符，请检查文件。");
      const previous = target || sameFile;
      const id = previous?.id || crypto.randomUUID();
      await localBookBody(accountKey, id, "put", parsed.chapters);
      if (!current()) return;
      const latest = booksRef.current.find(item => item.id === id);
      if (previous && (!latest || latest.sourceProvider !== previous.sourceProvider)) throw new Error("书架记录已更改，请重新选择。");
      const book = { ...emptyDraft(), title: parsed.title, author: parsed.author, currentChapter: 0, readingSeconds: 0, ...latest, id, sourceProvider: "local", sourceRef: { source: "file", sing: "", book_id: parsed.hash }, totalChapters: parsed.chapters.length, updatedAt: Date.now() };
      const next = latest ? booksRef.current.map(item => item.id === id ? book : item) : [book, ...booksRef.current];
      booksRef.current = next;
      onSave(next);
      revealBook(id);
      setNotice(`《${book.title}》已导入，可在本机阅读。`);
    } catch (err) {
      if (current()) setNotice(err.name === "QuotaExceededError" ? "本机存储空间不足，无法保存这本书。" : err.message || "文件导入失败。");
    } finally {
      if (current()) setImporting(false);
    }
  }

  return (
    <section className={styles.shelf} aria-label="七夜书屋书架">
      <input hidden type="file" ref={fileInputRef} accept=".epub,.txt,application/epub+zip,text/plain" aria-label="选择电子书文件" onChange={importFile} />
      <header className={styles.libraryHeader}>
        <p>{books.length ? `${books.length} 本藏书 · ${counts["在读"] || 0} 本在读` : "把想读的故事，收进自己的书架。"}</p>
        <button type="button" className={styles.importButton} disabled={importing} onClick={() => chooseFile()}>导入书籍</button>
      </header>
      <div className={styles.viewTabs} role="group" aria-label="七夜书屋功能">
        <button type="button" aria-pressed={view === "shelf"} onClick={closeShelfBook}>我的书架</button>
        <button type="button" aria-pressed={view === "source"} onClick={showSourceSearch}>搜小说</button>
        <button type="button" aria-pressed={view === "stats"} onClick={() => { if (timerRef.current) pauseReading(); setReaderBook(null); setView("stats"); }}>阅读统计</button>
        <button type="button" aria-pressed={view === "writing"} onClick={() => { if (timerRef.current) pauseReading(); setReaderBook(null); setView("writing"); }}>小说创作</button>
      </div>
      {notice && <p className={styles.bookNotice} role="status">{notice}</p>}
      {view === "writing" ? <NovelStudio key={accountKey} accountKey={accountKey} documents={novelDocuments} onSave={onSaveNovel} syncStatus={novelSyncStatus} /> : view === "source" ? (
        <BookSourceBrowser accountKey={accountKey} onAddBook={addSourceBook} onProgress={saveSourceProgress} onReadTime={saveSourceReadingTime} key="source-search" shelfBooks={books} onSaveCover={saveShelfCover} />
      ) : readerBook?.sourceProvider === "local" && readerAccountKey === accountKey ? (
        <LocalBookReader key={readerBook.id} accountKey={accountKey} book={readerBook} onClose={closeShelfBook} onProgress={saveSourceProgress} onReadTime={saveSourceReadingTime} onRestore={chooseFile} />
      ) : readerBook && readerAccountKey === accountKey ? (
        <BookSourceBrowser mode={readerBook.sourceProvider === "shushan" ? "shelf" : "link"} accountKey={accountKey} initialBookRef={readerBook} onClose={closeShelfBook} onAddBook={(book) => addSourceBook(book, readerBook.id)} onProgress={saveSourceProgress} onReadTime={saveSourceReadingTime} key={`shelf-reader-${readerBook.id}`} shelfBooks={books} onSaveCover={saveShelfCover} />
      ) : <>
      {view === "stats" ? <section className={styles.overview} aria-label="阅读统计"><h3>阅读的积累</h3>
        <div className={styles.countGroup} aria-label="书架统计">
          <div><strong>{books.length}</strong><span>本藏书</span></div>
          <div><strong>{counts["在读"] || 0}</strong><span>正在读</span></div>
          <div><strong>{counts["已读"] || 0}</strong><span>已读</span></div>
          <div className={styles.timeStat}><ReadingTime seconds={totalReadingSeconds} className={styles.timeAmount} /><span className={styles.statLabel}>累计阅读</span></div>
        </div>
        <div className={styles.periodStats} role="group" aria-label="分时阅读统计">
          <div><ReadingTime seconds={readingPeriods.week} className={styles.timeAmount} /><span>本周阅读</span></div>
          <div><ReadingTime seconds={readingPeriods.month} className={styles.timeAmount} /><span>本月阅读</span></div>
          <div><ReadingTime seconds={readingPeriods.year} className={styles.timeAmount} /><span>今年阅读</span></div>
        </div>
        <p className={styles.periodNote}>周一开始计算本周，按自然月和自然年汇总。{readingPeriods.untracked > 0 && "旧记录中未标注日期的时长仅保留在累计阅读中。"}</p>
      </section> : <>

      <div className={styles.controls}>
        <div className={styles.searchBox} role="search">
          <svg className={styles.searchIcon} viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.3" /><path d="m15.5 15.5 4.2 4.2" /></svg>
          <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索书名、作者或分类" aria-label="搜索书名、作者或分类" />
          {query && <button type="button" className={styles.clearSearch} aria-label="清除搜索内容" onClick={() => setQuery("")}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5.5 5.5 9 9m0-9-9 9" /></svg></button>}
        </div>
        <div className={styles.filters} role="group" aria-label="按阅读状态筛选">
          {filters.map((status) => <button type="button" key={status} aria-pressed={filter === status} className={filter === status ? styles.filterActive : ""} onClick={() => setFilter(status)}>{status}<span>{status === "全部" ? books.length : counts[status] || 0}</span></button>)}
        </div>
      </div>

      {visibleBooks.length ? (
        <>
          <div className={styles.readingWorkspace}>
          <ArchiveBookRail railRef={bookRailRef} books={visibleBooks} selectedBook={selectedBook} activeBookId={activeBookId} onFocusBook={focusShelfBook} />
          {selectedBook && (() => {
            const progress = Number(selectedBook.totalChapters) > 0 ? Math.min(100, Math.round(Number(selectedBook.currentChapter || 0) / Number(selectedBook.totalChapters) * 100)) : null;
            const sourceUrl = safeBookUrl(selectedBook.sourceUrl);
            const isSourceBook = ["shushan", "local"].includes(selectedBook.sourceProvider) && Boolean(selectedBook.sourceRef);
            const isTimed = selectedBook.id === activeBookId;
            const bookSeconds = Math.max(0, Math.floor(Number(selectedBook.readingSeconds) || 0)) + (isTimed ? elapsedSeconds : 0);
            const statusIndex = statuses.indexOf(selectedBook.status);
            return <article className={styles.selectedBook}>
              <div className={styles.selectedDetails}>
                <h3 className={styles.readingHeading}>这本书的阅读进度</h3>
                <div className={styles.selectedHeading}>
                  <span className={`${styles.status} ${styles[`status${statusIndex >= 0 ? statusIndex : 0}`]}`}>{selectedBook.status || "想读"}</span>
                  <button type="button" className={styles.removeBook} onClick={() => deleteBook(selectedBook)}>移出书架</button>
                </div>
                {deleteCandidate === selectedBook.id && <div className={styles.removeConfirmation} role="group" aria-label={`确认移出《${selectedBook.title}》`}>
                  <p>移出《{selectedBook.title}》？这本书的阅读进度和时长也会删除。{selectedBook.sourceProvider === "local" && "本机导入的正文也会移除。"}</p>
                  <button type="button" onClick={() => setDeleteCandidate(null)}>取消</button>
                  <button type="button" className={styles.deleteButton} onClick={() => deleteBook(selectedBook, true)}>确认移出</button>
                </div>}
                <div className={styles.meta}><span>{selectedBook.category || "未分类"}</span><span>第 {Number(selectedBook.currentChapter || 0).toLocaleString()} 章{Number(selectedBook.totalChapters) > 0 ? ` / 共 ${Number(selectedBook.totalChapters).toLocaleString()} 章` : ""}</span></div>
                {progress !== null && <div className={styles.progressLine}><div role="progressbar" aria-label={`${selectedBook.title}阅读进度`} aria-valuemin="0" aria-valuemax="100" aria-valuenow={progress}><span style={{ width: `${progress}%` }} /></div><small>{progress}%</small></div>}
                <div className={styles.readingLine}>
                  <div><span>累计阅读</span><ReadingTime seconds={bookSeconds} className={styles.readingTimeValue} /></div>
                  {isSourceBook ? <span>阅读时自动计时</span> : <button className={styles.timerButton} type="button" aria-pressed={isTimed} aria-label={isTimed ? "暂停阅读计时" : "开始阅读计时"} onClick={() => toggleReading(selectedBook)}>
                    <svg viewBox="0 0 20 20" aria-hidden="true">{isTimed ? <><rect x="5" y="4" width="3" height="12" rx="1" /><rect x="12" y="4" width="3" height="12" rx="1" /></> : <path d="M7 4.7a1 1 0 0 1 1.5-.86l7.2 4.16a2.3 2.3 0 0 1 0 4L8.5 16.16A1 1 0 0 1 7 15.3z" />}</svg>
                    <span aria-live="off">{isTimed ? `暂停 · ${formatElapsedClock(elapsedSeconds)}` : "开始计时"}</span>
                  </button>}
                </div>
                {isSourceBook && <button type="button" className={styles.readButton} onClick={() => openShelfBook(selectedBook)}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M7 4.7a1 1 0 0 1 1.5-.86l7.2 4.16a2.3 2.3 0 0 1 0 4L8.5 16.16A1 1 0 0 1 7 15.3z" /></svg>{Number(selectedBook.currentChapter) > 0 ? "继续阅读" : "开始阅读"}</button>}
                {!isSourceBook && <button type="button" className={styles.readButton} onClick={() => openShelfBook(selectedBook)}>查找并关联正文</button>}
                <details className={styles.bookManagement} key={selectedBook.id}><summary>管理这本书<span>换封面、编辑与进度</span></summary>
                <BookCoverPicker key={selectedBook.id} book={selectedBook} onSelect={candidate => saveShelfCover(selectedBook.id, candidate)} />
                <div className={styles.bookActions}>
                  {!isSourceBook && <button type="button" disabled={importing} onClick={() => chooseFile(selectedBook)}>导入本地正文</button>}
                  {selectedBook.status !== "已读" && <button type="button" onClick={() => advance(selectedBook)}>＋1 章</button>}
                  {sourceUrl && <a href={sourceUrl} target="_blank" rel="noreferrer">打开原文</a>}
                  <button type="button" onClick={() => startEditing(selectedBook)}>编辑</button>
                </div>
                </details>
              </div>
            </article>;
          })()}
          </div>
        </>
      ) : (
        <div className={styles.emptyState}>
          <div className={styles.emptyMark} aria-hidden="true">七</div>
          <strong>{books.length ? "没有找到符合条件的书" : "书架还空着"}</strong>
          <p>{books.length ? "试试其他关键词或阅读状态。" : "添加第一本小说，记录阅读进度和时长。"}</p>
          {books.length > 0 && <button type="button" className={styles.primaryButton} onClick={() => { setQuery(""); setFilter("全部"); }}>清除搜索与筛选</button>}
        </div>
      )}
      <div className={styles.addOptions}>
        <button type="button" className={styles.primaryButton} onClick={showSourceSearch}>查找新书</button>
        <button type="button" className={styles.quietButton} aria-expanded={showAddOptions} onClick={() => setShowAddOptions(value => !value)}>其他添加方式</button>
        {showAddOptions && <div className={styles.importActions}><button type="button" disabled={importing} onClick={() => chooseFile()}>导入 EPUB / TXT</button><button type="button" onClick={() => { if (timerRef.current) pauseReading(); setDraft(emptyDraft()); }}>手动记书（仅记录进度）</button></div>}
      </div>
      {draft && <BookForm key={draft.id || "new"} value={draft} onChange={setDraft} onSubmit={saveBook} onCancel={() => setDraft(null)} submitLabel={draft.id ? "保存修改" : "保存阅读记录"} />}
      </>}
      </>}
    </section>
  );
}
