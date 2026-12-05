function postPage(job, url) {
  const here = new URL(url);
  return ['https://www.skool.com', 'https://skool.com'].includes(here.origin) && here.pathname.split('/')[1] === job.slug;
}

async function draftFingerprint(draft) {
  if (!draft?.body?.trim()) return '';
  const title = draft.title?.trim() || draft.body.trim().split(/\r?\n/)[0].slice(0, 100);
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(title + '\0' + draft.body));
  return [...new Uint8Array(bytes)].map(value => value.toString(16).padStart(2, '0')).join('');
}

// Runs in Skool's page world so the real Post button and React handler receive
// the action. Validate the saved draft again immediately before clicking.
function submitSavedDraftInPage(title, body, click, slug) {
  if (slug && location.pathname.split('/')[1] !== slug) return false;
  const norm = value => (value || '').trim().replace(/\s+/g, ' ');
  const label = element => norm(element.innerText || element.value || element.getAttribute('aria-label'));
  const visible = element => element.getClientRects().length && getComputedStyle(element).visibility !== 'hidden';
  const titleField = [...document.querySelectorAll('input,textarea')].find(element => visible(element) &&
    /title/i.test(element.placeholder || element.getAttribute('aria-label') || element.name) && norm(element.value) === norm(title));
  if (!titleField) return false;
  for (let root = titleField.parentElement; root && root !== document.body; root = root.parentElement) {
    const editor = [...root.querySelectorAll('[contenteditable=true],textarea')].find(element => visible(element) && element !== titleField);
    const button = [...root.querySelectorAll('button,input[type=submit],[role=button]')].find(element => visible(element) &&
      /^post$/i.test(label(element)) && !element.matches(':disabled, [aria-disabled=true]'));
    if (!editor || !button) continue;
    if (norm(editor.isContentEditable ? editor.innerText : editor.value) !== norm(body)) return false;
    if (document.getElementById('__NEXT_DATA__') && !Object.keys(button).some(key => key.startsWith('__reactProps'))) return false;
    if (click) button.click();
    return true;
  }
  return false;
}

async function postActivity(job, status, detail = '', url = '') {
  const data = await chrome.storage.session.get('panel:entries');
  await chrome.storage.session.set({ 'panel:entries': (data['panel:entries'] || []).map(entry =>
    entry.id === job.id ? { ...entry, postStatus: status, postDetail: detail, postUrl: url, updatedAt: Date.now() } : entry) });
}

async function startCommunityPost(batch, intent) {
  const settings = await chrome.storage.local.get(['postDraft', 'postHistory']);
  const draft = settings.postDraft;
  if (!intent.steps.length && !((batch.mode === 'joined' || intent.mode === 'joined') && intent.existing) && !intent.approvalConfirmed) return false;
  if (!draft?.enabled || !draft.body?.trim()) {
    await postActivity(intent, 'skipped', 'Save and enable a post draft in the side panel.');
    return false;
  }
  const draftKey = await draftFingerprint(draft);
  const historyKey = intent.slug + ':' + draftKey;
  const history = settings.postHistory || {};
  // Preserve protection for submissions recorded before per-draft history.
  if (Object.hasOwn(history, intent.slug)) {
    history[historyKey] = { ...history[intent.slug], draftKey, slug: intent.slug };
    delete history[intent.slug];
    await chrome.storage.local.set({ postHistory: history });
  }
  if (Object.hasOwn(history, historyKey)) {
    if (history[historyKey].id === intent.id) return false;
    await postActivity(intent, 'skipped', 'A draft was already submitted or attempted in this community.');
    return false;
  }
  const job = {
    id: intent.id, batchId: batch.id, slug: intent.slug, tabId: batch.runnerTabId,
    title: draft.title?.trim() || draft.body.trim().split(/\r?\n/)[0].slice(0, 100), body: draft.body,
    draftKey, historyKey, stage: 'draft', startedAt: Date.now(), until: Date.now() + 90000
  };
  await chrome.storage.session.set({ ['post:' + job.tabId]: job, 'panel:batch': { ...batch, status: 'posting' } });
  await postActivity(job, 'posting', 'Publishing your saved draft in the default category.');
  await checkpointRun();
  await ensureRecoveryAlarm();
  await scheduleWake(job.until);
  try {
    await chrome.tabs.update(job.tabId, { url: 'https://www.skool.com/' + job.slug });
  } catch {
    await finishCommunityPost(job, 'failed', 'Could not open the community feed.');
  }
  return true;
}

