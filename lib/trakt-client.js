import { mergeWatchImport } from "./watch-import";

const resources = [
  ["history", "观看历史"],
  ["movies", "电影评分"],
  ["shows", "剧集评分"],
  ["seasons", "季度评分"],
  ["episodes", "单集评分"],
];
const resourceLabels = new Map(resources);
const batchSize = 3;
const importPayloadLimit = 32 * 1024 * 1024;

export function waitForTraktRetry(ms, signal) {
  return new Promise((resolve, reject) => {
    const done = () => { signal?.removeEventListener("abort", abort); resolve(); };
    const timer = setTimeout(done, ms);
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
  });
}

async function exportSavedSource(exportTmdb, details, result, receipt) {
  if (receipt.accountId != null && receipt.accountId !== details.accountId) {
    throw new Error("Trakt 同步回执与当前账号不一致，请重新检查连接。");
  }
  const lastSyncedAt = Number.isFinite(Date.parse(receipt.lastSyncedAt)) ? receipt.lastSyncedAt : "";
  const saved = { ...result, lastSyncedAt };
  if (!exportTmdb) return saved;
  try { return { ...saved, tmdb: await exportTmdb({ ...details, lastSyncedAt }) }; }
  catch (error) {
    details.signal?.throwIfAborted();
    return { ...saved, tmdb: { ok: false, exported: 0, failed: 1, errors: [error.message || "TMDB 同步未完成，请重试。"] } };
  }
}

async function applyPartialSnapshot({ payload, snapshot, start, applyImport, signal, onProgress }) {
  if (!snapshot || snapshot.complete !== false || snapshot.stable !== false
    || snapshot.accountId !== start.accountId || !Number.isFinite(Date.parse(snapshot.snapshotAt))) {
    throw new Error("Trakt 临时快照核对未通过，请重新同步。");
  }
  onProgress("Trakt 仍在更新，先保存已经读取到的记录…");
  const result = await applyImport({ ...payload, sourceSnapshot: snapshot }, signal);
  signal?.throwIfAborted();
  return { ...result, imported: true, partial: true, pendingReconcile: true,
    sourceSnapshot: snapshot, accountId: snapshot.accountId };
}

function mergeConvertedPages(payload, pages) {
  for (const item of pages) {
    if (!Array.isArray(item.payload?.consultations) || !Array.isArray(item.payload?.watchCheckins)) {
      throw new Error("Trakt 返回的数据不完整，请重新同步。");
    }
    const merged = mergeWatchImport(payload, item.payload);
    payload = { ...payload, consultations: merged.consultations, watchCheckins: merged.watchCheckins };
    for (const name of ["consultations", "watchCheckins"]) {
      if (new Blob([JSON.stringify({ name, value: payload[name] })]).size > importPayloadLimit) {
        throw new Error("本次 Trakt 数据超过客户端处理上限，尚未写入，请稍后重试。");
      }
    }
  }
  return payload;
}

async function convertCollectedPages({ request, syncId, selectedResources, rawResources, payload, signal, onProgress }) {
  let convertedCount = 0;
  let conversionComplete = false;
  const batchCount = selectedResources.reduce((count, [resource]) => count + Math.ceil((rawResources[resource]?.length || 0) / batchSize), 0);
  let convertedBatches = 0;
  for (const [resource, label] of selectedResources) {
    const pages = rawResources[resource] || [];
    for (let offset = 0; offset < pages.length; offset += batchSize) {
      signal?.throwIfAborted();
      const group = pages.slice(offset, offset + batchSize);
      onProgress(`正在整理${label} · 第 ${group[0].page}–${group.at(-1).page} 页`);
      const result = await request({ step: "convert", syncId, resource,
        pages: group.map(({ page, records }) => ({ page, records })) });
      signal?.throwIfAborted();
      const recordCount = group.reduce((count, item) => count + item.records.length, 0);
      if (!Array.isArray(result.pages) || result.pages.length !== group.length
        || result.pages.some((item, index) => item.page !== group[index].page
          || item.recordCount !== group[index].records.length
          || !Array.isArray(item.payload?.consultations) || !Array.isArray(item.payload?.watchCheckins))) {
        throw new Error("Trakt 数据整理未能完整完成，请重新同步。");
      }
      if (result.recordCount !== recordCount || !Number.isSafeInteger(result.recordCount)) {
        throw new Error("Trakt 数据整理未能完整完成，请重新同步。");
      }
      payload = mergeConvertedPages(payload, result.pages);
      convertedCount += result.recordCount;
      conversionComplete = result.conversionComplete === true;
      convertedBatches++;
      if (conversionComplete !== (convertedBatches === batchCount)) {
        throw new Error("Trakt 数据整理未能完整完成，请重新同步。");
      }
    }
  }
  return { payload, convertedCount, conversionComplete };
}

