"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import BookReader from "./book-reader";
import BookCoverPicker from "./book-cover-picker";
import ZLibrarySearch from "./z-library-search";
import styles from "./book-source-browser.module.css";

const API_PATH = "/api/book-source";

function textValue(...values) {
  const value = values.find((item) => typeof item === "string" && item.trim());
  return value ? value.trim() : "";
}

function itemRef(item) {
  return item?.ref && typeof item.ref === "object" ? item.ref : null;
}

function searchBookKey(book) {
  const { source, sing, book_id } = book.ref;
  return JSON.stringify([source, sing || "", book_id]);
}

function plainBookTitle(value) {
  return value.normalize("NFKC").trim().replace(/^《([^《》]*)》$/u, "$1").trim().replace(/\s+/gu, " ");
}

function matchingBooks(searchResult, exactOnly) {
  if (!searchResult) return [];
  const title = plainBookTitle(searchResult.keyword).toLowerCase();
  const exact = [];
  const related = [];
  for (const book of searchResult.items) {
    if (plainBookTitle(book.title).toLowerCase() === title) exact.push(book);
    else if (!exactOnly) related.push(book);
  }
  return exactOnly ? exact : exact.concat(related);
}

function itemTitle(item) {
  return textValue(item?.title, item?.bookName, item?.name, item?.bookname) || "未命名书籍";
}

function itemAuthor(item) {
  return textValue(item?.author, item?.authorName, item?.writer);
}

function itemCover(item) {
  const candidate = textValue(item?.coverUrl, item?.cover, item?.coverImg, item?.image, item?.imageUrl);
  if (!candidate) return "";
  try {
    const url = new URL(candidate);
    return url.protocol === "https:" ? url.href : "";
  } catch {
    return "";
  }
}

function itemDescription(item) {
  return textValue(item?.intro, item?.description, item?.desc, item?.synopsis, item?.summary);
}

function arrayFrom(value, keys) {
  if (Array.isArray(value)) return value;
  for (const key of keys) {
    if (Array.isArray(value?.[key])) return value[key];
  }
  return [];
}

function chapterTitle(chapter, index) {
  return textValue(chapter?.title, chapter?.chapterName, chapter?.name, chapter?.chaptername) || `第 ${index + 1} 章`;
}

function chapterRef(chapter) {
  return itemRef(chapter);
}

function hasChapterLocator(chapter) {
  const ref = chapterRef(chapter);
  return Boolean(textValue(ref?.item_id, ref?.content_md5))
    || (Number.isSafeInteger(ref?.chapter_index) && ref.chapter_index >= 0);
}

function canReadChapter(chapter) {
  return chapter?.isPay === false
    && chapter?.isVip === false
    && chapter?.isVolume !== true
    && hasChapterLocator(chapter);
}

function chapterRestrictionLabel(chapter) {
  if (chapter?.isVolume === true) return "目录项";
  if (chapter?.isPay === true || chapter?.isVip === true) return "付费";
  if (chapter?.isPay === false && chapter?.isVip === false && !hasChapterLocator(chapter)) return "信息不全";
  return "未验证";
}

function chapterRestrictionMessage(chapter) {
  if (chapter?.isVolume === true) return "这是卷标题，不是可阅读章节。";
  if (chapter?.isPay === true || chapter?.isVip === true) return "该章节标记为付费或 VIP 内容，当前不提供阅读。";
  if (chapter?.isPay === false && chapter?.isVip === false && !hasChapterLocator(chapter)) return "书源未提供这一章的定位信息，请重新加载目录后再试。";
  return "书源没有确认该章节为免费内容，出于安全考虑未请求正文。";
}

function matchingChapters(chapters, query) {
  const keyword = query.trim().toLocaleLowerCase();
  return chapters.map((chapter, index) => ({ chapter, index }))
    .filter(({ chapter, index }) => !keyword || chapterTitle(chapter, index).toLocaleLowerCase().includes(keyword));
}

function resumeChapterIndex(book, chapters) {
  if (!chapters.length) return -1;
  if (Number.isSafeInteger(book?.lastReadChapterIndex) && book.lastReadChapterIndex >= 0) return Math.min(book.lastReadChapterIndex, chapters.length - 1);
  const progress = Number(book?.currentChapter);
  if (Number.isSafeInteger(progress) && progress > 0) return Math.min(progress - 1, chapters.length - 1);
  return chapters.findIndex(canReadChapter);
}

