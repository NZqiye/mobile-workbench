import { randomUUID } from "node:crypto";
import { mergeWatchImport } from "./watch-import.js";
import {
  encodeWatchSyncHead,
  readWatchSyncHead,
  watchSyncHeadId,
  watchSyncHeadName,
} from "./sync-server.js";

export function buildScheduledWatchState(currentItems, payload, options = {}, now = Date.now()) {
  if (!currentItems || typeof currentItems !== "object" || Array.isArray(currentItems)) {
    throw Object.assign(new Error("请先在工作台完成一次 Trakt 同步。"), { code: "watch_head_missing" });
  }
  const merged = mergeWatchImport(currentItems, payload, now, options);
  return {
    ...merged,
    items: {
      ...currentItems,
      consultations: merged.consultations,
      watchCheckins: merged.watchCheckins,
    },
  };
}

export async function applyScheduledTraktImport(config, payload, options = {}, signal) {
  for (let attempt = 0; attempt < 3; attempt++) {
    signal?.throwIfAborted();
    const current = await readWatchSyncHead(config, signal);
    if (!current) throw Object.assign(new Error("请先在工作台完成一次 Trakt 同步。"), { code: "watch_head_missing" });
    const state = buildScheduledWatchState(current.items, payload, options);
    const note = encodeWatchSyncHead(state.items);
    const revision = randomUUID();
    const title = `${config.userId}:${watchSyncHeadName}`;
    let query = config.supabase.from("workbench_records").update({
      page: config.page,
      title,
      meta: revision,
      note,
    }).eq("id", watchSyncHeadId(config.userId)).eq("page", config.page)
      .eq("title", title).eq("meta", current.revision).select("id,meta");
    if (signal) query = query.abortSignal(signal);
    const { data, error } = await query;
    if (error) throw Object.assign(new Error("云端观影记录保存失败，请稍后重试。"), { code: "storage_unavailable" });
    if (!data?.length) continue;
    const saved = await readWatchSyncHead(config, signal);
    if (saved?.revision === revision) {
      return {
        summary: state.summary,
        consultations: state.consultations,
        watchCheckins: state.watchCheckins,
        revision,
      };
    }
  }
  throw Object.assign(new Error("其他设备正在更新观影记录，请稍后重试。"), { code: "sync_conflict" });
}
