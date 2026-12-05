const toggle = document.getElementById('enabled-toggle');
const list = document.getElementById('activity-list');
const error = document.getElementById('panel-error');
let entries = [];
let renderVersion = 0;

const statuses = {
  visiting: ['Checking', 'Checking your existing membership before publishing the saved draft.'],
  joining: ['Joining', 'Taking care of the steps. You can follow along on Skool.'],
  joined: ['Joined', 'You’re in. Your new community is ready to explore.'],
  pending: ['Pending', 'Your request is in. The community’s admins will review it.'],
  stopped: ['Paused', 'Joining stopped. Open the community to continue on Skool.']
};

function statusOf(entry) {
  if (entry.status === 'joining' && Date.now() >= entry.until) return 'stopped';
  return entry.status === 'joining' && entry.existing ? 'visiting' : entry.status;
}

function nameOf(entry) {
  return entry.title || entry.slug.replace(/-\d+$/, '').split('-').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}

function initials(name) {
  return name.split(/\s+/).slice(0, 2).map(word => word.charAt(0)).join('').toUpperCase();
}

function showError(message) {
  error.textContent = message;
  error.hidden = false;
}

async function openCommunity(entry) {
  try {
    const tab = await chrome.tabs.get(entry.tabId);
    const url = tab.url && new URL(tab.url);
    if (url && ['https://www.skool.com', 'https://skool.com'].includes(url.origin) &&
        url.pathname.split('/')[1] === entry.slug) {
      await chrome.tabs.update(entry.tabId, { active: true });
      return;
    }
  } catch {
    // The original community tab may have been closed.
  }
  await chrome.runtime.sendMessage({ type: 'openPage', url: 'https://www.skool.com/' + encodeURIComponent(entry.slug) });
}

