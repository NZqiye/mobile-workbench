function mediaType(item) {
  return item.tmdbMediaType || (item.type === "电影" || item.mode === "movie" ? "movie" : "tv");
}

const isWatchSource = value => value === "Trakt" || value === "Ducklog";

function mediaKeys(item) {
  const type = mediaType(item);
  return [item.tmdbId && `${type}:${item.tmdbId}`, item.traktId && `trakt:${type}:${item.traktId}`].filter(Boolean);
}

function compatibleMedia(left, right) {
  return mediaType(left) === mediaType(right)
    && !(left.tmdbId && right.tmdbId && String(left.tmdbId) !== String(right.tmdbId))
    && !(left.traktId && right.traktId && String(left.traktId) !== String(right.traktId));
}

function relatedRecords(item, records) {
  return records.filter(record => compatibleMedia(item, record) && (record.consultationId === item.id || mediaKeys(item).some(key => mediaKeys(record).includes(key))));
}

function mergeProgress(existing = {}, incoming = {}) {
  const result = { ...existing };
  for (const [season, episodes] of Object.entries(incoming)) result[season] = [...new Set([...(result[season] || []), ...episodes].map(Number))].sort((a, b) => a - b);
  return result;
}

const account = value => String(value?.sourceAccountId || "legacy");
const eventKey = value => `${account(value)}:${value.id}`;
const activeEvent = value => value.sourceActive !== false && !value.excluded;
const clock = value => Number.isFinite(Number(value)) ? Number(value) : Date.parse(value) || 0;
const isSourceRating = value => !!(value.source || value.ratedAt || value.sourceAccountId);
const ratedClock = value => Date.parse(value?.ratedAt || "") || 0;

function mergeRating(left, right) {
  if (!left) return right ? { ...right } : null;
  if (!right) return { ...left };
  if (!left.source && !left.ratedAt && !left.sourceAccountId) return { ...left };
  const newer = ratedClock(right) > ratedClock(left) || ratedClock(right) === ratedClock(left) && clock(right.sourceUpdatedAt) > clock(left.sourceUpdatedAt) ? right : left;
  const state = clock(right.sourceUpdatedAt) > clock(left.sourceUpdatedAt) ? right : left;
  const mapping = right.mappedSeason > 0 && (!(left.mappedSeason > 0) || clock(right.mappingUpdatedAt) > clock(left.mappingUpdatedAt)) ? right : left;
  const result = { ...newer, sourceActive: state.sourceActive !== false, sourceUpdatedAt: clock(state.sourceUpdatedAt) };
  delete result.mappedSeason;
  delete result.mappedEpisode;
  if (mapping.mappedSeason > 0) result.mappedSeason = mapping.mappedSeason;
  if (mapping.mappedEpisode > 0) result.mappedEpisode = mapping.mappedEpisode;
  if (mapping.mappingUpdatedAt !== undefined) result.mappingUpdatedAt = clock(mapping.mappingUpdatedAt);
  return result;
}

function mergeRatingMap(left = {}, right = {}) {
  const result = { ...left };
  for (const [key, rating] of Object.entries(right)) result[key] = result[key] && !result[key].source && !result[key].ratedAt && !result[key].sourceAccountId ? { ...result[key] } : mergeRating(result[key], rating);
  return result;
}

function mergeTimed(left, right) {
  return left && (!right || clock(left.updatedAt) >= clock(right.updatedAt)) ? { ...left } : right ? { ...right } : undefined;
}

function mergeTimedMap(left = {}, right = {}) {
  return Object.fromEntries([...new Set([...Object.keys(left), ...Object.keys(right)])].map(key => [key, mergeTimed(left[key], right[key])]));
}

export function traktSourceRating(item, season) {
  const rating = season === undefined ? item.traktRating : Object.values(item.traktSeasonRatings || {})
    .filter(value => String(value.mappedSeason) === String(season) && value.sourceActive !== false)
    .sort((a, b) => ratedClock(b) - ratedClock(a))[0];
  return rating && rating.sourceActive !== false ? String(rating.rating ?? "") : "";
}

