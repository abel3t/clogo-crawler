import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DoneRequest, FailRequest, LeasedTask, LeaseRequest } from '@clogo-crawler/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Hub, HubError } from '../src/hub-client.ts';
import { AgentFailure, Runner } from '../src/runner.ts';

// A stand-in for R2: GET returns what was PUT.
const stored = new Map<string, Buffer>();
let server: Server;
let base = '';
beforeAll(async () => {
  server = createServer((req, res) => {
    // A file server that never answers.
    if (req.url === '/hang') return;
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (req.method === 'PUT') stored.set(req.url ?? '', Buffer.concat(chunks));
      const body = stored.get(req.url ?? '');
      res.statusCode = req.method === 'GET' && !body ? 404 : 200;
      res.end(req.method === 'GET' ? body : '');
    });
  });
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => server.close());

const task = (kind: LeasedTask['kind'], key: string, files: Record<string, string> = {}): LeasedTask => ({
  taskId: key,
  kind,
  key,
  input: { key },
  leaseToken: `t.${key}`,
  leaseUntil: new Date(Date.now() + 600_000).toISOString(),
  files,
});

// A hub that hands out `queue` and records what comes back.
function fakeHub(queue: LeasedTask[], over: Partial<Hub> = {}) {
  const leases: LeaseRequest[] = [];
  const done: DoneRequest[] = [];
  const failed: FailRequest[] = [];
  const hub: Hub = {
    async lease(b) {
      leases.push(structuredClone(b));
      const tasks: LeasedTask[] = [];
      for (const [kind, n] of Object.entries(b.free)) {
        for (let i = 0; i < (n ?? 0); i++) {
          const at = queue.findIndex((t) => t.kind === kind);
          if (at >= 0) tasks.push(...queue.splice(at, 1));
        }
      }
      return { tasks, idleMs: 10 };
    },
    async heartbeat() {
      return { leaseUntil: new Date().toISOString() };
    },
    async files(b) {
      return {
        put: Object.fromEntries(b.put.map((n) => [n, `${base}/${b.leaseToken}/${n}`])),
        expiresAt: new Date().toISOString(),
      };
    },
    async done(b) {
      done.push(b);
      return { accepted: true };
    },
    async fail(b) {
      failed.push(b);
      return { accepted: true };
    },
    ...over,
  };
  return { hub, leases, done, failed };
}

const info = { version: '0.0.0', protocol: 1, network: 'direct' as const };
const workDir = () => mkdtempSync(join(tmpdir(), 'agent-'));
const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
};

