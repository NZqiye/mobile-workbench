import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { isAuthorized, isPrimaryAccount, isSameOrigin, readJson, requestSessionToken } from "./access-auth";
import { buildTraktImportPage } from "./trakt-import";
import { fetchTmdb, imageBase, mapTmdbResult, tmdbToken } from "./tmdb";

const credentialPage = "integration_credentials";
const credentialOwner = "personal-workbench";
const credentialTitle = `${credentialOwner}:trakt`;
const authorizationLifetime = 15 * 60 * 1000;
const syncLifetime = 2 * 60 * 60 * 1000;
const historyReadOverlap = 10 * 60 * 1000;
const maxSyncBodyBytes = 1024 * 1024;
const providerDefinitions = {
  trakt: {
    id: "trakt", name: "Trakt",
    apiBase: "https://api.trakt.tv", authBase: "https://auth.trakt.tv",
    resources: ["history", "movies", "shows", "seasons", "episodes"],
    activityFields: {
      history: [["movies", "watched_at"], ["episodes", "watched_at"]],
      movies: [["movies", "rated_at"]],
      shows: [["shows", "rated_at"]],
      seasons: [["seasons", "rated_at"]],
      episodes: [["episodes", "rated_at"]],
    },
    scope: "", supportsRatings: true,
  },
  ducklog: {
    id: "ducklog", name: "Ducklog",
    apiBase: "https://ducklog-api.feifeiduck.cn", authBase: "https://ducklog.feifeiduck.cn",
    resources: ["history"],
    activityFields: { history: [["movies", "watched_at"], ["episodes", "watched_at"]] },
    scope: "public offline_access", supportsRatings: false,
  },
};
const metadataCache = new Map();
const responseHeaders = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
const traktUserAgent = "QiyeOnline/1.1.27 (+https://qiyeonline.cc.cd)";

class TraktError extends Error {
  constructor(status, code, message, extras = {}) {
    super(message);
    this.status = status;
    this.code = code;
    Object.assign(this, extras);
  }
}

function failure(status, code, message, extras) {
  return new TraktError(status, code, message, extras);
}

function configuration() {
  const requested = (process.env.WATCH_PROVIDER || "").trim().toLowerCase();
  const providerId = requested || ((process.env.DUCKLOG_CLIENT_ID || "").trim() ? "ducklog" : "trakt");
  const definition = providerDefinitions[providerId] || null;
  const ducklog = providerId === "ducklog";
  const clientId = (ducklog ? process.env.DUCKLOG_CLIENT_ID || "" : process.env.TRAKT_CLIENT_ID || "").trim();
  const redirectUri = (ducklog ? process.env.DUCKLOG_REDIRECT_URI || process.env.TRAKT_REDIRECT_URI || "" : process.env.TRAKT_REDIRECT_URI || "").trim();
  const clientSecret = ducklog ? (process.env.DUCKLOG_CLIENT_SECRET || "").trim() : "";
  const secret = process.env.TRAKT_TOKEN_SECRET || process.env.WORKBENCH_SESSION_SECRET || "";
  const databaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  let validRedirect = false;
  try {
    const url = new URL(redirectUri);
    validRedirect = url.protocol === "https:" && url.pathname === "/api/trakt/callback" && !url.search && !url.hash && !url.username && !url.password;
  } catch {}
  const configured = Boolean(definition && clientId && validRedirect && secret.length >= 32 && databaseUrl && serviceKey);
  return {
    configured, provider: providerId, name: definition?.name || "观影服务",
    apiBase: definition?.apiBase || "", authBase: definition?.authBase || "",
    resources: definition?.resources || [], activityFields: definition?.activityFields || {},
    scope: definition?.scope || "", supportsRatings: definition?.supportsRatings !== false,
    clientId, clientSecret, redirectUri,
    key: secret.length >= 32 ? createHash("sha256").update(`workbench:trakt:credentials\0${secret}`).digest() : null,
    databaseUrl, serviceKey,
  };
}

function requireConfiguration() {
  const config = configuration();
  if (!config.configured) throw failure(503, "not_configured", `${config.name} 接入尚未配置完成，请稍后再试。`);
  config.database = createClient(config.databaseUrl, config.serviceKey, { auth: { persistSession: false } });
  return config;
}

function encryptCredential(config, document) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", config.key, iv);
  cipher.setAAD(Buffer.from(`${credentialPage}:${credentialTitle}:v1`));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(document), "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ciphertext.toString("base64url")].join(".");
}

function decryptCredential(config, note) {
  try {
    const [version, iv, tag, ciphertext, extra] = String(note).split(".");
    if (version !== "v1" || !iv || !tag || !ciphertext || extra) throw new Error();
    const decipher = createDecipheriv("aes-256-gcm", config.key, Buffer.from(iv, "base64url"));
    decipher.setAAD(Buffer.from(`${credentialPage}:${credentialTitle}:v1`));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final()]).toString("utf8"));
  } catch {
    throw failure(503, "credentials_unavailable", `${config.name} 连接信息暂时无法读取，请检查服务配置后重试。`);
  }
}

function reportDatabaseFailure(operation, error) {
  const code = typeof error?.code === "string" && /^[A-Za-z0-9_]{1,64}$/.test(error.code) ? error.code : "unknown";
  const status = Number.isInteger(error?.status) ? error.status : null;
  console.warn({ phase: "trakt_database", operation, code, status });
}

async function databaseResult(query, operation) {
  let result;
  try {
    result = await query;
  } catch (error) {
    reportDatabaseFailure(operation, error);
    throw failure(503, "storage_unavailable", `${configuration().name} 连接信息保存失败，请稍后重试。`, { retryable: true });
  }
  if (result.error) {
    reportDatabaseFailure(operation, result.error);
    throw failure(503, "storage_unavailable", `${configuration().name} 连接信息保存失败，请稍后重试。`, { retryable: true });
  }
  return result.data || [];
}

async function currentCredential(config) {
  // The table uses UUID ids; insertion time, rather than UUID order, defines the current connection.
  const rows = await databaseResult(config.database.from("workbench_records").select("id,meta,note,created_at")
    .eq("page", credentialPage).eq("title", credentialTitle)
    .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(1), "read_connection");
  return rows[0] ? { ...rows[0], document: decryptCredential(config, rows[0].note) } : null;
}

async function insertCredential(config, document) {
  const note = encryptCredential(config, document);
  const revision = randomBytes(16).toString("hex");
  const rows = await databaseResult(config.database.from("workbench_records")
    .insert({ page: credentialPage, title: credentialTitle, meta: revision, note })
    .select("id,meta,note,created_at"), "insert_connection");
  if (!rows[0]) throw failure(503, "storage_unavailable", `${config.name} 连接信息保存失败，请重试。`);
  return { ...rows[0], document };
}

async function replaceCredential(config, row, document) {
  const note = encryptCredential(config, document);
  const revision = randomBytes(16).toString("hex");
  const rows = await databaseResult(config.database.from("workbench_records").update({ meta: revision, note })
    .eq("page", credentialPage).eq("title", credentialTitle).eq("id", row.id).eq("meta", row.meta)
    .select("id,meta,note,created_at"), "replace_connection");
  return rows[0] ? { ...rows[0], document } : null;
}

async function closeCredential(config, row) {
  const document = { phase: "disconnected" };
  return await replaceCredential(config, row, document) || insertCredential(config, document);
}