function legacyOverride(item, season) {
  const value = season === undefined ? item.rating : item.seasonRatings?.[season];
  const applied = season === undefined ? item.traktRatingApplied : item.traktSeasonRatingsApplied?.[season];
  if (value === undefined || String(value).trim() === "") return null;
  if (applied !== undefined && String(applied) === String(value)) return null;
  return { mode: "manual", value: String(value), updatedAt: clock(item.updatedAt), legacy: true };
}

function ratingAccounts(item) {
  const result = {};
  function add(owner, value = {}) {
    const previous = result[owner] || {};
    result[owner] = {
      rating: mergeRating(previous.rating, value.rating),
      seasons: mergeRatingMap(previous.seasons, value.seasons),
      episodes: mergeRatingMap(previous.episodes, value.episodes),
    };
  }
  for (const [owner, value] of Object.entries(item.traktRatingsByAccount || {})) add(owner, value);
  if (item.traktRating) add(account(item.traktRating), { rating: item.traktRating });
  for (const [key, value] of Object.entries(item.traktSeasonRatings || {})) add(account(value), { seasons: { [key]: value } });
  for (const [key, value] of Object.entries(item.traktEpisodeRatings || {})) if (isSourceRating(value)) add(account(value), { episodes: { [key]: value } });
  return result;
}

export function mergeWatchSourceFields(base, incoming = {}) {
  const traktRatingsByAccount = ratingAccounts(base);
  for (const [owner, value] of Object.entries(ratingAccounts(incoming))) {
    const previous = traktRatingsByAccount[owner] || {};
    traktRatingsByAccount[owner] = { rating: mergeRating(previous.rating, value.rating), seasons: mergeRatingMap(previous.seasons, value.seasons), episodes: mergeRatingMap(previous.episodes, value.episodes) };
  }
  const source = clock(incoming.sourceAccountUpdatedAt) > clock(base.sourceAccountUpdatedAt) || !base.traktSourceAccountId ? incoming : base;
  const traktSourceAccountId = String(source.traktSourceAccountId || base.traktSourceAccountId || Object.keys(traktRatingsByAccount).find(value => value !== "legacy") || "legacy");
  const selected = traktRatingsByAccount[traktSourceAccountId] || {};
  const personalEpisodeRatings = Object.fromEntries(Object.entries({ ...incoming.traktEpisodeRatings, ...base.traktEpisodeRatings }).filter(([, value]) => !isSourceRating(value)));
  const ratingOverride = mergeTimed(base.ratingOverride || legacyOverride(base), incoming.ratingOverride || legacyOverride(incoming));
  const leftSeasons = { ...base.seasonRatingOverrides };
  const rightSeasons = { ...incoming.seasonRatingOverrides };
  for (const season of Object.keys(base.seasonRatings || {})) if (!leftSeasons[season]) {
    const override = legacyOverride(base, season);
    if (override) leftSeasons[season] = override;
  }
  for (const season of Object.keys(incoming.seasonRatings || {})) if (!rightSeasons[season]) {
    const override = legacyOverride(incoming, season);
    if (override) rightSeasons[season] = override;
  }
  const result = {
    ...base,
    traktSourceAccountId, sourceAccountUpdatedAt: Math.max(clock(base.sourceAccountUpdatedAt), clock(incoming.sourceAccountUpdatedAt)), traktRatingsByAccount,
    traktRating: selected.rating || null,
    traktSeasonRatings: selected.seasons || {},
    traktEpisodeRatings: { ...selected.episodes, ...personalEpisodeRatings },
    ratingOverride,
    seasonRatingOverrides: mergeTimedMap(leftSeasons, rightSeasons),
    manualSeasonProgress: mergeTimedMap(base.manualSeasonProgress, incoming.manualSeasonProgress),
    manualWatched: mergeTimed(base.manualWatched, incoming.manualWatched),
    watchVisibility: mergeTimed(base.watchVisibility, incoming.watchVisibility),
  };
  const watchSourceAccountId = incoming.watchSourceAccountId || base.watchSourceAccountId;
  if (watchSourceAccountId) {
    result.watchSourceAccountId = String(watchSourceAccountId);
    result.watchSourceUpdatedAt = Math.max(clock(base.watchSourceUpdatedAt), clock(incoming.watchSourceUpdatedAt));
  }
  result.rating = ratingOverride?.mode === "manual" ? String(ratingOverride.value ?? "") : traktSourceRating(result);
  result.traktRatingApplied = ratingOverride?.mode === "manual" ? String(base.traktRatingApplied || "") : result.rating;
  result.traktRatedAt = result.traktRating?.ratedAt || "";
  result.seasonRatings = {};
  result.traktSeasonRatingsApplied = {};
  const seasons = new Set([...Object.keys(base.seasonRatings || {}), ...Object.keys(incoming.seasonRatings || {}), ...Object.keys(result.seasonRatingOverrides), ...Object.values(result.traktSeasonRatings).map(value => value.mappedSeason).filter(Boolean).map(String)]);
  for (const season of seasons) {
    const override = result.seasonRatingOverrides[season];
    result.seasonRatings[season] = override?.mode === "manual" ? String(override.value ?? "") : traktSourceRating(result, season);
    if (override?.mode !== "manual") result.traktSeasonRatingsApplied[season] = result.seasonRatings[season];
  }
  return result;
}

