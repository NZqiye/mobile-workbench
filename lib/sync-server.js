import { createClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import { requestAccountId } from "./access-auth.js";
import { decodeSyncPayload, encodeSyncPayload, watchSyncDecodedLimit } from "./watch-sync-codec.js";

// 访问码解锁后，所有云端读写都在服务端用 service_role 完成，
// 浏览器不再直连数据库（anon key 因此不再是数据入口）。
export const syncUserId = "personal-workbench";
export const syncPage = "app_state";
export const syncBodyLimit = 4 * 1024 * 1024;
export const syncWatchEncodedLimit = Math.floor(syncBodyLimit * 0.9);
export const watchSyncHeadName = "__watch_sync_v1";
export const watchSyncNames = ["consultations", "watchCheckins", "deletedIds:consultations", "deletedIds:watchCheckins", "deletedTmdbWatchlist"];

export function watchSyncHeadId(userId) {
  const hex = createHash("sha256").update(`${syncPage}\0${userId}\0${watchSyncHeadName}`).digest("hex").slice(0, 32).split("");
  hex[12] = "5";
  hex[16] = ((parseInt(hex[16], 16) & 3) | 8).toString(16);
  const id = hex.join("");
  return `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`;
}

export function decodeWatchSyncHead(row, config) {
  if (!row) return null;
  const document = JSON.parse(row.note);
  const items = document?.version === 2 && document.encoding === "gzip-base64"
    ? decodeSyncPayload(document.data, watchSyncDecodedLimit)
    : document?.items;
  if (row.id !== watchSyncHeadId(config.userId) || row.title !== `${config.userId}:${watchSyncHeadName}`
    || typeof row.meta !== "string" || !/^[0-9a-f-]{36}$/i.test(row.meta)
    || ![1, 2].includes(document?.version) || !items || Array.isArray(items)
    || watchSyncNames.some(name => !Array.isArray(items[name]))) throw new Error("Invalid watch snapshot");
  return { revision: row.meta, items: Object.fromEntries(watchSyncNames.map(name => [name, items[name]])) };
}

export function encodeWatchSyncHead(items) {
  const note = JSON.stringify({ version: 2, encoding: "gzip-base64", data: encodeSyncPayload(items) });
  if (Buffer.byteLength(note, "utf8") > syncWatchEncodedLimit) {
    throw Object.assign(new Error("观影同步记录压缩后仍然过大"), { code: "watch_sync_too_large" });
  }
  return note;
}

export async function readWatchSyncHead(config, signal) {
  const query = config.supabase.from("workbench_records")
    .select("id,title,meta,note").eq("id", watchSyncHeadId(config.userId)).eq("page", config.page)
    .eq("title", `${config.userId}:${watchSyncHeadName}`).limit(1);
  if (signal) query.abortSignal(signal);
  const { data, error } = await query;
  if (error) throw new Error("Watch snapshot read failed");
  return decodeWatchSyncHead(data?.[0], config);
}
const syncCollections = new Set([
  "notes", "plans", "consultations", "dietRecords", "exerciseRecords", "weightRecords",
  "watchCheckins", "anniversaries", "lifeGoals", "habits", "assetRecords",
  "subscriptionRecords", "travelRecords", "fundPortfolio", "indexTrackerItems", "bookShelf", "novelDocuments",
]);
const syncSettings = new Set([
  "deletedTmdbWatchlist", "waterTarget", "deletedHabitIds", "assets", "watchAssets",
  "fundCodes", "petSupplies", "petSuppliesUpdatedAt", "petRewardHistory", "assetOrder",
]);

export function validSyncName(name) {
  if (typeof name !== "string") return false;
  return syncCollections.has(name) || syncSettings.has(name)
    || (name.startsWith("deletedIds:") && syncCollections.has(name.slice("deletedIds:".length)))
    || /^done:\d{4}-\d{2}-\d{2}$/.test(name);
}

export function syncConfig(request) {
  const userId = requestAccountId(request);
  if (!userId) return null;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) return null;
  return {
    userId,
    page: syncPage,
    supabase: createClient(url, serviceKey, { auth: { persistSession: false } }),
  };
}

// 与前端原本的 meta 文案保持一致（北京时间 M/D HH:MM）
export function nowText(date = new Date()) {
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const get = (type) => parts.find((part) => part.type === type)?.value ?? "";
  return `${Number(get("month"))}/${Number(get("day"))} ${get("hour")}:${get("minute")}`;
}
