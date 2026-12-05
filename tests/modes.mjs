import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const sources = await Promise.all(['modes', 'discovery'].map(name => readFile(new URL('../extension/' + name + '.js', import.meta.url), 'utf8')));
const session = {}, alarms = [], closed = [];
const world = vm.createContext({
  Date: class extends Date { static now() { return 1800000000000; } },
  setTimeout: () => 1, clearTimeout() {},
  checkpointRun: async () => {},
  chrome: { storage: { session: { async set(values) { Object.assign(session, structuredClone(values)); } } },
    alarms: { async create(name, value) { alarms.push({ name, ...structuredClone(value) }); } },
    tabs: { async remove(id) { closed.push(id); } } }
});
for (const source of sources) vm.runInContext(source, world);
const run = code => vm.runInContext(code, world);
const copy = value => JSON.parse(JSON.stringify(value));
for (const mode of ['new', 'joined', 'both']) assert.equal(run('communityMode(' + JSON.stringify(mode) + ')'), mode);
const initial = { mode: 'both', sourceMode: 'new', remaining: ['https://www.skool.com/new-two/about'], visited: ['new-one'],
  scannerTabId: 10, scanUrl: 'https://www.skool.com/discovery?p=2', scannerNeedsNext: true, scanSignature: 'page-2', sources: {
    joined: { remaining: ['https://www.skool.com/member-two'], visited: ['member-one'], scannerTabId: 20 }
  } };
world.batch = structuredClone(initial);
const joined = copy(run('switchBatchSource(batch)'));
assert.equal(joined.sourceMode, 'joined');
assert.deepEqual(joined.remaining, ['https://www.skool.com/member-two']);
assert.deepEqual(joined.visited, ['member-one']);
world.batch = joined;
const restored = copy(run('switchBatchSource(batch)'));
assert.equal(restored.sourceMode, 'new');
assert.deepEqual(restored.remaining, initial.remaining);
assert.deepEqual(restored.visited, initial.visited);
assert.equal(restored.scanSignature, 'page-2', 'Switching workflows must retain Discovery pagination');
assert.equal(restored.scannerNeedsNext, true);
assert.equal(restored.scanUrl, initial.scanUrl, 'Resume pagination in the shared tab');
world.batch = initial;
await run('rescheduleScan(batch, 60000)');
assert.equal(session['panel:batch'].sourceMode, 'joined', 'An empty or unavailable source yields to the other workflow');
assert.equal(alarms.at(-1).when, 1800000001000, 'Work in the other workflow does not wait through an empty-source retry');
const sleeping = { ...initial, scanAfter: 1800000030000, sources: { joined: { remaining: [], visited: [], scanAfter: 1800000045000 } } };
world.batch = sleeping;
await run('rescheduleScan(batch, 60000)');
assert.equal(alarms.at(-1).when, 1800000045000, 'Two empty sources sleep until the earliest retry');
world.batch = initial;
await run('closeBatchScanners(batch)');
assert.deepEqual(closed.sort(), [10, 20], 'Closing or replacing a run cleans up both scanner tabs');
world.batch = { mode: 'joined', remaining: ['existing'] };
assert.deepEqual(copy(run('switchBatchSource(batch)')), world.batch, 'Single-workflow preferences retain their behavior');
console.log('pass: combined selection, separate queues/visits/pagination, unavailable-source fallback, retry pacing and both scanner cleanup');
