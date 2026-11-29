"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import BookSourceBrowser from "./book-source-browser";
import { formatReadingTime, getBookSpineTitle, getReadingTimeParts, safeBookUrl } from "../../lib/book-shelf";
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

function bookTone(book) {
  const tones = ["leaf", "night", "gold", "rose", "blue", "teal"];
  if (tones.includes(book.coverTone)) return book.coverTone;
  return tones[Math.max(0, categories.indexOf(book.category)) % tones.length];
}

function BookForm({ value, onChange, onSubmit, onCancel, submitLabel }) {
  const update = (field) => (event) => onChange((current) => ({ ...current, [field]: event.target.value }));
  const [coverSearch, setCoverSearch] = useState(null);
  const [unavailableCoverIds, setUnavailableCoverIds] = useState([]);
  const [showOptionalFields, setShowOptionalFields] = useState(Boolean(value.id));
  const isbn = String(value.isbn || "").trim();
  const title = String(value.title || "").trim();
  const author = String(value.author || "").trim();
  const searchKey = JSON.stringify([isbn, title, author]);
  const currentCoverSearch = coverSearch?.key === searchKey ? coverSearch : null;

  async function searchCoverCandidates() {
    if (!isbn && !title) {
      setCoverSearch({ key: searchKey, status: "error", message: "请先填写书名或 ISBN。", results: [], errors: [] });
      return;
    }

    setCoverSearch({ key: searchKey, status: "loading", results: [], errors: [] });
    setUnavailableCoverIds([]);
    const params = new URLSearchParams();
    if (isbn) params.set("isbn", isbn);
    if (title) params.set("title", title);
    if (author) params.set("author", author);

    try {
      const response = await fetch(`/api/book-covers?${params.toString()}`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "封面搜索失败，请稍后重试。");
      setCoverSearch({
        key: searchKey,
        status: "done",
        results: Array.isArray(data.results) ? data.results : [],
        errors: Array.isArray(data.errors) ? data.errors : [],
      });
    } catch (error) {
      setCoverSearch({
        key: searchKey,
        status: "error",
        message: error.message || "封面来源暂时无法连接，请稍后重试。",
        results: [],
        errors: [],
      });
    }
  }

  function selectCover(candidate) {
    const nextIsbn = isbn || candidate.isbn || "";
    const nextAuthor = author.trim() ? author : candidate.author || "";
    onChange((current) => ({ ...current, coverUrl: candidate.coverUrl, coverSource: candidate.source, isbn: nextIsbn, author: String(current.author || "").trim() ? current.author : nextAuthor }));
    setCoverSearch((current) => current?.key === searchKey ? { ...current, key: JSON.stringify([nextIsbn, title, nextAuthor]) } : current);
  }

  return (
    <form className={styles.form} onSubmit={onSubmit}>
      <div className={styles.quickAddRow}>
        <label className={styles.titleField}>书名<input value={value.title} onChange={update("title")} autoFocus required maxLength={120} placeholder="输入小说名称" /></label>
        <button type="button" className={styles.coverSearchButton} onClick={searchCoverCandidates} disabled={currentCoverSearch?.status === "loading"}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.3" /><path d="m15.5 15.5 4.2 4.2" /></svg>
        <span>{currentCoverSearch?.status === "loading" ? "搜索中" : "搜索封面"}</span>
        </button>
      </div>
      {currentCoverSearch && <div className={styles.coverSearchResults} role="region" aria-label="封面搜索结果" aria-live="polite">
        {currentCoverSearch.status === "loading" && <p className={styles.coverSearchMessage}>正在查询书籍版本和封面…</p>}
        {currentCoverSearch.status === "error" && <p className={styles.coverSearchError} role="alert">{currentCoverSearch.message}</p>}
        {currentCoverSearch.status === "done" && currentCoverSearch.results.length > 0 && currentCoverSearch.errors.length > 0 && <p className={styles.coverSearchMessage}>部分封面来源暂不可用，以下候选仍可选择。</p>}
        {currentCoverSearch.status === "done" && currentCoverSearch.results.length === 0 && <p className={currentCoverSearch.errors.length ? styles.coverSearchError : styles.coverSearchMessage}>
          {currentCoverSearch.errors.length ? "封面来源暂时无法连接，请稍后重试或手动填写链接。" : "没有找到带封面的版本，试试补充 ISBN 或调整书名和作者。"}
        </p>}
        {currentCoverSearch.results.length > 0 && <div className={styles.coverCandidateList}>
          {currentCoverSearch.results.map((candidate) => {
            const unavailable = unavailableCoverIds.includes(candidate.id);
            const facts = [candidate.source, candidate.publisher, candidate.year, candidate.isbn && `ISBN ${candidate.isbn}`].filter(Boolean).join(" · ");
            return <button
              type="button"
              key={candidate.id}
              className={styles.coverCandidate}
              onClick={() => selectCover(candidate)}
              disabled={unavailable}
              aria-pressed={value.coverUrl === candidate.coverUrl}
              aria-label={`使用《${candidate.title}》封面，来源 ${candidate.source}${candidate.isbn ? `，ISBN ${candidate.isbn}` : ""}`}
            >
              <span className={styles.coverCandidateImage}>
                {unavailable ? <span>不可用</span> : <img src={candidate.coverUrl} alt="" loading="lazy" onError={() => setUnavailableCoverIds((current) => current.includes(candidate.id) ? current : [...current, candidate.id])} />}
              </span>
              <span className={styles.coverCandidateCopy}>
                <strong>{candidate.title}</strong>
                <small>{candidate.author || "作者信息缺失"}</small>
                <small>{facts || candidate.source}</small>
              </span>
              <span className={styles.coverCandidateAction}>{value.coverUrl === candidate.coverUrl ? "已选择" : unavailable ? "无法使用" : "使用"}</span>
            </button>;
          })}
        </div>}
      </div>}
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

export default function BookShelf({ items = [], onSave, onDelete, accountKey }) {
  const [view, setView] = useState("shelf");
  const [notice, setNotice] = useState("");
  const [filter, setFilter] = useState("全部");
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState(null);
  const [selectedBookId, setSelectedBookId] = useState(null);
  const [sourceBookRef, setSourceBookRef] = useState(null);
  const [activeBookId, setActiveBookId] = useState(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const bookRailRef = useRef(null);
  const booksRef = useRef([]);
  const timerRef = useRef(null);
  const pauseReadingRef = useRef(() => {});
  const scrollFrameRef = useRef(null);
  const books = items.filter((item) => item && typeof item === "object" && typeof item.title === "string");
  booksRef.current = books;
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

  function centerBook(id) {
    const rail = bookRailRef.current;
    const target = Array.from(rail?.children || []).find((element) => element.dataset.bookId === String(id));
    if (!rail || !target) return;
    const targetBounds = target.getBoundingClientRect();
    const railBounds = rail.getBoundingClientRect();
    const left = rail.scrollLeft + targetBounds.left - railBounds.left + targetBounds.width / 2 - rail.clientWidth / 2;
    rail.scrollTo({ left, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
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
      if (scrollFrameRef.current) cancelAnimationFrame(scrollFrameRef.current);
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

  function addSourceBook(bookRef) {
    const title = String(bookRef?.title || "").trim();
    const sourceRef = bookRef?.sourceRef;
    if (!title || !sourceRef || typeof sourceRef !== "object") return;
    const sourceKey = JSON.stringify(sourceRef);
    const existingBook = books.find((book) => book.sourceProvider === "shushan" && JSON.stringify(book.sourceRef) === sourceKey);
    if (existingBook) {
      setSelectedBookId(existingBook.id);
      setNotice(`《${existingBook.title}》已经在书架中。`);
      return;
    }
    const category = String(bookRef.category || "").trim();
    const book = {
      id: crypto.randomUUID(),
      title,
      author: String(bookRef.author || "").trim(),
      isbn: "",
      category: categories.includes(category) ? category : category ? "其他" : "",
      status: "想读",
      currentChapter: 0,
      totalChapters: Math.max(0, Math.floor(Number(bookRef.totalChapters) || 0)),
      readingSeconds: 0,
      coverUrl: safeBookUrl(bookRef.coverUrl),
      coverSource: "书源",
      sourceUrl: "",
      sourceProvider: "shushan",
      sourceRef,
      intro: String(bookRef.intro || "").slice(0, 2000),
      updatedAt: Date.now(),
    };
    const nextBooks = [book, ...books];
    booksRef.current = nextBooks;
    onSave(nextBooks);
    setSelectedBookId(book.id);
    setNotice(`《${title}》已加入书架。`);
  }

  function saveSourceProgress({ sourceRef, chapterIndex }) {
    if (!sourceRef || !Number.isSafeInteger(chapterIndex) || chapterIndex < 0) return;
    const nextBooks = booksRef.current.map((book) => {
      const ref = book.sourceRef;
      if (book.sourceProvider !== "shushan" || ref?.source !== sourceRef.source || ref?.sing !== sourceRef.sing || ref?.book_id !== sourceRef.book_id) return book;
      return { ...book, status: "在读", currentChapter: Math.max(Number(book.currentChapter) || 0, chapterIndex + 1), updatedAt: Date.now() };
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
    const total = session.baseSeconds + Math.max(0, Math.floor((Date.now() - session.startedAt) / 1000));
    timerRef.current = null;
    setActiveBookId(null);
    setElapsedSeconds(0);
    if (total <= session.baseSeconds) return;
    const nextBooks = booksRef.current.map((book) => book.id === session.bookId ? { ...book, readingSeconds: total, updatedAt: Date.now() } : book);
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
    const baseSeconds = Math.max(0, Math.floor(Number(book.readingSeconds) || 0));
    timerRef.current = { bookId: book.id, baseSeconds, startedAt: Date.now() };
    setElapsedSeconds(0);
    setActiveBookId(book.id);
  }

  function selectBook(id) {
    if (timerRef.current && timerRef.current.bookId !== id) pauseReading();
    setSelectedBookId(id);
    centerBook(id);
  }

  function handleShelfScroll() {
    if (scrollFrameRef.current) return;
    scrollFrameRef.current = requestAnimationFrame(() => {
      scrollFrameRef.current = null;
      const rail = bookRailRef.current;
      if (!rail) return;
      const center = rail.getBoundingClientRect().left + rail.clientWidth / 2;
      const closest = Array.from(rail.children).reduce((nearest, element) => {
        const bounds = element.getBoundingClientRect();
        const distance = Math.abs(bounds.left + bounds.width / 2 - center);
        return !nearest || distance < nearest.distance ? { id: element.dataset.bookId, distance } : nearest;
      }, null);
      if (closest && closest.id !== String(selectedBookId)) {
        if (timerRef.current && timerRef.current.bookId !== closest.id) pauseReadingRef.current();
        setSelectedBookId(closest.id);
      }
    });
  }

  return (
    <section className={styles.shelf} aria-label="七夜书屋书架">
      <div className={styles.viewTabs} role="group" aria-label="七夜书屋功能">
        <button type="button" aria-pressed={view === "shelf"} className={view === "shelf" ? styles.viewTabActive : ""} onClick={() => setView("shelf")}>我的书架</button>
        <button type="button" aria-pressed={view === "source"} className={view === "source" ? styles.viewTabActive : ""} onClick={() => { if (timerRef.current) pauseReading(); setSourceBookRef(null); setView("source"); }}>搜小说</button>
      </div>
      {notice && <p className={styles.bookNotice} role="status">{notice}</p>}
      {view === "source" ? (
        <BookSourceBrowser accountKey={accountKey} initialBookRef={sourceBookRef} onAddBook={addSourceBook} onProgress={saveSourceProgress} />
      ) : <>
      <div className={styles.overview}>
        <div className={styles.countGroup} aria-label="书架统计">
          <div><strong>{books.length}</strong><span>本藏书</span></div>
          <div><strong>{counts["在读"] || 0}</strong><span>正在读</span></div>
          <div><strong>{counts["已读"] || 0}</strong><span>已读</span></div>
          <div className={styles.timeStat}><ReadingTime seconds={totalReadingSeconds} className={styles.timeAmount} /><span className={styles.statLabel}>累计阅读</span></div>
        </div>
      </div>

      <button type="button" className={styles.addBookCard} onClick={() => { if (timerRef.current) pauseReading(); setDraft(emptyDraft()); }} disabled={Boolean(draft)}>
        <span className={styles.addBookMark} aria-hidden="true">＋</span>
        <span className={styles.addBookCopy}><strong>添加书籍</strong><small>把正在读或想读的小说收进书架</small></span>
        <span className={styles.addBookArrow} aria-hidden="true">›</span>
      </button>

      {draft && <BookForm value={draft} onChange={setDraft} onSubmit={saveBook} onCancel={() => setDraft(null)} submitLabel={draft.id ? "保存修改" : "加入书架"} />}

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
          <div className={styles.bookshelfStage}>
            <div className={styles.bookRail} ref={bookRailRef} onScroll={handleShelfScroll} role="group" aria-label="左右滑动选择书籍">
              {visibleBooks.map((book, index) => {
                const selected = book.id === selectedBook?.id;
                const coverUrl = safeBookUrl(book.coverUrl);
                return <button
                  className={`${styles.bookSpine}${selected ? ` ${styles.bookSpineSelected}` : ""}${book.id === activeBookId ? ` ${styles.bookSpineTimed}` : ""}`}
                  key={book.id}
                  type="button"
                  data-book-id={book.id}
                  data-tone={bookTone(book)}
                  aria-pressed={selected}
                  aria-label={`${book.title}${selected ? "，已选中" : ""}`}
                  style={{ "--spine-height": `${150 + index % 3 * 8}px` }}
                  onClick={() => selectBook(book.id)}
                  onKeyDown={(event) => {
                    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                    event.preventDefault();
                    const currentIndex = visibleBooks.findIndex((item) => item.id === book.id);
                    const nextIndex = Math.max(0, Math.min(visibleBooks.length - 1, currentIndex + (event.key === "ArrowRight" ? 1 : -1)));
                    selectBook(visibleBooks[nextIndex].id);
                    requestAnimationFrame(() => Array.from(bookRailRef.current?.children || []).find((element) => element.dataset.bookId === String(visibleBooks[nextIndex].id))?.focus({ preventScroll: true }));
                  }}
                >
                  <span className={styles.bookPages} aria-hidden="true" />
                  <span className={`${styles.bookCoverFace}${coverUrl ? ` ${styles.bookCoverHasImage}` : ` ${styles.bookCoverFallbackFace}`}`} data-tone={bookTone(book)} aria-hidden="true">
                    {coverUrl && <img src={coverUrl} alt="" loading="lazy" draggable="false" onError={(event) => { event.currentTarget.style.display = "none"; event.currentTarget.parentElement?.classList.replace(styles.bookCoverHasImage, styles.bookCoverFallbackFace); }} />}
                    <span className={styles.bookCoverTitle}>{selected ? book.title : getBookSpineTitle(book.title)}</span>
                    <span className={styles.bookCoverAuthor}>{book.author || "未署名"}</span>
                    <span className={styles.bookCoverSeal}>七</span>
                  </span>
                  {book.id === activeBookId && <span className={styles.spineTimerMark} aria-hidden="true" />}
                </button>;
              })}
            </div>
            <div className={styles.shelfLedge} aria-hidden="true"><span /></div>
          </div>
          {selectedBook && (() => {
            const progress = Number(selectedBook.totalChapters) > 0 ? Math.min(100, Math.round(Number(selectedBook.currentChapter || 0) / Number(selectedBook.totalChapters) * 100)) : null;
            const coverUrl = safeBookUrl(selectedBook.coverUrl);
            const sourceUrl = safeBookUrl(selectedBook.sourceUrl);
            const isTimed = selectedBook.id === activeBookId;
            const bookSeconds = Math.max(0, Math.floor(Number(selectedBook.readingSeconds) || 0)) + (isTimed ? elapsedSeconds : 0);
            const statusIndex = statuses.indexOf(selectedBook.status);
            return <article className={styles.selectedBook} aria-live="polite">
              <div className={styles.selectedCover} data-tone={bookTone(selectedBook)} aria-hidden="true">
                <span className={styles.coverFallback}>{selectedBook.title}</span>
                {coverUrl && <img src={coverUrl} alt="" loading="lazy" onError={(event) => { event.currentTarget.style.display = "none"; }} />}
              </div>
              <div className={styles.selectedDetails}>
                <div className={styles.selectedHeading}>
                  <div className={styles.bookTitles}><h2>{selectedBook.title}</h2><p>{selectedBook.author || "作者未填写"}</p></div>
                  <span className={`${styles.status} ${styles[`status${statusIndex >= 0 ? statusIndex : 0}`]}`}>{selectedBook.status || "想读"}</span>
                </div>
                <div className={styles.meta}><span>{selectedBook.category || "未分类"}</span><span>第 {Number(selectedBook.currentChapter || 0).toLocaleString()} 章{Number(selectedBook.totalChapters) > 0 ? ` / 共 ${Number(selectedBook.totalChapters).toLocaleString()} 章` : ""}</span></div>
                {progress !== null && <div className={styles.progressLine}><div role="progressbar" aria-label={`${selectedBook.title}阅读进度`} aria-valuemin="0" aria-valuemax="100" aria-valuenow={progress}><span style={{ width: `${progress}%` }} /></div><small>{progress}%</small></div>}
                <div className={styles.readingLine}>
                  <div><span>累计阅读</span><ReadingTime seconds={bookSeconds} className={styles.readingTimeValue} /></div>
                  <button className={styles.timerButton} type="button" aria-pressed={isTimed} onClick={() => toggleReading(selectedBook)}>
                    <svg viewBox="0 0 20 20" aria-hidden="true">{isTimed ? <><rect x="5" y="4" width="3" height="12" rx="1" /><rect x="12" y="4" width="3" height="12" rx="1" /></> : <path d="M7 4.7a1 1 0 0 1 1.5-.86l7.2 4.16a2.3 2.3 0 0 1 0 4L8.5 16.16A1 1 0 0 1 7 15.3z" />}</svg>
                    <span>{isTimed ? `暂停 · ${formatElapsedClock(elapsedSeconds)}` : "开始计时"}</span>
                  </button>
                </div>
                <div className={styles.bookActions}>
                  {selectedBook.status !== "已读" && <button type="button" onClick={() => advance(selectedBook)}>＋1 章</button>}
                  {selectedBook.sourceProvider === "shushan" && selectedBook.sourceRef && <button type="button" onClick={() => { setSourceBookRef(selectedBook.sourceRef); setView("source"); }}>书源阅读</button>}
                  {sourceUrl && <a href={sourceUrl} target="_blank" rel="noreferrer">打开原文</a>}
                  <button type="button" onClick={() => startEditing(selectedBook)}>编辑</button>
                  <button type="button" className={styles.deleteButton} onClick={() => { if (timerRef.current?.bookId === selectedBook.id) { timerRef.current = null; setActiveBookId(null); setElapsedSeconds(0); } onDelete(selectedBook.id); }}>删除</button>
                </div>
              </div>
            </article>;
          })()}
        </>
      ) : (
        <div className={styles.emptyState}>
          <div className={styles.emptyMark} aria-hidden="true">七</div>
          <strong>{books.length ? "没有找到符合条件的书" : "书架还空着"}</strong>
          <p>{books.length ? "试试其他关键词或阅读状态。" : "添加第一本小说，记录阅读进度和时长。"}</p>
        </div>
      )}
      </>}
    </section>
  );
}