describe('runner', () => {
  it('xin đúng số chỗ trống từng loại; tải file vào, tải file ra, trả kết quả', async () => {
    stored.set('/in/page.json', Buffer.from('{"title":"Áo"}'));
    const { hub, leases, done } = fakeHub([
      task('images', 'a', { 'page.json': `${base}/in/page.json` }),
      task('images', 'b'),
      task('images', 'c'),
      task('render', 'd'),
    ]);
    let concurrent = 0;
    let most = 0;
    const events: string[] = [];
    const runner = new Runner({
      hub,
      info,
      onEvent: (e) => {
        if (e.key === 'a') events.push(e.type === 'phase' ? e.phase : e.type);
      },
      slots: { images: 2, render: 1, pdp: 3 },
      executors: {
        images: async ({ inputs, dir, task: t }) => {
          concurrent++;
          most = Math.max(most, concurrent);
          await new Promise((r) => setTimeout(r, 30));
          concurrent--;
          const title = inputs['page.json'] ? JSON.parse(readFileSync(inputs['page.json'], 'utf8')).title : null;
          const out = join(dir, 'out.json');
          writeFileSync(out, JSON.stringify({ key: t.key }));
          return { result: { title }, files: { 'images.json': out } };
        },
        render: async () => ({ result: { ok: true } }),
      },
      workDir: workDir(),
      log: () => {},
      minIdleMs: 5,
      maxIdleMs: 20,
    });
    const running = runner.run();
    await until(() => done.length === 4);
    runner.stop();
    await running;
    // pdp has a slot but no executor: never asked for.
    expect(leases[0]?.free).toEqual({ images: 2, render: 1 });
    expect(leases[0]?.agent.kinds).toEqual(['images', 'render']);
    expect(most).toBe(2);
    expect(done.find((d) => d.leaseToken === 't.a')).toMatchObject({ result: { title: 'Áo' }, files: ['images.json'] });
    expect(JSON.parse(String(stored.get('/t.a/images.json')))).toEqual({ key: 'a' });
    // The app shows where each task is: taken, fetching its inputs, working, storing what it made, telling the hub.
    expect(events).toEqual(['start', 'download', 'work', 'upload', 'report', 'done']);
  });

  it('hết lượt gói: báo quota và thôi xin loại đó; lỗi khác báo error', async () => {
    const { hub, leases, failed } = fakeHub([task('render', 'r1'), task('images', 'i1')]);
    const runner = new Runner({
      hub,
      info,
      slots: { render: 1, images: 1 },
      executors: {
        render: async () => {
          throw new AgentFailure('quota', 'usage limit');
        },
        images: async () => {
          throw new Error('boom');
        },
      },
      workDir: workDir(),
      log: () => {},
      minIdleMs: 5,
      maxIdleMs: 20,
    });
    const running = runner.run();
    await until(() => failed.length === 2 && leases.length >= 3);
    runner.stop();
    await running;
    expect(failed.map((f) => f.reason).sort()).toEqual(['error', 'quota']);
    expect(runner.kinds()).toEqual(['images']);
    expect(leases.at(-1)?.agent.kinds).toEqual(['images']);
  });

  it('không kết nối được dịch vụ (Codex qua VPN bị từ chối): báo network, nghỉ loại đó một lúc', async () => {
    const { hub, failed } = fakeHub([task('render', 'r1'), task('tryon', 't1'), task('images', 'i1')]);
    const runner = new Runner({
      hub,
      info,
      slots: { render: 1, tryon: 1, images: 1 },
      executors: {
        render: async () => {
          throw new AgentFailure('network', 'workspace routing discovery failed');
        },
        // An upload that never reached storage: Node's fetch says only "fetch failed".
        tryon: async () => {
          throw new TypeError('fetch failed');
        },
        images: async () => ({ result: { usable: true }, files: {} }),
      },
      workDir: workDir(),
      log: () => {},
      minIdleMs: 5,
      maxIdleMs: 20,
    });
    const running = runner.run();
    await until(() => failed.length === 2);
    runner.stop();
    await running;
    expect(failed.map((f) => f.reason)).toEqual(['network', 'network']);
    expect(runner.kinds()).toEqual(['images']);
  });

  it('mất lease giữa chừng: bỏ việc, không trả gì; mất mạng lúc trả: giữ lại và gửi lại sau', async () => {
    let online = false;
    const { hub, done } = fakeHub([task('images', 'lost'), task('render', 'later')], {
      async heartbeat(b) {
        if (b.leaseToken === 't.lost') throw new HubError('LEASE_LOST', 409, 'lost');
        return { leaseUntil: new Date().toISOString() };
      },
      async done(b) {
        if (!online) throw new TypeError('fetch failed');
        done.push(b);
        return { accepted: true };
      },
    });
    const runner = new Runner({
      hub,
      info,
      slots: { images: 1, render: 1 },
      executors: {
        images: ({ signal }) =>
          new Promise((resolve) => signal.addEventListener('abort', () => resolve({ result: 'too late' }))),
        render: async () => ({ result: { ok: true } }),
      },
      workDir: workDir(),
      log: () => {},
      heartbeatMs: 10,
      minIdleMs: 5,
      maxIdleMs: 20,
    });
    const running = runner.run();
    await new Promise((r) => setTimeout(r, 100));
    expect(done).toEqual([]);
    online = true;
    await until(() => done.length === 1);
    runner.stop();
    await running;
    expect(done).toMatchObject([{ leaseToken: 't.later', result: { ok: true } }]);
  });
  it('máy tắt giữa chừng lần trước: trả việc còn giữ (stopped), dọn thư mục; file spool hỏng không làm agent chết', async () => {
    const dir = workDir();
    const gone = 999_999; // no such process
    mkdirSync(join(dir, 'held'), { recursive: true });
    mkdirSync(join(dir, 'spool'), { recursive: true });
    mkdirSync(join(dir, 'tasks', `${gone}-render-abcd1234`, 'in'), { recursive: true });
    mkdirSync(join(dir, 'tasks', `${process.pid}-render-keep0000`), { recursive: true });
    mkdirSync(join(dir, 'tasks', 'images-old00000'), { recursive: true });
    writeFileSync(
      join(dir, 'held', `${gone}-x.json`),
      JSON.stringify({ pid: gone, leaseToken: 't.orphan', kind: 'render', key: 'orphan' }),
    );
    // Our own process: a task still running here, not to be handed back.
    writeFileSync(
      join(dir, 'held', `${process.pid}-y.json`),
      JSON.stringify({ pid: process.pid, leaseToken: 't.mine', kind: 'render', key: 'mine' }),
    );
    writeFileSync(join(dir, 'spool', '1-half.json'), '{"kind":"done","bo');
    writeFileSync(join(dir, 'spool', '2-cut.json.tmp'), '{');
    writeFileSync(
      join(dir, 'spool', '3-ok.json'),
      JSON.stringify({ kind: 'done', body: { leaseToken: 't.spooled', result: {}, files: [] } }),
    );
    const { hub, done, failed } = fakeHub([]);
    const runner = new Runner({ hub, info, slots: {}, executors: {}, workDir: dir, log: () => {}, maxIdleMs: 20 });
    expect(readdirSync(join(dir, 'tasks')).sort()).toEqual([`${process.pid}-render-keep0000`]);
    const running = runner.run();
    await until(() => failed.length === 1);
    runner.stop();
    await running;
    expect(done.map((d) => d.leaseToken)).toEqual(['t.spooled']);
    expect(failed).toMatchObject([{ leaseToken: 't.orphan', reason: 'stopped' }]);
    expect(readdirSync(join(dir, 'held'))).toEqual([`${process.pid}-y.json`]);
    expect(readdirSync(join(dir, 'spool'))).toEqual(['1-half.json.bad']);
  });

  it('tắt app: trả ngay việc đang chạy (stopped), kể cả việc không nghe tín hiệu dừng', async () => {
    const dir = workDir();
    const { hub, failed } = fakeHub([task('render', 'drawing')]);
    let started = false;
    const runner = new Runner({
      hub,
      info,
      slots: { render: 1 },
      executors: {
        // A drawing in a child process: does not stop when asked.
        render: () => {
          started = true;
          return new Promise(() => {});
        },
      },
      workDir: dir,
      log: () => {},
      minIdleMs: 5,
      maxIdleMs: 20,
    });
    const running = runner.run();
    await until(() => started);
    expect(readdirSync(join(dir, 'held'))).toHaveLength(1);
    await runner.release(1000);
    await running;
    expect(failed).toMatchObject([{ leaseToken: 't.drawing', reason: 'stopped' }]);
    expect(readdirSync(join(dir, 'held'))).toEqual([]);
    expect(runner.busy()).toBe(0);
  });

  it('tải file treo: hết thời gian thì báo lỗi, không giữ chỗ mãi; mất lease: bỏ việc dù executor không dừng', async () => {
    const events: string[] = [];
    let network: 'warp' | 'proxy' = 'warp';
    const { hub, leases, failed } = fakeHub(
      [task('images', 'hang', { 'page.json': `${base}/hang` }), task('render', 'stuck')],
      {
        async heartbeat(b) {
          if (b.leaseToken === 't.stuck') throw new HubError('LEASE_LOST', 409, 'lost');
          return { leaseUntil: new Date().toISOString() };
        },
      },
    );
    const runner = new Runner({
      hub,
      info: () => ({ ...info, network }),
      slots: { images: 1, render: 1 },
      executors: {
        images: async () => ({ result: {} }),
        render: () => new Promise(() => {}),
      },
      workDir: workDir(),
      log: () => {},
      onEvent: (e) => events.push(`${e.type}:${e.key}`),
      heartbeatMs: 10,
      fileTimeoutMs: 50,
      minIdleMs: 5,
      maxIdleMs: 20,
    });
    const running = runner.run();
    await until(() => failed.length === 1 && events.includes('dropped:stuck'));
    network = 'proxy';
    await until(() => leases.some((l) => l.agent.network === 'proxy'));
    runner.stop();
    await running;
    expect(failed).toMatchObject([{ leaseToken: 't.hang', reason: 'error' }]);
    expect(failed[0]?.detail).toMatch(/timeout|aborted/i);
    expect(leases[0]?.agent.network).toBe('warp');
    expect(runner.busy()).toBe(0);
  });

  it('hub không còn nhận ra máy (thu hồi, hub mới): bỏ việc đang chạy, thôi hỏi việc, báo lỗi cho app', async () => {
    let calls = 0;
    const events: string[] = [];
    const { hub, failed, done } = fakeHub([], {
      async lease() {
        calls++;
        if (calls === 1) return { tasks: [task('render', 'drawing')], idleMs: 0 };
        throw new HubError('AGENT_UNKNOWN', 401, 'agent token is missing, wrong or revoked');
      },
    });
    const runner = new Runner({
      hub,
      info,
      slots: { render: 2 },
      executors: { render: () => new Promise(() => {}) },
      workDir: workDir(),
      log: () => {},
      onEvent: (e) => events.push(`${e.type}:${e.key}`),
      minIdleMs: 5,
      maxIdleMs: 20,
    });
    await expect(runner.run()).rejects.toMatchObject({ code: 'AGENT_UNKNOWN' });
    expect(calls).toBe(2);
    expect(events).toContain('dropped:drawing');
    expect([...failed, ...done]).toEqual([]);
    expect(runner.busy()).toBe(0);
  });
});
