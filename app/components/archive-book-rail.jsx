"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { getBookSpineTitle, safeBookUrl } from "../../lib/book-shelf";
import styles from "./archive-book-rail.module.css";

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const number = n => String(n).padStart(2, "0");
const wrap = (n, length) => (n % length + length) % length;

function Jacket({ book, url }) {
  const [broken, setBroken] = useState(false);
  return url && !broken ? <img src={url} alt="" draggable="false" onError={() => setBroken(true)} onLoad={event => { if (event.currentTarget.naturalWidth <= 1) setBroken(true); }} />
    : <span className={styles.typeJacket}><strong>{book.title}</strong><small>{book.author}</small></span>;
}

export default function ArchiveBookRail({ railRef, books, selectedBook, onFocusBook, activeBookId }) {
  const selected = books.indexOf(selectedBook);
  const pad = books.length > 1 ? 16 : 0, count = books.length + pad * 2;
  const [lane, setLane] = useState(pad + selected);
  const [ratios, setRatios] = useState({});
  const active = wrap(lane - pad, books.length) === selected ? lane : pad + selected;
  const metrics = useRef(null), frame = useRef(0), goal = useRef(null), drag = useRef(null), ignoreClick = useRef(false);
  const current = useRef(null);
  current.current = { selected, onFocusBook };

  // The stable scroll slots never move. Only their three painted faces move with the fractional scroll position.
  function paint() {
    frame.current = 0;
    const el = railRef.current, m = metrics.current;
    if (!el || !m) return;
    const focus = clamp(el.scrollLeft / m.pitch, 0, count - 1), index = Math.round(focus);
    const pose = m.reduce.matches ? index : focus;
    for (let i = Math.max(0, index - m.range); i <= Math.min(count - 1, index + m.range); i++) {
      const d = i - pose, lane = clamp(d, -7, 7);
      const weight = Math.abs(d) < 1.48 ? Math.cos(d * Math.PI / 2.96) ** 2 : 0;
      const pull = m.cover * .84 * weight * (1.24 - .24 * weight);
      const x = m.start - pull * .66;
      const y = m.base + lane * 2.5 + lane * lane * .45 + pull * .30 - m.height * .60 * weight * weight * (3 - 2 * weight);
      el.children[i].firstElementChild.style.transform = `translate3d(${x.toFixed(2)}px,${y.toFixed(2)}px,0)`;
    }
    const logical = wrap(index - pad, books.length);
    setLane(index);
    if (current.current.selected !== logical) current.current.onFocusBook(books[logical].id);
  }

  useLayoutEffect(() => {
    const el = railRef.current, reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    function measure() {
      const width = el.clientWidth;
      const spine = clamp(width * .043, 14, 18), pitch = Math.round(spine + 11), cover = clamp(width * .32, 100, 128);
      const height = (cover - 20) * 166 / 118 + 54, base = cover * .30 + height * .60 + 12;
      metrics.current = { pitch, cover, height, base, reduce, range: Math.ceil(width / pitch / 2) + 6, start: pitch / 2 - (spine + cover * .66) / 2 + cover * .84 * .66 };
      for (const [k, v] of Object.entries({ pitch, spine, cover, height, stage: base + height + 52 })) el.style.setProperty(`--${k}`, `${v}px`);
      el.scrollTo({ left: (pad + Math.max(0, current.current.selected)) * pitch, behavior: "instant" });
      paint();
    }
    goal.current = null;
    measure();
    let lastWidth = el.clientWidth;
    const observer = new ResizeObserver(() => { if (lastWidth !== el.clientWidth) { lastWidth = el.clientWidth; measure(); } });
    observer.observe(el);
    function settle() {
      const p = metrics.current.pitch, slot = Math.round(el.scrollLeft / p);
      if (drag.current?.moved) return;
      goal.current = null;
      if (slot < pad || slot >= pad + books.length) {
        const equivalent = pad + wrap(slot - pad, books.length);
        const hadFocus = el.contains(document.activeElement);
        el.scrollTo({ left: equivalent * p, behavior: "instant" });
        paint();
        if (hadFocus) el.children[equivalent].focus({ preventScroll: true });
      }
    }
    el.addEventListener("scrollend", settle);
    reduce.addEventListener("change", measure);
    return () => { observer.disconnect(); el.removeEventListener("scrollend", settle); reduce.removeEventListener("change", measure); cancelAnimationFrame(frame.current); frame.current = 0; };
  }, [books, railRef]);

  useEffect(() => {
    const images = [];
    for (const i of new Set([selected - 1, selected, selected + 1].map(n => wrap(n, books.length)))) {
      const url = safeBookUrl(books[i]?.coverUrl);
      if (!url || ratios[url]) continue;
      const img = new Image(); images.push(img);
      img.onload = () => { if (img.naturalWidth > 1 && img.naturalHeight > 1) setRatios(old => ({ ...old, [url]: img.naturalWidth / img.naturalHeight })); };
      img.src = url;
    }
    return () => { for (const image of images) image.onload = null; };
  }, [selected, books]);

  function seek(index, keyboard = false) {
    const i = clamp(index, 0, count - 1), el = railRef.current, m = metrics.current;
    if (!m || !el) return;
    goal.current = i;
    el.scrollTo({ left: i * m.pitch, behavior: m.reduce.matches ? "instant" : "smooth" });
    if (keyboard) el.children[i].focus({ preventScroll: true });
  }
  function finishDrag(event) {
    const d = drag.current, el = railRef.current;
    drag.current = null;
    if (!d?.moved) return;
    const left = el.scrollLeft;
    el.style.scrollSnapType = "";
    if (el.hasPointerCapture(event.pointerId)) el.releasePointerCapture(event.pointerId);
    const velocity = event.type === "pointercancel" || performance.now() - d.time > 90 ? 0 : d.velocity;
    seek(Math.round((left + velocity * 150) / metrics.current.pitch));
  }

  const ordinal = number(selected + 1);
  return <div className={styles.archive}>
    <div className={styles.kicker}><span>01 / CATALOG</span><i /></div><strong className={styles.label}>我的藏书</strong>
    <div ref={railRef} className={styles.rail} role="group" aria-label="左右滑动选择书籍" onScroll={() => { if (!frame.current) frame.current = requestAnimationFrame(paint); }}
      onWheel={() => { goal.current = null; }} onPointerDown={event => {
        goal.current = null; ignoreClick.current = false;
        if (event.pointerType === "mouse" && event.button === 0) drag.current = { x: event.clientX, lastX: event.clientX, time: performance.now(), start: railRef.current.scrollLeft, velocity: 0 };
      }} onPointerMove={event => {
        const d = drag.current, el = railRef.current;
        if (!d || !event.buttons || (!d.moved && Math.abs(event.clientX - d.x) < 5)) return;
        if (!d.moved) { d.moved = true; ignoreClick.current = true; el.setPointerCapture(event.pointerId); el.style.scrollSnapType = "none"; }
        const now = performance.now(); d.velocity = clamp((d.lastX - event.clientX) / Math.max(1, now - d.time), -2, 2); d.lastX = event.clientX; d.time = now;
        el.scrollLeft = d.start + d.x - event.clientX;
      }} onPointerUp={finishDrag} onPointerCancel={finishDrag}>
      {Array.from({ length: count }, (_, i) => {
        const n = wrap(i - pad, books.length), book = books[n], primary = i === pad + n;
        const chosen = i === active, url = safeBookUrl(book.coverUrl), ratio = ratios[url];
        return <button type="button" key={`${i}-${book.id}`} className={styles.slot} data-book-id={primary ? book.id : undefined} aria-hidden={!primary && !chosen ? true : undefined} aria-pressed={chosen} tabIndex={chosen ? 0 : -1}
          aria-label={`${book.title}${chosen ? "，已选中" : ""}${book.id === activeBookId ? "，计时中" : ""}`}
          onClick={() => { if (!ignoreClick.current) seek(i); }} onKeyDown={event => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
            event.preventDefault(); seek(event.key === "Home" ? pad : event.key === "End" ? pad + books.length - 1 : i + (event.key === "ArrowLeft" ? -1 : 1), true);
          }}><span className={styles.volume} aria-hidden="true" style={ratio ? { "--solid-width": `min(calc(var(--cover) * 1.12), calc(var(--height) * ${ratio}))`, "--solid-height": `min(var(--height), calc(var(--cover) * ${1.12 / ratio}))` } : undefined}>
            <span className={`${styles.side}${chosen ? ` ${styles.bookJacket}` : ""}`}>{chosen && <Jacket key={url} book={book} url={url} />}</span>
            <span className={styles.cap} /><span className={styles.spine}><small>{number(n + 1)}</small><b>{getBookSpineTitle(book.title)}</b><i /></span>
          </span></button>;
      })}
    </div>
    <div className={styles.caption} aria-live="polite" aria-atomic="true"><h2>{selectedBook.title}</h2><p>{selectedBook.author || "作者未填写"}</p></div>
    {books.length > 1 && <div className={styles.navigation}><button type="button" aria-label="上一本书" onClick={() => seek((goal.current ?? active) - 1)}>‹</button><span>{ordinal} / {number(books.length)}</span><button type="button" aria-label="下一本书" onClick={() => seek((goal.current ?? active) + 1)}>›</button></div>}
  </div>;
}
