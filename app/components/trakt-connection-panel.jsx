"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { runTraktSync, waitForTraktRetry } from "../../lib/trakt-client";
import styles from "./trakt-connection-panel.module.css";

function syncTime(value) {
  const date = new Date(value);
  return value && Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(date)
    : "尚未同步";
}

function isMappedEvent(event) {
  const season = event?.mappedSeason;
  return season !== "" && season != null && Number.isInteger(Number(season)) && Number(season) >= 0
    && Number.isInteger(Number(event.mappedEpisode)) && Number(event.mappedEpisode) > 0;
}

function canRetryEvent(event, allowNumber = false) {
  const season = event?.season === "" || event?.season == null ? NaN : Number(event.season);
  return event?.id != null && !isMappedEvent(event) && (Number.isSafeInteger(Number(event.episodeTmdbId)) && Number(event.episodeTmdbId) > 0
    || allowNumber && Number.isInteger(season) && season >= 0 && Number(event.episode) > 0);
}

function partialSyncMessage(action, reason, automaticRetries = 0, providerName = "Trakt") {
  const details = {
    pagination_changed: `${providerName} 在分页读取期间更新了记录`,
    source_changed: `${providerName} 记录在同步期间发生了变化`,
    activity_check_unavailable: `暂时无法核对 ${providerName} 的最新状态`,
  };
  const detail = details[reason] || `${providerName} 尚未完成完整性核对`;
  const retryNote = automaticRetries > 0 ? `（已自动重试 ${automaticRetries} 次）` : "";
  return `${action}未完成：${detail}${retryNote}。已保存本次读到的记录；请稍后重试“${action}”，重复记录会自动跳过。`;
}

