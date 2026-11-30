const maxBytes = 24 * 1024 * 1024;

function textChapters(text, fallback) {
  const chapters = [];
  let title = fallback;
  let lines = [];
  let length = 0;
  function flush() {
    const content = lines.join("\n").trim();
    if (content) chapters.push({ title, content });
    lines = [];
    length = 0;
  }
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (/^(?:第[零〇一二两三四五六七八九十百千万\d]+[章节回卷]|chapter\s+\d+).{0,60}$/iu.test(line.trim())) {
      flush();
      title = line.trim();
    }
    for (let i = 0; i < Math.max(1, line.length); i += 16000) {
      const part = line.slice(i, i + 16000);
      if (length + part.length > 24000) flush();
      lines.push(part);
      length += part.length + 1;
    }
  }
  flush();
  return chapters;
}

async function readEpub(bytes, fallback) {
  const { unzipSync } = await import("fflate");
  let size = 0;
  const files = unzipSync(bytes, { filter(entry) {
    if (!/\.(?:xml|opf|html?|xhtml)$/i.test(entry.name)) return false;
    size += entry.originalSize;
    if (size > maxBytes * 2) throw new Error("这本 EPUB 的文字太大，请分卷后再导入。");
    return true;
  } });
  const parser = new DOMParser();
  const xml = name => {
    if (!Object.hasOwn(files, name)) throw new Error("EPUB 缺少目录或正文章节。");
    const doc = parser.parseFromString(new TextDecoder().decode(files[name]), "application/xml");
    if (doc.querySelector("parsererror")) throw new Error("无法解析 EPUB 正文，请使用无加密的文字版 EPUB。");
    return doc;
  };
  const packagePath = xml("META-INF/container.xml").querySelector("rootfile")?.getAttribute("full-path");
  const manifest = xml(packagePath);
  const metadata = manifest.querySelector("metadata");
  const meta = name => metadata?.getElementsByTagNameNS("*", name)[0]?.textContent?.trim() || "";
  const entries = new Map([...manifest.querySelectorAll("manifest > item")].map(item => [item.getAttribute("id"), item]));
  const chapters = [];
  for (const ref of manifest.querySelectorAll("spine > itemref")) {
    const item = entries.get(ref.getAttribute("idref"));
    if (!item || ref.getAttribute("linear") === "no" || !/html/i.test(item.getAttribute("media-type")) || item.getAttribute("properties")?.split(/\s+/).includes("nav")) continue;
    const address = new URL(item.getAttribute("href"), new URL(packagePath, "https://epub.invalid/"));
    if (address.origin !== "https://epub.invalid") continue;
    const doc = xml(decodeURIComponent(address.pathname.slice(1)));
    const body = doc.querySelector("body");
    if (!body) continue;
    for (const tag of body.querySelectorAll("script,style,svg,nav,iframe")) tag.remove();
    const heading = body.querySelector("h1,h2,h3")?.textContent?.trim() || doc.querySelector("title")?.textContent?.trim() || `第 ${chapters.length + 1} 节`;
    for (const block of body.querySelectorAll("p,br,div,li,h1,h2,h3,h4,section")) block.append(doc.createTextNode("\n"));
    chapters.push(...textChapters(body.textContent, heading));
  }
  return { title: meta("title") || fallback, author: meta("creator"), chapters };
}

export async function parseLocalBook(file) {
  if (!/\.(epub|txt)$/i.test(file.name)) throw new Error("请选择 EPUB 或 TXT 文件。");
  if (file.size > maxBytes) throw new Error("单本文件上限为 24 MB，请选择较小的文字版或分卷。");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const fallback = file.name.replace(/\.[^.]+$/, "").trim() || "本地书籍";
  let book;
  if (/\.epub$/i.test(file.name)) {
    try { book = await readEpub(bytes, fallback); }
    catch (error) { throw new Error(/EPUB/.test(error.message) ? error.message : "EPUB 文件无法读取，请检查文件是否完整。"); }
  } else {
    let text;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch { text = new TextDecoder("gb18030").decode(bytes); }
    book = { title: fallback, author: "", chapters: textChapters(text, "正文") };
  }
  if (!book.chapters.length) throw new Error("没有读到文字正文，请选择文字版 EPUB 或 TXT。");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return { ...book, hash: Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("") };
}

export function localBookBody(account, id, operation, chapters) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("qiye-local-ebooks", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("books");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("books", operation === "get" ? "readonly" : "readwrite");
      const store = tx.objectStore("books");
      const key = [String(account || "default"), String(id)];
      const request = operation === "put" ? store.put(chapters, key) : store[operation](key);
      tx.oncomplete = () => { db.close(); resolve(request.result); };
      tx.onabort = () => { db.close(); reject(tx.error || request.error); };
    };
  });
}