function mappedEpisode(event, record) {
  if (record.mode === "movie" || record.type === "电影") return null;
  const season = event.mappedSeason === "" || event.mappedSeason == null ? NaN : Number(event.mappedSeason);
  if (Number.isInteger(season) && season >= 0 && event.mappedEpisode > 0) return [String(season), Number(event.mappedEpisode)];
  if (record.mode === "season" && record.season !== "" && record.season != null && (event.mappedEpisode || event.episode) > 0) return [String(record.season), Number(event.mappedEpisode || event.episode)];
  return null;
}

function recordIdentity(record) {
  const identity = record.consultationId ? `id:${record.consultationId}` : record.tmdbId ? `tmdb:${record.tmdbId}` : record.traktId ? `trakt:${record.traktId}` : `record:${record.id}`;
  return `${mediaType(record)}:${identity}`;
}

function groupKey(record) {
  const identity = recordIdentity(record);
  return record.mode === "season" ? `${identity}:season:${record.season}` : `${identity}:${record.mode || "legacy"}:${record.episode || ""}:${record.date || ""}`;
}

function mergeEvent(previous, candidate) {
  if (!previous) return candidate;
  const source = clock(candidate.event.sourceUpdatedAt) > clock(previous.event.sourceUpdatedAt) || clock(candidate.event.sourceUpdatedAt) === clock(previous.event.sourceUpdatedAt) && candidate.event.sourceActive === false ? candidate : previous;
  const oldMapped = mappedEpisode(previous.event, previous.record);
  const nextMapped = mappedEpisode(candidate.event, candidate.record);
  const mapping = nextMapped && (!oldMapped || clock(candidate.event.mappingUpdatedAt) > clock(previous.event.mappingUpdatedAt)) || !oldMapped && clock(candidate.event.mappingUpdatedAt) > clock(previous.event.mappingUpdatedAt) ? candidate : previous;
  const exclusion = clock(candidate.event.excludedAt) > clock(previous.event.excludedAt) || clock(candidate.event.excludedAt) === clock(previous.event.excludedAt) && candidate.event.excluded ? candidate.event : previous.event;
  const event = { ...source.event, sourceAccountId: account(source.event) };
  delete event.mappedSeason;
  delete event.mappedEpisode;
  const mapped = mappedEpisode(mapping.event, mapping.record);
  if (mapped) { event.mappedSeason = Number(mapped[0]); event.mappedEpisode = mapped[1]; }
  if (mapped && mapping.event.episodeTmdbId) event.episodeTmdbId = mapping.event.episodeTmdbId;
  event.mappingUpdatedAt = clock(mapping.event.mappingUpdatedAt);
  if (exclusion.excludedAt !== undefined) { event.excluded = !!exclusion.excluded; event.excludedAt = clock(exclusion.excludedAt); }
  return { event, record: mapping.record };
}

