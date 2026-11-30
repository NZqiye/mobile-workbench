export function safeBookUrl(value) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}

export function zLibrarySearchUrl(site, keyword) {
  const term = keyword.trim();
  if (!term || term === "." || term === "..") return "";
  try {
    const url = new URL(site);
    if (url.protocol !== "https:" || url.username || url.password) return "";
    return `${url.origin}/s/${encodeURIComponent(term)}`;
  } catch { return ""; }
}

export function getBookSpineTitle(value) {
  const title = typeof value === "string" ? value : "";
  const characters = Array.from(title);
  return characters.length > 10 ? `${characters.slice(0, 9).join("")}…` : title;
}

export function getReadingTimeParts(value) {
  const seconds = Number.isFinite(Number(value)) ? Math.max(0, Math.floor(Number(value))) : 0;
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor(seconds % 86400 / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);

  if (days) return [{ value: days, unit: "天" }, ...(hours ? [{ value: hours, unit: "小时" }] : [])];
  if (hours) return [{ value: hours, unit: "小时" }, ...(minutes ? [{ value: minutes, unit: "分钟" }] : [])];
  return [{ value: minutes, unit: "分钟" }];
}

export function formatReadingTime(value) {
  return getReadingTimeParts(value).map(({ value: amount, unit }) => `${amount}${unit}`).join(" ");
}
