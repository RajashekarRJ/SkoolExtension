import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const files = ['routes', 'discovery', 'posting', 'modes', 'recovery', 'approvals', 'single-tab', 'checkpoint', 'worker'];
const sources = await Promise.all(files.map(name => readFile(new URL('../extension/' + name + '.js', import.meta.url), 'utf8')));
const copy = value => structuredClone(value);
const now = 1800000000000;
async function fixture({ status = 'running', stage = 'draft', enabled = true } = {}) {
  const session = {}, local = { autoJoinEnabled: enabled }, alarms = new Map(), timers = new Map(), reloads = [], advances = [];
  const batch = { id: 'batch', runnerTabId: 1, scannerTabId: 2, currentSlug: 'example', status, remaining: [], visited: ['example'], mode: 'new' };
  const intent = { id: 'attempt', batchId: batch.id, slug: 'example', startedAt: now - 10000, until: now + 110000, steps: ['join'] };
  const job = { ...intent, tabId: 1, stage, until: now + 80000, historyKey: 'example:draft', draftKey: 'draft', title: 'Hello', body: 'Welcome' };
  session['panel:batch'] = copy(batch);
  session['panel:entries'] = [{ ...copy(intent), tabId: 1, status: 'joining' }];
  session[status === 'posting' ? 'post:1' : 'join:1'] = copy(status === 'posting' ? job : intent);
  const tabs = new Map([[1, { id: 1, url: 'https://www.skool.com/example', status: 'complete' }], [2, { id: 2, url: 'https://www.skool.com/discovery', status: 'complete' }]]);
  const storage = data => ({
    async get(keys) { return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter(key => key in data).map(key => [key, copy(data[key])])); },
    async set(values) { Object.assign(data, copy(values)); },
    async remove(keys) { for (const key of Array.isArray(keys) ? keys : [keys]) delete data[key]; }
  });
  const event = () => ({ addListener() {} });
  let healthy = true, scriptResult = { ready: true, signature: 'same', urls: [] }, timerId = 0;
  const scriptCalls = [];
  const world = vm.createContext({
    console, URL, TextEncoder, Uint8Array, crypto: globalThis.crypto,
    Date: class extends Date { static now() { return now; } },
    setTimeout(callback, delay) { timers.set(++timerId, { callback, delay }); return timerId; },
    clearTimeout(id) { timers.delete(id); }, importScripts() {},
    chrome: {
      sidePanel: { async setPanelBehavior() {} },
      storage: { session: storage(session), local: storage(local), onChanged: event() },
      alarms: { async get(name) { return alarms.get(name); }, async create(name, value) { alarms.set(name, copy(value)); }, async clear(name) { alarms.delete(name); }, onAlarm: event() },
      runtime: { getURL: path => 'chrome-extension://test/' + path, onMessage: event(), onInstalled: event(), onStartup: event() },
      action: { async setBadgeText() {}, async setBadgeBackgroundColor() {}, async setTitle() {} },
      tabs: {
        async query() { return [...tabs.values()].filter(tab => tab.url.startsWith('https://www.skool.com/')); },
        async get(id) { if (!tabs.has(id)) throw Error('Tab closed'); return copy(tabs.get(id)); },
        async reload(id) { reloads.push(id); }, async remove(id) { tabs.delete(id); },
        async update(id, values) { Object.assign(tabs.get(id), values); },
        async sendMessage() { return healthy; }, onRemoved: event()
      },
      scripting: { async executeScript(options) { scriptCalls.push(options); return [{ result: copy(scriptResult) }]; } }
    }
  });
  for (const source of sources) vm.runInContext(source, world);
  await vm.runInContext('queue', world);
  // Observe transitions while retaining the real recovery, message, posting and scanner code.
  world.recordAdvance = value => advances.push(copy(value));
  vm.runInContext('advanceBatch = async batch => recordAdvance(batch)', world);
  return { world, session, local, alarms, timers, tabs, reloads, advances, batch, intent, job, scriptCalls,
    healthy(value) { healthy = value; }, snapshot(value) { scriptResult = value; },
    run(code) { return vm.runInContext(code, world); } };
}