async function saveStableIncremental({ payload, snapshot, start, applyImport, request, exportTmdb, signal, onProgress }) {
  if (!snapshot || snapshot.complete !== false || snapshot.stable !== true || snapshot.incremental !== true
    || snapshot.mode !== "incremental" || snapshot.accountId !== start.accountId
    || !Number.isFinite(Date.parse(snapshot.snapshotAt))) {
    throw new Error("Trakt 增量快照核对未通过，请重新同步。");
  }
  onProgress("正在保存 Trakt 增量记录并核对云端结果…");
  const result = await applyImport({ ...payload, sourceSnapshot: snapshot }, signal);
  signal?.throwIfAborted();
  const completed = await request({ step: "complete", syncId: start.syncId });
  if (completed.completed !== true) throw new Error("Trakt 增量同步进度核对未完成，请重新同步。");
  signal?.throwIfAborted();
  return exportSavedSource(exportTmdb, { payload, applyResult: result, sourceSnapshot: snapshot, accountId: snapshot.accountId, signal },
    { ...result, imported: true, incremental: true, sourceSnapshot: snapshot, accountId: snapshot.accountId }, completed);
}

// Only acknowledge a stable full read after the caller has saved and checked both collections.
async function runTraktSyncOnce({ request, applyImport, exportTmdb, signal, force = false, onProgress = () => {} }) {
  signal?.throwIfAborted();
  onProgress("正在检查 Trakt 的更新…");
  const start = await request({ step: "start", force, verifyHistory: true });
  signal?.throwIfAborted();
  if (start.unchanged) return exportSavedSource(exportTmdb, { accountId: start.accountId, signal }, { unchanged: true, imported: false }, start);
  if (!start.syncId) throw new Error("未能开始同步，请重试。");
  const selectedResources = Array.isArray(start.resourcesToRead)
    ? start.resourcesToRead.map(resource => [resource, resourceLabels.get(resource)])
    : resources;
  if (!selectedResources.length || selectedResources.some(([resource, label]) => !resourceLabels.has(resource) || !label)
    || new Set(selectedResources.map(([resource]) => resource)).size !== selectedResources.length) {
    throw new Error("Trakt 同步资源范围无效，请重新同步。");
  }
  const incremental = start.mode === "incremental";
  let payload = { version: 1, source: "trakt", consultations: [], watchCheckins: [] };
  const manifest = {};
  const rawResources = {};
  let rawBytes = 0;
  for (const [resource, label] of selectedResources) {
    let pageCount;
    let itemCount;
    let recordCount = 0;
    let page = 1;
    while (pageCount === undefined || page <= pageCount) {
      signal?.throwIfAborted();
      onProgress(`正在读取${label} · 第 ${page} 页${pageCount ? ` / ${pageCount}` : ""}`);
      const result = await request({ step: "batch", syncId: start.syncId, resource, page, count: batchSize });
      const pages = Array.isArray(result.pages) ? result.pages : [];
      if (!pages.length && !result.partial) throw new Error("Trakt 返回的数据不完整，请重新同步。");
      rawResources[resource] ||= [];
      for (let offset = 0; offset < pages.length; offset++) {
        const item = pages[offset];
        const expectedPage = page + offset;
        if (item.page !== expectedPage || !Array.isArray(item.records) || item.records.length !== item.recordCount
          || !Number.isInteger(item.pageCount) || item.pageCount < 1 || item.pageCount > 10000
          || !Number.isSafeInteger(item.itemCount) || item.itemCount < 0
          || !Number.isSafeInteger(item.recordCount) || item.recordCount < 0 || item.recordCount > item.itemCount) {
          throw new Error("Trakt 返回的数据不完整，请重新同步。");
        }
        const reconciled = item.paginationReconciled === true && item.page === item.pageCount
          && pageCount === item.pageCount && recordCount + item.recordCount === item.itemCount;
        if (!result.partial && pageCount !== undefined && (pageCount !== item.pageCount || itemCount !== item.itemCount) && !reconciled) {
          throw new Error("Trakt 记录在分页读取期间发生变化，请重新同步。");
        }
        pageCount = item.pageCount;
        itemCount = item.itemCount;
        recordCount += item.recordCount;
        rawBytes += new Blob([JSON.stringify(item.records)]).size;
        if (rawBytes > importPayloadLimit) {
          throw new Error("本次 Trakt 原始数据超过客户端处理上限，尚未写入，请稍后重试。");
        }
        rawResources[resource].push({ page: item.page, records: item.records });
      }
      if (result.partial) {
        const converted = await convertCollectedPages({ request, syncId: start.syncId, selectedResources,
          rawResources, payload, signal, onProgress });
        if (!converted.conversionComplete) throw new Error("Trakt 部分数据整理未完成，请重新同步。");
        return applyPartialSnapshot({ payload: converted.payload, snapshot: result.sourceSnapshot, start, applyImport, signal, onProgress });
      }
      page += pages.length;
    }
    if (recordCount !== itemCount) throw new Error("Trakt 返回的数据不完整，请重新同步。");
    manifest[resource] = { pageCount, itemCount };
  }
  const converted = await convertCollectedPages({ request, syncId: start.syncId, selectedResources,
    rawResources, payload, signal, onProgress });
  if (!converted.conversionComplete || converted.convertedCount !== Object.values(rawResources).flat().reduce((count, item) => count + item.records.length, 0)) {
    throw new Error("Trakt 数据整理未能完整完成，请重新同步。");
  }
  payload = converted.payload;
  signal?.throwIfAborted();
  let verified;
  do {
    signal?.throwIfAborted();
    verified = await request({ step: "verify", syncId: start.syncId });
    if (verified.checking) {
      if (!Number.isInteger(verified.page) || !Number.isInteger(verified.pageCount)
        || verified.page < 1 || verified.page >= verified.pageCount || verified.pageCount !== manifest.history?.pageCount) {
        throw new Error("Trakt 历史复核进度无效，请重新同步。");
      }
      onProgress(`正在复核截止时间内的观看历史 · 第 ${verified.page} 页 / ${verified.pageCount}`);
    }
  } while (verified.checking);
  const snapshot = verified.sourceSnapshot;
  if (!snapshot?.accountId || !Number.isFinite(Date.parse(snapshot.snapshotAt))
    || snapshot.accountId !== start.accountId || snapshot.activitiesHash !== start.activitiesHash) {
    throw new Error("Trakt 完整性核对未通过，请重新同步。");
  }
  if (verified.partial || snapshot.complete === false && snapshot.stable === false) {
    return applyPartialSnapshot({ payload, snapshot, start, applyImport, signal, onProgress });
  }
  if (incremental) {
    if (snapshot.complete !== false || snapshot.stable !== true || snapshot.incremental !== true || snapshot.mode !== "incremental"
      || selectedResources.some(([resource]) => {
        const read = snapshot.resources?.[resource];
        return read?.pageCount !== manifest[resource].pageCount || read?.itemCount !== manifest[resource].itemCount
          || !Array.isArray(read.pagesRead) || read.pagesRead.length !== read.pageCount
          || read.pagesRead.some((page, index) => page !== index + 1);
      })) throw new Error("Trakt 增量完整性核对未通过，请重新同步。");
    return saveStableIncremental({ payload, snapshot, start, applyImport, request, exportTmdb, signal, onProgress });
  }
  if (snapshot.complete !== true || snapshot.stable !== true || selectedResources.some(([resource]) => {
      const read = snapshot.resources?.[resource];
      return read?.pageCount !== manifest[resource].pageCount || read?.itemCount !== manifest[resource].itemCount
        || !Array.isArray(read.pagesRead) || read.pagesRead.length !== read.pageCount
        || read.pagesRead.some((page, index) => page !== index + 1);
    })) throw new Error("Trakt 完整性核对未通过，请重新同步。");
  payload = { ...payload, sourceSnapshot: snapshot };
  signal?.throwIfAborted();
  onProgress("正在合并记录并核对云端保存结果…");
  const result = await applyImport(payload, signal);
  signal?.throwIfAborted();
  const completed = await request({ step: "complete", syncId: start.syncId });
  if (completed.completed !== true) throw new Error("Trakt 同步进度核对未完成，请重新同步。");
  signal?.throwIfAborted();
  return exportSavedSource(exportTmdb, { payload, applyResult: result, sourceSnapshot: snapshot, accountId: snapshot.accountId, signal },
    { ...result, imported: true }, completed);
}

export async function runTraktSync(options) {
  const maxAttempts = 3;
  let lastPartial;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const result = await runTraktSyncOnce(options);
      const changedDuringRead = ["pagination_changed", "source_changed"].includes(result.sourceSnapshot?.reason);
      if (!result.partial || !changedDuringRead || attempt === maxAttempts - 1) {
        return attempt ? { ...result, automaticRetries: attempt } : result;
      }
      lastPartial = result;
      options.onPartialSaved?.(result);
    } catch (error) {
      if (options.signal?.aborted || error?.code !== "source_changed") throw error;
      if (attempt === maxAttempts - 1) {
        if (lastPartial) return { ...lastPartial, automaticRetries: attempt };
        throw error;
      }
    }
    options.onProgress?.("Trakt 记录在读取期间发生变化，正在自动重新同步…");
  }
  return lastPartial;
}