export function mergeTraktWatchHistory(records, sourceRecords = []) {
  const retained = new Set(records.map(record => record.id));
  const candidates = [...records, ...sourceRecords.filter(record => retained.has(record.id))];
  const accounts = new Map();
  for (const record of candidates) for (const event of record.traktHistory || []) if (account(event) !== "legacy") {
    if (!accounts.has(String(event.id))) accounts.set(String(event.id), new Set());
    accounts.get(String(event.id)).add(account(event));
  }
  const events = new Map();
  const groups = new Map();
  const sourceGroups = new Set(candidates.filter(record => record.traktHistory?.length || isWatchSource(record.source) || record.mode === "trakt-unmapped").map(groupKey));
  let manualIndex = 0;
  for (const record of records) {
    const identity = groupKey(record);
    const key = sourceGroups.has(identity) ? identity : `manual:${manualIndex++}`;
    const sourceEpisodes = new Set((record.traktHistory || []).map(event => mappedEpisode(event, record)).filter(Boolean).filter(([season]) => season === String(record.season)).map(([, episode]) => episode));
    const manualEpisodes = record.manualEpisodes || (record.episodes || []).filter(episode => !sourceEpisodes.has(Number(episode)));
    if (!groups.has(key)) groups.set(key, { record: { ...record }, manualEpisodes: new Set(manualEpisodes), history: [] });
    else {
      const group = groups.get(key);
      manualEpisodes.forEach(episode => group.manualEpisodes.add(episode));
      for (const name of ["tmdbId", "traktId", "episodeNumbers"]) if (!group.record[name] || Array.isArray(group.record[name]) && !group.record[name].length) group.record[name] = record[name];
      group.record.episodeCount = Math.max(Number(group.record.episodeCount) || 0, Number(record.episodeCount) || 0);
      if (`${record.date || ""} ${record.time || ""}` > `${group.record.date || ""} ${group.record.time || ""}`) { group.record.date = record.date; group.record.time = record.time; }
    }
  }
  for (const record of candidates) for (const raw of record.traktHistory || []) {
    const owners = accounts.get(String(raw.id));
    const sourceAccountId = account(raw) === "legacy" && owners?.size === 1 ? [...owners][0] : account(raw);
    const event = { ...raw, sourceAccountId, sourceUpdatedAt: clock(raw.sourceUpdatedAt || record.updatedAt), mappingUpdatedAt: clock(raw.mappingUpdatedAt || record.updatedAt) };
    const key = eventKey(event);
    events.set(key, mergeEvent(events.get(key), { event, record }));
  }
  for (const { event, record } of events.values()) {
    const mapped = mappedEpisode(event, record);
    const target = { ...record, mode: mediaType(record) === "movie" ? "movie" : mapped ? "season" : "trakt-unmapped", season: mapped ? mapped[0] : "" };
    const key = groupKey(target);
    if (!groups.has(key)) {
      target.id = `${record.consultationId || record.id}-trakt-${mediaType(record) === "movie" ? "movie" : mapped?.[0] || "unmapped"}`;
      groups.set(key, { record: target, manualEpisodes: new Set(), history: [] });
    }
    const group = groups.get(key);
    group.history.push(event);
  }
  return [...groups.values()].flatMap(({ record, manualEpisodes, history }) => {
    const hasManualContent = manualEpisodes.size > 0 || Boolean(record.note) || mediaType(record) === "movie" && record.manualWatched === true;
    if (!history.length) {
      if ((isWatchSource(record.source) || record.mode === "trakt-unmapped") && !hasManualContent) return [];
      if (record.traktHistory?.length && !hasManualContent) return [];
      if (!record.traktHistory?.length) return [record];
    }
    const valid = history.filter(activeEvent);
    const episodes = [...new Set([...manualEpisodes, ...valid.map(event => mappedEpisode(event, record)).filter(Boolean).filter(([season]) => season === String(record.season)).map(([, episode]) => episode)])].sort((a, b) => a - b);
    return [{ ...record, traktHistory: history, manualEpisodes: [...manualEpisodes].sort((a, b) => a - b), episodes, traktHidden: !valid.length && !hasManualContent }];
  });
}

