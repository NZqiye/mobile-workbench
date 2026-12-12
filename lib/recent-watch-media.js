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

function latestEpisode(item) {
  const history = Array.isArray(item?.traktHistory) ? item.traktHistory : [];
  const activeHistory = history.filter(event => event.sourceActive !== false && !event.excluded);
  const latestEvent = [...activeHistory].sort((left, right) => String(left.watchedAt || "").localeCompare(String(right.watchedAt || ""))).at(-1);
  const mappedEpisode = Number(latestEvent?.mappedEpisode);
  if (Number.isSafeInteger(mappedEpisode) && mappedEpisode > 0) return String(mappedEpisode);
  if (item?.mode === "trakt-unmapped") return "";

  const direct = Number(item?.currentEpisode || item?.episode || 0);
  if (Number.isSafeInteger(direct) && direct > 0) return String(direct);
  const values = [
    ...(Array.isArray(item?.episodes) ? item.episodes : []),
    ...activeHistory.map((event) => event.mappedEpisode ?? event.episode),
  ].map(Number).filter((value) => Number.isSafeInteger(value) && value > 0);
  return values.length ? String(Math.max(...values)) : "";
}

export function recentWatchedMedia(checkins = [], consultations = [], today = "") {
  const library = Array.isArray(consultations) ? consultations : [];
  const byId = new Map(library.filter((item) => item.id).map((item) => [String(item.id), item]));
  const latestByMedia = new Map();
  const firstDay = validDate(today) ? new Date(Date.parse(`${today}T00:00:00Z`) - 6 * 86400000).toISOString().slice(0, 10) : "";

  const add = (item, date, time = "") => {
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
      season: item?.mode === "trakt-unmapped" ? "" : item?.season || item?.currentSeason || "",
      episode: latestEpisode(item),
      item,
    };
    const previous = latestByMedia.get(id);
    if (!previous || `${candidate.date} ${candidate.time}` > `${previous.date} ${previous.time}`) latestByMedia.set(id, candidate);
  };

  for (const checkin of Array.isArray(checkins) ? checkins : []) {
    const match = byId.get(String(checkin.consultationId || ""));
    add({
      ...match,
      ...checkin,
      title: match?.title || checkin.title,
      titleZh: match?.titleZh || checkin.titleZh,
      type: match?.type || checkin.type,
      status: match?.status || checkin.status,
      posterUrl: match?.posterUrl || checkin.posterUrl,
      year: match?.year || checkin.year,
      consultationId: checkin.consultationId || match?.id,
    }, checkin.date || checkin.watchedDate, checkin.time || "");
  }

  for (const item of library) {
    if (item.status !== "想看的剧") add(item, item.watchedDate, item.time || "");
  }

  return [...latestByMedia.values()]
    .sort((left, right) => right.date.localeCompare(left.date) || right.time.localeCompare(left.time) || left.title.localeCompare(right.title, "zh-CN"));
}