function busy() {
  return failure(409, "busy", `${configuration().name} 连接正在更新，请稍后重试。`, { retryable: true, retryAfter: 2 });
}

async function assertCurrent(config, row) {
  const latest = await currentCredential(config);
  if (!latest || latest.id !== row.id || latest.document.phase !== row.document.phase
    || (row.document.connectionId && latest.document.connectionId !== row.document.connectionId)) throw busy();
  return latest;
}

function sessionDigest(request) {
  return createHash("sha256").update(requestSessionToken(request)).digest("hex");
}

function requireAccess(request, write) {
  if (!isAuthorized(request)) throw failure(401, "unauthorized", "请先在工作台设置中登录账号。");
  if (!isPrimaryAccount(request)) throw failure(403, "primary_account_required", `请切换到主账号后连接 ${configuration().name}。`);
  if (write && !isSameOrigin(request)) throw failure(403, "invalid_origin", "请在工作台内进行此操作。");
}

function jsonResponse(value, status = 200, extraHeaders = {}) {
  return Response.json(value, { status, headers: { ...responseHeaders, ...extraHeaders } });
}

function errorResponse(error) {
  const safe = error instanceof TraktError ? error : failure(500, "trakt_unavailable", `${configuration().name} 连接暂时不可用，请稍后重试。`);
  return jsonResponse({ error: safe.message, code: safe.code,
    ...(safe.retryable !== undefined ? { retryable: safe.retryable } : {}),
    ...(safe.retryAfter ? { retryAfter: safe.retryAfter } : {}),
  }, safe.status, safe.retryAfter ? { "Retry-After": String(safe.retryAfter) } : {});
}

async function handleRequest(request, write, action) {
  try {
    requireAccess(request, write);
    return jsonResponse(await action());
  } catch (error) { return errorResponse(error); }
}

async function requestBody(request, limit) {
  try { return await readJson(request, limit); }
  catch { throw failure(400, "invalid_request", "请求内容无效，请重新操作。"); }
}

async function upstream(config, path, { token, body, oauth = false, timeoutMs = 12000 } = {}) {
  let response;
  try {
    response = await fetch(`${oauth ? config.authBase : config.apiBase}${path}`, {
      method: body ? "POST" : "GET", cache: "no-store", redirect: "error",
      headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": traktUserAgent, "trakt-api-version": "2", "trakt-api-key": config.clientId,
        ...(token ? { Authorization: `Bearer ${token}` } : {}), },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(timeoutMs),
    });
  } catch { throw failure(502, "upstream_unavailable", `暂时无法连接 ${config.name}，请稍后重试。`, { retryable: true }); }
  if (!response.ok) {
    if (response.status === 401) {
      if (config.provider === "ducklog" && oauth && path === "/oauth/token") {
        const data = await response.json().catch(() => ({}));
        if (data?.error === "invalid_client") {
          throw failure(401, "invalid_client", "Ducklog 应用凭据无效或 Secret 不正确，请检查 DUCKLOG_CLIENT_ID 和 DUCKLOG_CLIENT_SECRET。", { retryable: false });
        }
      }
      throw failure(401, "needs_authorization", `${config.name} 授权已失效，请重新连接。`);
    }
    if (response.status === 403) {
      const contentType = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      const responseKind = contentType === "application/json" || contentType.endsWith("+json") ? "json"
        : ["text/html", "application/xhtml+xml"].includes(contentType) ? "html" : "other";
      const challenge = response.headers.get("cf-mitigated")?.trim().toLowerCase() === "challenge";
      if (oauth && path === "/oauth/token") console.warn({ phase: "oauth_token", status: 403, responseKind, challenge });
      if (responseKind === "html" || challenge) throw failure(502, "upstream_blocked", `${config.name} 服务暂时拦截了连接请求，请稍后重试。`, { retryable: false });
      if (config.provider === "ducklog" && responseKind === "other" && !challenge) {
        throw failure(403, "permission_denied", "Ducklog 应用凭据无效、已停用或未通过接口校验，请检查 DUCKLOG_CLIENT_ID 和应用状态。", { retryable: false });
      }
      if (responseKind === "json") throw failure(403, "permission_denied", config.provider === "ducklog"
        ? "Ducklog 应用凭据无效或已停用，请检查开发者应用配置。"
        : "Trakt 拒绝了当前账号或应用的访问权限，请到 Trakt 检查权限设置。", { retryable: false });
      throw failure(502, "upstream_unavailable", `${config.name} 暂时拒绝了连接请求，请稍后重试。`, { retryable: false });
    }
    if (response.status === 420) throw failure(420, "account_limit", config.provider === "ducklog"
      ? "Ducklog 账号达到使用限制，请稍后重试或检查账号状态。"
      : "Trakt 账号达到官方使用限制，请到 Trakt 检查账号或连接名额。");
    if (response.status === 429) {
      const seconds = Number(response.headers.get("retry-after"));
      const retryAfter = Number.isFinite(seconds) && seconds > 0 ? Math.min(300, Math.ceil(seconds)) : 30;
      throw failure(429, "rate_limit", `${config.name} 请求过于频繁，请稍后重试。`, { retryable: true, retryAfter });
    }
    if (oauth && response.status === 400) {
      const data = await response.json().catch(() => ({}));
      if (data.error === "invalid_grant") throw failure(401, "needs_authorization", `${config.name} 授权已失效，请重新连接。`);
      throw failure(400, "authorization_failed", `${config.name} 未能完成授权，请重新连接。`);
    }
    throw failure(502, "upstream_unavailable", `${config.name} 暂时无法处理请求，请稍后重试。`, { retryable: true });
  }
  const data = await response.json().catch(() => null);
  if (!data || typeof data !== "object") throw failure(502, "invalid_upstream_data", `${config.name} 返回的数据不完整，请稍后重试。`, { retryable: true });
  return { data, response };
}

function tokenDocument(data, config = configuration()) {
  const lifetime = Number(data.expires_in);
  const created = Number(data.created_at) * 1000;
  if (typeof data.access_token !== "string" || !data.access_token || typeof data.refresh_token !== "string" || !data.refresh_token
    || !Number.isFinite(lifetime) || lifetime <= 0 || (data.token_type && String(data.token_type).toLowerCase() !== "bearer")) {
    throw failure(502, "invalid_upstream_data", `${config.name} 未返回完整授权信息，请重新连接。`);
  }
  return { accessToken: data.access_token, refreshToken: data.refresh_token,
    expiresAt: (Number.isFinite(created) && created > 0 ? created : Date.now()) + lifetime * 1000 };
}

async function revokeToken(config, token) {
  if (!token) return;
  try {
    await fetch(`${config.authBase}/oauth/revoke`, {
      method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(5000),
      headers: { "Content-Type": "application/json", "User-Agent": traktUserAgent, "trakt-api-version": "2", "trakt-api-key": config.clientId },
      body: JSON.stringify({ token, client_id: config.clientId, ...(config.clientSecret ? { client_secret: config.clientSecret } : {}) }),
    });
  } catch {}
}

