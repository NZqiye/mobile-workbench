import { fetchTmdb, imageBase, mapTmdbResult, tmdbToken } from "./tmdb.js";
import { buildTraktImportPage } from "./trakt-import.js";

const positiveId = value => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;
const mappedSeason = value => value === "" || value == null ? null
  : Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : null;
const isMappedEvent = event => mappedSeason(event?.mappedSeason) !== null && positiveId(event?.mappedEpisode) !== null;
const eventKey = event => `${event?.sourceAccountId || "legacy"}:${event?.id}`;
const canRetry = event => event?.id != null && positiveId(event.episodeTmdbId)
  && !isMappedEvent(event);

async function defaultDetails({ tmdbId, mediaType, signal }) {
  if (!tmdbToken) throw new Error("TMDB is not configured");
  const url = new URL(`https://api.themoviedb.org/3/${mediaType}/${tmdbId}`);
  url.searchParams.set("language", "zh-CN");
  url.searchParams.set("append_to_response", "translations");
  const response = await fetchTmdb(url, { signal });
  if (!response.ok) throw new Error("TMDB details unavailable");
  const data = await response.json();
  const translation = (data.translations?.translations || []).find(entry => ["CN", "TW", "HK"].includes(entry.iso_3166_1))?.data || {};
  return { ...mapTmdbResult({ ...data, media_type: mediaType }),
    title: translation.name || translation.title || data.name || data.title || "",
    review: translation.overview || data.overview || "",
    tags: (data.genres || []).map(genre => genre.name).filter(Boolean),
    seasons: (data.seasons || []).filter(season => Number.isInteger(season.season_number) && season.season_number >= 0).map(season => ({ id: season.id,
      seasonNumber: season.season_number, name: season.name || "", episodeCount: season.episode_count || 0,
      posterUrl: season.poster_path ? `${imageBase}${season.poster_path}` : "" })) };
}

async function defaultSeason({ tmdbId, seasonNumber, signal }) {
  if (!tmdbToken) throw new Error("TMDB is not configured");
  const number = Number(seasonNumber);
  if (!Number.isInteger(number) || number < 0) throw new Error("TMDB season unavailable");
  const url = new URL(`https://api.themoviedb.org/3/tv/${tmdbId}/season/${number}`);
  url.searchParams.set("language", "zh-CN");
  const response = await fetchTmdb(url, { signal });
  if (!response.ok) throw new Error("TMDB season unavailable");
  const data = await response.json();
  return { id: data.id, seasonNumber: number, episodeCount: data.episode_count || data.episodes?.length || 0,
    episodes: (data.episodes || []).map(episode => ({ id: episode.id, seasonNumber: episode.season_number,
      episodeNumber: episode.episode_number, name: episode.name || "", airDate: episode.air_date || "" })) };
}

function collectRetryHistory(consultations, watchCheckins, provider = "trakt") {
  const titles = new Map((Array.isArray(consultations) ? consultations : []).map(item => [String(item.id), item]));
  const historyByAccount = new Map();
  const eligibleKeys = new Set();
  for (const record of Array.isArray(watchCheckins) ? watchCheckins : []) {
    if (record?.mode !== "trakt-unmapped") continue;
    const title = titles.get(String(record.consultationId));
    const tmdbId = positiveId(record.tmdbId || title?.tmdbId);
    if (!tmdbId || (record.tmdbMediaType || title?.tmdbMediaType) !== "tv") continue;
    for (const event of Array.isArray(record.traktHistory) ? record.traktHistory : []) {
      if (event?.id == null || isMappedEvent(event)) continue;
      const owner = String(event.sourceAccountId || "legacy");
      const key = `${owner}:${event.id}`;
      if (eligibleKeys.has(key)) continue;
      eligibleKeys.add(key);
      const episodeId = positiveId(event.episodeTmdbId);
      const season = Number(event.season) || 0;
      const episodeNumber = Number(event.episode) || 0;
      if (!episodeId && !(provider === "ducklog" && season > 0 && episodeNumber > 0)) continue;
      if (!historyByAccount.has(owner)) historyByAccount.set(owner, []);
      historyByAccount.get(owner).push({
        id: event.id, watched_at: event.watchedAt, action: event.action,
        show: { title: record.title || title?.title || "", ids: { tmdb: tmdbId,
          ...(positiveId(record.traktId || title?.traktId) ? { trakt: Number(record.traktId || title.traktId) } : {}) } },
        episode: { season, number: episodeNumber,
          ids: { ...(episodeId ? { tmdb: episodeId } : {}), ...(positiveId(event.episodeTraktId) ? { trakt: Number(event.episodeTraktId) } : {}) } },
      });
    }
  }
  return { titles, historyByAccount, eligibleCount: eligibleKeys.size };
}

