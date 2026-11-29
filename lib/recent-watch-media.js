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

export function recentWatchedMedia(checkins = [], consultations = [], today = "") {
  const library = Array.isArray(consultations) ? consultations : [];
  const byId = new Map(library.filter((item) => item.id).map((item) => [String(item.id), item]));
  const latestByMedia = new Map();

  const add = (item, date, time = "") => {
    const watchedDate = validDate(date);
    const title = titleOf(item);
    if (!watchedDate || !title || (today && watchedDate > today)) return;
    const id = mediaKey(item, title);
    const candidate = { id, title, type: mediaTypeOf(item), date: watchedDate, time };
    const previous = latestByMedia.get(id);
    if (!previous || `${candidate.date} ${candidate.time}` > `${previous.date} ${previous.time}`) latestByMedia.set(id, candidate);
  };

  for (const checkin of Array.isArray(checkins) ? checkins : []) {
    const match = byId.get(String(checkin.consultationId || ""));
    add({ ...checkin, ...match, consultationId: checkin.consultationId || match?.id }, checkin.date || checkin.watchedDate, checkin.time || "");
  }

  for (const item of library) {
    if (item.status !== "想看的剧") add(item, item.watchedDate, item.time || "");
  }

  return [...latestByMedia.values()]
    .sort((left, right) => right.date.localeCompare(left.date) || right.time.localeCompare(left.time) || left.title.localeCompare(right.title, "zh-CN"))
    .slice(0, 3);
}
