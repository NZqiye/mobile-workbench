"use client";

import { useEffect, useRef, useState } from "react";
import { exportNovel, novelWordCount, reviseNovelDocument } from "../../lib/novel-studio";
import styles from "./novel-studio.module.css";

function download(text, name) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a"); link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export default function NovelStudio({ documents = [], onSave, accountKey, syncStatus }) {
  const [workId, setWorkId] = useState(null), [chapterId, setChapterId] = useState(null);
  const [creating, setCreating] = useState(false), [newTitle, setNewTitle] = useState("");
  const [draft, setDraft] = useState(null), [failure, setFailure] = useState("");
  const [confirm, setConfirm] = useState(null), [snapshot, setSnapshot] = useState(null);
  const [savedAt, setSavedAt] = useState(0), [chapterMenu, setChapterMenu] = useState(true);
  const pending = useRef(null), working = useRef(null), undo = useRef({ id: null, past: [], future: [] });
  const composition = useRef(false), bodyRef = useRef(null);
  const works = documents.filter(doc => doc.kind === "work" && !doc.deleted);
  const savedWork = documents.find(doc => doc.id === workId && doc.kind === "work" && !doc.deleted);
  const work = pending.current?.id === savedWork?.id && pending.current ? pending.current : savedWork;
  const chapters = documents.filter(doc => doc.kind === "chapter" && doc.workId === workId && !doc.deleted).sort((a,b) => (a.order || 0) - (b.order || 0) || a.id.localeCompare(b.id));
  const chapter = chapters.find(doc => doc.id === chapterId) || chapters[0];
  const editing = pending.current?.id === chapter?.id && draft ? draft : chapter;
  const trash = documents.filter(doc => doc.deleted && (work ? doc.workId === work.id : doc.kind === "work"));
  const wordCount = chapters.reduce((n, doc) => n + novelWordCount(doc.id === editing?.id ? editing.content : doc.content), 0);

  useEffect(() => {
    const protect = event => { if (pending.current) { event.preventDefault(); event.returnValue = ""; } };
    const protectNavigation = event => {
      if (pending.current && !event.target.closest('[aria-label="小说创作编辑器"]')) {
        event.preventDefault(); event.stopPropagation();
        setFailure("请先重试保存或导出应急原稿，保存失败的内容仍保留在编辑区。");
      }
    };
    window.addEventListener("beforeunload", protect);
    document.addEventListener("click", protectNavigation, true);
    return () => { window.removeEventListener("beforeunload", protect); document.removeEventListener("click", protectNavigation, true); };
  }, []);
  useEffect(() => { setWorkId(null); setChapterId(null); setDraft(null); pending.current = null; working.current = null; }, [accountKey]);

  function save(doc, patch, checkpoint = true) {
    if (pending.current && pending.current.id !== doc?.id) return pending.current;
    if (pending.current?.id === doc?.id) doc = pending.current;
    const next = reviseNovelDocument(doc, patch);
    if (!checkpoint && doc?.history) next.history = doc.history;
    try {
      onSave(next);
      pending.current = null; setFailure(""); setSavedAt(Date.now());
      return next;
    } catch {
      pending.current = next;
      setFailure("本机保存失败，当前内容还在编辑区。请先导出原稿，再清理空间并重试保存。");
      return next;
    }
  }
  function selectChapter(doc) {
    if (pending.current) return;
    setChapterId(doc.id); setDraft(null); setConfirm(null); setSnapshot(null);
    working.current = doc; undo.current = { id: doc.id, past: [], future: [] };
    if (window.innerWidth <= 720) setChapterMenu(false);
  }
  function changeChapter(patch, recordUndo = true) {
    const current = working.current?.revision === editing.revision ? working.current : editing;
    if (undo.current.id !== current.id) undo.current = { id: current.id, past: [], future: [] };
    if (recordUndo && "content" in patch && !composition.current) {
      undo.current.past = [...undo.current.past, current.content || ""].slice(-100); undo.current.future = [];
    }
    const checkpoint = !current.history?.length || Date.now() - (current.history.at(-1)?.updatedAt || 0) > 60000;
    const next = save(current, patch, checkpoint); working.current = next; setDraft(next);
  }
  function undoBody(direction) {
    const h = undo.current, current = working.current?.revision === editing.revision ? working.current : editing;
    const from = direction === "undo" ? h.past : h.future, to = direction === "undo" ? h.future : h.past;
    if (h.id !== editing.id || !from.length) return;
    to.push(current.content || ""); changeChapter({ content: from.pop() }, false);
  }
  function createWork(event) {
    event.preventDefault(); if (!newTitle.trim() || pending.current) return;
    const next = save(null, { kind: "work", title: newTitle.trim(), synopsis: "", genre: "", target: 100000, outline: "", characters: "", world: "" });
    if (pending.current) return;
    setWorkId(next.id); setCreating(false); setNewTitle(""); setDraft(null); setChapterId(null);
  }
  function addChapter() {
    if (pending.current) return;
    const doc = save(null, { kind: "chapter", workId: work.id, title: `第${chapters.length + 1}章`, volume: chapters.at(-1)?.volume || "", content: "", synopsis: "", status: "草稿", order: Math.max(0, ...chapters.map(c => Number(c.order) || 0)) + 1024 });
    if (!pending.current) selectChapter(doc);
  }
  function exportBook(format) {
    const currentDocs = pending.current ? documents.filter(doc => doc.id !== pending.current.id).concat(pending.current) : documents;
    const currentWork = pending.current?.id === work?.id ? pending.current : work;
    download(exportNovel(currentWork, currentDocs, format), `${currentWork.title.replace(/[\\/:*?"<>|]/g, "_")}.${format}`);
  }
  function reorder(delta) {
    const i = chapters.findIndex(doc => doc.id === editing.id), next = i + delta;
    if (next < 0 || next >= chapters.length) return;
    const before = chapters[next + (delta < 0 ? -1 : 0)]?.order;
    const after = chapters[next + (delta < 0 ? 0 : 1)]?.order;
    changeChapter({ order: before == null ? (after || 0) - 1024 : after == null ? before + 1024 : (before + after) / 2 });
  }
  const localLabel = failure ? "保存失败" : savedAt ? `本机已保存 ${new Date(savedAt).toLocaleTimeString("zh-CN", { hour12: false })}` : "编辑会自动保存在本机";
  return <section className={styles.studio} aria-label="小说创作编辑器">
    <div className={styles.top}><div><h3>{work ? work.title : "写下你的第一部小说"}</h3><p>{work ? `${chapters.length} 章 · ${wordCount.toLocaleString()} 字${Number(work.target) > 0 ? ` / 目标 ${Number(work.target).toLocaleString()} 字` : ""}` : "从一章开始，让故事慢慢长出来。"}</p></div>
      {work ? <button type="button" disabled={!!failure} onClick={() => { setWorkId(null); setDraft(null); setConfirm(null); }}>返回作品库</button> : <button type="button" className={styles.primary} onClick={() => setCreating(true)}>新建作品</button>}
    </div>
    <div className={styles.status} role="status">{localLabel} · {syncStatus || "未登录时仅保存在本机"}{syncStatus?.includes("失败") && <button type="button" className={styles.quiet} disabled={!!failure} onClick={() => { const doc = chapter || work || documents[0]; if (doc) { try { onSave(doc); } catch { setFailure("重试保存失败，请先导出备份。"); } } }}>重试云同步</button>}</div>
    {failure && <div className={styles.error} role="alert">{failure}<div className={styles.tools}><button type="button" onClick={() => { if (pending.current) { try { onSave(pending.current); pending.current = null; setFailure(""); setSavedAt(Date.now()); } catch {} } }}>重试保存</button><button type="button" onClick={() => download(JSON.stringify({ version: 1, documents, unsaved: pending.current }, null, 2), "小说原稿-应急恢复.json")}>导出应急原稿</button></div></div>}
    {!work ? <>
      {creating && <form className={styles.newWork} onSubmit={createWork}><label>作品名称<input value={newTitle} maxLength={120} required autoFocus onChange={e => setNewTitle(e.target.value)} placeholder="给这个故事起个名字" /></label><div className={styles.tools}><button type="button" onClick={() => setCreating(false)}>取消</button><button className={styles.primary} type="submit">创建作品</button></div></form>}
      <div className={styles.workList}>{works.map(doc => <div className={styles.workRow} key={doc.id}><div><strong>{doc.title}</strong><small>{doc.genre || "未分类"} · {documents.filter(ch => ch.kind === "chapter" && ch.workId === doc.id && !ch.deleted).length} 章 · {new Date(doc.updatedAt).toLocaleDateString("zh-CN")}</small></div><button type="button" disabled={!!failure} onClick={() => { setWorkId(doc.id); setChapterId(null); setDraft(null); working.current = null; }}>继续创作</button></div>)}</div>
      {!works.length && !creating && <p className={styles.hint}>创建作品后，可以写正文、梳理大纲、记录人物和世界观。原稿与阅读书架分别保存。</p>}
    </> : <>
      <div className={styles.tools}><button type="button" onClick={() => exportBook("txt")}>导出 TXT</button><button type="button" onClick={() => exportBook("md")}>导出 Markdown</button><span className={styles.hint}>导出正文不含私人设定；完整数据可在设置中备份。</span></div>
      <div className={styles.workspace}>
        <details className={styles.chapters} open={chapterMenu} onToggle={e => setChapterMenu(e.currentTarget.open)}><summary>章节目录<span>{chapters.length} 章</span></summary>
          <button type="button" className={styles.primary} disabled={!!failure} onClick={addChapter}>新建章节</button>
          <div className={styles.chapterList}>{chapters.map(doc => <button type="button" key={doc.id} disabled={!!failure} aria-pressed={editing?.id === doc.id} onClick={() => selectChapter(doc)}>{doc.volume && <small>{doc.volume}</small>}{doc.title}<small>{doc.status || "草稿"} · {novelWordCount(doc.content)} 字</small></button>)}</div>
        </details>
        <div className={styles.editor}>
          {editing ? <>
            <div className={styles.documentHead}><label>章节名称<input value={editing.title} maxLength={150} onChange={e => changeChapter({ title: e.target.value })}/></label><label>状态<select aria-label="状态" value={editing.status || "草稿"} onChange={e => changeChapter({ status: e.target.value })}><option>草稿</option><option>定稿</option></select></label></div>
            <div className={styles.tools}><span className={styles.status}>本章 {novelWordCount(editing.content).toLocaleString()} 字</span><div><button type="button" aria-label="撤销正文修改" onClick={() => undoBody("undo")}>撤销</button> <button type="button" aria-label="重做正文修改" onClick={() => undoBody("redo")}>重做</button></div></div>
            <textarea ref={bodyRef} key={editing.id} className={styles.manuscript} aria-label="章节正文" value={editing.content || ""} placeholder="故事，从这里开始……" spellCheck={false} onCompositionStart={() => { composition.current = true; const h = undo.current; if (h.id !== editing.id) undo.current = { id: editing.id, past: [], future: [] }; undo.current.past.push(editing.content || ""); }} onCompositionEnd={() => { composition.current = false; }} onKeyDown={e => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.isComposing) { e.preventDefault(); undoBody(e.shiftKey ? "redo" : "undo"); } }} onChange={e => changeChapter({ content: e.target.value })}/>
            <details className={styles.settings} key={`chapter-${editing.id}`}><summary>章节提要与管理</summary><div><label>所属卷<input value={editing.volume || ""} placeholder="例如：第一卷 山海初见" maxLength={100} onChange={e => changeChapter({ volume: e.target.value })}/></label><label>章节提要<textarea value={editing.synopsis || ""} onChange={e => changeChapter({ synopsis: e.target.value })}/></label><div className={styles.tools}><button type="button" disabled={chapters[0]?.id === editing.id || !!failure} onClick={() => reorder(-1)}>上移章节</button><button type="button" disabled={chapters.at(-1)?.id === editing.id || !!failure} onClick={() => reorder(1)}>下移章节</button><button type="button" className={styles.danger} disabled={!!failure} onClick={() => setConfirm(editing)}>移入回收站</button></div></div></details>
            <details className={styles.history} key={`history-${editing.id}`}><summary>历史版本（最近 {editing.history?.length || 0} 份）</summary>{(editing.history || []).slice().reverse().map((old, i) => <div className={styles.workRow} key={old.revision}><span>{new Date(old.updatedAt).toLocaleString("zh-CN")} · {novelWordCount(old.content)} 字</span><button type="button" onClick={() => setSnapshot({ ...old, at: i })}>查看版本</button></div>)}</details>
            {snapshot && <div className={styles.confirmation}><strong>{snapshot.title}</strong><div className={styles.preview}>{snapshot.content || "（空正文）"}</div><div className={styles.tools}><button type="button" onClick={() => setSnapshot(null)}>关闭预览</button><button type="button" disabled={!!failure} onClick={() => { changeChapter({ content: snapshot.content || "", title: snapshot.title, volume: snapshot.volume, synopsis: snapshot.synopsis, status: snapshot.status }); setSnapshot(null); }}>恢复此版本</button></div></div>}
          </> : <div className={styles.newWork}><strong>准备好写第一章了吗？</strong><p className={styles.hint}>先开始写正文，也可以在下方整理故事大纲。</p><button type="button" className={styles.primary} disabled={!!failure} onClick={addChapter}>新建章节</button></div>}
          <details className={styles.settings} key={work.id}><summary>作品信息、大纲与设定</summary><div>
            <label>作品名称<input value={work.title} maxLength={120} onChange={e => save(work, { title: e.target.value })}/></label>
            <div className={styles.documentHead}><label>类型<input value={work.genre || ""} maxLength={40} placeholder="例如：奇幻、悬疑" onChange={e => save(work, { genre: e.target.value })}/></label><label>目标字数<input type="number" min="0" step="1000" value={work.target ?? 100000} onChange={e => save(work, { target: Math.max(0, Number(e.target.value) || 0) })}/></label></div>
            {[["synopsis", "作品简介"], ["outline", "全书大纲"], ["characters", "人物设定"], ["world", "世界观"]].map(([field,label]) => <label key={field}>{label}<textarea value={work[field] || ""} onChange={e => save(work, { [field]: e.target.value }, false)}/></label>)}
            <button type="button" className={styles.danger} disabled={!!failure} onClick={() => setConfirm(work)}>将作品移入回收站</button>
          </div></details>
        </div>
      </div>
    </>}
    {confirm && <div className={styles.confirmation} role="group" aria-label="确认移入回收站"><p>将《{confirm.title}》移入回收站？之后可以恢复。</p><div className={styles.tools}><button type="button" onClick={() => setConfirm(null)}>取消</button><button type="button" className={styles.danger} onClick={() => { save(confirm, { deleted: true }); if (pending.current) return; if (confirm.kind === "work") setWorkId(null); else { setDraft(null); setChapterId(null); working.current = null; } setConfirm(null); }}>确认移入</button></div></div>}
    {!!trash.length && <details className={styles.trash}><summary>回收站 · {trash.length} 项</summary>{trash.map(doc => <div className={styles.workRow} key={doc.id}><div><strong>{doc.title}</strong><small>{doc.kind === "work" ? "作品与章节仍保留" : "章节原稿仍保留"}</small></div><button type="button" disabled={!!failure} onClick={() => save(doc, { deleted: false })}>恢复</button></div>)}</details>}
  </section>;
}
