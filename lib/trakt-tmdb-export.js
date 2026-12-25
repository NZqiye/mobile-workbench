import { createHash, randomUUID } from "node:crypto";
import { fetchTmdb, tmdbToken } from "./tmdb";
import { readWatchSyncHead, syncBodyLimit, syncConfig, watchSyncHeadId, watchSyncHeadName } from "./sync-server";

const exportPage = "integration_exports";
const exportName = "trakt-tmdb-v1";
const exportBudgetMs = 20000;
const tmdbRequestTimeoutMs = 4000;
const receiptReserveMs = 2000;
const exportLeaseMs = 60000;
const exportOperationLimit = 20;
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const positiveId = value => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;
const sourceClock = value => Number.isFinite(Number(value)) ? Number(value) : Date.parse(value || "") || 0;
const isTraktRating = value => value && (value.source === "Trakt" || !value.source && Number.isFinite(Date.parse(value.ratedAt)));
const sourceActive = (source, item) => source && source.sourceActive !== false
  && (!item.traktSourceAccountId || String(item.traktSourceAccountId) === String(source.sourceAccountId || "legacy"));
const historySourceActive = (source, item) => {
  const owner = item.watchSourceAccountId || item.traktSourceAccountId;
  return source && source.sourceActive !== false
    && (!owner || String(owner) === String(source.sourceAccountId || "legacy"));
};

function exportRowId(userId) {
  const hex = digest([exportPage, userId, exportName]).slice(0, 32).split("");
  hex[12] = "5";
  hex[16] = ((parseInt(hex[16], 16) & 3) | 8).toString(16);
  const value = hex.join("");
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}

function exportError(code, message, details = {}) {
  return Object.assign(new Error(message), { code, ...details });
}

