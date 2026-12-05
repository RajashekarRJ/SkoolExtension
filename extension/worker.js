importScripts('routes.js', 'discovery.js', 'posting.js', 'modes.js', 'recovery.js', 'approvals.js', 'single-tab.js', 'checkpoint.js');

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);

function newIntent(slug, batchId) {
  return { id: crypto.randomUUID(), batchId, slug, startedAt: Date.now(), until: Date.now() + 120000, steps: [] };
}

async function startAutomaticLoop(restore = false) {
  const store = chrome.storage.session;
  const settings = await chrome.storage.local.get(['autoJoinEnabled', 'communityMode', 'postDraft']);
  if (settings.autoJoinEnabled === false) return false;
  if ((await store.get(['approval:probe', 'account:lookup']))['approval:probe'] || (await store.get('account:lookup'))['account:lookup']) return true;
  await ensureRecoveryAlarm();
  const mode = communityMode(settings.communityMode);
  const draftKey = await draftFingerprint(settings.postDraft);
  const existing = (await store.get('panel:batch'))['panel:batch'];
  const samePlan = existing && communityMode(existing.mode) === mode && (mode === 'new' || existing.draftKey === draftKey);
  if (existing?.status === 'paused' && existing.pauseReason &&
      await chrome.tabs.get(existing.runnerTabId).catch(() => null)) {
    await scheduleWake(Date.now() + 2000);
    return true;
  }
  if (samePlan && ['running', 'scanning', 'cooldown', 'posting'].includes(existing.status) &&
      await chrome.tabs.get(existing.runnerTabId).catch(() => null)) {
    if (existing.status === 'running') await scheduleWake(Date.now() + 2000);
    if (restore && existing.status === 'scanning') await scheduleScan(existing);
    if (existing.status === 'cooldown') await scheduleWake(existing.nextJoinAt);
    if (existing.status === 'posting') await scheduleWake(Date.now() + 1000);
    return true;
  }
  await chrome.alarms.clear(loopAlarm);
  if (existing) {
    const post = (await store.get('post:' + existing.runnerTabId))['post:' + existing.runnerTabId];
    if (post) {
      await store.set({ 'panel:batch': { ...existing, status: 'stopped' } });
      await finishCommunityPost(post, post.stage === 'submitting' ? 'unconfirmed' : 'skipped', 'Posting interrupted.');
    }
    const key = 'join:' + existing.runnerTabId;
    const interrupted = (await store.get(key))[key];
    await store.remove(key);
    if (interrupted) {
      await saveActivity(existing.runnerTabId, interrupted, 'stopped');
      await showStatus(existing.runnerTabId, 'stopped').catch(() => {});
      void chrome.tabs.sendMessage(existing.runnerTabId, { type: 'cancelJoin' }).catch(() => {});
    }
  }
  if (existing) await closeBatchScanners(existing);
  const runner = await automationTab();
  const batch = {
    id: crypto.randomUUID(), runnerTabId: runner.id, currentSlug: '',
    mode, draftKey, remaining: [], visited: samePlan ? existing.visited || [] : [], total: 0, status: 'scanning',
    nextJoinAt: existing?.nextJoinAt || (existing?.status === 'posting' ? Date.now() + 30000 + Math.floor(Math.random() * 30001) : null)
  };
  if (mode === 'both') {
    batch.sourceMode = samePlan ? workflowMode(existing) : 'new';
    batch.sources = samePlan ? Object.fromEntries(Object.entries(existing.sources || {}).map(([source, state]) => [source,
      { ...state, scannerTabId: null, scannerNeedsNext: false, advancePending: false, scanSignature: '', scanAfter: 0 }])) : {};
  }
  await store.set({ 'panel:batch': batch });
  await checkpointRun();
  if (await prepareAccountEmail(batch)) return true;
  await chrome.tabs.update(runner.id, { url: communityScanUrl(workflowMode(batch)) });
  await showStatus(runner.id, 'joining');
  await scheduleScan(batch, 1000);
  return true;
}