async function render() {
  const version = ++renderVersion;
  const [session, settings] = await Promise.all([
    chrome.storage.session.get(['panel:entries', 'panel:batch', 'panel:totals', 'panel:memberships', 'approval:probe', 'account:lookup']),
    chrome.storage.local.get(['autoJoinEnabled', 'communityMode', 'membershipRequests'])
  ]);
  if (version !== renderVersion) return;
  entries = session['panel:entries'] || [];
  const enabled = true;
  toggle.checked = true;
  const mode = ['joined', 'both'].includes(settings.communityMode) ? settings.communityMode : 'new';
  document.querySelectorAll('#community-mode input').forEach(input => { input.checked = mode === 'both' || input.value === mode; });
  document.getElementById('mode-description').textContent = mode === 'both'
    ? 'Alternate between joining new free communities and posting in joined communities. Keep a 30–60 second break between communities.' : mode === 'joined'
    ? 'Find your joined communities, verify membership, and publish your draft. Choose a random unvisited community each time.'
    : 'Randomly choose new free communities, join, and publish your saved draft.';
  const summary = document.getElementById('membership-summary');
  summary.hidden = mode === 'new';
  summary.textContent = session['panel:memberships'] ? session['panel:memberships'].length + ' joined communities discovered in your account.' : 'Your memberships will be read from Skool when this mode starts.';
  document.getElementById('automation-description').textContent = mode === 'both' ? 'Always on · new and joined communities' : mode === 'joined' ? 'Always on · posts in joined communities' : 'Always on · joins random free communities';
  document.getElementById('joined-count').textContent = session['panel:totals']?.joined ?? entries.filter(entry => entry.status === 'joined').length;
  const requests = Object.values(settings.membershipRequests || {});
  const pending = requests.filter(record => record.status === 'pending');
  document.getElementById('pending-count').textContent = settings.membershipRequests ? pending.length : session['panel:totals']?.pending ?? entries.filter(entry => entry.status === 'pending').length;
  const nextCheck = pending.length ? Math.min(...pending.map(record => record.nextCheckAt || Date.now())) : null;
  const checkNeedsSignIn = pending.some(record => record.lastResult === 'signin');
  const checkUncertain = pending.some(record => ['unknown', 'interrupted'].includes(record.lastResult));
  document.getElementById('approval-summary').textContent = pending.length
    ? pending.length + ' pending · checked hourly. Next check: ' + new Date(nextCheck).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) +
      (checkNeedsSignIn ? '. Sign in to Skool so approvals can be checked.' : checkUncertain ? '. Last check could not confirm membership; retrying hourly.' : '')
    : 'No pending requests. New requests will be checked every hour while Chrome is running.';
  document.getElementById('activity-count').textContent = entries.length + (entries.length === 1 ? ' community' : ' communities');
  document.getElementById('empty-activity').hidden = entries.length > 0;
  const batch = session['panel:batch'];
  document.getElementById('queue-info').hidden = !batch;
  if (batch) {
    const visiting = (batch.mode === 'both' ? batch.sourceMode : mode) === 'joined';
    const messages = {
      running: visiting ? ['Checking existing membership', 'Open an existing community and publish your draft.'] : ['Continuous joining is on', 'Join or request membership, then move to the next group.'],
      posting: ['Publishing your draft', 'Using the default category and checking that the post appears.'],
      scanning: visiting ? ['Finding joined communities', batch.scanNotice || 'Reading memberships from your signed-in Skool account.'] : ['Finding more communities', 'Loading more free groups. Joining continues automatically.'],
      cooldown: ['Waiting before the next community', 'Taking a 30–60 second break before joining again.'],
      complete: ['Finding more communities', 'The loop will continue with more free groups.'],
      waiting: ['Continuous joining is on', 'Submitted requests are recorded while joining continues.'],
      paused: ['Automation is waiting', batch.pauseReason || 'Waiting for the current manual step, then continuing automatically.'],
      stopped: ['Loop stopped', batch.pauseReason || 'Press Start selected mode to continue.']
    };
    const [heading, caption] = messages[batch.status];
    document.getElementById('queue-heading').textContent = session['approval:probe'] ? 'Checking membership approval' : session['account:lookup'] ? 'Reading your account email' : heading;
    document.getElementById('queue-caption').textContent = session['approval:probe'] || session['account:lookup'] ? 'Using this tab, then returning to the previous page.' : enabled && batch.recoveryNotice || caption;
    document.getElementById('queue-count').textContent = batch.status === 'cooldown'
      ? Math.max(0, Math.ceil((batch.nextJoinAt - Date.now()) / 1000)) + 's'
      : batch.remaining.length + ' left';
  }
  const current = entries[0];
  if (current) {
    const name = nameOf(current);
    const status = statusOf(current);
    document.getElementById('current-name').textContent = name;
    document.getElementById('current-avatar').textContent = initials(name);
    document.getElementById('current-domain').textContent = 'skool.com/' + current.slug;
    document.getElementById('current-message').textContent = statuses[status][1];
    document.getElementById('steps').hidden = Boolean(current.existing);
    const post = document.getElementById('current-post');
    post.hidden = !current.postStatus;
    post.textContent = current.postStatus ? ({
      posting: 'Publishing your draft…', posted: current.postDetail || 'Draft published.',
      skipped: 'Post skipped: ', failed: 'Post failed: ', unconfirmed: 'Post not confirmed: '
    }[current.postStatus] + (['posting', 'posted'].includes(current.postStatus) ? '' : current.postDetail || 'See the community.')) : '';
    const pill = document.getElementById('current-status');
    pill.textContent = statuses[status][0];
    pill.dataset.status = status;
    const complete = ['joined', 'pending'].includes(status);
    const finished = [true, current.steps.includes('join') || current.steps.includes('plan'), current.steps.includes('submit'), complete];
    const nextStep = finished.findIndex(value => !value);
    [...document.querySelectorAll('#steps li')].forEach((item, index) => {
      const done = complete || finished[index];
      item.className = done ? 'done' : status === 'joining' && index === nextStep ? 'current' : '';
      item.querySelector('.step-dot').textContent = done ? '✓' : String(index + 1);
    });
  }
  list.replaceChildren();
  for (const entry of entries.slice(0, 8)) {
    const name = nameOf(entry);
    const status = statusOf(entry);
    const row = document.createElement('button');
    row.className = 'activity-row';
    row.setAttribute('aria-label', 'Open ' + name);
    const avatar = document.createElement('span');
    avatar.className = 'activity-avatar';
    avatar.textContent = initials(name);
    const copy = document.createElement('span');
    copy.className = 'activity-copy';
    const title = document.createElement('span');
    title.className = 'activity-name';
    title.textContent = name;
    const time = document.createElement('span');
    time.className = 'activity-time';
    time.textContent = new Date(entry.startedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + (entry.existing ? ' · Existing member' : ' · Free plan');
    if (entry.postStatus) time.textContent += ' · ' + ({ posted: 'Posted', posting: 'Posting', skipped: 'Post skipped', failed: 'Post failed', unconfirmed: 'Post unconfirmed' }[entry.postStatus]);
    copy.append(title, time);
    const pill = document.createElement('span');
    pill.className = 'status-pill';
    pill.dataset.status = status;
    pill.textContent = statuses[status][0];
    row.append(avatar, copy, pill);
    row.addEventListener('click', () => openCommunity(entry).catch(() => showError('Couldn’t open this community. Please try again.')));
    list.append(row);
  }
}

