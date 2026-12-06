import { mergeWatchImport } from "./watch-import";

const resources = [
  ["history", "观看历史"],
  ["movies", "电影评分"],
  ["shows", "剧集评分"],
  ["seasons", "季度评分"],
  ["episodes", "单集评分"],
];

async function exportSavedSource(exportTmdb, details, result) {
  if (!exportTmdb) return result;
  try { return { ...result, tmdb: await exportTmdb(details) }; }
  catch (error) { return { ...result, tmdb: { ok: false, exported: 0, failed: 1, errors: [error.message || "TMDB 同步未完成，请重试。"] } }; }
}

// Only acknowledge a stable full read after the caller has saved and checked both collections.
async function runTraktSyncOnce({ request, applyImport, exportTmdb, signal, force = false, onProgress = () => {} }) {
  signal?.throwIfAborted();
  onProgress("正在检查 Trakt 的更新…");
  const start = await request({ step: "start", force });
  signal?.throwIfAborted();
  if (start.unchanged) return exportSavedSource(exportTmdb, { accountId: start.accountId, signal }, { unchanged: true, imported: false });
  if (!start.syncId) throw new Error("未能开始同步，请重试。");
  let payload = { version: 1, source: "trakt", consultations: [], watchCheckins: [] };
  const manifest = {};
  for (const [resource, label] of resources) {
    let pageCount = 1;
    let itemCount;
    let recordCount = 0;
    for (let page = 1; page <= pageCount; page++) {
      signal?.throwIfAborted();
      onProgress(`正在读取${label} · 第 ${page} 页${pageCount > 1 ? ` / ${pageCount}` : ""}`);
      const result = await request({ step: "page", syncId: start.syncId, resource, page });
      if (!Array.isArray(result.payload?.consultations) || !Array.isArray(result.payload?.watchCheckins)
        || !Number.isInteger(result.pageCount) || result.pageCount < 1 || result.pageCount > 10000
        || !Number.isSafeInteger(result.itemCount) || result.itemCount < 0
        || !Number.isSafeInteger(result.recordCount) || result.recordCount < 0 || result.recordCount > result.itemCount) {
        throw new Error("Trakt 返回的数据不完整，请重新同步。");
      }
      if (page > 1 && (pageCount !== result.pageCount || itemCount !== result.itemCount)) {
        throw new Error("Trakt 记录在分页读取期间发生变化，请重新同步。");
      }
      pageCount = result.pageCount;
      itemCount = result.itemCount;
      recordCount += result.recordCount;
      const merged = mergeWatchImport(payload, result.payload);
      payload = { ...payload, consultations: merged.consultations, watchCheckins: merged.watchCheckins };
      for (const name of ["consultations", "watchCheckins"]) {
        if (new Blob([JSON.stringify({ name, value: payload[name] })]).size > 4 * 1024 * 1024) {
          throw new Error("观影记录已超过单次同步上限，尚未写入，请先整理记录。");
        }
      }
    }
    if (recordCount !== itemCount) throw new Error("Trakt 返回的数据不完整，请重新同步。");
    manifest[resource] = { pageCount, itemCount };
  }
  signal?.throwIfAborted();
  const verified = await request({ step: "verify", syncId: start.syncId });
  const snapshot = verified.sourceSnapshot;
  if (!snapshot?.complete || !snapshot.stable || !snapshot.accountId || !Number.isFinite(Date.parse(snapshot.snapshotAt))
    || snapshot.accountId !== start.accountId || snapshot.activitiesHash !== start.activitiesHash
    || resources.some(([resource]) => {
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