function sourceProgress(records, activeOnly) {
  const result = {};
  for (const record of records) for (const event of record.traktHistory || []) {
    if (activeOnly && !activeEvent(event)) continue;
    const mapped = mappedEpisode(event, record);
    if (mapped) result[mapped[0]] = [...new Set([...(result[mapped[0]] || []), mapped[1]])].sort((a, b) => a - b);
  }
  return result;
}

function manualProgress(item, records) {
  const result = { ...item.manualSeasonProgress };
  const prior = item.traktSeasonProgress || sourceProgress(records, false);
  for (const [season, episodes] of Object.entries(item.seasonProgress || {})) if (!result[season]) result[season] = { episodes: episodes.filter(episode => !(prior[season] || []).includes(Number(episode))), updatedAt: clock(item.updatedAt) };
  for (const record of records) if (record.mode === "season" && record.manualEpisodes?.length && !Object.prototype.hasOwnProperty.call(item.manualSeasonProgress || {}, record.season)) {
    result[record.season] = { episodes: [...new Set([...(result[record.season]?.episodes || []), ...record.manualEpisodes])], updatedAt: clock(record.updatedAt || item.updatedAt) };
  }
  return result;
}

export function reconcileWatchProgress(consultations, watchCheckins) {
  return consultations.map(item => {
    const related = relatedRecords(item, watchCheckins);
    const manualSeasonProgress = manualProgress(item, related);
    const manual = Object.fromEntries(Object.entries(manualSeasonProgress).map(([season, value]) => [season, Array.isArray(value) ? value : value.episodes || []]));
    const traktSeasonProgress = sourceProgress(related, true);
    const progress = Object.fromEntries(Object.entries(mergeProgress(manual, traktSeasonProgress)).filter(([, episodes]) => episodes.length));
    const valid = related.flatMap(record => (record.traktHistory || []).filter(activeEvent));
    const hasSource = related.some(record => record.traktHistory?.length) || isWatchSource(item.source) || Object.keys(item.traktSeasonProgress || {}).length > 0;
    if (!hasSource && !Object.keys(item.manualSeasonProgress || {}).length && !item.manualWatched) return item;
    const known = (item.seasons || []).filter(season => Number(season.seasonNumber) > 0);
    const complete = known.length > 0 && known.every(season => {
      const key = String(season.seasonNumber);
      const expected = item.seasonEpisodeNumbers?.[key]?.length ? item.seasonEpisodeNumbers[key] : Array.from({ length: Number(season.episodeCount) || 0 }, (_, index) => index + 1);
      return expected.length > 0 && expected.length === Number(season.episodeCount) && expected.every(episode => progress[key]?.includes(Number(episode)));
    });
    const manualMovie = item.manualWatched?.value === true || !item.manualWatched && related.some(record => record.mode === "movie" && !isWatchSource(record.source) && !record.traktHistory?.length);
    const watched = mediaType(item) === "movie" ? valid.length > 0 || manualMovie : complete;
    const status = ["暂停/弃剧", "已归档"].includes(item.status) ? item.status : watched ? "看过的剧" : valid.length || Object.keys(progress).length ? "正在看" : "想看的剧";
    return { ...item, manualSeasonProgress, traktSeasonProgress, seasonProgress: progress, status };
  });
}

function withIncomingVersions(record, now, sourceAccountId, complete, preserveSourceIdentity = false) {
  return { ...record, traktHistory: (record.traktHistory || []).map(event => ({ ...event, sourceAccountId: preserveSourceIdentity ? event.sourceAccountId || "legacy" : sourceAccountId || event.sourceAccountId || "legacy", sourceActive: event.sourceActive !== false, sourceUpdatedAt: complete ? Math.max(clock(event.sourceUpdatedAt), now) : clock(event.sourceUpdatedAt || now), mappingUpdatedAt: clock(event.mappingUpdatedAt || now) })) };
}