{
  const f = await fixture();
  assert.equal(f.alarms.get('automation-watchdog').periodInMinutes, 1);
  assert.equal(f.alarms.get('continue-joining').when, now + 2000, 'Worker restart restores a missing wakeup during a join');
  await f.run('continueLoop()');
  assert.equal(f.alarms.get('continue-joining').when, f.intent.until);
  delete f.session['join:1'];
  await f.run('continueLoop()');
  assert.equal(f.session['join:1'].id, f.intent.id, 'Recover missing intent from activity without creating a different attempt');
  f.session['join:1'].until = now - 1;
  await f.run('continueLoop()');
  assert.equal(f.session['join:1'].id, 'attempt', 'An expired join first retries the same community and attempt');
  assert.equal(f.session['join:1'].attemptRetries, 1);
  f.session['join:1'].until = now - 1;
  f.session['join:1'].attemptRetries = 2;
  await f.run('continueLoop()');
  assert.equal(f.session['join:1'], undefined);
  assert.equal(f.advances.length, 1, 'An expired join must release the queue');
}
{
  const f = await fixture();
  f.healthy(false);
  Object.assign(f.tabs.get(1), { url: 'about:blank', pendingUrl: 'https://www.skool.com/example', status: 'loading' });
  await f.run('continueLoop()');
  assert.equal(f.reloads.length, 0, 'A slow uncommitted community navigation must not be canceled by recovery');
  Object.assign(f.tabs.get(1), { url: 'https://www.skool.com/example', pendingUrl: '', status: 'complete' });
  await f.run('continueLoop()');
  assert.deepEqual(f.reloads, [1], 'A missing content runner reloads its existing tab');
  await f.run('continueLoop()');
  assert.equal(f.reloads.length, 1, 'Recovery has a grace period instead of a reload loop');
  f.session['join:1'].lastRecoveryAt = now - 20000;
  f.session['join:1'].recoveries = 2;
  f.session['join:1'].attemptRetries = 2;
  await f.run('continueLoop()');
  assert.equal(f.advances.length, 1, 'Repeatedly broken pages cannot block the whole queue');
  const slow = await fixture();
  slow.healthy(false);
  Object.assign(slow.tabs.get(1), { url: 'about:blank', pendingUrl: 'https://www.skool.com/example', status: 'loading' });
  slow.session['join:1'].startedAt = now - 40000;
  await slow.run('continueLoop()');
  assert.equal(slow.tabs.get(1).url, 'https://www.skool.com/example', 'Repairing a stuck uncommitted load preserves the intended destination');
  assert.equal(slow.reloads.length, 0);
}
{
  const f = await fixture({ status: 'posting', stage: 'submitting' });
  f.session['post:1'].until = now - 1;
  await f.run('continueLoop()');
  assert.equal(f.local.postHistory['example:draft'].status, 'unconfirmed', 'Uncertain submissions stay protected from duplicate posts');
  assert.equal(f.session['post:1'], undefined);
  assert.equal(f.advances.length, 1);
  const wait = f.advances[0].nextJoinAt - now;
  assert.ok(wait >= 30000 && wait <= 60000, 'Recovery preserves the required break');
}
{
  const f = await fixture();
  const stale = await f.run("handle({type:'stop',reason:'user',intentId:'old-attempt'},{tab:{id:1},frameId:0,url:'https://www.skool.com/example'})");
  assert.equal(stale, false);
  assert.equal(f.local.autoJoinEnabled, true, 'An old page cannot pause a new join');
  assert.equal(f.session['join:1'].id, 'attempt');
  await f.run("handle({type:'read'},{tab:{id:1},frameId:0,url:'https://www.skool.com/discovery'})");
  assert.equal(f.local.autoJoinEnabled, true, 'An unarmed Discovery document does not cancel card selection');
  const p = await fixture({ status: 'posting' });
  await p.run("handlePost({type:'finishPost',jobId:'old-attempt',status:'failed'},{tab:{id:1},url:'https://www.skool.com/example'})");
  assert.equal(p.session['post:1'].id, 'attempt', 'An old post script cannot finish a newer job');
  await f.run("handle({type:'stop',reason:'user',intentId:'attempt'},{tab:{id:1},frameId:0,url:'https://www.skool.com/example'})");
  assert.equal(f.local.autoJoinEnabled, true, 'Taking over a form must leave continuous automation enabled');
  assert.equal(f.session['panel:batch'].status, 'paused');
  assert.ok(f.alarms.has('automation-watchdog'), 'A manual step keeps the resume watchdog');
  assert.equal(f.advances.length, 0);
  await p.run("handlePost({type:'pausePost',jobId:'attempt'},{tab:{id:1},url:'https://www.skool.com/example'})");
  assert.equal(p.local.autoJoinEnabled, true, 'Taking over the composer waits without disabling the setting');
  assert.equal(p.session['post:1'], undefined);
  assert.equal(p.advances.length, 0);
}
{
  const f = await fixture();
  f.tabs.get(1).url = 'https://www.skool.com/login';
  await f.run('continueLoop()');
  assert.equal(f.local.autoJoinEnabled, true);
  assert.match(f.session['panel:batch'].pauseReason, /sign-in/);
  await f.run('continueLoop()');
  assert.equal(f.reloads.length, 0, 'Sign-in and explicit pauses are never bypassed');
  const closed = await fixture();
  closed.tabs.delete(1);
  await closed.run('continueLoop()');
  assert.equal(closed.session['panel:batch'].status, 'stopped');
  assert.equal(closed.alarms.size, 0, 'A closed runner stops without leaving a busy watchdog');
  const closedPost = await fixture({ status: 'posting', stage: 'submitting' });
  closedPost.tabs.delete(1);
  await closedPost.run('continueLoop()');
  assert.equal(closedPost.local.postHistory['example:draft'].status, 'unconfirmed');
  assert.equal(closedPost.advances.length, 0, 'A missed close event must not restart or replay a submitted post');
  const navigated = await fixture();
  navigated.tabs.get(1).url = 'https://www.skool.com/different-community';
  await navigated.run('continueLoop()');
  assert.equal(navigated.local.autoJoinEnabled, true);
  assert.equal(navigated.tabs.get(1).url,'https://www.skool.com/example/about','A site redirect returns to the same community instead of disabling automation');
  const external = await fixture();
  external.tabs.get(1).url = 'https://example.test/';
  await external.run('continueLoop()');
  assert.equal(external.local.autoJoinEnabled,true,'Navigating outside Skool waits without disabling the setting');
  await external.run('continueLoop()');
  assert.equal(external.tabs.get(1).url,'https://example.test/','Waiting must not take over an unrelated page');
}
{
  const f = await fixture({ status: 'scanning' });
  f.tabs.get(1).url = 'https://www.skool.com/discovery?lang=english&pr=free&srt=trending';
  Object.assign(f.session['panel:batch'], { advancePending: true, scanSignature: 'same', advanceStartedAt: now - 20000 });
  await f.run('continueLoop()');
  assert.equal(f.session['panel:batch'].scannerNeedsNext, true, 'A Next click that does nothing is retried');
  Object.assign(f.session['panel:batch'], { scannerNeedsNext: false, advancePending: true, advanceRetries: 2, advanceStartedAt: now - 20000 });
  await f.run('continueLoop()');
  assert.deepEqual(f.reloads, [1], 'Repeatedly stalled pagination reloads the same runner');
  assert.deepEqual(f.session['panel:batch'].visited, ['example'], 'Scanner recovery preserves attempted communities');
}
{
  const f = await fixture();
  const pending = f.run('withDeadline(new Promise(() => {}), 1234).then(()=>false,error=>error.message)');
  [...f.timers.values()].find(timer => timer.delay === 1234).callback();
  assert.match(await pending, /timed out/, 'A hung browser operation releases the queue');
}
console.log('pass: worker restart, missing intents, join/post deadlines, bounded reload, stale messages, pause/close, pagination, and browser-operation timeout');
{
  const f = await fixture();
  assert.equal((await f.run('automationTab()')).id, 1, 'Reuse the existing Skool runner');
  await f.run("scanInRunner({runnerTabId:1},'https://www.skool.com/discovery?p=2')");
  assert.equal(f.tabs.get(1).url, 'https://www.skool.com/discovery?p=2');
  assert.equal(await f.run('prepareAccountEmail({runnerTabId:1})'), true);
  assert.equal(f.tabs.get(1).url, 'https://www.skool.com/settings?t=account');
  f.healthy('member@example.test');
  await f.run('checkAccountLookup()');
  assert.equal(f.session['account:email'].value, 'member@example.test');
  assert.equal(f.tabs.get(1).url, 'https://www.skool.com/discovery?p=2', 'Account lookup restores the same tab and exact catalog page');
  assert.equal(f.session['account:lookup'], undefined);
  assert.equal(await f.run('prepareAccountEmail({runnerTabId:1})'), false, 'Reuse the account email during the session');
  assert.equal(f.tabs.size, 1, 'Scanning and account lookup never create another tab');
}
console.log('pass: single existing tab for scanning, account email preflight, exact-page restoration and cached lookup');
{
  const f = await fixture();
  Object.assign(f.session['panel:batch'], { mode:'both',sourceMode:'new',remaining:['https://www.skool.com/next/about'],scanUrl:'https://www.skool.com/discovery?p=3',
    sources:{joined:{remaining:['https://www.skool.com/member'],visited:['visited-member']}} });
  f.session['account:email']={value:'private-email@example.test'};
  await f.run('checkpointRun()');
  assert.ok(!JSON.stringify(f.local.runCheckpoint).includes('private-email@example.test'),'Account email must not enter durable checkpoints');
  for(const key of Object.keys(f.session)) delete f.session[key];
  await f.run('initializeRecovery()');
  assert.equal(f.session['panel:batch'].id,'batch');
  assert.deepEqual(f.session['panel:batch'].remaining,['https://www.skool.com/next/about']);
  assert.deepEqual(f.session['panel:batch'].sources.joined.remaining,['https://www.skool.com/member']);
  assert.equal(f.session['panel:batch'].scanUrl,'https://www.skool.com/discovery?p=3');
  assert.equal(f.session['join:1'].id,'attempt','Loss of the entire session resumes the same attempt');
  assert.equal(await f.run("handle({type:'stop',intentId:'attempt',intentGeneration:0,reason:'user'},{tab:{id:1},frameId:0,url:'https://www.skool.com/example'})"),false);
  assert.equal(f.local.autoJoinEnabled,true,'A stale document from the previous generation cannot pause the recovered attempt');
  assert.deepEqual(f.session['join:1'].retryUiSteps,['join','plan']);
  assert.equal(f.tabs.size,1,'Persistent recovery reuses the existing tab');
}
{
  const f = await fixture({status:'posting'});
  f.session['panel:batch'].remaining=['https://www.skool.com/after-this/about'];
  await f.run('checkpointRun()');
  // A crash between recording the submit claim and updating the checkpoint.
  f.local.postHistory={'example:draft':{id:'attempt',status:'submitting'}};
  for(const key of Object.keys(f.session)) delete f.session[key];
  await f.run('initializeRecovery()');
  assert.equal(f.session['post:1'].stage,'submitting');
  assert.equal(f.session['post:1'].body,'Welcome');
  assert.equal(await f.run("handlePost({type:'beginPostSubmit',jobId:'attempt'},{tab:{id:1},url:'https://www.skool.com/example'})"),false,'A recorded submit claim must never be replayed after a crash');
  assert.equal(f.scriptCalls.length,0);
  assert.deepEqual(f.session['panel:batch'].remaining,['https://www.skool.com/after-this/about']);
}
{
  const f = await fixture({status:'cooldown'});
  f.session['panel:batch'].nextJoinAt=now+45000;
  delete f.session['join:1'];
  await f.run('checkpointRun()');
  for(const key of Object.keys(f.session)) delete f.session[key];
  await f.run('(async()=>{await initializeRecovery();await startAutomaticLoop();})()');
  assert.equal(f.session['panel:batch'].nextJoinAt,now+45000);
  assert.equal(f.alarms.get('continue-joining').when,now+45000,'A restored run keeps the exact inter-community deadline');
}
{
  const f = await fixture({status:'posting'});
  f.session['post:1'].until=now-1;
  await f.run('continueLoop()');
  assert.equal(f.session['post:1'].id,'attempt');
  assert.equal(f.session['post:1'].body,'Welcome');
  assert.equal(f.session['post:1'].attemptRetries,1,'A stalled unsubmitted draft retries in the same community');
  assert.equal(f.advances.length,0);
}
{
  const f = await fixture();
  f.session['join:1'].steps=['join','plan','submit'];
  f.healthy(false);
  await f.run('continueLoop()');
  f.snapshot(true);
  assert.equal(await f.run("handle({type:'step',intentId:'attempt',name:'join'},{tab:{id:1},frameId:0,url:'https://www.skool.com/example/about'})"),true,'Recovered joins can reopen the free membership UI');
  assert.equal(await f.run("handle({type:'step',intentId:'attempt',name:'join'},{tab:{id:1},frameId:0,url:'https://www.skool.com/example/about'})"),false,'A UI recovery step is consumed once');
  assert.equal(await f.run("handle({type:'step',intentId:'attempt',name:'submit'},{tab:{id:1},frameId:0,url:'https://www.skool.com/example/about'})"),false,'An uncertain membership submission is not repeated');
}
{
  const f = await fixture({status:'paused'});
  await f.run('initializeRecovery()');
  assert.equal(f.session['panel:batch'].status,'running','An unexplained legacy pause with automation enabled resumes automatically');
  const manual = await fixture({status:'paused'});
  manual.local.autoJoinEnabled=false;
  manual.session['panel:batch'].status='paused';
  manual.session['panel:batch'].pauseReason='Paused by you.';
  await manual.run('checkpointRun()');
  for(const key of Object.keys(manual.session)) delete manual.session[key];
  await manual.run('initializeRecovery()');
  assert.equal(manual.session['panel:batch'].status,'paused');
  assert.equal(manual.local.autoJoinEnabled,true,'A saved disabled preference migrates to always enabled');
  assert.ok(manual.alarms.has('automation-watchdog'),'A waiting manual step remains eligible for automatic resume');
}
{
  const f = await fixture({enabled:false});
  assert.equal(f.local.autoJoinEnabled,true,'Worker startup repairs an old disabled preference');
  await f.run("(async()=>pauseAutomation((await chrome.storage.session.get('panel:batch'))['panel:batch'],'Waiting for sign-in.'))()");
  await f.run('startAutomaticLoop()');
  assert.equal(f.session['panel:batch'].id,'batch','Startup must preserve a waiting run instead of replacing its queue');
  f.session['panel:batch'].resumeAfter=now-1;
  f.tabs.get(1).url='https://www.skool.com/login';
  f.snapshot(true);
  await f.run('continueLoop()');
  assert.equal(f.session['panel:batch'].status,'paused','Never navigate away from sign-in');
  f.tabs.get(1).url='https://www.skool.com/discovery';
  f.snapshot(false);
  await f.run('continueLoop()');
  assert.equal(f.session['panel:batch'].status,'paused','Keep waiting for a manual editor');
  f.snapshot(true);
  await f.run('continueLoop()');
  assert.equal(f.session['panel:batch'].status,'running');
  assert.equal(f.session['join:1'].id,'attempt','Sign-in resumes the same community and intent');
  assert.equal(f.session['join:1'].generation,1);
  assert.equal(f.tabs.get(1).url,'https://www.skool.com/example/about');
  assert.equal(f.advances.length,0);
  const manual = await fixture();
  await manual.run("(async()=>pauseAutomation((await chrome.storage.session.get('panel:batch'))['panel:batch'],'Waiting for editor.'))()");
  delete manual.session['join:1'];
  manual.session['panel:batch'].resumeAfter=now-1;
  manual.snapshot(true);
  await manual.run('continueLoop()');
  assert.equal(manual.advances.length,1,'Closing a manual editor resumes the remaining queue');
  const cooldown = await fixture({status:'cooldown'});
  delete cooldown.session['join:1'];
  cooldown.session['panel:batch'].nextJoinAt=now+45000;
  await cooldown.run("(async()=>pauseAutomation((await chrome.storage.session.get('panel:batch'))['panel:batch'],'Waiting for editor.'))()");
  cooldown.session['panel:batch'].resumeAfter=now-1;
  cooldown.snapshot(true);
  await cooldown.run('continueLoop()');
  assert.equal(cooldown.advances[0].status,'cooldown','Resuming retains the source-switch boundary');
  assert.equal(cooldown.advances[0].nextJoinAt,now+45000,'Resuming retains the original cooldown');
}
{
  const f = await fixture();
  f.world.console={...console,error(){}};
  await f.run("recoverAutomationError(new Error('temporary failure'))");
  assert.equal(f.session['join:1'].id,'attempt');
  assert.equal(f.local.runCheckpoint.base['panel:batch'].lastError,'temporary failure');
  assert.equal(f.alarms.get('continue-joining').when,now+5000);
  f.session['panel:batch'].status='paused';
  delete f.session['panel:batch'].pauseReason;
  await f.run("recoverAutomationError(new Error('interrupted transition'))");
  assert.equal(f.session['panel:batch'].status,'running','An exception during a transitional pause must resume the saved active task');
}
console.log('pass: durable recovery, source queues, exact cooldown, safe retries, submit claims, always-enabled migration, waiting editors and automatic resume');
