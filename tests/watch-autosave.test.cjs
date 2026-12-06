const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createWatchPageHarness } = require('./helpers/watch-page-harness.cjs');
const source = fs.readFileSync(require('node:path').join(__dirname, '../app/page.jsx'), 'utf8');

function functionSource(name) {
  const start = source.indexOf(`function ${name}(`);
  const indent = source.slice(source.lastIndexOf('\n', start) + 1, start).match(/^\s*/)[0];
  const end = `\n${indent}}`;
  return source.slice(start, source.indexOf(end, start) + end.length);
}

test('episode changes save immediately, accumulate rapid selections and save deselection', () => {
  const writes = [];
  const context = vm.createContext({
    selected: { id: 'show' }, isMovie: false, seasonNumber: '2', episodeCount: 5,
    episodes: Array.from({ length: 5 }, (_, i) => ({ episodeNumber: i + 1 })),
    checkedEpisodesRef: { current: new Set() }, setCheckedEpisodes() {}, setRatingStatus() {},
    todayKey: () => '2026-11-07', onCheckin: value => writes.push(JSON.parse(JSON.stringify(value))),
  });
  vm.runInContext(['toggleEpisode', 'toggleAllEpisodes', 'watchThroughEpisode', 'saveProgress'].map(functionSource).join('\n'), context);
  assert.equal(writes.length, 0);
  context.toggleEpisode(2);
  assert.deepEqual(writes.at(-1).episodes, [1, 2]);
  context.toggleEpisode(4);
  assert.deepEqual(writes.at(-1).episodes, [1, 2, 3, 4]);
  context.toggleEpisode(2);
  assert.deepEqual(writes.at(-1).episodes, [1, 3, 4]);
  context.watchThroughEpisode(3);
  assert.deepEqual(writes.at(-1).episodes, [1, 2, 3, 4]);
  context.toggleAllEpisodes();
  assert.deepEqual(writes.at(-1).episodes, [1, 2, 3, 4, 5]);
  context.toggleAllEpisodes();
  assert.deepEqual(writes.at(-1).episodes, []);
  assert.ok(writes.every(value => value.id === 'show' && value.season === 2 && value.mode === 'season-progress' && !('rating' in value)));
});

test('an older cloud response cannot overwrite a newer automatically saved progress', async () => {
  let release;
  const { context, state } = createWatchPageHarness({ consultations: [], watchCheckins: [] }, {
    onRead: current => current.reads === 1 ? new Promise(resolve => { release = resolve; }) : undefined,
  });
  context.session = context.currentSession.current;
  context.syncedCollections = ['consultations', 'watchCheckins'];
  context.cloudCollectionSaveRef = { current: {} };
  vm.runInContext(functionSource('persist'), context);
  const first = [{ id: 'show', seasonProgress: { 1: [1] }, updatedAt: 1 }];
  const second = [{ id: 'show', seasonProgress: { 1: [1, 2] }, updatedAt: 2 }];
  context.persist('consultations', first);
  context.persist('consultations', second);
  await new Promise(resolve => setImmediate(resolve));
  release();
  await vm.runInContext('cloudWriteQueue', context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.restored.length, 1);
  assert.deepEqual(state.restored[0].value[0].seasonProgress[1], [1, 2]);
  assert.deepEqual(state.local.consultations[0].seasonProgress[1], [1, 2]);
  assert.deepEqual(state.cloud.consultations[0].seasonProgress[1], [1, 2]);
});

test('cloud merging includes progress edited while the cloud snapshot is loading', async () => {
  let resolveCloud;
  const { context, state } = createWatchPageHarness({ consultations: [{ id: 'show', seasonProgress: { 1: [1] }, updatedAt: 1 }] }, {
    onRead: () => new Promise(resolve => { resolveCloud = resolve; }),
  });
  const pending = context.saveMergedCloudCollection(context.currentSession.current, 'consultations', state.local.consultations);
  await new Promise(resolve => setImmediate(resolve));
  state.local.consultations = [{ id: 'show', seasonProgress: { 1: [1, 2, 3] }, updatedAt: 3 }];
  resolveCloud();
  assert.deepEqual(JSON.parse(JSON.stringify((await pending)[0].seasonProgress[1])), [1, 2, 3]);
  assert.deepEqual(state.cloud.consultations[0].seasonProgress[1], [1, 2, 3]);
  assert.equal(state.writes.length, 1);
  assert.ok(state.writes[0].items.watchCheckins);
});