export function planTraktTmdbExport(items, options = {}) {
  const operations = new Map();
  let skippedUnsupported = 0;
  const receipts = options.receipts || {};
  const watchingListId = options.watchingListId || "8692632";
  const completedListId = options.completedListId || "8692633";
  function add(operation, source) {
    const version = sourceClock(source?.sourceUpdatedAt || source?.sourceAccountUpdatedAt) || sourceClock(source?.ratedAt);
    const value = { ...operation, sourceVersion: version };
    value.fingerprint = digest([operation, options.destination || "", source?.sourceAccountId || "legacy", source?.ratedAt || ""]);
    if (!operations.has(operation.key) || operations.get(operation.key).sourceVersion <= version) operations.set(operation.key, value);
  }
  for (const item of Array.isArray(items?.consultations) ? items.consultations : []) {
    const selected = item.traktRatingsByAccount?.[item.traktSourceAccountId];
    const rating = selected && Object.hasOwn(selected, "rating") ? selected.rating : item.traktRating;
    const episodeRatings = selected?.episodes || item.traktEpisodeRatings || {};
    const seasonRatings = selected?.seasons || item.traktSeasonRatings || {};
    const mediaId = positiveId(item.tmdbId);
    const mediaType = item.tmdbMediaType;
    if (!mediaId || !["movie", "tv"].includes(mediaType)) {
      skippedUnsupported += [rating, ...Object.values(episodeRatings), ...Object.values(seasonRatings)].filter(value => isTraktRating(value) && sourceActive(value, item)).length;
      continue;
    }
    const target = `${mediaType}:${mediaId}`;
    if (isTraktRating(rating) && sourceActive(rating, item)) {
      const value = Number(rating.rating);
      if (positiveId(rating.ids?.tmdb) === mediaId && Number.isFinite(value) && value >= 0.5 && value <= 10) {
        add({ key: `rating:${target}`, kind: "rating", mediaId, mediaType, value: Math.round(value * 2) / 2 }, rating);
      } else skippedUnsupported++;
    }
    skippedUnsupported += Object.values(seasonRatings).filter(value => isTraktRating(value) && sourceActive(value, item)).length;
    for (const value of Object.values(episodeRatings)) {
      if (!isTraktRating(value) || !sourceActive(value, item)) continue;
      const episodeId = positiveId(value.ids?.tmdb);
      const season = positiveId(value.mappedSeason);
      const episode = positiveId(value.mappedEpisode);
      const score = Number(value.rating);
      if (mediaType !== "tv" || !episodeId || !season || !episode || !Number.isFinite(score) || score < 0.5 || score > 10) { skippedUnsupported++; continue; }
      add({ key: `rating:${target}:s${season}:e${episode}`, kind: "episode-rating", mediaId, mediaType, season, episode, episodeId, value: Math.round(score * 2) / 2 }, value);
    }
    const sourceHistory = new Map();
    const historyOwner = item.watchSourceAccountId || item.traktSourceAccountId;
    for (const record of Array.isArray(items?.watchCheckins) ? items.watchCheckins : []) {
      if (String(record.consultationId) !== String(item.id)
        && !(positiveId(record.tmdbId) === mediaId && record.tmdbMediaType === mediaType)) continue;
      for (const event of record.traktHistory || []) {
        // APP exclusions are local intent. Only Trakt's own source-active flag affects this export.
        if (event?.id == null || historyOwner && String(historyOwner) !== String(event.sourceAccountId || "legacy")) continue;
        const key = `${event.sourceAccountId || "legacy"}:${event.id}`;
        const previous = sourceHistory.get(key);
        if (!previous || sourceClock(event.sourceUpdatedAt) > sourceClock(previous.sourceUpdatedAt)
          || sourceClock(event.sourceUpdatedAt) === sourceClock(previous.sourceUpdatedAt)
          && (event.sourceActive === false || previous.sourceActive !== false && sourceClock(event.mappingUpdatedAt) > sourceClock(previous.mappingUpdatedAt))) sourceHistory.set(key, event);
      }
    }
    const history = new Map([...sourceHistory].filter(([, event]) => historySourceActive(event, item) && Number.isFinite(Date.parse(event.watchedAt))));
    if (!history.size) continue;
    const seasons = (item.seasons || []).filter(season => positiveId(season.seasonNumber));
    const complete = mediaType === "movie" || seasons.length > 0 && seasons.every(season => {
      const number = Number(season.seasonNumber);
      const expected = [...new Set((item.seasonEpisodeNumbers?.[String(number)] || []).map(positiveId))];
      const seen = new Set([...history.values()].filter(event => positiveId(event.episodeTmdbId)
        && Number(event.mappedSeason) === number).map(event => Number(event.mappedEpisode)));
      return expected.length > 0 && expected.every(Boolean) && expected.length === Number(season.episodeCount)
        && expected.every(episode => seen.has(episode));
    });
    const source = {
      sourceAccountId: historyOwner || "legacy",
      sourceUpdatedAt: item.watchSourceAccountId
        ? item.watchSourceUpdatedAt || item.sourceAccountUpdatedAt || 0
        : item.sourceAccountUpdatedAt || 0,
    };
    if (complete) {
      add({ key: `watchlist:${target}`, kind: "watchlist", mediaId, mediaType, action: "remove" }, source);
      add({ key: `list:${completedListId}:${target}`, kind: "list", listId: completedListId, mediaId, mediaType, action: "add" }, source);
      const key = `list:${watchingListId}:${target}`;
      if (receipts[key]?.action === "add" && receipts[key].owned === true) add({ key, kind: "list", listId: watchingListId, mediaId, mediaType, action: "remove" }, source);
    } else {
      add({ key: `list:${watchingListId}:${target}`, kind: "list", listId: watchingListId, mediaId, mediaType, action: "add" }, source);
    }
  }
  return { operations: [...operations.values()], skippedUnsupported };
}

async function exportQuery(query, signal) {
  const { data, error } = await query.abortSignal(signal);
  if (error) throw exportError("export_storage_failed", "出口进度暂时无法保存，请稍后重试");
  return data || [];
}

