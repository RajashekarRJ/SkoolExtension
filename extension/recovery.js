const recoveryAlarm = 'automation-watchdog';

async function withDeadline(promise, milliseconds = 15000) {
  let timeout;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error('Browser operation timed out')), milliseconds);
    })]);
  } finally { clearTimeout(timeout); }
}

async function ensureRecoveryAlarm() {
  if (!await chrome.alarms.get(recoveryAlarm)) await chrome.alarms.create(recoveryAlarm, { periodInMinutes: 1 });
}

async function watchJoin(intent) {
  await ensureRecoveryAlarm();
  await scheduleWake(intent.until);
}

async function ensureContinuousAutomation() {
  if ((await chrome.storage.local.get('autoJoinEnabled')).autoJoinEnabled !== true) {
    await chrome.storage.local.set({ autoJoinEnabled: true });
  }
}

async function pauseAutomation(batch, reason) {
  await chrome.storage.session.set({ 'panel:batch': { ...batch, status: 'paused', pauseReason: reason,
    resumeStatus: batch.status === 'paused' ? batch.resumeStatus : batch.status, resumeAfter: Date.now() + 60000 } });
  await ensureRecoveryAlarm();
  await scheduleWake(Date.now() + 60000);
  await checkpointRun();
}

async function resumeWaitingAutomation(batch) {
  const tab = await chrome.tabs.get(batch.runnerTabId).catch(() => null);
  const url = tab?.pendingUrl || tab?.url || '';
  // Keep the setting on while authentication or a manual editor needs attention.
  // Never navigate away from someone's open form or an unrelated website.
  if (!tab || !isSkoolUrl(url) || /^\/(?:login|signup)(?:[/?#]|$)/i.test(new URL(url).pathname) ||
      tab.status === 'loading' || batch.resumeAfter > Date.now()) {
    await scheduleWake(Math.max(Date.now() + 30000, batch.resumeAfter || 0));
    return false;
  }
  const [result] = await withDeadline(chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => {
    if (document.readyState === 'loading') return false;
    const visible = element => element.getClientRects().length && getComputedStyle(element).visibility !== 'hidden';
    const inputs = [...document.querySelectorAll('textarea,[contenteditable=true],input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=button])')].filter(visible);
    if (inputs.some(element =>
      /title|email|password/i.test([element.placeholder, element.name, element.type, element.getAttribute('aria-label')].join(' ')) ||
      element.closest('[role=dialog],dialog[open],[aria-modal=true],.skool-ui-base-modal') ||
      (element.isContentEditable || element.tagName === 'TEXTAREA') &&
        (element === document.activeElement || (element.isContentEditable ? element.innerText : element.value).trim()))) return false;
    return ![...document.querySelectorAll('button,a[href],[role=button]')].filter(visible).some(element =>
      /^(?:log in|login|sign in|sign up|create account)$/i.test((element.innerText || element.getAttribute('aria-label') || '').trim()));
  } }), 5000).catch(() => []);
  if (result?.result !== true) { await scheduleWake(Date.now() + 30000); return false; }
  if (communityMode((await chrome.storage.local.get('communityMode')).communityMode) !== communityMode(batch.mode)) {
    await chrome.storage.session.set({ 'panel:batch': { ...batch, status: 'scanning', pauseReason: '', resumeAfter: null } });
    return startAutomaticLoop();
  }
  const tasks = await chrome.storage.session.get(['post:' + tab.id, 'join:' + tab.id]);
  const key = tasks['post:' + tab.id] ? 'post:' + tab.id : 'join:' + tab.id;
  const state = tasks[key];
  if (state) {
    const post = key.startsWith('post:');
    const resumed = { ...state, generation: (state.generation || 0) + 1,
      until: Math.max(state.until || 0, Date.now() + (post ? 90000 : 120000)) };
    if (!post) resumed.retryUiSteps = ['join', 'plan'];
    await chrome.storage.session.set({ [key]: resumed, 'panel:batch': { ...batch, status: post ? 'posting' : 'running',
      pauseReason: '', resumeAfter: null, recoveryNotice: 'Continuing the same community after sign-in.' } });
    await checkpointRun();
    await scheduleWake(Date.now() + 2000);
    await withDeadline(chrome.tabs.update(tab.id, { url: 'https://www.skool.com/' + state.slug + (!post && !state.steps?.includes('submit') ? '/about' : '') }));
    return true;
  }
  await chrome.storage.session.set({ 'panel:batch': { ...batch, status: 'scanning', pauseReason: '', resumeAfter: null,
    recoveryNotice: 'Continuing automatically after the required step.' } });
  await advanceBatch({ ...batch, status: batch.resumeStatus || 'scanning', pauseReason: '', resumeAfter: null });
  return true;
}

