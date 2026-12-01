import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export const zLibrarySite = "https://z-lib.sk";
export const zLibraryCookie = "workbench_zlibrary";
export class ZLibraryError extends Error {
  constructor(message, status = 502) { super(message); this.status = status; }
}
const text = (v, max = 200) => typeof v === "string" || typeof v === "number" ? String(v).trim().slice(0, max) : "";
function key(secret) {
  if (!secret || secret.length < 32) throw new ZLibraryError("服务端登录配置未就绪", 503);
  return createHash("sha256").update(`zlibrary-session:${secret}`).digest();
}
export function sealZLibrarySession(session, binding, secret, now = Date.now()) {
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key(secret), iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify({ ...session, binding, expires: now + 30 * 86400000 }), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64url");
}
export function openZLibrarySession(value, binding, secret, now = Date.now()) {
  try {
    const bytes = Buffer.from(value || "", "base64url");
    const decipher = createDecipheriv("aes-256-gcm", key(secret), bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    const data = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8"));
    return data.binding === binding && data.expires > now && /^\d+$/.test(data.id) && /^[a-zA-Z0-9_-]{8,512}$/.test(data.key) ? data : null;
  } catch { return null; }
}
export function zLibraryBinding(workbenchToken) {
  return createHash("sha256").update(workbenchToken).digest("hex");
}
export async function requestZLibrary(path, fields, session, fetchImpl = fetch) {
  let response;
  try {
    response = await fetchImpl(zLibrarySite + path, {
      method: fields ? "POST" : "GET", redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(18000),
      headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0 QiyeReader/1.1.22", ...(fields ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
        ...(session ? { "remix-userid": session.id, "remix-userkey": session.key, Cookie: `remix_userid=${session.id}; remix_userkey=${session.key}` } : {}),
      }, ...(fields ? { body: new URLSearchParams(fields) } : {}),
    });
  } catch { throw new ZLibraryError("Z-Library 连接超时或网络不可达，请稍后重试。", 504); }
  if ([301,302,303,307,308,403,517].includes(response.status)) throw new ZLibraryError("Z-Library 拦截了当前线路，请稍后重试；这不是密码错误。", 503);
  if (response.status === 429) throw new ZLibraryError("Z-Library 请求过于频繁，请稍后再试。", 429);
  if ([401,419].includes(response.status)) throw new ZLibraryError("Z-Library 登录已失效，请重新登录。", 401);
  if (!response.ok) throw new ZLibraryError("Z-Library 服务暂不可用，请稍后重试。", 502);
  const body = await response.text();
  if (body.length > 3 * 1024 * 1024) throw new ZLibraryError("Z-Library 返回内容过大，请缩小搜索范围。", 502);
  let data;
  try { data = JSON.parse(body); } catch { throw new ZLibraryError("Z-Library 未返回接口数据，可能需要网页验证，请稍后重试。", 503); }
  if (data?.success === 0 || data?.success === false || data?.error) {
    if (path === "/eapi/user/login") throw new ZLibraryError("Z-Library 登录未通过，请核对邮箱和密码，或在站点完成账号验证。", 401);
    throw new ZLibraryError("Z-Library 登录已失效或请求被拒绝，请重新登录。", 401);
  }
  return data;
}
export async function loginZLibrary(email, password, fetchImpl = fetch) {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email || "") || email.length > 200 || typeof password !== "string" || !password || password.length > 512) throw new ZLibraryError("请填写有效邮箱和密码。", 400);
  const data = await requestZLibrary("/eapi/user/login", { email, password }, null, fetchImpl);
  const user = data.user || data.data?.user;
  const id = text(user?.id), token = text(user?.remix_userkey, 512);
  if (!/^\d+$/.test(id) || !/^[a-zA-Z0-9_-]{8,512}$/.test(token)) throw new ZLibraryError("Z-Library 未返回有效登录状态，请先在站点核对账号。", 502);
  return { id, key: token, email, name: text(user.name) || email };
}
export async function searchZLibrary(keyword, page, session, fetchImpl = fetch) {
  if (typeof keyword !== "string" || !keyword.trim() || keyword.length > 150 || !Number.isSafeInteger(page) || page < 1 || page > 1000) throw new ZLibraryError("请填写书名或作者，并使用有效页码。", 400);
  const data = await requestZLibrary("/eapi/book/search", { message: keyword.trim(), page: String(page), limit: "20" }, session, fetchImpl);
  const result = data.data || data;
  if (!Array.isArray(result.books)) throw new ZLibraryError("Z-Library 搜索结果无法识别，请稍后重试。", 502);
  const items = result.books.flatMap(book => {
    const id = text(book.id), hash = text(book.hash), title = text(book.title);
    if (!title || !/^\d+$/.test(id) || !/^[a-zA-Z0-9]+$/.test(hash)) return [];
    let cover = "";
    try { const url = new URL(book.cover); if (url.protocol === "https:" && !url.username && !url.password) cover = url.href; } catch {}
    return [{ id, title, author: text(book.author), cover, format: text(book.extension,20).toUpperCase(), language: text(book.language,50), year: text(book.year,10), size: text(book.filesizeString,40), url: `${zLibrarySite}/book/${id}/${hash}` }];
  });
  return { items, page, nextPage: result.pagination?.next && items.length && page < 1000 ? page + 1 : null };
}
