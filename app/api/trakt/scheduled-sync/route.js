import { timingSafeEqual } from "node:crypto";
import { createSession, sessionCookieName } from "../../../../lib/access-auth";
import { syncConfig } from "../../../../lib/sync-server";
import { runTraktSync } from "../../../../lib/trakt-client";
import { applyScheduledTraktImport } from "../../../../lib/trakt-scheduled";
import { traktStatus, traktSync } from "../../../../lib/trakt-server";
import { exportTraktToTmdb } from "../../../../lib/trakt-tmdb-export";

export const runtime = "nodejs";
export const maxDuration = 60;

const cronState = globalThis.__workbenchTraktCronState || { running: false };
globalThis.__workbenchTraktCronState = cronState;

function authorized(request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const provided = Buffer.from(request.headers.get("authorization") || "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

function workbenchRequest(origin, session, pathname, body) {
  return new Request(new URL(pathname, origin), {
    method: body === undefined ? "GET" : "POST",
    headers: {
      Cookie: `${sessionCookieName}=${session}`,
      "X-Workbench-Account": "personal-workbench",
      ...(body === undefined ? {} : {
        "Content-Type": "application/json",
        Origin: origin,
        "Sec-Fetch-Site": "same-origin",
      }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function syncStep(origin, session, body) {
  const response = await traktSync(workbenchRequest(origin, session, "/api/trakt/sync", body));
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error(data.error || "Trakt 自动同步失败。"), { code: data.code || "trakt_sync_failed" });
  }
  return data;
}

export async function GET(request) {
  if (!authorized(request)) return Response.json({ error: "未授权" }, { status: 401 });
  if (cronState.running) return Response.json({ error: "Trakt 自动同步正在执行" }, { status: 409 });
  cronState.running = true;
  try {
    const origin = new URL(request.url).origin;
    const session = createSession("personal-workbench");
    const config = syncConfig(workbenchRequest(origin, session, "/api/trakt/sync"));
    if (!config) throw Object.assign(new Error("云端观影记录尚未配置。"), { code: "cloud_unconfigured" });
    const result = await runTraktSync({
      force: false,
      request: body => syncStep(origin, session, body),
      applyImport: (payload, signal) => {
        const options = payload.sourceSnapshot?.complete === true && payload.sourceSnapshot?.stable === true
          ? { complete: true, sourceAccountId: payload.sourceSnapshot.accountId, snapshotAt: payload.sourceSnapshot.snapshotAt }
          : {};
        return applyScheduledTraktImport(config, payload, options, signal);
      },
      exportTmdb: () => exportTraktToTmdb(workbenchRequest(origin, session, "/api/tmdb/trakt-export")),
    });
    const statusResponse = await traktStatus(workbenchRequest(origin, session, "/api/trakt/status"));
    const status = await statusResponse.json().catch(() => ({}));
    return Response.json({
      ok: true,
      unchanged: Boolean(result.unchanged),
      imported: Boolean(result.imported),
      incremental: Boolean(result.incremental),
      partial: Boolean(result.partial),
      summary: result.summary || null,
      unmapped: Number(result.unmapped) || 0,
      tmdb: result.tmdb || null,
      lastSyncedAt: status.lastSyncedAt || "",
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error({ phase: "scheduled_trakt_sync", code: error?.code || "unknown" });
    return Response.json({
      error: error?.message || "Trakt 自动同步失败，请稍后重试。",
      code: error?.code || "scheduled_trakt_sync_failed",
    }, { status: 503, headers: { "Cache-Control": "private, no-store" } });
  } finally {
    cronState.running = false;
  }
}
