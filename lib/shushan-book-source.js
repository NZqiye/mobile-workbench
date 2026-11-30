import { createDecipheriv, createHash } from "node:crypto";

const UPSTREAM_HOSTS = Object.freeze([
  "https://v1.vossc.com",
  "https://v2.vossc.com",
  "https://v3.vossc.com",
  "https://v4.vossc.com",
  "https://v5.vossc.com",
]);
let preferredUpstreamHost = UPSTREAM_HOSTS[0];
const UPSTREAM_TIMEOUT_MS = 15000;
const ACTION_TIMEOUT_MS = 50000;
const MAX_UPSTREAM_BYTES = 2 * 1024 * 1024;
const AES_GCM_KEY = Buffer.from("aB3#dE7$gH1!jK5mNp9@rS2%tU6&vW0x", "utf8");

export class BookSourceError extends Error {
  constructor(message, status = 400, code = "") {
    super(message);
    this.name = "BookSourceError";
    this.status = status;
    this.code = code;
  }
}

function inputError(message) {
  return new BookSourceError(message, 400);
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function cleanInputText(value, label, maxLength, required = true) {
  if (typeof value !== "string") {
    if (!required && value == null) return "";
    throw inputError(`${label}格式无效`);
  }
  const text = value.trim();
  if ((required && !text) || text.length > maxLength || /[\u0000-\u001f\u007f]/.test(text)) {
    throw inputError(`${label}格式无效`);
  }
  return text;
}

function outputText(value, maxLength = 1000) {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").slice(0, maxLength).trim();
}

function safeCover(value) {
  const raw = outputText(value, 2048);
  if (!raw) return "";
  try {
    const url = new URL(raw.startsWith("//") ? `https:${raw}` : raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return "";
    url.protocol = "https:";
    return url.href;
  } catch {
    return "";
  }
}

function normalizeTags(value) {
  const tags = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
  return tags.map((tag) => outputText(tag, 80)).filter(Boolean).slice(0, 20);
}

function normalizeIdentifier(value, label, maxLength = 160, required = true) {
  if (typeof value === "number" && Number.isSafeInteger(value)) value = String(value);
  return cleanInputText(value, label, maxLength, required);
}

function normalizeBookRef(value) {
  const ref = isObject(value?.ref) ? value.ref : value;
  if (!isObject(ref)) throw inputError("书籍信息无效");
  const source = cleanInputText(ref.source, "书源", 120);
  const sing = cleanInputText(ref.sing ?? "", "书源标记", 2048, false);
  const bookId = normalizeIdentifier(ref.book_id ?? ref.bookId, "书籍编号", 160);
  const tab = ref.tab == null || ref.tab === "" ? "novel" : cleanInputText(ref.tab, "书籍类型", 20);
  if (tab !== "novel") throw inputError("目前只支持小说内容");
  return { source, sing, tab: "novel", book_id: bookId };
}

function normalizeBookFields(item, fallbackRef) {
  if (!isObject(item)) return null;
  const ref = {
    source: outputText(item.source, 120) || fallbackRef.source,
    sing: outputText(item.sing, 2048) || fallbackRef.sing,
    tab: "novel",
    book_id: outputText(item.book_id, 160) || fallbackRef.book_id,
  };
  const title = outputText(item.title, 200);
  if (!title || !ref.source || !ref.book_id) return null;
  const source = outputText(item.source, 120) || ref.source;
  return {
    title,
    author: outputText(item.author, 160),
    cover: safeCover(item.cover) || safeCover(item.coverUrl) || safeCover(item.coverImg) || safeCover(item.imageUrl) || safeCover(item.image),
    description: outputText(item.desc ?? item.description, 2000),
    tags: normalizeTags(item.tags),
    source,
    latestChapterTitle: outputText(item.latest_chapter_title ?? item.latestChapterTitle, 240),
    wordCount: outputText(item.word_count ?? item.wordCount, 80),
    ref,
  };
}

function decodeBase64Text(value) {
  const normalized = value.trim();
  if (!normalized || !/^[A-Za-z0-9+/]*={0,2}$/.test(normalized) || normalized.length % 4 === 1) return "";
  const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
  try {
    return Buffer.from(padded, "base64").toString("utf8");
  } catch {
    return "";
  }
}

export function buildNovelHeaders(token, deviceId, now = Date.now(), userAgent = "") {
  const timestamp = String(Math.floor(now / 1000));
  const decodedToken = decodeBase64Text(token);
  const publicSignature = createHash("md5").update(`${decodedToken}${deviceId}${timestamp}`, "utf8").digest("hex");
  const headers = {
    "x-novel-token": token,
    "x-novel-deviceid": deviceId,
    "x-novel-timestamap": timestamp,
    "x-novel-public": publicSignature,
    "x-novel-version": "10",
  };
  const agent = outputText(userAgent, 256);
  if (agent) headers["User-Agent"] = agent;
  return headers;
}

function decodeEnvelopePart(envelope) {
  if (envelope.alg !== "aes-256-gcm" || typeof envelope.data !== "string" || typeof envelope.iv !== "string" || typeof envelope.tag !== "string") {
    throw new BookSourceError("书源返回内容无法解密", 502);
  }
  const decode = (value) => {
    const normalized = value.trim();
    if (!normalized || !/^[A-Za-z0-9+/]*={0,2}$/.test(normalized) || normalized.length % 4 === 1) {
      throw new BookSourceError("书源返回内容无法解密", 502);
    }
    return Buffer.from(normalized + "=".repeat((4 - normalized.length % 4) % 4), "base64");
  };
  const data = decode(envelope.data, "data");
  const iv = decode(envelope.iv, "iv");
  const tag = decode(envelope.tag, "tag");
  if (iv.length !== 12 || tag.length !== 16 || data.length > MAX_UPSTREAM_BYTES) {
    throw new BookSourceError("书源返回内容无法解密", 502);
  }
  try {
    const decipher = createDecipheriv("aes-256-gcm", AES_GCM_KEY, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch {
    throw new BookSourceError("书源返回内容无法解密", 502);
  }
}

function parseDecryptedJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export function decryptShushanResponse(payload) {
  if (!isObject(payload)) return payload;
  if (payload.alg === "aes-256-gcm") return parseDecryptedJson(decodeEnvelopePart(payload));
  if (isObject(payload.data) && payload.data.alg === "aes-256-gcm") {
    return { ...payload, data: parseDecryptedJson(decodeEnvelopePart(payload.data)) };
  }
  return payload;
}

async function readLimitedText(response) {
  const declaredLength = Number(response.headers?.get?.("content-length") || 0);
  if (declaredLength > MAX_UPSTREAM_BYTES) throw new BookSourceError("书源返回内容过大", 502);
  const reader = response.body?.getReader?.();
  if (!reader) return "";
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_UPSTREAM_BYTES) {
        await reader.cancel();
        throw new BookSourceError("书源返回内容过大", 502);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return new TextDecoder("utf-8").decode(Buffer.concat(chunks));
}

function upstreamError(status, action) {
  if (status === 408 || status === 504) return new BookSourceError("书源响应超时，请稍后重试", 504);
  if (status === 429) return new BookSourceError("书源请求过于频繁，请稍后再试", 429);
  if (status === 403) return new BookSourceError("书源拒绝访问，请稍后重试", 403, "BOOK_SOURCE_ACCESS_DENIED");
  if (action === "login" && status >= 400 && status < 500) return new BookSourceError("书山账号登录失败，请检查账号后重试", 401, "BOOK_SOURCE_LOGIN_FAILED");
  if (status === 401) return new BookSourceError("书源账号登录已失效，请重新登录", 401, "BOOK_SOURCE_SESSION_EXPIRED");
  return new BookSourceError("书源暂时无法连接，请稍后重试", 502);
}

function apiError(payload, action) {
  const code = Number(payload?.code);
  if (code === 401 || code === 40102) {
    return action === "login"
      ? new BookSourceError("书山账号登录失败，请检查账号后重试", 401, "BOOK_SOURCE_LOGIN_FAILED")
      : new BookSourceError("书源账号登录已失效，请重新登录", 401, "BOOK_SOURCE_SESSION_EXPIRED");
  }
  if (code === 429) return new BookSourceError("书源请求过于频繁，请稍后再试", 429);
  return action === "login"
    ? new BookSourceError("书山账号登录失败，请检查账号后重试", 401, "BOOK_SOURCE_LOGIN_FAILED")
    : new BookSourceError("书源暂时无法处理请求，请稍后重试", 502);
}

async function requestUpstream(path, { action, method = "GET", body, token, deviceId, userAgent, fetchImpl, now, deadline }) {
  const hosts = [preferredUpstreamHost, ...UPSTREAM_HOSTS.filter(host => host !== preferredUpstreamHost)];
  let lastError = upstreamError(0, action);
  for (const host of hosts) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw upstreamError(504, action);
    const url = new URL(path, host);
    if (!UPSTREAM_HOSTS.includes(url.origin) || url.protocol !== "https:") throw new BookSourceError("书源地址无效", 502);
    const headers = { Accept: "application/json" };
    if (token != null) Object.assign(headers, buildNovelHeaders(token, deviceId, now, userAgent));
    const init = {
      method,
      headers,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(Math.min(UPSTREAM_TIMEOUT_MS, remaining)),
    };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    let text;
    try {
      const response = await fetchImpl(url.href, init);
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        if ([408, 500, 502, 503, 504].includes(response.status)) {
          lastError = upstreamError(response.status, action);
          continue;
        }
        throw upstreamError(response.status, action);
      }
      text = await readLimitedText(response);
    } catch (error) {
      if (error instanceof BookSourceError) throw error;
      lastError = upstreamError(error?.name === "TimeoutError" || error?.name === "AbortError" ? 504 : 0, action);
      continue;
    }
    let payload;
    try {
      payload = decryptShushanResponse(JSON.parse(text));
    } catch (error) {
      if (error instanceof BookSourceError) throw error;
      throw new BookSourceError("书源返回格式无效，请稍后重试", 502);
    }
    if (!isObject(payload)) throw new BookSourceError("书源返回格式无效，请稍后重试", 502);
    preferredUpstreamHost = host;
    if (payload.code != null && Number(payload.code) !== 0) throw apiError(payload, action);
    return payload;
  }
  throw lastError;
}

function requireDeviceId(value) {
  return cleanInputText(value, "设备标识", 128);
}

function requireToken(value) {
  const token = cleanInputText(value, "书源登录凭据", 4096);
  if (/[\r\n]/.test(token)) throw inputError("书源登录凭据格式无效");
  return token;
}

function apiData(payload) {
  if (!Object.hasOwn(payload, "data")) throw new BookSourceError("书源返回格式无效，请稍后重试", 502);
  return payload.data;
}

function requireBookObject(value) {
  if (!isObject(value)) throw inputError("书籍信息无效");
  return value;
}

function normalizeChapterRef(value) {
  const refSource = isObject(value?.ref) ? value.ref : value;
  const bookRef = normalizeBookRef(refSource);
  const itemId = normalizeIdentifier(refSource.item_id ?? refSource.itemId ?? value?.itemId, "章节编号", 160, false);
  const contentMd5 = cleanInputText(refSource.content_md5 ?? refSource.contentMd5 ?? value?.contentMd5 ?? "", "章节校验值", 160, false);
  const rawIndex = refSource.chapter_index ?? refSource.chapterIndex ?? value?.chapterIndex;
  const chapterIndex = rawIndex == null || rawIndex === "" ? null : Number(rawIndex);
  if (chapterIndex !== null && (!Number.isSafeInteger(chapterIndex) || chapterIndex < 0)) throw inputError("章节序号无效");
  return { ...bookRef, item_id: itemId, content_md5: contentMd5, chapter_index: chapterIndex };
}

function normalizeFlag(value) {
  const text = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (value === true || value === 1 || value === "1" || text === "true") return true;
  if (value === false || value === 0 || value === "0" || text === "false") return false;
  return null;
}

function normalizeCatalog(data, bookRef) {
  if (!Array.isArray(data)) throw new BookSourceError("章节目录格式无效，请稍后重试", 502);
  return data.slice(0, 20000).map((item) => {
    if (!isObject(item)) return null;
    const title = outputText(item.title, 240);
    if (!title) return null;
    const itemId = normalizeIdentifier(item.item_id ?? "", "章节编号", 160, false);
    const contentMd5 = cleanInputText(item.content_md5 ?? "", "章节校验值", 160, false);
    const rawIndex = item.chapter_index == null || item.chapter_index === "" ? NaN : Number(item.chapter_index);
    const chapterIndex = Number.isSafeInteger(rawIndex) && rawIndex >= 0 ? rawIndex : null;
    const isVolume = normalizeFlag(item.is_volume) === true;
    const isPay = normalizeFlag(item.is_pay);
    const isVip = normalizeFlag(item.is_vip);
    return {
      title,
      itemId,
      contentMd5,
      chapterIndex,
      isPay,
      isVip,
      isVolume,
      ref: { ...bookRef, item_id: itemId, content_md5: contentMd5, chapter_index: chapterIndex },
    };
  }).filter(Boolean);
}

async function login(payload, options) {
  const email = cleanInputText(payload.email, "邮箱", 254);
  const password = cleanInputText(payload.password, "密码", 256);
  const result = await requestUpstream("/api/login", {
    action: "login",
    method: "POST",
    body: { email, password },
    fetchImpl: options.fetchImpl,
    now: options.now,
    deadline: options.deadline,
  });
  if (result.code !== 0 || !isObject(result.data) || typeof result.data.token !== "string" || !result.data.token.trim() || result.data.token.length > 4096) {
    throw new BookSourceError("书山账号登录失败，请检查账号后重试", 401, "BOOK_SOURCE_LOGIN_FAILED");
  }
  const accountName = outputText(result.data.user?.nickname ?? result.data.user?.email ?? email, 120);
  return { token: result.data.token, ...(accountName ? { accountName } : {}) };
}

async function search(payload, options) {
  const token = requireToken(payload.token);
  const deviceId = requireDeviceId(payload.deviceId);
  const keyword = cleanInputText(payload.keyword, "书名", 120);
  const page = payload.page == null ? 1 : Number(payload.page);
  if (!Number.isSafeInteger(page) || page < 1 || page > 1000) throw inputError("页码无效");
  const query = new URLSearchParams({ keyword, page: String(page), tab: "novel" });
  const result = await requestUpstream(`/api/search?${query.toString()}`, {
    action: "search", token, deviceId, userAgent: options.userAgent, fetchImpl: options.fetchImpl, now: options.now, deadline: options.deadline,
  });
  const data = apiData(result);
  if (!isObject(data) || !Array.isArray(data.list)) throw new BookSourceError("书源搜索结果格式无效，请稍后重试", 502);
  const items = data.list.map((item) => {
    if (!isObject(item)) return null;
    const fallbackRef = {
      source: outputText(item.source, 120),
      sing: outputText(item.sing, 2048),
      tab: "novel",
      book_id: outputText(item.book_id, 160),
    };
    return normalizeBookFields(item, fallbackRef);
  }).filter(Boolean);
  // A nonempty upstream page can be followed even if every row on it was unusable.
  return { items, nextPage: data.list.length > 0 && page < 1000 ? page + 1 : null };
}

async function detail(payload, options) {
  const token = requireToken(payload.token);
  const deviceId = requireDeviceId(payload.deviceId);
  const book = requireBookObject(payload.book);
  const ref = normalizeBookRef(book);
  const result = await requestUpstream("/api/detail", {
    action: "detail", method: "POST", body: ref, token, deviceId,
    userAgent: options.userAgent, fetchImpl: options.fetchImpl, now: options.now, deadline: options.deadline,
  });
  const item = apiData(result);
  const normalized = normalizeBookFields({ ...book, ...(isObject(item) ? item : {}) }, ref);
  if (!normalized) throw new BookSourceError("书籍详情格式无效，请稍后重试", 502);
  return { book: normalized };
}

async function loadCatalog(book, ref, token, deviceId, options) {
  const title = cleanInputText(book.title, "书名", 200);
  const body = { source: ref.source, sing: ref.sing, book_id: ref.book_id, title, tab: "novel", token: "" };
  const result = await requestUpstream("/api/catalog", {
    action: "catalog", method: "POST", body, token, deviceId,
    userAgent: options.userAgent, fetchImpl: options.fetchImpl, now: options.now, deadline: options.deadline,
  });
  return normalizeCatalog(apiData(result), ref);
}

async function catalog(payload, options) {
  const token = requireToken(payload.token);
  const deviceId = requireDeviceId(payload.deviceId);
  const book = requireBookObject(payload.book);
  const ref = normalizeBookRef(book);
  return { chapters: await loadCatalog(book, ref, token, deviceId, options) };
}

async function content(payload, options) {
  const token = requireToken(payload.token);
  const deviceId = requireDeviceId(payload.deviceId);
  const book = requireBookObject(payload.bookRef);
  const bookRef = normalizeBookRef(book);
  const chapterRef = normalizeChapterRef(payload.chapterRef);
  if (chapterRef.source !== bookRef.source || chapterRef.sing !== bookRef.sing || chapterRef.book_id !== bookRef.book_id) {
    throw inputError("章节与书籍不匹配");
  }
  if (!chapterRef.item_id && !chapterRef.content_md5 && chapterRef.chapter_index === null) throw inputError("章节定位信息不完整");

  const chapters = await loadCatalog(book, bookRef, token, deviceId, options);
  const matches = chapters.filter((item) => (!chapterRef.item_id || item.itemId === chapterRef.item_id)
    && (!chapterRef.content_md5 || item.contentMd5 === chapterRef.content_md5)
    && (chapterRef.chapter_index === null || item.chapterIndex === chapterRef.chapter_index));
  if (matches.length !== 1) throw new BookSourceError("章节目录已变化或无法核对，请刷新目录后重试", 409);
  const [chapter] = matches;
  if (chapter.isVolume) throw inputError("目录分卷不能作为正文打开");
  if (chapter.isPay === true || chapter.isVip === true) {
    throw new BookSourceError("该章节标记为付费或会员内容，暂不支持读取", 403);
  }
  if (chapter.isPay !== false || chapter.isVip !== false) {
    throw new BookSourceError("该章节付费状态不明确，无法确认免费，暂不支持读取", 403);
  }
  const body = { ...chapter.ref, token: "", tone_id: "", devicetype: "android" };
  if (chapter.chapterIndex === null) delete body.chapter_index;
  const result = await requestUpstream("/api/content", {
    action: "content", method: "POST", body, token, deviceId,
    userAgent: options.userAgent, fetchImpl: options.fetchImpl, now: options.now, deadline: options.deadline,
  });
  const data = apiData(result);
  if (!isObject(data)) throw new BookSourceError("章节内容格式无效，请稍后重试", 502);
  const text = outputText(data.content, MAX_UPSTREAM_BYTES);
  if (data.content != null && String(data.content).length > MAX_UPSTREAM_BYTES) throw new BookSourceError("章节内容过长", 502);
  if (!text) throw new BookSourceError("书源未返回章节正文", 502);
  return {
    title: outputText(data.title, 240) || chapter.title,
    content: text,
    sayBody: outputText(data.say_body, 2000),
  };
}

export async function handleShushanAction(payload, options = {}) {
  if (!isObject(payload)) throw inputError("请求参数无效");
  const action = cleanInputText(payload.action, "操作类型", 20);
  const runtimeOptions = {
    fetchImpl: options.fetchImpl || fetch,
    now: typeof options.now === "number" ? options.now : undefined,
    deadline: Date.now() + ACTION_TIMEOUT_MS,
    userAgent: outputText(options.userAgent, 256),
  };
  if (action === "login") return login(payload, runtimeOptions);
  if (action === "search") return search(payload, runtimeOptions);
  if (action === "detail") return detail(payload, runtimeOptions);
  if (action === "catalog") return catalog(payload, runtimeOptions);
  if (action === "content") return content(payload, runtimeOptions);
  throw inputError("不支持的书源操作");
}
