const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const hookSource = fs.readFileSync(path.join(__dirname, '../app/components/use-reading-timer.js'), 'utf8');
const shelfSource = fs.readFileSync(path.join(__dirname, '../app/components/book-shelf.jsx'), 'utf8');
const statsSource = fs.readFileSync(path.join(__dirname, '../lib/book-reading-stats.js'), 'utf8');
const readingStats = vm.runInNewContext(`(() => { ${statsSource.replace(/export /g, '')}; return { addReadingSeconds }; })()`);

function eventSurface() {
  const listeners = new Map();
  return {
    listeners,
    addEventListener(name, callback) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(callback);
    },
    removeEventListener(name, callback) { listeners.get(name)?.delete(callback); },
    dispatch(name) { for (const callback of [...listeners.get(name) || []]) callback(); },
  };
}

function timerHarness(visibilityState = 'visible') {
  let now = 0;
  let refIndex = 0;
  let effectIndex = 0;
  let nextInterval = 0;
  let effectRuns = 0;
  const refs = [];
  const effects = [];
  const pendingEffects = [];
  const intervals = new Map();
  const document = { ...eventSurface(), visibilityState };
  const window = {
    ...eventSurface(),
    setInterval(callback, delay) {
      const id = ++nextInterval;
      intervals.set(id, { callback, delay, nextAt: now + delay });
      return id;
    },
    clearInterval(id) { intervals.delete(id); },
  };
  const context = vm.createContext({
    document,
    window,
    performance: { now: () => now },
    useRef(initialValue) {
      const index = refIndex++;
      if (!refs[index]) refs[index] = { current: initialValue };
      return refs[index];
    },
    useEffect(callback, dependencies) {
      const index = effectIndex++;
      const previous = effects[index];
      if (!previous || dependencies.some((value, dependencyIndex) => value !== previous.dependencies[dependencyIndex])) {
        pendingEffects.push(() => {
          previous?.cleanup?.();
          effects[index] = { dependencies, cleanup: callback() };
          effectRuns += 1;
        });
      }
    },
  });
  vm.runInContext(hookSource.replace(/^import .*;\r?\n/m, '').replace('export default function', 'function'), context);
  return {
    document,
    window,
    intervals,
    get effectRuns() { return effectRuns; },
    render(props) {
      refIndex = 0;
      effectIndex = 0;
      context.useReadingTimer(props);
      while (pendingEffects.length) pendingEffects.shift()();
    },
    advance(milliseconds) {
      const target = now + milliseconds;
      while (true) {
        const next = [...intervals.values()].filter(interval => interval.nextAt <= target).sort((first, second) => first.nextAt - second.nextAt)[0];
        if (!next) break;
        now = next.nextAt;
        next.nextAt += next.delay;
        next.callback();
      }
      now = target;
    },
    visibility(value) {
      document.visibilityState = value;
      document.dispatch('visibilitychange');
    },
    unmount() {
      for (const effect of effects) effect?.cleanup?.();
      effects.length = 0;
    },
  };
}

function shelfActions(accountKey, booksRef, accountKeyRef, onSave) {
  const start = shelfSource.indexOf('  function saveSourceProgress(');
  const end = shelfSource.indexOf('\n  function advance(', start);
  const factory = vm.runInNewContext(`(function (accountKey, booksRef, accountKeyRef, onSave, addReadingSeconds) {
    ${shelfSource.slice(start, end)}
    return { saveSourceProgress, saveSourceReadingTime };
  })`);
  return factory(accountKey, booksRef, accountKeyRef, onSave, readingStats.addReadingSeconds);
}

test('visible reading saves positive integer increments every 15 seconds without recounting prior intervals', () => {
  const harness = timerHarness();
  const saved = [];
  harness.render({ active: true, onReadTime: seconds => saved.push(seconds) });
  harness.advance(14999);
  assert.deepEqual(saved, []);
  harness.advance(1);
  assert.deepEqual(saved, [15]);
  harness.advance(15000);
  assert.deepEqual(saved, [15, 15]);
  harness.unmount();
  assert.deepEqual(saved, [15, 15]);
  assert.equal(harness.intervals.size, 0);
});