document.getElementById('community-mode').addEventListener('change', async event => {
  const input = event.target;
  if (!input.matches('input[name="communityMode"]')) return;
  const message = document.getElementById('mode-saved');
  const selected = [...document.querySelectorAll('#community-mode input:checked')];
  if (!selected.length) { input.checked = true; message.textContent = 'Keep at least one workflow selected for continuous automation.'; return; }
  const mode = selected.length === 2 ? 'both' : selected[0].value;
  try {
    await chrome.storage.local.set({ communityMode: mode });
    message.textContent = mode === 'both' ? 'Saved. Both workflows are enabled.' : 'Saved. The checked workflow is enabled.';
  } catch { message.textContent = 'Couldn’t save the mode. Please try again.'; await render(); }
});
document.getElementById('discover').addEventListener('click', async () => {
  try {
    await chrome.storage.local.set({ autoJoinEnabled: true });
    const started = await chrome.runtime.sendMessage({ type: 'startLoop' });
    if (!started) showError('Couldn’t start joining. Reload the extension and try again.');
  } catch {
    showError('Couldn’t start joining. Reload the extension and try again.');
  }
});
document.getElementById('open-skool').addEventListener('click', () =>
  chrome.runtime.sendMessage({ type: 'openPage', url: 'https://www.skool.com/' }).catch(() => showError('Couldn’t open Skool. Please try again.')));
chrome.storage.onChanged.addListener(() => { void render().catch(() => showError('Couldn’t refresh your activity.')); });

function answerRow(question = '', answer = '') {
  const row = document.createElement('div');
  row.className = 'answer-row';
  const prompt = document.createElement('input');
  prompt.placeholder = 'Question contains…';
  prompt.setAttribute('aria-label', 'Question contains');
  prompt.value = question;
  const response = document.createElement('textarea');
  response.placeholder = 'Your simple answer';
  response.setAttribute('aria-label', 'Saved answer');
  response.rows = 2;
  response.value = answer;
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'text-button';
  remove.textContent = 'Remove answer';
  remove.addEventListener('click', () => row.remove());
  row.append(prompt, response, remove);
  document.getElementById('answer-rows').append(row);
}

document.getElementById('add-answer').addEventListener('click', () => answerRow());
document.getElementById('draft-form').addEventListener('submit', async event => {
  event.preventDefault();
  const enteredTitle = document.getElementById('post-title').value.trim();
  const body = document.getElementById('post-body').value;
  const title = enteredTitle || body.trim().split(/\r?\n/)[0].slice(0, 100);
  const enabled = document.getElementById('post-enabled').checked;
  const message = document.getElementById('draft-saved');
  if (enabled && !body.trim()) { message.textContent = 'Write your draft before enabling posting.'; return; }
  try {
    await chrome.storage.local.set({ postDraft: { title, body, enabled } });
    message.textContent = enabled ? 'Saved. This draft will be used in your selected posting mode.' : 'Saved. Automatic posting is off.';
  } catch { message.textContent = 'Couldn’t save your draft. Try again.'; }
});
document.getElementById('answers-form').addEventListener('submit', async event => {
  event.preventDefault();
  const message = document.getElementById('answers-saved');
  const joinFallback = document.getElementById('join-fallback').value.trim();
  const joinEmail = document.getElementById('join-email').value.trim();
  const joinAnswers = [...document.querySelectorAll('.answer-row')].map(row => ({
    question: row.querySelector('input').value.trim(), answer: row.querySelector('textarea').value.trim()
  })).filter(row => row.question || row.answer);
  if (!joinFallback || joinAnswers.some(row => !row.question || !row.answer)) { message.textContent = 'Give each saved question an answer, and keep the default answer filled in.'; return; }
  try {
    await chrome.storage.local.set({ joinFallback, joinEmail, joinAnswers });
    message.textContent = 'Saved. Join questions will use these answers automatically.';
  } catch { message.textContent = 'Couldn’t save your answers. Try again.'; }
});
void chrome.storage.local.get(['postDraft', 'joinAnswers', 'joinFallback', 'joinEmail']).then(settings => {
  document.getElementById('post-title').value = settings.postDraft?.title || '';
  document.getElementById('post-body').value = settings.postDraft?.body || '';
  document.getElementById('post-enabled').checked = settings.postDraft?.enabled !== false;
  document.getElementById('join-fallback').value = settings.joinFallback || 'I’d like to learn from other members.';
  document.getElementById('join-email').value = settings.joinEmail || '';
  for (const row of settings.joinAnswers || [
    { question: 'why do you want to join', answer: 'I’d like to learn and connect with other members.' },
    { question: 'how did you hear', answer: 'I found this community on Skool.' },
    { question: 'community rules', answer: 'Yes, I’ll follow the community rules.' }
  ]) answerRow(row.question, row.answer);
}).catch(() => showError('Couldn’t load your draft and answers.'));
setInterval(() => { void render().catch(() => {}); }, 1000);
void render().catch(() => showError('Couldn’t load your activity. Reopen the extension to try again.'));
