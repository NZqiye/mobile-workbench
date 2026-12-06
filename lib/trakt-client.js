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

async function exportSavedSource(exportTmdb, details, result) {
  if (!exportTmdb) return result;
  try { return { ...result, tmdb: await exportTmdb(details) }; }
  catch (error) { return { ...result, tmdb: { ok: false, exported: 0, failed: 1, errors: [error.message || "TMDB 同步未完成，请重试。"] } }; }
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
    { ...result, imported: true, incremental: true, sourceSnapshot: snapshot, accountId: snapshot.accountId });
}

// Only acknowledge a stable full read after the caller has saved and checked both collections.
async function runTraktSyncOnce({ request, applyImport, exportTmdb, signal, force = false, onProgress = () => {} }) {
  signal?.throwIfAborted();
  onProgress("正在检查 Trakt 的更新…");
  const start = await request({ step: "start", force });
  signal?.throwIfAborted();
  if (start.unchanged) return exportSavedSource(exportTmdb, { accountId: start.accountId, signal }, { unchanged: true, imported: false });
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
      for (let offset = 0; offset < pages.length; offset++) {
        const item = pages[offset];
        const expectedPage = page + offset;
        if (item.page !== expectedPage || !Array.isArray(item.payload?.consultations) || !Array.isArray(item.payload?.watchCheckins)
          || !Number.isInteger(item.pageCount) || item.pageCount < 1 || item.pageCount > 10000
          || !Number.isSafeInteger(item.itemCount) || item.itemCount < 0
          || !Number.isSafeInteger(item.recordCount) || item.recordCount < 0 || item.recordCount > item.itemCount) {
          throw new Error("Trakt 返回的数据不完整，请重新同步。");
        }
        if (pageCount !== undefined && (pageCount !== item.pageCount || itemCount !== item.itemCount)) {
          throw new Error("Trakt 记录在分页读取期间发生变化，请重新同步。");
        }
        pageCount = item.pageCount;
        itemCount = item.itemCount;
        recordCount += item.recordCount;
        const merged = mergeWatchImport(payload, item.payload);
        payload = { ...payload, consultations: merged.consultations, watchCheckins: merged.watchCheckins };
        for (const name of ["consultations", "watchCheckins"]) {
          if (new Blob([JSON.stringify({ name, value: payload[name] })]).size > importPayloadLimit) {
            throw new Error("本次 Trakt 数据超过客户端处理上限，尚未写入，请稍后重试。");
          }
        }
      }
      if (result.partial) {
        return applyPartialSnapshot({ payload, snapshot: result.sourceSnapshot, start, applyImport, signal, onProgress });
      }
      page += pages.length;
    }
    if (recordCount !== itemCount) throw new Error("Trakt 返回的数据不完整，请重新同步。");
    manifest[resource] = { pageCount, itemCount };
  }
  signal?.throwIfAborted();
  const verified = await request({ step: "verify", syncId: start.syncId });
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
  return exportSavedSource(exportTmdb, { payload, applyResult: result, sourceSnapshot: snapshot, accountId: snapshot.accountId, signal }, { ...result, imported: true });
}

export async function runTraktSync(options) {
  try {
    return await runTraktSyncOnce(options);
  } catch (error) {
    if (options.signal?.aborted || error?.code !== "source_changed") throw error;
    options.onProgress?.("Trakt 记录刚有更新，正在自动重新同步…");
    return runTraktSyncOnce(options);
  }
}