async function acquireExportLease(config, signal) {
  const id = exportRowId(config.userId);
  const title = `${config.userId}:${exportName}`;
  const data = await exportQuery(config.supabase.from("workbench_records").select("id,meta,note")
    .eq("id", id).eq("page", exportPage).eq("title", title).limit(1), signal);
  const previous = data[0];
  const document = previous ? JSON.parse(previous.note) : { version: 1, receipts: {}, failures: {} };
  if (document.version !== 1 || !document.receipts || typeof document.receipts !== "object" || Array.isArray(document.receipts)
    || !document.failures || typeof document.failures !== "object" || Array.isArray(document.failures)
    || previous && !/^[0-9a-f-]{36}$/i.test(previous.meta)) throw exportError("export_storage_failed", "出口进度格式无效，请保留数据并联系维护者");
  const leaseUntil = Number(document.lease?.until) || 0;
  if (leaseUntil > Date.now()) throw exportError("export_busy", "TMDB 出口正在处理，请稍后重试", {
    retryAfter: Math.min(60, Math.max(1, Math.ceil((leaseUntil - Date.now()) / 1000) + 1)),
  });
  const lease = { id: randomUUID(), until: Date.now() + exportLeaseMs };
  const state = { id, title, meta: randomUUID(), document: { ...document, lease } };
  const row = { id, page: exportPage, title, meta: state.meta, note: JSON.stringify(state.document) };
  const query = config.supabase.from("workbench_records");
  const result = await (previous ? query.update(row).eq("id", id).eq("page", exportPage).eq("title", title).eq("meta", previous.meta).select("id") : query.insert(row).select("id")).abortSignal(signal);
  if (result.error?.code === "23505" || (!result.error && !result.data?.length)) throw exportError("export_busy", "TMDB 出口正在处理，请稍后重试");
  if (result.error) throw exportError("export_storage_failed", "出口进度暂时无法保存，请稍后重试");
  return state;
}

async function saveExportProgress(config, state, document, signal) {
  const meta = randomUUID();
  const note = JSON.stringify(document);
  if (Buffer.byteLength(note, "utf8") > syncBodyLimit) throw exportError("export_storage_full", "出口进度过大，需要整理后再重试");
  const rows = await exportQuery(config.supabase.from("workbench_records").update({ meta, note })
    .eq("id", state.id).eq("page", exportPage).eq("title", state.title).eq("meta", state.meta).select("id"), signal);
  if (!rows.length) throw exportError("export_lease_lost", "出口处理权已更新，请重新重试");
  state.meta = meta;
  state.document = document;
}

async function requestExportTmdb(url, options, signal) {
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(tmdbRequestTimeoutMs)]);
  const response = await fetchTmdb(url, { ...options, signal: requestSignal });
  let data;
  try { data = await response.json(); } catch { throw exportError("tmdb_export_failed", "TMDB 返回格式无效，未确认的项目会保留重试"); }
  if (!response.ok || data?.success === false) throw exportError("tmdb_export_failed", "TMDB 未确认本次操作，请检查授权或稍后重试");
  return data;
}

async function readExportListMembership(operation, settings, signal) {
  const key = `${operation.mediaType}:${operation.mediaId}`;
  const cached = settings.listMembership.get(operation.listId);
  if (cached) return cached.has(key);
  const members = new Set();
  let totalPages, totalResults;
  for (let page = 1; page <= 50; page++) {
    const url = new URL(`https://api.themoviedb.org/4/list/${operation.listId}`);
    url.searchParams.set("page", String(page));
    const data = await requestExportTmdb(url, { headers: { Authorization: `Bearer ${settings.userToken}` } }, signal);
    if (page === 1) {
      totalPages = data?.total_pages;
      totalResults = data?.total_results;
    }
    if (!Array.isArray(data?.results) || !Number.isSafeInteger(totalPages) || totalPages < 0
      || totalPages === 0 && data.results.length > 0 || totalPages > 1 && !data.results.length
      || data.page != null && data.page !== page || data.total_pages !== totalPages || data.total_results !== totalResults
      || data.results.some(item => !positiveId(item?.id) || !["movie", "tv"].includes(item.media_type))) {
      throw exportError("tmdb_list_unconfirmed", "TMDB 片单状态无法确认，保留重试");
    }
    const before = members.size;
    for (const item of data.results) members.add(`${item.media_type}:${Number(item.id)}`);
    if (members.size !== before + data.results.length) throw exportError("tmdb_list_unconfirmed", "TMDB 片单有重复项，保留重试");
    if (page >= totalPages) {
      if (totalResults != null && members.size !== totalResults) throw exportError("tmdb_list_unconfirmed", "TMDB 片单数量未核对通过，保留重试");
      settings.listMembership.set(operation.listId, members);
      return members.has(key);
    }
    if (members.has(key)) return true;
  }
  throw exportError("tmdb_list_unconfirmed", "TMDB 片单较大，本次未确认完整状态，保留重试");
}

