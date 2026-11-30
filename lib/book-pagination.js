export function readerPageCount(scrollWidth, pageWidth, gap = 40) {
  if (!Number.isFinite(scrollWidth) || !Number.isFinite(pageWidth) || pageWidth <= 0) return 1;
  return Math.max(1, Math.ceil((Math.max(pageWidth, scrollWidth) + gap - 1) / (pageWidth + gap)));
}

export function readerPageIndex(value, pageCount) {
  const lastPage = Math.max(0, Math.trunc(pageCount) - 1);
  if (value === -1) return lastPage;
  return Number.isFinite(value) ? Math.max(0, Math.min(lastPage, Math.trunc(value))) : 0;
}

export function resizedReaderPage(pageIndex, previousCount, nextCount) {
  return readerPageIndex(Math.floor(pageIndex / Math.max(1, previousCount) * nextCount), nextCount);
}

export function swipePageOffset(distance, velocity, pageWidth) {
  if (Math.abs(distance) < 8) return 0;
  const fast = Math.abs(distance) >= 12 && Math.abs(velocity) >= 0.55;
  if (!fast && Math.abs(distance) < pageWidth / 4) return 0;
  return (fast ? velocity : distance) < 0 ? 1 : -1;
}
