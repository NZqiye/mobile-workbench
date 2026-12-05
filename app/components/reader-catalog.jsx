"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { bookmarkMatchesPage, readReaderBookmarks, readerBookmarkStorageKey, resolveReaderBookmarkChapter, toggleReaderBookmark, writeReaderBookmarks } from "../../lib/reader-bookmarks";
import { matchingReaderChapters } from "../../lib/reader-catalog";
import styles from "./reader-catalog.module.css";

export function useReaderBookmarks(accountKey, bookKey) {
  const storageKey = bookKey ? readerBookmarkStorageKey(accountKey, bookKey) : "";
  const [saved, setSaved] = useState({ key: "", items: [], error: "" });
  useEffect(() => {
    if (!storageKey) return;
    try {
      setSaved({ key: storageKey, items: readReaderBookmarks(window.localStorage, storageKey), error: "" });
    } catch {
      setSaved({ key: storageKey, items: [], error: "无法读取本机书签。请检查浏览器是否允许保存数据。" });
    }
  }, [storageKey]);
  const ready = Boolean(storageKey && saved.key === storageKey);
  const bookmarks = ready ? saved.items : [];
  function save(items, message) {
    if (!ready) return "书签尚未读取完成，请稍后再试。";
    try {
      writeReaderBookmarks(window.localStorage, storageKey, items);
      setSaved({ key: storageKey, items, error: "" });
      return message;
    } catch {
      const error = "书签未保存，请检查本机存储空间或浏览器设置后重试。";
      setSaved(current => ({ ...current, error }));
      return error;
    }
  }
  return {
    bookmarks,
    ready,
    error: ready ? saved.error : "",
    hasBookmark: position => bookmarks.some(bookmark => bookmarkMatchesPage(bookmark, position)),
    toggleBookmark: position => save(toggleReaderBookmark(bookmarks, position), bookmarks.some(bookmark => bookmarkMatchesPage(bookmark, position)) ? "已移除书签" : "已添加书签，保存在本机"),
    deleteBookmark: id => save(bookmarks.filter(bookmark => bookmark.id !== id), "已删除书签"),
  };
}

function Icon({ name }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true">{name === "search" ? <><circle cx="10.8" cy="10.8" r="6.3" /><path d="m15.5 15.5 4.2 4.2" /></> : name === "bookmark" ? <path d="M6 4h12v17l-6-4-6 4z" /> : name === "trash" ? <><path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6m4-6v6" /></> : <><rect x="5" y="10" width="14" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></>}</svg>;
}

