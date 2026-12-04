// The extension's worker: asks this computer's agent (its bridge on 127.0.0.1) for a page to open, opens it in a
// background tab of this Chrome profile, and hands the page's data back. A captcha gets three agent attempts, then
// the tab comes to the front for the person, and the page is read once they are done. A profile signed in to TikTok
// opens no page at all (an account used to crawl gets banned).
// Talks to nobody but the local agent; reads no cookie values (only whether a TikTok login cookie exists).
// The network: what the agent says (agent/src/network.ts), applied to this profile (chrome.proxy) only while a crawl
// page is open, and checked to be in effect before it opens, so a crawl page never goes out over the machine's own
// connection unless "direct" was chosen. Between pages, and whenever the agent is off, the profile's own settings are
// back: the person's browsing in it is never cut off.

import { tryCaptchaAgent } from './captcha.js';
import { pageData, pageState, scrollResults } from './page.js';

const AGENT = 'http://127.0.0.1:47823';
const WAIT_FOR_PERSON_MS = 10 * 60_000;
let busy = false;

// The agent on 127.0.0.1 is always reached directly, whatever the proxy.
const BYPASS = ['127.0.0.1', 'localhost', '[::1]'];
let applied = null;
let proxyAuth = null;

// Proxy credentials, when the chosen proxy has them (never asked of the person, never sent anywhere else). Asked on
// a TikTok page (the hosts this extension may see); Chrome then keeps them for the proxy's other requests.
chrome.webRequest.onAuthRequired.addListener(
  (details, callback) => callback(details.isProxy && proxyAuth ? { authCredentials: proxyAuth } : {}),
  { urls: ['<all_urls>'] },
  ['asyncBlocking'],
);

async function applyNetwork(plan) {
  const key = JSON.stringify(plan ?? null);
  if (key === applied) return;
  let value;
  if (!plan || plan.mode === 'none') {
    // Nothing chosen: every page fails, none leaks out over the machine's own connection.
    value = {
      mode: 'fixed_servers',
      rules: { singleProxy: { scheme: 'http', host: '127.0.0.1', port: 9 }, bypassList: BYPASS },
    };
  } else if (plan.mode === 'direct') {
    value = { mode: 'direct' };
  } else {
    const p = plan.proxy;
    value = {
      mode: 'fixed_servers',
      rules: { singleProxy: { scheme: p.scheme, host: p.host, port: p.port }, bypassList: BYPASS },
    };
  }
  proxyAuth = plan?.proxy?.username ? { username: plan.proxy.username, password: plan.proxy.password ?? '' } : null;
  await chrome.proxy.settings.set({ value, scope: 'regular' });
  applied = key;
}

