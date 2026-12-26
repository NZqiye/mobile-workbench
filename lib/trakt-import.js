function sourceName(provider) {
  return provider === "ducklog" ? "Ducklog" : "Trakt";
}

function tmdbIdFor(item, provider) {
  return item?.ids?.tmdb || (provider === "ducklog" ? item?.ids?.trakt : "") || "";
}

function episodeTmdbId(record, provider) {
  return record?.episode?.ids?.tmdb || (provider === "ducklog" ? record?.episode?.ids?.trakt : "") || "";
}

function seasonNumber(value) {
  return value === "" || value == null ? NaN : Number(value);
}

function mappedPosition(event) {
  const season = seasonNumber(event?.mappedSeason);
  const episode = seasonNumber(event?.mappedEpisode);
  return Number.isInteger(season) && season >= 0 && Number.isInteger(episode) && episode > 0 ? [season, episode] : null;
}

function mediaKeys(item, mediaType, provider = "trakt") {
  const tmdbId = tmdbIdFor(item, provider);
  return [tmdbId && `${mediaType}:${tmdbId}`, provider !== "ducklog" && item?.ids?.trakt && `trakt:${mediaType}:${item.ids.trakt}`].filter(Boolean);
}

function collectMedia({ history = [], ratings = {} }, provider = "trakt") {
  const entries = [];
  const byKey = new Map();
  function entryFor(record) {
    const item = record.movie || record.show;
    const mediaType = record.movie ? "movie" : "tv";
    const keys = mediaKeys(item, mediaType, provider);
    if (!keys.length) return null;
    let entry = keys.map(key => byKey.get(key)).find(value => value
      && !(tmdbIdFor(value.item, provider) && tmdbIdFor(item, provider)
        && String(tmdbIdFor(value.item, provider)) !== String(tmdbIdFor(item, provider)))
      && !(provider !== "ducklog" && value.item.ids.trakt && item.ids.trakt
        && String(value.item.ids.trakt) !== String(item.ids.trakt)));
    if (!entry) {
      entry = { item, mediaType, history: [], seasons: [], episodes: [] };
      entries.push(entry);
    } else entry.item = { ...entry.item, ...item, ids: { ...entry.item.ids, ...item.ids } };
    mediaKeys(entry.item, mediaType, provider).forEach(key => byKey.set(key, entry));
    return entry;
  }
  const seenHistory = new Set();
  for (const record of history) {
    if (record.id == null || seenHistory.has(String(record.id))) continue;
    const entry = entryFor(record);
    if (!entry) continue;
    seenHistory.add(String(record.id));
    entry.history.push(record);
  }
  for (const name of ["movies", "shows", "seasons", "episodes"]) {
    for (const record of ratings[name] || []) {
      const entry = entryFor(record);
      if (!entry) continue;
      if (name === "seasons" || name === "episodes") entry[name].push(record);
      else entry.rating = record;
    }
  }
  return entries;
}

const dateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

