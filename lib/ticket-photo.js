export const ticketFormats = ["2D", "3D", "IMAX", "IMAX 2D", "IMAX 3D", "中国巨幕", "杜比影院", "4DX", "其他"];

function ticketText(value, limit) {
  if (typeof value !== "string" && !Number.isFinite(value)) return "";
  const text = String(value).normalize("NFKC").trim().replace(/\s+/g, " ");
  if (text.length > limit || /^(?:null|unknown|n\/a|无|未知|不详|未识别|无法识别|不确定|[-—]+)$/i.test(text)) return "";
  if (/取票码|验证码|订单号|手机号|https?:\/\/|\d{11,}/i.test(text)) return "";
  return text;
}

function screeningDate(value) {
  const parts = ticketText(value, 20).match(/^(\d{4})[-./年](\d{1,2})[-./月](\d{1,2})日?$/);
  if (!parts) return "";
  const date = `${parts[1]}-${parts[2].padStart(2, "0")}-${parts[3].padStart(2, "0")}`;
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().startsWith(date) ? date : "";
}

export function normalizeTicket(value) {
  if (typeof value === "string") {
    try { value = JSON.parse(value.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")); }
    catch { throw new Error("票根识别结果不完整，请重试"); }
  }
  if (typeof value?.isTicket !== "boolean") throw new Error("票根识别结果不完整，请重试");
  if (!value.isTicket) throw new Error("没有识别到电影票，请拍清票面或选择电子票截图");
  const time = ticketText(value.time, 12).match(/^([01]?\d|2[0-3])[:时]([0-5]\d)(?:分|:00)?$/);
  const price = ticketText(value.price, 18).replace(/^¥\s*|\s*元$/g, "");
  const format = ticketText(value.format, 30).toUpperCase().replace(/[\s-]/g, "");
  const fields = {
    title: ticketText(value.title, 120).replace(/^《(.+)》$/, "$1").trim(),
    date: screeningDate(value.date),
    time: time ? `${time[1].padStart(2, "0")}:${time[2]}` : "",
    cinema: ticketText(value.cinema, 100),
    language: ticketText(value.language, 40),
    format: ticketFormats.find(option => option.replace(" ", "") === format) || "",
    hall: ticketText(value.hall, 30).replace(/^(\d+)\s*号?厅$/, "$1"),
    row: ticketText(value.row, 20).match(/^([A-Za-z0-9]{1,4})\s*排?$/)?.[1] || "",
    seat: ticketText(value.seat, 20).match(/^([A-Za-z0-9]{1,4})\s*[号座列]?$/)?.[1] || "",
    price: /^\d{1,5}(?:\.\d{1,2})?$/.test(price) ? price : "",
  };
  if (!Object.values(fields).some(Boolean)) throw new Error("票根文字看不清，请靠近拍摄并避开反光");
  return fields;
}
