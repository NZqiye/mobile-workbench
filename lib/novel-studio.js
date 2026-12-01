export function novelWordCount(value = "") {
  return (String(value).match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{L}\p{N}]+/gu) || []).length;
}

export function mergeNovelDocuments(local = [], remote = []) {
  const result = new Map();
  const inputs = [...(Array.isArray(local) ? local : []), ...(Array.isArray(remote) ? remote : [])];
  // Resolve descendant revisions before conflicts so an older branch cannot leave a redundant copy behind.
  inputs.sort((a,b) => (a?.id || "").localeCompare(b?.id || "") || (b?.ancestors?.length || 0) - (a?.ancestors?.length || 0));
  for (const doc of inputs) {
    if (!doc?.id || !doc.revision || !["work", "chapter"].includes(doc.kind)) continue;
    const existing = result.get(doc.id);
    if (!existing) { result.set(doc.id, doc); continue; }
    if (existing.revision === doc.revision) continue;
    if (existing.ancestors?.includes(doc.revision)) continue;
    if (doc.ancestors?.includes(existing.revision)) { result.set(doc.id, doc); continue; }
    // Concurrent edits have no shared successor. Keep both, with a stable ID so repeated syncs deduplicate.
    const [winner, conflict] = [existing, doc].sort((a, b) => a.revision.localeCompare(b.revision));
    result.set(doc.id, winner);
    const copyId = `${doc.id}~${conflict.revision}`;
    if (!result.has(copyId)) result.set(copyId, { ...conflict, id: copyId, title: `${conflict.title || "未命名"}（冲突副本）`, conflictOf: doc.id });
  }
  return [...result.values()];
}

export function reviseNovelDocument(before, changes, now = Date.now(), revision = crypto.randomUUID()) {
  const snapshot = before?.revision ? Object.fromEntries(Object.entries(before).filter(([key]) => !["history", "ancestors"].includes(key))) : null;
  const history = snapshot ? [...(before.history || []), snapshot].slice(-8) : [];
  // Keep recovery snapshots small enough that an ordinary chapter still fits the existing backup and sync path.
  while (history.length > 1 && JSON.stringify(history).length > 180000) history.shift();
  return {
    ...before, ...changes, id: before?.id || crypto.randomUUID(),
    revision, ancestors: [...new Set([...(before?.ancestors || []), ...(before?.revision ? [before.revision] : [])])],
    history, updatedAt: now,
  };
}

export function exportNovel(work, documents, format = "md") {
  const chapters = documents.filter(doc => doc.kind === "chapter" && doc.workId === work.id && !doc.deleted)
    .sort((a, b) => Number(a.order || 0) - Number(b.order || 0) || a.id.localeCompare(b.id));
  const lines = [format === "md" ? `# ${work.title}` : work.title, "", work.synopsis || "", ""];
  let volume = "";
  for (const chapter of chapters) {
    if (chapter.volume && chapter.volume !== volume) { volume = chapter.volume; lines.push(format === "md" ? `## ${volume}` : volume, ""); }
    lines.push(format === "md" ? `${chapter.volume ? "###" : "##"} ${chapter.title}` : chapter.title, "", chapter.content || "", "");
  }
  return lines.join("\n");
}
