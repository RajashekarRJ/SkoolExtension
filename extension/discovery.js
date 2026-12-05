const discoveryUrl = 'https://www.skool.com/discovery?lang=english&pr=free&srt=trending';
const loopAlarm = 'continue-joining';
let scanTimer;

async function scheduleWake(when) {
  await chrome.alarms.create(loopAlarm, { when });
  clearTimeout(scanTimer);
  scanTimer = setTimeout(() => {
    queue = queue.then(continueLoop).catch(recoverAutomationError);
  }, Math.max(0, when - Date.now()));
}

async function scheduleScan(batch, delay = 2000, yieldSource = false) {
  if (batch.mode === 'both' && yieldSource) {
    batch = { ...batch, scanAfter: Date.now() + delay };
    const other = switchBatchSource(batch);
    if ((other.scanAfter || 0) <= batch.scanAfter) batch = other;
    delay = Math.max(1000, (batch.scanAfter || 0) - Date.now());
  }
  await chrome.storage.session.set({ 'panel:batch': { ...batch, status: 'scanning' } });
  await checkpointRun();
  await scheduleWake(Date.now() + delay);
}

// One short scan per alarm keeps the loop alive across worker suspension.
// The scanner uses the site's Next control and never submits membership forms.
async function scanDiscovery() {
  const store = chrome.storage.session;
  let batch = (await store.get('panel:batch'))['panel:batch'];
  if (!batch || batch.status !== 'scanning') return;
  if ((await chrome.storage.local.get('autoJoinEnabled')).autoJoinEnabled === false) {
    await store.set({ 'panel:batch': { ...batch, status: 'paused' } });
    return;
  }
  const runner = await chrome.tabs.get(batch.runnerTabId).catch(() => null);
  if (!runner) {
    await store.set({ 'panel:batch': { ...batch, status: 'stopped' } });
    await closeBatchScanners(batch);
    return;
  }
  if (workflowMode(batch) === 'joined') return scanJoinedCommunities(batch);
  try {
    const scanner = await scanInRunner(batch, batch.scanUrl || discoveryUrl, batch.advancePending || !batch.scanUrl);
    if (!scanner) {
      await scheduleScan(batch);
      return;
    }
    const [snapshot] = await withDeadline(chrome.scripting.executeScript({
      target: { tabId: scanner.id }, world: 'MAIN', args: [Boolean(batch.scannerNeedsNext)],
      func: advance => {
        if (document.readyState === 'loading') return { ready: false };
        const links = [...document.querySelectorAll('a[href]')].filter(link =>
          link.getClientRects().length && /\/[^/]+\/(?:about|plans)(?:[?#]|$)/.test(link.href));
        const next = [...document.querySelectorAll('button, a')].find(el =>
          /^next$/i.test((el.innerText || el.getAttribute('aria-label') || '').trim()));
        const sample = next || links[0];
        if (document.getElementById('__NEXT_DATA__') && sample &&
            !Object.keys(sample).some(key => key.startsWith('__reactProps'))) return { ready: false };
        const hasNext = Boolean(next && !next.matches(':disabled, [aria-disabled=true]'));
        const signature = links.map(link => link.href).join('|');
        if (advance) {
          if (hasNext) setTimeout(() => {
            if (next.isConnected && !next.matches(':disabled, [aria-disabled=true]')) next.click();
          }, 1000 + Math.floor(Math.random() * 1001));
          return { ready: true, advanced: hasNext, signature, url: location.href };
        }
        const urls = links.filter(link => /^free$/i.test(link.innerText.trim().split(/\n/).map(s => s.trim()).filter(Boolean).at(-1) || ''))
          .map(link => link.href);
        return { ready: true, urls, hasNext, signature, url: location.href };
      }
    }));
    const result = snapshot?.result;
    if (!result?.ready) {
      await scheduleScan(batch);
      return;
    }
    batch = { ...batch, scanUrl: result.url || batch.scanUrl || discoveryUrl };
    if (batch.scannerNeedsNext) {
      if (result.advanced) {
        await scheduleScan({ ...batch, scannerNeedsNext: false, advancePending: true, advanceStartedAt: Date.now(), scanSignature: result.signature });
      } else {
        // At the end of Discovery, refresh the catalog periodically for new groups.
        await chrome.tabs.update(scanner.id, { url: discoveryUrl });
        await rescheduleScan({ ...batch, scanUrl: discoveryUrl, scannerNeedsNext: false, advancePending: false, scanSignature: '' }, 60000);
      }
      return;
    }
    if (batch.advancePending && result.signature === batch.scanSignature) {
      if (Date.now() - (batch.advanceStartedAt || 0) < 15000) return scheduleScan(batch);
      if ((batch.advanceRetries || 0) < 2) {
        await scheduleScan({ ...batch, scannerNeedsNext: true, advancePending: false, advanceRetries: (batch.advanceRetries || 0) + 1,
          recoveryNotice: 'Retrying Discovery because the next page did not load.' });
      } else {
        await withDeadline(chrome.tabs.reload(scanner.id)).catch(() => {});
        await rescheduleScan({ ...batch, scannerNeedsNext: false, advancePending: false, advanceRetries: 0 }, 15000);
      }
      return;
    }
    const visited = new Set(batch.visited || [batch.currentSlug]);
    const remaining = [];
    for (const url of result.urls || []) {
      const target = landing(url);
      if (!target || visited.has(target.slug)) continue;
      visited.add(target.slug);
      remaining.push(new URL('/' + target.slug + '/about', url).href);
    }
    batch = { ...batch, scannerNeedsNext: true, advancePending: false, advanceRetries: 0, recoveryNotice: '', scanSignature: result.signature };
    if (remaining.length) {
      await advanceBatch({ ...batch, remaining, total: batch.total + remaining.length });
    } else {
      await rescheduleScan(batch);
    }
  } catch (error) {
    // Navigation or a temporary site failure can be retried without rejoining.
    // An uncommitted navigation still exposes about:blank to scripting. Reloading
    // it repeatedly can prevent a slow real Discovery page from ever opening.
    const scanner = await chrome.tabs.get(batch.runnerTabId).catch(() => null);
    if (scanner && scanner.status !== 'loading') await chrome.tabs.reload(scanner.id).catch(() => {});
    await rescheduleScan({ ...batch, scannerNeedsNext: false, advancePending: false, scanError: String(error) }, 15000);
  }
}
