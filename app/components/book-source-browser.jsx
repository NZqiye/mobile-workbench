"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import styles from "./book-source-browser.module.css";

const API_PATH = "/api/book-source";

function textValue(...values) {
  const value = values.find((item) => typeof item === "string" && item.trim());
  return value ? value.trim() : "";
}

function itemRef(item) {
  return item?.ref && typeof item.ref === "object" ? item.ref : null;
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

function canReadChapter(chapter) {
  const ref = itemRef(chapter);
  return chapter?.isPay === false
    && chapter?.isVip === false
    && chapter?.isVolume !== true
    && typeof ref?.item_id === "string"
    && Boolean(ref.item_id)
    && typeof ref?.content_md5 === "string"
    && Boolean(ref.content_md5)
    && Number.isSafeInteger(ref.chapter_index)
    && ref.chapter_index >= 0;
}

function chapterRestrictionLabel(chapter) {
  if (chapter?.isVolume === true) return "目录项";
  if (chapter?.isPay === true || chapter?.isVip === true) return "付费";
  const ref = itemRef(chapter);
  if (chapter?.isPay === false && chapter?.isVip === false && (!ref?.item_id || !ref?.content_md5 || !Number.isSafeInteger(ref?.chapter_index))) return "信息不全";
  return "未验证";
}

function chapterRestrictionMessage(chapter) {
  if (chapter?.isVolume === true) return "这是卷标题，不是可阅读章节。";
  if (chapter?.isPay === true || chapter?.isVip === true) return "该章节标记为付费或 VIP 内容，当前不提供阅读。";
  const ref = itemRef(chapter);
  if (chapter?.isPay === false && chapter?.isVip === false && (!ref?.item_id || !ref?.content_md5 || !Number.isSafeInteger(ref?.chapter_index))) return "书源缺少完整的章节校验信息，暂时无法安全读取正文。";
  return "书源没有确认该章节为免费内容，出于安全考虑未请求正文。";
}

function contentText(value) {
  if (typeof value === "string") return value;
  return textValue(value?.content, value?.text, value?.body, value?.chapterContent, value?.data);
}

function deviceIdFor(accountKey) {
  const storageKey = `book-source-device:${accountKey}`;
  let deviceId = window.sessionStorage.getItem(storageKey);
  if (!deviceId) {
    deviceId = typeof crypto?.randomUUID === "function"
      ? crypto.randomUUID()
      : `reader-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    window.sessionStorage.setItem(storageKey, deviceId);
  }
  return deviceId;
}

async function requestBookSource(accountKey, payload) {
  const requestPayload = payload.action === "login"
    ? payload
    : { ...payload, deviceId: deviceIdFor(accountKey) };
  const response = await fetch(API_PATH, {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    headers: {
      "content-type": "application/json",
      "x-workbench-account": accountKey,
    },
    body: JSON.stringify(requestPayload),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "书源暂时无法连接，请稍后再试。");
  return result.data;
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

export default function BookSourceBrowser({ onAddBook, onProgress, accountKey = "default", initialBookRef = null }) {
  const scopedAccountKey = String(accountKey || "default");
  const tokenStorageKey = useMemo(() => `book-source-token:${scopedAccountKey}`, [scopedAccountKey]);
  const initialBookSignature = JSON.stringify(initialBookRef || null);
  const lastInitialBookSignature = useRef("");
  const openBookRef = useRef(null);
  const [token, setToken] = useState("");
  const [sessionAccountKey, setSessionAccountKey] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [keyword, setKeyword] = useState("");
  const [activeView, setActiveView] = useState("search");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [results, setResults] = useState([]);
  const [selectedBook, setSelectedBook] = useState(null);
  const [bookDetail, setBookDetail] = useState(null);
  const [chapters, setChapters] = useState([]);
  const [catalogError, setCatalogError] = useState("");
  const [activeChapter, setActiveChapter] = useState(null);
  const [activeChapterIndex, setActiveChapterIndex] = useState(-1);
  const [chapterContent, setChapterContent] = useState("");

  useEffect(() => {
    setToken(window.sessionStorage.getItem(tokenStorageKey) || "");
    setSessionAccountKey(scopedAccountKey);
    setEmail("");
    setPassword("");
    setKeyword("");
    setActiveView("search");
    setBusy("");
    setError("");
    setNotice("");
    setResults([]);
    setSelectedBook(null);
    setBookDetail(null);
    setChapters([]);
    setCatalogError("");
    setActiveChapter(null);
    setActiveChapterIndex(-1);
    setChapterContent("");
  }, [tokenStorageKey, scopedAccountKey]);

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
    try {
      const data = await requestBookSource(scopedAccountKey, {
        action: "login",
        email: normalizedEmail,
        password,
        deviceId: deviceIdFor(scopedAccountKey),
      });
      const nextToken = textValue(data?.token, data?.accessToken, data?.sessionToken);
      if (!nextToken) throw new Error("登录没有返回可用会话，请检查账号后重试。");
      window.sessionStorage.setItem(tokenStorageKey, nextToken);
      setToken(nextToken);
      setEmail("");
      setPassword("");
      setNotice("已登录书源，可以开始搜索小说。");
    } catch (requestError) {
      setError(requestError.message || "登录失败，请检查网络后重试。");
    } finally {
      setBusy("");
    }
  }

  function logout() {
    window.sessionStorage.removeItem(tokenStorageKey);
    setToken("");
    setResults([]);
    setSelectedBook(null);
    setBookDetail(null);
    setChapters([]);
    setActiveChapter(null);
    setActiveChapterIndex(-1);
    setChapterContent("");
    setActiveView("search");
    setNotice("");
    setError("");
  }

  async function searchBooks(event) {
    event.preventDefault();
    const searchTerm = keyword.trim();
    if (!searchTerm) {
      setError("输入书名后即可搜索。");
      return;
    }
    setError("");
    setNotice("");
    setBusy("search");
    setSelectedBook(null);
    setResults([]);
    setActiveView("search");
    try {
      const data = await requestBookSource(scopedAccountKey, { action: "search", token, keyword: searchTerm });
      setResults(arrayFrom(data, ["books", "items", "results", "list"]));
    } catch (requestError) {
      setResults([]);
      setError(requestError.message || "搜索失败，请稍后重试。");
    } finally {
      setBusy("");
    }
  }

  async function openBook(book) {
    const ref = itemRef(book);
    if (!ref) {
      setError("这本书缺少书源引用，暂时无法打开。");
      return;
    }
    setSelectedBook(book);
    setBookDetail(null);
    setChapters([]);
    setCatalogError("");
    setError("");
    setNotice("");
    setActiveView("detail");
    setBusy("detail");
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
    if (detailResult.status === "fulfilled") {
      const value = detailResult.value;
      setBookDetail(value?.book || value?.detail || value?.item || value);
    } else {
      setError(detailResult.reason?.message || "书籍详情加载失败，请重试。");
    }
    if (catalogResult.status === "fulfilled") {
      setChapters(arrayFrom(catalogResult.value, ["chapters", "catalog", "items", "list"]));
    } else {
      setCatalogError(catalogResult.reason?.message || "目录暂时无法加载。");
    }
    setBusy("");
  }

  async function openChapter(chapter, index) {
    setActiveChapter(chapter);
    setActiveChapterIndex(index);
    setChapterContent("");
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
      const sourceBook = bookDetail || selectedBook;
      const currentBook = sourceBook ? { ...sourceBook, ref: itemRef(sourceBook), title: displayBookTitle } : null;
      const data = await requestBookSource(scopedAccountKey, { action: "content", token, bookRef: currentBook, chapterRef: chapterSourceRef });
      const content = contentText(data);
      if (!content) throw new Error("这一章暂时没有可显示的正文。");
      setChapterContent(content);
      onProgress?.({
        sourceRef: currentBook?.ref,
        chapterIndex: chapterSourceRef.chapter_index,
        title: textValue(data?.title, data?.chapterTitle) || chapterTitle(chapter, index),
      });
    } catch (requestError) {
      setError(requestError.message || "正文加载失败，请稍后重试。");
    } finally {
      setBusy("");
    }
  }

  function openAdjacentChapter(offset) {
    const nextIndex = activeChapterIndex + offset;
    const nextChapter = chapters[nextIndex];
    if (!nextChapter) return;
    openChapter(nextChapter, nextIndex);
  }

  function addSelectedBook() {
    if (!selectedBook || typeof onAddBook !== "function") return;
    const detail = bookDetail || selectedBook;
    const title = itemTitle(detail) !== "未命名书籍" ? itemTitle(detail) : itemTitle(selectedBook);
    onAddBook({
      sourceProvider: "shushan",
      sourceRef: itemRef(selectedBook),
      title,
      author: itemAuthor(detail) || itemAuthor(selectedBook),
      coverUrl: itemCover(detail) || itemCover(selectedBook),
      category: textValue(detail?.category, detail?.type, selectedBook?.category, selectedBook?.type),
      intro: itemDescription(detail) || itemDescription(selectedBook),
      totalChapters: chapters.length,
    });
    setNotice(`《${title}》已加入书架。`);
  }

  openBookRef.current = openBook;

  useEffect(() => {
    if (!initialBookRef) {
      lastInitialBookSignature.current = "";
      return;
    }
    if (!token || sessionAccountKey !== scopedAccountKey || lastInitialBookSignature.current === initialBookSignature) return;
    const sourceRef = initialBookRef?.sourceRef || itemRef(initialBookRef) || initialBookRef;
    if (!sourceRef || typeof sourceRef !== "object" || !sourceRef.source || !(sourceRef.book_id || sourceRef.bookId)) return;
    lastInitialBookSignature.current = initialBookSignature;
    const book = initialBookRef?.sourceRef
      ? { ...initialBookRef, ref: sourceRef }
      : itemRef(initialBookRef)
        ? { ...initialBookRef, ref: sourceRef }
        : { ref: sourceRef };
    openBookRef.current?.(book);
  }, [initialBookRef, initialBookSignature, scopedAccountKey, sessionAccountKey, token]);

  const displayBook = bookDetail || selectedBook;
  const displayBookTitle = displayBook ? itemTitle(displayBook) : "";
  const activeChapterTitle = activeChapter ? chapterTitle(activeChapter, activeChapterIndex) : "";

  if (sessionAccountKey !== scopedAccountKey) return <section className={styles.browser} aria-label="书源搜索"><div className={styles.loadingPanel}>正在恢复书源会话…</div></section>;

  return (
    <section className={styles.browser} aria-label="书源搜索与阅读">
      <header className={styles.header}>
        <div className={styles.headerMark}><Icon name="book" /></div>
        <div className={styles.headerCopy}>
          <h2>书源搜索</h2>
          <p>搜索、查看目录，并在书屋内阅读</p>
        </div>
        {token && <button type="button" className={styles.logoutButton} onClick={logout}>退出书源</button>}
      </header>

      {error && <p className={styles.errorMessage} role="alert">{error}</p>}
      {notice && <p className={styles.noticeMessage} role="status">{notice}</p>}

      {!token ? (
        <form className={styles.loginPanel} onSubmit={handleLogin}>
          <div className={styles.panelHeading}><strong>登录书源账号</strong><span>账号仅用于本次连接，不会写入书架</span></div>
          <label>邮箱<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="username" required maxLength={160} placeholder="输入书源账号邮箱" /></label>
          <label>密码<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required maxLength={160} placeholder="输入书源账号密码" /></label>
          <button type="submit" className={styles.primaryButton} disabled={busy === "login"}>
            {busy === "login" ? <><span className={styles.spinner} aria-hidden="true" />正在登录</> : "登录并继续"}
          </button>
        </form>
      ) : (
        <>
          <form className={styles.searchPanel} role="search" onSubmit={searchBooks}>
            <div className={styles.searchField}><Icon name="search" /><input type="search" value={keyword} onChange={(event) => setKeyword(event.target.value)} maxLength={100} placeholder="搜索书名或作者" aria-label="搜索书名或作者" /></div>
            <button type="submit" className={styles.primaryButton} disabled={busy === "search"}>
              {busy === "search" ? <><span className={styles.spinner} aria-hidden="true" />搜索中</> : "搜索小说"}
            </button>
          </form>

          {activeView === "search" && <div className={styles.resultsView}>
            {results.length ? <>
              <div className={styles.sectionHeading}><strong>搜索结果</strong><span>{results.length} 本</span></div>
              <div className={styles.resultList}>
                {results.map((book, index) => {
                  const cover = itemCover(book);
                  return <button type="button" className={styles.resultItem} key={`${JSON.stringify(itemRef(book))}-${itemTitle(book)}-${index}`} onClick={() => openBook(book)} disabled={busy === "detail"}>
                    <span className={styles.resultCover}>
                      {cover ? <img src={cover} alt="" loading="lazy" /> : <Icon name="book" />}
                    </span>
                    <span className={styles.resultCopy}><strong>{itemTitle(book)}</strong><span>{itemAuthor(book) || "作者未收录"}</span><small>{textValue(book?.latestChapterTitle, book?.latestChapter, book?.lastChapter, book?.lastChapterName, book?.category) || "查看书籍详情与目录"}</small></span>
                    <span className={styles.resultArrow} aria-hidden="true">›</span>
                  </button>;
                })}
              </div>
            </> : busy === "search" ? <div className={styles.loadingPanel}><span className={styles.spinner} aria-hidden="true" />正在查询书源…</div> : <div className={styles.emptyPanel}><span className={styles.emptyMark}><Icon name="search" /></span><strong>{keyword.trim() ? "没有找到相关书籍" : "从书名开始搜索"}</strong><p>{keyword.trim() ? "换个关键词试试，书源结果会显示在这里。" : "输入小说名称，查看书籍信息和可阅读章节。"}</p></div>}
          </div>}

          {activeView === "detail" && <div className={styles.detailView}>
            <BackButton onClick={() => { setActiveView("search"); setError(""); setNotice(""); }}>返回搜索结果</BackButton>
            {busy === "detail" && !displayBook && <div className={styles.loadingPanel}><span className={styles.spinner} aria-hidden="true" />正在获取书籍信息…</div>}
            {displayBook && <>
              <article className={styles.detailCard}>
                <div className={styles.detailCover}>{itemCover(displayBook) ? <img src={itemCover(displayBook)} alt="" /> : <Icon name="book" />}</div>
                <div className={styles.detailCopy}>
                  <h3>{displayBookTitle}</h3>
                  <p className={styles.byline}>{itemAuthor(displayBook) || "作者未收录"}</p>
                  <div className={styles.bookMeta}><span>{textValue(displayBook?.category, displayBook?.type) || "小说"}</span><span>{textValue(displayBook?.wordCount, displayBook?.size, displayBook?.words) || "连载中"}</span><span>{chapters.length ? `${chapters.length} 章` : "目录加载中"}</span></div>
                  {itemDescription(displayBook) && <p className={styles.description}>{itemDescription(displayBook)}</p>}
                  <button type="button" className={styles.addButton} onClick={addSelectedBook} disabled={typeof onAddBook !== "function"}><span aria-hidden="true">＋</span>加入书架</button>
                </div>
              </article>
              <div className={styles.catalogPanel}>
                <div className={styles.sectionHeading}><strong>章节目录</strong><span>{chapters.length ? `${chapters.length} 章` : ""}</span></div>
                {catalogError ? <p className={styles.inlineError} role="alert">{catalogError}</p> : busy === "detail" && !chapters.length ? <div className={styles.catalogLoading}><span className={styles.spinner} aria-hidden="true" />正在加载目录…</div> : chapters.length ? <ol className={styles.chapterList}>
                  {chapters.map((chapter, index) => {
                    const restricted = !canReadChapter(chapter);
                    return <li key={`${JSON.stringify(chapterRef(chapter))}-${index}`}>
                      <button type="button" className={styles.chapterButton} onClick={() => openChapter(chapter, index)}>
                        <span className={styles.chapterNumber}>{String(index + 1).padStart(2, "0")}</span>
                        <span className={styles.chapterName}>{chapterTitle(chapter, index)}</span>
                        {restricted ? <span className={styles.lockLabel}><Icon name="lock" />{chapterRestrictionLabel(chapter)}</span> : <span className={styles.chapterArrow} aria-hidden="true">›</span>}
                      </button>
                    </li>;
                  })}
                </ol> : <p className={styles.catalogEmpty}>暂无可显示的目录。</p>}
              </div>
            </>}
          </div>}

          {activeView === "reader" && <div className={styles.readerView}>
            <div className={styles.readerToolbar}>
              <BackButton onClick={() => { setActiveView("detail"); setChapterContent(""); setError(""); setNotice(""); }}>返回目录</BackButton>
              <button type="button" className={styles.catalogLink} onClick={() => { setActiveView("detail"); setChapterContent(""); setError(""); setNotice(""); }}>章节目录</button>
            </div>
            <article className={styles.readerPanel}>
              <p className={styles.readerBookTitle}>{displayBookTitle}</p>
              <h3>{activeChapterTitle}</h3>
              {busy === "content" ? <div className={styles.readerLoading}><span className={styles.spinner} aria-hidden="true" />正在加载正文…</div> : notice ? <div className={styles.restrictedNotice}><Icon name="lock" /><strong>暂不可阅读</strong><p>{notice}</p></div> : error ? <div className={styles.readerError} role="alert"><p>{error}</p><button type="button" onClick={() => activeChapter && openChapter(activeChapter, activeChapterIndex)}>重新加载</button></div> : <div className={styles.chapterContent} aria-live="polite">{chapterContent}</div>}
              <nav className={styles.chapterNav} aria-label="章节翻页">
                <button type="button" onClick={() => openAdjacentChapter(-1)} disabled={activeChapterIndex <= 0}>上一章</button>
                <span>{activeChapterIndex >= 0 ? `${activeChapterIndex + 1} / ${chapters.length}` : ""}</span>
                <button type="button" onClick={() => openAdjacentChapter(1)} disabled={activeChapterIndex < 0 || activeChapterIndex >= chapters.length - 1}>下一章</button>
              </nav>
            </article>
          </div>}
        </>
      )}
    </section>
  );
}
