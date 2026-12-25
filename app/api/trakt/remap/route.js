import { isAuthorized, isPrimaryAccount, isSameOrigin, readJson } from "../../../../lib/access-auth";
import { buildTraktRemapPayload } from "../../../../lib/trakt-remap";
import { tmdbToken } from "../../../../lib/tmdb";

export const runtime = "nodejs";
export const maxDuration = 60;
const maxRemapBytes = 2 * 1024 * 1024;

function errorResponse(message, code, status) {
  return Response.json({ error: message, code }, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request) {
  if (!isAuthorized(request)) return errorResponse("请先在工作台设置中登录账号。", "unauthorized", 401);
  if (!isPrimaryAccount(request)) return errorResponse("请切换到主账号后重试。", "primary_account_required", 403);
  if (!isSameOrigin(request)) return errorResponse("请在工作台内进行此操作。", "invalid_origin", 403);
  if (!tmdbToken) return errorResponse("TMDB 接入尚未配置完成，请稍后重试。", "tmdb_unconfigured", 503);
  let body;
  try { body = await readJson(request, maxRemapBytes); }
  catch (error) {
    const tooLarge = error.message === "请求体过大";
    return errorResponse(tooLarge ? "待匹配记录过多，请分批重试。" : "请求内容无效，请重新操作。", "invalid_request", tooLarge ? 413 : 400);
  }
  const eventCount = Array.isArray(body.watchCheckins)
    ? body.watchCheckins.reduce((total, item) => total + (Array.isArray(item?.traktHistory) ? item.traktHistory.length : 0), 0)
    : 0;
  if (!Array.isArray(body.consultations) || !Array.isArray(body.watchCheckins)
    || body.consultations.length > 1000 || body.watchCheckins.length > 1000 || eventCount > 10000
    || body.consultations.some(item => !item || typeof item !== "object" || Array.isArray(item))
    || body.watchCheckins.some(item => !item || typeof item !== "object" || Array.isArray(item))) {
    return errorResponse("待匹配记录格式无效，请重新操作。", "invalid_request", 400);
  }
  try {
    const provider = body.provider === "ducklog" ? "ducklog" : "trakt";
    const result = await buildTraktRemapPayload({ consultations: body.consultations, watchCheckins: body.watchCheckins, provider }, Date.now());
    return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return errorResponse("TMDB 匹配暂时失败，原始观看记录已保留，请稍后重试。", "remap_unavailable", 503);
  }
}