export default function ReaderCatalog({ chapters, activeChapterIndex = -1, bookmarks, bookmarkError, getChapterTitle, isChapterReadable, getChapterRestriction, onOpenChapter, onOpenBookmark, onDeleteBookmark, loading, error, onRetry, focusOnOpen = false }) {
  const [tab, setTab] = useState("catalog");
  const [query, setQuery] = useState("");
  const [locate, setLocate] = useState(0);
  const [collapsedVolumes, setCollapsedVolumes] = useState([]);
  const activeRef = useRef(null);
  const panelRef = useRef(null);
  const tabRefs = useRef([]);
  const id = useId();
  const chapterCount = chapters.filter(chapter => chapter?.isVolume !== true).length;
  const visibleChapters = useMemo(() => matchingReaderChapters(chapters, query, getChapterTitle, collapsedVolumes), [chapters, query, getChapterTitle, collapsedVolumes]);
  useEffect(() => {
    if (tab !== "catalog" || query.trim()) return;
    const frame = requestAnimationFrame(() => {
      const active = activeRef.current;
      const list = active?.closest("ol");
      if (list) list.scrollTo({ top: list.scrollTop + active.getBoundingClientRect().top - list.getBoundingClientRect().top - 12, behavior: "instant" });
    });
    return () => cancelAnimationFrame(frame);
  }, [tab, activeChapterIndex, chapters, query, locate, collapsedVolumes]);
  useEffect(() => {
    if (!focusOnOpen) return;
    const frame = requestAnimationFrame(() => {
      panelRef.current?.scrollIntoView({ block: "start", behavior: "instant" });
      if (window.innerHeight <= 480) {
        const target = tab === "catalog" ? activeRef.current : panelRef.current?.querySelector("ol > li");
        target?.scrollIntoView({ block: "nearest", behavior: "instant" });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [focusOnOpen, tab, locate]);
  useEffect(() => {
    if (focusOnOpen) panelRef.current?.focus({ preventScroll: true });
  }, [focusOnOpen]);
  function locateCurrent() {
    let volume = -1;
    for (let index = activeChapterIndex; index >= 0; index -= 1) {
      if (chapters[index]?.isVolume === true) { volume = index; break; }
    }
    setCollapsedVolumes(current => current.filter(index => index !== volume));
    setQuery("");
    setLocate(value => value + 1);
  }
  function changeTab(event, index) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === "Home" ? 0 : event.key === "End" ? 1 : 1 - index;
    setTab(next === 0 ? "catalog" : "bookmarks");
    tabRefs.current[next]?.focus();
  }
  function jumpToChapter(event) {
    event.preventDefault();
    const match = visibleChapters.find(({ chapter }) => chapter?.isVolume !== true);
    if (match) onOpenChapter(match.chapter, match.index);
  }
  return <section ref={panelRef} className={styles.panel} aria-label="目录与书签" tabIndex={-1}>
    <div className={styles.tabs} role="tablist" aria-label="阅读导航">
      {[{ key: "catalog", label: "目录", count: chapterCount }, { key: "bookmarks", label: "书签", count: bookmarks.length }].map((item, index) => <button key={item.key} ref={element => { tabRefs.current[index] = element; }} type="button" role="tab" id={`${id}-${item.key}-tab`} aria-controls={`${id}-${item.key}-panel`} aria-selected={tab === item.key} tabIndex={tab === item.key ? 0 : -1} onKeyDown={event => changeTab(event, index)} onClick={() => setTab(item.key)}>{item.label}<span>{item.count}</span></button>)}
    </div>
    {tab === "catalog" ? <div id={`${id}-catalog-panel`} role="tabpanel" aria-labelledby={`${id}-catalog-tab`} className={styles.tabPanel}>
      {chapters.length > 0 && <form className={styles.search} role="search" aria-label="搜索章节" onSubmit={jumpToChapter}>
        <div className={styles.searchField}><Icon name="search" /><input type="search" value={query} onChange={event => setQuery(event.target.value)} maxLength={100} placeholder="搜索章节名" aria-label="搜索章节名" enterKeyHint="go" />{query && <button type="button" className={styles.clear} aria-label="清除章节搜索" onClick={() => setQuery("")}>×</button>}</div>
        <button type="submit" className={styles.jump} disabled={!visibleChapters.some(({ chapter }) => chapter?.isVolume !== true)}>跳转</button>
      </form>}
      <div className={styles.listHeading}><span>{query.trim() ? `找到 ${visibleChapters.filter(({ chapter }) => chapter?.isVolume !== true).length} 章` : `共 ${chapterCount} 章`}</span>{activeChapterIndex >= 0 && chapters[activeChapterIndex] && <button type="button" onClick={locateCurrent}>定位当前章节</button>}</div>
      {error ? <div className={styles.empty}><p role="alert">{error}</p><button type="button" className={styles.jump} onClick={onRetry}>重新加载目录</button></div> : loading && !chapters.length ? <p className={styles.empty} role="status">正在加载目录…</p> : visibleChapters.length ? <ol className={styles.chapterList}>
        {visibleChapters.map(({ chapter, index }) => chapter?.isVolume === true ? <li className={styles.volume} key={index}><button type="button" aria-expanded={Boolean(query.trim()) || !collapsedVolumes.includes(index)} onClick={() => setCollapsedVolumes(current => current.includes(index) ? current.filter(volume => volume !== index) : [...current, index])}><span>{getChapterTitle(chapter, index)}</span><span aria-hidden="true">{collapsedVolumes.includes(index) && !query.trim() ? "+" : "−"}</span></button></li> : <li key={index}><button ref={index === activeChapterIndex ? activeRef : null} type="button" className={styles.chapter} aria-current={index === activeChapterIndex ? "location" : undefined} onClick={() => onOpenChapter(chapter, index)}><span className={styles.chapterTitle}>{getChapterTitle(chapter, index)}</span>{index === activeChapterIndex ? <span className={styles.current}>正在阅读</span> : isChapterReadable && !isChapterReadable(chapter) ? <span className={styles.restriction}><Icon name="lock" />{getChapterRestriction(chapter)}</span> : <span className={styles.arrow} aria-hidden="true">›</span>}</button></li>)}
      </ol> : <p className={styles.empty}>{query.trim() ? "没有找到相关章节，换个关键词试试。" : "暂无可显示的目录。"}</p>}
    </div> : <div id={`${id}-bookmarks-panel`} role="tabpanel" aria-labelledby={`${id}-bookmarks-tab`} className={styles.tabPanel}>
      <p className={styles.localNote}>书签保存在本机，按当前账号和书籍分别保存。</p>
      {bookmarkError && <p className={styles.error} role="alert">{bookmarkError}</p>}
      {bookmarks.length ? <ol className={styles.bookmarkList}>{bookmarks.map(bookmark => {
        const index = resolveReaderBookmarkChapter(bookmark, chapters);
        return <li className={styles.bookmarkRow} key={bookmark.id}><button type="button" className={styles.bookmark} disabled={index < 0} onClick={() => onOpenBookmark(bookmark, index)} aria-label={`跳转书签：${bookmark.title}，第 ${bookmark.pageIndex + 1} 页`}><Icon name="bookmark" /><span><strong>{bookmark.title}</strong><small>{index < 0 ? "目录已变更，原章节暂不可用" : `添加时第 ${bookmark.pageIndex + 1} 页`}{bookmark.createdAt && ` · ${new Date(bookmark.createdAt).toLocaleDateString("zh-CN")}`}</small>{bookmark.excerpt && <span className={styles.excerpt}>{bookmark.excerpt}</span>}</span></button><button type="button" className={styles.delete} onClick={() => onDeleteBookmark(bookmark.id)} aria-label={`删除书签：${bookmark.title}，第 ${bookmark.pageIndex + 1} 页`}><Icon name="trash" /></button></li>;
      })}</ol> : <div className={styles.empty}><Icon name="bookmark" /><strong>还没有书签</strong><p>阅读时点按顶部的书签按钮，就能记下这一页。</p></div>}
    </div>}
  </section>;
}
