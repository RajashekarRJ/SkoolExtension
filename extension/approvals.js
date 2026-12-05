const approvalAlarm = 'membership-approvals-hourly';
const approvalProbeAlarm = 'membership-approval-progress';
const approvalHour = 60 * 60 * 1000;
let approvalTimer;

async function scheduleApprovalChecks() {
  const records = (await chrome.storage.local.get('membershipRequests')).membershipRequests || {};
  const pending = Object.values(records).filter(record => record.status === 'pending');
  if (!pending.length) { await chrome.alarms.clear(approvalAlarm); return; }
  await chrome.alarms.create(approvalAlarm, {
    when: Math.max(Date.now() + 60000, Math.min(...pending.map(record => record.nextCheckAt || 0))),
    periodInMinutes: 60
  });
}

async function rememberPendingMembership(entry) {
  const records = (await chrome.storage.local.get('membershipRequests')).membershipRequests || {};
  if (records[entry.slug]?.id === entry.id) return;
  records[entry.slug] = { ...entry, status: 'pending', requestedAt: entry.updatedAt || Date.now(),
    nextCheckAt: Date.now() + approvalHour, lastCheckedAt: null };
  await chrome.storage.local.set({ membershipRequests: records });
  await scheduleApprovalChecks();
}

async function applyApprovedMembership(record, count = true) {
  const saved = await chrome.storage.session.get(['panel:entries', 'panel:totals']);
  const entries = saved['panel:entries'] || [];
  const previous = entries.find(entry => entry.id === record.id);
  const totals = saved['panel:totals'] || { joined: entries.filter(entry => entry.status === 'joined').length,
    pending: entries.filter(entry => entry.status === 'pending').length };
  if (count && previous?.status !== 'joined') totals.joined++;
  if (previous?.status === 'pending') totals.pending = Math.max(0, totals.pending - 1);
  const entry = { ...record, ...previous, tabId: record.tabId, status: 'joined', approvedAt: record.approvedAt, updatedAt: Date.now() };
  await chrome.storage.session.set({ 'panel:entries': [entry, ...entries.filter(item => item.id !== entry.id)].slice(0, 25),
    'panel:totals': totals });
}

// Read membership controls only. The approval checker never clicks Join or Post.
function readMembershipApproval(slug) {
  if (location.hostname !== 'www.skool.com' && location.hostname !== 'skool.com') return 'unknown';
  if (/^\/(?:login|signup)(?:\/|$)/.test(location.pathname)) return 'signin';
  if (location.pathname.replace(/\/$/, '') !== '/' + slug || document.readyState === 'loading') return 'unknown';
  const visible = element => element.getClientRects().length && getComputedStyle(element).visibility !== 'hidden';
  const labels = [...document.querySelectorAll('button,a[href],[role=button]')].filter(visible)
    .map(element => (element.innerText || element.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' '));
  if (labels.some(label => /^membership pending$/i.test(label)) ||
      [...document.querySelectorAll('h1,h2,h3,[role=heading]')].some(element => visible(element) && /^membership pending$/i.test(element.innerText.trim()))) return 'pending';
  if (labels.some(label => /^(?:join group|request to join|join for free)$/i.test(label))) return 'not-approved';
  if (labels.some(label => /^settings$/i.test(label))) return 'approved';
  if ([...document.querySelectorAll('[role=dialog],.skool-ui-base-modal')].some(element => visible(element) && /log in|sign up|create (?:your |an )?account/i.test(element.innerText))) return 'signin';
  return 'unknown';
}

async function scheduleApprovalProbe(probe) {
  await chrome.alarms.create(approvalProbeAlarm, { when: Math.min(probe.until, Date.now() + 30000) });
  clearTimeout(approvalTimer);
  approvalTimer = setTimeout(() => { queue = queue.then(checkApprovalProbe).catch(recoverAutomationError); }, 3000);
}

