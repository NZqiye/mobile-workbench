import { watchDate } from "./trakt-import.js";

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) return "";
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : "";
}

function titleOf(item) {
  return String(item?.titleZh || item?.title || item?.originalTitle || "").trim();
}

function mediaTypeOf(item) {
  if (item?.tmdbMediaType === "movie" || item?.type === "电影") return "电影";
  if (item?.type === "动漫" || item?.type === "综艺") return item.type;
  return "电视剧";
}

function mediaKey(item, title) {
  if (item?.tmdbId) return `tmdb:${item.tmdbMediaType || (item.type === "电影" ? "movie" : "tv")}:${item.tmdbId}`;
  const id = item?.consultationId || item?.id;
  return id ? `record:${id}` : `title:${title.replace(/[\s《》“”"'·]/g, "").toLowerCase()}`;
}

function clockTime(value) {
  return String(value || "").match(/(?:^|\s)((?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)$/)?.[1] || "";
}

function latestEpisode(item, event) {
  if (item?.mode === "trakt-unmapped") return "";
  const direct = Number(event?.mappedEpisode || event?.episode || item?.episode || 0);
  if (Number.isSafeInteger(direct) && direct > 0) return String(direct);
  const episodes = item?.manualEpisodes?.length ? item.manualEpisodes : item?.episodes;
  const values = (Array.isArray(episodes) && episodes.length ? episodes : [item?.currentEpisode])
    .map(Number).filter((value) => Number.isSafeInteger(value) && value > 0);
  return values.length ? String(Math.max(...values)) : "";
}

export function recentWatchedMedia(checkins = [], consultations = [], today = "") {
  const library = Array.isArray(consultations) ? consultations : [];
  const byId = new Map(library.filter((item) => item.id).map((item) => [String(item.id), item]));
  const latestByMedia = new Map();
  const historyMedia = new Set();
  const firstDay = validDate(today) ? new Date(Date.parse(`${today}T00:00:00Z`) - 6 * 86400000).toISOString().slice(0, 10) : "";
  const start = firstDay ? Date.parse(`${firstDay}T00:00:00+08:00`) : -Infinity;
  const end = firstDay ? start + 7 * 86400000 : Infinity;

  const add = (item, date, time, event) => {
    const watchedDate = validDate(date);
    const title = titleOf(item);
    if (!watchedDate || !title || (today && watchedDate > today) || (firstDay && watchedDate < firstDay)) return;
    const id = mediaKey(item, title);
    const candidate = {
      id,
      title,
      type: mediaTypeOf(item),
      mode: item?.mode || "",
      date: watchedDate,
      time,
      status: item?.status || "",
      posterUrl: item?.posterUrl || "",
      year: item?.year || "",
      season: item?.mode === "trakt-unmapped" ? "" : String(event?.mappedSeason ?? (item?.season || item?.currentSeason || "")),
      episode: latestEpisode(item, event),
      item,
    };
    const previous = latestByMedia.get(id);
    if (!previous || `${candidate.date} ${candidate.time}` > `${previous.date} ${previous.time}`) latestByMedia.set(id, candidate);
  };

  for (const checkin of Array.isArray(checkins) ? checkins : []) {
    const match = byId.get(String(checkin.consultationId || ""));
    const item = {
      ...match,
      ...checkin,
      tmdbId: checkin.tmdbId || match?.tmdbId,
      title: match?.title || checkin.title,
      titleZh: match?.titleZh || checkin.titleZh,
      type: match?.type || checkin.type,
      status: match?.status || checkin.status,
      posterUrl: match?.posterUrl || checkin.posterUrl,
      year: match?.year || checkin.year,
      consultationId: checkin.consultationId || match?.id,
    };
    const history = Array.isArray(checkin.traktHistory) ? checkin.traktHistory : [];
    if (history.length) {
      // A season's cached date can survive a cloud merge or a provider switch.
      historyMedia.add(mediaKey(item, titleOf(item)));
      let latest, undated;
      let latestAt = -Infinity;
      for (const event of history) {
        if (event.sourceActive === false || event.excluded) continue;
        if (!event.watchedAt) {
          undated = event;
          continue;
        }
        const at = Date.parse(event.watchedAt);
        if (at < end && at > latestAt) {
          latest = event;
          latestAt = at;
        }
      }
      if (latest && latestAt >= start) {
        const { date, time } = watchDate(latest.watchedAt);
        add(item, date, time, latest);
      } else if (!latest && undated) {
        add(item, checkin.date || checkin.watchedDate, clockTime(checkin.time), undated);
      }
      if (!checkin.manualEpisodes?.length && checkin.manualWatched !== true) continue;
    }
    add(item, checkin.date || checkin.watchedDate, clockTime(checkin.time));
  }

  for (const item of library) {
    // Title timestamps are edit times. Only use legacy dates when no detailed watch exists.
    const id = mediaKey(item, titleOf(item));
    if (item.status !== "想看的剧" && !historyMedia.has(id) && !latestByMedia.has(id)) {
      add(item, item.watchedDate, clockTime(item.time));
    }
  }

  return [...latestByMedia.values()]
    .sort((left, right) => right.date.localeCompare(left.date) || right.time.localeCompare(left.time) || left.title.localeCompare(right.title, "zh-CN"));
}