async function executeExportOperation(operation, accountId, settings, signal, receipt) {
  const base = "https://api.themoviedb.org";
  if (operation.kind === "list") {
    const present = await readExportListMembership(operation, settings, signal);
    if (present === (operation.action === "add")) return { owned: operation.action === "add" && receipt?.owned === true };
    if (Date.now() >= settings.writeDeadline) return { deferred: true };
    const data = await requestExportTmdb(new URL(`${base}/4/list/${operation.listId}/items`), {
      method: operation.action === "add" ? "POST" : "DELETE", headers: { Authorization: `Bearer ${settings.userToken}` },
      body: JSON.stringify({ items: [{ media_id: operation.mediaId, media_type: operation.mediaType }] }),
    }, signal);
    const item = data.results?.find(value => Number(value.media_id) === operation.mediaId && value.media_type === operation.mediaType);
    if (!item || item.success !== true) {
      settings.listMembership.delete(operation.listId);
      if (await readExportListMembership(operation, settings, signal) !== (operation.action === "add")) throw exportError("tmdb_list_unconfirmed", "TMDB 片单未确认该作品已处理，保留重试");
      return { owned: false };
    }
    const members = settings.listMembership.get(operation.listId);
    const key = `${operation.mediaType}:${operation.mediaId}`;
    if (operation.action === "add") members?.add(key);
    else members?.delete(key);
    return { owned: operation.action === "add" };
  }
  let pathname = `/3/${operation.mediaType}/${operation.mediaId}/rating`;
  if (operation.kind === "episode-rating") {
    pathname = `/3/tv/${operation.mediaId}/season/${operation.season}/episode/${operation.episode}`;
    const episode = await requestExportTmdb(new URL(`${base}${pathname}`), {}, signal);
    if (Number(episode.id) !== operation.episodeId) throw exportError("episode_mapping_changed", "单集 TMDB 编号与映射不一致，已跳过并保留重试");
    pathname += "/rating";
  } else if (operation.kind === "watchlist") pathname = `/3/account/${accountId}/watchlist`;
  if (Date.now() >= settings.writeDeadline) return { deferred: true };
  const url = new URL(`${base}${pathname}`);
  url.searchParams.set("session_id", settings.sessionId);
  const body = operation.kind === "watchlist" ? { media_type: operation.mediaType, media_id: operation.mediaId, watchlist: false } : { value: operation.value };
  const data = await requestExportTmdb(url, { method: "POST", body: JSON.stringify(body) }, signal);
  if (data.success !== true) throw exportError("tmdb_export_unconfirmed", "TMDB 未确认写入成功，保留重试");
}