async function advanceBatch(batch) {
  const store = chrome.storage.session;
  if ((await chrome.storage.local.get('autoJoinEnabled')).autoJoinEnabled === false) {
    await store.set({ 'panel:batch': { ...batch, status: 'paused' } });
    await checkpointRun();
    return;
  }
  await ensureRecoveryAlarm();
  if (await checkMembershipApprovals(batch)) return;
  if (batch.nextJoinAt > Date.now()) {
    await store.set({ 'panel:batch': { ...batch, status: 'cooldown' } });
    await checkpointRun();
    await scheduleWake(batch.nextJoinAt);
    return;
  }
  batch = { ...batch, nextJoinAt: null };
  if (await tryApprovedCommunityPost(batch)) return;
  if (['running', 'posting', 'cooldown'].includes(batch.status)) batch = switchBatchSource(batch);
  if (workflowMode(batch) === 'new' && await prepareAccountEmail({ ...batch, status: 'scanning' }, true)) return;
  if (!batch.remaining.length) {
    await scheduleScan(batch);
    return;
  }
  const index = randomCommunityIndex(batch.remaining.length);
  const url = batch.remaining[index];
  const remaining = batch.remaining.filter((_, position) => position !== index);
  const target = landing(url);
  const intent = newIntent(target.slug, batch.id);
  intent.mode = workflowMode(batch);
  intent.existing = intent.mode === 'joined';
  const visited = [...new Set([...(batch.visited || []), target.slug])];
  const next = { ...batch, currentSlug: target.slug, remaining, visited, status: 'running', pauseReason: '', recoveryNotice: '' };
  await store.set({ ['join:' + batch.runnerTabId]: intent, 'panel:batch': next });
  await checkpointRun();
  await watchJoin(intent);
  try {
    await showStatus(batch.runnerTabId, 'joining');
    await saveActivity(batch.runnerTabId, intent, 'joining');
    await chrome.tabs.update(batch.runnerTabId, { url });
  } catch {
    await store.remove('join:' + batch.runnerTabId);
    await scheduleScan({ ...next, remaining }, 15000);
  }
}

async function continueLoop() {
  await restoreRunCheckpoint();
  if ((await chrome.storage.session.get('approval:probe'))['approval:probe']) return checkApprovalProbe();
  if (await checkAccountLookup()) return;
  const batch = (await chrome.storage.session.get('panel:batch'))['panel:batch'];
  if (!batch || batch.status === 'stopped') return;
  if ((await chrome.storage.local.get('autoJoinEnabled')).autoJoinEnabled === false) return;
  await ensureRecoveryAlarm();
  if (batch.status === 'paused') return resumeWaitingAutomation(batch);
  const preference = communityMode((await chrome.storage.local.get('communityMode')).communityMode);
  if (preference !== communityMode(batch.mode)) return startAutomaticLoop();
  if (!['running', 'posting'].includes(batch.status) && await checkMembershipApprovals()) return;
  if (batch.status === 'running') return recoverJoining(batch);
  if (batch.status === 'posting') return recoverPosting(batch);
  if (batch.status === 'scanning' && await tryApprovedCommunityPost(batch)) return;
  if (batch.status === 'scanning' && batch.remaining.length) return advanceBatch(batch);
  if (batch?.status !== 'cooldown') return scanDiscovery();
  if (!await chrome.tabs.get(batch.runnerTabId).catch(() => null)) {
    await chrome.alarms.clear(loopAlarm);
    await chrome.storage.session.set({ 'panel:batch': { ...batch, status: 'stopped' } });
    await closeBatchScanners(batch);
    return;
  }
  await advanceBatch(batch);
}

async function saveActivity(tabId, intent, status) {
  const key = 'panel:entries';
  const saved = await chrome.storage.session.get([key, 'panel:totals']);
  const entries = saved[key] || [];
  const totals = saved['panel:totals'] || {
    joined: entries.filter(item => item.status === 'joined').length,
    pending: entries.filter(item => item.status === 'pending').length
  };
  const oldStatus = entries.find(item => item.id === intent.id)?.status;
  if (['joined', 'pending'].includes(status) && oldStatus !== status && !intent.existing) totals[status]++;
  const entry = {
    id: intent.id, tabId, slug: intent.slug, title: intent.title || '',
    steps: intent.steps, until: intent.until, startedAt: intent.startedAt,
    updatedAt: Date.now(), status
  };
  entry.existing = Boolean(intent.existing);
  await chrome.storage.session.set({
    [key]: [entry, ...entries.filter(item => item.id !== entry.id)].slice(0, 25),
    'panel:totals': totals
  });
  await checkpointRun();
  if (status === 'pending') await rememberPendingMembership(entry);
}

async function showStatus(tabId, status) {
  const labels = {
    joining: ['...', '#2563eb', 'Joining the selected free community'],
    joined: ['OK', '#15803d', 'Community joined successfully'],
    pending: ['WAIT', '#a16207', 'Join request submitted — awaiting admin approval'],
    stopped: ['', '#64748b', 'Skool One-Click Join']
  };
  const [text, color, title] = labels[status];
  await chrome.action.setBadgeText({ tabId, text });
  await chrome.action.setBadgeBackgroundColor({ tabId, color });
  await chrome.action.setTitle({ tabId, title });
}

