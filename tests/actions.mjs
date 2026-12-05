import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../extension/actions.js', import.meta.url), 'utf8');
for (const random of [0, 0.999999]) {
  const timers = [];
  const world = vm.createContext({
    location: { href: 'https://www.skool.com/example' }, chrome: { runtime: { id: 'test' } },
    getComputedStyle: () => ({ visibility: 'visible' }), Math: { random: () => random, floor: Math.floor },
    setTimeout: (callback, delay) => { timers.push({ callback, delay }); }
  });
  vm.runInContext(source, world);
  let run = {};
  const act = world.createPacedAction(() => run);
  const element = { isConnected: true, getClientRects: () => [1], matches: () => false };
  let clicks = 0;
  const pending = act(element, () => clicks++);
  assert.equal(clicks, 0, 'Never act immediately');
  assert.equal(timers[0].delay, random === 0 ? 1000 : 2000);
  timers.shift().callback();
  assert.equal(await pending, true);
  assert.equal(clicks, 1);
  const canceled = act(element, () => clicks++);
  run = null;
  timers.shift().callback();
  assert.equal(await canceled, false, 'Pausing during the wait cancels the action');
  assert.equal(clicks, 1);
  run = {};
  const navigated = act(element, () => clicks++);
  world.location.href = 'https://www.skool.com/another';
  timers.shift().callback();
  assert.equal(await navigated, false, 'Navigation during the wait cancels the action');
  assert.equal(clicks, 1);
}
console.log('pass: 1–2 second action delay; paused and navigating runs cannot click afterward');
