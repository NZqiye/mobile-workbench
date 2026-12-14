"use client";

import { useEffect, useRef, useState } from "react";
import { preparePhoto, ticketPhoto } from "../../lib/photo";
import styles from "./cinema-ticket-hall.module.css";

export default function TicketScanner({ busy, onBusy, onRead, editing, draft }) {
  const camera = useRef(null);
  const gallery = useRef(null);
  const active = useRef(null);
  const [photo, setPhoto] = useState(null);
  const [error, setError] = useState("");
  const [count, setCount] = useState(0);
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => () => { if (photo) URL.revokeObjectURL(photo.url); }, [photo]);

  async function scan(file) {
    active.current?.abort();
    const request = new AbortController();
    active.current = request;
    // Discard values from the previous photo even if the new one fails to load.
    if (file && count > 0) onRead({});
    setError("");
    setCount(0);
    onBusy(true);
    const timer = setTimeout(() => request.abort(), 55000);
    try {
      let prepared = photo;
      if (file) {
        setPhoto(null);
        prepared = await preparePhoto(file, ticketPhoto);
        if (request.signal.aborted) {
          URL.revokeObjectURL(prepared.url);
          throw request.signal.reason;
        }
        setPhoto(prepared);
      }
      const body = new FormData();
      body.append("photo", prepared.blob, "ticket.jpg");
      const response = await fetch("/api/tickets/recognize", { method: "POST", body, signal: request.signal, cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "票根识别失败，请重试");
      if (request.signal.aborted) throw request.signal.reason;
      setCount(onRead(data));
    } catch (failure) {
      if (active.current !== request) return;
      if (request.signal.aborted) setError("识别超时，请重试");
      else setError(/^(请|照片|票根|没有识别)/.test(failure.message) ? failure.message : "识别连接失败，请检查网络后重试");
    } finally {
      clearTimeout(timer);
      if (active.current === request) onBusy(false);
    }
  }

  function selectPhoto(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) scan(file);
  }

  function cancel() {
    active.current?.abort();
    active.current = null;
    setPhoto(null);
    onBusy(false);
  }

  const missing = [!draft.title?.trim() && "片名", !draft.date && "观影日期"].filter(Boolean).join("和");
  return (
    <section className={`${styles.scanner} ${styles.wide}`} aria-label="识别电影票">
      <div className={styles.photoActions}>
        <button type="button" onClick={() => camera.current.click()}><i className={styles.cameraIcon} aria-hidden="true" />拍照识别</button>
        <button type="button" onClick={() => gallery.current.click()}><i className={styles.albumIcon} aria-hidden="true" />从相册选图</button>
        <input ref={camera} hidden type="file" accept="image/jpeg,image/png,image/webp" capture="environment" aria-label="拍摄电影票" onChange={selectPhoto} />
        <input ref={gallery} hidden type="file" accept="image/jpeg,image/png,image/webp" aria-label="选择电影票照片或截图" onChange={selectPhoto} />
      </div>
      {!photo && !busy && !error && <p>拍纸质票或选电子票截图，自动发送至 Cloudflare AI 识别。{editing ? "只补空项，" : ""}照片不随票根保存。</p>}
      {(busy || photo || error) && <div className={styles.scanResult}>
        {photo && <details>
          <summary aria-label="展开或收起票面照片"><img src={photo.url} alt="本次识别的电影票" /></summary>
        </details>}
        {error ? <p role="alert">{error}</p> : <p role="status">{busy ? "正在识别票面…" : <>
          {count ? `已填入 ${count} 项` : "已保留手填内容"}，{missing ? `请补填${missing}` : "请核对后保存"}
        </>}</p>}
        {busy && <button type="button" onClick={cancel}>取消识别</button>}
        {error && photo && <button type="button" onClick={() => scan()}>重试</button>}
      </div>}
    </section>
  );
}
