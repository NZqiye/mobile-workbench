export function matchingReaderChapters(chapters, query, getChapterTitle, collapsedVolumes = []) {
  const keyword = query.trim().toLocaleLowerCase();
  let volumeIndex = -1;
  return chapters.map((chapter, index) => {
    if (chapter?.isVolume === true) volumeIndex = index;
    return { chapter, index, volumeIndex };
  }).filter(({ chapter, index, volumeIndex: volume }) => keyword
    ? getChapterTitle(chapter, index).toLocaleLowerCase().includes(keyword)
    : chapter?.isVolume === true || !collapsedVolumes.includes(volume));
}
