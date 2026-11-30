import { buildGoogleBooksUrl, buildOpenLibraryUrl, normalizeCoverResults, normalizeIsbn, qidianCovers } from "../../../lib/book-cover-search";

async function fetchQidian(title) {
  const response = await fetch(`https://m.qidian.com/soushu/${encodeURIComponent(title)}.html`, {
    signal: AbortSignal.timeout(7000), cache: "no-store",
  });
  if (!response.ok) throw new Error(`Upstream returned ${response.status}`);
  return qidianCovers(await response.text());
}

async function fetchJson(url) {
  const response = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(7000),
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`Upstream returned ${response.status}`);
  return response.json();
}

export async function GET(request) {
  const params = new URL(request.url).searchParams;
  const rawIsbn = (params.get("isbn") || "").trim();
  const isbn = normalizeIsbn(rawIsbn);
  const title = (params.get("title") || "").trim().slice(0, 120);
  const author = (params.get("author") || "").trim().slice(0, 80);

  if (rawIsbn && ![10, 13].includes(isbn.length)) {
    return Response.json({ error: "ISBN 格式不正确，请检查后再搜索。" }, { status: 400 });
  }
  if (!isbn && !title) {
    return Response.json({ error: "请填写书名或 ISBN。" }, { status: 400 });
  }

  const query = { isbn: [10, 13].includes(isbn.length) ? isbn : "", title, author };
  const sources = await Promise.allSettled([
    fetchJson(buildGoogleBooksUrl(query)),
    fetchJson(buildOpenLibraryUrl(query)),
    !isbn && /\p{Script=Han}/u.test(title) ? fetchQidian(title) : [],
  ]);
  const googleBooks = sources[0].status === "fulfilled" ? sources[0].value : null;
  const openLibrary = sources[1].status === "fulfilled" ? sources[1].value : null;
  const errors = sources.flatMap((result, index) => result.status === "rejected"
    ? [["Google Books", "Open Library", "起点中文网"][index]]
    : []);

  return Response.json({
    results: normalizeCoverResults(googleBooks, openLibrary, sources[2].status === "fulfilled" ? sources[2].value : [], query),
    errors,
  }, { headers: { "Cache-Control": "no-store" } });
}
