import { pageState } from './page.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const failure = (reason, message) => Object.assign(new Error(message), { reason });

// Commands carry no tab ID or JavaScript: only this already-open challenge tab can receive input.
export async function tryCaptchaAgent(tab, job, { post, inPage, loggedIn, checkNetwork }) {
  const start = await (await post('/ext/captcha/start', { jobId: job.jobId })).json();
  if (start.phase === 'human') return false;
  const target = { tabId: tab.id };
  let attached = false;
  let heldMouse = null;
  let checkedAt = 0;
  const send = (method, params) => chrome.debugger.sendCommand(target, method, params);
  try {
    const until = Date.now() + 210_000;
    while (Date.now() < until) {
      const reply = await (await post('/ext/captcha/next', { jobId: job.jobId })).json();
      if (reply.phase === 'cancelled') throw failure('error', 'việc đã huỷ: dừng giải captcha');
      if (reply.phase === 'human') return false;
      if (reply.phase === 'done') return true;
      const command = reply.command;
      if (!command) {
        await sleep(150);
        continue;
      }
      try {
        if (Date.now() >= command.expiresAt) throw new Error('thao tác đã hết hạn');
        if (await loggedIn()) throw failure('logged_in', 'profile vừa đăng nhập TikTok');
        if (Date.now() - checkedAt >= 10_000) {
          const off = await checkNetwork(job.network);
          if (off) throw failure('network', off);
          checkedAt = Date.now();
        }
        const state = await inPage(tab.id, pageState);
        const valid = await (await post('/ext/captcha/validate', { jobId: job.jobId, id: command.id })).json();
        if (!valid.ok || Date.now() >= command.expiresAt) continue;
        const action = command.action;
        let result;
        if (action.type === 'release') {
          if (heldMouse)
            await send('Input.dispatchMouseEvent', {
              type: 'mouseReleased',
              button: 'left',
              buttons: 0,
              clickCount: 1,
              ...heldMouse,
            });
          heldMouse = null;
          result = {};
        } else if (action.type === 'state') result = state ?? 'ready';
        else if (action.type === 'viewport')
          result = await inPage(tab.id, () => ({ width: innerWidth, height: innerHeight }));
        else {
          if (action.type !== 'screenshot' && action.type !== 'mouse') throw new Error('thao tác không được phép');
          if (action.type === 'mouse') {
            const event = action.event;
            if (
              !['mouseMoved', 'mousePressed', 'mouseReleased'].includes(event.type) ||
              !Number.isFinite(event.x) ||
              !Number.isFinite(event.y) ||
              event.x < 0 ||
              event.y < 0 ||
              (event.button && event.button !== 'left') ||
              ![undefined, 0, 1].includes(event.buttons)
            )
              throw new Error('sự kiện chuột sai');
            if (state !== 'captcha' && event.type !== 'mouseReleased')
              throw new Error('captcha không còn: ngừng thao tác');
          }
          if (!attached) {
            await chrome.debugger.attach(target, '1.3');
            attached = true;
          }
          if (action.type === 'screenshot')
            result = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
          else {
            // Ignore extra fields from the bridge so this endpoint cannot send arbitrary CDP commands.
            const { type, x, y, button, buttons, clickCount } = action.event;
            result = await send('Input.dispatchMouseEvent', { type, x, y, button, buttons, clickCount });
            if (type === 'mousePressed' || heldMouse) heldMouse = { x, y };
            if (type === 'mouseReleased') heldMouse = null;
          }
        }
        await post('/ext/captcha/result', { jobId: job.jobId, id: command.id, result });
      } catch (err) {
        await post('/ext/captcha/result', { jobId: job.jobId, id: command.id, error: String(err).slice(0, 300) });
        if (err.reason === 'logged_in' || err.reason === 'network') throw err;
      }
    }
    return false;
  } finally {
    if (heldMouse)
      await send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        button: 'left',
        buttons: 0,
        clickCount: 1,
        ...heldMouse,
      }).catch(() => {});
    if (attached) await chrome.debugger.detach(target).catch(() => {});
  }
}