async function finishCommunityPost(job, status, detail = '', url = '') {
  if (job.stage === 'submitting' || status === 'existing') {
    const data = await chrome.storage.local.get('postHistory');
    await chrome.storage.local.set({ postHistory: { ...(data.postHistory || {}), [job.historyKey || job.slug]: {
      id: job.id, draftKey: job.draftKey, slug: job.slug, status, at: Date.now(), url
    } } });
  }
  await postActivity(job, status === 'existing' ? 'posted' : status, detail, url);
  await chrome.storage.session.remove('post:' + job.tabId);
  await checkpointRun();
  const batch = (await chrome.storage.session.get('panel:batch'))['panel:batch'];
  if (batch?.id === job.batchId && batch.status === 'posting') {
    await advanceBatch({ ...batch, nextJoinAt: Date.now() + 30000 + Math.floor(Math.random() * 30001) });
  }
}

async function handlePost(msg, sender) {
  const key = 'post:' + sender.tab.id;
  const job = (await chrome.storage.session.get(key))[key];
  if (!job || !postPage(job, sender.url)) return false;
  if (msg.jobId && msg.jobId !== job.id) return false;
  if (msg.jobGeneration !== undefined && msg.jobGeneration !== (job.generation || 0)) return false;
  const batch = (await chrome.storage.session.get('panel:batch'))['panel:batch'];
  if (batch?.id !== job.batchId || batch.status !== 'posting') return false;
  if ((await chrome.storage.local.get('autoJoinEnabled')).autoJoinEnabled === false) return false;
  if (msg.type === 'pausePost') {
    await pauseAutomation(batch, 'Waiting for you to finish the post editor. Automation will resume automatically.');
    await finishCommunityPost(job, job.stage === 'submitting' ? 'unconfirmed' : 'skipped', 'Posting stopped for manual control.');
    return true;
  }
  if (Date.now() >= job.until) {
    await recoverPosting(batch);
    return false;
  }
  if (msg.type === 'readPost') return job;
  if (msg.type === 'beginPostSubmit' && job.stage === 'draft') {
    const [ready] = await withDeadline(chrome.scripting.executeScript({ target: { tabId: job.tabId }, world: 'MAIN',
      func: submitSavedDraftInPage, args: [job.title, job.body, false, job.slug] }));
    if (!ready?.result) return false;
    const data = await chrome.storage.local.get('postHistory');
    if (data.postHistory && Object.hasOwn(data.postHistory, job.historyKey || job.slug)) return false;
    // Record before the click. An uncertain response must never cause a duplicate.
    await chrome.storage.local.set({ postHistory: { ...(data.postHistory || {}), [job.historyKey || job.slug]: {
      id: job.id, draftKey: job.draftKey, slug: job.slug, status: 'submitting', at: Date.now()
    } } });
    const beforeLinks = (Array.isArray(msg.beforeLinks) ? msg.beforeLinks : [])
      .filter(url => typeof url === 'string' && postPage(job, url)).slice(0, 1000);
    await chrome.storage.session.set({ [key]: { ...job, stage: 'submitting', beforeLinks } });
    await checkpointRun();
    const [clicked] = await withDeadline(chrome.scripting.executeScript({ target: { tabId: job.tabId }, world: 'MAIN',
      func: submitSavedDraftInPage, args: [job.title, job.body, true, job.slug] }));
    if (!clicked?.result) {
      // A false result proves the click did not happen, so it can be retried.
      const current = (await chrome.storage.local.get('postHistory')).postHistory || {};
      delete current[job.historyKey || job.slug];
      await chrome.storage.local.set({ postHistory: current });
      await chrome.storage.session.set({ [key]: job });
      return false;
    }
    return true;
  }
  if (msg.type === 'finishPost' && ['posted', 'existing', 'failed', 'unconfirmed', 'skipped'].includes(msg.status)) {
    if (msg.status === 'posted' && job.stage !== 'submitting') return false;
    if (msg.status === 'existing' && job.stage !== 'draft') return false;
    const url = typeof msg.url === 'string' && postPage(job, msg.url) ? msg.url : '';
    await finishCommunityPost(job, msg.status, String(msg.detail || '').slice(0, 250), url);
    return true;
  }
  return false;
}
