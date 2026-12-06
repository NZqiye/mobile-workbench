import { isAuthorized, isSameOrigin, readJson, unauthorizedResponse } from "../../../lib/access-auth";
import { decodeWatchSyncHead, encodeWatchSyncHead, nowText, readWatchSyncHead, syncBodyLimit, syncConfig, validSyncName, watchSyncHeadId, watchSyncHeadName, watchSyncNames } from "../../../lib/sync-server";
import { decodeSyncPayload, encodeSyncPayload } from "../../../lib/watch-sync-codec";
import { mergeNovelDocuments } from "../../../lib/novel-studio";
import { randomUUID } from "node:crypto";

const syncReadPageSize = 250;
const syncReadPageLimit = 40;

function unconfigured() {
  return Response.json({ error: "云同步尚未配置服务端密钥" }, { status: 503 });
}

function syncFailure() {
  return Response.json({ error: "云端记录读写失败，请稍后重试" }, { status: 500 });
}

function syncConflict() {
  return Response.json({ error: "云端观影记录已更新，请重新读取后合并保存；旧版本客户端请刷新升级", code: "SYNC_CONFLICT" }, { status: 409 });
}

async function readLegacyWatchItems(config) {
  const entries = await Promise.all(watchSyncNames.map(async name => {
    const { data, error } = await config.supabase.from("workbench_records").select("note")
      .eq("page", config.page).eq("title", `${config.userId}:${name}`)
      .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(1);
    if (error) throw new Error("Legacy watch snapshot read failed");
    const value = data?.[0] ? JSON.parse(data[0].note) : [];
    if (!Array.isArray(value)) throw new Error("Invalid legacy watch snapshot");
    return [name, value];
  }));
  return Object.fromEntries(entries);
}

async function saveWatchItems(config, body, patch) {
  if (!Object.hasOwn(body, "expectedRevision") || (body.expectedRevision !== null
    && (typeof body.expectedRevision !== "string" || !/^[0-9a-f-]{36}$/i.test(body.expectedRevision)))) return syncConflict();
  const current = await readWatchSyncHead(config);
  if ((current?.revision ?? null) !== body.expectedRevision) return syncConflict();
  const items = { ...(current?.items || await readLegacyWatchItems(config)), ...patch };
  let note;
  try { note = encodeWatchSyncHead(items); } catch {
    return Response.json({ error: "观影同步记录压缩后仍然过大" }, { status: 413 });
  }
  const revision = randomUUID();
  const row = { page: config.page, title: `${config.userId}:${watchSyncHeadName}`, meta: revision, note };
  const table = config.supabase.from("workbench_records");
  const { data, error } = current
    ? await table.update(row).eq("id", watchSyncHeadId(config.userId)).eq("page", config.page)
      .eq("title", row.title).eq("meta", current.revision).select("id")
    : await table.insert({ id: watchSyncHeadId(config.userId), ...row }).select("id");
  if (error?.code === "23505" || (!error && !data?.length)) return syncConflict();
  if (error) return syncFailure();
  return Response.json({ ok: true, revision });
}

export async function GET(request) {
  if (!isAuthorized(request)) return unauthorizedResponse();
  const config = syncConfig(request);
  if (!config) return unconfigured();

  const latest = new Map();
  let watchHead = null;
  try {
    for (let page = 0; page < syncReadPageLimit; page++) {
      const { data, error } = await config.supabase.from("workbench_records")
        .select("id,title,meta,note,created_at").eq("page", config.page)
        .like("title", `${config.userId}:%`).order("created_at", { ascending: false })
        .order("id", { ascending: false }).range(page * syncReadPageSize, (page + 1) * syncReadPageSize - 1);
      if (error) return syncFailure();
      for (const row of data || []) {
        const name = String(row.title).slice(config.userId.length + 1);
        if (name === watchSyncHeadName) watchHead = decodeWatchSyncHead(row, config);
        else if (name === "novelDocuments") {
          try { latest.set(name, JSON.stringify(mergeNovelDocuments(JSON.parse(latest.get(name) || "[]"), JSON.parse(row.note)))); } catch {}
        } else if (validSyncName(name) && !latest.has(name)) latest.set(name, row.note);
      }
      if ((data?.length || 0) < syncReadPageSize) break;
      if (page === syncReadPageLimit - 1) return Response.json({ error: "云端历史记录过多，需要整理后再同步", code: "SYNC_HISTORY_LIMIT" }, { status: 503 });
    }
  } catch {
    return syncFailure();
  }
  const items = {};
  for (const [name, note] of latest) {
    try {
      items[name] = JSON.parse(note);
    } catch {
      items[name] = note;
    }
  }
  if (watchHead) Object.assign(items, watchHead.items);
  const plain = JSON.stringify({ items, userId: config.userId, revision: watchHead?.revision ?? null });
  if (Buffer.byteLength(plain, "utf8") > syncBodyLimit) {
    return Response.json({ compressedItems: encodeSyncPayload({ items }), userId: config.userId, revision: watchHead?.revision ?? null }, { headers: { "Cache-Control": "private, no-store" } });
  }
  return Response.json({ items, userId: config.userId, revision: watchHead?.revision ?? null }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request) {
  if (!isSameOrigin(request)) return Response.json({ error: "来源不受信任" }, { status: 403 });
  if (!isAuthorized(request)) return unauthorizedResponse();
  const config = syncConfig(request);
  if (!config) return unconfigured();

  let body;
  try {
    body = await readJson(request, syncBodyLimit);
  } catch (error) {
    return Response.json({ error: error.message === "请求体过大" ? error.message : "请求格式无效" }, { status: error.message === "请求体过大" ? 413 : 400 });
  }
  if (body?.watchEncoding === "gzip-base64" && typeof body.watchItems === "string") {
    try {
      body = { items: decodeSyncPayload(body.watchItems), expectedRevision: body.expectedRevision };
    } catch {
      return Response.json({ error: "观影同步压缩数据无效" }, { status: 400 });
    }
  }

  if (Object.hasOwn(body, "items")) {
    const patch = body.items;
    if (Object.hasOwn(body, "name") || !patch || typeof patch !== "object" || Array.isArray(patch)
      || !Array.isArray(patch.consultations) || !Array.isArray(patch.watchCheckins)
      || Object.keys(patch).some(name => !watchSyncNames.includes(name) || !Array.isArray(patch[name]))) {
      return Response.json({ error: "观影同步数据格式无效" }, { status: 400 });
    }
    try { return await saveWatchItems(config, body, patch); } catch { return syncFailure(); }
  }

  const name = body?.name;
  if (!validSyncName(name)) {
    return Response.json({ error: "数据项名称无效" }, { status: 400 });
  }

  if (watchSyncNames.includes(name)) {
    if (!Array.isArray(body.value)) return Response.json({ error: "观影同步数据格式无效" }, { status: 400 });
    try { return await saveWatchItems(config, body, { [name]: body.value }); } catch { return syncFailure(); }
  }

  const title = `${config.userId}:${name}`;
  const { error } = await config.supabase
    .from("workbench_records")
    .insert({ page: config.page, title, meta: nowText(), note: JSON.stringify(body?.value ?? null) })
    .select("id");
  if (error) return Response.json({ error: "云端记录保存失败，请稍后重试" }, { status: 500 });

  // Retain earlier snapshots: deleting every other id can erase a concurrent writer's save.
  return Response.json({ ok: true });
}