function withRatingVersions(item, now, sourceAccountId, complete) {
  const stamp = rating => rating ? { ...rating, sourceAccountId, sourceActive: rating.sourceActive !== false, sourceUpdatedAt: complete ? Math.max(clock(rating.sourceUpdatedAt), now) : clock(rating.sourceUpdatedAt || now), mappingUpdatedAt: clock(rating.mappingUpdatedAt || now) } : null;
  return {
    ...item, traktSourceAccountId: sourceAccountId, sourceAccountUpdatedAt: now,
    traktRating: stamp(item.traktRating ? { ...item.traktRating, ratedAt: item.traktRating.ratedAt || item.traktRatedAt || "" } : null),
    traktSeasonRatings: Object.fromEntries(Object.entries(item.traktSeasonRatings || {}).map(([key, rating]) => [key, stamp(rating)])),
    traktEpisodeRatings: Object.fromEntries(Object.entries(item.traktEpisodeRatings || {}).map(([key, rating]) => [key, rating.source || rating.ratedAt || rating.sourceAccountId ? stamp(rating) : { ...rating }])),
  };
}

function withoutSourceRatings(item) {
  const copy = { ...item };
  for (const name of ["rating", "seasonRatings", "traktSourceAccountId", "sourceAccountUpdatedAt",
    "traktRating", "traktRatedAt", "traktRatingApplied", "traktSeasonRatings", "traktSeasonRatingsApplied",
    "traktEpisodeRatings", "traktRatingsByAccount", "ratingOverride", "seasonRatingOverrides"]) delete copy[name];
  return copy;
}

function claimLegacyRatings(item, owner) {
  const accounts = ratingAccounts(item);
  if (owner === "legacy" || Object.keys(accounts).some(value => value !== "legacy") || !accounts.legacy) return item;
  const stamp = rating => rating ? { ...rating, sourceAccountId: owner } : null;
  const old = accounts.legacy;
  return { ...item, traktSourceAccountId: owner, traktRatingsByAccount: {}, traktRating: stamp(old.rating), traktSeasonRatings: Object.fromEntries(Object.entries(old.seasons || {}).map(([key, rating]) => [key, stamp(rating)])), traktEpisodeRatings: { ...Object.fromEntries(Object.entries(old.episodes || {}).map(([key, rating]) => [key, stamp(rating)])), ...Object.fromEntries(Object.entries(item.traktEpisodeRatings || {}).filter(([, rating]) => !isSourceRating(rating))) } };
}