// Keep a short-lived intent per tab, across navigation and service worker restarts.
// Only content scripts can message this worker. Web pages cannot arm a join.
async function handle(msg, sender) {
  if (msg.type === 'openPage' && sender.url === chrome.runtime.getURL('sidepanel.html')) return openInAutomationTab(msg.url);
  if (msg.type === 'startLoop' && sender.url === chrome.runtime.getURL('sidepanel.html')) {
    return startAutomaticLoop();
  }
  if (!sender.tab || sender.frameId !== 0) return false;
  if (['readPost', 'beginPostSubmit', 'finishPost', 'pausePost'].includes(msg.type)) return handlePost(msg, sender);
  const key = 'join:' + sender.tab.id;
  const store = chrome.storage.session;
  if (msg.type === 'arm' || msg.type === 'openCard') {
    const checking = (await store.get('approval:probe'))['approval:probe'];
    if (checking?.tabId === sender.tab.id) await finishApprovalProbe(checking, 'interrupted', false, false);
    const preferences = await chrome.storage.local.get(['autoJoinEnabled', 'communityMode']);
    if (preferences.autoJoinEnabled === false || communityMode(preferences.communityMode) === 'joined') return false;
    const target = landing(msg.url);
    if (!target) return false;
    const previous = (await store.get('panel:batch'))['panel:batch'];
    const post = previous && (await store.get('post:' + previous.runnerTabId))['post:' + previous.runnerTabId];
    if (post) {
      await store.set({ 'panel:batch': { ...previous, status: 'paused' } });
      await finishCommunityPost(post, post.stage === 'submitting' ? 'unconfirmed' : 'skipped', 'A different community was selected.');
    }
    await chrome.alarms.clear(loopAlarm);
    if (previous) await closeBatchScanners(previous);
    if (previous && ['running', 'scanning', 'paused'].includes(previous.status)) {
      const previousKey = 'join:' + previous.runnerTabId;
      const oldIntent = (await store.get(previousKey))[previousKey];
      await store.remove(previousKey);
      if (oldIntent) {
        await saveActivity(previous.runnerTabId, oldIntent, 'stopped');
        await showStatus(previous.runnerTabId, 'stopped').catch(() => {});
        void chrome.tabs.sendMessage(previous.runnerTabId, { type: 'cancelJoin' }).catch(() => {});
      }
    }
    const seen = new Set([target.slug]);
    const remaining = [];
    const source = new URL(sender.url);
    if (['/', '/discovery', '/discovery/'].includes(source.pathname)) {
      for (const url of Array.isArray(msg.next) ? msg.next : []) {
        let next;
        try { next = landing(url); } catch { continue; }
        if (next && !seen.has(next.slug)) {
          seen.add(next.slug);
          remaining.push(new URL('/' + next.slug + '/about', msg.url).href);
        }
      }
    }
    const batch = { id: crypto.randomUUID(), mode: communityMode(preferences.communityMode), sourceMode: 'new', currentSlug: target.slug, remaining, visited: [target.slug], total: remaining.length + 1, status: 'running' };
    const intent = newIntent(target.slug, batch.id);
    await store.set({ [key]: intent });
    await store.set({ 'panel:batch': { ...batch, runnerTabId: sender.tab.id } });
    await checkpointRun();
    await watchJoin(intent);
    await showStatus(sender.tab.id, 'joining');
    await saveActivity(sender.tab.id, intent, 'joining');
    return true;
  }
  const state = (await store.get(key))[key];
  if (!state) return false;
  if (msg.intentId && msg.intentId !== state.id) return false;
  if (msg.intentGeneration !== undefined && msg.intentGeneration !== (state.generation || 0)) return false;
  const here = landing(sender.url);
  // Unarmed documents ask once on load. They must not cancel an existing
  // attempt before a discovery-card click can replace it. The watchdog checks
  // the actual runner URL separately if no replacement is selected.
  if (msg.type === 'read' && here?.slug !== state.slug) return false;
  if (msg.type === 'stop' && ['route', 'expired'].includes(msg.reason)) {
    if ((await store.get('account:lookup'))['account:lookup']) return false;
    const batch = (await store.get('panel:batch'))['panel:batch'];
    if (batch?.id === state.batchId && batch.status === 'running') await recoverJoining(batch);
    return false;
  }
  if (here?.slug !== state.slug) {
    const tab = await chrome.tabs.get(sender.tab.id).catch(() => null);
    if (landing(tab?.pendingUrl || tab?.url || 'about:blank')?.slug === state.slug) return false;
  }
  if (Date.now() >= state.until || here?.slug !== state.slug || msg.type === 'stop') {
    const batch = (await store.get('panel:batch'))['panel:batch'];
    if (batch?.id === state.batchId) {
      if (/^\/(login|signup)(?:\/|$)/.test(new URL(sender.url).pathname)) await pauseAutomation(batch, 'Waiting for Skool sign-in. Automation will resume automatically.');
      else if (msg.type === 'stop' && msg.reason === 'user') await pauseAutomation(batch, 'Waiting for you to finish the membership form. Automation will resume automatically.');
      else if (msg.type !== 'stop' && here?.slug !== state.slug && isSkoolUrl(sender.url)) {
        await scheduleWake(Date.now() + 2000);
        return false;
      }
      else if (msg.type !== 'stop' && here?.slug !== state.slug) await pauseAutomation(batch, 'The runner navigated away. Press Start selected mode to continue.');
    }
    await store.remove(key);
    await showStatus(sender.tab.id, 'stopped');
    await saveActivity(sender.tab.id, state, 'stopped');
    const currentBatch = (await store.get('panel:batch'))['panel:batch'];
    if (currentBatch?.id === state.batchId && currentBatch.status === 'running') {
      if (msg.type === 'stop' && msg.reason === 'user') await store.set({ 'panel:batch': { ...currentBatch, status: 'paused' } });
      else await advanceBatch(currentBatch);
    }
    return false;
  }
  if (msg.type === 'read') {
    await showStatus(sender.tab.id, 'joining');
    return state;
  }
  if (msg.type === 'finish' && ['joined', 'pending'].includes(msg.status)) {
    if (!state.steps.length) state.existing = true;
    if (typeof msg.title === 'string') state.title = msg.title.trim().slice(0, 100);
    await showStatus(sender.tab.id, msg.status);
    await saveActivity(sender.tab.id, state, msg.status);
    await store.remove(key);
    const batch = (await store.get('panel:batch'))['panel:batch'];
    if (batch?.id === state.batchId && batch.currentSlug === state.slug && batch.status === 'running') {
      if (msg.status === 'joined' && await startCommunityPost(batch, state)) return true;
      if (state.existing && workflowMode(batch) === 'new') { await advanceBatch(batch); return true; }
      await advanceBatch({ ...batch, nextJoinAt: Date.now() + 30000 + Math.floor(Math.random() * 30001) });
    }
    return true;
  }
  if (state.mode === 'joined' || msg.type !== 'step' || !['join', 'plan', 'submit'].includes(msg.name) ||
      state.steps.includes(msg.name) && !state.retryUiSteps?.includes(msg.name)) return false;
  // React properties belong to the page's JavaScript world. Content scripts
  // cannot see them through Chrome's isolated DOM wrappers.
  const [readiness] = await withDeadline(chrome.scripting.executeScript({
    target: { tabId: sender.tab.id },
    world: 'MAIN',
    args: [msg.name],
    func: name => {
      if (!document.getElementById('__NEXT_DATA__')) return true;
      const pattern = name === 'plan' ? /^join\s+\S/i :
        /^(?:join group|join for free|request to join|submit(?: request| answers)?)$/i;
      return [...document.querySelectorAll('button, a[href], [role=button]')].some(button =>
        pattern.test(button.innerText.trim()) && Object.keys(button).some(key => key.startsWith('__reactProps'))
      );
    }
  }));
  if (!readiness?.result) return false;
  if (!state.steps.includes(msg.name)) state.steps.push(msg.name);
  if (state.retryUiSteps) state.retryUiSteps = state.retryUiSteps.filter(name => name !== msg.name);
  if (typeof msg.title === 'string') state.title = msg.title.trim().slice(0, 100);
  await store.set({ [key]: state });
  await showStatus(sender.tab.id, 'joining');
  await saveActivity(sender.tab.id, state, 'joining');
  return true;
}
let queue = Promise.resolve();
async function readAccountEmail(sender, intentId) {
  const intent = await handle({ type: 'read', intentId }, sender);
  if (!intent?.steps?.length) return false;
  return (await chrome.storage.session.get('account:email'))['account:email']?.value || false;
}
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  // Opening the native panel must happen directly in the user's click gesture.
  if (sender.tab && ['arm', 'openCard'].includes(msg.type)) {
    chrome.sidePanel.open({ windowId: sender.tab.windowId }).catch(() => {});
  }
  if (msg.type === 'accountEmail') {
    readAccountEmail(sender, msg.intentId).then(reply, () => reply(false));
    return true;
  }
  queue = queue.then(() => handle(msg, sender)).then(reply, async error => { await recoverAutomationError(error); reply(false); });
  return true;
});
chrome.tabs.onRemoved.addListener(id => {
  queue = queue.then(async () => {
    await chrome.storage.session.remove('join:' + id);
    const batch = (await chrome.storage.session.get('panel:batch'))['panel:batch'];
    if (batch?.runnerTabId === id && ['running', 'paused', 'scanning', 'cooldown', 'posting'].includes(batch.status)) {
      const job = (await chrome.storage.session.get('post:' + id))['post:' + id];
      if (job) {
        await chrome.storage.session.set({ 'panel:batch': { ...batch, status: 'stopped' } });
        await finishCommunityPost(job, job.stage === 'submitting' ? 'unconfirmed' : 'skipped', 'Runner tab closed.');
      }
      await chrome.alarms.clear(loopAlarm);
      await chrome.alarms.clear(recoveryAlarm);
      await closeBatchScanners(batch);
      await chrome.storage.session.set({ 'panel:batch': { ...batch, status: 'stopped' } });
      await checkpointRun();
    }
  }).catch(recoverAutomationError);
});
chrome.alarms.onAlarm.addListener(alarm => {
  if ([loopAlarm,recoveryAlarm].includes(alarm.name)) queue = queue.then(continueLoop).catch(recoverAutomationError);
  if (alarm.name === approvalAlarm) queue = queue.then(checkMembershipApprovals).catch(recoverAutomationError);
  if (alarm.name === approvalProbeAlarm) queue = queue.then(checkApprovalProbe).catch(recoverAutomationError);
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && Object.keys(changes).some(key => /^(?:panel:|join:|post:|approval:|account:lookup$)/.test(key))) {
    clearTimeout(checkpointTimer);
    checkpointTimer = setTimeout(() => { queue = queue.then(checkpointRun).catch(recoverAutomationError); }, 250);
    return;
  }
  if (area !== 'local') return;
  if (changes.autoJoinEnabled && changes.autoJoinEnabled.newValue !== true) {
    queue = queue.then(ensureContinuousAutomation).catch(recoverAutomationError);
    return;
  }
  if (changes.communityMode && !changes.autoJoinEnabled) {
    queue = queue.then(() => startAutomaticLoop()).catch(recoverAutomationError);
    return;
  }
  if (!changes.autoJoinEnabled) return;
  queue = queue.then(async () => {
    const batch = (await chrome.storage.session.get('panel:batch'))['panel:batch'];
    if (!batch) {
      if (changes.autoJoinEnabled.newValue === true) await startAutomaticLoop();
      return;
    }
    if (changes.autoJoinEnabled.newValue === true && communityMode(batch.mode) !==
        communityMode((await chrome.storage.local.get('communityMode')).communityMode)) {
      await startAutomaticLoop();
      return;
    }
    if (batch.status === 'paused' && batch.pauseReason) {
      await ensureRecoveryAlarm();
      await scheduleWake(Date.now() + 2000);
    } else if (batch.status === 'paused') {
      const key = 'join:' + batch.runnerTabId;
      const interrupted = (await chrome.storage.session.get(key))[key];
      await chrome.storage.session.remove(key);
      if (interrupted) await saveActivity(batch.runnerTabId, interrupted, 'stopped');
      await advanceBatch(batch);
    } else if (batch.status === 'stopped') {
      await startAutomaticLoop();
    }
  }).catch(recoverAutomationError);
});
// Reconcile all active phases, including joins, after worker suspension.
let checkpointTimer;
queue = queue.then(initializeRecovery).catch(recoverAutomationError);
queue = queue.then(initializeApprovals).catch(recoverAutomationError);

// Reloading an unpacked extension invalidates scripts in already-open pages.
// Refresh discovery pages on installation/update so the next card click uses
// the current script. Leave application and community pages to the user.
chrome.runtime.onInstalled.addListener(() => {
  queue = queue.then(async () => {
    const tabs = await chrome.tabs.query({ url: ['https://www.skool.com/*', 'https://skool.com/*'] });
    await Promise.all(tabs.filter(tab => ['/', '/discovery', '/discovery/'].includes(new URL(tab.url).pathname))
      .map(tab => chrome.tabs.reload(tab.id).catch(() => {})));
    await startAutomaticLoop(true);
  }).catch(recoverAutomationError);
});
chrome.runtime.onStartup.addListener(() => {
  queue = queue.then(startAutomaticLoop).catch(recoverAutomationError);
});
