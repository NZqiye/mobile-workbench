const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function recommendationsRoute() {
  const source = fs.readFileSync(path.join(__dirname, "../app/api/tmdb/recommendations/route.js"), "utf8")
    .replace(/^import .*;\r?\n/gm, "")
    .replace("export async function GET", "async function GET");
  const calls = [];
  const context = vm.createContext({
    URL,
    Response,
    AbortSignal,
    tmdbToken: "test",
    mapTmdbResult: item => ({ tmdbId: item.id, title: item.name, tmdbMediaType: "tv" }),
    fetchTmdb: async url => {
      const requestUrl = new URL(url);
      calls.push(requestUrl);
      const page = Number(requestUrl.searchParams.get("page"));
      const isPersonalPool = requestUrl.pathname === "/3/discover/tv" && !requestUrl.searchParams.has("with_genres");
      const itemId = isPersonalPool ? page * 100 : page * 1000;
      return {
        ok: true,
        text: async () => JSON.stringify({ results: Array.from({ length: 20 }, (_, index) => ({
          id: itemId + index,
          name: `Show ${itemId + index}`,
          media_type: "tv",
          origin_country: ["US"],
          original_language: "en",
          genre_ids: [18],
          vote_average: 8,
        })) }),
      };
    },
  });
  vm.runInContext(`${source}\nGET;`, context);
  return { get: () => context.GET(), calls };
}

test("TV for-you recommendations include a deeper pool beyond the first popular pages", async () => {
  const route = recommendationsRoute();
  const response = await route.get();
  const payload = await response.json();
  const personalPages = route.calls
    .filter(url => url.pathname === "/3/discover/tv" && !url.searchParams.has("with_genres"))
    .map(url => Number(url.searchParams.get("page")))
    .sort((a, b) => a - b);
  const personalSection = payload.sections.find(section => section.id === "tvPersonal");

  assert.deepEqual(personalPages, [4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.equal(personalSection.items.length, 180);
});