async function finishApprovalProbe(probe, result, resume = true, restore = true) {
  const current = (await chrome.storage.session.get('approval:probe'))['approval:probe'];
  if (current?.id !== probe.id) return;
  const records = (await chrome.storage.local.get('membershipRequests')).membershipRequests || {};
  let record = records[probe.slug];
  if (record?.id === probe.requestId && record.status === 'pending') {
    record = { ...record, lastCheckedAt: Date.now(), lastResult: result, nextCheckAt: Date.now() + approvalHour };
    if (result === 'approved') Object.assign(record, { status: 'approved', approvedAt: Date.now(), approvalPostDue: true, activityPending: true });
    records[probe.slug] = record;
    await chrome.storage.local.set({ membershipRequests: records });
    if (record.activityPending) {
      await applyApprovedMembership(record);
      records[probe.slug] = { ...record, activityPending: false };
      await chrome.storage.local.set({ membershipRequests: records });
    }
  }
  await chrome.storage.session.remove('approval:probe');
  clearTimeout(approvalTimer);
  await chrome.alarms.clear(approvalProbeAlarm);
  const tab = await chrome.tabs.get(probe.tabId).catch(() => null);
  const url = tab?.pendingUrl || tab?.url || '';
  const checkingPage = isSkoolUrl(url) && new URL(url).pathname.replace(/\/$/, '') === '/' + probe.slug || /^https:\/\/(?:www\.)?skool\.com\/(?:login|signup)(?:[/?#]|$)/.test(url);
  if (restore && tab && checkingPage) {
    await chrome.tabs.update(probe.tabId, { url: probe.returnUrl });
  }
  await scheduleApprovalChecks();
  if (!resume || !tab) return;
  if (restore && !checkingPage) {
    const batch = (await chrome.storage.session.get('panel:batch'))['panel:batch'];
    if (batch && !['paused', 'stopped'].includes(batch.status)) await pauseAutomation(batch, 'The runner navigated away during the approval check.');
    return;
  }
  if (await checkMembershipApprovals(probe.boundaryBatch || false)) return;
  if (probe.boundaryBatch) await advanceBatch(probe.boundaryBatch);
  else {
    const batch = (await chrome.storage.session.get('panel:batch'))['panel:batch'];
    if (batch && !['paused', 'stopped'].includes(batch.status) &&
        (await chrome.storage.local.get('autoJoinEnabled')).autoJoinEnabled !== false) await scheduleWake(Date.now() + 2000);
  }
}

async function checkApprovalProbe() {
  const probe = (await chrome.storage.session.get('approval:probe'))['approval:probe'];
  if (!probe) return;
  if (!await chrome.tabs.get(probe.tabId).catch(() => null)) return finishApprovalProbe(probe, 'interrupted');
  let result = 'unknown';
  try {
    const [snapshot] = await withDeadline(chrome.scripting.executeScript({ target: { tabId: probe.tabId },
      world: 'MAIN', func: readMembershipApproval, args: [probe.slug] }), 5000);
    result = snapshot?.result || 'unknown';
  } catch { /* Loading, navigation and offline pages are retried until the deadline. */ }
  if (result !== 'unknown' || Date.now() >= probe.until) return finishApprovalProbe(probe, result);
  await scheduleApprovalProbe(probe);
}

async function checkMembershipApprovals(boundaryBatch = false) {
  if ((await chrome.storage.session.get('approval:probe'))['approval:probe']) return true;
  const records = (await chrome.storage.local.get('membershipRequests')).membershipRequests || {};
  const record = Object.values(records).filter(item => item.status === 'pending' && (item.nextCheckAt || 0) <= Date.now())
    .sort((a, b) => (a.nextCheckAt || 0) - (b.nextCheckAt || 0))[0];
  if (!record) { await scheduleApprovalChecks(); return false; }
  const saved = await chrome.storage.session.get(['panel:batch', 'account:lookup']);
  const batch = saved['panel:batch'];
  const busy = batch && await chrome.storage.session.get(['join:' + batch.runnerTabId, 'post:' + batch.runnerTabId]);
  if (saved['account:lookup'] || busy && Object.values(busy).some(Boolean) || !boundaryBatch && ['running', 'posting'].includes(batch?.status)) {
    await scheduleApprovalChecks();
    return false;
  }
  const tab = await automationTab(false);
  if (!tab) { await scheduleApprovalChecks(); return false; }
  // A manual editor or sign-in form must remain intact while automation is paused.
  if (!boundaryBatch && ['paused', 'stopped'].includes(batch?.status)) {
    const [editor] = await withDeadline(chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () =>
      [...document.querySelectorAll('input,textarea,[contenteditable=true],form,[role=dialog],.skool-ui-base-modal')]
        .some(element => element.getClientRects().length && (element.matches('textarea,[contenteditable=true],form,[role=dialog],.skool-ui-base-modal,input[type=password]') || /title|email/i.test(element.getAttribute('placeholder') || ''))) })).catch(() => []);
    if (editor?.result || !editor) { await scheduleApprovalChecks(); return false; }
  }
  const probe = { id: crypto.randomUUID(), requestId: record.id, slug: record.slug, tabId: tab.id, returnUrl: tab.pendingUrl || tab.url,
    boundaryBatch: typeof boundaryBatch === 'object' ? boundaryBatch : null, singleTab: true, until: Date.now() + 60000 };
  await chrome.storage.session.set({ 'approval:probe': probe });
  await scheduleApprovalProbe(probe);
  await withDeadline(chrome.tabs.update(tab.id, { url: 'https://www.skool.com/' + record.slug })).catch(() => {});
  return true;
}

