export function normalizeAssetOrder(value) {
  const ids = [...new Set((Array.isArray(value?.ids) ? value.ids : []).filter(id => typeof id === "string" && id))];
  const updatedAt = Number(value?.updatedAt);
  return { ids, updatedAt: Number.isFinite(updatedAt) && updatedAt >= 0 ? updatedAt : 0 };
}

export function mergeAssetOrder(local, cloud) {
  const localOrder = normalizeAssetOrder(local);
  if (cloud == null) return localOrder;
  const cloudOrder = normalizeAssetOrder(cloud);
  return localOrder.updatedAt > cloudOrder.updatedAt ? localOrder : cloudOrder;
}

export function applyAssetOrder(items, ids = []) {
  const positions = new Map(ids.map((id, index) => [id, index]));
  return [...items].sort((left, right) => (positions.get(left.id) ?? positions.size) - (positions.get(right.id) ?? positions.size));
}

export function reorderAssetIds(items, currentIds, requestedIds, status) {
  const ordered = applyAssetOrder(items, currentIds);
  const visible = ordered.filter(item => (item.status || "服役中") === status).map(item => item.id);
  const visibleSet = new Set(visible);
  const nextVisible = [...new Set(requestedIds.filter(id => visibleSet.has(id)))];
  const requestedSet = new Set(nextVisible);
  nextVisible.push(...visible.filter(id => !requestedSet.has(id)));
  let index = 0;
  return ordered.map(item => visibleSet.has(item.id) ? nextVisible[index++] : item.id);
}
