"use client";

import { useEffect, useRef, useState } from "react";
import styles from "./book-shelf.module.css";

export default function BookCoverPicker({ book, onSelect, children, disabled }) {
  const [search, setSearch] = useState(null);
  const [images, setImages] = useState({});
  const active = useRef(null);
  const { title = "", author = "", isbn = "" } = book;
  useEffect(() => {
    setSearch(null);
    return () => active.current?.abort();
  }, [title, author, isbn]);

  async function findCovers() {
    active.current?.abort();
    if (!title.trim() && !isbn.trim()) {
      setSearch({ message: "请先填写书名或 ISBN。" });
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setImages({});
    setSearch({ loading: true });
    try {
      const response = await fetch(`/api/book-covers?${new URLSearchParams({ title, author, isbn })}`, { signal: controller.signal });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "封面搜索失败，请重试。");
      if (controller.signal.aborted) return;
      const results = data.results || [];
      const errors = data.errors || [];
      setSearch({ results, message: [!results.length && "没有找到匹配的封面。", errors.length > 0 && `${errors.join('、')} 暂不可用。`].filter(Boolean).join(' ') });
    } catch (error) {
      if (!controller.signal.aborted) setSearch({ message: error.message || "封面来源暂不可用，请重试。" });
    }
  }

  return <div className={styles.coverPicker}>
    <div className={children ? styles.quickAddRow : styles.coverPickerTools}>
      {children}
      <button type="button" className={styles.coverSearchButton} disabled={disabled || search?.loading} onClick={findCovers}>{search?.loading ? "正在查找…" : children ? "搜索封面" : book.coverUrl ? "更换封面" : "查找封面"}</button>
      {!children && search && <button type="button" className={styles.cancelButton} onClick={() => { active.current?.abort(); setSearch(null); }}>收起</button>}
    </div>
    {search && <div className={styles.coverSearchResults} role="region" aria-label="封面搜索结果" aria-live="polite">
      {search.message && <p className={styles.coverSearchMessage}>{search.message}</p>}
      {search.results?.length > 0 && <div className={styles.coverCandidateList}>{search.results.map(candidate => {
        const state = images[candidate.coverUrl];
        const report = good => setImages(current => ({ ...current, [candidate.coverUrl]: good ? "ready" : "broken" }));
        const chosen = book.coverUrl === candidate.coverUrl;
        return <button type="button" key={candidate.coverUrl} className={styles.coverCandidate} disabled={disabled || state !== "ready"} aria-pressed={chosen} aria-label={`使用《${candidate.title}》封面，${candidate.author || '作者未知'}，来源 ${candidate.source}`} onClick={() => { onSelect(candidate); setSearch(null); }}>
          <span className={styles.coverCandidateImage}>{state === "broken" ? <span>无图</span> : <img src={candidate.coverUrl} alt="" onLoad={event => report(event.currentTarget.naturalWidth > 1 && event.currentTarget.naturalHeight > 1)} onError={() => report(false)} />}</span>
          <span className={styles.coverCandidateCopy}><strong>{candidate.title}</strong><small>{candidate.author || "作者未收录"}</small><small>{[candidate.source, candidate.publisher, candidate.year, candidate.isbn && `ISBN ${candidate.isbn}`].filter(Boolean).join(" · ")}</small></span>
          <span className={styles.coverCandidateAction}>{state === "broken" ? "图片失效" : !state ? "加载中" : chosen ? "已选择" : "使用"}</span>
        </button>;
      })}</div>}
    </div>}
  </div>;
}
