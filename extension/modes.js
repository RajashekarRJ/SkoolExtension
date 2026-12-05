function communityMode(value) {
  return ['joined', 'both'].includes(value) ? value : 'new';
}

function workflowMode(batch) {
  return batch.mode === 'both' ? (batch.sourceMode === 'joined' ? 'joined' : 'new') : communityMode(batch.mode);
}

// Each source keeps its own queue, attempted groups, and scanner pagination.
function switchBatchSource(batch) {
  if (batch.mode !== 'both') return batch;
  const fields = ['remaining', 'visited', 'scanUrl', 'scannerNeedsNext', 'scanSignature', 'advancePending',
    'advanceStartedAt', 'advanceRetries', 'scanNotice', 'scanError', 'recoveryNotice', 'scanAfter'];
  const source = workflowMode(batch), next = source === 'new' ? 'joined' : 'new';
  const saved = Object.fromEntries(fields.map(key => [key, batch[key]]));
  const sources = { ...batch.sources, [source]: saved };
  const empty = { remaining: [], visited: [], scannerTabId: null, scannerNeedsNext: false, scanSignature: '',
    advancePending: false, advanceStartedAt: 0, advanceRetries: 0, scanNotice: '', scanError: '', recoveryNotice: '', scanAfter: 0 };
  return { ...batch, ...empty, ...sources[next], sourceMode: next, sources };
}

async function closeBatchScanners(batch) {
  const ids = new Set([batch.scannerTabId, ...Object.values(batch.sources || {}).map(source => source.scannerTabId)]);
  await Promise.all([...ids].filter(id => Number.isInteger(id) && id !== batch.runnerTabId).map(id => chrome.tabs.remove(id).catch(() => {})));
}

function rescheduleScan(batch, delay = 2000) {
  return scheduleScan(batch, delay, true);
}

function randomCommunityIndex(length) {
  return Math.floor(Math.random() * length);
}

function communityScanUrl(mode) {
  return mode === 'joined' ? 'https://www.skool.com/' : discoveryUrl;
}

async function scanJoinedCommunities(batch) {
  const store = chrome.storage.session;
  try {
    const scanner = await scanInRunner(batch, communityScanUrl('joined'));
    if (!scanner) {
      return scheduleScan(batch);
    }
    const [snapshot] = await withDeadline(chrome.scripting.executeScript({ target: { tabId: scanner.id }, world: 'MAIN',
      func: () => {
        if (document.readyState === 'loading') return { ready: false };
        // Skool's signed-in membership rail uses sortable buttons. Discovery
        // cards and links in posts are deliberately outside this selector.
        const links = [...document.querySelectorAll('[aria-roledescription="sortable"] a[href]')];
        return { ready: true, memberships: links.map(link => ({
          url: link.href, title: (link.getAttribute('title') || link.querySelector('img')?.alt || '').trim()
        })) };
      } }));
    if (!snapshot?.result?.ready) return scheduleScan(batch);
    const settings = await chrome.storage.local.get('postDraft');
    const draftKey = await draftFingerprint(settings.postDraft);
    if (batch.draftKey !== draftKey) batch = { ...batch, visited: [], remaining: [], draftKey };
    const visited = new Set(batch.visited || []), seen = new Set(), remaining = [], memberships = [];
    for (const item of snapshot.result.memberships || []) {
      const target = landing(item.url);
      if (!target || target.page !== 'root' || seen.has(target.slug)) continue;
      seen.add(target.slug);
      const url = new URL('/' + target.slug, item.url).href;
      memberships.push({ slug: target.slug, url, title: item.title });
      if (!visited.has(target.slug)) remaining.push(url);
    }
    await store.set({ 'panel:memberships': memberships });
    if (!settings.postDraft?.enabled || !settings.postDraft.body?.trim()) {
      return rescheduleScan({ ...batch, scanNotice: 'Save and enable a post draft to publish in joined communities.' }, 60000);
    }
    if (!remaining.length) {
      // Refresh the rail to discover memberships approved or added later.
      if (scanner.status !== 'loading') await chrome.tabs.reload(scanner.id).catch(() => {});
      return rescheduleScan({ ...batch, scanNotice: memberships.length ? 'All discovered memberships have been visited for this draft.' : 'No joined communities found. Sign in to Skool and try again.' }, 60000);
    }
    await advanceBatch({ ...batch, scanNotice: '', remaining, total: (batch.total || 0) + remaining.length });
  } catch (error) {
    await rescheduleScan({ ...batch, scanNotice: 'Could not read joined communities. Retrying.', scanError: String(error) }, 15000);
  }
}