function detectProvider(consultations, watchCheckins) {
  if (consultations.some(item => item?.source === "Ducklog")) return "ducklog";
  return watchCheckins.some(record => (record?.traktHistory || []).some(event => String(event?.sourceAccountId || "").startsWith("ducklog:")))
    ? "ducklog" : "trakt";
}

export async function buildTraktRemapPayload({ consultations = [], watchCheckins = [], resolveDetails = defaultDetails,
  resolveSeason = defaultSeason, cache, concurrency = 3, timeoutMs = 8000, provider } = {}, now = Date.now()) {
  const watchProvider = (provider || detectProvider(consultations, watchCheckins)) === "ducklog" ? "ducklog" : "trakt";
  const { titles, historyByAccount, eligibleCount } = collectRetryHistory(consultations, watchCheckins, watchProvider);
  const requestCache = cache ?? new Map();
  const mappings = new Map();
  const lookupFailureKeys = new Set();
  let episodeIdNotFound = 0;
  for (const [sourceAccountId, history] of historyByAccount) {
    const converted = await buildTraktImportPage({ history, resolveDetails, resolveSeason, cache: requestCache, concurrency, timeoutMs, sourceAccountId, provider: watchProvider }, now);
    for (const key of converted.tmdbLookupFailureKeys || []) lookupFailureKeys.add(key);
    episodeIdNotFound += converted.episodeIdNotFound || 0;
    for (const record of converted.watchCheckins || []) for (const event of record.traktHistory || []) {
      if (isMappedEvent(event)) mappings.set(eventKey(event), event);
    }
  }
  const mappedEvents = new Set();
  const watch = [];
  const relevantConsultations = new Map();
  for (const record of Array.isArray(watchCheckins) ? watchCheckins : []) {
    const sourceEvents = Array.isArray(record?.traktHistory) ? record.traktHistory : [];
    if (!sourceEvents.some(event => mappings.has(eventKey(event)))) continue;
    const traktHistory = sourceEvents.map(event => {
      const owner = String(event.sourceAccountId || "legacy");
      const match = mappings.get(`${owner}:${event.id}`);
      if (!match) return { ...event };
      mappedEvents.add(`${owner}:${event.id}`);
      return { ...event, episodeTmdbId: match.episodeTmdbId || event.episodeTmdbId,
        mappedSeason: match.mappedSeason, mappedEpisode: match.mappedEpisode, mappingUpdatedAt: now };
    });
    watch.push({ ...record, traktHistory });
    const title = titles.get(String(record.consultationId));
    if (title) relevantConsultations.set(String(title.id), title);
  }
  const mapped = mappedEvents.size;
  const summary = { mapped, unmapped: Math.max(0, eligibleCount - mapped), tmdbLookupFailures: lookupFailureKeys.size, episodeIdNotFound };
  const accountId = [...historyByAccount.keys()][0] || "legacy";
  return {
    payload: {
      version: 1, source: watchProvider,
      consultations: [...relevantConsultations.values()],
      watchCheckins: watch,
      sourceSnapshot: { version: 1, provider: watchProvider, supportsRatings: watchProvider !== "ducklog",
        accountId, complete: false, stable: false, partial: true, reason: "metadata_remap" },
    },
    summary,
  };
}