async function connectedCredential(config) {
  let row = await currentCredential(config);
  if (!row || row.document.phase !== "connected" || !row.document.tokens
    || (row.document.provider || "trakt") !== config.provider) throw failure(409, "not_connected", `请先连接 ${config.name} 再同步。`);
  if (row.document.needsAuthorization) throw failure(401, "needs_authorization", `${config.name} 授权已失效，请重新连接。`);
  if (row.document.refreshLock?.expiresAt > Date.now()) throw busy();
  if (row.document.tokens.expiresAt > Date.now() + 60000) return row;
  const locked = await replaceCredential(config, row, { ...row.document, refreshLock: { id: randomBytes(16).toString("hex"), expiresAt: Date.now() + 45000 } });
  if (!locked) throw busy();
  await assertCurrent(config, locked);
  let tokens;
  try {
    const { data } = await upstream(config, "/oauth/token", { oauth: true, body: {
      grant_type: "refresh_token", client_id: config.clientId, refresh_token: locked.document.tokens.refreshToken,
      ...(config.provider === "trakt" ? { redirect_uri: config.redirectUri } : {}),
      ...(config.clientSecret ? { client_secret: config.clientSecret } : {}),
    } });
    tokens = tokenDocument(data, config);
  } catch (error) {
    const next = { ...locked.document };
    delete next.refreshLock;
    if (error.code === "needs_authorization") { next.needsAuthorization = true; delete next.activeSync; }
    await replaceCredential(config, locked, next);
    throw error;
  }
  const next = { ...locked.document, tokens };
  delete next.refreshLock;
  row = await replaceCredential(config, locked, next);
  if (!row) { await revokeToken(config, tokens.accessToken); throw busy(); }
  try { await assertCurrent(config, row); }
  catch (error) { await revokeToken(config, tokens.accessToken); throw error; }
  return row;
}

async function apiRead(config, row, path, options = {}) {
  try { return await upstream(config, path, { token: row.document.tokens.accessToken, ...options }); }
  catch (error) {
    if (error.code === "needs_authorization") {
      const next = { ...row.document, needsAuthorization: true };
      delete next.activeSync;
      await replaceCredential(config, row, next);
    }
    throw error;
  }
}

export async function traktWatchlistAdd(request) {
  return handleRequest(request, true, async () => {
    const config = requireConfiguration();
    const body = await requestBody(request);
    const mediaId = Number(body.mediaId);
    const mediaType = body.mediaType;
    if (!Number.isSafeInteger(mediaId) || mediaId <= 0 || !["movie", "tv"].includes(mediaType)) {
      throw failure(400, "invalid_request", "影视条目参数无效，请重新搜索后再试。");
    }
    const row = await connectedCredential(config);
    const resource = mediaType === "movie" ? "movies" : "shows";
    const { data } = await apiRead(config, row, "/sync/watchlist", {
      body: { [resource]: [{ ids: { tmdb: mediaId } }] },
      timeoutMs: 10000,
    });
    const added = Number(data?.added?.[resource] || 0);
    const existing = Number(data?.existing?.[resource] || 0);
    const notFound = Number(data?.not_found?.[resource] || 0);
    if (notFound) throw failure(422, "not_found", `${config.name} 暂未找到这部作品，请稍后重试。`);
    return { ok: true, added, existing, alreadyAdded: added === 0 && existing > 0 };
  });
}

export async function traktStatus(request) {
  return handleRequest(request, false, async () => {
    const initial = configuration();
    const providerStatus = { provider: initial.provider, providerName: initial.name, supportsRatings: initial.supportsRatings };
    if (!initial.configured) return { ...providerStatus, configured: false, connected: false, pending: false, username: "", lastSyncedAt: "", needsInitialSync: true, needsAuthorization: false };
    const config = requireConfiguration();
    const row = await currentCredential(config);
    const document = row?.document || {};
    const requestedAttempt = new URL(request.url).searchParams.get("attemptId");
    const ownAttempt = document.sessionDigest === sessionDigest(request);
    if (requestedAttempt && (requestedAttempt !== document.attemptId || !ownAttempt)) {
      return { ...providerStatus, configured: true, connected: false, pending: false, username: "", lastSyncedAt: "", needsInitialSync: true, needsAuthorization: false, error: "本次授权已被其他连接替换，请重新检查连接。" };
    }
    const sameProvider = (document.provider || "trakt") === config.provider;
    const pending = sameProvider && ["pending", "exchanging"].includes(document.phase) && document.expiresAt > Date.now();
    const connected = sameProvider && document.phase === "connected" && Boolean(document.tokens) && !document.needsAuthorization;
    const watermark = document.syncWatermarks?.[document.accountId];
    const active = document.activeSync;
    const diagnostics = connected && new URL(request.url).searchParams.get("diagnostics") === "1" && active ? {
      startedAt: active.startedAt, historyEndAt: active.historyEndAt || "", reason: active.partialReason || "", completedAt: active.completedAt || "",
      resources: Object.fromEntries(Object.entries(active.resources || {}).map(([name, resource]) => [name, {
        pageCount: resource.pageCount, itemCount: resource.itemCount, pagesRead: Object.keys(resource.pages || {}).length,
        recordsRead: Object.values(resource.pages || {}).reduce((sum, page) => sum + page.recordCount, 0),
      }])),
      lastBatch: active.lastBatch ? { resource: active.lastBatch.resource, page: active.lastBatch.page,
        pages: (active.lastBatch.result?.pages || []).map(page => ({ page: page.page, pageCount: page.pageCount,
          itemCount: page.itemCount, recordCount: page.recordCount, paginationReconciled: page.paginationReconciled === true })),
      } : null,
    } : null;
    if (diagnostics && new URL(request.url).searchParams.get("probe") === "1" && active.resources?.history) {
      const history = active.resources.history;
      diagnostics.historyProbe = [];
      for (const page of new Set([1, Math.max(1, history.pageCount - 1), history.pageCount])) {
        try {
          const result = await readResourcePage(config, row, "history", page, Date.now() + 10000, active.historyStartAt || "");
          diagnostics.historyProbe.push({ page, pageCount: result.pageCount, itemCount: result.itemCount,
            recordCount: result.recordCount, matchesSavedDigest: history.pages?.[page]?.digest === result.digest });
        } catch (error) {
          diagnostics.historyProbe.push({ page, code: error.code || "probe_unavailable" });
        }
      }
    }
    return {
      ...providerStatus,
      configured: true, connected, pending, username: connected ? document.username || "" : "",
      lastSyncedAt: watermark?.lastSyncedAt || document.lastSyncedAt || "",
      needsInitialSync: !Number.isFinite(Date.parse(watermark?.lastSyncedAt || "")),
      needsAuthorization: Boolean(document.needsAuthorization) || document.phase === "connected" && !sameProvider,
      ...(diagnostics ? { diagnostics } : {}),
      ...(ownAttempt && document.attemptId ? { attemptId: document.attemptId } : {}),
      ...(ownAttempt && ["failed", "cancelled"].includes(document.phase) ? { error: document.error } : {}),
      ...(ownAttempt && sameProvider && ["pending", "exchanging"].includes(document.phase) && !pending ? { error: `${config.name} 授权已过期，请重新连接。` } : {}),
    };
  });
}