test('hidden and lock-screen time is excluded while fractional reading seconds survive hide and show', () => {
  const harness = timerHarness();
  const saved = [];
  harness.render({ active: true, onReadTime: seconds => saved.push(seconds) });
  harness.advance(3800);
  harness.visibility('hidden');
  assert.deepEqual(saved, [3]);
  harness.advance(120000);
  assert.deepEqual(saved, [3]);
  harness.visibility('visible');
  harness.advance(500);
  harness.visibility('hidden');
  assert.deepEqual(saved, [3, 1]);
  harness.visibility('visible');
  harness.advance(700);
  harness.unmount();
  assert.deepEqual(saved, [3, 1, 1]);
});

test('inactive loading and directory time is excluded and leaving before 15 seconds settles immediately', () => {
  const harness = timerHarness();
  const saved = [];
  const onReadTime = seconds => saved.push(seconds);
  harness.render({ active: false, onReadTime });
  assert.equal(harness.intervals.size, 0);
  harness.advance(20000);
  harness.render({ active: true, onReadTime });
  harness.advance(4500);
  harness.render({ active: false, onReadTime });
  assert.deepEqual(saved, [4]);
  assert.equal(harness.intervals.size, 0);
  harness.advance(120000);
  harness.render({ active: true, onReadTime });
  harness.advance(500);
  harness.unmount();
  assert.deepEqual(saved, [4, 1]);
});

test('pagehide settles once, pageshow resumes, and pagehide plus repeated cleanup never doubles time', () => {
  const harness = timerHarness();
  const saved = [];
  harness.render({ active: true, onReadTime: seconds => saved.push(seconds) });
  harness.advance(2700);
  harness.window.dispatch('pagehide');
  harness.window.dispatch('pagehide');
  harness.advance(60000);
  assert.deepEqual(saved, [2]);
  harness.window.dispatch('pageshow');
  harness.advance(300);
  harness.window.dispatch('pagehide');
  harness.unmount();
  harness.unmount();
  assert.deepEqual(saved, [2, 1]);
  assert.equal(harness.intervals.size, 0);
  assert.ok([...harness.document.listeners.values(), ...harness.window.listeners.values()].every(listeners => listeners.size === 0));
});

test('a reader opened in a hidden tab starts counting only after becoming visible', () => {
  const harness = timerHarness('hidden');
  const saved = [];
  harness.render({ active: true, onReadTime: seconds => saved.push(seconds) });
  harness.advance(60000);
  assert.deepEqual(saved, []);
  harness.visibility('visible');
  harness.advance(2000);
  harness.unmount();
  assert.deepEqual(saved, [2]);
});

test('callback replacement uses the latest callback without restarting effects or losing accumulated time', () => {
  const harness = timerHarness();
  const first = [];
  const latest = [];
  harness.render({ active: true, onReadTime: seconds => first.push(seconds) });
  harness.advance(9100);
  harness.render({ active: true, onReadTime: seconds => latest.push(seconds) });
  assert.equal(harness.effectRuns, 1);
  assert.equal(harness.intervals.size, 1);
  harness.advance(5900);
  assert.deepEqual(first, []);
  assert.deepEqual(latest, [15]);
  harness.advance(1700);
  harness.unmount();
  assert.deepEqual(latest, [15, 1]);
});

test('source reading increments the latest total while preserving progress, page position, and unrelated books', () => {
  const sourceRef = { source: 'source-a', book_id: '1' };
  const matching = { id: 'book-1', title: '小说', sourceProvider: 'shushan', sourceRef, readingSeconds: 90, currentChapter: 12, lastReadChapterIndex: 4, lastReadPageIndex: 3 };
  const other = { id: 'book-2', sourceProvider: 'shushan', sourceRef: { source: 'source-a', book_id: '2' }, readingSeconds: 8 };
  const booksRef = { current: [matching, other] };
  const saved = [];
  const actions = shelfActions('primary', booksRef, { current: 'primary' }, books => saved.push(books));
  actions.saveSourceReadingTime({ sourceRef, seconds: 15 });
  actions.saveSourceProgress({ sourceRef, chapterIndex: 5, pageIndex: 2 });
  actions.saveSourceReadingTime({ sourceRef, seconds: 4 });
  assert.equal(booksRef.current[0].readingSeconds, 109);
  assert.equal(booksRef.current[0].currentChapter, 12);
  assert.equal(booksRef.current[0].lastReadChapterIndex, 5);
  assert.equal(booksRef.current[0].lastReadPageIndex, 2);
  assert.equal(booksRef.current[0].title, '小说');
  assert.equal(booksRef.current[1], other);
  assert.equal(saved.length, 3);
  for (const seconds of [0, -1, 1.5, NaN, Infinity, '15']) actions.saveSourceReadingTime({ sourceRef, seconds });
  actions.saveSourceReadingTime({ sourceRef: other.sourceRef, seconds: 2 });
  assert.equal(booksRef.current[0].readingSeconds, 109);
  assert.equal(booksRef.current[1].readingSeconds, 10);
  assert.equal(Object.values(booksRef.current[1].readingByDate).reduce((sum, seconds) => sum + seconds, 0), 2);
  assert.equal(saved.length, 4);
});

