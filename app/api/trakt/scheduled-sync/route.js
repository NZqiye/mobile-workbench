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

const loggedCodes = new Set([
  "account_limit", "activity_check_unavailable", "busy", "cloud_unconfigured", "credentials_unavailable",
  "episode_mapping_changed", "export_busy", "export_lease_lost", "export_storage_failed", "export_storage_full",
  "invalid_client",
  "export_timeout", "invalid_upstream_data", "needs_authorization", "not_configured", "not_connected", "pagination_changed",
  "permission_denied", "rate_limit", "source_changed", "storage_unavailable", "sync_conflict", "sync_expired",
  "sync_incomplete", "tmdb_account_invalid", "tmdb_export_failed", "tmdb_export_unconfirmed", "tmdb_list_unconfirmed",
  "tmdb_unconfigured", "upstream_blocked", "upstream_unavailable", "watch_head_missing",
]);
const logCode = code => loggedCodes.has(code) ? code : "unknown";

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
  const response = await traktSync(workbenchRequest(origin, session, "/api/trakt/sync", body), { scheduled: true });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error(data.error || "观影自动同步失败。"), { code: data.code || "trakt_sync_failed" });
  }
  return data;
}

export async function GET(request) {
  if (!authorized(request)) return Response.json({ error: "未授权" }, { status: 401 });
  if (cronState.running) return Response.json({ error: "观影自动同步正在执行" }, { status: 409 });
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
        const options = {
          provider: payload.sourceSnapshot?.provider,
          supportsRatings: payload.sourceSnapshot?.supportsRatings !== false && payload.sourceSnapshot?.provider !== "ducklog",
          ...(payload.sourceSnapshot?.complete === true && payload.sourceSnapshot?.stable === true
            ? { complete: true, sourceAccountId: payload.sourceSnapshot.accountId, snapshotAt: payload.sourceSnapshot.snapshotAt } : {}),
        };
        return applyScheduledTraktImport(config, payload, options, signal);
      },
      exportTmdb: () => exportTraktToTmdb(workbenchRequest(origin, session, "/api/tmdb/trakt-export")),
    });
    const statusResponse = await traktStatus(workbenchRequest(origin, session, "/api/trakt/status"));
    const status = await statusResponse.json().catch(() => ({}));
    const partial = Boolean(result.partial);
    const incremental = Boolean(result.incremental || result.sourceSnapshot?.mode === "incremental");
    const watermarkConfirmed = !partial && statusResponse.ok && status.connected === true && status.needsInitialSync === false
      && typeof result.lastSyncedAt === "string" && Number.isFinite(Date.parse(result.lastSyncedAt))
      && status.lastSyncedAt === result.lastSyncedAt;
    const ok = watermarkConfirmed && Boolean(result.imported || result.unchanged);
    const tmdb = result.tmdb;
    console.info(JSON.stringify({
      phase: "scheduled_trakt_sync", mode: result.unchanged ? "unchanged" : incremental ? "incremental" : "full",
      ok, partial, watermarkConfirmed, imported: Boolean(result.imported),
      lastSyncedAt: watermarkConfirmed ? new Date(status.lastSyncedAt).toISOString() : null,
      code: partial ? logCode(result.sourceSnapshot?.reason) : ok ? null : "sync_incomplete",
      addedHistory: result.summary?.addedHistory ?? 0, matchedHistory: result.summary?.matchedHistory ?? 0,
      tmdb: tmdb ? { ok: tmdb.ok, exported: tmdb.exported, unchanged: tmdb.unchanged, pending: tmdb.pending ?? null, failed: tmdb.failed,
        code: tmdb.errors?.length ? logCode(tmdb.errors[0]?.code) : null } : null,
    }));
    return Response.json({
      ok,
      unchanged: Boolean(result.unchanged),
      imported: Boolean(result.imported),
      incremental,
      partial,
      summary: result.summary || null,
      unmapped: Number(result.unmapped) || 0,
      tmdb: result.tmdb || null,
      lastSyncedAt: status.lastSyncedAt || result.lastSyncedAt || "",
    }, { status: ok ? 200 : 503, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error({ phase: "scheduled_trakt_sync", code: logCode(error?.code) });
    return Response.json({
      error: error?.message || "观影自动同步失败，请稍后重试。",
      code: error?.code || "scheduled_trakt_sync_failed",
    }, { status: 503, headers: { "Cache-Control": "private, no-store" } });
  } finally {
    cronState.running = false;
  }
}