async function retryCurrentTask(batch, state, key, kind) {
  if ((state.attemptRetries || 0) >= 2 || state.stage === 'submitting') return false;
  const next = { ...state, attemptRetries: (state.attemptRetries || 0) + 1, recoveries: 0,
    generation: (state.generation || 0) + 1, startedAt: Date.now(), lastRecoveryAt: Date.now(), until: Date.now() + (kind === 'post' ? 90000 : 120000) };
  if (kind === 'join') next.retryUiSteps = ['join', 'plan'];
  await chrome.storage.session.set({ [key]: next, 'panel:batch': { ...batch,
    recoveryNotice: 'Retrying the interrupted ' + (kind === 'post' ? 'draft' : 'membership') + ' in this community.' } });
  await checkpointRun();
  await scheduleWake(Date.now() + 5000);
  const url = 'https://www.skool.com/' + state.slug + (kind === 'join' && !state.steps?.includes('submit') ? '/about' : '');
  await withDeadline(chrome.tabs.update(batch.runnerTabId, { url })).catch(() => {});
  return true;
}

async function stopStalledJoin(batch, intent, reason) {
  await chrome.storage.session.remove('join:' + batch.runnerTabId);
  await saveActivity(batch.runnerTabId, intent, 'stopped');
  await showStatus(batch.runnerTabId, 'stopped').catch(() => {});
  await advanceBatch({ ...batch, recoveryNotice: reason });
}

