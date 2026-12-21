import { isAuthorized, isPrimaryAccount, isSameOrigin, unauthorizedResponse } from "../../../../../lib/access-auth";
import { readTraktTmdbExportStatus } from "../../../../../lib/trakt-tmdb-export";

export async function GET(request) {
  if (request.headers.get("origin") && !isSameOrigin(request)) return Response.json({ error: "来源不受信任" }, { status: 403 });
  if (!isAuthorized(request)) return unauthorizedResponse();
  if (!isPrimaryAccount(request)) return Response.json({ error: "测试账号不连接主账号 TMDB" }, { status: 403 });
  return Response.json(await readTraktTmdbExportStatus(request), { headers: { "Cache-Control": "private, no-store" } });
}
