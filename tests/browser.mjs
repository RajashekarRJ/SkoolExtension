// Run with Node 22+ and a Chrome with the CDP Extensions domain (Chrome 136+).
// By default pages are local fixtures. --live checks the public site in a fresh
// signed-out profile, through the point where Skool requires authentication.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const profile = await realpath(await mkdtemp(join(tmpdir(), 'skool-join-test-')));
const extension = fileURLToPath(new URL('../extension/', import.meta.url));
const live = process.argv.includes('--live');
const chrome = spawn(process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', [
  '--headless', '--no-first-run', '--disable-background-networking', '--disable-gpu',
  ...(live ? [] : ['--host-resolver-rules=MAP * ~NOTFOUND']), '--remote-debugging-pipe',
  '--enable-unsafe-extension-debugging', '--user-data-dir=' + profile, 'about:blank'
], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true });
let seq = 0, buffer = '', session, sourceSession, extensionId, scenario = '';
const calls = new Map();
const scriptErrors = [];
const scriptRequests = new Map();
function backgroundCall(promise) {
  void promise.catch(error => {
    if (!/session.*not found|target.*closed|no target with given id/i.test(error.message)) {
      scriptErrors.push(error.message);
      console.error(error.message);
    }
  });
}
const closed = new Promise(resolve => chrome.once('exit', resolve));
function rpc(method, params = {}, sessionId) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    calls.set(id, { resolve, reject, error: new Error(method) });
    chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
  });
}
chrome.once('exit', code => {
  for (const { reject } of calls.values()) reject(Error('Chrome exited: ' + code));
});
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const origin = 'https://www.skool.com';
const draftTitle = 'Hello from a new member';
const draftBody = 'Hi everyone!\nI’m here to learn <new things> & connect.';
let fixturePostBody = draftBody;
function postFeed(group) {
  const customCategory = ['post-default','post-no-general','post-visible-menu'].includes(group);
  return `<div onclick="document.querySelector('#composer').hidden=false"><span>Write something...</span></div>
    <div id="composer" class="${group === 'third' ? 'inline-post-editor' : 'skool-ui-base-modal'}" hidden><input placeholder="Title" maxlength="150">
    <div contenteditable="true" role="textbox"></div>
    ${customCategory ? `<div><button id="category" data-value="default">Community talk<svg width="10" height="10"></svg></button>
      <div id="categories" hidden><div class="skool-ui-dropdown-option" aria-selected="true" onclick="selectCategory('default','Community talk')">Community talk</div>
      ${group === 'post-no-general' ? '' : '<div class="skool-ui-dropdown-option" onclick="selectCategory(\'general\',\'General discussion\')">General discussion</div>'}</div></div>` : group === 'post-no-category' ? '' : group === 'example' ? `<button id="category" aria-haspopup="listbox" data-value="">Select a category</button>
    <div id="categories" hidden><div tabindex="-1" class="skool-ui-dropdown-option">Announcements</div><div tabindex="-1" class="skool-ui-dropdown-option" id="general-option">💬 General</div></div>` :
    `<select><option value="default">Community talk</option>${group === 'third' ? '' : '<option value="general">General discussion</option>'}</select>`}
    <button id="publish" ${group === 'post-aria' ? 'aria-label="Post"' : ''} disabled onclick="publishPost()">${group === 'post-aria' ? '<svg width="16" height="16"></svg>' : 'Post'}</button></div>
    <script>
    document.querySelector('#composer').addEventListener('input',()=>{
      const ready=!!(document.querySelector('input').value.trim() && document.querySelector('[contenteditable]').innerText.trim());
      if (${JSON.stringify(group)} === 'post-late' && ready) setTimeout(()=>document.querySelector('#publish').disabled=false,1500);
      else document.querySelector('#publish').disabled=!ready;
    });
    if(document.querySelector('#category')) {
      document.querySelector('#category').onclick=()=>document.querySelector('#categories').hidden=false;
      if(document.querySelector('#general-option')) document.querySelector('#general-option').onclick=()=>{
        document.querySelector('#category').textContent='💬 General'; document.querySelector('#category').dataset.value='general';
        document.querySelector('#categories').hidden=true;
      };
    }
    function selectCategory(value,label) {
      document.querySelector('#category').dataset.value=value;
      document.querySelector('#category').innerHTML=label+'<svg width="10" height="10"></svg>';
      if(${JSON.stringify(group)}!=='post-visible-menu') document.querySelector('#categories').hidden=true;
    }
    if (${JSON.stringify(group)} === 'fourth' && localStorage.getItem('fixturePost:fourth')) document.querySelector('#composer').hidden=false;
    function publishPost(){
      const title=document.querySelector('input').value, body=document.querySelector('[contenteditable]').innerText;
      if(title!==${JSON.stringify(draftTitle)} || body.replace(/\\s+/g,' ').trim()!==${JSON.stringify(fixturePostBody.replace(/\s+/g, ' ').trim())} || (document.querySelector('select')?.value || document.querySelector('#category')?.dataset.value || 'default')!==${JSON.stringify(['third','post-no-general','post-no-category'].includes(group) ? 'default' : 'general')}) throw Error('Wrong draft or category');
      localStorage.setItem('fixturePost:${group}',Number(localStorage.getItem('fixturePost:${group}')||0)+1);
      document.querySelector('#publish').disabled=true;
      if (${JSON.stringify(group)} === 'fourth') return;
      setTimeout(()=>{
        document.querySelector('#composer').hidden=true;
        if (${JSON.stringify(group)} === 'example') { location.href='/example/hello-from-a-new-member'; return; }
        const article=document.createElement('article'),link=document.createElement('a'),p=document.createElement('p');
        link.href='/${group}/hello-from-a-new-member';link.textContent=title;p.textContent=body;article.append(link,p);document.body.append(article);
      },500);
    }</script>`;
}
function page(url) {
  const path = new URL(url).pathname;
  if (/^\/post-(?:default|no-general|visible-menu|aria|late|no-category)$/.test(path)) return '<h1>Post regression fixture</h1><button>Settings</button>'+postFeed(path.slice(1));
  const cards = '<style>a span{display:block}</style><a target="_blank" href="/example/about?utm_campaign=discovery_browse_group_link"><span>Example community</span><span>Free</span></a><a target="_blank" href="/another/about"><span>Another community</span><span>Free</span></a><a target="_blank" href="/third/about"><span>Third community</span><span>Free</span></a><a target="_blank" href="/paid-community/about"><span>Paid community</span><span>$9/month</span></a><a href="/another/about"><span>Duplicate</span><span>Free</span></a>';
  if (path === '/settings') return '<body><script>document.body.innerHTML="<h3>Email</h3><p>member@example.test</p>"</script>';
  if (scenario === 'both') {
    if (path === '/') return '<div aria-roledescription="sortable"><a href="/combo-member">Member</a></div><div aria-roledescription="sortable"><a href="/combo-second">Second member</a></div>';
    if (path === '/discovery') return '<a href="/combo-new/about"><div>New group</div><div>Free</div></a><a href="/combo-other/about"><div>Other new group</div><div>Free</div></a><button disabled>Next</button>';
    if (['/combo-new/about','/combo-other/about'].includes(path)) return '<section><div>Private</div><div>10 members</div><div>Free</div></section><button onclick="location.href=location.pathname.replace(\'/about\',\'\')">Join group</button>';
    if (['/combo-new','/combo-other','/combo-member','/combo-second'].includes(path)) return '<h1>Combined workflow</h1><button>Settings</button>' + postFeed(path.slice(1));
  }
  if (path === '/approval-ready') return '<h1>Approved community</h1><button>Settings</button>' + postFeed('approval-ready');
  if (path === '/approval-pending') return '<h1>Pending community</h1><button disabled>Membership Pending</button>';
  if (path === '/approval-signin') return '<div role="dialog"><h2>Log in</h2><p>Create your account</p></div>';
  if (path === '/') return scenario === 'joined' ? `<div aria-roledescription="sortable" role="button"><a href="/member-one">One</a></div>
    <div aria-roledescription="sortable" role="button"><a href="/member-two">Two</a></div>
    <div aria-roledescription="sortable" role="button"><a href="/expired-member">Expired</a></div>
    <div aria-roledescription="sortable" role="button"><a href="/member-one">Duplicate</a></div>
    <a href="/never-join">Not a membership</a><a href="/another/about">Not a membership card</a>` : cards;
  if (['/member-one','/member-two'].includes(path)) return '<h1>Existing member</h1><button>Settings</button>' + postFeed(path.slice(1)) +
    (path === '/member-one' ? '<button><img alt="Test Member"></button><article><a href="/@test-member">Test Member</a><a href="/member-one/existing-post">' + draftTitle + '</a><p>' + draftBody.replaceAll('&','&amp;').replaceAll('<','&lt;') + '</p></article>' : '');
  if (path === '/expired-member') return '<section><div>Private</div><div>10 members</div><div>Free</div></section><button onclick="localStorage.setItem(\'unexpectedJoin\',\'yes\')">JOIN GROUP</button>';
  if (path === '/discovery' && scenario === 'homepage') {
    if (new URL(url).searchParams.get('p') === '2') {
      return '<a href="/fourth/about"><div>Fourth community</div><div>Free</div></a><button disabled>Next</button>';
    }
    return cards + '<button onclick="location.href=\'/discovery?pr=free&p=2\'">Next</button>';
  }
  if (path === '/discovery') return '<a href="/example/about">Example community</a>';
  if (path === '/example/hello-from-a-new-member') return '<span>' + draftTitle + '</span><p>' +
    draftBody.replaceAll('&','&amp;').replaceAll('<','&lt;') + '</p><button>Settings</button>';
  if (path === '/locked') return `<h1>Locked community</h1><button>Settings</button>
    <div onclick="document.querySelector('#level-notice').hidden=false">Write something</div>
    <div id="level-notice" hidden><h2>Posting unlocks at Level 2</h2><p>You need 5 points to post in this community.</p></div>`;
  if (['/example', '/another', '/third', '/fourth'].includes(path)) {
    return '<script>document.title="requested"</script><h1>' +
      (path === '/another' ? `Another community</h1><button disabled>Membership Pending</button>
        <div class="skool-ui-base-modal" role="dialog"><h2>Membership pending</h2><p>Admins are reviewing your request.</p>
        <button onclick="localStorage.setItem('pendingAckDelay',Date.now()-window.pendingShownAt);this.parentElement.remove()">GOT IT</button></div>
        <script>window.pendingShownAt=Date.now()</script>` :
        'Community</h1><button>Settings</button>' + (scenario === 'homepage' ? postFeed(path.slice(1)) : ''));
  }
  const group = path.split('/')[1] || 'example';
  if (path.endsWith('/plans')) {
    const showForm = ['homepage', 'second'].includes(scenario);
    const question = group === 'another' ? 'What is your favorite AI platform?' : 'What inspired you to join?';
    const expectedAnswer = group === 'another' ? 'I’m exploring different AI platforms.' : ['third', 'fourth'].includes(group) ? 'I want to learn with this community.' : 'I’d like to learn from other members.';
    const expectedEmail = group === 'fourth' ? 'override@example.test' : 'member@example.test';
    return `<section><div>$10/month</div><button onclick="document.title='paid'">Join premium</button></section>
      <section><div>$0/month</div><button onclick="${showForm ? "document.querySelector('.skool-ui-base-modal').hidden=false" : "document.title='standard'"}">Join Standard</button></section>
      <div class="skool-ui-base-modal" hidden><p>Answer questions to join group</p>
      <div><label>What is your email address?</label><input placeholder="Email address" oninput="this.dataset.updated=this.value"></div>
      <div><label>${question}</label><textarea maxlength="200" oninput="this.dataset.updated=this.value"></textarea></div>
      <div><label>What do you hope to learn about payment tools?</label><input id="extra-answer" required oninput="this.dataset.updated=this.value"></div>
      <div><label>Do you agree to follow the community rules and terms of membership?</label><div><button type="button" onclick="document.querySelector('#submit').disabled=false; this.className='selected'">Yes</button>
      <button type="button">No</button></div></div>
      <button id="submit" disabled onclick="if(document.querySelector('input').dataset.updated==='${expectedEmail}' && document.querySelector('textarea').dataset.updated==='${expectedAnswer}' && document.querySelector('#extra-answer').value.trim()) {this.disabled=true; document.title='submitting'; setTimeout(()=>location.href='/${group}',1200)}">Join group</button></div>`;
  }
  const price = scenario === 'paid' ? '$15/month' : 'Free';
  return `<section><div>Private</div><div>301 members</div><div>${price}</div></section>
    ${scenario === 'hydration' ? '<script id="__NEXT_DATA__" type="application/json">{}</script><script>setTimeout(()=>{document.querySelector("button").__reactProps$test={onClick:()=>{}}},900)</script>' : ''}
    ${scenario === 'loading' ? '<img src="/never-finishes">' : ''}
    <p>Our free tips</p><button onclick="go()">JOIN GROUP</button>
    <dialog><h2>Membership Questions</h2>${scenario === 'choices' ?
      '<input type="radio" name="why" value="learn">Learn<input type="radio" name="why" value="teach">Teach<select><option value="">Choose one</option><option value="beginner">Beginner</option></select>' :
      '<input required value="' + (scenario === 'defaults' ? 'Existing default' : '') + '">'}
    <button onclick="document.title='submitted'">Submit request</button></dialog>
    <script>function go() {
      document.title = 'clicked';
      if (['plans','homepage','second'].includes('${scenario}')) location.href='/${group}/plans';
      if (['defaults','blank','choices'].includes('${scenario}')) document.querySelector('dialog').showModal();
    }</script>`;
}
chrome.stdio[4].setEncoding('utf8').on('data', chunk => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf('\0')) !== -1) {
    const msg = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    if (msg.id) {
      const call = calls.get(msg.id);
      calls.delete(msg.id);
      if (msg.error) { call.error.message += ': ' + msg.error.message; call.reject(call.error); }
      else call.resolve(msg.result);
    } else if (msg.method === 'Target.attachedToTarget' && msg.params.waitingForDebugger) {
      const id = msg.params.sessionId;
      backgroundCall((async () => {
        if (msg.params.targetInfo.type === 'page') {
          await rpc('Runtime.enable', {}, id);
          if (live) await rpc('Network.enable', {}, id);
          if (!live) {
            await rpc('Fetch.enable', {}, id);
          }
          if (session === sourceSession && msg.params.targetInfo.targetId !== sourceTarget &&
              !msg.params.targetInfo.url.startsWith('chrome-extension:')) session = id;
        }
        await rpc('Runtime.runIfWaitingForDebugger', {}, id);
      })());
    } else if (msg.method === 'Network.requestWillBeSent' && msg.params.type === 'Script') {
      scriptRequests.set(msg.params.requestId, msg.params.request.url);
    } else if (msg.method === 'Network.loadingFailed' && scriptRequests.has(msg.params.requestId)) {
      console.log('Site script failed:', scriptRequests.get(msg.params.requestId), msg.params.errorText);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      scriptErrors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
      console.error('Fixture script error:', msg.params.exceptionDetails.exception?.description);
    } else if (msg.method === 'Fetch.requestPaused') {
      if (msg.params.request.url.startsWith('chrome-extension:')) {
        backgroundCall(rpc('Fetch.continueRequest', { requestId: msg.params.requestId }, msg.sessionId));
        continue;
      }
      if (new URL(msg.params.request.url).pathname === '/never-finishes') continue;
      backgroundCall((async()=>{
        const skool=(await rpc('Target.getTargets')).targetInfos.filter(target=>target.type==='page' && /^https:\/\/(?:www\.)?skool\.com\//.test(target.url));
        if(skool.length>1) scriptErrors.push('More than one Skool tab: '+skool.map(tab=>tab.url).join(', '));
      })());
      const path = new URL(msg.params.request.url).pathname;
      let title = 'untouched';
      if (['homepage', 'second'].includes(scenario)) {
        if (path.startsWith('/example')) title = 'Cedar Creators';
        if (path.startsWith('/another')) title = 'Design Circle';
      }
      const html = '<!doctype html><title>' + title + '</title>' + page(msg.params.request.url);
      backgroundCall(rpc('Fetch.fulfillRequest', { requestId: msg.params.requestId, responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }], body: Buffer.from(html).toString('base64')
      }, msg.sessionId));
    }
  }
});
const evalJS = async expression => (await rpc('Runtime.evaluate', { expression, returnByValue: true }, session)).result.value;
let sourceTarget;
async function until(check) {
  for (let i = 0; i < (live ? 600 : ['homepage', 'reload', 'joined', 'both', 'posting'].includes(scenario) ? 450 : 160); i++) {
    if (await check()) return;
    if (live && i === 25) console.log('Live control diagnostics:', await evalJS(`({
      ready:document.readyState,
      buttons:[...document.querySelectorAll('button')].map(el=>({text:el.innerText,react:Object.keys(el).some(k=>k.startsWith('__reactProps'))})).filter(el=>/join|log/i.test(el.text)),
      prices:[...document.querySelectorAll('span')].filter(el=>el.textContent.trim()==='Free').map(el=>el.parentElement.parentElement.innerText)
    })`));
    await wait(100);
  }
  throw Error('Timed out in ' + scenario + ': ' + await evalJS('JSON.stringify({path:location.pathname,title:document.title,formVisible:!!document.querySelector(".skool-ui-base-modal")?.offsetHeight,inputs:[...document.querySelectorAll("input,textarea")].map(el=>({filled:!!el.value,event:!!el.dataset.updated})),submit:document.querySelector("#submit")?.disabled})'));
}
const timeout = setTimeout(() => chrome.kill(), live ? 95000 : 360000);
async function publicSite() {
  let workerTarget, workerSession, state;
  try {
    // Observe the installed extension's own discovery. Do not click any cards.
    await until(async () => {
      const worker = (await rpc('Target.getTargets')).targetInfos.find(target => target.url === 'chrome-extension://' + extensionId + '/worker.js');
      if (!worker) return false;
      if (workerTarget !== worker.targetId) {
        workerTarget = worker.targetId;
        ({ sessionId: workerSession } = await rpc('Target.attachToTarget', { targetId: workerTarget, flatten: true }));
      }
      const result = await rpc('Runtime.evaluate', { expression: `(async()=>{
        const batch=(await chrome.storage.session.get('panel:batch'))['panel:batch'];
        return {batch,tab:batch && await chrome.tabs.get(batch.runnerTabId),
          scanner:batch?.scannerTabId && await chrome.tabs.get(batch.scannerTabId).catch(()=>null)};
      })()`, returnByValue: true, awaitPromise: true }, workerSession);
      state = result.result.value;
      if (!state?.batch?.currentSlug || !state.tab.url?.includes('/' + state.batch.currentSlug)) return false;
      const runner = (await rpc('Target.getTargets')).targetInfos.find(target => target.type === 'page' && target.url === state.tab.url);
      if (!runner) return false;
      ({ sessionId: session } = await rpc('Target.attachToTarget', { targetId: runner.targetId, flatten: true }));
      return true;
    });
    console.log('Live community found automatically:', state.batch.currentSlug);
    await until(async () => await evalJS(`/log in|sign up|create (?:your |an )?account/i.test(document.querySelector('.skool-ui-base-modal, [role=dialog]')?.innerText || '') || /\\/(?:login|signup)(?:\\/|$)/.test(location.pathname)`));
    console.log('pass: installed extension found a live free community and reached Skool authentication, with zero community clicks');
  } catch (err) {
    console.log('Live automatic discovery state:', state);
    console.log('Live browser state:', await evalJS(`({
      url:location.origin+location.pathname,title:document.title,ready:document.readyState,
      buttons:[...document.querySelectorAll('button')].map(el=>({text:el.innerText,react:Object.keys(el).some(k=>k.startsWith('__reactProps'))})),
      text:document.body?.innerText.slice(-1500)
    })`));
    const screenshot = await rpc('Page.captureScreenshot', { format: 'png' }, session);
    await writeFile(new URL('./live-result.png', import.meta.url), Buffer.from(screenshot.data, 'base64'));
    throw err;
  }
}
async function fixtureSite() {
  await rpc('Fetch.enable', {}, session);
  await rpc('Runtime.enable', {}, session);
  const navigate = path => rpc('Page.navigate', { url: origin + path }, session);
  await navigate('/example/about');
  await wait(1200);
  assert.equal(await evalJS('document.title'), 'untouched', 'Direct visits must not join');
  for (const [name, expected] of Object.entries({ free: 'clicked', loading: 'clicked', hydration: 'clicked', plans: 'standard', defaults: 'submitted', choices: 'submitted', blank: 'submitted', paid: 'untouched' })) {
    scenario = name;
    await navigate('/discovery');
    await until(async () => await evalJS('!!document.querySelector("a")'));
    const [x, y] = await evalJS('(()=>{const r=document.querySelector("a").getBoundingClientRect();return [r.x+3,r.y+3]})()');
    for (const type of ['mousePressed', 'mouseReleased']) await rpc('Input.dispatchMouseEvent', { type, button: 'left', clickCount: 1, x, y }, session);
    await until(async () => (await evalJS('location.pathname')).startsWith('/example/'));
    await until(async () => await evalJS('document.title') === expected);
    await wait(850);
    assert.equal(await evalJS('document.title'), expected, name);
    if (name === 'choices') {
      assert.equal(await evalJS('document.querySelector("input:checked")?.value'), 'learn');
      assert.equal(await evalJS('document.querySelector("select").value'), 'beginner');
    }
    console.log('pass:', name);
  }
  // Reproduce the reported failure with a discovery page open during reload.
  scenario = 'reload';
  await navigate('/discovery');
  await until(async () => await evalJS('!!document.querySelector("a")'));
  await evalJS('document.documentElement.dataset.beforeReload = "yes"');
  // CDP-loaded unpacked extensions are transient. Explicitly unload and load
  // them again to exercise invalidation followed by installation.
  await rpc('Extensions.uninstall', { id: extensionId });
  ({ id: extensionId } = await rpc('Extensions.loadUnpacked', { path: extension }));
  console.log('Installed unpacked extension:', extensionId);
  await until(async () => await evalJS('document.readyState === "complete" && !!document.querySelector("a") && !document.documentElement.dataset.beforeReload'));
  // Allow Chrome to finish reloading the extension before the next gesture.
  await wait(800);
  // Always-on installation may already be reading the account email. Finish
  // bootstrap, then isolate this direct-card regression from the automatic run.
  const reloadedWorker=(await rpc('Target.getTargets')).targetInfos.find(target=>target.url==='chrome-extension://'+extensionId+'/worker.js');
  const {sessionId:reloadedSession}=await rpc('Target.attachToTarget',{targetId:reloadedWorker.targetId,flatten:true});
  await rpc('Runtime.evaluate',{expression:`(async()=>{await queue;clearTimeout(scanTimer);
    await chrome.alarms.clear(loopAlarm);await chrome.alarms.clear(recoveryAlarm);
    await chrome.storage.session.remove(['panel:batch','account:lookup']);})()`,awaitPromise:true},reloadedSession);
  await navigate('/discovery');
  await until(async()=>await evalJS('document.readyState === "complete" && !!document.querySelector("a")'));
  assert.equal(await evalJS('location.pathname'), '/discovery');
  scenario = 'free';
  const [reloadX, reloadY] = await evalJS('(()=>{const r=document.querySelector("a").getBoundingClientRect();return [r.x+3,r.y+3]})()');
  for (const type of ['mousePressed', 'mouseReleased']) await rpc('Input.dispatchMouseEvent', {
    type, button: 'left', clickCount: 1, x: reloadX, y: reloadY
  }, session);
  await until(async () => await evalJS('document.title') === 'clicked');
  console.log('pass: extension reload with discovery open -> automatic recovery -> click joins');
  scenario = 'homepage';
  await navigate('/');
  await until(async () => await evalJS('!!document.querySelector("a[target=_blank]")'));
  sourceSession = session;
  await rpc('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true,
    filter: [{ type: 'page', exclude: false }] });
  let workerTarget, workerSession;
  async function extensionStatus(group) {
    const targets = (await rpc('Target.getTargets')).targetInfos;
    const worker = targets.find(target => target.url === 'chrome-extension://' + extensionId + '/worker.js');
    if (!worker) return {};
    if (workerTarget !== worker.targetId) {
      workerTarget = worker.targetId;
      ({ sessionId: workerSession } = await rpc('Target.attachToTarget', { targetId: worker.targetId, flatten: true }));
      await rpc('Runtime.evaluate', { expression: 'Math.random=()=>0;' }, workerSession);
    }
    const result = await rpc('Runtime.evaluate', { awaitPromise: true, returnByValue: true,
      expression: `(async()=>{const data=await chrome.storage.session.get(['panel:entries','panel:batch']);
        const entry=(data['panel:entries']||[]).find(row=>row.slug==='${group}');
        if(!entry)return {};
        return {entry,batch:data['panel:batch'],badge:await chrome.action.getBadgeText({tabId:entry.tabId}).catch(()=>null),
          intent:(await chrome.storage.session.get('join:'+entry.tabId))['join:'+entry.tabId]};})()`
    }, workerSession);
    return result.result.value;
  }
  async function workerEval(expression) {
    const result = await rpc('Runtime.evaluate', {
      expression: '(async()=>{' + expression + '})()', awaitPromise: true, returnByValue: true
    }, workerSession);
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }
  async function holdAutomation() {
    // Hold the fixture at a workflow boundary while installing the next scenario.
    await workerEval(`queue=queue.then(async()=>{const batch=(await chrome.storage.session.get('panel:batch'))['panel:batch'];
      await pauseAutomation(batch,'Waiting for the fixture editor.');
      const waiting=(await chrome.storage.session.get('panel:batch'))['panel:batch'];
      await chrome.storage.session.set({'panel:batch':{...waiting,resumeAfter:Date.now()+3600000}});
    });await queue;`);
  }
  async function releaseAutomation() {
    await workerEval(`queue=queue.then(async()=>{const batch=(await chrome.storage.session.get('panel:batch'))['panel:batch'];
      await chrome.storage.session.set({'panel:batch':{...batch,status:'scanning',pauseReason:'',resumeAfter:null}});
      await startAutomaticLoop(true);
    });await queue;`);
  }
  async function fixtureValue(key) {
    return workerEval(`const batch=(await chrome.storage.session.get('panel:batch'))['panel:batch'];
      const [result]=await chrome.scripting.executeScript({target:{tabId:batch.runnerTabId},world:'MAIN',
        args:[${JSON.stringify(key)}],func:key=>localStorage.getItem(key)}).catch(error=>{
          if(/Frame.*removed|No frame with id/i.test(error.message)) return [];throw error;
        });return result?.result;`);
  }
  async function finishCooldown(group) {
    await until(async () => (await extensionStatus(group)).batch?.status === 'cooldown');
    const before = await extensionStatus(group);
    const delay = before.batch.nextJoinAt - before.entry.updatedAt;
    assert.ok(delay >= 30000 && delay <= 60100, 'Each success must schedule a 30–60 second wait');
    assert.equal(before.intent, undefined, 'Do not arm the next group during the wait');
    const alarm = await workerEval('return await chrome.alarms.get("continue-joining");');
    assert.equal(alarm.scheduledTime, before.batch.nextJoinAt, 'Persist the deadline in a Chrome alarm');
    await workerEval('await continueLoop(); await startAutomaticLoop();');
    assert.equal((await extensionStatus(group)).batch.currentSlug, group, 'An early wakeup or Start cannot bypass the wait');
    if (group === 'example') {
      await workerEval('await chrome.storage.local.set({autoJoinEnabled:false});');
      await until(async () => await workerEval('return (await chrome.storage.local.get("autoJoinEnabled")).autoJoinEnabled;') === true);
      await until(async () => (await extensionStatus(group)).batch?.status === 'cooldown');
      assert.equal((await extensionStatus(group)).batch.nextJoinAt, before.batch.nextJoinAt, 'Repairing a disabled preference keeps the cooldown deadline');
    }
    // Advance only the stored deadline in this isolated test profile, so four
    // production-length waits do not make the fixture suite take four minutes.
    await workerEval(`queue=queue.then(async()=>{
      const batch=(await chrome.storage.session.get('panel:batch'))['panel:batch'];
      await chrome.storage.session.set({'panel:batch':{...batch,nextJoinAt:Date.now()-1}});
      await continueLoop();
    }); await queue;`);
  }
  // A fresh enabled installation must discover and join without any card click.
  await rpc('Extensions.uninstall', { id: extensionId });
  ({ id: extensionId } = await rpc('Extensions.loadUnpacked', { path: extension }));
  await until(async () => (await extensionStatus('example')).intent?.steps.includes('submit'));
  await workerEval(`await chrome.storage.local.set({postDraft:{enabled:true,title:${JSON.stringify(draftTitle)},body:${JSON.stringify(draftBody)}},
    joinAnswers:[{question:'What inspired you to join?',answer:'I want to learn with this community.'}]});`);
  const submitting = await extensionStatus('example');
  assert.equal(submitting.badge, '...', 'Submitting is not yet a confirmed join');
  assert.ok(submitting.intent.steps.includes('submit'), 'Keep tracking after Submit');
  await evalJS("document.body.insertAdjacentHTML('beforeend','<button id=ordinary-control>Unrelated page control</button>')");
  const [outsideX, outsideY] = await evalJS('(()=>{const r=document.querySelector("#ordinary-control").getBoundingClientRect();return [r.x+3,r.y+3]})()');
  for (const type of ['mousePressed', 'mouseReleased']) await rpc('Input.dispatchMouseEvent', {
    type, button: 'left', clickCount: 1, x: outsideX, y: outsideY
  }, session);
  await rpc('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown' }, session);
  assert.equal(await workerEval('return (await chrome.storage.local.get("autoJoinEnabled")).autoJoinEnabled;'), true, 'Ordinary page interactions must not disable joining');
  await until(async () => (await extensionStatus('example')).entry?.status === 'joined');
  assert.equal((await extensionStatus('example')).batch.status, 'posting', 'Publish immediately after joining, before the inter-community wait');
  await until(async () => await evalJS('location.pathname === "/example" && !!document.querySelector("#composer")'));
  await until(async () => await workerEval(`const batch=(await chrome.storage.session.get('panel:batch'))['panel:batch'];
    const job=(await chrome.storage.session.get('post:'+batch.runnerTabId))['post:'+batch.runnerTabId];
    return (await chrome.tabs.get(batch.runnerTabId)).status === 'complete' && job &&
      await chrome.tabs.sendMessage(batch.runnerTabId,{type:'postHealth',id:job.id,generation:job.generation||0}).catch(()=>false);`));
  // Simulate losing the content runner, as happens during an interrupted load.
  await evalJS('window.dispatchEvent(new PageTransitionEvent("pagehide"))');
  await workerEval(`queue=queue.then(async()=>{
    const before=(await chrome.storage.session.get('panel:batch'))['panel:batch'];
    const original=(await chrome.storage.session.get('post:'+before.runnerTabId))['post:'+before.runnerTabId];
    await checkpointRun();await chrome.storage.session.clear();await initializeRecovery();
    const batch=(await chrome.storage.session.get('panel:batch'))['panel:batch'],key='post:'+batch.runnerTabId;
    const job=(await chrome.storage.session.get(key))[key];
    if(batch.id!==before.id || job.id!==original.id || job.body!==original.body) throw Error('Checkpoint did not resume the same batch and draft');
    await chrome.storage.session.set({[key]:{...job,startedAt:Date.now()-10000}});
    await chrome.alarms.clear('continue-joining');await initializeRecovery();await continueLoop();
  });await queue;`);
  assert.equal(await workerEval(`const batch=(await chrome.storage.session.get('panel:batch'))['panel:batch'];
    return (await chrome.storage.session.get('post:'+batch.runnerTabId))['post:'+batch.runnerTabId]?.recoveries;`), 1, 'Restore an interrupted post runner automatically');
  await until(async () => (await extensionStatus('example')).entry?.postStatus === 'posted');
  assert.equal(await evalJS('localStorage.getItem("fixturePost:example")'), '1', 'Publish exactly one saved draft');
  assert.equal((await extensionStatus('example')).entry.postUrl, origin + '/example/hello-from-a-new-member');
  assert.equal((await rpc('Target.getTargets')).targetInfos.filter(target=>target.type==='page' && target.url.startsWith(origin)).length, 1, 'The homepage is reused as the runner');
  console.log('pass: installing enabled extension -> finds free community -> joins, with zero community clicks');
  console.log('pass: ordinary interactions do not pause; lost session, alarm and content runner restore the same draft and publish exactly once');
  // A confirmed first join waits before automatically starting the next.
  await finishCooldown('example');
  await until(async () => (await extensionStatus('another')).intent?.slug === 'another');
  assert.equal((await extensionStatus('another')).batch.total, 3, 'Collect free cards once, excluding duplicate and paid cards');
  await until(async () => (await extensionStatus('another')).entry?.status === 'pending');
  const pendingAckDelay = Number(await evalJS('localStorage.getItem("pendingAckDelay")'));
  assert.ok(pendingAckDelay >= 1000 && pendingAckDelay < 3500, 'Dismiss the pending popup only after the 1–2 second interaction delay');
  assert.equal(await evalJS('!!document.querySelector("[role=dialog]")'), false, 'Got it must dismiss the pending popup before continuing');
  assert.equal((await extensionStatus('another')).entry.postStatus, undefined, 'Do not post into pending memberships');
  await finishCooldown('another');
  await until(async () => (await extensionStatus('third')).entry?.status === 'joined');
  await until(async () => (await extensionStatus('third')).entry?.postStatus === 'posted');
  assert.equal(await evalJS('localStorage.getItem("fixturePost:third")'), '1', 'Publish in the community default when General is absent');
  const pendingResult = await extensionStatus('another');
  assert.equal(pendingResult.entry.status, 'pending', 'Keep pending result while continuing');
  assert.equal((await extensionStatus('example')).entry.status, 'joined', 'Preserve first join result');
  assert.equal((await extensionStatus('example')).entry.tabId, pendingResult.entry.tabId, 'Use one runner tab');
  console.log('pass: automatic discovery -> joined -> pending request -> third joined, with zero user gestures');
  await workerEval('await chrome.storage.local.set({joinEmail:"override@example.test"});');
  await finishCooldown('third');
  try {
    await until(async () => (await extensionStatus('fourth')).entry?.status === 'joined');
  } catch (error) {
    console.log('Discovery state:', (await extensionStatus('third')).batch);
    throw error;
  }
  await until(async () => await workerEval(`return (await chrome.storage.session.get('post:'+(await chrome.storage.session.get('panel:batch'))['panel:batch'].runnerTabId))[ 'post:'+(await chrome.storage.session.get('panel:batch'))['panel:batch'].runnerTabId]?.stage === 'submitting';`));
  await workerEval(`await chrome.tabs.reload((await chrome.storage.session.get('panel:batch'))['panel:batch'].runnerTabId);`);
  await until(async () => await evalJS('!!document.querySelector("#composer")'));
  await wait(1000);
  assert.equal(await evalJS('localStorage.getItem("fixturePost:fourth")'), '1', 'Reloading an uncertain submission must not post twice');
  await workerEval(`queue=queue.then(async()=>{
    const batch=(await chrome.storage.session.get('panel:batch'))['panel:batch'], key='post:'+batch.runnerTabId;
    const job=(await chrome.storage.session.get(key))[key];
    await chrome.storage.session.set({[key]:{...job,until:Date.now()-1}}); await continueLoop();
  });await queue;`);
  await until(async () => (await extensionStatus('fourth')).entry?.postStatus === 'unconfirmed');
  assert.equal(await workerEval(`const data=await chrome.storage.session.get(['panel:batch','panel:entries']);
    return await startCommunityPost(data['panel:batch'],data['panel:entries'].find(entry=>entry.slug==='fourth'));`), false, 'Never retry a persisted unconfirmed submission');
  console.log('pass: join -> immediate post in General/default -> wait; pending skipped; inline editors supported; reload does not duplicate posts');
  await finishCooldown('fourth');
  console.log('pass: 30–60 second waits after joins and requests; early wakeups, Start, and preference repair preserve the deadline');
  await until(async () => (await extensionStatus('fourth')).batch.status === 'scanning');
  const loopResult = await extensionStatus('fourth');
  assert.deepEqual([...loopResult.batch.visited].sort(), ['another', 'example', 'fourth', 'third']);
  assert.equal(loopResult.entry.tabId, pendingResult.entry.tabId);
  assert.equal((await extensionStatus('paid-community')).entry, undefined, 'Never enter a paid card');
  console.log('pass: exhausted initial list -> Discovery Next page -> fourth joined -> keeps scanning');
  const { targetId: panelTarget } = await rpc('Target.createTarget', { url: 'chrome-extension://' + extensionId + '/sidepanel.html' });
  const { sessionId: panelSession } = await rpc('Target.attachToTarget', { targetId: panelTarget, flatten: true });
  const panelEval = async expression => {
    const result = await rpc('Runtime.evaluate', { expression: '(async()=>(' + expression + '))()', returnByValue: true, awaitPromise: true }, panelSession);
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  await until(async () => await panelEval('document.querySelectorAll(".activity-row").length') >= 2);
  assert.equal(await panelEval('document.querySelector("#joined-count").textContent'), '3');
  assert.equal(await panelEval('document.querySelector("#pending-count").textContent'), '1');
  assert.equal(await panelEval('document.querySelector("#current-status").textContent'), 'Joined');
  assert.equal(await panelEval('document.querySelector("#queue-heading").textContent'), 'Finding more communities');
  assert.equal(await panelEval('(await chrome.sidePanel.getOptions({})).path'), 'sidepanel.html');
  assert.equal(await panelEval('(await chrome.sidePanel.getPanelBehavior()).openPanelOnActionClick'), true);
  await until(async () => await panelEval('document.querySelector("#post-title").value') === draftTitle);
  assert.equal(await panelEval('document.querySelector("#post-body").value'), draftBody);
  await panelEval('document.querySelector("#draft-form").requestSubmit()');
  await until(async () => /Saved/.test(await panelEval('document.querySelector("#draft-saved").textContent')));
  assert.equal(await panelEval('(await chrome.storage.local.get("postDraft")).postDraft.body'), draftBody);
  await panelEval('document.querySelector("#post-title").value=""');
  await panelEval('document.querySelector("#draft-form").requestSubmit()');
  await until(async () => await panelEval('(await chrome.storage.local.get("postDraft")).postDraft.title') === draftBody.split('\n')[0]);
  await panelEval('document.querySelector("#answers-form").requestSubmit()');
  await until(async () => /Saved/.test(await panelEval('document.querySelector("#answers-saved").textContent')));
  await panelEval('document.querySelector("#enabled-toggle").click()');
  assert.equal(await panelEval('document.querySelector("#enabled-toggle").checked && document.querySelector("#enabled-toggle").disabled'), true);
  assert.match(await panelEval('document.querySelector("#automation-description").textContent'), /Always on/);
  assert.equal(await panelEval('(await chrome.storage.local.get("autoJoinEnabled")).autoJoinEnabled'), true);
  await until(async () => (await extensionStatus('fourth')).batch.status === 'scanning');
  assert.ok(await panelEval('await chrome.alarms.get("continue-joining")'), 'Resume schedules continued discovery');
  await rpc('Emulation.setDeviceMetricsOverride', { width: 400, height: 1000, deviceScaleFactor: 1, mobile: false }, panelSession);
  assert.equal(await panelEval('document.documentElement.scrollWidth <= innerWidth'), true, 'Panel must fit its sidebar width');
  const screenshot = await rpc('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, panelSession);
  await writeFile(new URL('./sidepanel-preview.png', import.meta.url), Buffer.from(screenshot.data, 'base64'));
  await rpc('Emulation.setDeviceMetricsOverride', { width: 300, height: 850, deviceScaleFactor: 1, mobile: false }, panelSession);
  assert.equal(await panelEval('document.documentElement.scrollWidth <= innerWidth'), true, 'Narrow sidebar must not overflow');
  console.log('pass: side panel renders real activity, native open behavior, always-enabled switch and narrow layout');
  await workerEval(`queue=queue.then(async()=>{
    const batch=(await chrome.storage.session.get('panel:batch'))['panel:batch'];
    await pauseAutomation(batch,'Waiting for a manual draft.');
    const waiting=(await chrome.storage.session.get('panel:batch'))['panel:batch'];
    await chrome.storage.session.set({'panel:batch':{...waiting,resumeAfter:Date.now()-1}});
    await chrome.scripting.executeScript({target:{tabId:batch.runnerTabId},func:()=>{
      const editor=document.createElement('textarea');editor.id='manual-resume-fixture';editor.value='Unsaved manual draft';document.body.append(editor);
    }});
    await continueLoop();
  });await queue;`);
  assert.equal((await extensionStatus('fourth')).batch.status,'paused','An open manual draft waits with the setting enabled');
  assert.equal(await panelEval('(await chrome.storage.local.get("autoJoinEnabled")).autoJoinEnabled'),true);
  await workerEval(`queue=queue.then(async()=>{
    const batch=(await chrome.storage.session.get('panel:batch'))['panel:batch'];
    await chrome.scripting.executeScript({target:{tabId:batch.runnerTabId},func:()=>{
      document.querySelector('#manual-resume-fixture').remove();
      // The earlier uncertain-submission case deliberately leaves its composer
      // open. Simulate closing that editor too before expecting navigation.
      const composer=document.querySelector('#composer');if(composer) composer.hidden=true;
    }});
    await continueLoop();
  });await queue;`);
  await until(async()=>(await extensionStatus('fourth')).batch.status==='scanning');
  console.log('pass: manual draft remains intact while waiting -> closing the editor resumes automatically with the switch still on');
  await rpc('Target.closeTarget', { targetId: (await rpc('Target.getTargets')).targetInfos.find(target => target.targetId !== panelTarget && target.url.startsWith(origin)).targetId });
  await until(async () => (await extensionStatus('fourth')).batch?.status === 'stopped');
  await panelEval('document.querySelector("#discover").click()');
  await until(async () => {
    const batch = (await extensionStatus('fourth')).batch;
    return batch?.status === 'scanning' && batch.runnerTabId !== loopResult.batch.runnerTabId;
  });
  console.log('pass: Start automatic joining restarts discovery after closing the runner');
  await workerEval(`queue=queue.then(async()=>{
    const batch=(await chrome.storage.session.get('panel:batch'))['panel:batch'];
    const intent={id:crypto.randomUUID(),slug:'locked',steps:['join'],startedAt:Date.now(),until:Date.now()+120000};
    await saveActivity(batch.runnerTabId,intent,'joined');
    await startCommunityPost({...batch,currentSlug:'locked'},intent);
  });await queue;`);
  await until(async () => (await extensionStatus('locked')).entry?.postStatus === 'skipped');
  assert.match((await extensionStatus('locked')).entry.postDetail, /level 2|5 points/i, 'Report the real membership-level restriction');
  console.log('pass: newly joined members with a posting-level restriction are reported and the loop continues');
  scenario = 'joined';
  const totalsBeforeJoinedMode = await workerEval('return (await chrome.storage.session.get("panel:totals"))["panel:totals"];');
  await holdAutomation();
  await until(async () => (await extensionStatus('locked')).batch?.status === 'paused');
  await workerEval(`await chrome.storage.local.set({postDraft:{enabled:true,title:${JSON.stringify(draftTitle)},body:${JSON.stringify(draftBody)}}}); Math.random=()=>0.999999;`);
  await panelEval('document.querySelector("#mode-joined").click()');
  await until(async () => await panelEval('(await chrome.storage.local.get("communityMode")).communityMode') === 'both');
  assert.equal(await panelEval('document.querySelector("#mode-new").checked && document.querySelector("#mode-joined").checked'), true, 'Both choices can stay checked');
  await panelEval('document.querySelector("#mode-new").click()');
  await until(async () => await panelEval('(await chrome.storage.local.get("communityMode")).communityMode') === 'joined');
  assert.equal(await panelEval('(await chrome.storage.local.get("autoJoinEnabled")).autoJoinEnabled'), true, 'Switching mode must leave continuous automation enabled');
  await releaseAutomation();
  await until(async () => await workerEval('return (await chrome.storage.session.get("panel:batch"))["panel:batch"]?.mode === "joined";'));
  await workerEval(`queue=queue.then(async()=>{
    const batch=(await chrome.storage.session.get('panel:batch'))['panel:batch'];
    await chrome.storage.session.set({'panel:batch':{...batch,nextJoinAt:Date.now()-1}}); await continueLoop();
  });await queue;`);
  await until(async () => (await extensionStatus('member-two')).entry?.postStatus === 'posted');
  const existingMember = await extensionStatus('member-two');
  assert.equal(existingMember.entry.existing, true);
  assert.deepEqual(existingMember.entry.steps, [], 'Posting to existing memberships must not perform join or plan steps');
  assert.deepEqual(existingMember.batch.visited, ['expired-member','member-two'], 'Random selection can choose the last candidate rather than source order');
  assert.equal(await fixtureValue('unexpectedJoin'), null, 'Do not rejoin expired memberships');
  assert.equal((await extensionStatus('never-join')).entry, undefined, 'Ordinary links are not memberships');
  await finishCooldown('member-two');
  await until(async () => (await extensionStatus('member-one')).entry?.postStatus === 'posted');
  await finishCooldown('member-one');
  assert.deepEqual(await workerEval('return (await chrome.storage.session.get("panel:totals"))["panel:totals"];'), totalsBeforeJoinedMode, 'Existing memberships do not inflate new-join totals');
  assert.equal(await fixtureValue('fixturePost:member-one'), null, 'Recognize an already-published own draft without clicking Post again');
  assert.match((await extensionStatus('member-one')).entry.postDetail, /already published/);
  assert.equal(await fixtureValue('fixturePost:member-two'), '1');
  assert.equal(await workerEval(`const batch=(await chrome.storage.session.get('panel:batch'))['panel:batch'];
    return startCommunityPost(batch,{id:crypto.randomUUID(),slug:'member-two',steps:[],existing:true});`), false, 'The same draft remains protected across modes and new attempts');
  console.log('pass: UI selects joined-community mode -> random existing member -> post; expired/nonmember links excluded; no joining or inflated totals');
  fixturePostBody = draftBody + '\nAn updated draft for a later visit.';
  await workerEval(`await chrome.storage.local.set({postDraft:{enabled:true,title:${JSON.stringify(draftTitle)},body:${JSON.stringify(fixturePostBody)}}});`);
  await panelEval('document.querySelector("#discover").click()');
  await until(async () => await fixtureValue('fixturePost:member-two') === '2');
  await until(async () => (await extensionStatus('member-two')).entry?.postStatus === 'posted');
  assert.equal(await fixtureValue('unexpectedJoin'), null);
  console.log('pass: a different saved draft can publish again; the previous draft stays deduplicated');
  await holdAutomation();
  const approvalBatch = await workerEval('return (await chrome.storage.session.get("panel:batch"))["panel:batch"];');
  await workerEval(`queue=queue.then(async()=>{
    for(const slug of ['approval-ready','approval-pending','approval-signin']) {
      await saveActivity(${approvalBatch.runnerTabId},{id:slug,slug,steps:['join','submit'],startedAt:Date.now()-3600000,until:Date.now()-3500000},'pending');
    }
  });await queue;`);
  const hourly = await workerEval('return await chrome.alarms.get("membership-approvals-hourly");');
  assert.equal(hourly.periodInMinutes, 60, 'Persist an hourly Chrome alarm');
  const freshRequest = await workerEval('return (await chrome.storage.local.get("membershipRequests")).membershipRequests["approval-ready"];');
  assert.ok(freshRequest.nextCheckAt - freshRequest.requestedAt >= 3600000 && freshRequest.nextCheckAt - freshRequest.requestedAt < 3600100,
    'Fresh requests wait an hour before the first check');
  // Move due times in the isolated profile, then fire the real alarm listener.
  await workerEval(`const records=(await chrome.storage.local.get('membershipRequests')).membershipRequests;
    for(const slug of ['approval-ready','approval-pending','approval-signin']) records[slug].nextCheckAt=Date.now()-1;
    await chrome.storage.local.set({membershipRequests:records});
    await chrome.alarms.create('membership-approvals-hourly',{when:Date.now()+100,periodInMinutes:60});`);
  await until(async () => await workerEval(`const records=(await chrome.storage.local.get('membershipRequests')).membershipRequests;
    return ['approval-ready','approval-pending','approval-signin'].every(slug=>records[slug].lastCheckedAt) &&
      !(await chrome.storage.session.get('approval:probe'))['approval:probe'];`));
  const approvalRecords = await workerEval('return (await chrome.storage.local.get("membershipRequests")).membershipRequests;');
  assert.equal(approvalRecords['approval-ready'].status, 'approved');
  assert.equal(approvalRecords['approval-pending'].status, 'pending');
  assert.equal(approvalRecords['approval-signin'].status, 'pending');
  assert.equal(approvalRecords['approval-signin'].lastResult, 'signin');
  assert.equal(approvalRecords['approval-ready'].approvalPostDue, true, 'Do not post while automation is paused');
  const afterCheck = await workerEval('return (await chrome.storage.session.get("panel:batch"))["panel:batch"];');
  assert.equal(afterCheck.id, approvalBatch.id, 'Background checks preserve the current workflow');
  assert.equal(afterCheck.currentSlug, approvalBatch.currentSlug);
  assert.equal(await workerEval('return (await chrome.storage.session.get("approval:probe"))["approval:probe"];'), undefined);
  await until(async () => /pending.*hourly/i.test(await panelEval('document.querySelector("#approval-summary").textContent')));
  await releaseAutomation();
  await workerEval(`queue=queue.then(async()=>{const batch=(await chrome.storage.session.get('panel:batch'))['panel:batch'];
    await chrome.storage.session.set({'panel:batch':{...batch,nextJoinAt:Date.now()-1}});await continueLoop();});await queue;`);
  await until(async () => (await extensionStatus('approval-ready')).entry?.postStatus === 'posted');
  assert.equal(await fixtureValue('fixturePost:approval-ready'), '1', 'Publish exactly once after confirmed approval');
  assert.equal((await extensionStatus('approval-ready')).batch.mode, 'joined', 'Approval posting preserves the selected mode');
  await workerEval('queue=queue.then(checkMembershipApprovals);await queue;');
  assert.equal(await fixtureValue('fixturePost:approval-ready'), '1');
  console.log('pass: real hourly alarm -> same-tab checks/restoration -> pending/sign-in retained -> approved status -> saved draft published once on resume');
  await holdAutomation();
  scenario = 'both';
  await panelEval('document.querySelector("#mode-new").click()');
  await until(async () => await panelEval('(await chrome.storage.local.get("communityMode")).communityMode') === 'both');
  await panelEval('render()');
  assert.equal(await panelEval('document.querySelector("#mode-new").checked && document.querySelector("#mode-joined").checked'), true, 'Both choices survive a settings refresh');
  await releaseAutomation();
  await workerEval(`queue=queue.then(async()=>{const batch=(await chrome.storage.session.get('panel:batch'))['panel:batch'];
    await chrome.storage.session.set({'panel:batch':{...batch,nextJoinAt:Date.now()-1}});await continueLoop();});await queue;Math.random=()=>0;`);
  const combination = [];
  for (let i=0;i<4;i++) {
    await until(async () => {
      const entries=await workerEval('return (await chrome.storage.session.get("panel:entries"))["panel:entries"] || [];');
      const entry=entries.find(item=>item.slug.startsWith('combo-') && item.postStatus==='posted' && !combination.includes(item.slug));
      if(entry) combination.push(entry.slug);
      return Boolean(entry);
    });
    const state=await extensionStatus(combination.at(-1));
    assert.equal(state.batch.mode,'both');
    assert.equal(await fixtureValue('fixturePost:'+combination.at(-1)),'1');
    if(i<3) await finishCooldown(combination.at(-1));
  }
  const kinds=combination.map(slug=>['combo-new','combo-other'].includes(slug)?'new':'joined');
  assert.deepEqual(kinds,['new','joined','new','joined'],'Alternate workflows while preserving both source queues');
  assert.deepEqual(new Set(combination),new Set(['combo-new','combo-other','combo-member','combo-second']));
  await until(async () => await panelEval('document.querySelector("#mode-new").checked && document.querySelector("#mode-joined").checked'));
  console.log('pass: both checkboxes persist -> alternating new joins and joined-community posts -> four single publications with waits');
  assert.deepEqual(scriptErrors, [], 'No unhandled page or extension script errors');
}
async function publishCases() {
  scenario = 'posting';
  const worker = (await rpc('Target.getTargets')).targetInfos.find(target => target.url === 'chrome-extension://' + extensionId + '/worker.js');
  const { sessionId: workerSession } = await rpc('Target.attachToTarget', { targetId: worker.targetId, flatten: true });
  const work = async code => {
    const result = await rpc('Runtime.evaluate', {expression:'(async()=>{'+code+'})()',awaitPromise:true,returnByValue:true},workerSession);
    if(result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  await work(`advanceBatch=async batch=>chrome.storage.session.set({'panel:batch':{...batch,status:'cooldown'}});
    await chrome.storage.local.set({postDraft:{enabled:true,title:${JSON.stringify(draftTitle)},body:${JSON.stringify(draftBody)}}});`);
  for(const slug of ['post-default','post-no-general','post-visible-menu','post-aria','post-no-category','post-late']) {
    await work(`queue=queue.then(async()=>{const [tab]=await chrome.tabs.query({url:['https://www.skool.com/*']});
      const batch={id:crypto.randomUUID(),runnerTabId:tab.id,currentSlug:${JSON.stringify(slug)},mode:'new',status:'running',remaining:[],visited:[]};
      const intent={id:crypto.randomUUID(),slug:batch.currentSlug,steps:['join'],startedAt:Date.now(),until:Date.now()+90000};
      await chrome.storage.session.set({'panel:batch':batch});await saveActivity(tab.id,intent,'joined');await startCommunityPost(batch,intent);
    });await queue;`);
    try {
      await until(async()=>await work(`return (await chrome.storage.session.get('panel:entries'))['panel:entries']?.find(entry=>entry.slug===${JSON.stringify(slug)})?.postStatus==='posted';`));
    } catch(error) {
      console.log('Publish diagnostics:',await evalJS(`({path:location.pathname,title:document.querySelector('input[placeholder=Title]')?.value,
        body:document.querySelector('[contenteditable]')?.innerText,category:document.querySelector('#category')?.innerText,
        enabled:!document.querySelector('#publish')?.disabled,clicks:localStorage.getItem('fixturePost:${slug}')})`));
      throw error;
    }
    assert.equal(await evalJS(`localStorage.getItem('fixturePost:${slug}')`),'1','Require an actual Post-button click and exactly one publication');
    const history=await work(`return Object.values((await chrome.storage.local.get('postHistory')).postHistory).find(record=>record.slug===${JSON.stringify(slug)});`);
    assert.equal(history.status,'posted');
    assert.equal((await rpc('Target.getTargets')).targetInfos.filter(target=>target.type==='page' && target.url.startsWith(origin)).length,1);
    console.log('pass: actual Post click and confirmed publication:',slug);
  }
  assert.deepEqual(scriptErrors,[]);
}
try {
  await rpc('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true,
    filter: [{ type: 'page', exclude: false }] });
  const { targetId } = (await rpc('Target.getTargets')).targetInfos.find(target=>target.type==='page');
  sourceTarget = targetId;
  ({ sessionId: session } = await rpc('Target.attachToTarget', { targetId, flatten: true }));
  if(!live) await rpc('Fetch.enable', {}, session);
  await rpc('Runtime.enable', {}, session);
  await rpc('Page.navigate', { url: origin + '/discovery' }, session);
  await until(async()=>await evalJS('!!document.querySelector("a")'));
  ({ id: extensionId } = await rpc('Extensions.loadUnpacked', { path: extension }));
  console.log('Installed unpacked extension:', extensionId);
  if(!live) {
    let bootSession;
    await until(async()=>{
      const worker=(await rpc('Target.getTargets')).targetInfos.find(target=>target.url==='chrome-extension://'+extensionId+'/worker.js');
      if(!worker)return false;
      if(!bootSession) ({sessionId:bootSession}=await rpc('Target.attachToTarget',{targetId:worker.targetId,flatten:true}));
      const ready=await rpc('Runtime.evaluate',{expression:'(async()=>{await queue;return Boolean((await chrome.storage.session.get("panel:batch"))["panel:batch"]);})()',awaitPromise:true,returnByValue:true},bootSession);
      return ready.result.value;
    });
    await rpc('Runtime.evaluate',{expression:'(async()=>{await queue;clearTimeout(scanTimer);await chrome.alarms.clear(loopAlarm);await chrome.alarms.clear(recoveryAlarm);await chrome.storage.session.remove(["panel:batch","account:lookup"]);})()',awaitPromise:true},bootSession);
  }
  if (live) await publicSite();
  else if(process.argv.includes('--post-only')) await publishCases();
  else await fixtureSite();
} finally {
  clearTimeout(timeout);
  if (chrome.exitCode === null && chrome.signalCode === null) {
    await rpc('Browser.close').catch(() => chrome.kill());
  }
  await closed;
  // mkdtemp created this exact directory for this run.
  assert.ok(profile.startsWith(join(await realpath(tmpdir()), 'skool-join-test-')));
  await rm(profile, { recursive: true, force: true, maxRetries: 4 });
}