function contentText(value) {
  if (typeof value === "string") return value;
  return textValue(value?.content, value?.text, value?.body, value?.chapterContent, value?.data);
}

function readSourceValue(storageKey) {
  const savedValue = window.localStorage.getItem(storageKey);
  if (savedValue) return savedValue;
  const temporaryValue = window.sessionStorage.getItem(storageKey) || "";
  if (temporaryValue) saveSourceValue(storageKey, temporaryValue);
  return temporaryValue;
}

function saveSourceValue(storageKey, value) {
  window.localStorage.setItem(storageKey, value);
  window.sessionStorage.removeItem(storageKey);
}

function clearSourceValue(storageKey) {
  window.localStorage.removeItem(storageKey);
  window.sessionStorage.removeItem(storageKey);
}

function deviceIdFor(accountKey) {
  const storageKey = `book-source-device:${accountKey}`;
  let deviceId = readSourceValue(storageKey);
  if (!deviceId) {
    deviceId = typeof crypto?.randomUUID === "function"
      ? crypto.randomUUID()
      : `reader-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    saveSourceValue(storageKey, deviceId);
  }
  return deviceId;
}

async function requestBookSource(accountKey, payload) {
  const requestPayload = payload.action === "login"
    ? payload
    : { ...payload, deviceId: deviceIdFor(accountKey) };
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 65000);
  try {
    const response = await fetch(API_PATH, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        "content-type": "application/json",
        "x-workbench-account": accountKey,
      },
      body: JSON.stringify(requestPayload),
      signal: controller.signal,
    });
    const result = await response.json().catch((responseError) => {
      if (controller.signal.aborted || responseError?.name === "TypeError") throw responseError;
      return null;
    });
    if (response.status === 408 || response.status === 504) throw new Error("书源线路响应较慢，请稍后重试。");
    if (!response.ok) {
      const requestError = new Error(result?.error || "书源暂时无法连接，请稍后再试。");
      requestError.code = result?.code;
      throw requestError;
    }
    if (!result || typeof result !== "object" || !("data" in result)) throw new Error("书源返回内容无法识别，请稍后重试。");
    return result.data;
  } catch (requestError) {
    if (controller.signal.aborted || requestError?.name === "AbortError") throw new Error("书源线路响应较慢，本次等待已结束，请稍后重试。");
    if (requestError?.name === "TypeError") throw new Error("工作台网络连接中断，请检查网络后重试。");
    throw requestError;
  } finally {
    window.clearTimeout(timeoutId);
  }
}

function Icon({ name }) {
  if (name === "search") return <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.3" /><path d="m15.5 15.5 4.2 4.2" /></svg>;
  if (name === "back") return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14.5 5-7 7 7 7M8 12h12" /></svg>;
  if (name === "lock") return <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10" width="14" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></svg>;
  if (name === "book") return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4.5h10.5A3.5 3.5 0 0 1 19 8v12H8a3 3 0 0 1-3-3z" /><path d="M5 16.5h11.5M8 4.5v12" /></svg>;
  return null;
}

function BackButton({ onClick, children }) {
  return <button type="button" className={styles.backButton} onClick={onClick}><Icon name="back" />{children}</button>;
}

function SourceCover({ url }) {
  const [failed, setFailed] = useState(false);
  return url && !failed ? <img src={url} alt="" loading="lazy" onError={() => setFailed(true)} onLoad={event => { if (event.currentTarget.naturalWidth <= 1) setFailed(true); }} /> : <Icon name="book" />;
}

export default function BookSourceBrowser({ onAddBook, onProgress, onReadTime, accountKey = "default", initialBookRef = null, mode = "search", onClose, shelfBooks = [], onSaveCover }) {
  const scopedAccountKey = String(accountKey || "default");
  const tokenStorageKey = useMemo(() => `book-source-token:${scopedAccountKey}`, [scopedAccountKey]);
  const emailStorageKey = `book-source-email:${scopedAccountKey}`;
  const shelfMode = mode === "shelf";
  const linkBook = mode === "link" ? initialBookRef : null;
  const searchBooksRef = useRef(null);
  const initialBookSignature = JSON.stringify(initialBookRef || null);
  const lastInitialBookSignature = useRef("");
  const openBookRef = useRef(null);
  const requestSequence = useRef(0);
  const currentAccountRef = useRef(scopedAccountKey);
  currentAccountRef.current = scopedAccountKey;
  const [token, setToken] = useState("");
  const [sessionAccountKey, setSessionAccountKey] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [keyword, setKeyword] = useState("");
  const [searchResult, setSearchResult] = useState(null);
  const [exactOnly, setExactOnly] = useState(true);
  const [activeView, setActiveView] = useState("search");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [selectedBook, setSelectedBook] = useState(null);
  const [bookDetail, setBookDetail] = useState(null);
  const [coverChoices, setCoverChoices] = useState({});
  const savedByRef = new Map(shelfBooks.filter(book => book.sourceProvider === "shushan" && book.sourceRef).map(book => [searchBookKey({ ref: book.sourceRef }), book]));
  const [chapters, setChapters] = useState([]);
  const [chapterQuery, setChapterQuery] = useState("");
  const [catalogError, setCatalogError] = useState("");
  const [activeChapter, setActiveChapter] = useState(null);
  const [activeChapterIndex, setActiveChapterIndex] = useState(-1);
  const [chapterContent, setChapterContent] = useState("");
  const [readerInitialPage, setReaderInitialPage] = useState(0);

  useEffect(() => {
    requestSequence.current += 1;
    lastInitialBookSignature.current = "";
    setToken(readSourceValue(tokenStorageKey));
    setSessionAccountKey(scopedAccountKey);
    setEmail(readSourceValue(emailStorageKey));
    setPassword("");
    setKeyword("");
    setSearchResult(null);
    setActiveView("search");
    setBusy("");
    setError("");
    setNotice("");
    setSelectedBook(null);
    setBookDetail(null);
    setCoverChoices({});
    setChapters([]);
    setChapterQuery("");
    setCatalogError("");
    setActiveChapter(null);
    setActiveChapterIndex(-1);
    setChapterContent("");
    setReaderInitialPage(0);
    return () => { requestSequence.current += 1; };
  }, [tokenStorageKey, emailStorageKey, scopedAccountKey]);

  function isCurrentRequest(requestId) {
    return requestId === requestSequence.current && currentAccountRef.current === scopedAccountKey;
  }

  function handleRequestError(requestError, fallback) {
    if (requestError.code === "BOOK_SOURCE_SESSION_EXPIRED") logout();
    setError(requestError.message || fallback);
  }

  async function handleLogin(event) {
    event.preventDefault();
    const normalizedEmail = email.trim();
    if (!normalizedEmail || !password) {
      setError("请填写书源账号和密码后再登录。");
      return;
    }
    setError("");
    setNotice("");
    setBusy("login");
    const requestId = ++requestSequence.current;
    try {
      const data = await requestBookSource(scopedAccountKey, {
        action: "login",
        email: normalizedEmail,
        password,
        deviceId: deviceIdFor(scopedAccountKey),
      });
      if (!isCurrentRequest(requestId)) return;
      const nextToken = textValue(data?.token, data?.accessToken, data?.sessionToken);
      if (!nextToken) throw new Error("登录没有返回可用会话，请检查账号后重试。");
      saveSourceValue(tokenStorageKey, nextToken);
      saveSourceValue(emailStorageKey, normalizedEmail);
      setToken(nextToken);
      setEmail(normalizedEmail);
      setPassword("");
      setNotice("已记住书源登录状态，重新打开会自动恢复。");
    } catch (requestError) {
      if (isCurrentRequest(requestId)) handleRequestError(requestError, "登录失败，请检查网络后重试。");
    } finally {
      if (isCurrentRequest(requestId)) setBusy("");
    }
  }

  function logout() {
    requestSequence.current += 1;
    lastInitialBookSignature.current = "";
    clearSourceValue(tokenStorageKey);
    setToken("");
    setPassword("");
    setBusy("");
    setSearchResult(null);
    setSelectedBook(null);
    setBookDetail(null);
    setChapters([]);
    setChapterQuery("");
    setActiveChapter(null);
    setActiveChapterIndex(-1);
    setChapterContent("");
    setActiveView("search");
    setNotice("");
    setError("");
  }

  function editKeyword(value) {
    const changed = value.trim() !== keyword.trim();
    setKeyword(value);
    if (!changed) return;
    setSearchResult(null);
    if (activeView === "search") {
      requestSequence.current += 1;
      setBusy("");
      setError("");
      setNotice("");
    }
  }

  async function searchBooks(value, page = 1) {
    const searchTerm = plainBookTitle(value);
    if (!searchTerm) {
      setError("输入书名后即可搜索。");
      return;
    }
    setError("");
    setNotice("");
    setBusy(page === 1 ? "search" : "more");
    if (page === 1) setSearchResult(null);
    setSelectedBook(null);
    setActiveView("search");
    const requestId = ++requestSequence.current;
    try {
      const data = await requestBookSource(scopedAccountKey, { action: "search", token, keyword: searchTerm, page });
      if (!isCurrentRequest(requestId)) return;
      if (!Array.isArray(data?.items)) throw new Error("书源搜索结果格式无效，请稍后重试。");
      const previous = page === 1 ? [] : searchResult.items;
      const books = new Map(previous.map((book) => [searchBookKey(book), book]));
      for (const book of data.items) {
        const key = searchBookKey(book);
        if (!books.has(key)) books.set(key, book);
      }
      setSearchResult({ keyword: searchTerm, items: [...books.values()], page, nextPage: data.nextPage });
    } catch (requestError) {
      if (!isCurrentRequest(requestId)) return;
      handleRequestError(requestError, "搜索失败，请稍后重试。");
    } finally {
      if (isCurrentRequest(requestId)) setBusy("");
    }
  }

  async function openBook(book, resume = false) {
    const ref = itemRef(book);
    if (!ref) {
      setError("这本书缺少书源引用，暂时无法打开。");
      return;
    }
    setSelectedBook(book);
    setBookDetail(null);
    setChapters([]);
    setChapterQuery("");
    setCatalogError("");
    setError("");
    setNotice("");
    setActiveView("detail");
    setBusy("detail");
    const requestId = ++requestSequence.current;
    const detailRequest = requestBookSource(scopedAccountKey, { action: "detail", token, book: { ...book, ref } });
    const hasBookTitle = Boolean(textValue(book?.title, book?.bookName, book?.name));
    const catalogRequest = hasBookTitle
      ? requestBookSource(scopedAccountKey, { action: "catalog", token, book: { ...book, ref, title: itemTitle(book) } })
      : detailRequest.then((value) => {
        const detailedBook = value?.book || value?.detail || value?.item || value;
        return requestBookSource(scopedAccountKey, {
          action: "catalog",
          token,
          book: { ...book, ...detailedBook, ref, title: itemTitle(detailedBook) || itemTitle(book) },
        });
      });
    const [detailResult, catalogResult] = await Promise.allSettled([detailRequest, catalogRequest]);
    if (!isCurrentRequest(requestId)) return;
    const expiredResult = [detailResult, catalogResult].find((result) => result.status === "rejected" && result.reason?.code === "BOOK_SOURCE_SESSION_EXPIRED");
    if (expiredResult) {
      handleRequestError(expiredResult.reason);
      return;
    }
    let detailedBook = book;
    if (detailResult.status === "fulfilled") {
      const value = detailResult.value;
      detailedBook = { ...book, ...(value?.book || value?.detail || value?.item || value), ref };
      setBookDetail(detailedBook);
    } else {
      setError(detailResult.reason?.message || "书籍详情加载失败，请重试。");
    }
    if (catalogResult.status === "fulfilled") {
      const nextChapters = arrayFrom(catalogResult.value, ["chapters", "catalog", "items", "list"]);
      setChapters(nextChapters);
      const resumeIndex = resume ? resumeChapterIndex(book, nextChapters) : -1;
      if (resumeIndex >= 0) {
        const pageIndex = book.lastReadChapterIndex === resumeIndex && Number.isSafeInteger(book.lastReadPageIndex) && book.lastReadPageIndex >= 0 ? book.lastReadPageIndex : 0;
        await openChapter(nextChapters[resumeIndex], resumeIndex, detailedBook, pageIndex);
        return;
      }
    } else {
      setCatalogError(catalogResult.reason?.message || "目录暂时无法加载。");
    }
    setBusy("");
  }

  async function openChapter(chapter, index, sourceBook = bookDetail || selectedBook, pageIndex = 0) {
    const requestId = ++requestSequence.current;
    setActiveChapter(chapter);
    setActiveChapterIndex(index);
    setChapterContent("");
    setReaderInitialPage(pageIndex);
    setError("");
    setNotice("");
    setActiveView("reader");
    if (!canReadChapter(chapter)) {
      setBusy("");
      setNotice(chapterRestrictionMessage(chapter));
      return;
    }
    const chapterSourceRef = chapterRef(chapter);
    if (!chapterSourceRef) {
      setError("章节缺少书源引用，无法读取这一章。");
      return;
    }
    setBusy("content");
    try {
      const currentBook = sourceBook ? { ...sourceBook, ref: itemRef(sourceBook), title: itemTitle(sourceBook) } : null;
      const data = await requestBookSource(scopedAccountKey, { action: "content", token, bookRef: currentBook, chapterRef: chapterSourceRef });
      if (!isCurrentRequest(requestId)) return;
      const content = contentText(data);
      if (!content) throw new Error("这一章暂时没有可显示的正文。");
      setChapterContent(content);
      onProgress?.({
        sourceRef: currentBook?.ref,
        chapterIndex: index,
        ...(pageIndex >= 0 ? { pageIndex } : {}),
        title: textValue(data?.title, data?.chapterTitle) || chapterTitle(chapter, index),
      });
    } catch (requestError) {
      if (isCurrentRequest(requestId)) handleRequestError(requestError, "正文加载失败，请稍后重试。");
    } finally {
      if (isCurrentRequest(requestId)) setBusy("");
    }
  }

  function openAdjacentChapter(offset) {
    const nextIndex = activeChapterIndex + offset;
    const nextChapter = chapters[nextIndex];
    if (!nextChapter) return;
    openChapter(nextChapter, nextIndex, bookDetail || selectedBook, offset < 0 ? -1 : 0);
  }

  function saveReaderPage(pageIndex) {
    if (currentAccountRef.current !== scopedAccountKey || activeView !== "reader" || busy || !chapterContent || !Number.isSafeInteger(pageIndex) || pageIndex < 0) return;
    onProgress?.({ sourceRef: itemRef(bookDetail || selectedBook), chapterIndex: activeChapterIndex, pageIndex });
  }

  function saveReaderTime(seconds) {
    if (currentAccountRef.current !== scopedAccountKey) return;
    onReadTime?.({ sourceRef: itemRef(bookDetail || selectedBook), seconds });
  }

  function showCatalog() {
    requestSequence.current += 1;
    setActiveView("detail");
    setBusy("");
    setChapterContent("");
    setError("");
    setNotice("");
    setChapterQuery("");
  }

  function jumpToChapter(event) {
    event.preventDefault();
    const match = matchingChapters(chapters, chapterQuery).find(({ chapter }) => chapter?.isVolume !== true);
    if (match) openChapter(match.chapter, match.index);
  }

  async function addSelectedBook() {
    const sample = chapters.find(canReadChapter);
    if (!selectedBook || !sample || busy || typeof onAddBook !== "function") return;
    const detail = bookDetail || selectedBook;
    const title = itemTitle(detail) !== "未命名书籍" ? itemTitle(detail) : itemTitle(selectedBook);
    const author = itemAuthor(detail) || itemAuthor(selectedBook);
    if (linkBook && (plainBookTitle(title).toLowerCase() !== plainBookTitle(linkBook.title).toLowerCase() || (linkBook.author && plainBookTitle(author).toLowerCase() !== plainBookTitle(linkBook.author).toLowerCase()))) {
      setError("书名或作者与书架记录不符，请返回选择其他版本。");
      return;
    }
    const requestId = ++requestSequence.current;
    const ref = itemRef(selectedBook);
    setError("");
    setBusy("verify");
    try {
      const data = await requestBookSource(scopedAccountKey, { action: "content", token, bookRef: { ...detail, title, ref }, chapterRef: chapterRef(sample) });
      if (!isCurrentRequest(requestId)) return;
      if (!contentText(data).trim()) throw new Error("这一版本没有返回正文，请选其他版本或重试。");
      const problem = onAddBook({ sourceRef: ref, title, author, coverUrl: displayCover, coverSource: displayChoice?.source, category: textValue(detail?.category, detail?.type, selectedBook?.category, selectedBook?.type), intro: itemDescription(detail) || itemDescription(selectedBook), totalChapters: chapters.length });
      if (problem) setError(problem);
    } catch (requestError) {
      if (isCurrentRequest(requestId)) handleRequestError(requestError, "无法确认正文，请稍后重试。");
    } finally {
      if (isCurrentRequest(requestId)) setBusy("");
    }
  }

  searchBooksRef.current = searchBooks;
  openBookRef.current = openBook;

  useEffect(() => {
    if (!initialBookRef) {
      lastInitialBookSignature.current = "";
      return;
    }
    if (!token || sessionAccountKey !== scopedAccountKey || lastInitialBookSignature.current === initialBookSignature) return;
    if (linkBook) {
      lastInitialBookSignature.current = initialBookSignature;
      setKeyword(linkBook.title);
      searchBooksRef.current(linkBook.title);
      return;
    }
    const sourceRef = initialBookRef?.sourceRef || itemRef(initialBookRef) || initialBookRef;
    if (!sourceRef || typeof sourceRef !== "object" || !sourceRef.source || !(sourceRef.book_id || sourceRef.bookId)) return;
    lastInitialBookSignature.current = initialBookSignature;
    const book = initialBookRef?.sourceRef
      ? { ...initialBookRef, ref: sourceRef }
      : itemRef(initialBookRef)
        ? { ...initialBookRef, ref: sourceRef }
        : { ref: sourceRef };
    openBookRef.current?.(book, shelfMode);
  }, [initialBookRef, initialBookSignature, scopedAccountKey, sessionAccountKey, token, shelfMode, linkBook]);

  const displayBook = bookDetail || selectedBook;
  const displayBookTitle = displayBook ? itemTitle(displayBook) : "";
  const displayKey = selectedBook && searchBookKey(selectedBook);
  const displayChoice = coverChoices[displayKey];
  const savedBook = savedByRef.get(displayKey);
  const displayCover = displayChoice?.coverUrl || itemCover(savedBook) || itemCover(displayBook) || itemCover(selectedBook);
  const activeChapterTitle = activeChapter ? chapterTitle(activeChapter, activeChapterIndex) : "";
  const results = useMemo(() => {
    const list = matchingBooks(searchResult, exactOnly);
    if (!linkBook?.author) return list;
    const author = plainBookTitle(linkBook.author).toLowerCase();
    return list.filter((book) => !itemAuthor(book) || plainBookTitle(itemAuthor(book)).toLowerCase() === author);
  }, [searchResult, exactOnly, linkBook]);
  let emptyTitle = "从书名开始搜索";
  if (searchResult) {
    if (linkBook) emptyTitle = searchResult.nextPage ? "已查结果中没有匹配的版本" : "没有找到匹配的版本";
    else if (exactOnly) emptyTitle = searchResult.nextPage ? "已查结果中没有同名书" : "没有找到同名书";
    else emptyTitle = searchResult.nextPage ? "本页没有可显示的书籍" : "没有找到相关书籍";
  }
  const moreError = activeView === "search" && searchResult?.nextPage && error;
  const visibleChapters = useMemo(() => matchingChapters(chapters, chapterQuery), [chapters, chapterQuery]);

  if (sessionAccountKey !== scopedAccountKey) return <section className={styles.browser} aria-label="书源搜索"><div className={styles.loadingPanel}>正在恢复书源会话…</div></section>;

  return (
    <section className={styles.browser} aria-label="书源搜索与阅读">
      <header className={styles.header}>
        <div className={styles.headerMark}><Icon name="book" /></div>
        <div className={styles.headerCopy}>
          <h2>{linkBook ? "关联书源正文" : shelfMode ? "书架阅读" : "书源搜索"}</h2>
          <p>{linkBook ? `《${linkBook.title}》${linkBook.author ? ` · ${linkBook.author}` : ""}` : shelfMode ? "接着上次读到的地方，翻开下一页" : "当前搜索书山小说库"}</p>
        </div>
        {token && <button type="button" className={styles.logoutButton} onClick={logout}>退出书源</button>}
      </header>

      {(shelfMode || linkBook) && <BackButton onClick={onClose}>返回我的书架</BackButton>}
      {error && !moreError && <p className={styles.errorMessage} role="alert">{error}</p>}
      {notice && <p className={styles.noticeMessage} role="status">{notice}</p>}

      {!token ? (
        <form className={styles.loginPanel} onSubmit={handleLogin}>
          <div className={styles.panelHeading}><strong>登录书源账号</strong><span>本机保留登录状态，不保存密码；重新打开会自动恢复</span></div>
          <label>邮箱<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="username" required maxLength={160} placeholder="输入书源账号邮箱" /></label>
          <label>密码<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required maxLength={160} placeholder="输入书源账号密码" /></label>
          <button type="submit" className={styles.primaryButton} disabled={busy === "login"}>
            {busy === "login" ? <><span className={styles.spinner} aria-hidden="true" />正在登录</> : "登录并继续"}
          </button>
        </form>
      ) : (
        <>
          {!shelfMode && !linkBook && <form className={styles.searchPanel} role="search" onSubmit={(event) => { event.preventDefault(); searchBooks(keyword); }}>
            <div className={styles.searchField}>
              <Icon name="search" />
              <input type="search" value={keyword} onChange={(event) => editKeyword(event.target.value)} maxLength={100} placeholder={exactOnly ? "输入完整书名" : "输入书名或关键词"} aria-label="搜索小说书名" enterKeyHint="search" />
              {keyword && <button type="button" className={styles.clearSearch} aria-label="清除搜索内容" onClick={() => editKeyword("")}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5.5 5.5 9 9m0-9-9 9" /></svg></button>}
            </div>
            <button type="submit" className={styles.primaryButton} disabled={busy === "search"}>
              {busy === "search" ? <><span className={styles.spinner} aria-hidden="true" />搜索中</> : "搜索小说"}
            </button>
          </form>}

          {!shelfMode && activeView === "search" && <div className={styles.resultsView}>
            {!linkBook && <div className={styles.matchOptions} role="group" aria-label="搜索匹配方式">
              <button type="button" aria-pressed={exactOnly} onClick={() => setExactOnly(true)}>只看同名</button>
              <button type="button" aria-pressed={!exactOnly} onClick={() => setExactOnly(false)}>全部结果</button>
            </div>}
            {results.length ? <>
              <div className={styles.sectionHeading}><strong>搜索结果</strong><span role="status">已显示 {results.length} 本</span></div>
              <div className={styles.resultList}>
                {results.map((book) => {
                  const key = searchBookKey(book);
                  const cover = coverChoices[key]?.coverUrl || itemCover(savedByRef.get(key)) || itemCover(book);
                  return <button type="button" className={styles.resultItem} key={searchBookKey(book)} onClick={() => openBook(book)} disabled={busy === "detail"}>
                    <span className={styles.resultCover}>
                      <SourceCover key={cover} url={cover} />
                    </span>
                    <span className={styles.resultCopy}><strong>{itemTitle(book)}</strong><span>{itemAuthor(book) || "作者未收录"}</span><small>{textValue(book?.latestChapterTitle, book?.latestChapter, book?.lastChapter, book?.lastChapterName, book?.category) || "查看书籍详情与目录"}</small></span>
                    <span className={styles.resultArrow} aria-hidden="true">›</span>
                  </button>;
                })}
              </div>
            </> : busy === "search" ? <div className={styles.loadingPanel}><span className={styles.spinner} aria-hidden="true" />正在查询书源…</div> : <div className={styles.emptyPanel}>
              <span className={styles.emptyMark}><Icon name="search" /></span>
              <strong role="status">{emptyTitle}</strong>
              {!linkBook && searchResult?.items.length > 0 && exactOnly && <p>切到“全部结果”可查看其他书名。</p>}
              {!linkBook && searchResult && !searchResult.items.length && !searchResult.nextPage && <p>可以换个关键词，在“全部结果”里查找。</p>}
              {linkBook && error && !searchResult && <button type="button" className={styles.searchAction} onClick={() => searchBooks(linkBook.title)}>重新查找正文</button>}
            </div>}
            {moreError && <p className={styles.errorMessage} role="alert">{error}</p>}
            {searchResult?.nextPage ? <button type="button" className={styles.searchAction} disabled={busy === "more"} onClick={() => searchBooks(searchResult.keyword, searchResult.nextPage)}>
              {busy === "more" ? "正在加载…" : moreError ? "重试加载更多" : "加载更多"}
            </button> : results.length > 0 && <p className={styles.searchEnd} role="status">{searchResult.page === 1000 ? "已到书源页数上限" : "没有更多结果了"}</p>}
          </div>}

          {activeView === "detail" && <div className={styles.detailView}>
            {!shelfMode && <BackButton onClick={() => { requestSequence.current += 1; setBusy(""); setActiveView("search"); setError(""); setNotice(""); }}>返回搜索结果</BackButton>}
            {busy === "detail" && !displayBook && <div className={styles.loadingPanel}><span className={styles.spinner} aria-hidden="true" />正在获取书籍信息…</div>}
            {displayBook && <>
              <article className={styles.detailCard}>
                <div className={styles.detailCover}><SourceCover key={displayCover} url={displayCover} /></div>
                <div className={styles.detailCopy}>
                  <h3>{displayBookTitle}</h3>
                  <p className={styles.byline}>{itemAuthor(displayBook) || "作者未收录"}</p>
                  <div className={styles.bookMeta}><span>{textValue(displayBook?.category, displayBook?.type) || "小说"}</span><span>{textValue(displayBook?.wordCount, displayBook?.size, displayBook?.words) || "连载中"}</span><span>{chapters.length ? `${chapters.length} 章` : busy === "detail" ? "目录加载中" : "暂无目录"}</span></div>
                  {itemDescription(displayBook) && <p className={styles.description}>{itemDescription(displayBook)}</p>}
                  {!shelfMode && <button type="button" className={styles.addButton} onClick={addSelectedBook} disabled={Boolean(busy) || !chapters.some(canReadChapter)}>{busy === "verify" ? "正在验证正文…" : busy === "detail" ? "正在检查目录…" : !chapters.some(canReadChapter) ? "暂无可验证的正文" : linkBook ? "关联到这本书" : "加入书架"}</button>}
                </div>
                <BookCoverPicker key={displayKey} disabled={Boolean(busy)} book={{ title: displayBookTitle, author: itemAuthor(displayBook) || itemAuthor(selectedBook), coverUrl: displayCover }} onSelect={candidate => {
                  setCoverChoices(current => ({ ...current, [displayKey]: candidate }));
                  if (savedBook) onSaveCover?.(savedBook.id, candidate);
                }} />
              </article>
              <div className={styles.catalogPanel}>
                <div className={styles.sectionHeading}><strong>章节目录</strong><span>{chapters.length ? chapterQuery.trim() ? `找到 ${visibleChapters.length} 章 / 共 ${chapters.length} 章` : `${chapters.length} 章` : ""}</span></div>
                {chapters.length > 0 && <form className={styles.searchPanel} role="search" aria-label="搜索章节" onSubmit={jumpToChapter}>
                  <div className={styles.searchField}>
                    <Icon name="search" />
                    <input type="search" value={chapterQuery} onChange={(event) => setChapterQuery(event.target.value)} maxLength={100} placeholder="搜索章节名，快速跳转" aria-label="搜索章节名" enterKeyHint="go" />
                    {chapterQuery && <button type="button" className={styles.clearSearch} aria-label="清除章节搜索" onClick={() => setChapterQuery("")}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5.5 5.5 9 9m0-9-9 9" /></svg></button>}
                  </div>
                  <button type="submit" className={styles.primaryButton} disabled={!visibleChapters.some(({ chapter }) => chapter?.isVolume !== true)}>跳转</button>
                </form>}
                {catalogError ? <><p className={styles.inlineError} role="alert">{catalogError}</p><button type="button" className={styles.catalogLink} onClick={() => openBook(selectedBook)}>重新加载目录</button></> : busy === "detail" && !chapters.length ? <div className={styles.catalogLoading}><span className={styles.spinner} aria-hidden="true" />正在加载目录…</div> : visibleChapters.length ? <ol className={styles.chapterList}>
                  {visibleChapters.map(({ chapter, index }) => {
                    const restricted = !canReadChapter(chapter);
                    return <li key={`${JSON.stringify(chapterRef(chapter))}-${index}`}>
                      <button type="button" className={styles.chapterButton} onClick={() => openChapter(chapter, index)}>
                        <span className={styles.chapterNumber}>{String(index + 1).padStart(2, "0")}</span>
                        <span className={styles.chapterName}>{chapterTitle(chapter, index)}</span>
                        {restricted ? <span className={styles.lockLabel}><Icon name="lock" />{chapterRestrictionLabel(chapter)}</span> : <span className={styles.chapterArrow} aria-hidden="true">›</span>}
                      </button>
                    </li>;
                  })}
                </ol> : <p className={styles.catalogEmpty}>{chapterQuery.trim() ? "没有找到相关章节，换个关键词或清空搜索试试。" : "暂无可显示的目录。"}</p>}
              </div>
            </>}
          </div>}

          {activeView === "reader" && <BookReader
            bookTitle={displayBookTitle}
            chapterTitle={activeChapterTitle}
            chapterIndex={activeChapterIndex}
            chapterCount={chapters.length}
            content={chapterContent}
            loading={busy === "content"}
            error={error}
            notice={notice}
            onRetry={() => activeChapter && openChapter(activeChapter, activeChapterIndex, displayBook, readerInitialPage)}
            onCatalog={showCatalog}
            onClose={shelfMode ? onClose : showCatalog}
            onChapterChange={openAdjacentChapter}
            onReadTime={saveReaderTime}
            initialPage={readerInitialPage}
            onPageChange={saveReaderPage}
          />}
        </>
      )}
      {!shelfMode && activeView === "search" && <ZLibrarySearch key={scopedAccountKey} accountKey={scopedAccountKey} title={linkBook?.title || keyword} onTitleChange={linkBook ? undefined : editKeyword} />}
    </section>
  );
}