test('old-account reading and progress callbacks cannot update books after an account switch', () => {
  const sourceRef = { source: 'source-a', book_id: '1' };
  const booksRef = { current: [{ id: 'old', sourceProvider: 'shushan', sourceRef, readingSeconds: 90 }] };
  const accountKeyRef = { current: 'primary' };
  const saved = [];
  const oldActions = shelfActions('primary', booksRef, accountKeyRef, books => saved.push(books));
  accountKeyRef.current = 'test-account';
  const testBook = { id: 'test', sourceProvider: 'shushan', sourceRef, readingSeconds: 3 };
  booksRef.current = [testBook];
  oldActions.saveSourceReadingTime({ sourceRef, seconds: 12 });
  oldActions.saveSourceProgress({ sourceRef, chapterIndex: 8, pageIndex: 2 });
  assert.equal(saved.length, 0);
  assert.equal(booksRef.current[0], testBook);
  const currentActions = shelfActions('test-account', booksRef, accountKeyRef, books => saved.push(books));
  currentActions.saveSourceReadingTime({ sourceRef, seconds: 4 });
  assert.equal(booksRef.current[0].readingSeconds, 7);
  assert.equal(Object.values(booksRef.current[0].readingByDate).reduce((sum, seconds) => sum + seconds, 0), 4);
  assert.equal(saved.length, 1);
});

test('source progress persists page zero, retains the page when reopening the same chapter, and resets it on chapter changes', () => {
  const sourceRef = { source: 'source-a', book_id: '1' };
  const booksRef = { current: [{ id: 'book-1', sourceProvider: 'shushan', sourceRef, currentChapter: 12, lastReadChapterIndex: 4, lastReadPageIndex: 3 }] };
  const actions = shelfActions('primary', booksRef, { current: 'primary' }, () => {});
  actions.saveSourceProgress({ sourceRef, chapterIndex: 4 });
  assert.equal(booksRef.current[0].lastReadPageIndex, 3);
  actions.saveSourceProgress({ sourceRef, chapterIndex: 4, pageIndex: 0 });
  assert.equal(booksRef.current[0].lastReadPageIndex, 0);
  actions.saveSourceProgress({ sourceRef, chapterIndex: 4, pageIndex: 7 });
  actions.saveSourceProgress({ sourceRef, chapterIndex: 4 });
  assert.equal(booksRef.current[0].lastReadPageIndex, 7);
  actions.saveSourceProgress({ sourceRef, chapterIndex: 5 });
  assert.equal(booksRef.current[0].lastReadChapterIndex, 5);
  assert.equal(booksRef.current[0].lastReadPageIndex, 0);
  assert.equal(booksRef.current[0].currentChapter, 12);
});

test('source readers receive automatic time updates and source books replace the manual timer control', () => {
  const browserInstances = shelfSource.match(/<BookSourceBrowser[^\n]+/g);
  assert.equal(browserInstances.length, 2);
  assert.ok(browserInstances.every(instance => instance.includes('onReadTime={saveSourceReadingTime}')));
  assert.match(shelfSource, /const isSourceBook = \["shushan", "local"\]\.includes\(selectedBook\.sourceProvider\) && Boolean\(selectedBook\.sourceRef\)/);
  assert.match(shelfSource, /isSourceBook \? <span>阅读时自动计时<\/span> : <button[^\n]+onClick=\{\(\) => toggleReading\(selectedBook\)\}/);
});
