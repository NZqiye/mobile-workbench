import { isAuthorized, isSameOrigin, readJson, unauthorizedResponse } from "../../../lib/access-auth";
import { BookSourceError, handleShushanAction } from "../../../lib/shushan-book-source";

export const runtime = "nodejs";
export const maxDuration = 60;

const maxRequestBytes = 16 * 1024;
const responseHeaders = { "Cache-Control": "private, no-store" };

export async function POST(request) {
  if (!isSameOrigin(request)) return Response.json({ error: "来源不受信任" }, { status: 403, headers: responseHeaders });
  if (!isAuthorized(request)) return unauthorizedResponse();

  let payload;
  try {
    payload = await readJson(request, maxRequestBytes);
  } catch (error) {
    const message = ["请求体过大", "请求体不能为空", "请求 JSON 无效", "请使用 JSON 请求"].includes(error?.message)
      ? error.message
      : "请求格式无效";
    return Response.json({ error: message }, { status: message === "请求体过大" ? 413 : 400, headers: responseHeaders });
  }

  try {
    const data = await handleShushanAction(payload, { userAgent: request.headers.get("user-agent") || "" });
    return Response.json({ data }, { headers: responseHeaders });
  } catch (error) {
    const status = error instanceof BookSourceError ? error.status : 502;
    const message = error instanceof BookSourceError ? error.message : "书源暂时无法连接，请稍后重试";
    const code = error instanceof BookSourceError ? error.code : "";
    return Response.json({ error: message, ...(code ? { code } : {}) }, { status, headers: responseHeaders });
  }
}