export async function traktConnect(request) {
  return handleRequest(request, true, async () => {
    const config = requireConfiguration();
    const previous = await currentCredential(config);
    if (previous && previous.document.phase !== "disconnected") {
      await closeCredential(config, previous);
      if ((previous.document.provider || "trakt") === config.provider) await revokeToken(config, previous.document.tokens?.accessToken);
    }
    const verifier = randomBytes(48).toString("base64url");
    const document = { phase: "pending", attemptId: randomBytes(20).toString("hex"), state: randomBytes(32).toString("base64url"),
      verifier, provider: config.provider, sessionDigest: sessionDigest(request), expiresAt: Date.now() + authorizationLifetime };
    const row = await insertCredential(config, document);
    await assertCurrent(config, row);
    const url = new URL(`${config.authBase}/oauth/authorize`);
    for (const [name, value] of Object.entries({ response_type: "code", client_id: config.clientId, redirect_uri: config.redirectUri,
      state: document.state, code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
      ...(config.scope ? { scope: config.scope } : {}) })) url.searchParams.set(name, value);
    return { authorizationUrl: url.toString(), attemptId: document.attemptId, expiresAt: new Date(document.expiresAt).toISOString(),
      provider: config.provider, providerName: config.name };
  });
}

function callbackPage(success, message, status = 200, providerName = configuration().name) {
  const title = success ? `${providerName} 授权完成` : `${providerName} 授权未完成`;
  // All text is defined by this module. Never reflect OAuth query parameters or upstream error bodies.
  const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>body{margin:0;background:#f6f4ef;color:#2c302c;font:16px/1.8 system-ui,sans-serif;display:grid;min-height:100vh;place-items:center}main{max-width:30rem;margin:24px;padding:32px;border-radius:20px;background:white}h1{font-size:24px;margin-top:0}p{margin-bottom:0}</style><main><h1>${title}</h1><p>${message}</p><p>你可以关闭此页，回到原来的七夜online 页面。</p></main></html>`;
  return new Response(html, { status, headers: { ...responseHeaders, "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'", "X-Content-Type-Options": "nosniff" } });
}

export async function traktCallback(request) {
  let config;
  let claimed;
  let tokens;
  try {
    config = requireConfiguration();
    const params = new URL(request.url).searchParams;
    const state = params.get("state") || "";
    const row = await currentCredential(config);
    if (!state || state.length > 256 || !row || row.document.phase !== "pending"
      || (row.document.provider || "trakt") !== config.provider || row.document.state !== state || row.document.expiresAt <= Date.now()) {
      throw failure(400, "invalid_authorization", "本次授权已过期、被取消或已处理，请回到工作台重新连接。");
    }
    if (params.has("error")) {
      const denied = params.get("error") === "access_denied";
      const cancelled = { phase: denied ? "cancelled" : "failed", attemptId: row.document.attemptId, sessionDigest: row.document.sessionDigest,
        error: denied ? `你已取消 ${config.name} 授权，可以随时重新连接。` : `${config.name} 授权未完成，请重新连接。` };
      if (!await replaceCredential(config, row, cancelled)) throw busy();
      return callbackPage(false, cancelled.error, 200, config.name);
    }
    const code = params.get("code");
    if (!code || code.length > 4096) throw failure(400, "invalid_authorization", `${config.name} 未返回有效授权码，请重新连接。`);
    claimed = await replaceCredential(config, row, { ...row.document, phase: "exchanging" });
    if (!claimed) throw busy();
    await assertCurrent(config, claimed);
    const { data } = await upstream(config, "/oauth/token", { oauth: true, body: {
      grant_type: "authorization_code", client_id: config.clientId, redirect_uri: config.redirectUri,
      code, code_verifier: claimed.document.verifier, ...(config.clientSecret ? { client_secret: config.clientSecret } : {}),
    } });
    tokens = tokenDocument(data, config);
    let username = "";
    let accountId = "";
    try {
      const result = await upstream(config, config.provider === "ducklog" ? "/users/me?extended=full" : "/users/settings", { token: tokens.accessToken, timeoutMs: 5000 });
      const user = config.provider === "ducklog" ? result.data : result.data.user;
      username = typeof (user?.name || user?.username) === "string" ? String(user.name || user.username).slice(0, 120) : "";
      accountId = sourceAccountId(result.data, config);
    } catch {}
    const connected = await replaceCredential(config, claimed, { phase: "connected", connectionId: randomBytes(20).toString("hex"),
      attemptId: claimed.document.attemptId, sessionDigest: claimed.document.sessionDigest, provider: config.provider, tokens, username, accountId,
      lastSyncedAt: "", lastActivitiesHash: "", needsAuthorization: false });
    if (!connected) throw busy();
    await assertCurrent(config, connected);
    return callbackPage(true, config.supportsRatings
      ? "授权成功。回到七夜online 后，观看历史和评分会自动开始同步。"
      : "授权成功。回到七夜online 后，观看历史会自动开始同步。", 200, config.name);
  } catch (error) {
    const providerName = config?.name || configuration().name;
    const safe = error instanceof TraktError ? error : failure(500, "authorization_failed", `${providerName} 授权未完成，请回到工作台重试。`);
    if (tokens && config) await revokeToken(config, tokens.accessToken);
    if (claimed && config) {
      const failed = { phase: "failed", attemptId: claimed.document.attemptId, sessionDigest: claimed.document.sessionDigest,
        error: safe.message };
      try { await replaceCredential(config, claimed, failed); } catch {}
    }
    return callbackPage(false, safe.message, safe.status, providerName);
  }
}

export async function traktDisconnect(request) {
  return handleRequest(request, true, async () => {
    const config = requireConfiguration();
    const row = await currentCredential(config);
    if (!row) return { connected: false, pending: false };
    const disconnected = await closeCredential(config, row);
    if ((row.document.provider || "trakt") === config.provider) await revokeToken(config, row.document.tokens?.accessToken);
    await assertCurrent(config, disconnected);
    return { connected: false, pending: false };
  });
}

function activitySnapshot(data, config = configuration()) {
  const resources = Object.fromEntries(config.resources.map(resource => {
    const values = config.activityFields[resource].map(([name, field]) => typeof data[name]?.[field] === "string" ? data[name][field] : "");
    return [resource, createHash("sha256").update(JSON.stringify(values)).digest("hex")];
  }));
  const values = config.resources.flatMap(resource => config.activityFields[resource]
    .map(([name, field]) => typeof data[name]?.[field] === "string" ? data[name][field] : ""));
  if (!values.some(Boolean)) throw failure(502, "invalid_upstream_data", `${config.name} 返回的更新信息不完整，请稍后重试。`);
  return { hash: createHash("sha256").update(JSON.stringify(values)).digest("hex"), resources };
}

function activitiesHash(data) {
  return activitySnapshot(data).hash;
}

async function activityChangeReason(config, row) {
  try {
    const { data } = await apiRead(config, row, "/sync/last_activities");
    const activity = activitySnapshot(data, config);
    const active = row.document.activeSync;
    if (activity.hash === active.activitiesHash) return "";
    // History changes are checked against the bounded page contents before completion.
    if (active.verifyHistory && active.historyEndAt && config.resources.filter(resource => resource !== "history")
      .every(resource => activity.resources[resource] === active.activityResourceHashes?.[resource])) return "";
    return "source_changed";
  } catch (error) {
    const temporary = error.retryable && ["upstream_unavailable", "rate_limit"].includes(error.code);
    // Manual sync can retry the same step, including the upstream Retry-After interval.
    if (row.document.activeSync.resumable || !temporary && error.code !== "invalid_upstream_data") throw error;
    return "activity_check_unavailable";
  }
}

function sourceAccountId(data, config = configuration()) {
  if (config.provider === "ducklog") {
    const user = data.user || data;
    const id = user?.username || user?.ids?.slug;
    if (typeof id !== "string" || !id.trim() || id.length > 120) throw failure(502, "invalid_upstream_data", "Ducklog 返回的账号标识不完整，请重新同步。");
    return `ducklog:${id}`;
  }
  const uuid = data.user?.ids?.uuid;
  if (typeof uuid !== "string" || !uuid.trim() || uuid.length > 120) throw failure(502, "invalid_upstream_data", "Trakt 返回的账号标识不完整，请重新同步。");
  return `trakt:${uuid}`;
}

function incompleteSync(config = configuration()) {
  return failure(409, "sync_incomplete", `${config.name} 记录尚未完整读取，未更新同步进度，请重新同步。`, { retryable: true });
}

async function partialSourceChange(config, row, reason = "source_changed", resourceName = "", stagedPages = [], batch = null) {
  const active = row.document.activeSync;
  const pages = {};
  for (const [resource, manifest] of Object.entries(active?.resources || {})) {
    pages[resource] = Object.fromEntries(Object.entries(manifest.pages || {}).map(([page, value]) => [page, {
      digest: value.digest, recordCount: value.recordCount,
    }]));
  }
  if (active.partial) Object.assign(pages, active.partialConversionPages);
  const convertedPages = Object.fromEntries(Object.entries(active.partial ? active.partialConvertedPages || {} : active.convertedPages || {})
    .map(([resource, converted]) => [resource, { ...converted }]));
  if (resourceName) {
    pages[resourceName] = { ...pages[resourceName] };
    for (const page of stagedPages) {
      if (pages[resourceName][page.page]?.digest !== page.digest) delete convertedPages[resourceName]?.[page.page];
    }
    for (const page of stagedPages) pages[resourceName][page.page] = {
      digest: page.digest, recordCount: page.recordCount,
    };
  }
  const needsConversion = Object.entries(pages).some(([resource, resourcePages]) =>
    Object.keys(resourcePages).some(page => !convertedPages[resource]?.[page]));
  const sourceSnapshot = active.partialSnapshot || {
    version: 1,
    provider: config.provider,
    supportsRatings: config.supportsRatings,
    accountId: active?.accountId,
    activitiesHash: active?.activitiesHash,
    snapshotAt: new Date().toISOString(),
    mode: active?.mode || "full",
    complete: false,
    stable: false,
    partial: true,
    reason,
  };
  const partial = { partial: true, sourceSnapshot, conversionComplete: !needsConversion };
  const document = { ...row.document };
  if (needsConversion || active.resumable) {
    const partialActive = { ...active, partial: true, partialReason: reason,
      partialConversionPages: pages, partialConvertedPages: convertedPages, partialSnapshot: sourceSnapshot };
    const receipt = batch || active.lastBatch;
    if (active.resumable && receipt) partialActive.lastBatch = { ...receipt, result: { ...receipt.result, ...partial } };
    delete partialActive.verifiedAt;
    document.activeSync = partialActive;
  } else delete document.activeSync;
  if (!await replaceCredential(config, row, document)) throw busy();
  return { ...batch?.result, ...partial };
}

function storedBatch(active, body) {
  const receipt = active.lastBatch;
  return body.step === "batch" && receipt && receipt.resource === body.resource && receipt.page === body.page && receipt.count === body.count
    ? receipt.result : null;
}

function readManifest(active, config, requireConverted = false) {
  const resources = {};
  const expected = Array.isArray(active.resourcesToRead) && active.resourcesToRead.length
    ? active.resourcesToRead : config.resources;
  for (const resource of expected) {
    if (!config.resources.includes(resource)) throw incompleteSync(config);
    const read = active.resources?.[resource];
    if (!read) throw incompleteSync(config);
    const pagesRead = Object.keys(read.pages).map(Number).sort((left, right) => left - right);
    if (pagesRead.length !== read.pageCount || pagesRead.some((page, index) => page !== index + 1)
      || pagesRead.reduce((count, page) => count + read.pages[page].recordCount, 0) !== read.itemCount) throw incompleteSync(config);
    if (requireConverted && pagesRead.some(page => !active.convertedPages?.[resource]?.[page])) throw incompleteSync(config);
    resources[resource] = { pageCount: read.pageCount, itemCount: read.itemCount, pagesRead };
  }
  return resources;
}

function syncSignature(config, payload) {
  return createHmac("sha256", config.key).update(`workbench:trakt:sync:v1\0${payload}`).digest("base64url");
}

function signedSync(config, row) {
  const payload = Buffer.from(JSON.stringify({ rowId: row.id, connectionId: row.document.connectionId, id: row.document.activeSync.id,
    startedAt: row.document.activeSync.startedAt })).toString("base64url");
  return `${payload}.${syncSignature(config, payload)}`;
}

function readSyncSignature(config, syncId) {
  try {
    if (typeof syncId !== "string" || syncId.length > 2048) throw new Error();
    const [payload, signature, extra] = syncId.split(".");
    const expected = syncSignature(config, payload);
    if (extra || !signature || signature.length !== expected.length || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) throw new Error();
    const value = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!Number.isSafeInteger(value.startedAt) || value.startedAt > Date.now() || Date.now() - value.startedAt > syncLifetime) throw new Error();
    return value;
  } catch { throw failure(409, "sync_expired", `本次同步已失效，请重新同步 ${config.name}。`); }
}

