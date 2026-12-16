const crypto = require("node:crypto");
(async () => {
  const env = process.env;
  const stored = await fetch(env.NEXT_PUBLIC_SUPABASE_URL + "/rest/v1/workbench_records?select=note&page=eq.integration_credentials&title=eq.personal-workbench%3Atrakt&order=created_at.desc,id.desc&limit=1", {
    headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: "Bearer " + env.SUPABASE_SERVICE_ROLE_KEY }, signal: AbortSignal.timeout(20000),
  });
  if (!stored.ok) throw new Error("integration_read_" + stored.status);
  const rows = await stored.json();
  if (!rows[0]) throw new Error("integration_missing");
  const [version, iv, tag, ciphertext] = rows[0].note.split(".");
  const key = crypto.createHash("sha256").update("workbench:trakt:credentials" + String.fromCharCode(0) + (env.TRAKT_TOKEN_SECRET || env.WORKBENCH_SESSION_SECRET)).digest();
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
  decipher.setAAD(Buffer.from("integration_credentials:personal-workbench:trakt:v1"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  const document = JSON.parse(Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final()]).toString("utf8"));
  const active = document.activeSync || {};
  console.log("TRAKT_PAGINATION_DIAGNOSTIC " + JSON.stringify({ phase: document.phase, lastSyncedAt: document.lastSyncedAt, reason: active.partialReason,
    resources: Object.fromEntries(Object.entries(active.resources || {}).map(([name, resource]) => [name, {
      pageCount: resource.pageCount, itemCount: resource.itemCount, pagesRead: Object.keys(resource.pages || {}).length,
      recordsRead: Object.values(resource.pages || {}).reduce((sum, page) => sum + page.recordCount, 0),
    }])), lastBatch: active.lastBatch ? { resource: active.lastBatch.resource, page: active.lastBatch.page, count: active.lastBatch.count,
      partial: active.lastBatch.result?.partial, pages: (active.lastBatch.result?.pages || []).map(page => ({
        page: page.page, pageCount: page.pageCount, itemCount: page.itemCount, recordCount: page.recordCount,
      })) } : null }));
  const total = active.resources?.history?.pageCount || 1;
  for (const page of [...new Set([1, Math.max(1, total - 1), total])]) {
    const response = await fetch("https://api.trakt.tv/sync/history?page=" + page + "&limit=100", { headers: {
      Accept: "application/json", "User-Agent": "QiyeOnline/1.1.27 (+https://qiyeonline.cc.cd)", "trakt-api-version": "2",
      "trakt-api-key": env.TRAKT_CLIENT_ID, Authorization: "Bearer " + document.tokens.accessToken,
    }, signal: AbortSignal.timeout(15000), cache: "no-store" });
    const data = await response.json().catch(() => null);
    console.log("TRAKT_PAGINATION_LIVE " + JSON.stringify({ page, status: response.status, returnedPage: response.headers.get("x-pagination-page"),
      pageCount: response.headers.get("x-pagination-page-count"), itemCount: response.headers.get("x-pagination-item-count"),
      limit: response.headers.get("x-pagination-limit"), recordCount: Array.isArray(data) ? data.length : null }));
  }
})().catch(error => {
  console.log("TRAKT_PAGINATION_DIAGNOSTIC_FAILED " + (error.message?.match(/^[A-Za-z0-9_]+$/)?.[0] || "read_failed"));
  process.exitCode = 1;
});
