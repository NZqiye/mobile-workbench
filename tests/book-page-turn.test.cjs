const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../app/components/book-reader.jsx'), 'utf8');
const pagination = fs.readFileSync(path.join(__dirname, '../lib/book-pagination.js'), 'utf8');

function readerMotion(reduced = false) {
  let now = 0;
  let sequence = 0;
  const frames = new Map();
  const media = { matches: reduced };
  const state = { page: 0, turning: false, saved: [] };
  function element() {
    return {
      style: { setProperty(name, value) { this[name] = value; } },
      dataset: {}, attributes: {}, children: [],
      setAttribute(name, value) { this.attributes[name] = value; },
      removeAttribute(name) { delete this.attributes[name]; },
      appendChild(child) { this.children.push(child); },
      cloneNode() { return element(); },
      remove() { this.removed = true; },
    };
  }
  const context = vm.createContext({
    PAGE_GAP: 40, PAGE_TURN_DURATION: 420,
    ready: true, chapterIndex: 0, chapterCount: 1,
    useCallback: callback => callback,
    performance: { now: () => now },
    window: { matchMedia: () => media },
    document: { createElement: element },
    styles: { pageTurn: 'paper-turn', turnFront: 'front', turnFold: 'fold', turnBack: 'back', turnShadow: 'shadow' },
    requestAnimationFrame: callback => { frames.set(++sequence, callback); return sequence; },
    cancelAnimationFrame: id => frames.delete(id),
    motionRef: { current: { frame: 0, position: 0, velocity: 0 } },
    pageTurnRef: { current: null },
    layoutRef: { current: { width: 320, height: 600, count: 4 } },
    pageRef: { current: 0 },
    textRef: { current: element() },
    viewportRef: { current: element() },
    setPageIndex: value => { state.page = value; },
    setTurning: value => { state.turning = value; },
    callbacksRef: { current: { onPageChange: value => state.saved.push(value) } },
  });
  vm.runInContext(pagination.replace(/export /g, ''), context);
  vm.runInContext(source.slice(source.indexOf('  const writePosition ='), source.indexOf('\n  useEffect(() => {')), context);
  return {
    context, state, frames, media,
    run: expression => vm.runInContext(expression, context),
    advance(time) {
      now = time;
      const pending = [...frames.values()];
      frames.clear();
      for (const callback of pending) callback(now);
    },
  };
}

test('forward paper turn reveals the target page and rejects repeated navigation until completion', () => {
  const motion = readerMotion();
  motion.run('turnPage(1); turnPage(1)');
  const turn = motion.context.pageTurnRef.current;
  assert.equal(motion.state.page, 1);
  assert.deepEqual(motion.state.saved, [1]);
  assert.equal(turn.layer.attributes['aria-hidden'], 'true');
  assert.equal(turn.layer.dataset.direction, 'next');
  assert.equal(motion.context.textRef.current.style.transform, 'translate3d(-360px, 0, 0)');
  assert.equal(turn.layer.children[0].children[0].style.transform, 'translate3d(0px, 0, 0)');
  motion.advance(210);
  assert.ok(parseFloat(turn.layer.style['--turn-edge']) > 0);
  assert.ok(parseFloat(turn.layer.style['--turn-edge']) < 320);
  motion.advance(420);
  assert.equal(turn.layer.removed, true);
  assert.equal(motion.context.pageTurnRef.current, null);
  assert.equal(motion.state.turning, false);
  assert.equal(motion.frames.size, 0);
});

test('backward paper turn brings in the previous page from the left over the current page', () => {
  const motion = readerMotion();
  motion.run('selectPage(2, false); turnPage(-1)');
  const turn = motion.context.pageTurnRef.current;
  assert.equal(turn.layer.dataset.direction, 'previous');
  assert.equal(motion.state.page, 1);
  assert.equal(turn.layer.children[0].children[0].style.transform, 'translate3d(-360px, 0, 0)');
  assert.equal(turn.layer.children[0].style.clipPath, 'inset(0 100% 0 0)');
  assert.equal(motion.context.textRef.current.style.transform, 'translate3d(-720px, 0, 0)');
  motion.advance(210);
  assert.ok(parseFloat(turn.layer.style['--turn-edge']) > 160);
  motion.advance(420);
  assert.equal(motion.context.textRef.current.style.transform, 'translate3d(-360px, 0, 0)');
  assert.deepEqual(motion.state.saved, [2, 1]);
});

test('reduced motion turns immediately without duplicate content or pending frames', () => {
  const motion = readerMotion(true);
  motion.run('turnPage(1)');
  assert.equal(motion.state.page, 1);
  assert.equal(motion.context.pageTurnRef.current, null);
  assert.equal(motion.context.viewportRef.current.children.length, 0);
  assert.equal(motion.context.textRef.current.style.transform, 'translate3d(-360px, 0, 0)');
  assert.equal(motion.frames.size, 0);
});

test('layout reset cancels the old fold and stale animation frames cannot overwrite the new page', () => {
  const motion = readerMotion();
  motion.run('turnPage(1)');
  const turn = motion.context.pageTurnRef.current;
  const staleFrame = [...motion.frames.values()][0];
  motion.run('selectPage(2, false)');
  staleFrame(500);
  assert.equal(turn.layer.removed, true);
  assert.equal(motion.context.pageTurnRef.current, null);
  assert.equal(motion.frames.size, 0);
  assert.equal(motion.context.textRef.current.style.transform, 'translate3d(-720px, 0, 0)');
  assert.equal(motion.state.turning, false);
});

test('switching to reduced motion during a fold completes it without leaving a locked reader', () => {
  const motion = readerMotion();
  motion.run('turnPage(1)');
  motion.media.matches = true;
  motion.advance(100);
  assert.equal(motion.context.pageTurnRef.current, null);
  assert.equal(motion.state.turning, false);
  assert.equal(motion.frames.size, 0);
});

test('loading or unavailable content never starts a page animation or saves a new page', () => {
  const motion = readerMotion();
  motion.context.ready = false;
  motion.run('turnPage(1)');
  assert.equal(motion.context.pageTurnRef.current, null);
  assert.deepEqual(motion.state.saved, []);
  assert.equal(motion.frames.size, 0);
});