export function watchDate(value) {
  if (!Number.isFinite(Date.parse(value))) return { date: "", time: "" };
  const parts = Object.fromEntries(dateFormatter.formatToParts(new Date(value)).map(part => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}:${parts.second}` };
}

function ratingValue(record, sourceAccountId, now) {
  return {
    source: "Trakt", rating: record.rating, ratedAt: record.rated_at || "",
    sourceAccountId, sourceActive: true, sourceUpdatedAt: now, mappingUpdatedAt: now,
    ids: { ...(record.movie || record.show)?.ids },
    ...(record.season ? { season: record.season.number, ids: { ...record.season.ids } } : {}),
    ...(record.episode ? { season: record.episode.season, episode: record.episode.number, ids: { ...record.episode.ids } } : {}),
  };
}

function episodeIndex(showId, seasons) {
  const index = new Map();
  for (const [key, season] of Object.entries(seasons)) {
    if (!key.startsWith(`${showId}:`)) continue;
    for (const episode of season?.episodes || []) {
      if (!episode.id || !(seasonNumber(episode.seasonNumber) >= 0) || !(episode.episodeNumber > 0)) continue;
      const mapped = { season: Number(episode.seasonNumber), episode: Number(episode.episodeNumber), id: episode.id };
      const idKey = String(episode.id);
      const previous = index.get(idKey);
      index.set(idKey, index.has(idKey) && (previous === null || previous.season !== mapped.season || previous.episode !== mapped.episode) ? null : mapped);
      const numberKey = `number:${mapped.season}:${mapped.episode}`;
      index.set(numberKey, index.has(numberKey) ? null : mapped);
    }
  }
  return index;
}

function matchEpisode(index, record, provider) {
  const episodeId = episodeTmdbId(record, provider);
  const season = seasonNumber(record?.episode?.season);
  const episode = Number(record?.episode?.number);
  const byNumber = provider === "ducklog" && season >= 0 && episode > 0 ? index.get(`number:${season}:${episode}`) : null;
  const byId = episodeId ? index.get(String(episodeId)) : null;
  const mapped = (provider === "ducklog" ? byNumber || byId : byId) || null;
  return { mapped, episodeTmdbId: byNumber ? byNumber.id : episodeId };
}

function hasEpisodeLocator(record, provider) {
  return Boolean(episodeTmdbId(record, provider))
    || provider === "ducklog" && seasonNumber(record?.episode?.season) >= 0 && Number(record?.episode?.number) > 0;
}

export function convertTraktImport({ history = [], ratings = {}, metadata = {}, seasons = {}, sourceAccountId = "legacy", provider = "trakt" }, now = Date.now()) {
  const consultations = [];
  const watchCheckins = [];
  const summary = { titles: 0, sourceHistory: 0, remappedEvents: 0, unresolvedEvents: 0, ratings: 0 };
  const platform = sourceName(provider);
  for (const entry of collectMedia({ history, ratings }, provider)) {
    const { item, mediaType } = entry;
    const tmdbId = tmdbIdFor(item, provider);
    const details = metadata[`${mediaType}:${tmdbId}`] || {};
    const index = tmdbId ? episodeIndex(tmdbId, seasons) : new Map();
    const knownSeasons = (details.seasons || []).filter(season => Number(season.seasonNumber) > 0);
    const progress = {};
    const groups = new Map();
    for (const record of entry.history) {
      const matched = record.episode && mediaType !== "movie" ? matchEpisode(index, record, provider) : { mapped: null, episodeTmdbId: "" };
      const mapped = matched.mapped;
      const recordEpisodeTmdbId = matched.episodeTmdbId;
      const group = mediaType === "movie" ? "movie" : mapped ? String(mapped.season) : "unmapped";
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push({
        id: String(record.id), watchedAt: record.watched_at,
        sourceAccountId: String(sourceAccountId), sourceActive: true, sourceUpdatedAt: now, mappingUpdatedAt: now,
        ...(record.action ? { action: record.action } : {}),
        ...(record.episode ? {
          episodeTmdbId: recordEpisodeTmdbId, episodeTraktId: provider === "ducklog" ? "" : record.episode.ids?.trakt || "",
          season: record.episode.season, episode: record.episode.number,
          ...(mapped ? { mappedSeason: mapped.season, mappedEpisode: mapped.episode } : {}),
        } : {}),
      });
      summary.sourceHistory++;
      if (mapped) {
        const key = String(mapped.season);
        progress[key] = [...new Set([...(progress[key] || []), mapped.episode])].sort((a, b) => a - b);
        if (mapped.season !== record.episode.season || mapped.episode !== record.episode.number) summary.remappedEvents++;
      } else if (mediaType !== "movie") summary.unresolvedEvents++;
    }
    const seasonRatings = {};
    const traktSeasonRatings = {};
    for (const record of entry.seasons) {
      const raw = ratingValue(record, String(sourceAccountId), now);
      traktSeasonRatings[String(record.season.ids?.trakt || record.season.number)] = raw;
      const seasonId = record.season.ids?.tmdb;
      const matched = seasonId && knownSeasons.find(season => String(season.id || season.tmdbId || seasons[`${tmdbId}:${season.seasonNumber}`]?.id || "") === String(seasonId));
      if (matched) {
        seasonRatings[String(matched.seasonNumber)] = String(record.rating);
        raw.mappedSeason = Number(matched.seasonNumber);
      }
    }
    const traktEpisodeRatings = {};
    for (const record of entry.episodes) {
      const episode = record.episode;
      const key = episode.ids?.tmdb ? String(episode.ids.tmdb) : `trakt:${episode.ids?.trakt || `${episode.season}:${episode.number}`}`;
      const mapped = episode.ids?.tmdb ? index.get(String(episode.ids.tmdb)) : null;
      traktEpisodeRatings[key] = { ...ratingValue(record, String(sourceAccountId), now), ...(mapped ? { mappedSeason: mapped.season, mappedEpisode: mapped.episode } : {}) };
    }
    const seasonEpisodeCounts = Object.fromEntries(knownSeasons.map(season => [String(season.seasonNumber), Number(season.episodeCount) || 0]));
    const seasonEpisodeNumbers = Object.fromEntries(knownSeasons.map(season => [String(season.seasonNumber), [...new Set((seasons[`${tmdbId}:${season.seasonNumber}`]?.episodes || []).map(episode => Number(episode.episodeNumber)))].sort((a, b) => a - b)]).filter(([, numbers]) => numbers.length));
    const complete = knownSeasons.length > 0 && knownSeasons.every(season => {
      const key = String(season.seasonNumber);
      const expected = seasonEpisodeNumbers[key];
      return expected?.length === Number(season.episodeCount) && expected.length > 0 && expected.every(number => progress[key]?.includes(number));
    });
    const latest = [...entry.history].sort((a, b) => String(b.watched_at).localeCompare(String(a.watched_at)))[0];
    const tags = details.tags || [];
    const type = mediaType === "movie" ? "电影" : tags.some(tag => /动画/.test(tag)) ? "动漫" : tags.some(tag => /真人秀|脱口秀/.test(tag)) ? "综艺" : "电视剧";
    const title = item.title || details.title || "未命名作品";
    const titleZh = /[\u3400-\u9fff]/.test(details.title || "") ? details.title : "";
    const id = tmdbId ? `trakt-${mediaType}-${tmdbId}` : `trakt-${mediaType}-trakt-${item.ids.trakt}`;
    const currentSeason = Object.keys(progress).sort((a, b) => Number(b) - Number(a))[0] || details.season || "1";
    const sourceFields = provider === "ducklog" ? {
      watchSourceAccountId: String(sourceAccountId), watchSourceUpdatedAt: now,
    } : {
      traktSourceAccountId: String(sourceAccountId), sourceAccountUpdatedAt: now,
      traktRatedAt: entry.rating?.rated_at || "", traktRating: entry.rating ? ratingValue(entry.rating, String(sourceAccountId), now) : null,
      traktRatingApplied: entry.rating ? String(entry.rating.rating) : "", traktSeasonRatingsApplied: { ...seasonRatings },
      traktSeasonRatings, traktEpisodeRatings,
    };
    const consultation = {
      id, tmdbId, tmdbMediaType: mediaType, traktId: provider === "ducklog" ? "" : item.ids.trakt || "",
      title, titleZh, originalTitle: title, year: String(item.year || details.year || ""), type,
      status: latest ? mediaType === "movie" || complete ? "看过的剧" : "正在看" : "想看的剧",
      rating: entry.rating ? String(entry.rating.rating) : "", watchedDate: latest ? watchDate(latest.watched_at).date : "",
      posterUrl: details.posterUrl || "", backdropUrl: details.backdropUrl || "", tmdbRating: details.tmdbRating || "", summary: details.review || "",
      platform, source: platform, tags, seasonProgress: progress, traktSeasonProgress: Object.fromEntries(Object.entries(progress).map(([season, episodes]) => [season, [...episodes]])), seasonRatings, seasonEpisodeCounts, seasonEpisodeNumbers,
      seasons: knownSeasons.map(({ id: seasonId, tmdbId: seasonTmdbId, seasonNumber, name, episodeCount, posterUrl }) => ({ ...(seasonId ? { id: seasonId } : {}), ...(seasonTmdbId ? { tmdbId: seasonTmdbId } : {}), seasonNumber, name, episodeCount, posterUrl })),
      season: details.season || "1", currentSeason, currentEpisode: String(Math.max(0, ...(progress[currentSeason] || []))), totalEpisodes: details.totalEpisodes || "",
      nextAirDate: latest && !complete && mediaType !== "movie" ? details.nextAirDate || "" : "",
      episodeSchedule: latest && !complete && mediaType !== "movie" ? details.episodeSchedule || [] : [],
      ...sourceFields, updatedAt: now,
    };
    consultations.push(consultation);
    summary.ratings += Number(!!entry.rating) + entry.seasons.length + entry.episodes.length;
    for (const [season, events] of groups) {
      events.sort((a, b) => String(a.watchedAt).localeCompare(String(b.watchedAt)));
      watchCheckins.push({
        id: `${id}-${season}`, consultationId: id, tmdbId, tmdbMediaType: mediaType, title: titleZh || title, type,
        mode: mediaType === "movie" ? "movie" : season === "unmapped" ? "trakt-unmapped" : "season",
        season: mediaType === "movie" || season === "unmapped" ? "" : season,
        episodes: progress[season] || [], episodeCount: seasonEpisodeCounts[season] || 0, episodeNumbers: seasonEpisodeNumbers[season] || [],
        rating: mediaType === "movie" ? consultation.rating : seasonRatings[season] || "", seasonRating: mediaType === "movie" ? "" : seasonRatings[season] || "",
        ...watchDate(events.at(-1).watchedAt), source: platform, traktHistory: events, updatedAt: now,
      });
    }
  }
  summary.titles = consultations.length;
  return { version: 1, source: provider === "ducklog" ? "ducklog" : "trakt", exportedAt: new Date(now).toISOString(), consultations, watchCheckins, importSummary: summary };
}

async function mapConcurrent(items, concurrency, action) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(items.length, concurrency) }, async () => {
    while (next < items.length) await action(items[next++]);
  }));
}

export async function buildTraktImportPage({ history = [], ratings = {}, resolveDetails, resolveSeason, cache = new Map(), concurrency = 3, timeoutMs = 12000, sourceAccountId = "legacy", provider = "trakt" }, now = Date.now()) {
  const entries = collectMedia({ history, ratings }, provider);
  const metadata = {};
  const seasons = {};
  const lookupFailures = new Set();
  const incompleteLookups = new Set();
  const limit = Math.max(1, Math.min(5, Math.floor(Number(concurrency) || 3)));
  async function resolve(key, resolver, params) {
    if (!resolver) { incompleteLookups.add(key); return null; }
    if (!cache.has(key)) {
      const controller = new AbortController();
      let timer;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => { controller.abort(); reject(new Error("TMDB request timed out")); }, timeoutMs);
      });
      const pending = Promise.race([Promise.resolve().then(() => resolver({ ...params, signal: controller.signal })), timeout])
        .then(value => ({ value, complete: Boolean(value), failed: false }))
        .catch(() => { cache.delete(key); return { value: null, complete: false, failed: true }; })
        .finally(() => clearTimeout(timer));
      cache.set(key, pending);
    }
    const result = await cache.get(key);
    if (result?.failed) lookupFailures.add(key);
    else if (!result?.complete) incompleteLookups.add(key);
    return result?.value ?? null;
  }
  await mapConcurrent(entries.filter(entry => tmdbIdFor(entry.item, provider)), limit, async entry => {
    const tmdbId = tmdbIdFor(entry.item, provider);
    const details = await resolve(`trakt-details:${entry.mediaType}/${tmdbId}`, resolveDetails, { tmdbId, mediaType: entry.mediaType });
    if (details) metadata[`${entry.mediaType}:${tmdbId}`] = details;
  });
  const requests = new Map();
  for (const entry of entries) {
    const tmdbId = tmdbIdFor(entry.item, provider);
    if (!tmdbId || entry.mediaType !== "tv" || !(entry.history.length || entry.seasons.length || entry.episodes.length)) continue;
    const numbers = new Set([
      ...entry.history.map(record => seasonNumber(record.episode?.season)),
      ...entry.seasons.map(record => seasonNumber(record.season?.number)),
      ...entry.episodes.map(record => seasonNumber(record.episode?.season)),
    ]);
    for (const number of numbers) if (Number.isInteger(number) && number >= 0) requests.set(`${tmdbId}:${number}`, { tmdbId, seasonNumber: number });
  }
  await mapConcurrent([...requests], limit, async ([key, params]) => {
    const season = await resolve(`trakt-season:${params.tmdbId}/${params.seasonNumber}`, resolveSeason, params);
    if (season) seasons[key] = season;
  });
  const remaining = new Map();
  for (const entry of entries) {
    const tmdbId = tmdbIdFor(entry.item, provider);
    if (!tmdbId || entry.mediaType !== "tv") continue;
    const index = episodeIndex(tmdbId, seasons);
    const missing = [...entry.history, ...entry.episodes].some(record => hasEpisodeLocator(record, provider) && !matchEpisode(index, record, provider).mapped);
    if (!missing) continue;
    for (const season of metadata[`tv:${tmdbId}`]?.seasons || []) {
      const number = seasonNumber(season.seasonNumber);
      const key = `${tmdbId}:${number}`;
      if (Number.isInteger(number) && number >= 0 && !requests.has(key)) remaining.set(key, { tmdbId, seasonNumber: number });
    }
  }
  await mapConcurrent([...remaining], limit, async ([key, params]) => {
    const season = await resolve(`trakt-season:${params.tmdbId}/${params.seasonNumber}`, resolveSeason, params);
    if (season) seasons[key] = season;
  });
  const converted = convertTraktImport({ history, ratings, metadata, seasons, sourceAccountId, provider }, now);
  const unresolvedByShow = new Map();
  for (const record of converted.watchCheckins || []) {
    for (const event of record.traktHistory || []) {
      if (!event.episodeTmdbId || mappedPosition(event)) continue;
      const tmdbId = String(record.tmdbId || "");
      if (!tmdbId) continue;
      unresolvedByShow.set(tmdbId, (unresolvedByShow.get(tmdbId) || 0) + 1);
    }
  }
  const incompleteLookupForShow = tmdbId => [...lookupFailures, ...incompleteLookups]
    .some(key => key === `trakt-details:tv/${tmdbId}` || key.startsWith(`trakt-season:${tmdbId}/`));
  const episodeIdNotFound = [...unresolvedByShow]
    .filter(([tmdbId]) => !incompleteLookupForShow(tmdbId))
    .reduce((total, [, count]) => total + count, 0);
  return { ...converted, tmdbLookupFailures: lookupFailures.size, tmdbLookupFailureKeys: [...lookupFailures], episodeIdNotFound };
}