// Is the chosen network in effect for this profile right now? null when it is; else why not.
// A fetch through a proxy just set (Chrome just opened, or the network just changed) can fail once while Chrome
// settles: try a few times before calling the network down, or one blip parks the browser work for two minutes.
async function checkNetwork(plan) {
  if (!plan || plan.mode === 'none') return 'chưa chọn mạng';
  if (!plan.expect) return null;
  let failure = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await sleep(2000);
    try {
      const res = await fetch('https://www.cloudflare.com/cdn-cgi/trace', {
        cache: 'no-store',
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) throw new Error(`kiểm mạng trả HTTP ${res.status}`);
      const text = await res.text();
      const ip = text.match(/^ip=(.+)$/m)?.[1];
      const warp = text.match(/^warp=(.+)$/m)?.[1];
      if (!ip) throw new Error('không đọc được IP của Chrome');
      if (plan.expect.warp && warp !== 'on' && warp !== 'plus') return `WARP không có hiệu lực (warp=${warp ?? '?'})`;
      if (plan.expect.notIp && ip === plan.expect.notIp) return 'trang sẽ đi bằng mạng của máy, không qua proxy';
      return null;
    } catch (err) {
      failure = `không ra được mạng qua ${plan.mode}: ${String(err).slice(0, 120)}`;
    }
  }
  return failure;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const post = (path, body) =>
  fetch(`${AGENT}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

// In the page, without leaving the extension's code.
async function inPage(tabId, func) {
  const [r] = await chrome.scripting.executeScript({ target: { tabId }, func });
  return r?.result;
}

function loaded(tabId, timeoutMs) {
  return new Promise((resolve) => {
    const done = (ok) => {
      chrome.tabs.onUpdated.removeListener(listener);
      clearTimeout(timer);
      resolve(ok);
    };
    const listener = (id, info) => {
      if (id === tabId && info.status === 'complete') done(true);
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    chrome.tabs.onUpdated.addListener(listener);
  });
}

// Signed in when TikTok's session cookie holds a session. Signing out can leave the cookie behind, emptied: that is
// not a session. Only its emptiness is looked at, never what it holds.
async function loggedIn() {
  const cookies = await Promise.all(
    ['sessionid', 'sessionid_ss', 'sid_tt'].map((name) => chrome.cookies.get({ url: 'https://www.tiktok.com', name })),
  );
  return cookies.some((cookie) => !!cookie?.value);
}

async function setBadge(text, color) {
  await chrome.action.setBadgeText({ text });
  if (color) await chrome.action.setBadgeBackgroundColor({ color });
}

// A captcha on the page: bring it to the person and wait until it is gone.
async function waitForPerson(tab, state, job) {
  await chrome.tabs.update(tab.id, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
  await setBadge('!', '#d33');
  chrome.notifications.create(`job-${job.jobId}`, {
    type: 'basic',
    iconUrl:
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    title: 'Clogo crawler cần bạn',
    message: 'TikTok hỏi captcha: giải giúp trong tab vừa mở.',
    priority: 2,
  });
  await post('/ext/state', { jobId: job.jobId, waiting: state });
  const until = Date.now() + WAIT_FOR_PERSON_MS;
  let checkedAt = 0;
  while (Date.now() < until) {
    await sleep(3000);
    const status = await (await post('/ext/captcha/next', { jobId: job.jobId })).json();
    if (status.phase === 'cancelled') throw Object.assign(new Error('việc đã huỷ'), { reason: 'error' });
    if (await loggedIn()) throw Object.assign(new Error('profile vừa đăng nhập TikTok'), { reason: 'logged_in' });
    if (Date.now() - checkedAt >= 10_000) {
      const off = await checkNetwork(job.network);
      if (off) throw Object.assign(new Error(off), { reason: 'network' });
      checkedAt = Date.now();
    }
    const current = await inPage(tab.id, pageState).catch(() => 'captcha');
    if (!current || current === 'region_blocked') {
      await setBadge('', null);
      return true;
    }
  }
  return false;
}

// What Chrome is really using when TikTok refuses a page: its address and WARP as Cloudflare sees them, whether this
// extension's proxy setting is in effect, and whether a TikTok account is signed in (an account from another country
// gets the same refusal whatever the network).
async function diagnose() {
  const parts = [];
  try {
    const text = await (await fetch('https://www.cloudflare.com/cdn-cgi/trace', { cache: 'no-store' })).text();
    parts.push(
      `ip=${text.match(/^ip=(.+)$/m)?.[1] ?? '?'}`,
      `warp=${text.match(/^warp=(.+)$/m)?.[1] ?? '?'}`,
      `loc=${text.match(/^loc=(.+)$/m)?.[1] ?? '?'}`,
    );
  } catch (err) {
    parts.push(`trace failed: ${String(err).slice(0, 80)}`);
  }
  const proxy = await chrome.proxy.settings.get({}).catch(() => null);
  if (proxy) parts.push(`proxy=${proxy.value?.mode ?? '?'} (${proxy.levelOfControl})`);
  parts.push(`tiktok login=${(await loggedIn()) ? 'yes' : 'no'}`);
  return parts.join(', ');
}

// The profile's own proxy settings back (whatever this extension had set is withdrawn).
async function releaseNetwork() {
  applied = null;
  proxyAuth = null;
  await chrome.proxy.settings.clear({ scope: 'regular' }).catch(() => {});
}

async function run(job) {
  try {
    return await openPage(job);
  } finally {
    await releaseNetwork();
  }
}

async function openPage(job) {
  // Never a page with a TikTok account signed in: crawling with one gets it banned. The agent hands out no page while
  // the hello says so; this covers a sign-in since then.
  if (await loggedIn()) return { error: 'logged_in', detail: 'profile đang đăng nhập TikTok' };
  await applyNetwork(job.network);
  const off = await checkNetwork(job.network);
  if (off) return { error: 'network', detail: off };
  const tab = await chrome.tabs.create({ url: job.url, active: false });
  try {
    if (!(await loaded(tab.id, 60_000))) return { error: 'timeout', detail: 'page did not load in 60 s' };
    await sleep(1500);
    let state = await inPage(tab.id, pageState);
    if (state === 'captcha') {
      let cleared = false;
      if (job.captchaAgent) {
        await setBadge('AI', '#56734a');
        // Chrome draws nothing for a window nobody sees, and each mouse move waits for a frame: 5 s a move, so no drag
        // finished in its 55 s (04/12; showing the tab in its window or casting it did not help, a visible window
        // dragged in 0.9 s). The window comes to the front as it does for the person, a minute or so sooner.
        await chrome.tabs.update(tab.id, { active: true });
        await chrome.windows.update(tab.windowId, { focused: true });
        cleared = await tryCaptchaAgent(tab, job, { post, inPage, loggedIn, checkNetwork });
        if (cleared && (await inPage(tab.id, pageState)) === 'captcha') cleared = false;
      }
      if (!cleared && !(await waitForPerson(tab, state, job))) return { error: 'captcha' };
    }
    state = await inPage(tab.id, pageState);
    if (state === 'region_blocked') return { error: 'region_blocked', detail: await diagnose() };
    if (job.kind === 'search') await inPage(tab.id, scrollResults);
    return { data: await inPage(tab.id, pageData) };
  } catch (err) {
    return { error: err.reason ?? 'error', detail: String(err).slice(0, 300) };
  } finally {
    await chrome.tabs.remove(tab.id).catch(() => {});
  }
}

// One round: say hello (so the agent knows the extension runs), take a page if there is one, do it, hand it back.
async function tick() {
  if (busy) return;
  busy = true;
  try {
    const version = chrome.runtime.getManifest().version;
    const hello = await (await post('/ext/hello', { version, loggedIn: await loggedIn() })).json();
    // The agent ships a newer extension and has put it in this folder: load it.
    if (hello.expectedVersion && hello.expectedVersion !== version) {
      chrome.runtime.reload();
      return;
    }
    // Asks for pages until three waits in a row bring none (about a minute), then sleeps until the next alarm.
    for (let empty = 0; empty < 3; ) {
      // POST: Chrome sends the extension's Origin (which the agent checks) on a POST, not on a GET.
      const res = await post('/ext/next', {});
      if (res.status !== 200) {
        empty++;
        continue;
      }
      empty = 0;
      const job = await res.json();
      await setBadge('…', '#666');
      const out = await run(job).catch((err) => ({ error: 'error', detail: String(err).slice(0, 300) }));
      await post('/ext/result', { jobId: job.jobId, ...out });
      await setBadge('', null);
    }
  } catch (err) {
    // The agent not running (the app closed, or restarting) is not an error: the badge says "off" and the next alarm
    // tries again. Anything else is.
    if (!(err instanceof TypeError && /fetch/i.test(err.message))) console.error('clogo crawler:', err);
    await setBadge('off', '#999').catch(() => {});
  } finally {
    busy = false;
  }
}

// A proxy left set by an earlier version, or by a page cut short when Chrome closed: withdrawn as the worker starts.
void releaseNetwork();

// The worker sleeps when idle; the alarm wakes it every 30 s, and /ext/next waits up to 20 s for a page.
chrome.alarms.create('tick', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(() => void tick());
chrome.runtime.onStartup.addListener(() => void tick());
chrome.runtime.onInstalled.addListener(() => void tick());