function assertSync(request, row, stamp) {
  const active = row?.document.activeSync;
  if (!row || row.document.phase !== "connected" || row.document.needsAuthorization || row.id !== stamp.rowId
    || row.document.connectionId !== stamp.connectionId || active?.id !== stamp.id || active?.startedAt !== stamp.startedAt
    || active?.sessionDigest !== sessionDigest(request)) throw failure(409, "sync_expired", `本次同步已失效，请重新同步 ${configuration().name}。`);
}

async function tmdbDetails({ tmdbId, mediaType, signal }) {
  if (!tmdbToken) throw new Error("TMDB is not configured");
  const url = new URL(`https://api.themoviedb.org/3/${mediaType}/${tmdbId}`);
  url.searchParams.set("language", "zh-CN");
  url.searchParams.set("append_to_response", "translations");
  const response = await fetchTmdb(url, { signal });
  if (!response.ok) throw new Error("TMDB details unavailable");
  const data = await response.json();
  const translation = (data.translations?.translations || []).find(entry => ["CN", "TW", "HK"].includes(entry.iso_3166_1))?.data || {};
  return { ...mapTmdbResult({ ...data, media_type: mediaType }), title: translation.name || translation.title || data.name || data.title || "",
    review: translation.overview || data.overview || "", tags: (data.genres || []).map(genre => genre.name).filter(Boolean),
    seasons: (data.seasons || []).filter(season => Number.isInteger(season.season_number) && season.season_number >= 0).map(season => ({ id: season.id,
      seasonNumber: season.season_number, name: season.name || "", episodeCount: season.episode_count || 0,
      posterUrl: season.poster_path ? `${imageBase}${season.poster_path}` : "" })) };
}

