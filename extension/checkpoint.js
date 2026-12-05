// Durable recovery state. Account email stays in session storage only.
async function checkpointRun() {
  const base = await chrome.storage.session.get(['panel:batch', 'panel:entries', 'panel:totals', 'panel:memberships', 'approval:probe', 'account:lookup']);
  const batch = base['panel:batch'];
  if (!batch) return;
  const tasks = await chrome.storage.session.get(['join:' + batch.runnerTabId, 'post:' + batch.runnerTabId]);
  const tab = await withDeadline(chrome.tabs.get(batch.runnerTabId), 3000).catch(() => null);
  await chrome.storage.local.set({ runCheckpoint: { version: 1, savedAt: Date.now(), base, tasks,
    lastUrl: tab?.pendingUrl || tab?.url || '' } });
}

async function restoreRunCheckpoint() {
  if ((await chrome.storage.session.get('panel:batch'))['panel:batch']) return false;
  const settings = await chrome.storage.local.get(['runCheckpoint', 'autoJoinEnabled', 'postHistory', 'joinEmail']);
  const checkpoint = settings.runCheckpoint;
  if (!checkpoint?.base?.['panel:batch']) return false;
  let batch = { ...checkpoint.base['panel:batch'] };
  const active = ['running', 'posting', 'scanning', 'cooldown'].includes(batch.status);
  const tab = await automationTab(settings.autoJoinEnabled !== false && active);
  const oldId = batch.runnerTabId, tabId = tab?.id ?? oldId;
  batch = { ...batch, runnerTabId: tabId, scannerTabId: null, recoveryNotice: active ? 'Restoring your saved progress after an interruption.' : batch.recoveryNotice };
  if (batch.sources) batch.sources = Object.fromEntries(Object.entries(batch.sources).map(([mode, state]) => [mode, { ...state, scannerTabId: null }]));
  const base = { ...checkpoint.base, 'panel:batch': batch };
  base['panel:entries'] = (base['panel:entries'] || []).map(entry => entry.tabId === oldId ? { ...entry, tabId } : entry);
  let target = checkpoint.lastUrl;
  const join = checkpoint.tasks?.['join:' + oldId];
  if (join) {
    base['join:' + tabId] = { ...join, generation: (join.generation || 0) + 1, retryUiSteps: ['join', 'plan'], until: Math.max(join.until || 0, Date.now() + 120000) };
    if (landing(target || 'about:blank')?.slug !== join.slug) target = 'https://www.skool.com/' + join.slug + '/about';
  }
  const post = checkpoint.tasks?.['post:' + oldId];
  if (post) {
    const history = settings.postHistory?.[post.historyKey || post.slug];
    base['post:' + tabId] = { ...post, generation: (post.generation || 0) + 1, tabId, until: Math.max(post.until || 0, Date.now() + 90000),
      stage: history?.id === post.id ? 'submitting' : post.stage };
    target = history?.url || 'https://www.skool.com/' + post.slug;
  }
  if (join && !join.steps?.includes('submit') && !settings.joinEmail && !base['account:lookup'] && active && settings.autoJoinEnabled !== false) {
    base['account:lookup'] = { tabId, returnUrl: target, until: Date.now() + 25000 };
  }
  if (base['account:lookup']) {
    const lookup = base['account:lookup'];
    base['account:lookup'] = { ...lookup, tabId, until: Date.now() + 25000,
      boundaryBatch: lookup.boundaryBatch ? { ...lookup.boundaryBatch, runnerTabId: tabId } : null };
    target = 'https://www.skool.com/settings?t=account';
  }
  if (base['approval:probe']) {
    const probe = base['approval:probe'];
    base['approval:probe'] = { ...probe, tabId, until: Date.now() + 60000,
      boundaryBatch: probe.boundaryBatch ? { ...probe.boundaryBatch, runnerTabId: tabId } : null };
    target = 'https://www.skool.com/' + probe.slug;
  }
  await chrome.storage.session.set(base);
  if (active && settings.autoJoinEnabled !== false && tab && isSkoolUrl(target) && (tab.pendingUrl || tab.url) !== target) {
    await withDeadline(chrome.tabs.update(tabId, { url: target }));
  }
  return true;
}

async function recoverAutomationError(error) {
  console.error(error);
  try {
    let batch = (await chrome.storage.session.get('panel:batch'))['panel:batch'];
    if (!batch || (await chrome.storage.local.get('autoJoinEnabled')).autoJoinEnabled === false) return;
    if (batch.status === 'paused' && !batch.pauseReason) {
      const tasks = await chrome.storage.session.get(['post:' + batch.runnerTabId, 'join:' + batch.runnerTabId]);
      batch = { ...batch, status: tasks['post:' + batch.runnerTabId] ? 'posting' : tasks['join:' + batch.runnerTabId] ? 'running' : 'scanning' };
    }
    if (['paused', 'stopped'].includes(batch.status)) return;
    await chrome.storage.session.set({ 'panel:batch': { ...batch, lastError: String(error?.message || error).slice(0, 300),
      recoveryNotice: 'A temporary error interrupted this step. Retrying from your saved progress.' } });
    await ensureRecoveryAlarm();
    await scheduleWake(Date.now() + 5000);
    await checkpointRun();
  } catch (failure) { console.error(failure); }
}
