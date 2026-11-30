"use client";

import { useEffect, useState } from "react";
import { zLibrarySearchUrl } from "../../lib/book-shelf";
import styles from "./book-source-browser.module.css";

export default function ZLibrarySearch({ accountKey, title, onTitleChange }) {
  const storageKey = `book-external-site:${accountKey}`;
  const [site, setSite] = useState("");
  useEffect(() => { setSite(window.localStorage.getItem(storageKey) || ""); }, [storageKey]);
  const href = zLibrarySearchUrl(site, title);
  return <details className={styles.externalSearch}>
    <summary>去 Z-Library 网页找书</summary>
    <div>
      <label>常用站点地址<input type="url" value={site} autoComplete="off" placeholder="粘贴你平时使用的 HTTPS 站点首页" onChange={event => setSite(event.target.value)} /></label>
      <label>书名或作者<input value={title} readOnly={!onTitleChange} maxLength={150} onChange={event => onTitleChange?.(event.target.value)} /></label>
      {href ? <a href={href} target="_blank" rel="noopener noreferrer" onClick={() => window.localStorage.setItem(storageKey, new URL(href).origin)}>在网页搜索</a> : <small>填写站点首页和书名后即可搜索。</small>}
      <small>已有 EPUB 或 TXT？回到“我的书架”即可导入阅读。</small>
    </div>
  </details>;
}
