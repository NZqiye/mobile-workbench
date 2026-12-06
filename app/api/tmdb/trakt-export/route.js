import { isAuthorized, isPrimaryAccount, isSameOrigin, readJson, unauthorizedResponse } from "../../../../lib/access-auth";
import { exportTraktToTmdb } from "../../../../lib/trakt-tmdb-export";

export const maxDuration = 30;

export async function POST(request) {
  if (!isSameOrigin(request)) return Response.json({ error: "来源不受信任" }, { status: 403 });
  if (!isAuthorized(request)) return unauthorizedResponse();
  if (!isPrimaryAccount(request)) return Response.json({ error: "测试账号不连接主账号 TMDB" }, { status: 403 });
  try { await readJson(request, 4096); } catch (error) {
    return Response.json({ error: error.message === "请求体过大" ? error.message : "请求格式无效" }, { status: error.message === "请求体过大" ? 413 : 400 });
  }
  // Source arrays come exclusively from the persisted watch head, never from this request body.
  const result = await exportTraktToTmdb(request);
  return Response.json(result, { status: result.errors.some(error => error.code === "export_busy") ? 409 : 200, headers: { "Cache-Control": "private, no-store" } });
}
