import { createClient } from "@supabase/supabase-js";
import { createHash, randomUUID } from "node:crypto";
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

const ordinaryHeadName = "__ordinary_sync_v1";

export function watchSyncHeadId(userId) {
  return syncHeadId(userId, watchSyncHeadName);
}

function syncHeadId(userId, name) {
  const hex = createHash("sha256").update(`${syncPage}\0${userId}\0${name}`).digest("hex").slice(0, 32).split("");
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
  "subscriptionRecords", "travelRecords", "fundPortfolio", "indexTrackerItems", "bookShelf", "cinemaTickets",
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

export function validOrdinaryName(name) {
  return validSyncName(name) && !watchSyncNames.includes(name);
}

function withoutManuscripts(items) {
  return Object.fromEntries(Object.entries(items).filter(([name]) => name !== "novelDocuments" && name !== "deletedIds:novelDocuments"));
}

async function removePrimaryManuscripts(config) {
  if (config.userId !== syncUserId || config.page !== syncPage) return;
  try {
    await config.supabase.from("workbench_records").delete().eq("page", syncPage)
      .in("title", [`${syncUserId}:novelDocuments`, `${syncUserId}:deletedIds:novelDocuments`]);
  } catch {}
}

// Old clients appended a full snapshot for each save. Fetch only the latest values
// without transferring every historical payload.
async function readLegacyOrdinaryItems(config) {
  const pageSize = 250;
  const prefix = `${config.userId}:`;
  const latest = new Set();
  const selected = new Map();
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await config.supabase.from("workbench_records")
      .select("id,title,created_at").eq("page", config.page).like("title", `${prefix}%`)
      .order("created_at", { ascending: false }).order("id", { ascending: false }).range(offset, offset + pageSize - 1);
    if (error || !data) throw new Error("Snapshot index read failed");
    for (const row of data) {
      const name = row.title.slice(prefix.length);
      if (!validOrdinaryName(name) || latest.has(name)) continue;
      latest.add(name);
      selected.set(row.id, name);
    }
    if (data.length < pageSize) break;
  }
  const items = {};
  const ids = [...selected.keys()];
  for (let offset = 0; offset < ids.length; offset += 32) {
    const batch = ids.slice(offset, offset + 32);
    const { data, error } = await config.supabase.from("workbench_records").select("id,title,note")
      .eq("page", config.page).like("title", `${prefix}%`).in("id", batch);
    if (error || data?.length !== batch.length) throw new Error("Incomplete snapshot read");
    const rows = new Map(data.map(row => [row.id, row]));
    for (const id of batch) {
      const name = selected.get(id);
      const row = rows.get(id);
      if (row?.title !== prefix + name) throw new Error("Snapshot changed while reading");
      try { items[name] = JSON.parse(row.note); } catch { items[name] = row.note; }
    }
  }
  return items;
}

export async function readOrdinaryState(config) {
  await removePrimaryManuscripts(config);
  const id = syncHeadId(config.userId, ordinaryHeadName);
  const title = `${config.userId}:${ordinaryHeadName}`;
  const { data, error } = await config.supabase.from("workbench_records").select("id,title,meta,note")
    .eq("id", id).eq("page", config.page).eq("title", title).limit(1);
  if (error) throw new Error("Snapshot read failed");
  const row = data?.[0];
  if (!row) return { items: await readLegacyOrdinaryItems(config), revision: null };
  const document = JSON.parse(row.note);
  const storedItems = document.encoding === "gzip-base64" ? decodeSyncPayload(document.data) : document.items;
  const items = storedItems && typeof storedItems === "object" && !Array.isArray(storedItems)
    ? withoutManuscripts(storedItems)
    : storedItems;
  if (row.id !== id || row.title !== title || !/^[0-9a-f-]{36}$/i.test(row.meta) || document.version !== 1
    || !items || typeof items !== "object" || Array.isArray(items) || !Object.keys(items).every(validOrdinaryName)) {
    throw new Error("Invalid ordinary snapshot");
  }
  return { items, revision: row.meta };
}

export async function writeOrdinaryState(config, current, patch) {
  const items = withoutManuscripts({ ...current.items, ...patch });
  let note = JSON.stringify({ version: 1, items });
  const size = Buffer.byteLength(note, "utf8");
  if (size > syncBodyLimit && size <= watchSyncDecodedLimit) {
    note = JSON.stringify({ version: 1, encoding: "gzip-base64", data: encodeSyncPayload(items) });
  }
  if (Buffer.byteLength(note, "utf8") > syncBodyLimit) {
    throw Object.assign(new Error("云端记录超出同步容量"), { code: "sync_too_large" });
  }
  const id = syncHeadId(config.userId, ordinaryHeadName);
  const revision = randomUUID();
  const row = { page: config.page, title: `${config.userId}:${ordinaryHeadName}`, meta: revision, note };
  const table = config.supabase.from("workbench_records");
  const { data, error } = current.revision === null
    ? await table.insert({ id, ...row }).select("id")
    : await table.update(row).eq("id", id).eq("page", config.page).eq("title", row.title)
      .eq("meta", current.revision).select("id");
  if (error?.code === "23505" || (!error && !data?.length)) return null;
  if (error) throw new Error("Snapshot write failed");
  return { revision };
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
