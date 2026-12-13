import { isAuthorized, isSameOrigin, readJson, unauthorizedResponse } from "../../../lib/access-auth";
import { encodeWatchSyncHead, readOrdinaryState, readWatchSyncHead, syncBodyLimit, syncConfig, validOrdinaryName, validSyncName, watchSyncHeadId, watchSyncHeadName, watchSyncNames, writeOrdinaryState } from "../../../lib/sync-server";
import { decodeSyncPayload, encodeSyncPayload } from "../../../lib/watch-sync-codec";
import { randomUUID } from "node:crypto";

function unconfigured() {
  return Response.json({ error: "云同步尚未配置服务端密钥" }, { status: 503 });
}

function syncFailure() {
  return Response.json({ error: "云端记录读写失败，请稍后重试" }, { status: 500 });
}

function syncConflict() {
  return Response.json({ error: "云端记录已有更新，请刷新到最新版后重新同步", code: "SYNC_CONFLICT" }, { status: 409 });
}

async function readLegacyWatchItems(config, fillMissing = true) {
  const entries = await Promise.all(watchSyncNames.map(async name => {
    const { data, error } = await config.supabase.from("workbench_records").select("note")
      .eq("page", config.page).eq("title", `${config.userId}:${name}`)
      .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(1);
    if (error) throw new Error("Legacy watch snapshot read failed");
    if (!data?.[0] && !fillMissing) return null;
    const value = data?.[0] ? JSON.parse(data[0].note) : [];
    if (!Array.isArray(value)) throw new Error("Invalid legacy watch snapshot");
    return [name, value];
  }));
  return Object.fromEntries(entries.filter(Boolean));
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

  try {
    const [ordinary, watch] = await Promise.all([readOrdinaryState(config), readWatchSyncHead(config)]);
    const items = { ...ordinary.items, ...(watch?.items || await readLegacyWatchItems(config, false)) };
    const meta = { userId: config.userId, revision: watch?.revision ?? null, ordinaryRevision: ordinary.revision };
    const payload = { items, ...meta };
    const headers = { "Cache-Control": "private, no-store" };
    if (Buffer.byteLength(JSON.stringify(payload), "utf8") > syncBodyLimit) {
      return Response.json({ compressedItems: encodeSyncPayload({ items }), ...meta }, { headers });
    }
    return Response.json(payload, { headers });
  } catch {
    return syncFailure();
  }
}

async function saveOrdinaryItems(config, body, changes) {
  if (!changes || typeof changes !== "object" || Array.isArray(changes) || !Object.keys(changes).length
    || !Object.keys(changes).every(validOrdinaryName)) {
    return Response.json({ error: "同步数据项无效" }, { status: 400 });
  }
  if (!Object.hasOwn(body, "expectedOrdinaryRevision")) return syncConflict();
  try {
    const current = await readOrdinaryState(config);
    if (current.revision !== body.expectedOrdinaryRevision) return syncConflict();
    const saved = await writeOrdinaryState(config, current, changes);
    if (!saved) return syncConflict();
    return Response.json({ ok: true, ordinaryRevision: saved.revision });
  } catch (error) {
    if (error.code === "sync_too_large") return Response.json({ error: error.message }, { status: 413 });
    return syncFailure();
  }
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
  if (!body || typeof body !== "object" || Array.isArray(body)
    || ["name", "items", "watchItems", "changes", "compressedChanges"].filter(key => Object.hasOwn(body, key)).length !== 1) {
    return Response.json({ error: "同步请求格式无效" }, { status: 400 });
  }
  if (Object.hasOwn(body, "compressedChanges")) {
    try { body.changes = decodeSyncPayload(body.compressedChanges); } catch {
      return Response.json({ error: "同步压缩数据无效" }, { status: 400 });
    }
  }
  if (Object.hasOwn(body, "changes")) return saveOrdinaryItems(config, body, body.changes);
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

  return saveOrdinaryItems(config, body, { [name]: body.value ?? null });
}