async function restoreRunner(batch, state, key, healthType) {
  const now = Date.now();
  const tab = await chrome.tabs.get(batch.runnerTabId).catch(() => null);
  if (!tab) {
    await chrome.storage.session.set({ 'panel:batch': { ...batch, status: 'stopped', pauseReason: 'Runner tab closed. Press Start selected mode to continue.' } });
    if (healthType === 'postHealth') await finishCommunityPost(state, state.stage === 'submitting' ? 'unconfirmed' : 'skipped', 'Runner tab closed.');
    else {
      await chrome.storage.session.remove(key);
      await saveActivity(batch.runnerTabId, state, 'stopped');
    }
    await chrome.alarms.clear(loopAlarm);
    await chrome.alarms.clear(recoveryAlarm);
    clearTimeout(scanTimer);
    await closeBatchScanners(batch);
    return false;
  }
  const url = tab.pendingUrl || tab.url || '';
  if (/^https:\/\/(?:www\.)?skool\.com\/(?:login|signup)(?:[/?#]|$)/i.test(url)) {
    await pauseAutomation(batch, 'Waiting for Skool sign-in. Automation will resume automatically.');
    return false;
  }
  const startedAt = state.startedAt || state.until - (healthType === 'postHealth' ? 90000 : 120000);
  const expectedPage = healthType === 'postHealth' ? postPage(state, url) : landing(url)?.slug === state.slug;
  if (!expectedPage && !(url === 'about:blank' && now - startedAt < 15000)) {
    if (isSkoolUrl(url)) {
      if (now - (state.lastRecoveryAt || 0) < 10000) { await scheduleWake(now + 5000); return false; }
      const redirected = { ...state, generation: (state.generation || 0) + 1, lastRecoveryAt: now };
      if (healthType === 'joinHealth') redirected.retryUiSteps = ['join', 'plan'];
      await chrome.storage.session.set({ [key]: redirected, 'panel:batch': { ...batch,
        recoveryNotice: 'The site redirected unexpectedly. Returning to the same community.' } });
      await checkpointRun();
      await scheduleWake(now + 5000);
      await withDeadline(chrome.tabs.update(batch.runnerTabId, { url: 'https://www.skool.com/' + state.slug + (healthType === 'joinHealth' ? '/about' : '') })).catch(() => {});
      return false;
    }
    await pauseAutomation(batch, 'The runner navigated away. Press Start selected mode to continue.');
    return false;
  }
  const healthy = await withDeadline(chrome.tabs.sendMessage(batch.runnerTabId, { type: healthType, id: state.id, generation: state.generation || 0 }), 3000).catch(() => false);
  if (healthy) return true;
  // Reloading an uncommitted navigation can reload about:blank and cancel the
  // intended community. Give slow network loads time before attempting repair.
  if (tab.status === 'loading' && now - startedAt < 30000) {
    await scheduleWake(Math.min(state.until, now + 5000));
    return false;
  }
  if (now - startedAt < 5000 || now - (state.lastRecoveryAt || 0) < 15000) {
    await scheduleWake(Math.min(state.until, now + 5000));
    return false;
  }
  if ((state.recoveries || 0) >= 2) return null;
  const restored = { ...state, generation: (state.generation || 0) + 1, recoveries: (state.recoveries || 0) + 1, lastRecoveryAt: now };
  if (healthType === 'joinHealth') restored.retryUiSteps = ['join', 'plan'];
  await chrome.storage.session.set({ [key]: restored, 'panel:batch': {
    ...batch, recoveryNotice: 'Restoring the community page after an interruption.'
  } });
  await checkpointRun();
  if (tab.pendingUrl && tab.pendingUrl !== tab.url) {
    await withDeadline(chrome.tabs.update(batch.runnerTabId, { url: tab.pendingUrl })).catch(() => {});
  } else await withDeadline(chrome.tabs.reload(batch.runnerTabId)).catch(() => {});
  await scheduleWake(Math.min(state.until, now + 15000));
  return false;
}

async function recoverJoining(batch) {
  const key = 'join:' + batch.runnerTabId;
  let intent = (await chrome.storage.session.get(key))[key];
  if (!intent) {
    const entries = (await chrome.storage.session.get('panel:entries'))['panel:entries'] || [];
    const last = entries.find(entry => entry.tabId === batch.runnerTabId && entry.slug === batch.currentSlug);
    if (last?.status === 'joined') {
      if (await startCommunityPost(batch, { ...last, batchId: batch.id })) return;
      return advanceBatch({ ...batch, nextJoinAt: Date.now() + 30000 + Math.floor(Math.random() * 30001) });
    }
    if (last?.status === 'pending') return advanceBatch({ ...batch, nextJoinAt: Date.now() + 30000 + Math.floor(Math.random() * 30001) });
    if (last?.status !== 'joining') return advanceBatch(batch);
    intent = { ...last, batchId: batch.id, mode: workflowMode(batch) };
    await chrome.storage.session.set({ [key]: intent });
  }
  if (Date.now() >= intent.until) {
    if (await retryCurrentTask(batch, intent, key, 'join')) return;
    return stopStalledJoin(batch, intent, 'The previous community timed out after retries; continuing with the queue.');
  }
  const restored = await restoreRunner(batch, intent, key, 'joinHealth');
  if (restored === null) {
    if (await retryCurrentTask(batch, intent, key, 'join')) return;
    return stopStalledJoin(batch, intent, 'The previous community could not resume; continuing with the queue.');
  }
  if (restored) await scheduleWake(intent.until);
}

async function recoverPosting(batch) {
  const key = 'post:' + batch.runnerTabId;
  const job = (await chrome.storage.session.get(key))[key];
  if (!job) return advanceBatch({ ...batch, nextJoinAt: batch.nextJoinAt || Date.now() + 30000 + Math.floor(Math.random() * 30001) });
  if (Date.now() >= job.until) {
    if (await retryCurrentTask(batch, job, key, 'post')) return;
    return finishCommunityPost(job, job.stage === 'submitting' ? 'unconfirmed' : 'failed', 'Posting timed out; continuing automatically.');
  }
  const restored = await restoreRunner(batch, job, key, 'postHealth');
  if (restored === null) {
    if (await retryCurrentTask(batch, job, key, 'post')) return;
    return finishCommunityPost(job, job.stage === 'submitting' ? 'unconfirmed' : 'failed', 'The post page could not resume.');
  }
  if (restored) await scheduleWake(job.until);
}

async function initializeRecovery() {
  await ensureContinuousAutomation();
  await restoreRunCheckpoint();
  let batch = (await chrome.storage.session.get('panel:batch'))['panel:batch'];
  if (batch) await closeBatchScanners(batch);
  if (batch?.status === 'paused' && !batch.pauseReason) {
    const tasks = await chrome.storage.session.get(['join:' + batch.runnerTabId, 'post:' + batch.runnerTabId]);
    batch = { ...batch, status: tasks['post:' + batch.runnerTabId] ? 'posting' : tasks['join:' + batch.runnerTabId] ? 'running' : 'scanning',
      recoveryNotice: 'Resuming after an unexpected interruption.' };
    await chrome.storage.session.set({ 'panel:batch': batch });
  }
  if (!batch || !['running', 'posting', 'scanning', 'cooldown', 'paused'].includes(batch.status)) return;
  await ensureRecoveryAlarm();
  if (!await chrome.alarms.get(loopAlarm)) await scheduleWake(Date.now() + 2000);
}
