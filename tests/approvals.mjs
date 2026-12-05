import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const sources = await Promise.all(['approvals', 'posting'].map(name => readFile(new URL('../extension/' + name + '.js', import.meta.url), 'utf8')));
function fixture() {
  let now = 1800000000000, tabId = 50, result = 'unknown';
  const local = {}, session = {}, alarms = new Map(), tabs = new Map([[1,{id:1,url:'https://www.skool.com/',active:true}]]), advances = [], scripts = [], timers = new Map();
  const copy = value => structuredClone(value);
  const storage = data => ({
    async get(keys) { return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter(key => key in data).map(key => [key, copy(data[key])])); },
    async set(values) { Object.assign(data, copy(values)); }, async remove(key) { delete data[key]; }
  });
  const world = vm.createContext({
    URL, crypto: globalThis.crypto, TextEncoder, Uint8Array, console,
    Date: class extends Date { static now() { return now; } },
    setTimeout(fn, delay) { timers.set(fn, delay); return fn; }, clearTimeout(fn) { timers.delete(fn); },
    withDeadline: promise => promise, ensureRecoveryAlarm: async () => {}, scheduleWake: async () => {},
    checkpointRun: async () => {},
    advanceBatch: async batch => advances.push(copy(batch)),
    automationTab: async () => [...tabs.values()][0] || null,
    isSkoolUrl: url => /^https:\/\/(?:www\.)?skool\.com\//.test(url),
    chrome: {
      storage: { local: storage(local), session: storage(session) },
      alarms: { async create(name, value) { alarms.set(name, copy(value)); }, async clear(name) { alarms.delete(name); } },
      tabs: {
        async create(values) { const tab = { ...values, id: ++tabId }; tabs.set(tab.id, tab); return tab; },
        async get(id) { if (!tabs.has(id)) throw Error('Missing tab'); return copy(tabs.get(id)); },
        async update(id, values) { Object.assign(tabs.get(id), values); }, async remove(id) { tabs.delete(id); }
      },
      scripting: { async executeScript(options) { scripts.push(options.target.tabId); return [{ result }]; } }
    }
  });
  for (const source of sources) vm.runInContext(source, world);
  vm.runInContext('let queue = Promise.resolve()', world);
  const entry = { id: 'request-1', tabId: 1, slug: 'example', status: 'pending', steps: ['join', 'submit'], startedAt: now - 10000, updatedAt: now };
  world.entry = entry;
  return { local, session, alarms, tabs, advances, scripts, entry,
    get now() { return now; }, advance(ms) { now += ms; }, result(value) { result = value; },
    run(code) { return vm.runInContext(code, world); } };
}
const hour = 3600000;
{
  const f = fixture();
  await f.run('rememberPendingMembership(entry)');
  assert.equal(f.local.membershipRequests.example.nextCheckAt, f.now + hour);
  assert.equal(f.alarms.get('membership-approvals-hourly').periodInMinutes, 60);
  assert.equal(f.alarms.get('membership-approvals-hourly').when, f.now + hour);
  await f.run('checkMembershipApprovals()');
  assert.equal(f.session['approval:probe'], undefined, 'Do not check or resubmit a fresh pending request immediately');
  f.advance(hour);
  await f.run('checkMembershipApprovals()');
  const tab = [...f.tabs.values()][0];
  assert.equal(tab.id, 1, 'Approval checks reuse the single Skool tab');
  assert.equal(tab.url, 'https://www.skool.com/example');
  f.result('pending');
  await f.run('checkApprovalProbe()');
  assert.equal(f.local.membershipRequests.example.status, 'pending');
  assert.equal(f.local.membershipRequests.example.nextCheckAt, f.now + hour);
  assert.equal(f.tabs.size, 1, 'Keep the existing runner after every result');
  assert.equal(tab.url, 'https://www.skool.com/', 'Restore the page after the check');
  assert.equal(f.session['approval:probe'], undefined);
  f.session['panel:entries'] = [structuredClone(f.entry)];
  f.session['panel:totals'] = { joined: 0, pending: 1 };
  f.advance(hour);
  await f.run('checkMembershipApprovals()');
  f.result('approved');
  await f.run('checkApprovalProbe()');
  assert.equal(f.local.membershipRequests.example.status, 'approved');
  assert.equal(f.local.membershipRequests.example.approvalPostDue, true);
  assert.equal(f.session['panel:entries'][0].status, 'joined');
  assert.deepEqual(f.session['panel:totals'], { joined: 1, pending: 0 });
  assert.equal(f.alarms.has('membership-approvals-hourly'), false, 'Stop checking when no requests are pending');
  await f.run('initializeApprovals()');
  assert.equal(f.session['panel:totals'].joined, 1, 'Worker restart cannot count the approval twice');
  f.local.autoJoinEnabled = false;
  f.local.postDraft = { enabled: true, title: 'Hello', body: 'My saved draft' };
  const batch = { id: 'batch', runnerTabId: 1, mode: 'new', remaining: [], visited: [], status: 'scanning' };
  f.session['panel:batch'] = batch;
  f.tabs.set(1, { id: 1, url: 'https://www.skool.com/' });
  assert.equal(await f.run('tryApprovedCommunityPost(' + JSON.stringify(batch) + ')'), false, 'Read-only checks do not bypass Pause');
  assert.equal(f.local.membershipRequests.example.approvalPostDue, true);
  f.local.autoJoinEnabled = true;
  f.local.membershipRequests.example.tabId = 99;
  f.local.membershipRequests.example.steps = [];
  f.session['panel:entries'][0].tabId = 99;
  assert.equal(await f.run('tryApprovedCommunityPost(' + JSON.stringify({ ...batch, nextJoinAt: f.now + 30000 }) + ')'), false, 'Approval posting respects the inter-community break');
  assert.equal(await f.run('tryApprovedCommunityPost(' + JSON.stringify(batch) + ')'), true, 'Confirmed approval can publish even if the original request was made manually');
  assert.equal(f.session['post:1'].slug, 'example');
  assert.equal(f.session['post:1'].body, 'My saved draft');
  assert.equal(f.session['panel:batch'].mode, 'new', 'Do not change the selected posting mode');
  assert.equal(f.session['panel:entries'][0].tabId, 1, 'Approval posting uses the active runner in activity links');
  assert.equal(f.local.membershipRequests.example.approvalPostDue, false);
  assert.equal(await f.run('tryApprovedCommunityPost(' + JSON.stringify(batch) + ')'), false, 'Approval is queued only once');
  f.session['panel:entries'] = [{ ...f.entry, id: 'outdated-request' }];
  await f.run('initializeApprovals()');
  assert.equal(f.local.membershipRequests.example.id, 'request-1', 'Migrating stale activity cannot replace a newer request or approval');
}
for (const outcome of ['signin', 'not-approved', 'unknown', 'interrupted']) {
  const f = fixture();
  await f.run('rememberPendingMembership(entry)');
  f.advance(hour);
  await f.run('checkMembershipApprovals()');
  f.result(outcome);
  if (outcome === 'unknown') f.advance(60001);
  if (outcome === 'interrupted') f.tabs.clear();
  await f.run('checkApprovalProbe()');
  assert.equal(f.local.membershipRequests.example.status, 'pending', outcome + ' must not be counted as approval');
  assert.equal(f.local.membershipRequests.example.approvalPostDue, undefined);
  assert.equal(f.local.membershipRequests.example.nextCheckAt, f.now + hour);
}
{
  const f = fixture();
  f.session['panel:entries'] = [f.entry];
  await f.run('initializeApprovals()');
  assert.ok(f.local.membershipRequests.example, 'Migrate requests from the old recent-activity list');
  f.session['panel:entries'] = [];
  f.alarms.clear();
  f.advance(hour);
  await f.run('initializeApprovals()');
  assert.equal(f.tabs.size, 1, 'Browser restart restores the alarm and checks overdue persisted requests');
  f.result('approved');
  await f.run('initializeApprovals()');
  assert.equal(f.local.membershipRequests.example.status, 'approved', 'Worker restart resumes an in-flight approval check');
}
{
  const f = fixture();
  await f.run('rememberPendingMembership(entry)');
  f.advance(hour);
  f.session['panel:batch'] = { id:'active',runnerTabId:1,status:'running' };
  f.session['join:1'] = { id:'joining' };
  await f.run('checkMembershipApprovals()');
  assert.equal(f.session['approval:probe'], undefined, 'Due checks cannot navigate away from an active join');
  assert.equal(f.tabs.get(1).url,'https://www.skool.com/');
  delete f.session['join:1'];
  const boundary = {id:'active',runnerTabId:1,status:'running',nextJoinAt:f.now+45000};
  await f.run('checkMembershipApprovals('+JSON.stringify(boundary)+')');
  f.result('pending');
  await f.run('checkApprovalProbe()');
  assert.equal(f.advances[0].nextJoinAt,boundary.nextJoinAt,'Checks at the task boundary preserve the exact cooldown');
  assert.equal(f.tabs.size,1);
}
console.log('pass: hourly approval schedule, persistent pending requests, restart, single-tab checks/restoration, active-task deferral, uncertainty, cooldown and approved posting queue');
{
  const f = fixture();
  await f.run('rememberPendingMembership(entry)');
  f.advance(hour);
  await f.run('checkMembershipApprovals({id:"closing",runnerTabId:1,status:"cooldown",nextJoinAt:Date.now()+45000})');
  f.tabs.clear();
  await f.run('checkApprovalProbe()');
  assert.equal(f.advances.length,0,'Closing the shared tab during a check must not restart the runner');
}