async function tryApprovedCommunityPost(batch) {
  if (batch.nextJoinAt > Date.now()) return false;
  const settings = await chrome.storage.local.get(['membershipRequests', 'autoJoinEnabled', 'postDraft']);
  if (settings.autoJoinEnabled === false || !settings.postDraft?.enabled || !settings.postDraft.body?.trim()) return false;
  const record = Object.values(settings.membershipRequests || {}).find(item => item.status === 'approved' && item.approvalPostDue);
  if (!record) return false;
  await applyApprovedMembership({ ...record, tabId: batch.runnerTabId }, false);
  const next = { ...batch, currentSlug: record.slug, visited: [...new Set([...(batch.visited || []), record.slug])] };
  const started = await startCommunityPost(next, { ...record, batchId: batch.id, existing: true, approvalConfirmed: true, steps: record.steps || [] });
  const records = (await chrome.storage.local.get('membershipRequests')).membershipRequests || {};
  if (records[record.slug]?.id === record.id) {
    records[record.slug] = { ...records[record.slug], approvalPostDue: false };
    await chrome.storage.local.set({ membershipRequests: records });
  }
  return started;
}

async function initializeApprovals() {
  // Migrate pending requests still visible from the previous version.
  const entries = (await chrome.storage.session.get('panel:entries'))['panel:entries'] || [];
  const known = new Set(Object.keys((await chrome.storage.local.get('membershipRequests')).membershipRequests || {}));
  for (const entry of entries) if (entry.status === 'pending' && !known.has(entry.slug)) {
    await rememberPendingMembership(entry);
    known.add(entry.slug);
  }
  const records = (await chrome.storage.local.get('membershipRequests')).membershipRequests || {};
  for (const record of Object.values(records)) if (record.activityPending) {
    await applyApprovedMembership(record);
    records[record.slug] = { ...record, activityPending: false };
  }
  await chrome.storage.local.set({ membershipRequests: records });
  await scheduleApprovalChecks();
  const probe = (await chrome.storage.session.get('approval:probe'))['approval:probe'];
  if (probe && !probe.singleTab) {
    await chrome.storage.session.remove('approval:probe');
    const batch = (await chrome.storage.session.get('panel:batch'))['panel:batch'];
    if (probe.tabId !== batch?.runnerTabId) await chrome.tabs.remove(probe.tabId).catch(() => {});
    await checkMembershipApprovals();
  } else if (probe) await checkApprovalProbe();
  else await checkMembershipApprovals();
}