export default function TraktConnectionPanel({ session, androidApp, onApply, onExport, consultations = [], watchCheckins = [] }) {
  const [connection, setConnection] = useState(null);
  const [busy, setBusy] = useState("");
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const [paused, setPaused] = useState(null);
  const [authorization, setAuthorization] = useState(null);
  const [summary, setSummary] = useState(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const lifecycle = useRef(null);
  const operation = useRef(0);
  const apply = useRef(onApply);
  apply.current = onApply;
  const exportSource = useRef(onExport);
  exportSource.current = onExport;
  const inFlight = useRef(false);
  const lastCheck = useRef(0);
  const owner = session?.user.id;
  const primary = owner === "personal-workbench";
  const providerName = connection?.providerName || (connection?.provider === "ducklog" ? "Ducklog" : "Trakt");
  const supportsRatings = connection?.supportsRatings !== false;

  async function api(path, body, signal = lifecycle.current?.signal) {
    if (path.split("?")[0] === "status") return retryRequest(() => requestOnce(path, body, signal), signal);
    return requestOnce(path, body, signal);
  }

  async function requestOnce(path, body, signal) {
    signal?.throwIfAborted();
    const response = await fetch(`/api/trakt/${path}`, {
      method: body ? "POST" : "GET", cache: "no-store",
      headers: { Accept: "application/json", "X-Workbench-Account": owner, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.any([AbortSignal.timeout(60000), ...(signal ? [signal] : [])]),
    });
    const data = await response.json().catch(error => {
      if (response.ok) throw error;
      return {};
    });
    if (!response.ok) {
      const failure = new Error(data.error || "观影服务连接暂时不可用，请稍后重试。");
      failure.code = data.code;
      const temporary = [408, 429, 500, 502, 503, 504].includes(response.status) || data.code === "busy";
      failure.retryable = temporary && data.retryable !== false;
      failure.retryAfter = Number(data.retryAfter || response.headers?.get("Retry-After")) || 0;
      throw failure;
    }
    return data;
  }

  function waitForResume(signal) {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      setPaused({ resume(proceed) {
        signal.removeEventListener("abort", abort);
        setPaused(null);
        if (proceed) resolve();
        else reject(new Error("已停止本次同步。"));
      } });
    });
  }

  async function retryRequest(send, signal, report) {
    const maxRetries = report ? 4 : 2;
    let retries = 0;
    while (true) {
      signal.throwIfAborted();
      try {
        return await send();
      } catch (failure) {
        signal.throwIfAborted();
        const networkError = failure.name === "TimeoutError" || failure.name === "SyntaxError"
          || failure.name === "TypeError" && /fetch|network|load failed|terminated/i.test(failure.message);
        if (!networkError && !failure.retryable) throw failure;
        const reason = networkError ? "网络中断或响应不完整" : failure.message.replace(/。$/, "");
        if (retries === maxRetries) {
          if (!report) throw new Error(reason);
          report(reason + "。同步已暂停，请保持本页打开，稍后点“继续同步”。");
          await waitForResume(signal);
          retries = 0;
        } else {
          const seconds = Math.max(2 ** (retries + 1), Math.min(300, failure.retryAfter || 0));
          retries++;
          report?.(`${reason}，${seconds} 秒后重试（${retries}/${maxRetries}）`);
          await waitForTraktRetry(seconds * 1000, signal);
        }
        report?.("");
      }
    }
  }

  async function synchronize(signal = lifecycle.current.signal, force = false) {
    const current = ++operation.current;
    inFlight.current = true;
    lastCheck.current = Date.now();
    setBusy(force ? "full-syncing" : "syncing"); setError(""); setSummary(null); setConfirmDisconnect(false);
    let partialSaved = false;
    let progress = "";
    const showProgress = notice => {
      if (signal.aborted || current !== operation.current) return;
      const saved = partialSaved ? `上一轮的部分 ${providerName} 记录已保存。` : "";
      setFeedback(saved + progress + (notice ? " · " + notice : ""));
    };
    try {
      const result = await runTraktSync({
        signal, force,
        request: body => {
          const data = body.step === "start" ? { ...body, resumable: true } : body;
          return retryRequest(() => api("sync", data, signal), signal, showProgress);
        },
        applyImport: payload => retryRequest(() => apply.current(payload, signal), signal, showProgress),
        exportTmdb: details => {
          if (signal.aborted || current !== operation.current) return;
          if (details.lastSyncedAt) {
            setConnection(previous => ({ ...previous, needsInitialSync: false, lastSyncedAt: details.lastSyncedAt }));
          }
          setSummary(details.applyResult || null);
          setBusy("exporting");
          const saved = details.applyResult ? `${providerName} 已保存。` : `${providerName} 记录已是最新。`;
          const onProgress = message => {
            if (!signal.aborted && current === operation.current) setFeedback(saved + message);
          };
          onProgress("正在更新 TMDB 评分与片单…");
          return exportSource.current?.({ ...details, onProgress });
        },
        onProgress: message => {
          progress = message;
          showProgress();
        },
        onPartialSaved: () => {
          partialSaved = true;
          if (!signal.aborted && current === operation.current) setFeedback(`上一轮的部分 ${providerName} 记录已保存，正在自动重新同步…`);
        },
      });
      if (signal.aborted || current !== operation.current) return;
      setSummary(result);
      if (!result.lastSyncedAt && !result.partial && (result.imported === true || result.unchanged === true)) {
        setConnection(previous => ({ ...previous, needsInitialSync: false }));
      }
      const partialAction = result.sourceSnapshot?.mode === "incremental" ? "增量更新" : fullSyncAction;
      const sourceMessage = result.unchanged ? `${providerName} 记录已是最新。`
        : result.partial ? partialSyncMessage(partialAction, result.sourceSnapshot?.reason, result.automaticRetries, providerName)
          : result.incremental ? `${providerName} 变化已增量同步。`
            : supportsRatings ? `${providerName} 观影记录与评分已保存。` : `${providerName} 观影记录已保存。`;
      const localCacheMessage = result.localCacheSaved === false
        ? "云端保存已完成，但本机缓存写入失败；重新打开可从云端恢复。"
        : "";
      const tmdb = result.tmdb;
      const exportIncomplete = tmdb?.ok === false || tmdb?.failed > 0 || tmdb?.pending > 0 || tmdb?.errors?.length > 0;
      const remaining = Number.isSafeInteger(tmdb?.pending) ? tmdb.pending + (tmdb.failed || 0) : 0;
      const confirmed = tmdb?.exported ? `TMDB 本次已确认 ${tmdb.exported} 项。`
        : tmdb?.ok && !exportIncomplete ? "TMDB 已是最新。" : "";
      setFeedback(sourceMessage + localCacheMessage + confirmed + (remaining ? `TMDB 还有 ${remaining} 项待处理。` : ""));
      if (exportIncomplete) {
        const firstError = tmdb.errors?.[0];
        const reason = (typeof firstError === "string" ? firstError : firstError?.message) || "TMDB 同步未全部完成。";
        setError(remaining ? `${reason.replace(/。$/, "")}。稍后点“增量更新”继续。` : reason);
      }
      try {
        const status = await api("status", null, signal);
        if (!signal.aborted && current === operation.current) setConnection(status);
      } catch {
        if (!signal.aborted && current === operation.current) {
          setError(previous => `${previous ? `${previous} ` : ""}连接状态暂时无法刷新，请点击“重新检查连接”重试。`);
        }
      }
    } catch (failure) {
      if (signal.aborted || current !== operation.current) return;
      setError(failure.message || "同步中断，请重试；重复记录会自动跳过。");
      setFeedback(partialSaved ? `上一轮的部分 ${providerName} 记录已保存。` : "");
      if (failure.code === "needs_authorization") setConnection(previous => ({ ...previous, connected: false, needsAuthorization: true }));
    } finally {
      if (!signal.aborted && current === operation.current) { inFlight.current = false; setBusy(""); setPaused(null); }
    }
  }

  async function retryUnmapped() {
    const signal = lifecycle.current.signal;
    const current = ++operation.current;
    const titles = consultations.filter(item => retryTitles.has(item));
    inFlight.current = true;
    setBusy("remapping"); setError(""); setFeedback(`正在重试尚未匹配的 ${providerName} 观看记录…`); setSummary(null);
    try {
      const result = await api("remap", { consultations: titles, watchCheckins: retryRecords, provider: connection?.provider || "trakt" }, signal);
      if (!Array.isArray(result.payload?.consultations) || !Array.isArray(result.payload?.watchCheckins)) {
        throw new Error("未能读取重试结果，请稍后再试。");
      }
      const applied = await apply.current(result.payload, signal);
      if (signal.aborted || current !== operation.current) return;
      const mapped = Number(result.summary?.mapped ?? result.payload.remapSummary?.mapped ?? result.payload.remapSummary?.remapped) || 0;
      const unresolved = Number.isSafeInteger(applied?.unmapped)
        ? applied.unmapped
        : Number(result.summary?.unmapped ?? result.payload.remapSummary?.unmapped ?? result.payload.remapSummary?.unresolved) || 0;
      const localCacheMessage = applied?.localCacheSaved === false
        ? "云端已保存，但本机缓存写入失败；重新打开可从云端恢复。"
        : mapped ? "观看进度已重新核对。" : "";
      const mappingMessage = mapped
        ? `本次尝试匹配 ${mapped} 次观看；当前仍有 ${unresolved} 条观看记录未匹配。`
        : `本次尝试未找到可确认的对应集数，仍有 ${unresolved} 条观看记录未匹配；原始记录已保留。`;
      setFeedback(`${mappingMessage}${localCacheMessage}`);
      setSummary({ remapped: mapped, unresolved, unmapped: unresolved });
    } catch (failure) {
      if (signal.aborted || current !== operation.current) return;
      setError(failure.message || "重试未完成，请稍后再试。"); setFeedback("");
    } finally {
      if (!signal.aborted && current === operation.current) { inFlight.current = false; setBusy(""); }
    }
  }

  async function waitForAuthorization(attempt, current, signal) {
    setBusy("authorizing");
    setFeedback(`请在 ${providerName} 授权页面完成授权，然后回到这里。授权成功后会自动同步。`);
    while (!signal.aborted && current === operation.current) {
      await waitForTraktRetry(2500, signal);
      if (current !== operation.current) return;
      const status = await api(`status?attemptId=${encodeURIComponent(attempt.attemptId)}`, null, signal);
      if (signal.aborted || current !== operation.current) return;
      setConnection(status);
      if (status.connected) {
        setAuthorization(null);
        await synchronize(signal);
        return;
      }
      if (!status.pending) throw new Error(status.error || `授权未完成或已过期，请重新连接 ${providerName}。`);
    }
  }

  async function refresh() {
    const signal = lifecycle.current.signal;
    const current = ++operation.current;
    inFlight.current = true;
    lastCheck.current = Date.now();
    setBusy("checking"); setError(""); setFeedback("");
    try {
      const status = await api("status", null, signal);
      if (signal.aborted || current !== operation.current) return;
      setConnection(status);
      if (status.pending && status.attemptId) {
        setAuthorization(status);
        await waitForAuthorization(status, current, signal);
      }
    } catch (failure) {
      if (!signal.aborted && current === operation.current) setError(failure.message || `无法读取 ${providerName} 连接状态，请重试。`);
    } finally {
      if (!signal.aborted && current === operation.current) { inFlight.current = false; setBusy(""); }
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    lifecycle.current = controller;
    inFlight.current = false;
    setPaused(null);
    setConnection(null); setAuthorization(null); setSummary(null); setFeedback(""); setError(""); setConfirmDisconnect(false);
    if (primary) refresh();
    return () => { controller.abort(); operation.current++; };
  }, [owner]);

  useEffect(() => {
    if (!primary) return;
    const resume = () => {
      if (document.visibilityState !== "visible" || inFlight.current || Date.now() - lastCheck.current < 5 * 60 * 1000) return;
      refresh();
    };
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    return () => { window.removeEventListener("focus", resume); document.removeEventListener("visibilitychange", resume); };
  }, [owner]);

  async function connect() {
    const signal = lifecycle.current.signal;
    const current = ++operation.current;
    inFlight.current = true;
    // Open while the click is active; Android keeps the workbench open via its external-link handler.
    const popup = androidApp ? null : window.open("about:blank", "_blank", "popup,width=560,height=720");
    let opened = false;
    if (popup) popup.opener = null;
    setBusy("connecting"); setError(""); setSummary(null); setFeedback(`正在准备 ${providerName} 授权页…`);
    try {
      const result = await api("connect", {}, signal);
      if (signal.aborted || current !== operation.current) { popup?.close(); return; }
      setAuthorization(result);
      if (androidApp) window.location.assign(result.authorizationUrl);
      else if (popup && !popup.closed) popup.location.replace(result.authorizationUrl);
      opened = true;
      await waitForAuthorization(result, current, signal);
    } catch (failure) {
      if (!signal.aborted && current === operation.current) {
        if (popup && !popup.closed && !opened) popup.close();
        setError(failure.message || "授权未完成，请重试。"); setFeedback("");
      }
    } finally {
      if (!signal.aborted && current === operation.current) { inFlight.current = false; setBusy(""); }
    }
  }

  async function disconnect() {
    const signal = lifecycle.current.signal;
    const current = ++operation.current;
    inFlight.current = true;
    setBusy("disconnecting"); setError(""); setConfirmDisconnect(false);
    try {
      await api("disconnect", {}, signal);
      if (signal.aborted || current !== operation.current) return;
      setConnection(previous => ({ ...previous, connected: false, pending: false, needsAuthorization: false }));
      setAuthorization(null); setSummary(null); setFeedback(`已断开 ${providerName} 连接，导入过的观影记录会保留。`);
    } catch (failure) {
      if (!signal.aborted && current === operation.current) setError(failure.message || "断开失败，请重试。");
    } finally {
      if (!signal.aborted && current === operation.current) { inFlight.current = false; setBusy(""); }
    }
  }

  const connected = connection?.connected;
  const pending = busy === "authorizing";
  const needsInitialSync = connection?.needsInitialSync ?? !connection?.lastSyncedAt;
  const syncLabel = busy === "syncing" ? "更新中…" : "增量更新";
  const fullSyncAction = needsInitialSync ? "首次完整同步" : "完整同步";
  const fullSyncLabel = busy === "full-syncing" ? "同步中…" : fullSyncAction;
  const allowNumberRetry = connection?.provider === "ducklog";
  const { unmappedCount, retryCount, retryRecords, retryTitles } = useMemo(() => {
    const consultationsById = new Map();
    for (const item of consultations) {
      const id = String(item.id);
      if (!consultationsById.has(id)) consultationsById.set(id, item);
    }
    const retryRecords = [];
    const retryTitles = new Set();
    let unmappedCount = 0;
    let retryCount = 0;
    for (const record of watchCheckins) {
      if (record?.mode !== "trakt-unmapped") continue;
      const history = record.traktHistory || [];
      const events = history.filter(event => event && event.sourceActive !== false && !event.excluded && !isMappedEvent(event));
      unmappedCount += events.length;
      if (!events.length) continue;
      const title = consultationsById.get(String(record.consultationId));
      const tmdbId = Number(record.tmdbId || title?.tmdbId);
      const mediaType = record.tmdbMediaType || title?.tmdbMediaType;
      if (mediaType !== "tv" || !Number.isSafeInteger(tmdbId) || tmdbId <= 0) continue;
      const eligibleCount = events.filter(event => canRetryEvent(event, allowNumberRetry)).length;
      if (eligibleCount === 0) continue;
      retryCount += eligibleCount;
      retryRecords.push(events.length === history.length ? record : { ...record, traktHistory: events });
      if (title) retryTitles.add(title);
    }
    return { unmappedCount, retryCount, retryRecords, retryTitles };
  }, [consultations, watchCheckins, allowNumberRetry]);
  return <section className={`panel ${styles.panel}`} aria-label={`${providerName} 观影同步`} aria-busy={Boolean(busy) && !paused}>
    <div className="panel-head"><div><h2>{providerName} 观影同步</h2><p>播放器里记一次，观影记录自动带回来</p></div><span className={`tag ${connected ? styles.connected : ""}`}>{connected ? "已连接" : pending ? "等待授权" : "未连接"}</span></div>
    <p className={styles.description}>每天北京时间早上 7 点左右自动增量更新，首次同步会完整导入观影记录。</p>
    {!primary ? <p className={styles.feedback}>{owner ? `请切换到主账号，再连接你自己的 ${providerName}。` : `请先登录上方的工作台账号，再连接 ${providerName}。`}</p>
      : <>
        {connected && <div className={styles.identity}><strong>{connection.username || `${providerName} 已授权`}</strong><span>上次同步 · {syncTime(connection.lastSyncedAt)}</span></div>}
        {connection?.configured === false && <p className={styles.feedback}>{providerName} 接入尚未配置完成，配置好后即可在这里一键授权。</p>}
        {connection?.needsAuthorization && <p className={styles.feedback}>需要连接或重新授权 {providerName}；已有观影记录会保留。</p>}
        <div className={styles.actions}>
          {paused ? <>
            <button className={`chip-button ${styles.primary}`} type="button" onClick={() => paused.resume(true)}>继续同步</button>
            <button className="chip-button" type="button" onClick={() => paused.resume(false)}>停止本次同步</button>
          </> : connected ? <>
            <button className={`chip-button ${needsInitialSync ? "" : styles.primary}`} type="button" disabled={Boolean(busy) || needsInitialSync} title={needsInitialSync ? "请先完成首次完整同步，再使用增量更新。" : undefined} onClick={() => synchronize(lifecycle.current.signal, false)}>{syncLabel}</button>
            <button className={`chip-button ${needsInitialSync ? styles.primary : ""}`} type="button" disabled={Boolean(busy)} onClick={() => synchronize(lifecycle.current.signal, true)}>{fullSyncLabel}</button>
            {unmappedCount > 0 && <button className="chip-button" type="button" disabled={Boolean(busy) || retryCount === 0} title={retryCount ? (allowNumberRetry ? "按季集编号或单集 TMDB ID 重新匹配；匹配取决于 TMDB 是否能找到对应剧集。" : "仅尝试带有单集 TMDB ID 的记录；匹配取决于 TMDB 是否能在对应剧集下找到相同单集 ID。") : "这些记录缺少可用于匹配的单集信息。"} onClick={retryUnmapped}>{busy === "remapping" ? "映射中…" : `尝试映射（${retryCount}）`}</button>}
          </>
            : <button className={`chip-button ${styles.primary}`} type="button" disabled={Boolean(busy) || !connection?.configured} onClick={connect}>{busy === "connecting" ? "准备授权…" : busy === "checking" ? "检查连接…" : pending ? `等待 ${providerName} 授权…` : connection?.needsAuthorization ? `重新授权 ${providerName}` : `连接 ${providerName}`}</button>}
          {!paused && !pending && (connected || connection?.pending) && <button className="chip-button" type="button" disabled={Boolean(busy)} onClick={() => setConfirmDisconnect(true)}>断开连接</button>}
          {pending && <button className="chip-button" type="button" onClick={disconnect}>取消本次授权</button>}
          {error && !busy && <button className="chip-button" type="button" onClick={refresh}>重新检查连接</button>}
          {authorization?.authorizationUrl && <a className={styles.link} href={authorization.authorizationUrl} target="_blank" rel="noopener noreferrer" onClick={event => { if (androidApp) { event.preventDefault(); window.location.assign(authorization.authorizationUrl); } }}>打开 {providerName} 授权页</a>}
        </div>
        {confirmDisconnect && <div className={styles.confirm}><p>断开后停止同步，已经导入的记录会保留。</p><div className={styles.actions}><button className="chip-button" type="button" onClick={disconnect}>确认断开</button><button className="chip-button" type="button" onClick={() => setConfirmDisconnect(false)}>取消</button></div></div>}
        {busy && feedback && <p className={styles.feedback} role="status">{feedback}</p>}
        {error && <p className={styles.error} role="alert">{error}</p>}
        {summary?.summary && <dl className={styles.results}>
          <div><dt>新增作品</dt><dd>{summary.summary.addedTitles} 部</dd></div>
          <div><dt>新增观看</dt><dd>{summary.summary.addedHistory} 次</dd></div>
          <div><dt>重复观看记录</dt><dd>跳过 {summary.summary.matchedHistory} 次</dd></div>
        </dl>}
        {Number.isSafeInteger(summary?.remapped) && !summary.summary && <dl className={styles.results}>
          <div><dt>重新匹配</dt><dd>{summary.remapped} 次观看</dd></div>
          <div><dt>当前未匹配</dt><dd>{summary.unresolved} 次观看</dd></div>
        </dl>}
      </>}
  </section>;
}
