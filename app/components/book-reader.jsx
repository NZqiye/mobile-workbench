"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { readerPageCount, readerPageIndex, resizedReaderPage, swipePageOffset } from "../../lib/book-pagination";
import { setNativeReaderFullscreen } from "../../lib/native-shell";
import { bundledAssetUrl } from "../../lib/bundled-assets";
import useReadingTimer from "./use-reading-timer";
import styles from "./book-reader.module.css";

const FONT_STORAGE_KEY = "qiye-book-reader-font-size";
const FONT_FAMILY_STORAGE_KEY = "qiye-book-reader-font-family";
const READER_FONTS = [
  { value: "sans", label: "黑体", family: 'system-ui, "Noto Sans SC", "Microsoft YaHei", sans-serif' },
  { value: "song", label: "宋体", family: '"Qiye Songti", "Songti SC", SimSun, serif', face: "Qiye Songti", file: "/reader/fonts/songti.woff2" },
  { value: "kai", label: "楷体", family: '"Qiye Kaiti", KaiTi, STKaiti, serif', face: "Qiye Kaiti", file: "/reader/fonts/kaiti.woff2" },
];
const PAGE_GAP = 40;
const PAGE_TURN_DURATION = 420;
const THEME_VARIABLES = ["--ios-ink", "--ios-muted", "--ios-panel", "--ios-panel-muted", "--ios-surface", "--ios-separator", "--ios-blue", "--ios-blue-soft", "--ink", "--muted", "--panel", "--line", "--theme-main", "--theme-soft"];

function Arrow({ direction }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d={direction === "left" ? "m14 5-7 7 7 7" : "m10 5 7 7-7 7"} /></svg>;
}

