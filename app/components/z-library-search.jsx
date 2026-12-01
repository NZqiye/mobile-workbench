"use client";

import { useEffect, useState } from "react";
import { zLibrarySearchUrl } from "../../lib/book-shelf";
import styles from "./book-source-browser.module.css";

export default function ZLibrarySearch({ accountKey, title, onTitleChange }) {
  const storageKey = `book-external-site:${accountKey}`;
  const [site, setSite] = useState("https://z-lib.sk");
  useEffect(() => { setSite(window.localStorage.getItem(storageKey) || "https://z-lib.sk"); }, [storageKey]);
  const href = zLibrarySearchUrl(site, title);
  function rememberSite() {
    if (href) window.localStorage.setItem(storageKey, new URL(href).origin);
  }
  return <section className={styles.externalSearch} aria-label="Z-Library 资源搜索">
    <div className={styles.panelHeading}><strong>Z-Library 资源搜索</strong><span>在 {zLibrarySearchUrl(site, "书") ? new URL(site).hostname : "站点"} 查找电子书，结果将在浏览器中打开。</span></div>
    <form className={styles.searchPanel} role="search" aria-label="搜索 Z-Library" onSubmit={event => {
      event.preventDefault();
      if (!href) return;
      rememberSite();
      if (window.QiyeNative) window.location.assign(href);
      else window.open(href, "_blank", "noopener,noreferrer");
    }}>
      <label className={styles.externalKeyword}>书名或作者<input type="search" aria-label="Z-Library 书名或作者" value={title} readOnly={!onTitleChange} maxLength={150} required placeholder="例如：召唤万岁 霞飞双颊" enterKeyHint="search" onChange={event => onTitleChange?.(event.target.value)} /></label>
      <button type="submit" className={styles.primaryButton} disabled={!href}>搜索 Z-Library</button>
    </form>
    <details><summary>更换站点地址</summary><label>常用站点地址<input type="url" value={site} autoComplete="off" placeholder="https://z-lib.sk" onChange={event => setSite(event.target.value)} /></label></details>
    {!href && title.trim() && <small role="status">请填写有效的 HTTPS 站点首页和书名或作者。</small>}
    <small>需要登录时在站点内完成。下载 EPUB 或 TXT 后，可回到“我的书架”导入阅读。</small>
  </section>;
}
