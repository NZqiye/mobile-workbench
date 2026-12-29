"use client";

import { useEffect, useId, useRef, useState } from "react";
import { parseQuickRecords } from "../../lib/quick-records";
import { describeQuickRecord } from "../../lib/workbench-records";
import { accountStorageKey } from "../../lib/account-storage";
import styles from "./voice-quick-record.module.css";

export default function VoiceQuickRecord({ standalone, session, onPrepare, onSave, onUndo, onOpen, onSettings, saved, onSaved }) {
  const inputId = useId();
  const inputRef = useRef(null);
  const [text, setText] = useState("");
  const [draftReady, setDraftReady] = useState(false);
  const [draftError, setDraftError] = useState(false);
  const [service, setService] = useState("checking");
  const [phase, setPhase] = useState("idle");
  const [seconds, setSeconds] = useState(0);
  const [status, setStatus] = useState("正在检查录音和自动归类服务…");
  const [pending, setPending] = useState(null);
  const [native, setNative] = useState(false);
  const [micDenied, setMicDenied] = useState(false);
  const nativeRecordingRef = useRef(false);
  const recorderRef = useRef(null);
  const streamRef = useRef(null);
  const timerRef = useRef(null);
  const requestRef = useRef(null);
  const activeRef = useRef(false);
  const busyRef = useRef(false);
  const busy = phase !== "idle";
  const configured = service === "ready";
  const partialSaved = saved?.partialText === text;

  useEffect(() => {
    const detect = () => setNative(Boolean(window.QiyeNative?.recordAudio));
    detect();
    window.addEventListener("qiye-native-ready", detect);
    return () => window.removeEventListener("qiye-native-ready", detect);
  }, []);

  useEffect(() => {
    try {
      setText(localStorage.getItem(accountStorageKey("quickRecordDraft")) || "");
      setDraftReady(true);
    }
    catch { setDraftError(true); }
  }, []);

  useEffect(() => {
    if (!draftReady) return;
    try {
      if (text) localStorage.setItem(accountStorageKey("quickRecordDraft"), text);
      else localStorage.removeItem(accountStorageKey("quickRecordDraft"));
      setDraftError(false);
    } catch { setDraftError(true); }
  }, [text, draftReady]);

  useEffect(() => {
    const input = inputRef.current;
    if (!input || window.CSS?.supports("field-sizing: content")) return;
    input.style.height = "auto";
    input.style.height = input.scrollHeight + "px";
  }, [text]);

  function releaseMicrophone() {
    clearInterval(timerRef.current);
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }

  useEffect(() => {
    activeRef.current = true;
    return () => {
      activeRef.current = false;
      requestRef.current?.abort();
      if (nativeRecordingRef.current) window.QiyeNative?.cancelRecording();
      const recorder = recorderRef.current;
      if (recorder) { recorder.onstop = null; if (recorder.state !== "inactive") recorder.stop(); }
      releaseMicrophone();
    };
  }, []);

  async function checkService(signal) {
    setService("checking");
    try {
      const response = await fetch("/api/voice/transcribe", { signal: AbortSignal.any([AbortSignal.timeout(15000), ...(signal ? [signal] : [])]) });
      const data = await response.json();
      if (signal?.aborted) return;
      if (response.ok && data.configured) setPending(null);
      setService(response.status === 401 ? "locked" : response.ok && data.configured ? "ready" : "unavailable");
      setStatus(response.status === 401 ? "登录后可录音并自动归类。当前可手动记录饮水和运动。" : response.ok && data.configured ? "保存时自动归类，写入后可撤销。" : "自动归类暂不可用，仍可手动记录饮水和运动。");
    } catch (error) {
      if (!signal?.aborted) { setService("unavailable"); setStatus("连接失败，仍可手动记录饮水和运动。"); }
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    checkService(controller.signal);
    return () => controller.abort();
  }, [session]);

  function saveRecords(result) {
    if (!result.records.length) return;
    try {
      const receipt = onSave(result);
      onSaved({ receipt, records: result.records, partialText: result.issues.length ? text : null });
      setPending(null);
      if (!result.issues.length) setText("");
      setStatus(`已写入${result.records.length}项，已更新对应栏目和统计。${result.issues.length ? "其余内容未保存，原文已保留；再次提交时请去掉已保存的部分。" : "可以查看或撤销本次记录。"}`);
    } catch (error) { setPending(null); setStatus(`未保存：${error.message || "保存失败，请重试"} 输入已保留，可重新识别。`); }
  }

  async function processText(value, now = new Date(), signal) {
    setPhase("extracting");
    setStatus("正在识别并保存到对应栏目…");
    let result;
    if (configured) {
      const response = await fetch("/api/voice/records", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: value, recordedAt: now.toISOString() }), signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]) });
      const data = await response.json();
      if (response.status === 401) setService("locked");
      if (!response.ok) throw new Error(data.error || "记录理解失败，请重试");
      result = data;
    }
    if (!result) {
      const local = parseQuickRecords(value, now);
      result = { records: local.records.map((record) => ({ kind: record.value.type === "water" ? "water" : "exercise", action: "add", value: record.value })), issues: local.issues };
    }
    if (!activeRef.current || signal?.aborted) return;
    const prepared = onPrepare(result.records);
    const issues = [...result.issues, ...prepared.issues];
    const submission = { ...prepared, issues };
    if (configured && prepared.records.length && !issues.length) saveRecords(submission);
    else {
      setPending(submission);
      setStatus(!prepared.records.length ? "没有可写入的记录，请按提示补充。" : issues.length ? "部分内容需要补充，请核对后再保存。" : "已在本机识别，请核对后保存。");
    }
  }

  async function transcribe(blob, recordedAt) {
    if (!activeRef.current) return;
    setPhase("transcribing");
    setStatus("正在识别语音…");
    const controller = new AbortController();
    requestRef.current = controller;
    try {
      const form = new FormData();
      const extension = blob.type.includes("mp4") ? "m4a" : blob.type.includes("ogg") ? "ogg" : "webm";
      form.append("audio", blob, `recording.${extension}`);
      const response = await fetch("/api/voice/transcribe", { method: "POST", body: form, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]) });
      const data = await response.json();
      if (response.status === 401) setService("locked");
      if (!response.ok) throw new Error(data.error || "识别失败，请重试");
      if (!activeRef.current || controller.signal.aborted) return;
      const combined = [text.trim(), data.text].filter(Boolean).join("\n");
      setText(combined);
      await processText(combined, recordedAt, controller.signal);
    } catch (error) {
      if (activeRef.current && error.name !== "AbortError") setStatus(`未保存：${error.message || "识别失败，请重试"}。已识别的文字会保留。`);
    } finally {
      busyRef.current = false;
      requestRef.current = null;
      if (activeRef.current) setPhase("idle");
    }
  }

  async function startRecording() {
    if (busyRef.current) return;
    if (service === "locked") { setStatus("请先登录账号，录音权限会在开始录音时申请。输入已保留。"); onSettings(); return; }
    if (!configured) { await checkService(); return; }
    if (window.QiyeNative?.recordAudio) {
      busyRef.current = true;
      nativeRecordingRef.current = true;
      setMicDenied(false);
      setPhase("permission");
      setStatus("请允许七夜online使用麦克风…");
      const recordedAt = new Date();
      try {
        const blob = await window.QiyeNative.recordAudio(() => {
          if (!activeRef.current) return;
          setPhase("recording");
          setSeconds(0);
          setPending(null);
          setStatus("手机正在录音，说完后点“停止并保存”。切到后台会取消录音。");
          let elapsed = 0;
          timerRef.current = setInterval(() => setSeconds(++elapsed), 1000);
        });
        clearInterval(timerRef.current);
        nativeRecordingRef.current = false;
        await transcribe(blob, recordedAt);
      } catch (error) {
        clearInterval(timerRef.current);
        nativeRecordingRef.current = false;
        busyRef.current = false;
        if (activeRef.current) {
          setPhase("idle");
          setMicDenied(error.name === "NotAllowedError");
          setStatus(error.message || "手机录音启动失败，请重试。");
        }
      }
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) { setStatus("当前浏览器不支持录音，请使用手机输入法的语音按钮填写文字。"); return; }
    busyRef.current = true;
    setPhase("permission");
    setStatus("请允许浏览器使用麦克风…");
    const recordedAt = new Date();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!activeRef.current) { stream.getTracks().forEach((track) => track.stop()); return; }
      streamRef.current = stream;
      const mimeType = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus"].find((type) => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      recorderRef.current = recorder;
      const chunks = [];
      recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = () => {
        recorder.onstop = null;
        releaseMicrophone();
        busyRef.current = false;
        setPhase("idle");
        setStatus("录音失败，请重试或使用手机输入法语音。");
      };
      recorder.onstop = () => {
        releaseMicrophone();
        recorderRef.current = null;
        transcribe(new Blob(chunks, { type: recorder.mimeType }), recordedAt);
      };
      recorder.start();
      setPending(null);
      setPhase("recording");
      setSeconds(0);
      setStatus("正在录音，说完后点击“停止并保存”，自动归类到对应栏目。");
      let elapsed = 0;
      timerRef.current = setInterval(() => {
        elapsed += 1;
        setSeconds(elapsed);
        if (elapsed >= 60 && recorder.state === "recording") recorder.stop();
      }, 1000);
    } catch (error) {
      releaseMicrophone();
      busyRef.current = false;
      if (activeRef.current) {
        setPhase("idle");
        setStatus(error.name === "NotAllowedError" ? "麦克风权限未开启，请在浏览器权限中允许录音，或使用输入法语音。" : "无法启动麦克风，请检查设备后重试。");
      }
    }
  }

  function stopRecording() {
    if (nativeRecordingRef.current) {
      clearInterval(timerRef.current);
      setPhase("transcribing");
      setStatus("正在处理手机录音…");
      window.QiyeNative.stopRecording();
      return;
    }
    if (recorderRef.current?.state === "recording") {
      setPhase("transcribing");
      setStatus("正在处理录音…");
      recorderRef.current.stop();
    }
  }

  function cancelRecording() {
    if (nativeRecordingRef.current) window.QiyeNative.cancelRecording();
    else {
      if (recorderRef.current) { recorderRef.current.onstop = null; recorderRef.current.stop(); recorderRef.current = null; }
      releaseMicrophone();
      busyRef.current = false;
      setPhase("idle");
      setStatus("录音已取消，未保存任何内容。");
    }
  }

  async function submit(event) {
    event.preventDefault();
    if (!text.trim() || busyRef.current || pending?.records.length || partialSaved) return;
    busyRef.current = true;
    const controller = new AbortController();
    requestRef.current = controller;
    try { await processText(text, new Date(), controller.signal); }
    catch (error) { if (activeRef.current && error.name !== "AbortError") setStatus(`未保存：${error.message || "记录理解失败，请重试"}。输入已保留。`); }
    finally { busyRef.current = false; requestRef.current = null; if (activeRef.current) setPhase("idle"); }
  }

  function cancelProcessing() {
    requestRef.current?.abort();
    if (nativeRecordingRef.current) window.QiyeNative?.cancelRecording();
    setStatus("已取消处理，未保存任何内容。输入已保留。");
  }

  return (
    <section className={`panel quick-record-panel ${styles.root}`} aria-label="语音快速记录" aria-busy={busy || service === "checking"}>
      {!standalone && <h2>快速记录</h2>}
      <form onSubmit={submit} className={styles.composer}>
        <textarea ref={inputRef} id={inputId} aria-label="记录内容" aria-describedby={`${inputId}-status`} className={styles.input} rows={2} maxLength={2000} value={text} disabled={busy || (!draftReady && !draftError)} placeholder={configured ? "例如，喝了 300 毫升水，看到《某部剧》第 8 集" : "例如，喝了 300 毫升水，散步 20 分钟"} onChange={(event) => { setText(event.target.value); setPending(null); }} />
        <div className={styles.actions}>
          {!["transcribing", "extracting"].includes(phase) && <button className={styles.recordButton} type="button" aria-pressed={phase === "recording"} disabled={phase !== "recording" && (busy || service === "checking" || (configured && partialSaved))} onClick={phase === "recording" ? stopRecording : startRecording}>
            {(configured || phase === "recording") && <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="9" y="2" width="6" height="12" rx="3" /><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8" /></svg>}
            {phase === "recording" ? `停止并保存 · ${seconds}s` : phase === "permission" ? "等待麦克风…" : service === "locked" ? "去设置登录" : service === "unavailable" ? "重试连接" : service === "checking" ? "连接中…" : native ? "手机录音" : "开始录音"}
          </button>}
          {phase === "recording" && <button className={styles.textButton} type="button" onClick={cancelRecording}>取消录音</button>}
          {phase === "idle" && !pending?.records.length && <button className={styles.saveButton} type="submit" disabled={service === "checking" || !text.trim() || partialSaved}>{configured ? "保存到各栏目" : "核对记录"}</button>}
          {["transcribing", "extracting"].includes(phase) && <button className={styles.textButton} type="button" onClick={cancelProcessing}>取消处理</button>}
        </div>
      </form>
      {draftError && <p role="alert" className={styles.status}>无法更新本机草稿，离开前请先复制文字。</p>}
      {partialSaved && !status.startsWith("已写入") && <p className={styles.status}>原文中已有记录保存成功，请先去掉已保存的部分。</p>}
      {micDenied && native && <button className={styles.textButton} type="button" onClick={() => window.QiyeNative.openPermissions()}>开启麦克风权限</button>}
      {standalone && draftReady && !text && !busy && !pending && !saved && <div className={styles.examples} role="group" aria-label="填入示例，可修改后保存">
        {[["喝水 300 ml", "喝了300毫升水"], ["散步 20 分钟", "散步20分钟"], ["跑步 30 分钟", "跑步30分钟"]].map(([label, value]) => (
          <button key={value} type="button" aria-label={`填入示例：${label}`} onClick={() => { setText(value); inputRef.current.focus(); }}>{label}</button>
        ))}
      </div>}
      <p id={`${inputId}-status`} className={`${styles.status} ${status.startsWith("已写入") ? styles.saved : ""}`} role="status">{(["transcribing", "extracting", "permission"].includes(phase) || service === "checking") && <span className={styles.loadingDots} aria-hidden="true"><i /><i /><i /></span>}{status}</p>
      {pending && <div className={styles.results}>
        {pending.issues.map((issue, index) => <p className={styles.issue} key={index}>{issue}</p>)}
        {pending.records.map((record, index) => <p key={index}>{describeQuickRecord(record)}</p>)}
        {pending.records.length > 0 && <button type="button" className={styles.saveButton} disabled={busy || service === "checking"} onClick={() => saveRecords(pending)}>{pending.issues.length ? "仅保存已识别的" : "确认保存"}{pending.records.length}项</button>}
      </div>}
      {saved && <div className={styles.results}>
        <p className={styles.issue}>最近一次已保存</p>
        {saved.records.map((record, index) => <div className={styles.savedRow} key={index}><p>{describeQuickRecord(record)}</p><button type="button" className={styles.textButton} disabled={busy} onClick={() => onOpen(record)}>查看{record.label}</button></div>)}
        <button type="button" className={styles.textButton} disabled={busy} onClick={() => { try { const message = onUndo(saved.receipt); onSaved(null); setStatus(message); } catch (error) { setStatus(error.message || "撤销失败，请稍后重试"); } }}>撤销本次记录</button>
      </div>}
      <details className={styles.disclosure}>
        <summary>支持的栏目与录入说明</summary>
        <p>可写入饮水、饮食、运动、体重、任务、习惯、观影、资产、订阅、旅行、纪念日、星光目标、生活记录、基金及指数追踪。更新已有内容时请说清完整名称；缺少字段或存在同名记录时会提示补充。</p>
        <p>观影可说“看到《某部剧》第二季第8集”，会将该季前8集标为已看；“看了第8集”只记录这一集。不说季数时沿用片单当前季或唯一的一季，请先将作品加入片单。</p>
        <p>录音最多60秒。在线识别会将本次录音和文字发送到 Cloudflare，已有记录在本机匹配。完整识别后直接保存，有缺项时由你确认可保存的部分。</p>
      </details>
    </section>
  );
}