async function tmdbSeason({ tmdbId, seasonNumber, signal }) {
  if (!tmdbToken) throw new Error("TMDB is not configured");
  const url = new URL(`https://api.themoviedb.org/3/tv/${tmdbId}/season/${seasonNumber}`);
  url.searchParams.set("language", "zh-CN");
  const response = await fetchTmdb(url, { signal });
  if (!response.ok) throw new Error("TMDB season unavailable");
  const data = await response.json();
  return { id: data.id, seasonNumber, episodeCount: data.episode_count || data.episodes?.length || 0,
    episodes: (data.episodes || []).map(episode => ({ id: episode.id, seasonNumber: episode.season_number,
      episodeNumber: episode.episode_number, name: episode.name || "", airDate: episode.air_date || "" })) };
}

function pagination(config, response, data, page) {
  const pageHeader = response.headers.get("x-pagination-page-count");
  const itemHeader = response.headers.get("x-pagination-item-count");
  const pageCount = Number(pageHeader);
  const itemCount = Number(itemHeader);
  const returnedPage = response.headers.get("x-pagination-page");
  if (!Array.isArray(data) || pageHeader === null || itemHeader === null || !Number.isSafeInteger(pageCount) || pageCount < 0 || pageCount > 10000
    || !Number.isSafeInteger(itemCount) || itemCount < data.length || (returnedPage !== null && Number(returnedPage) !== page)) {
    throw failure(502, "invalid_upstream_data", `${config.name} 返回的分页信息不完整，请重新同步。`);
  }
  return { page, pageCount: Math.max(1, pageCount), itemCount };
}

async function readResourcePage(config, row, resource, page, deadline, historyStartAt = "") {
  // A full reconcile has no lower bound; incremental history starts from the previous successful sync.
  const path = resource === "history" ? "/sync/history" : `/sync/ratings/${resource}`;
  const timeoutMs = Math.max(1000, Math.min(10000, deadline - Date.now()));
  const query = `page=${encodeURIComponent(page)}&limit=100`
    + (resource === "history" && historyStartAt ? `&start_at=${encodeURIComponent(historyStartAt)}` : "")
    + (resource === "history" && row.document.activeSync?.historyEndAt
      ? `&end_at=${encodeURIComponent(row.document.activeSync.historyEndAt)}` : "");
  const { data, response } = await apiRead(config, row, `${path}?${query}`, { timeoutMs });
  const pages = pagination(config, response, data, page);
  return { ...pages, records: data, recordCount: data.length,
    digest: createHash("sha256").update(JSON.stringify(data)).digest("hex") };
}

async function reconcileFinalPage(config, row, resourceName, results, deadline, historyStartAt) {
  const resource = row.document.activeSync.resources?.[resourceName];
  const last = results.at(-1);
  const previousTotal = resource?.itemCount ?? results[0]?.itemCount;
  if (!last || last.page !== last.pageCount || last.pageCount < 2 || previousTotal === last.itemCount
    || Math.ceil(previousTotal / 100) !== last.pageCount || Math.ceil(last.itemCount / 100) !== last.pageCount
    || resource && resource.pageCount !== last.pageCount
    || results.some(result => result.pageCount !== last.pageCount
      || result !== last && result.itemCount !== previousTotal
      || resource?.pages[result.page] && resource.pages[result.page].digest !== result.digest)) return false;
  const pages = { ...resource?.pages };
  for (const result of results) pages[result.page] = { recordCount: result.recordCount, digest: result.digest };
  const pageNumbers = Object.keys(pages).map(Number).sort((left, right) => left - right);
  if (pageNumbers.length !== last.pageCount || pageNumbers.some((page, index) => page !== index + 1
    || pages[page].recordCount !== (page === last.page ? last.recordCount : 100))
    || pageNumbers.reduce((count, page) => count + pages[page].recordCount, 0) !== last.itemCount) return false;
  // Trakt can cache different totals per page. Recheck the boundaries before accepting the final count.
  for (const page of new Set([1, last.page - 1, last.page])) {
    const check = await readResourcePage(config, row, resourceName, page, deadline, historyStartAt);
    if (check.pageCount !== last.pageCount || check.digest !== pages[page].digest
      || check.recordCount !== pages[page].recordCount
      || (page === last.page ? check.itemCount !== last.itemCount
        : check.itemCount !== previousTotal && check.itemCount !== last.itemCount)) return false;
  }
  return true;
}

async function convertResourcePage(config, syncId, resource, records, deadline) {
  let metadataPending = false;
  const bounded = resolver => async params => {
    const remaining = deadline - Date.now();
    try {
      if (remaining <= 0) throw new Error("TMDB page budget exhausted");
      return await resolver({ ...params, signal: AbortSignal.any([params.signal, AbortSignal.timeout(Math.min(8000, remaining))]) });
    } catch (error) { metadataPending = true; throw error; }
  };
  if (metadataCache.size > 1500) metadataCache.clear();
  const cacheKey = key => `${syncId}:${key}`;
  const cache = { has: key => metadataCache.has(cacheKey(key)), get: key => metadataCache.get(cacheKey(key)),
    set: (key, value) => metadataCache.set(cacheKey(key), value), delete: key => metadataCache.delete(cacheKey(key)) };
  const payload = await buildTraktImportPage({
    ...(resource === "history" ? { history: records } : { ratings: { [resource]: records } }),
    resolveDetails: bounded(tmdbDetails), resolveSeason: bounded(tmdbSeason), cache, concurrency: 3, timeoutMs: 8000,
    provider: config.provider,
  });
  const count = resource === "history" ? payload.importSummary?.sourceHistory : payload.importSummary?.ratings;
  if (count !== records.length) throw failure(502, "invalid_upstream_data", `${config.name} 返回的记录无法完整转换，未更新同步进度，请重试。`);
  const unmappedMetadata = (payload.consultations || []).some(item => !item.tmdbId
    || Object.values(item.traktSeasonRatings || {}).some(rating => !rating.mappedSeason)
    || Object.values(item.traktEpisodeRatings || {}).some(rating => !rating.mappedSeason || !rating.mappedEpisode));
  return { payload, metadataPending: metadataPending || unmappedMetadata || Number(payload.importSummary?.unresolvedEvents) > 0 };
}