export default function BookReader({ bookTitle, chapterTitle, chapterIndex, chapterCount, content, loading, error, notice, onRetry, onCatalog, onClose, onChapterChange, onReadTime, initialPage = 0, initialOffset, onPageChange, onBookmark, bookmarkActive = false }) {
  const anchorRef = useRef(null);
  const readerRef = useRef(null);
  const viewportRef = useRef(null);
  const textRef = useRef(null);
  const gestureRef = useRef(null);
  const motionRef = useRef({ frame: 0, position: 0, velocity: 0 });
  const pageTurnRef = useRef(null);
  const layoutRef = useRef({ chapter: "", width: 0, height: 0, count: 1, fontSize: 20, initialPage: 0 });
  const pageRef = useRef(0);
  const callbacksRef = useRef({ onClose, onCatalog, onChapterChange, onPageChange });
  callbacksRef.current = { onClose, onCatalog, onChapterChange, onPageChange };
  const [portalRoot, setPortalRoot] = useState(null);
  const [fontSize, setFontSize] = useState(20);
  const [fontFamily, setFontFamily] = useState("sans");
  const [fontNotice, setFontNotice] = useState("");
  const [pageIndex, setPageIndex] = useState(0);
  const [pageCount, setPageCount] = useState(1);
  const [turning, setTurning] = useState(false);
  const [fullscreenAvailable, setFullscreenAvailable] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [bookmarkNotice, setBookmarkNotice] = useState("");
  const selectedFont = READER_FONTS.find(font => font.value === fontFamily);
  const ready = Boolean(content && !loading && !error && !notice);

  useReadingTimer({ active: Boolean(content && !loading && !error && !notice), onReadTime });

  useEffect(() => setBookmarkNotice(""), [chapterIndex, pageIndex]);

  const writePosition = useCallback((position) => {
    motionRef.current.position = position;
    if (textRef.current) textRef.current.style.transform = `translate3d(${position}px, 0, 0)`;
  }, []);

  const clearPageTurn = useCallback(() => {
    const turn = pageTurnRef.current;
    if (!turn) return;
    cancelAnimationFrame(turn.frame);
    turn.layer.remove();
    pageTurnRef.current = null;
    writePosition(turn.target);
    setTurning(false);
  }, [writePosition]);

  const stopMotion = useCallback(() => {
    cancelAnimationFrame(motionRef.current.frame);
    motionRef.current.frame = 0;
    clearPageTurn();
  }, [clearPageTurn]);

  const settlePosition = useCallback((target, velocity = motionRef.current.velocity) => {
    stopMotion();
    const motion = motionRef.current;
    motion.velocity = velocity;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      motion.velocity = 0;
      writePosition(target);
      return;
    }
    let previousTime = performance.now();
    const tick = (time) => {
      const elapsed = Math.min(1 / 30, (time - previousTime) / 1000);
      previousTime = time;
      motion.velocity += ((target - motion.position) * 240 - motion.velocity * 32) * elapsed;
      writePosition(motion.position + motion.velocity * elapsed);
      if (Math.abs(target - motion.position) < 0.5 && Math.abs(motion.velocity) < 5) {
        motion.velocity = 0;
        motion.frame = 0;
        writePosition(target);
      } else {
        motion.frame = requestAnimationFrame(tick);
      }
    };
    motion.frame = requestAnimationFrame(tick);
  }, [stopMotion, writePosition]);

  const pageAtOffset = useCallback((offset) => {
    const text = textRef.current;
    const node = text?.firstChild;
    if (!node?.length || !layoutRef.current.width) return 0;
    const range = document.createRange();
    const index = Math.max(0, Math.min(node.length - 1, offset));
    range.setStart(node, index);
    range.setEnd(node, index + 1);
    const bounds = range.getClientRects()[0];
    return bounds ? readerPageIndex(Math.floor((bounds.left - text.getBoundingClientRect().left + .5) / (layoutRef.current.width + PAGE_GAP)), layoutRef.current.count) : 0;
  }, []);

  const getPageOffset = useCallback((page) => {
    const length = textRef.current?.firstChild?.length || 0;
    if (page <= 0) return 0;
    if (page >= layoutRef.current.count) return length;
    let start = 0;
    let end = length;
    while (start < end) {
      const middle = Math.floor((start + end) / 2);
      if (pageAtOffset(middle) < page) start = middle + 1;
      else end = middle;
    }
    return start;
  }, [pageAtOffset]);

  const startPageTurn = useCallback((previousPage, nextPage, dragging = false) => {
    const viewport = viewportRef.current;
    const text = textRef.current;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (!viewport || !text || !layoutRef.current.width || reducedMotion.matches) return false;
    stopMotion();
    const backwards = nextPage < previousPage;
    const step = layoutRef.current.width + PAGE_GAP;
    const layer = document.createElement("div");
    layer.className = styles.pageTurn;
    layer.dataset.direction = backwards ? "previous" : "next";
    layer.setAttribute("aria-hidden", "true");
    const front = document.createElement("div");
    front.className = styles.turnFront;
    const snapshot = text.cloneNode(true);
    snapshot.removeAttribute("aria-label");
    snapshot.style.visibility = "visible";
    snapshot.style.transform = `translate3d(${-(backwards ? nextPage : previousPage) * step}px, 0, 0)`;
    front.appendChild(snapshot);
    const fold = document.createElement("div");
    fold.className = styles.turnFold;
    const back = document.createElement("div");
    back.className = styles.turnBack;
    const backSheet = document.createElement("div");
    backSheet.className = styles.turnBackSheet;
    backSheet.style.width = `${layoutRef.current.width}px`;
    backSheet.appendChild(snapshot.cloneNode(true));
    back.appendChild(backSheet);
    fold.appendChild(back);
    const shadow = document.createElement("div");
    shadow.className = styles.turnShadow;
    layer.appendChild(front);
    layer.appendChild(shadow);
    layer.appendChild(fold);
    const turn = { layer, frame: 0, target: -nextPage * step, nextPage, dragging, progress: 0 };
    pageTurnRef.current = turn;
    const draw = (progress) => {
      turn.progress = progress;
      const edge = backwards ? progress : 1 - progress;
      const curl = Math.sin(progress * Math.PI);
      front.style.clipPath = `inset(0 ${(1 - edge) * 100}% 0 0)`;
      backSheet.style.left = `${(edge - 1) * layoutRef.current.width}px`;
      layer.style.setProperty("--turn-edge", `${edge * layoutRef.current.width}px`);
      layer.style.setProperty("--turn-curl", String(curl));
      layer.style.setProperty("--turn-lean", `${(backwards ? 1 : -1) * curl * 1.2}deg`);
    };
    turn.draw = draw;
    draw(0);
    writePosition(-(backwards ? previousPage : nextPage) * step);
    viewport.appendChild(layer);
    setTurning(true);
    turn.finish = (commit) => {
      turn.dragging = false;
      const from = turn.progress;
      const to = commit ? 1 : 0;
      turn.target = -(commit ? nextPage : previousPage) * step;
      const startedAt = performance.now();
      const duration = PAGE_TURN_DURATION * Math.max(.25, Math.abs(to - from));
      const tick = (time) => {
        if (pageTurnRef.current !== turn) return;
        const progress = Math.min(1, Math.max(0, (time - startedAt) / duration));
        if (progress >= 1 || reducedMotion.matches) {
          clearPageTurn();
          return;
        }
        draw(from + (to - from) * (1 - (1 - progress) ** 3));
        turn.frame = requestAnimationFrame(tick);
      };
      turn.frame = requestAnimationFrame(tick);
    };
    if (!dragging) turn.finish(true);
    return true;
  }, [stopMotion, writePosition, clearPageTurn]);

  const selectPage = useCallback((nextPage, animate = true, velocity) => {
    const previousPage = pageRef.current;
    const page = readerPageIndex(nextPage, layoutRef.current.count);
    pageRef.current = page;
    setPageIndex(page);
    const position = -page * (layoutRef.current.width + PAGE_GAP);
    const dragTurn = pageTurnRef.current;
    if (animate && dragTurn?.dragging) {
      dragTurn.finish(page === dragTurn.nextPage);
      motionRef.current.velocity = 0;
    } else if (animate && page !== previousPage && startPageTurn(previousPage, page)) {
      motionRef.current.velocity = 0;
    } else if (animate) settlePosition(position, velocity);
    else {
      stopMotion();
      motionRef.current.velocity = 0;
      writePosition(position);
    }
    const textOffset = getPageOffset(page);
    layoutRef.current.textOffset = textOffset;
    callbacksRef.current.onPageChange?.(page, textOffset, getPageOffset(page + 1));
  }, [settlePosition, startPageTurn, stopMotion, writePosition, getPageOffset]);

  const turnPage = useCallback((offset, velocity) => {
    if (!ready || pageTurnRef.current) return;
    const nextPage = pageRef.current + offset;
    if (nextPage >= 0 && nextPage < layoutRef.current.count) {
      selectPage(nextPage, true, velocity);
      return;
    }
    settlePosition(-pageRef.current * (layoutRef.current.width + PAGE_GAP), velocity);
    if ((offset < 0 && chapterIndex > 0) || (offset > 0 && chapterIndex < chapterCount - 1)) callbacksRef.current.onChapterChange?.(offset);
  }, [ready, chapterIndex, chapterCount, selectPage, settlePosition]);

  useEffect(() => {
    const root = document.createElement("div");
    const theme = window.getComputedStyle(anchorRef.current);
    for (const variable of THEME_VARIABLES) {
      const value = theme.getPropertyValue(variable);
      if (value) root.style.setProperty(variable, value);
    }
    root.style.fontFamily = theme.fontFamily;
    root.style.colorScheme = theme.colorScheme;
    root.dataset.readerTheme = theme.colorScheme === "dark" ? "dark" : "paper";
    document.body.appendChild(root);
    const previousFocus = document.activeElement;
    const scrollPosition = { left: window.scrollX, top: window.scrollY };
    const properties = ["overflow", "position", "top", "left", "right", "width"];
    const previousStyle = properties.map(property => document.body.style[property]);
    const previousOverflow = document.documentElement.style.overflow;
    const siblings = Array.from(document.body.children).filter(element => element !== root).map(element => ({ element, inert: element.inert, hidden: element.getAttribute("aria-hidden") }));
    for (const { element } of siblings) {
      element.inert = true;
      element.setAttribute("aria-hidden", "true");
    }
    Object.assign(document.body.style, { overflow: "hidden", position: "fixed", top: `${-scrollPosition.top}px`, left: `${-scrollPosition.left}px`, right: "0", width: "100%" });
    document.documentElement.style.overflow = "hidden";
    const nativeFullscreen = setNativeReaderFullscreen(true);
    setFullscreenAvailable(!nativeFullscreen && typeof root.requestFullscreen === "function");
    const nativeReady = () => {
      if (setNativeReaderFullscreen(true)) setFullscreenAvailable(false);
    };
    try {
      const savedSize = Number(window.localStorage.getItem(FONT_STORAGE_KEY));
      if (savedSize >= 18 && savedSize <= 28) setFontSize(Math.round(savedSize));
      const savedFamily = window.localStorage.getItem(FONT_FAMILY_STORAGE_KEY);
      if (READER_FONTS.some(font => font.value === savedFamily)) setFontFamily(savedFamily);
    } catch {}
    const nativeBack = (event) => {
      event.preventDefault();
      (callbacksRef.current.onCatalog || callbacksRef.current.onClose)?.();
    };
    const fullscreenChanged = () => setFullscreen(document.fullscreenElement === root);
    window.addEventListener("qiye-reader-back", nativeBack);
    window.addEventListener("qiye-native-ready", nativeReady);
    document.addEventListener("fullscreenchange", fullscreenChanged);
    setPortalRoot(root);
    return () => {
      stopMotion();
      window.removeEventListener("qiye-reader-back", nativeBack);
      window.removeEventListener("qiye-native-ready", nativeReady);
      document.removeEventListener("fullscreenchange", fullscreenChanged);
      if (document.fullscreenElement === root) document.exitFullscreen?.().catch(() => {});
      setNativeReaderFullscreen(false);
      for (const { element, inert, hidden } of siblings) {
        element.inert = inert;
        if (hidden === null) element.removeAttribute("aria-hidden");
        else element.setAttribute("aria-hidden", hidden);
      }
      properties.forEach((property, index) => { document.body.style[property] = previousStyle[index]; });
      document.documentElement.style.overflow = previousOverflow;
      root.remove();
      window.scrollTo(scrollPosition.left, scrollPosition.top);
      previousFocus?.focus?.({ preventScroll: true });
    };
  }, [stopMotion]);

  useLayoutEffect(() => {
    if (portalRoot) readerRef.current?.focus({ preventScroll: true });
  }, [portalRoot]);

  useLayoutEffect(() => {
    if (!portalRoot || !ready) {
      stopMotion();
      gestureRef.current = null;
      return;
    }
    const viewport = viewportRef.current;
    const text = textRef.current;
    let active = true;
    const chapter = `${bookTitle}\u0000${chapterIndex}\u0000${chapterTitle}`;
    const measure = (force = false) => {
      if (!active) return;
      const width = viewport.clientWidth;
      const height = viewport.clientHeight;
      if (!width || !height) return;
      text.style.columnWidth = `${width}px`;
      const count = readerPageCount(text.scrollWidth, width, PAGE_GAP);
      const previous = layoutRef.current;
      if (!force && previous.chapter === chapter && previous.width === width && previous.height === height && previous.count === count && previous.fontSize === fontSize && previous.fontFamily === fontFamily && previous.initialPage === initialPage && previous.initialOffset === initialOffset) return;
      const preservePosition = previous.chapter === chapter && previous.initialPage === initialPage && previous.initialOffset === initialOffset;
      const requestedOffset = preservePosition ? previous.textOffset : Number.isSafeInteger(initialOffset) && initialOffset >= 0 ? initialOffset : null;
      layoutRef.current = { chapter, width, height, count, fontSize, fontFamily, initialPage, initialOffset };
      const nextPage = requestedOffset != null ? pageAtOffset(requestedOffset) : preservePosition ? resizedReaderPage(pageRef.current, previous.count, count) : readerPageIndex(initialPage, count);
      gestureRef.current = null;
      setPageCount(count);
      selectPage(nextPage, false);
      if (requestedOffset != null) layoutRef.current.textOffset = requestedOffset;
    };
    measure();
    const observer = new ResizeObserver(() => measure());
    observer.observe(viewport);
    const fontSpec = `${fontSize}px "${selectedFont.face}"`;
    setFontNotice(selectedFont.face && !document.fonts?.check(fontSpec, "阅读") ? "正在加载字体…" : "");
    const fontLoad = selectedFont.face ? document.fonts?.load(fontSpec, "阅读") : document.fonts?.ready;
    fontLoad?.then(() => {
      if (!active) return;
      measure(true);
      setFontNotice("");
    }).catch(() => { if (active) setFontNotice("字体暂未加载，正在使用备用字体。"); });
    return () => { active = false; observer.disconnect(); };
  }, [portalRoot, ready, content, bookTitle, chapterIndex, chapterTitle, fontSize, fontFamily, selectedFont, initialPage, initialOffset, selectPage, stopMotion, pageAtOffset]);

  function changeFont(offset) {
    const size = Math.max(18, Math.min(28, fontSize + offset));
    setFontSize(size);
    try { window.localStorage.setItem(FONT_STORAGE_KEY, String(size)); } catch {}
  }

  function changeFontFamily(value) {
    setFontFamily(value);
    try { window.localStorage.setItem(FONT_FAMILY_STORAGE_KEY, value); } catch {}
  }

  function pointerDown(event) {
    if (!ready || pageTurnRef.current || !event.isPrimary || event.pointerType === "mouse") return;
    stopMotion();
    const page = readerPageIndex(Math.round(-motionRef.current.position / (layoutRef.current.width + PAGE_GAP)), layoutRef.current.count);
    pageRef.current = page;
    setPageIndex(page);
    gestureRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY, position: motionRef.current.position, axis: "", samples: [[performance.now(), event.clientX]] };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function pointerMove(event) {
    const gesture = gestureRef.current;
    if (!gesture || gesture.id !== event.pointerId) return;
    const distance = event.clientX - gesture.x;
    const vertical = event.clientY - gesture.y;
    if (!gesture.axis && Math.max(Math.abs(distance), Math.abs(vertical)) >= 8) gesture.axis = Math.abs(distance) > Math.abs(vertical) ? "x" : "y";
    if (gesture.axis !== "x") return;
    event.preventDefault();
    const time = performance.now();
    gesture.samples.push([time, event.clientX]);
    while (gesture.samples.length > 2 && time - gesture.samples[1][0] > 100) gesture.samples.shift();
    const minimum = -(layoutRef.current.count - 1) * (layoutRef.current.width + PAGE_GAP);
    const offset = distance < 0 ? 1 : -1;
    const nextPage = pageRef.current + offset;
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches && nextPage >= 0 && nextPage < layoutRef.current.count) {
      if (gesture.preview && gesture.preview !== offset) {
        pageTurnRef.current.target = -pageRef.current * (layoutRef.current.width + PAGE_GAP);
        clearPageTurn();
      }
      if (!pageTurnRef.current) startPageTurn(pageRef.current, nextPage, true);
      if (pageTurnRef.current?.dragging) {
        gesture.preview = offset;
        pageTurnRef.current.draw(Math.min(.98, Math.abs(distance) / layoutRef.current.width));
        return;
      }
    }
    if (gesture.preview) {
      pageTurnRef.current.target = -pageRef.current * (layoutRef.current.width + PAGE_GAP);
      clearPageTurn();
      gesture.preview = 0;
    }
    const position = gesture.position + distance;
    writePosition(position > 0 ? position * 0.25 : position < minimum ? minimum + (position - minimum) * 0.25 : position);
  }

  function pointerEnd(event) {
    const gesture = gestureRef.current;
    if (!gesture || gesture.id !== event.pointerId) return;
    gestureRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    let offset = 0;
    let velocity = 0;
    if (event.type !== "pointercancel" && gesture.axis === "x") {
      const now = performance.now();
      const sample = gesture.samples.find(([time]) => now - time <= 100) || gesture.samples.at(-1);
      velocity = now > sample[0] ? (event.clientX - sample[1]) / (now - sample[0]) : 0;
      offset = swipePageOffset(event.clientX - gesture.x, velocity, layoutRef.current.width);
    }
    if (gesture.preview) selectPage(pageRef.current + (offset === gesture.preview ? offset : 0), true, velocity * 1000);
    else if (offset) turnPage(offset, velocity * 1000);
    else selectPage(pageRef.current, true, velocity * 1000);
  }

  function keyDown(event) {
    if (event.key !== "Tab" && event.target.closest("select")) return;
    if (event.key === "Escape") {
      event.preventDefault();
      callbacksRef.current.onClose?.();
    } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      turnPage(event.key === "ArrowLeft" ? -1 : 1);
    } else if (event.key === "Tab") {
      const buttons = Array.from(readerRef.current.querySelectorAll("button:not(:disabled), select:not(:disabled)"));
      const first = buttons[0];
      const last = buttons.at(-1);
      if (event.shiftKey && (document.activeElement === first || document.activeElement === readerRef.current)) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || document.activeElement === readerRef.current)) { event.preventDefault(); first?.focus(); }
    }
  }

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement === portalRoot) await document.exitFullscreen();
      else await portalRoot.requestFullscreen();
    } catch { setFullscreenAvailable(false); }
  }

  const previousDisabled = !ready || turning || (pageIndex === 0 && chapterIndex <= 0);
  const nextDisabled = !ready || turning || (pageIndex === pageCount - 1 && chapterIndex >= chapterCount - 1);

  return <>
    <span ref={anchorRef} hidden />
    {portalRoot && createPortal(<section ref={readerRef} className={styles.reader} role="dialog" aria-modal="true" aria-label={`${bookTitle || "书籍"}阅读器`} tabIndex={-1} onKeyDown={keyDown} style={{ "--reader-font-size": `${fontSize}px`, "--reader-font-family": selectedFont.family, "--reader-texture": `url("${bundledAssetUrl("/reader/aged-paper.jpg")}")` }}>
      <style>{READER_FONTS.filter(font => font.file).map(font => `@font-face { font-family: "${font.face}"; src: url("${bundledAssetUrl(font.file)}") format("woff2"); font-style: normal; font-weight: 400; font-display: swap; }`).join("\n")}</style>
      <header className={styles.header}>
        <div className={styles.topbar}>
          <button type="button" className={styles.textButton} onClick={onClose} aria-label="退出阅读，返回书架">退出</button>
          <p className={styles.bookTitle}>{bookTitle || "七夜书屋"}</p>
          {fullscreenAvailable && <button type="button" className={styles.iconButton} onClick={toggleFullscreen} aria-label={fullscreen ? "退出全屏" : "进入全屏"} title={fullscreen ? "退出全屏" : "进入全屏"}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={fullscreen ? "M4 9h5V4m6 0v5h5M4 15h5v5m6 0v-5h5" : "M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5"} /></svg></button>}
          {onBookmark && <button type="button" className={styles.iconButton} aria-label={bookmarkActive ? "移除书签" : "添加书签"} title={bookmarkActive ? "移除书签" : "添加书签"} aria-pressed={bookmarkActive} disabled={!ready || turning} onClick={() => setBookmarkNotice(onBookmark(pageRef.current, getPageOffset(pageRef.current)) || "")}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4h12v17l-6-4-6 4Z" fill={bookmarkActive ? "currentColor" : "none"} /></svg></button>}
          <button type="button" className={styles.textButton} onClick={onCatalog}>目录</button>
        </div>
        <div className={styles.chapterbar}>
          <h2 title={chapterTitle}>{chapterTitle || "章节正文"}</h2>
          <div className={styles.fontControls} role="group" aria-label="字体与字号">
            <select className={styles.fontSelect} aria-label="正文字体" title="选择正文字体" value={fontFamily} disabled={turning} onChange={event => changeFontFamily(event.target.value)}>{READER_FONTS.map(font => <option key={font.value} value={font.value}>{font.label}</option>)}</select>
            <button type="button" onClick={() => changeFont(-1)} disabled={fontSize <= 18} aria-label="缩小字号">A−</button>
            <span>{fontSize}</span>
            <button type="button" onClick={() => changeFont(1)} disabled={fontSize >= 28} aria-label="放大字号">A＋</button>
          </div>
        </div>
      </header>
      <main className={styles.main} aria-busy={Boolean(loading)}>
        <div ref={viewportRef} className={styles.viewport} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerEnd} onPointerCancel={pointerEnd}>
          <div ref={textRef} className={styles.text} style={{ visibility: ready ? "visible" : "hidden" }} aria-label="章节正文">{content || ""}</div>
        </div>
        {!ready && <div className={styles.state} role={error ? "alert" : "status"}>
          {loading ? <><span className={styles.spinner} aria-hidden="true" /><strong>正在展开这一页</strong><p>正在加载章节正文…</p></> : notice ? <><strong>本章暂不可阅读</strong><p>{notice}</p><button type="button" onClick={onCatalog}>返回目录</button></> : error ? <><strong>正文暂未加载成功</strong><p>{error}</p><button type="button" onClick={onRetry}>重新加载</button></> : <><strong>这一章还没有正文</strong><button type="button" onClick={onCatalog}>返回目录</button></>}
        </div>}
      </main>
      <footer className={styles.footer}>
        <nav className={styles.pagebar} aria-label="阅读翻页">
          <button type="button" onClick={() => turnPage(-1)} disabled={previousDisabled}><Arrow direction="left" /><span>{pageIndex === 0 && chapterIndex > 0 ? "上一章" : "上一页"}</span></button>
          <div className={styles.pageInfo} aria-live="polite" aria-atomic="true"><strong>{ready ? `第 ${pageIndex + 1} / ${pageCount} 页` : "正在阅读"}</strong><span>{chapterIndex >= 0 && chapterCount > 0 ? `第 ${chapterIndex + 1} / ${chapterCount} 章 · 全书 ${((chapterIndex + 1) / chapterCount * 100).toFixed(1)}%` : ""}</span></div>
          <button type="button" onClick={() => turnPage(1)} disabled={nextDisabled}><span>{pageIndex === pageCount - 1 && chapterIndex < chapterCount - 1 ? "下一章" : "下一页"}</span><Arrow direction="right" /></button>
        </nav>
        <div className={styles.progress} role="progressbar" aria-label="本章阅读进度" aria-valuemin={0} aria-valuemax={pageCount} aria-valuenow={ready ? pageIndex + 1 : 0}><span style={{ transform: `scaleX(${ready ? (pageIndex + 1) / pageCount : 0})` }} /></div>
        {(bookmarkNotice || fontNotice) && <p className={styles.bookmarkNotice} role="status">{[bookmarkNotice, fontNotice].filter(Boolean).join(" · ")}</p>}
      </footer>
    </section>, portalRoot)}
  </>;
}
