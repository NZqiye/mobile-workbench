"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { ledgerTypes, moneyText } from "../../lib/ledger";
import { exportLedgerCsv, previewLedgerCsv, readLedgerFile } from "../../lib/ledger-csv";
import styles from "./ledger.module.css";

function download(records, name) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([exportLedgerCsv(records)], { type: "text/csv;charset=utf-8" }));
  link.download = name + ".csv";
  link.click();
  URL.revokeObjectURL(link.href);
}

export default function LedgerCsv({ records, today, onImport, onClose }) {
  const dialog = useRef(null);
  const file = useRef(null);
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => {
    const el = dialog.current;
    el.showModal();
    function back(event) { event.preventDefault(); el.close(); }
    window.addEventListener("qiye-modal-back", back);
    return () => window.removeEventListener("qiye-modal-back", back);
  }, []);

  async function selectFile(event) {
    const selected = event.target.files?.[0];
    event.target.value = "";
    if (!selected) return;
    setBusy(true);
    setError("");
    setPreview(null);
    try {
      const text = await readLedgerFile(selected);
      setPreview({ ...previewLedgerCsv(text, records), records, name: selected.name });
    } catch (failure) {
      setError(failure instanceof TypeError ? "文件编码无法识别，请另存为 CSV UTF-8。" : failure.message);
    } finally { setBusy(false); }
  }

  function confirm() {
    if (preview.records !== records) return setError("本机账单有变化，请重新选择文件核对。");
    try { onImport(preview.entries); }
    catch (failure) { setError(failure.message || "导入失败，请检查本机存储空间。"); }
  }

  return <dialog className={styles.csv} ref={dialog} onClose={onClose} aria-label="账单导入导出">
    <div className={styles.toolbar}>
      <h2>账单导入导出</h2>
      <button onClick={onClose}>关闭</button>
    </div>
    <p>从其他记账软件迁入：请先导出 CSV，表头需含日期、类型、分类、金额（元）。可选账户、备注等，转账需填写转入账户。</p>
    <div className={styles.csvActions}>
      <button onClick={() => file.current.click()} disabled={busy}>{busy ? "读取中…" : preview ? "重选 CSV" : "导入 CSV"}</button>
      <button onClick={() => download([], "七夜记账导入模板")}>下载模板</button>
      <input hidden ref={file} type="file" aria-label="选择账单文件" accept=".csv,text/csv" onChange={selectFile} />
    </div>
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {preview && <section>
      <h3>{preview.name}</h3>
      <p>可导入 {preview.entries.length} 笔 · 重复 {preview.duplicates} 笔 · 异常 {preview.errors.length} 笔</p>
      {preview.errors.length > 0 && <details>
        <summary>查看异常原因</summary>
        {preview.errors.map(message => <p key={message}>{message}</p>)}
      </details>}
      {preview.entries.length > 0 && <>
        <div className={styles.csvRows}>
          {preview.entries.slice(0, 5).map(item => <div key={item.id}>
            <span>{item.date} · {item.category}</span>
            <b>{ledgerTypes[item.type]} ¥{moneyText(item.cents)}</b>
            <small>{item.account}{item.toAccount && " → " + item.toAccount}{item.note && " · " + item.note}</small>
          </div>)}
        </div>
        <p>{preview.entries.length > 5 && "仅预览前 5 笔。"}跳过重复和异常记录，保留本机原账单。</p>
        <button className={styles.confirm} onClick={confirm}>确认导入 {preview.entries.length} 笔</button>
      </>}
    </section>}
    <section>
      <button disabled={!records.length} onClick={() => download(records, "七夜账单-" + today)}>导出全部账单（{records.length} 笔）</button>
      <p>导出所有月份的 CSV，不包含凭证图片。文件仅保存到你选择的位置。</p>
    </section>
  </dialog>;
}