export async function traktSync(request, { scheduled = false } = {}) {
  return handleRequest(request, true, async () => {
    const config = requireConfiguration();
    const body = await requestBody(request, maxSyncBodyBytes);
    if (!["start", "page", "batch", "convert", "verify", "complete"].includes(body.step)) throw failure(400, "invalid_request", "同步步骤无效，请重新同步。");
    let row = await connectedCredential(config);
    if (body.step === "start") {
      const startedAt = Date.now();
      const active = row.document.activeSync;
      if (scheduled && active?.resumable && !active.completedAt && startedAt - active.startedAt < syncLifetime) throw busy();
      const accountId = row.document.accountId || sourceAccountId((await apiRead(config, row,
        config.provider === "ducklog" ? "/users/me?extended=full" : "/users/settings")).data, config);
      const { data } = await apiRead(config, row, "/sync/last_activities");
      const activity = activitySnapshot(data, config);
      const hash = activity.hash;
      const watermark = row.document.syncWatermarks?.[accountId];
      const lastSyncedAt = Date.parse(watermark?.lastSyncedAt || "");
      const fullDue = body.force === true || !Number.isFinite(lastSyncedAt);
      if (!fullDue && watermark.activitiesHash === hash && config.provider !== "ducklog") {
        return { unchanged: true, accountId, lastSyncedAt: watermark.lastSyncedAt };
      }
      let resourcesToRead = config.resources;
      let mode = fullDue ? "full" : "incremental";
      let historyStartAt = "";
      if (!fullDue) {
        if (watermark?.resourceHashes) {
          const changed = config.resources.filter(resource => watermark.resourceHashes[resource] !== activity.resources[resource]);
          if (changed.length) resourcesToRead = changed;
        }
        if (resourcesToRead.includes("history")) {
          const cutoff = Date.parse(watermark.historyEndAt || watermark.lastSyncedAt) - historyReadOverlap;
          historyStartAt = cutoff > 0 ? new Date(cutoff).toISOString() : "";
          if (!historyStartAt) {
            resourcesToRead = config.resources;
            mode = "full";
          }
        }
      }
      // The activity response can already include watches added while the request was in flight.
      const historyEndAt = resourcesToRead.includes("history") ? new Date().toISOString() : "";
      const activeSync = { id: randomBytes(20).toString("hex"), sessionDigest: sessionDigest(request), accountId,
        activitiesHash: hash, activityResourceHashes: activity.resources, mode, resourcesToRead, historyStartAt,
        historyEndAt, startedAt, resources: {}, metadataPending: false, resumable: body.resumable === true,
        verifyHistory: body.verifyHistory === true };
      row = await replaceCredential(config, row, { ...row.document, accountId, activeSync });
      if (!row) throw busy();
      await assertCurrent(config, row);
      return { syncId: signedSync(config, row), accountId, activitiesHash: hash, mode, resourcesToRead, historyStartAt, historyEndAt,
        provider: config.provider, supportsRatings: config.supportsRatings };
    }
    const stamp = readSyncSignature(config, body.syncId);
    assertSync(request, row, stamp);
    const sync = row.document.activeSync;
    // A response can be lost after the write commits. Only the original session may read its receipt.
    if (sync.completedAt) {
      if (body.step !== "complete") throw incompleteSync(config);
      return { completed: true, accountId: sync.accountId, lastSyncedAt: sync.completedAt };
    }
    const savedBatch = storedBatch(sync, body);
    if (savedBatch) return savedBatch;
    if (body.step === "verify" || body.step === "complete") {
      const active = sync;
      if (active.partial) {
        if (body.step === "complete" || !active.partialSnapshot) throw incompleteSync(config);
        return { partial: true, sourceSnapshot: active.partialSnapshot, conversionComplete: true, resources: readManifest(active, config, true) };
      }
      const resources = readManifest(active, config);
      if (body.step === "complete" && !active.verifiedAt) throw incompleteSync(config);
      if (body.step === "complete") readManifest(active, config, true);
      if (body.step === "verify") {
        if (active.verifyHistory && active.historyEndAt && resources.history) {
          const history = active.resources.history;
          let through = active.historyCheckedThrough || 0;
          // Check ratings before a long verification and again after its last history page.
          if (!through && history.pageCount > 3) {
            const reason = await activityChangeReason(config, row);
            if (reason) return { ...await partialSourceChange(config, row, reason), resources };
          }
          const deadline = Date.now() + 30000;
          for (let count = 0; count < 3 && through < history.pageCount; count++) {
            const page = through + 1;
            const checked = await readResourcePage(config, row, "history", page, deadline, active.historyStartAt || "");
            if (checked.pageCount !== history.pageCount
              || checked.itemCount !== history.itemCount && checked.itemCount !== history.pages[page].itemCount
              || checked.digest !== history.pages[page].digest || checked.recordCount !== history.pages[page].recordCount) {
              return { ...await partialSourceChange(config, row, "source_changed"), resources };
            }
            through = page;
          }
          if (through < history.pageCount) {
            row = await replaceCredential(config, row, { ...row.document, activeSync: { ...active, historyCheckedThrough: through } });
            if (!row) throw busy();
            await assertCurrent(config, row);
            return { checking: true, page: through, pageCount: history.pageCount };
          }
        }
        const reason = await activityChangeReason(config, row);
        if (reason) return { ...await partialSourceChange(config, row, reason), resources };
        const snapshotAt = active.historyEndAt || new Date().toISOString();
        row = await replaceCredential(config, row, { ...row.document, activeSync: { ...active, verifiedAt: snapshotAt } });
        if (!row) throw busy();
        await assertCurrent(config, row);
        return { sourceSnapshot: { version: 1, provider: config.provider, supportsRatings: config.supportsRatings,
          accountId: active.accountId, activitiesHash: active.activitiesHash,
          snapshotAt, mode: active.mode || "full", complete: active.mode !== "incremental", stable: true,
          incremental: active.mode === "incremental", resources } };
      }
      const lastSyncedAt = new Date().toISOString();
      const next = { ...row.document, lastSyncedAt, lastActivitiesHash: active.activitiesHash,
        syncWatermarks: { ...(row.document.syncWatermarks || {}), [active.accountId]: {
          lastSyncedAt, activitiesHash: active.activitiesHash, resourceHashes: active.activityResourceHashes,
          historyEndAt: active.historyEndAt || row.document.syncWatermarks?.[active.accountId]?.historyEndAt,
          metadataPending: active.metadataPending,
        } } };
      if (active.resumable) {
        const { id, startedAt, accountId, sessionDigest } = active;
        next.activeSync = { id, startedAt, accountId, sessionDigest, completedAt: lastSyncedAt };
      } else delete next.activeSync;
      row = await replaceCredential(config, row, next);
      if (!row) throw busy();
      await assertCurrent(config, row);
      return { completed: true, accountId: active.accountId, lastSyncedAt: next.lastSyncedAt };
    }
    if (body.step === "convert") {
      if (!config.resources.includes(body.resource) || !Array.isArray(body.pages) || body.pages.length < 1 || body.pages.length > 3) {
        throw failure(400, "invalid_request", "同步转换批次无效。");
      }
      const active = row.document.activeSync;
      const resourcesToRead = Array.isArray(active.resourcesToRead) ? active.resourcesToRead : config.resources;
      if (!resourcesToRead.includes(body.resource)) throw failure(400, "invalid_request", "本次同步不需要转换该资源。");
      const seen = new Set();
      for (const page of body.pages) {
        if (!Number.isSafeInteger(page.page) || page.page < 1 || page.page > 10000 || seen.has(page.page)
          || !Array.isArray(page.records) || page.records.length > 100) throw failure(400, "invalid_request", "同步转换分页无效。");
        seen.add(page.page);
        const digest = createHash("sha256").update(JSON.stringify(page.records)).digest("hex");
        const expected = active.partial
          ? active.partialConversionPages?.[body.resource]?.[page.page]
          : active.resources?.[body.resource]?.pages?.[page.page];
        if (!expected) throw failure(409, "page_not_read", "page was not read");
        if (expected.digest !== digest) throw failure(409, "page_digest_mismatch", "page digest changed");
        if (expected.recordCount !== page.records.length) throw failure(409, "page_count_mismatch", "page count changed");
      }
      const deadline = Date.now() + 35000;
      const converted = [];
      for (const page of body.pages) {
        const result = await convertResourcePage(config, stamp.id, body.resource, page.records, deadline);
        converted.push({ page: page.page, payload: result.payload, recordCount: page.records.length, metadataPending: result.metadataPending });
      }
      const latest = await currentCredential(config);
      assertSync(request, latest, stamp);
      const currentActive = latest.document.activeSync;
      const previousPages = currentActive.partial ? currentActive.partialConvertedPages : currentActive.convertedPages;
      const target = { ...previousPages?.[body.resource] };
      const convertedPages = { ...previousPages, [body.resource]: target };
      for (const page of body.pages) target[page.page] = true;
      const metadataPending = converted.some(page => page.metadataPending);
      const nextActive = { ...currentActive, metadataPending: currentActive.metadataPending || metadataPending };
      if (currentActive.partial) nextActive.partialConvertedPages = convertedPages;
      else nextActive.convertedPages = convertedPages;
      let conversionComplete;
      if (currentActive.partial) {
        conversionComplete = Object.entries(currentActive.partialConversionPages || {}).every(([resource, pages]) =>
          Object.keys(pages).every(page => convertedPages[resource]?.[page]));
      } else {
        const manifest = readManifest(nextActive, config);
        conversionComplete = Object.entries(manifest).every(([resource, value]) =>
          value.pagesRead.every(page => nextActive.convertedPages?.[resource]?.[page]));
      }
      if (currentActive.partial && conversionComplete && !currentActive.resumable) {
        const document = { ...latest.document };
        delete document.activeSync;
        row = await replaceCredential(config, latest, document);
      } else row = await replaceCredential(config, latest, { ...latest.document, activeSync: nextActive });
      if (!row) throw busy();
      await assertCurrent(config, row);
      return { pages: converted, recordCount: body.pages.reduce((count, page) => count + page.records.length, 0),
        conversionComplete, ...(currentActive.partial ? { partial: true } : {}) };
    }
    if (!config.resources.includes(body.resource)
      || !Number.isSafeInteger(body.page) || body.page < 1 || body.page > 10000) throw failure(400, "invalid_request", "同步分页参数无效。");
    const resourcesToRead = Array.isArray(row.document.activeSync.resourcesToRead)
      ? row.document.activeSync.resourcesToRead : config.resources;
    if (!resourcesToRead.includes(body.resource)) throw failure(400, "invalid_request", "本次同步不需要读取该资源。");
    const historyStartAt = body.resource === "history" ? row.document.activeSync.historyStartAt || "" : "";
    if (body.step === "page") {
      const deadline = Date.now() + 35000;
      const result = await readResourcePage(config, row, body.resource, body.page, deadline, historyStartAt);
      if (body.page > result.pageCount) return partialSourceChange(config, row, "pagination_changed");
      row = await currentCredential(config);
      assertSync(request, row, stamp);
      const active = row.document.activeSync;
      const resource = active.resources?.[body.resource];
      const changed = resource && (resource.pageCount !== result.pageCount || resource.itemCount !== result.itemCount
        || resource.pages[body.page] && resource.pages[body.page].digest !== result.digest);
      if (changed && !await reconcileFinalPage(config, row, body.resource, [result], deadline, historyStartAt)) {
        return { ...await partialSourceChange(config, row, "pagination_changed", body.resource, [result]), pages: [{
          page: result.page, pageCount: result.pageCount, itemCount: result.itemCount, recordCount: result.recordCount, records: result.records,
        }] };
      }
      const nextActive = { ...active, resources: { ...active.resources, [body.resource]: {
        pageCount: result.pageCount, itemCount: result.itemCount,
        pages: { ...(resource?.pages || {}), [body.page]: { recordCount: result.recordCount, digest: result.digest, itemCount: result.itemCount } },
      } } };
      delete nextActive.verifiedAt;
      delete nextActive.historyCheckedThrough;
      row = await replaceCredential(config, row, { ...row.document, activeSync: nextActive });
      if (!row) throw busy();
      await assertCurrent(config, row);
      return { page: result.page, pageCount: result.pageCount, itemCount: result.itemCount,
        recordCount: result.recordCount, records: result.records, ...(changed ? { paginationReconciled: true } : {}) };
    }
    if (!Number.isSafeInteger(body.count) || body.count < 1 || body.count > 3) {
      throw failure(400, "invalid_request", "同步分页批次无效。");
    }
    const requestedPages = Math.min(3, body.count);
    const deadline = Date.now() + 35000;
    const results = [];
    let pageCount;
    let itemCount;
    for (let page = body.page; page < body.page + requestedPages; page++) {
      if (pageCount && page > pageCount) break;
      if (results.length && deadline - Date.now() < 1500) break;
      const result = await readResourcePage(config, row, body.resource, page, deadline, historyStartAt);
      if (page > result.pageCount || pageCount !== undefined && (pageCount !== result.pageCount
        || itemCount !== result.itemCount && page !== result.pageCount)) {
        const returned = results.map(({ page: pageNumber, pageCount: count, itemCount: total, recordCount, records }) => ({
          page: pageNumber, pageCount: count, itemCount: total, recordCount, records,
        }));
        return partialSourceChange(config, row, "pagination_changed", body.resource, results, {
          resource: body.resource, page: body.page, count: body.count,
          result: { pages: returned, pageCount: results[0]?.pageCount, itemCount: results[0]?.itemCount },
        });
      }
      pageCount = result.pageCount;
      itemCount = result.itemCount;
      results.push(result);
    }
    row = await currentCredential(config);
    assertSync(request, row, stamp);
    const active = row.document.activeSync;
    const saved = storedBatch(active, body);
    if (saved) return saved;
    const resource = active.resources?.[body.resource];
    const changed = results.some((result, index) => {
      const previous = resource || results[index - 1];
      return previous && (previous.pageCount !== result.pageCount || previous.itemCount !== result.itemCount)
        || resource?.pages[result.page] && resource.pages[result.page].digest !== result.digest;
    });
    const reconciled = !active.partial && changed
      && await reconcileFinalPage(config, row, body.resource, results, deadline, historyStartAt);
    const publicPages = results.map(({ page, pageCount: count, itemCount: total, recordCount, records }) => ({
      page, pageCount: count, itemCount: total, recordCount, records,
      ...(reconciled && page === pageCount ? { paginationReconciled: true } : {}),
    }));
    const batchResult = { pages: publicPages, pageCount, itemCount,
      recordCount: results.reduce((count, result) => count + result.recordCount, 0) };
    const batch = { resource: body.resource, page: body.page, count: body.count, result: batchResult };
    if (active.partial) return partialSourceChange(config, row, active.partialReason, body.resource, results, batch);
    if (changed && !reconciled) {
      return partialSourceChange(config, row, "pagination_changed", body.resource, results, batch);
    }
    // Save a batch and its checked status together so a lost response never replays a provisional success.
    const lastReturnedPage = results.at(-1)?.page || body.page;
    const checkActivity = lastReturnedPage >= (pageCount || 1) || lastReturnedPage % 15 < results.length;
    const reason = checkActivity ? await activityChangeReason(config, row) : "";
    if (reason) return partialSourceChange(config, row, reason, body.resource, results, batch);
    const pages = { ...(resource?.pages || {}) };
    for (const result of results) pages[result.page] = { recordCount: result.recordCount, digest: result.digest, itemCount: result.itemCount };
    const nextActive = { ...active, resources: { ...active.resources, [body.resource]: {
      pageCount: pageCount ?? resource?.pageCount, itemCount: itemCount ?? resource?.itemCount, pages,
    } }, ...(active.resumable ? { lastBatch: batch } : {}) };
    delete nextActive.verifiedAt;
    delete nextActive.historyCheckedThrough;
    row = await replaceCredential(config, row, { ...row.document, activeSync: nextActive });
    if (!row) throw busy();
    await assertCurrent(config, row);
    return batchResult;
  });
}
