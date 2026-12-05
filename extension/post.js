(() => {
  const send = async msg => { try { return await chrome.runtime.sendMessage({ ...msg, ...(job ? { jobId: job.id, jobGeneration: job.generation || 0 } : {}) }); } catch { return false; } };
  const norm = value => (value || '').trim().replace(/\s+/g, ' ');
  const visible = el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
  const text = el => norm(el.innerText || el.value || el.getAttribute('aria-label'));
  const controls = root => [...root.querySelectorAll('button, input[type=submit], a, [role=button], [role=option], [role=menuitem], .skool-ui-dropdown-option')]
    .filter(el => visible(el) && !el.matches(':disabled, [aria-disabled=true]'));
  const general = value => /^(?:general|general discussion)$/i.test(norm(value).replace(/^[^\p{L}]+/u, ''));
  let job, timer, busy = false, openedAt = 0, categoryOpened = false, categorySelected = false;
  let categoryRoot, categoryExpected = '', categoryOpenedAt = 0;
  const act = createPacedAction(() => job);
  let previousLinks = new Set();

  function composer() {
    const title = [...document.querySelectorAll('input,textarea')].find(el => visible(el) &&
      /title/i.test(el.placeholder || el.getAttribute('aria-label') || el.name));
    if (!title) return null;
    for (let root = title.parentElement; root && root !== document.body; root = root.parentElement) {
      if (root.querySelector('[contenteditable=true],textarea') && [...root.querySelectorAll('button,input[type=submit],[role=button]')]
        .some(el => visible(el) && /^post$/i.test(text(el)))) return root;
    }
    return null;
  }

  function setField(el, value) {
    if (el.isContentEditable) {
      el.focus();
      const selection = getSelection();
      const range = document.createRange();
      range.selectNodeContents(el);
      selection.removeAllRanges();
      selection.addRange(range);
      document.execCommand('insertText', false, value);
    } else {
      const prototype = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, 'value').set.call(el, value);
    }
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function existingOwnPost() {
    const avatar = [...document.querySelectorAll('button img[alt]')].find(visible);
    const name = norm(avatar?.alt);
    if (!name) return null;
    const titles = [...document.querySelectorAll('a[href]')].filter(link => visible(link) && text(link) === norm(job.title) &&
      new URL(link.href).origin === location.origin && new URL(link.href).pathname.startsWith('/' + job.slug + '/'));
    for (const link of titles) {
      for (let card = link.parentElement; card && card !== document.body; card = card.parentElement) {
        const content = norm(card.innerText);
        if (content.length > norm(job.body).length + 1500) break;
        if (content.includes(norm(job.body)) && [...card.querySelectorAll('a[href*="/@"]')].some(author => text(author) === name)) return link.href;
      }
    }
    return null;
  }

  async function finish(status, detail, url) {
    if (await send({ type: 'finishPost', status, detail, url })) {
      job = null;
      clearInterval(timer);
    }
  }

  async function tick() {
    if (!job || busy || document.readyState === 'loading') return;
    busy = true;
    try {
      const current = await send({ type: 'readPost' });
      if (!current) { job = null; clearInterval(timer); return; }
      job = current;
      if (job.beforeLinks) previousLinks = new Set(job.beforeLinks);
      const restriction = [...document.querySelectorAll('h1,h2,h3,p,div,span')].find(el => visible(el) &&
        /^(?:posting unlocks at level \d+|you need\s+\d+\s+points to post in this community\b)/i.test(norm(el.innerText)) &&
        norm(el.innerText).length < 400);
      if (restriction && job.stage !== 'submitting') return finish('skipped', norm(restriction.innerText));
      const dialog = composer();
      if (job.stage === 'submitting') {
        const error = [...document.querySelectorAll('[role=alert]')].find(el => visible(el) && /failed|error|not allowed|cannot post|unable/i.test(text(el)));
        if (error) return finish('unconfirmed', text(error));
        if (dialog) return;
        // Confirm a new feed item or post page, rather than treating the click as success.
        const headings = [...document.querySelectorAll('h1,h2,h3,a[href]')].filter(el =>
          visible(el) && text(el) === norm(job.title));
        const match = headings.find(el => {
          const link = el.closest('a[href]') || el.querySelector('a[href]');
          if (!link) return false;
          const url = new URL(link.href);
          return url.origin === location.origin && url.pathname.startsWith('/' + job.slug + '/') &&
            !previousLinks.has(link.href) && !/\/(about|plans|classroom|calendar|members)(?:\/|$)/.test(url.pathname);
        });
        const titleVisible = headings.length || [...document.querySelectorAll('span,[role=heading]')]
          .some(el => visible(el) && text(el) === norm(job.title));
        const onPostPage = location.pathname.split('/').length === 3 &&
          !/\/(about|plans|classroom|calendar|members)$/.test(location.pathname) && titleVisible &&
          norm(document.body.innerText).includes(norm(job.body));
        if (match || onPostPage) return finish('posted', 'Draft published.',
          match ? (match.closest('a[href]') || match.querySelector('a[href]')).href : location.href);
        return;
      }
      if (!dialog) {
        const existing = existingOwnPost();
        if (existing) return finish('existing', 'This draft is already published in this community.', existing);
        const welcome = [...document.querySelectorAll('.skool-ui-base-modal, [role=dialog], [aria-modal=true]')]
          .find(el => visible(el) && /welcome|you.re in|successfully joined|membership approved/i.test(el.innerText));
        const acknowledge = welcome && controls(welcome).find(el => /^got it$/i.test(text(el)));
        if (acknowledge) { await act(acknowledge, () => acknowledge.click()); return; }
        if (Date.now() - openedAt > 3000) {
          const open = [...document.querySelectorAll('button,[role=button],input[placeholder],textarea[placeholder],div,p,span')]
            .find(el => visible(el) && /^write something(?:\.\.\.|…)?$/i.test(norm(el.placeholder || text(el))));
          if (open) await act(open, () => { openedAt = Date.now(); open.click(); });
        }
        return;
      }
      if (categoryRoot !== dialog) {
        categoryRoot = dialog;
        categoryOpened = categorySelected = false;
        categoryExpected = '';
        categoryOpenedAt = 0;
      }
      const title = [...dialog.querySelectorAll('input,textarea')].find(el => visible(el) &&
        /title/i.test(el.placeholder || el.getAttribute('aria-label') || el.name));
      const body = [...dialog.querySelectorAll('[contenteditable=true],textarea')].find(el => visible(el) && el !== title);
      if (!title || !body) return;
      if (title.maxLength > 0 && job.title.length > title.maxLength) return finish('skipped', 'Draft title exceeds the community limit.');
      if (body.maxLength > 0 && job.body.length > body.maxLength) return finish('skipped', 'Draft body exceeds the community limit.');
      if (norm(title.value) !== norm(job.title)) { await act(title, () => setField(title, job.title)); return; }
      if (norm(body.isContentEditable ? body.innerText : body.value) !== norm(job.body)) { await act(body, () => setField(body, job.body)); return; }
      const select = [...dialog.querySelectorAll('select')].find(visible);
      let category;
      if (select) {
        const options = [...select.options].filter(option => !option.disabled && !option.hidden && option.value);
        const option = options.find(option => general(option.textContent)) || options.find(option => option.selected) || options[0];
        if (!option) return finish('skipped', 'No posting category is available.');
        if (select.value !== option.value) {
          await act(select, () => { select.value = option.value; select.dispatchEvent(new Event('change', { bubbles: true })); });
          return;
        }
        category = true;
      } else {
        const options = controls(document).filter(el => el.matches('[role=option], [role=menuitem], .skool-ui-dropdown-option'));
        // Skool's category button can be plain text plus a chevron, without
        // aria-haspopup. Icon-only toolbar buttons have no category label.
        const plainPickers = controls(dialog).filter(el => el.matches('button') && el.querySelector('svg') && text(el) &&
          text(el).length < 100 && !/^(?:post|cancel|close|add|attach|upload|video|poll|gif|emoji)(?:\b|$)/i.test(text(el)) && !el.closest('[role=toolbar]'));
        const picker = controls(dialog).find(el => /^(?:select|choose)(?: a)? category$/i.test(text(el)) || el.matches('[aria-haspopup=listbox], [role=combobox]')) || plainPickers.at(-1);
        category = controls(dialog).find(el => general(text(el)) &&
          !el.matches('[role=option], [role=menuitem], .skool-ui-dropdown-option') && !el.closest('[role=listbox], [role=menu]'));
        const pickerLabel = picker && text(picker);
        const selectedLabel = pickerLabel && !/^(?:select|choose)(?: a)? category$/i.test(pickerLabel);
        if (categorySelected && (!picker || selectedLabel && (norm(pickerLabel).toLowerCase() === categoryExpected.toLowerCase() || general(pickerLabel) && general(categoryExpected)))) category = true;
        if (!category) {
          if (categoryOpened && options.length) {
            const choice = options.find(el => general(text(el))) || options.find(el => norm(text(el)) === norm(pickerLabel)) ||
              options.find(el => el.getAttribute('aria-selected') === 'true') || options[0];
            await act(choice, () => { categoryExpected = text(choice); choice.click(); categorySelected = true; });
            return;
          }
          if (picker && !categoryOpened) {
            await act(picker, () => { categoryOpened = true; categoryOpenedAt = Date.now(); picker.click(); });
            return;
          }
          // A valid existing default does not require another selection. Some
          // single-category communities omit the category control entirely.
          if (!picker && !options.length || categoryOpened && selectedLabel && !options.length && Date.now() - categoryOpenedAt >= 2000) category = true;
          if (!category) return;
        }
      }
      const publish = controls(dialog).find(el => /^post$/i.test(text(el)));
      if (!publish || !category || !title.value.trim() || !norm(body.isContentEditable ? body.innerText : body.value)) return;
      previousLinks = new Set([...document.querySelectorAll('a[href]')].map(el => el.href));
      const currentJob = job;
      await act(publish, async () => {
        if (await send({ type: 'beginPostSubmit', beforeLinks: [...previousLinks] }) && job === currentJob && publish.isConnected) {
          job.stage = 'submitting';
        }
      });
    } catch { /* A navigating page is retried; submission is claimed at most once. */ }
    finally { busy = false; }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.autoJoinEnabled?.newValue === false) { job = null; clearInterval(timer); }
  });
  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (msg.type === 'postHealth') reply(Boolean(job && job.id === msg.id && (msg.generation || 0) === (job.generation || 0)));
  });
  for (const type of ['click', 'keydown']) window.addEventListener(type, event => {
    if (!event.isTrusted || !job) return;
    const editor = composer();
    if (editor && editor.contains(event.target)) void send({ type: 'pausePost' });
  }, true);
  window.addEventListener('pagehide', () => { job = null; clearInterval(timer); });
  void (async () => {
    job = await send({ type: 'readPost' });
    if (job) timer = setInterval(() => void tick(), 400);
  })();
})();