export async function exportTraktToTmdb(request) {
  const result = { ok: false, exported: 0, failed: 0, pending: 0, skippedUnsupported: 0, unchanged: 0, errors: [] };
  const config = syncConfig(request);
  if (!config) return { ...result, errors: [{ code: "cloud_unconfigured", message: "云端尚未配置，已导入的观影记录不受影响" }] };
  const settings = { sessionId: process.env.TMDB_SESSION_ID, userToken: process.env.TMDB_USER_ACCESS_TOKEN || tmdbToken,
    // Recheck after preflight reads so a write has time to finish and save its receipt.
    writeDeadline: Date.now() + exportBudgetMs - tmdbRequestTimeoutMs - receiptReserveMs,
    listMembership: new Map() };
  if (!tmdbToken || !settings.sessionId) return { ...result, errors: [{ code: "tmdb_unconfigured", message: "TMDB 尚未配置账号授权，观影记录不受影响" }] };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), exportBudgetMs);
  let state;
  try {
    state = await acquireExportLease(config, controller.signal);
    const head = await readWatchSyncHead(config, controller.signal);
    if (!head) return { ...result, ok: true, empty: true, message: "暂无已持久化的观影记录" };
    const plan = planTraktTmdbExport(head.items, {
      receipts: state.document.receipts, destination: digest([tmdbToken, settings.sessionId]),
      watchingListId: process.env.TMDB_WATCHING_LIST_ID, completedListId: process.env.TMDB_COMPLETED_LIST_ID,
    });
    result.skippedUnsupported = plan.skippedUnsupported;
    const queue = plan.operations.filter(operation => state.document.receipts[operation.key]?.fingerprint !== operation.fingerprint);
    result.pending = queue.length;
    result.unchanged = plan.operations.length - queue.length;
    if (!queue.length) return { ...result, ok: true, empty: !plan.operations.length };
    let accountId = positiveId(process.env.TMDB_ACCOUNT_ID);
    if (!accountId && queue.some(operation => operation.kind === "watchlist")) {
      const url = new URL("https://api.themoviedb.org/3/account");
      url.searchParams.set("session_id", settings.sessionId);
      accountId = positiveId((await requestExportTmdb(url, {}, controller.signal)).id);
      if (!accountId) throw exportError("tmdb_account_invalid", "TMDB 账号信息无法确认，保留重试");
    }
    for (const operation of queue.slice(0, exportOperationLimit)) {
      if (Date.now() >= settings.writeDeadline) break;
      if (Date.now() >= state.document.lease.until - 5000) throw exportError("export_lease_lost", "出口处理权已到期，请重新重试");
      const rows = await exportQuery(config.supabase.from("workbench_records").select("meta")
        .eq("id", watchSyncHeadId(config.userId)).eq("page", config.page).eq("title", `${config.userId}:${watchSyncHeadName}`).limit(1), controller.signal);
      if (rows[0]?.meta !== head.revision) throw exportError("source_changed", "观影记录已更新，剩余项目会使用新版本重试");
      try {
        const saved = await executeExportOperation(operation, accountId, settings, controller.signal, state.document.receipts[operation.key]);
        if (saved?.deferred) break;
        const failures = { ...state.document.failures };
        delete failures[operation.key];
        await saveExportProgress(config, state, { ...state.document, failures, receipts: { ...state.document.receipts,
          [operation.key]: { fingerprint: operation.fingerprint, action: operation.action || "rating", owned: saved?.owned === true, sourceRevision: head.revision, succeededAt: Date.now() },
        } }, controller.signal);
        result.exported++;
        result.pending--;
      } catch (error) {
        result.failed++;
        result.pending--;
        const known = typeof error.code === "string" && /^(export_|tmdb_|episode_mapping_changed$)/.test(error.code);
        const code = controller.signal.aborted ? "export_timeout" : known ? error.code : "tmdb_export_failed";
        const message = controller.signal.aborted ? "本次 TMDB 出口已到时限，剩余项目可稍后重试" : known ? error.message : "TMDB 请求暂时失败，已保留重试";
        result.errors.push({ operation: operation.key, code, message });
        if (code.startsWith("export_") || controller.signal.aborted) throw exportError(code, message);
        await saveExportProgress(config, state, { ...state.document, failures: { ...state.document.failures,
          [operation.key]: { fingerprint: operation.fingerprint, code, attemptedAt: Date.now() },
        } }, controller.signal);
      }
    }
    result.ok = result.failed === 0 && result.pending === 0;
    return result;
  } catch (error) {
    const known = typeof error.code === "string" && /^(export_|tmdb_|source_changed$)/.test(error.code);
    const code = controller.signal.aborted ? "export_timeout" : known ? error.code : "export_storage_failed";
    if (!result.errors.some(value => value.code === code)) result.errors.push({ code,
      ...(code === "export_busy" && error.retryAfter ? { retryAfter: error.retryAfter } : {}),
      message: controller.signal.aborted ? "本次 TMDB 出口已到时限，请稍后继续重试" : known ? error.message : "TMDB 出口暂时不可用，观影记录不受影响" });
    return result;
  } finally {
    clearTimeout(timer);
    if (state) {
      try { await saveExportProgress(config, state, { ...state.document, lease: null }, AbortSignal.timeout(2000)); } catch {}
    }
  }
}

export async function readTraktTmdbExportStatus(request) {
  const config = syncConfig(request);
  if (!config) return { configured: false, present: false };
  const id = exportRowId(config.userId);
  const title = config.userId + ":" + exportName;
  const { data, error } = await config.supabase.from("workbench_records").select("meta,note")
    .eq("id", id).eq("page", exportPage).eq("title", title).limit(1);
  if (error) return { configured: true, present: false, error: "storage_unavailable" };
  const row = data?.[0];
  if (!row) return { configured: true, present: false, now: Date.now() };
  try {
    const document = JSON.parse(row.note);
    const receipts = document.receipts && typeof document.receipts === "object" ? document.receipts : {};
    const failures = document.failures && typeof document.failures === "object" ? document.failures : {};
    const now = Date.now();
    const leaseUntil = Number(document.lease?.until) || 0;
    return { configured: true, present: true, now, leaseUntil, leaseActive: leaseUntil > now,
      receiptCount: Object.keys(receipts).length, failureCount: Object.keys(failures).length };
  } catch {
    return { configured: true, present: true, error: "invalid_export_state" };
  }
}
