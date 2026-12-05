(() => {
  async function send(msg) {
    try {
      return await chrome.runtime.sendMessage({ ...msg, ...(active ? { intentId: active.id, intentGeneration: active.generation || 0 } : {}) });
    } catch {
      // Chrome can throw synchronously after an unpacked extension reload.
      return false;
    }
  }
  const norm = s => (s || '').trim().replace(/\s+/g, ' ');
  const visible = el => el.getClientRects().length && getComputedStyle(el).visibility === 'visible';
  const label = el => norm(el.innerText || el.value || el.getAttribute('aria-label'));
  const controls = root => [...root.querySelectorAll('button, a[href], [role=button], input[type=submit]')]
    .filter(el => visible(el) && !el.matches(':disabled, [aria-disabled=true]'));
  const dialogSelector = '.skool-ui-base-modal, [role=dialog], dialog[open], [aria-modal=true]';
  const attemptedChoices = new WeakSet();
  let active, timer, busy = false;
  let emailLookup;
  let enabled = true;
  let communityMode = 'new';
  let pendingConfirmed = false;
  const act = createPacedAction(() => enabled ? active : null);
  let answers = [], fallbackAnswer = 'I’d like to learn from other members.', savedEmail = '';
  const settingsReady = chrome.storage.local.get(['autoJoinEnabled', 'communityMode', 'joinAnswers', 'joinFallback', 'joinEmail']).then(settings => {
    enabled = settings.autoJoinEnabled !== false;
    communityMode = settings.communityMode === 'joined' ? 'joined' : 'new';
    answers = settings.joinAnswers || [];
    fallbackAnswer = settings.joinFallback?.trim() || fallbackAnswer;
    savedEmail = settings.joinEmail?.trim() || '';
  }).catch(() => {});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.autoJoinEnabled) {
      enabled = changes.autoJoinEnabled.newValue !== false;
      if (!enabled) stop();
    }
    if (area === 'local') {
      if (changes.communityMode) communityMode = changes.communityMode.newValue === 'joined' ? 'joined' : 'new';
      if (changes.joinAnswers) answers = changes.joinAnswers.newValue || [];
      if (changes.joinFallback) fallbackAnswer = changes.joinFallback.newValue?.trim() || 'I’d like to learn from other members.';
      if (changes.joinEmail) savedEmail = changes.joinEmail.newValue?.trim() || '';
    }
  });
  const contextWatch = setInterval(() => {
    if (chrome.runtime?.id) return;
    clearInterval(contextWatch);
    clearInterval(timer);
    active = null;
    if (['/', '/discovery', '/discovery/'].includes(location.pathname)) location.reload();
  }, 1000);

  function settingsEmail(doc) {
    const heading = [...doc.querySelectorAll('h3')].find(el => norm(el.textContent) === 'Email');
    const value = norm(heading?.nextElementSibling?.textContent);
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value : null;
  }
  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (msg.type === 'joinHealth') { reply(Boolean(active && active.id === msg.id && (msg.generation || 0) === (active.generation || 0))); return; }
    if (msg.type === 'cancelJoin') {
      stop();
      reply(true);
      return;
    }
    if (msg.type === 'findAccountEmail' && location.pathname === '/settings' &&
        new URLSearchParams(location.search).get('t') === 'account') reply(settingsEmail(document));
  });

  async function accountEmail() {
    try {
      const response = await fetch('/settings?t=account', { credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(8000) });
      if (response.ok) {
        const email = settingsEmail(new DOMParser().parseFromString(await response.text(), 'text/html'));
        if (email) return email;
      }
    } catch { /* A client-rendered account screen needs its own temporary tab. */ }
    return active ? send({ type: 'accountEmail' }) : null;
  }

  function stop(reason = 'user') {
    if (!active) return;
    const intentId = active.id;
    const intentGeneration = active.generation || 0;
    active = null;
    emailLookup = null;
    clearInterval(timer);
    void send({ type: 'stop', reason, intentId, intentGeneration });
  }

  function manualJoinInteraction(event) {
    const root = event.target.closest?.(dialogSelector + ', form');
    return Boolean(active && root && (root.matches(dialogSelector) || /membership questions|answer (?:the )?questions/i.test(root.innerText)));
  }

  function nextCommunities(selected) {
    if (!['/', '/discovery', '/discovery/'].includes(location.pathname)) return [];
    const selectedSlug = landing(selected.href)?.slug;
    const seen = new Set([selectedSlug]);
    const links = [...document.querySelectorAll('a[href]')];
    const index = links.indexOf(selected);
    const ordered = [...links.slice(index + 1), ...links.slice(0, index)];
    const result = [];
    for (const link of ordered) {
      const target = landing(link.href);
      const lines = link.innerText.split(/\n/).map(norm).filter(Boolean);
      if (!target || !visible(link) || seen.has(target.slug) || !/^free$/i.test(lines.at(-1) || '')) continue;
      seen.add(target.slug);
      result.push(new URL('/' + target.slug + '/about', link.href).href);
    }
    return result;
  }

  // A regular click opens the selected community. Modified clicks keep
  // their ordinary browser behavior. Never arm on a reload, hover or synthetic click.
  window.addEventListener('click', async event => {
    if (!event.isTrusted || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (!enabled || communityMode === 'joined') return;
    // A stale content script must let the browser handle navigation normally.
    if (!chrome.runtime?.id) return;
    const link = event.target.closest?.('a[href]');
    const target = link && landing(link.href);
    if (!target || link.hasAttribute('download') || target.slug === landing(location.href)?.slug) {
      if (manualJoinInteraction(event)) stop();
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    stop('switch');
    const url = new URL(link.href);
    if (target.page === 'root') url.pathname = '/' + target.slug + '/about';
    const next = nextCommunities(link);
    const armed = await send({ type: 'arm', url: url.href, next });
    location.assign(armed ? url.href : link.href);
  }, true);

  window.addEventListener('keydown', e => { if (e.isTrusted && manualJoinInteraction(e)) stop(); }, true);
  window.addEventListener('pagehide', () => {
    clearInterval(timer);
    clearInterval(contextWatch);
    active = null;
  });

  // Look for Skool's pricing metadata next to the visibility and member count.
  // Community descriptions and reviews can mention other prices.
  function freeGroup() {
    const prices = [...document.querySelectorAll('span, div, p, strong, li')].filter(el =>
      /^free$/i.test(el.textContent.trim()) && visible(el));
    return prices.some(price => {
      for (let row = price.parentElement; row && row !== document.body; row = row.parentElement) {
        const text = norm(row.innerText);
        if (text.length > 160) break;
        if (/(?:^|\s)(?:public|private)(?:\s+group)?[\s·•|]+[\d.,]+\s*[km]?\s+members?[\s·•|]+free(?:$|[\s·•|]+by\s)/i.test(text)) return true;
      }
      return false;
    });
  }

  function freePlan(button) {
    for (let card = button.parentElement; card && card !== document.body; card = card.parentElement) {
      const lines = card.innerText.split(/\n/).map(norm);
      if (controls(card).some(el => el !== button && /^join\b/i.test(label(el)))) return false;
      if (lines.some(s => /\btrial\b/i.test(s) || [...s.matchAll(/[$€£]\s*([\d,.]+)/g)].some(m => Number(m[1].replaceAll(',', '')) !== 0))) return false;
      if (lines.some(s => /^(?:free|\$0(?:\.00)?(?:\s*\/\s*(?:month|year|mo|yr))?)$/i.test(s))) return true;
    }
    return false;
  }

  function simpleAnswer(question) {
    const saved = answers.find(row => row.question?.trim() && norm(question).toLowerCase().includes(norm(row.question).toLowerCase()) && row.answer?.trim());
    if (saved) return saved.answer.trim();
    if (/favou?rite.*(?:ai|platform|tool)/i.test(question)) return 'I’m exploring different AI platforms.';
    if (/how did you (?:find|hear)|where did you (?:find|hear)/i.test(question)) return 'I found this community on Skool.';
    if (/respect|protect (?:this|that|the) culture|community rules/i.test(question)) return 'Yes, I’ll be respectful of the community.';
    if (/moment|tell us a story|share a story/i.test(question)) return 'I don’t have a story to share right now.';
    if (/\b(?:phone|address|location|username|handle|income|age|birthday|website|link|password)\b/i.test(question)) return 'I prefer not to share that here.';
    return fallbackAnswer;
  }

  async function fillAnswer(el, dialog) {
    const question = norm(el.labels?.[0]?.innerText || document.getElementById(el.getAttribute('aria-labelledby'))?.innerText ||
      el.closest('div:has(> label)')?.querySelector('label')?.innerText || el.getAttribute('aria-label') || el.placeholder);
    let answer = simpleAnswer(question);
    if (el.type === 'email' || /e-?mail/i.test(question + ' ' + el.placeholder)) {
      if (savedEmail) active.email = savedEmail;
      if (!savedEmail && !emailLookup) {
        const current = active;
        emailLookup = accountEmail().then(email => {
          if (active === current) current.email = email;
        });
      }
      if (!active.email) return;
      answer = active.email;
    }
    if (!active || !visible(dialog) || !el.isConnected) return;
    if (el.maxLength > 0) answer = answer.slice(0, el.maxLength);
    await act(el, () => {
      if (!visible(dialog)) return;
      if (el.isContentEditable) el.textContent = answer;
      else {
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, answer);
      }
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }

  async function defaultSubmit(dialog) {
    // Use the user's simple defaults only within a recognized membership form.
    if (!/membership questions|answer (?:the )?questions|request to join|join group/i.test(dialog.innerText) ||
        dialog.querySelector('input[autocomplete^="cc-"], iframe[src*="stripe"], input[name*="card-number" i]') ||
        controls(dialog).some(el => /^(?:pay|buy|subscribe|start (?:a |your )?(?:free )?trial)\b/i.test(label(el)))) return;
    const fields = [...dialog.querySelectorAll('input, textarea, select, [contenteditable=true], [role=radio], [role=combobox]')]
      .filter(el => !el.disabled && !el.matches('[type=submit], [type=button], [type=hidden]') &&
        (visible(el) || (el.labels && [...el.labels].some(visible))));
    for (const el of fields) {
      if (el.type === 'radio') {
        if (!el.name) return;
        if (!fields.some(f => f.type === 'radio' && f.name === el.name && f.checked)) {
          await act(el, () => el.click());
          return;
        }
      } else if (el.tagName === 'SELECT') {
        if (!el.value) {
          const first = [...el.options].find(option => option.value && !option.matches(':disabled') && !option.hidden);
          if (first) {
            await act(el, () => {
              if (!first.isConnected || first.disabled) return;
              el.value = first.value;
              el.dispatchEvent(new Event('input', { bubbles: true }));
              el.dispatchEvent(new Event('change', { bubbles: true }));
            });
          }
          return;
        }
      } else if (el.matches('[role=radio]')) {
        const group = el.closest('[role=radiogroup]') || el.parentElement;
        if (!group.querySelector('[role=radio][aria-checked=true]')) { await act(el, () => el.click()); return; }
      } else if (el.matches('[role=combobox]')) {
        const value = norm(el.getAttribute('aria-valuetext') || el.value || el.textContent);
        if (!value || /^(?:select|choose)(?:\s+(?:an?|one|option|answer|item).*)?$/i.test(value)) {
          if (el.getAttribute('aria-expanded') !== 'true') { await act(el, () => el.click()); return; }
          const first = [...document.querySelectorAll('[role=option]')].find(option => visible(option) && option.getAttribute('aria-disabled') !== 'true');
          if (first) await act(first, () => first.click());
          return;
        }
      } else if (el.isContentEditable) {
        if (!norm(el.textContent)) { await fillAnswer(el, dialog); return; }
      }
      else if (!norm(el.value) && (el.tagName === 'TEXTAREA' || ['text','email'].includes(el.type))) {
        await fillAnswer(el, dialog);
        return;
      } else if (el.type === 'checkbox' && !el.checked) { await act(el, () => el.click()); return; }
      else if (!norm(el.value)) return;
      if (el.validity && !el.validity.valid) return;
    }
    if (dialog.matches('.skool-ui-base-modal') && /answer questions to join group/i.test(dialog.innerText)) {
      for (const question of dialog.querySelectorAll('label')) {
        const options = [...question.parentElement.querySelectorAll('button[type=button]')].filter(visible);
        if (options.length < 2 || options.some(el => el.parentElement !== options[0].parentElement)) continue;
        const chosen = options.some(el => el.matches('[aria-pressed=true], [aria-checked=true]')) ||
          new Set(options.map(el => el.className + ' ' + el.firstElementChild?.className)).size > 1;
        if (!chosen && !attemptedChoices.has(options[0])) {
          const first = options.find(el => !el.matches(':disabled, [aria-disabled=true]'));
          if (!first) return;
          await act(first, () => { attemptedChoices.add(options[0]); first.click(); });
          return;
        }
      }
    }
    return controls(dialog).find(el => /^(?:submit(?: request| answers)?|request to join|join group)$/i.test(label(el)));
  }

  async function tick() {
    if (!active || busy) return;
    busy = true;
    try { await runTick(); } finally { busy = false; }
  }

  async function runTick() {
    const route = landing(location.href);
    if (active.until <= Date.now()) return stop('expired');
    if (route?.slug !== active.slug) return stop('route');
    // Images and video can keep the page loading after its controls are ready.
    if (document.readyState === 'loading') return;
    const pageControls = controls(document);
    let outcome;
    if ([...document.querySelectorAll('button')].some(el => visible(el) && /^membership pending$/i.test(label(el))) ||
        [...document.querySelectorAll('h1,h2,h3,[role=heading]')].some(el => visible(el) && /^membership pending$/i.test(label(el)))) {
      pendingConfirmed = true;
      outcome = 'pending';
    } else if (route.page !== 'plans' && pageControls.some(el => /^settings$/i.test(label(el))) &&
        !pageControls.some(el => /^join group$/i.test(label(el)))) {
      outcome = 'joined';
    }
    if (pendingConfirmed) outcome = 'pending';
    if (outcome === 'pending') {
      const popup = [...document.querySelectorAll(dialogSelector)].find(el => visible(el) && /membership pending/i.test(el.innerText));
      const gotIt = popup && controls(popup).find(el => /^got it$/i.test(label(el)));
      if (gotIt) { await act(gotIt, () => gotIt.click()); return; }
    }
    if (outcome) {
        if (await send({ type: 'finish', status: outcome, title: document.title })) {
          active = null;
          emailLookup = null;
          clearInterval(timer);
        }
      return;
    }
    if (active.mode === 'joined') {
      if (pageControls.some(el => /^(?:join group|request to join|join for free)$/i.test(label(el)))) stop('unavailable');
      return;
    }
    const dialog = [...document.querySelectorAll(dialogSelector)].filter(visible).at(-1) ||
      [...document.forms].find(form => visible(form) && /membership questions|answer (?:the )?questions/i.test(form.innerText));
    let name, button;
    if (dialog) {
      if (!active.steps.length) return;
      name = 'submit';
      button = await defaultSubmit(dialog);
    } else if (route.page === 'plans') {
      name = 'plan';
      button = controls(document).find(el => /^join\s+\S/i.test(label(el)) && freePlan(el));
    } else if (freeGroup()) {
      name = 'join';
      button = controls(document).find(el => /^(?:join group|request to join|join for free)$/i.test(label(el)));
    }
    if (!active || !button || active.steps.includes(name) && !active.retryUiSteps?.includes(name)) return;
    if (button.matches('a[href]') && landing(button.href)?.slug !== route.slug) return;
    const actionURL = location.href;
    const current = active;
    await act(button, async () => {
      if (await send({ type: 'step', name, title: document.title }) && current === active && location.href === actionURL &&
          button.isConnected && visible(button)) {
        if (!current.steps.includes(name)) current.steps.push(name);
        if (current.retryUiSteps) current.retryUiSteps = current.retryUiSteps.filter(step => step !== name);
        button.click();
      }
    });
  }

  (async () => {
    await settingsReady;
    const intent = await send({ type: 'read' });
    if (!intent || intent.slug !== landing(location.href)?.slug) return;
    active = intent;
    timer = setInterval(() => { void tick().catch(() => {}); }, 300);
  })();
})();