export function mergeWatchImport(existing, incoming, now = Date.now(), options = {}) {
  const snapshot = incoming.sourceSnapshot;
  const provider = options.provider || snapshot?.provider
    || (incoming.consultations?.some(item => item.source === "Ducklog") ? "ducklog" : "trakt");
  const supportsRatings = provider !== "ducklog" && options.supportsRatings !== false && snapshot?.supportsRatings !== false;
  const complete = options.complete === true || snapshot?.complete === true && snapshot.stable === true;
  const sourceAccountId = String(options.sourceAccountId || snapshot?.accountId || incoming.sourceAccountId || incoming.watchSourceAccountId
    || incoming.consultations?.find(item => item.watchSourceAccountId)?.watchSourceAccountId
    || incoming.consultations?.find(item => item.traktSourceAccountId)?.traktSourceAccountId || "legacy");
  const snapshotAt = clock(options.snapshotAt || snapshot?.snapshotAt || now);
  const consultations = (existing.consultations || []).map(item => ({ ...item }));
  const deletedMedia = new Set((existing.deletedTmdbWatchlist || []).map(item => typeof item === "object" ? `${item.mediaType || item.tmdbMediaType || (item.type === "电影" ? "movie" : "tv")}:${item.tmdbId}` : `tv:${item}`));
  const deletedItems = new Set(existing["deletedIds:consultations"] || []);
  const deletedCheckins = new Set(existing["deletedIds:watchCheckins"] || []);
  const references = new Map();
  const freshItems = new Map();
  const summary = { addedTitles: 0, matchedTitles: 0, addedHistory: 0, matchedHistory: 0, skippedDeleted: 0, ratingConflicts: [] };
  const metadataRemap = snapshot?.reason === "metadata_remap";
  for (const raw of incoming.consultations || []) {
    if (metadataRemap) {
      const keys = mediaKeys(raw);
      if (keys.some(key => deletedMedia.has(key)) || deletedItems.has(raw.id)) continue;
      const current = consultations.find(item => compatibleMedia(item, raw) && keys.some(key => mediaKeys(item).includes(key)));
      if (current) references.set(raw.id, current.id);
      continue;
    }
    const item = supportsRatings
      ? withRatingVersions(raw, complete ? snapshotAt : now, sourceAccountId, complete)
      : withoutSourceRatings(raw);
    const keys = mediaKeys(item);
    if (keys.some(key => deletedMedia.has(key)) || deletedItems.has(item.id)) { summary.skippedDeleted++; continue; }
    const index = consultations.findIndex(current => compatibleMedia(current, item) && keys.some(key => mediaKeys(current).includes(key)));
    if (index < 0) {
      const added = mergeWatchSourceFields({ ...item, updatedAt: now, manualSeasonProgress: manualProgress(item, relatedRecords(item, incoming.watchCheckins || [])) });
      consultations.push(added);
      references.set(item.id, item.id);
      freshItems.set(item.id, item);
      summary.addedTitles++;
      continue;
    }
    const original = consultations[index];
    const current = supportsRatings
      ? claimLegacyRatings({ ...original, manualSeasonProgress: manualProgress(original, relatedRecords(original, existing.watchCheckins || [])) }, sourceAccountId)
      : { ...original, manualSeasonProgress: manualProgress(original, relatedRecords(original, existing.watchCheckins || [])) };
    if (deletedItems.has(current.id)) { summary.skippedDeleted++; continue; }
    references.set(item.id, current.id);
    freshItems.set(current.id, item);
    if (current.rating && item.rating && Number(current.rating) !== Number(item.rating) && (current.ratingOverride?.mode === "manual" || legacyOverride(current))) summary.ratingConflicts.push({ title: current.title, existing: current.rating, imported: item.rating });
    const sourceFields = new Set(["rating", "seasonRatings", "seasonProgress", "ratingOverride", "seasonRatingOverrides", "manualSeasonProgress", "manualWatched", "watchVisibility", "sourceAccountUpdatedAt"]);
    const additions = Object.fromEntries(Object.entries(item).filter(([name, value]) => !sourceFields.has(name) && (!name.startsWith("trakt") || name === "traktId") && (current[name] === undefined || current[name] === null || current[name] === "" || Array.isArray(current[name]) && !current[name].length) && value !== ""));
    consultations[index] = { ...mergeWatchSourceFields(current, item), ...additions, id: current.id };
    const platform = provider === "ducklog" ? "Ducklog" : "Trakt";
    if (!current.source || isWatchSource(current.source)) consultations[index].source = platform;
    if (!current.platform || isWatchSource(current.platform)) consultations[index].platform = platform;
    consultations[index].seasons = item.seasons?.length ? item.seasons : current.seasons || [];
    consultations[index].seasonEpisodeCounts = { ...current.seasonEpisodeCounts, ...item.seasonEpisodeCounts };
    consultations[index].seasonEpisodeNumbers = { ...current.seasonEpisodeNumbers, ...item.seasonEpisodeNumbers };
    consultations[index].watchedDate = [current.watchedDate, item.watchedDate].filter(Boolean).sort().at(-1) || "";
    consultations[index].updatedAt = now;
    summary.matchedTitles++;
  }
  const previous = (existing.watchCheckins || []).map(record => ({ ...record, traktHistory: record.traktHistory?.map(event => ({ ...event })) }));
  const realAccounts = new Set(previous.flatMap(record => (record.traktHistory || []).map(account)).filter(value => value !== "legacy"));
  if (snapshot?.reason !== "metadata_remap" && sourceAccountId !== "legacy" && !realAccounts.size) for (const record of previous) for (const event of record.traktHistory || []) if (account(event) === "legacy") event.sourceAccountId = sourceAccountId;
  const known = new Set(previous.flatMap(record => (record.traktHistory || []).map(eventKey)));
  const incomingEvents = new Set();
  const additions = [];
  for (const raw of incoming.watchCheckins || []) {
    const consultationId = references.get(raw.consultationId);
    if (!consultationId) continue;
    const record = withIncomingVersions({ ...raw, consultationId }, complete ? snapshotAt : now, sourceAccountId, complete, snapshot?.reason === "metadata_remap");
    const matching = previous.find(value => groupKey(value) === groupKey(record));
    for (const event of record.traktHistory) {
      const key = eventKey(event);
      incomingEvents.add(key);
      if (known.has(key) || known.has(`legacy:${event.id}`)) summary.matchedHistory++; else summary.addedHistory++;
      known.add(key);
      const tombstone = deletedCheckins.has(raw.id) || matching && deletedCheckins.has(matching.id);
      // Old group-only tombstones lack event IDs. Exclude the first migrated batch;
      // once raw exclusions exist, future history IDs must be allowed through.
      const migrated = previous.some(value => (value.id === raw.id || groupKey(value) === groupKey(record)) && value.traktHistory?.some(old => old.excludedAt !== undefined));
      if (tombstone && !migrated) { event.excluded = true; event.excludedAt = snapshotAt; }
    }
    additions.push(record);
  }
  if (complete) {
    for (const record of previous) for (const event of record.traktHistory || []) if (account(event) === sourceAccountId && !incomingEvents.has(eventKey(event)) && clock(event.sourceUpdatedAt) <= snapshotAt) {
      event.sourceActive = false;
      event.sourceUpdatedAt = snapshotAt;
    }
    for (const record of previous) for (const event of record.traktHistory || []) {
      if (account(event) !== sourceAccountId && clock(event.sourceUpdatedAt) <= snapshotAt) {
        event.sourceActive = false;
        event.sourceUpdatedAt = snapshotAt;
      }
    }
    for (const item of consultations) if (!item.watchSourceAccountId || clock(item.watchSourceUpdatedAt) <= snapshotAt) {
      item.watchSourceAccountId = sourceAccountId;
      item.watchSourceUpdatedAt = snapshotAt;
    }
    if (supportsRatings) for (const item of consultations) {
      const fresh = freshItems.get(item.id);
      const claimed = claimLegacyRatings(item, sourceAccountId);
      const archived = ratingAccounts(claimed);
      const source = archived[sourceAccountId];
      if (!source) continue;
      const inactive = rating => rating && clock(rating.sourceUpdatedAt) <= snapshotAt ? { ...rating, sourceActive: false, sourceUpdatedAt: snapshotAt } : rating;
      if (!fresh?.traktRating) source.rating = inactive(source.rating);
      for (const [name, field] of [["seasons", "traktSeasonRatings"], ["episodes", "traktEpisodeRatings"]]) for (const [key, rating] of Object.entries(source[name] || {})) if (!fresh?.[field]?.[key]) source[name][key] = inactive(rating);
      const personalEpisodes = Object.fromEntries(Object.entries(claimed.traktEpisodeRatings || {}).filter(([, rating]) => !isSourceRating(rating)));
      Object.assign(item, mergeWatchSourceFields({ ...claimed, traktRating: null, traktSeasonRatings: {}, traktEpisodeRatings: personalEpisodes, traktRatingsByAccount: archived }));
    }
  }
  const watchCheckins = mergeTraktWatchHistory([...previous, ...additions]);
  return { consultations: reconcileWatchProgress(consultations, watchCheckins), watchCheckins, summary };
}
