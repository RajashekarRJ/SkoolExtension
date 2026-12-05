function isSkoolUrl(url) {
  try { return ['https://www.skool.com', 'https://skool.com'].includes(new URL(url).origin); } catch { return false; }
}

async function automationTab(create = true) {
  const saved = await chrome.storage.session.get(['panel:batch', 'runner:tab']);
  const id = saved['panel:batch']?.runnerTabId || saved['runner:tab'];
  const previous = Number.isInteger(id) && await chrome.tabs.get(id).catch(() => null);
  if (previous && (isSkoolUrl(previous.pendingUrl || previous.url) || previous.url === 'about:blank')) return previous;
  const available = await chrome.tabs.query({ url: ['https://www.skool.com/*', 'https://skool.com/*'] });
  const tab = available.find(item => item.active) || available[0] || (create && await chrome.tabs.create({ url: 'https://www.skool.com/', active: true }));
  if (tab) await chrome.storage.session.set({ 'runner:tab': tab.id });
  return tab || null;
}

async function openInAutomationTab(url) {
  if (!isSkoolUrl(url)) return false;
  const batch = (await chrome.storage.session.get('panel:batch'))['panel:batch'];
  if (batch) await pauseAutomation(batch, 'Paused while you browse the selected page.');
  const probe = (await chrome.storage.session.get('approval:probe'))['approval:probe'];
  if (probe) await finishApprovalProbe(probe, 'interrupted', false, false);
  await finishAccountLookup(false, false);
  const tab = await automationTab();
  await chrome.tabs.update(tab.id, { url, active: true });
  return true;
}

async function scanInRunner(batch, url, acceptDiscoveryNavigation = false) {
  const tab = await chrome.tabs.get(batch.runnerTabId);
  const current = tab.pendingUrl || tab.url || '';
  const discovery = acceptDiscoveryNavigation && isSkoolUrl(current) && new URL(current).pathname === '/discovery';
  if (current !== url && !discovery) {
    await chrome.tabs.update(tab.id, { url });
    return null;
  }
  return tab;
}

async function prepareAccountEmail(batch, boundary = false) {
  const settings = await chrome.storage.local.get('joinEmail');
  const saved = (await chrome.storage.session.get('account:email'))['account:email'];
  if (settings.joinEmail || saved && Date.now() - saved.checkedAt < 3600000) return false;
  const tab = await chrome.tabs.get(batch.runnerTabId);
  const lookup = { tabId: tab.id, returnUrl: tab.pendingUrl || tab.url, until: Date.now() + 25000,
    boundaryBatch: boundary ? batch : null };
  await chrome.storage.session.set({ 'account:lookup': lookup, 'panel:batch': batch });
  await checkpointRun();
  await scheduleWake(Date.now() + 2000);
  await chrome.tabs.update(tab.id, { url: 'https://www.skool.com/settings?t=account' });
  return true;
}

async function finishAccountLookup(email, restore = true) {
  const lookup = (await chrome.storage.session.get('account:lookup'))['account:lookup'];
  if (!lookup) return;
  await chrome.storage.session.remove('account:lookup');
  await chrome.storage.session.set({ 'account:email': { value: email || '', checkedAt: Date.now() } });
  const tab = await chrome.tabs.get(lookup.tabId).catch(() => null);
  if (restore && tab && /^https:\/\/(?:www\.)?skool\.com\/settings(?:[?#]|$)/.test(tab.pendingUrl || tab.url || '')) {
    await chrome.tabs.update(tab.id, { url: isSkoolUrl(lookup.returnUrl) ? lookup.returnUrl : 'https://www.skool.com/' });
  }
  await checkpointRun();
  if ((await chrome.storage.local.get('autoJoinEnabled')).autoJoinEnabled !== false) {
    if (lookup.boundaryBatch) await advanceBatch(lookup.boundaryBatch);
    else await scheduleWake(Date.now() + 2000);
  }
}

async function checkAccountLookup() {
  const lookup = (await chrome.storage.session.get('account:lookup'))['account:lookup'];
  if (!lookup) return false;
  const tab = await chrome.tabs.get(lookup.tabId).catch(() => null);
  if (!tab) { await finishAccountLookup(false); return true; }
  const url = tab.pendingUrl || tab.url || '';
  if (!/^https:\/\/(?:www\.)?skool\.com\/settings(?:[?#]|$)/.test(url)) {
    await finishAccountLookup(false, false);
    return true;
  }
  const email = await withDeadline(chrome.tabs.sendMessage(tab.id, { type: 'findAccountEmail' }), 3000).catch(() => false);
  if (email || Date.now() >= lookup.until) await finishAccountLookup(email);
  else await scheduleWake(Date.now() + 2000);
  return true;
}
