"use client";

import { useEffect, useRef, useState } from "react";
import styles from "./book-source-browser.module.css";

export default function ZLibrarySearch({ accountKey, title, onTitleChange }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loggedIn, setLoggedIn] = useState(false);
  const [secureSave, setSecureSave] = useState(false);
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState("status");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [result, setResult] = useState(null);
  const current = useRef(null);
  const controller = useRef(null);
  const emailKey = `zlibrary-email:${accountKey}`;
  async function request(payload) {
    controller.current?.abort();
    const abort = new AbortController(); controller.current = abort;
    const response = await fetch("/api/zlibrary", { method:"POST", credentials:"same-origin", headers:{"Content-Type":"application/json","x-workbench-account":accountKey}, body:JSON.stringify(payload), signal:abort.signal });
    const data = await response.json();
    if (!response.ok) {
      if (data.code === "SESSION_EXPIRED") setLoggedIn(false);
      throw new Error(data.error || "Z-Library 请求失败，请重试。");
    }
    return data;
  }
  useEffect(() => {
    let alive = true;
    current.current = accountKey;
    setEmail(localStorage.getItem(emailKey) || "");setPassword("");setResult(null);setError("");setNotice("");
    async function restoreCredentials() {
      const native = window.QiyeNative;
      if (!native?.bookCredentials) return;
      setSecureSave(true);
      try {
        const saved = await native.bookCredentials("get", accountKey);
        if (alive && saved?.email) { setEmail(saved.email); setPassword(saved.password || ""); }
      } catch { if(alive) setNotice("已保存密码暂时无法读取，可以手动输入。"); }
    }
    restoreCredentials();
    window.addEventListener("qiye-native-ready",restoreCredentials);
    request({action:"status"}).then(data=>{if(alive){setLoggedIn(data.loggedIn);if(data.email)setEmail(data.email)}}).catch(e=>{if(alive&&e.name!=="AbortError")setError(e.message)}).finally(()=>{if(alive)setBusy("")});
    return()=>{alive=false;current.current=null;controller.current?.abort();window.removeEventListener("qiye-native-ready",restoreCredentials)};
  }, [accountKey,emailKey]);

  async function login(event) {
    event.preventDefault();setBusy("login");setError("");setNotice("");
    try {
      const address=email.trim();
      const data=await request({action:"login",email:address,password});
      if(current.current!==accountKey)return;
      setLoggedIn(data.loggedIn);localStorage.setItem(emailKey,address);
      try {
        if(window.QiyeNative?.bookCredentials) await window.QiyeNative.bookCredentials(remember?"put":"delete",accountKey,address,password);
        setNotice(secureSave&&remember?"已登录，账号和密码已加密保存在这台手机。":"已登录，已记住账号和登录状态。");
      }catch{setNotice("已登录，但密码保存失败；本次登录仍可使用。");}
      setPassword("");
    }catch(e){if(e.name!=="AbortError"&&current.current===accountKey)setError(e.message)}
    finally{if(current.current===accountKey)setBusy("")}
  }
  async function search(event,page=1) {
    event?.preventDefault();const keyword=page===1?title.trim():result.keyword;
    if(!keyword)return;setBusy("search");setError("");if(page===1)setResult(null);
    try {
      const data=await request({action:"search",keyword,page});
      if(current.current!==accountKey)return;
      setResult(old=>({keyword,items:page===1?data.items:[...old.items,...data.items.filter(book=>!old.items.some(item=>item.id===book.id))],nextPage:data.nextPage}));
    }catch(e){if(e.name!=="AbortError"&&current.current===accountKey)setError(e.message)}
    finally{if(current.current===accountKey)setBusy("")}
  }
  async function logout(forget=false) {
    setBusy("logout");setError("");
    try {
      await request({action:"logout"});if(current.current!==accountKey)return;setLoggedIn(false);setResult(null);setPassword("");
      if(forget){await window.QiyeNative?.bookCredentials?.("delete",accountKey);localStorage.removeItem(emailKey);setEmail("");setNotice("账号、密码和登录状态已清除。");}
      else setNotice("已退出 Z-Library。再次登录可使用已保存的账号密码。");
    }catch(e){if(e.name!=="AbortError"&&current.current===accountKey)setError(e.message)}finally{if(current.current===accountKey)setBusy("")}
  }
  return <section className={styles.browser} aria-label="Z-Library 资源搜索">
    <header className={styles.header}><div className={styles.headerCopy}><h2>Z-Library 搜书</h2><p>z-lib.sk · 登录后在这里查找电子书</p></div>{loggedIn&&<button type="button" className={styles.logoutButton} disabled={!!busy} onClick={()=>logout()}>退出登录</button>}</header>
    {error&&<p className={styles.errorMessage} role="alert">{error}</p>}
    {notice&&<p className={styles.noticeMessage} role="status">{notice}</p>}
    {busy==="status"?<p role="status">正在恢复登录状态…</p>:!loggedIn?<form className={styles.loginPanel} onSubmit={login} aria-label="登录 Z-Library">
      <div className={styles.panelHeading}><strong>登录 Z-Library 账号</strong><span>{secureSave?"可将账号密码加密保存在本机，重新打开自动填入。":"记住账号和登录状态；安卓 1.1.22 起可加密记住密码。"}</span></div>
      <label>邮箱<input type="email" name="username" autoComplete="username" value={email} maxLength={200} required onChange={e=>setEmail(e.target.value)} /></label>
      <label>密码<input type="password" name="password" autoComplete="current-password" value={password} maxLength={512} required onChange={e=>setPassword(e.target.value)} /></label>
      {secureSave&&<label className={styles.rememberLogin}><input type="checkbox" checked={remember} onChange={e=>setRemember(e.target.checked)}/>记住账号和密码</label>}
      <button className={styles.primaryButton} type="submit" disabled={!!busy}>{busy==="login"?"正在登录…":"登录 Z-Library"}</button>
      <button className={styles.catalogLink} type="button" disabled={!!busy} onClick={()=>logout(true)}>忘记已保存账号</button>
    </form>:<>
      <p className={styles.byline}>已登录：{email}</p>
      <form className={styles.searchPanel} role="search" aria-label="搜索 Z-Library" onSubmit={search}>
        <div className={styles.searchField}><input type="search" aria-label="Z-Library 书名或作者" value={title} disabled={!!busy} maxLength={150} required placeholder="输入书名或作者" enterKeyHint="search" onChange={e=>{onTitleChange?.(e.target.value);setResult(null)}}/></div>
        <button className={styles.primaryButton} type="submit" disabled={!!busy||!title.trim()}>{busy==="search"?"搜索中…":"搜索电子书"}</button>
      </form>
      {result&&<div className={styles.resultsView}><div className={styles.sectionHeading}><strong>《{result.keyword}》搜索结果</strong><span>{result.items.length} 个版本</span></div>
        {!result.items.length&&<p className={styles.catalogEmpty}>没有找到相关书籍，试试作者或其他书名。</p>}
        {result.items.map(book=><a className={styles.zLibraryResult} key={book.id} href={book.url} target="_blank" rel="noopener noreferrer">
          <span className={styles.resultCover}>{book.cover&&<img src={book.cover} alt="" loading="lazy" onError={e=>{e.currentTarget.style.display="none"}}/>}</span>
          <span className={styles.resultCopy}><strong>{book.title}</strong><span>{book.author||"作者未收录"}</span><small>{[book.format,book.language,book.year,book.size].filter(Boolean).join(" · ")}</small><small>在站点查看此版本</small></span>
        </a>)}
        {result.nextPage&&<button type="button" className={styles.catalogLink} disabled={!!busy} onClick={()=>search(null,result.nextPage)}>加载更多</button>}
      </div>}
      <button className={styles.catalogLink} type="button" disabled={!!busy} onClick={()=>logout(true)}>退出并忘记账号密码</button>
      <small>下载的 EPUB / TXT 可回到“我的书架”导入阅读。</small>
    </>}
  </section>;
}
