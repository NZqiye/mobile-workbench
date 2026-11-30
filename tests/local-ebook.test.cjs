const test = require('node:test');
const assert = require('node:assert/strict');

test('local TXT imports retain chapter order and identify the same file across different filenames', async () => {
  const { parseLocalBook } = await import('../lib/local-ebook.js');
  const content = '第一章 出发\r\n' + '一段短文。'.repeat(6000) + '\r\n第二章 归来\r\n回到海边。';
  const a = await parseLocalBook(new File([content], '我的书.txt'));
  const b = await parseLocalBook(new File([content], '另一个文件名.txt'));
  assert.equal(a.title, '我的书');
  assert.equal(a.hash, b.hash);
  assert.equal(a.chapters[0].title, '第一章 出发');
  assert.equal(a.chapters.at(-1).title, '第二章 归来');
  assert.ok(a.chapters.every(c => c.content.length <= 24000));
  assert.equal(a.chapters.map(c => c.content).join('').replace(/\s/g, ''), content.replace(/\s/g, ''));
});

test('unreadable local files never produce an empty shelf entry', async () => {
  const { parseLocalBook } = await import('../lib/local-ebook.js');
  for (const [file, error] of [[new File([' \r\n '], 'empty.txt'), /没有读到文字/], [new File(['broken'], 'broken.epub'), /EPUB/], [new File(['fake'], 'scan.pdf'), /请选择 EPUB 或 TXT/], [{name:'large.txt',size:25*1024*1024}, /24 MB/]]) {
    await assert.rejects(parseLocalBook(file), error);
  }
});
