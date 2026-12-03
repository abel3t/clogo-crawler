// The agent's loop (docs/design.md §9): ask the hub for as many tasks of each kind as there are free slots, run each
// with its executor, keep its lease alive, move its files, hand back the result. Slots free up one by one, so a slow
// kind (drawing) never holds up a fast one (photos). With nothing to do it waits what the hub says, longer each time.
//
// What survives the machine going off mid-task, all under `workDir`:
//   spool/  results the hub could not be reached for, sent again before the next lease;
//   held/   one file per task being worked on, removed when it ends. One left by a process that is gone (the app was
//           killed, the machine lost power) is handed back to the hub (`stopped`) on the next start, so it is ready
//           for another agent at once and the attempt is not counted, instead of waiting for its lease to run out.
//   tasks/  each task's folder, removed when it ends; one left by a process that is gone is removed on the next start.
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { AgentInfo, AgentKind, DoneRequest, FailReason, FailRequest, LeasedTask } from '@clogo-crawler/protocol';
import { type Hub, HubError } from './hub-client.ts';

// What an executor gets: the task, a folder of its own, the earlier steps' files downloaded (name → local path), and
// a signal that fires when the task is given up (the lease was lost, or the agent is closing): stop, nothing of it
// will be used.
export type TaskContext = {
  task: LeasedTask;
  dir: string;
  inputs: Record<string, string>;
  signal: AbortSignal;
  log: (line: string) => void;
};

// `files`: what to store for the next steps, name (protocol FileName) → local path.
export type TaskOutput = { result: unknown; files?: Record<string, string> };
export type Executor = (ctx: TaskContext) => Promise<TaskOutput>;

// Throw from an executor to say why the task could not be done (FailReason); anything else is reported as `error`.
export class AgentFailure extends Error {
  constructor(
    readonly reason: FailReason,
    detail?: string,
  ) {
    super(detail ?? reason);
    this.name = 'AgentFailure';
  }
}

// What happens to tasks, for a screen showing the agent at work. `dropped`: the lease was lost (it ran out and the
// hub may have given the task to another agent); nothing was reported.
// Where a task is between 'start' (taken from the hub) and its end: fetching what earlier steps stored, doing the
// work, storing what it made, telling the hub. For the person watching the app.
export const TASK_PHASES = ['download', 'work', 'upload', 'report'] as const;
export type TaskPhase = (typeof TASK_PHASES)[number];

export type RunnerEvent =
  | { type: 'start'; kind: AgentKind; key: string; at: number }
  | { type: 'phase'; kind: AgentKind; key: string; at: number; phase: TaskPhase }
  | { type: 'done'; kind: AgentKind; key: string; at: number; accepted: boolean }
  | { type: 'fail'; kind: AgentKind; key: string; at: number; reason: FailReason; detail: string }
  | { type: 'dropped'; kind: AgentKind; key: string; at: number };

type Info = Omit<AgentInfo, 'kinds'>;

export type RunnerOptions = {
  onEvent?: (e: RunnerEvent) => void;
  hub: Hub;
  // Read before every lease (the network can change while the agent runs).
  info: Info | (() => Info);
  // At most this many tasks of a kind at once; a kind without an executor is not asked for.
  slots: Partial<Record<AgentKind, number>>;
  executors: Partial<Record<AgentKind, Executor>>;
  workDir: string;
  log: (line: string) => void;
  heartbeatMs?: number;
  minIdleMs?: number;
  maxIdleMs?: number;
  // Downloading or uploading one file takes at most this long.
  fileTimeoutMs?: number;
  // Whether a kind can be done right now (the browser extension is running, signed in to TikTok…); asked before
  // every lease. All kinds when not given.
  available?: (kind: AgentKind) => boolean;
  // A plan out of uses (FailReason quota): that kind is not asked for this long.
  quotaPauseMs?: number;
  // A task that could not reach a service it needs (FailReason network): that kind rests this long, rather than take
  // and hand back one task after another while the network is down.
  networkPauseMs?: number;
  // Keep each task's folder after it ends (to look at what an executor did).
  keepTaskDirs?: boolean;
};

const CONTENT_TYPES: Record<string, string> = {
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.tgz': 'application/gzip',
  '.f32': 'application/octet-stream',
};

type Report = { kind: 'done'; body: DoneRequest } | { kind: 'fail'; body: FailRequest };
// A task being worked on, as written to held/.
type Held = { pid: number; leaseToken: string; kind: AgentKind; key: string };
// Why a task's signal fired.
type GiveUp = 'lost' | 'stopped';

const sleep = (ms: number, wake?: { promise: Promise<void> }) =>
  Promise.race([new Promise<void>((r) => setTimeout(r, ms)), ...(wake ? [wake.promise] : [])]);

// Whether a process still runs (EPERM: it does, as another user).
function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

// Written whole or not at all: the machine going off mid-write leaves a .tmp, never a half file under the real name.
function writeAtomic(file: string, text: string) {
  writeFileSync(`${file}.tmp`, text);
  renameSync(`${file}.tmp`, file);
}

// `work`, unless `signal` fires first. An executor that ignores its signal (a drawing in a child process) is left to
// end on its own; its outcome is not waited for.
function unlessGivenUp<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error(`given up (${String(signal.reason)})`));
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

// Node's fetch could not reach the other end at all (an upload or download to storage, the machine's network gone):
// not the task's fault, so not one of its attempts.
const unreachable = (err: unknown) =>
  err instanceof TypeError && /fetch failed|network|ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN/i.test(err.message);

export class Runner {
  private readonly running = new Map<AgentKind, number>();
  private readonly pausedUntil = new Map<AgentKind, number>();
  // Each running task's signal, by lease token.
  private readonly tasks = new Map<string, AbortController>();
  private stopping = false;
  private wake = this.newWake();
  private readonly o: Required<
    Pick<
      RunnerOptions,
      'heartbeatMs' | 'minIdleMs' | 'maxIdleMs' | 'quotaPauseMs' | 'networkPauseMs' | 'keepTaskDirs' | 'fileTimeoutMs'
    >
  > &
    RunnerOptions;

  constructor(options: RunnerOptions) {
    this.o = {
      heartbeatMs: 90_000,
      minIdleMs: 5_000,
      maxIdleMs: 60_000,
      quotaPauseMs: 30 * 60_000,
      networkPauseMs: 3 * 60_000,
      keepTaskDirs: false,
      fileTimeoutMs: 5 * 60_000,
      ...options,
    };
    for (const d of [this.spoolDir, this.heldDir, this.tasksDir]) mkdirSync(d, { recursive: true });
    if (!this.o.keepTaskDirs) this.removeOrphanDirs();
  }

  private get spoolDir() {
    return join(this.o.workDir, 'spool');
  }
  private get heldDir() {
    return join(this.o.workDir, 'held');
  }
  private get tasksDir() {
    return join(this.o.workDir, 'tasks');
  }

  private newWake() {
    let resolve = () => {};
    const promise = new Promise<void>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  }

  // Ask again now rather than after the idle wait: a slot freed, or a kind became possible (the extension started).
  poke() {
    this.wake.resolve();
    this.wake = this.newWake();
  }

  // The kinds asked for now: with an executor and a slot, and not paused for a spent plan.
  kinds(now = Date.now()): AgentKind[] {
    return (Object.keys(this.o.slots) as AgentKind[]).filter(
      (k) =>
        this.o.executors[k] &&
        (this.o.slots[k] ?? 0) > 0 &&
        (this.pausedUntil.get(k) ?? 0) <= now &&
        (this.o.available?.(k) ?? true),
    );
  }

  busy(): number {
    return [...this.running.values()].reduce((a, b) => a + b, 0);
  }

  isStopping() {
    return this.stopping;
  }

  // Runs until stop(): then asks for nothing more and returns once the running tasks ended.
  async run(): Promise<void> {
    let idle = this.o.minIdleMs;
    while (!this.stopping) {
      await this.catchUp();
      const kinds = this.kinds();
      const free: Partial<Record<AgentKind, number>> = {};
      for (const k of kinds) {
        const n = (this.o.slots[k] ?? 0) - (this.running.get(k) ?? 0);
        if (n > 0) free[k] = Math.min(n, 20);
      }
      if (!kinds.length || !Object.keys(free).length) {
        await sleep(this.o.maxIdleMs, this.wake);
        continue;
      }
      let tasks: LeasedTask[] = [];
      let idleMs = 0;
      try {
        const info = typeof this.o.info === 'function' ? this.o.info() : this.o.info;
        const res = await this.o.hub.lease({ agent: { ...info, kinds }, free });
        tasks = res.tasks;
        idleMs = res.idleMs;
      } catch (err) {
        this.o.log(`lease: ${String(err).slice(0, 200)}`);
        if (err instanceof HubError && (err.code === 'PROTOCOL_OLD' || err.code === 'AGENT_UNKNOWN')) {
          // The hub gives this agent nothing more until it is updated, or connected again (revoked, or a new hub):
          // asking on would only fail for ever. What runs ends first; an unknown agent's results would be refused,
          // so its tasks are dropped rather than finished.
          this.stopping = true;
          if (err.code === 'AGENT_UNKNOWN') for (const c of this.tasks.values()) c.abort('lost' satisfies GiveUp);
          while (this.busy()) await sleep(1000, this.wake);
          throw err;
        }
        idleMs = idle;
      }
      for (const task of tasks) {
        this.running.set(task.kind, (this.running.get(task.kind) ?? 0) + 1);
        void this.runTask(task).finally(() => {
          this.running.set(task.kind, (this.running.get(task.kind) ?? 1) - 1);
          this.poke();
        });
      }
      if (tasks.length) idle = this.o.minIdleMs;
      else {
        idle = Math.min(Math.max(idleMs, idle * 2), Math.max(idleMs, this.o.maxIdleMs));
        await sleep(idle, this.wake);
      }
    }
    while (this.busy()) await sleep(1000, this.wake);
    await this.catchUp();
  }

  // Takes nothing more; what runs is let finish.
  stop() {
    this.stopping = true;
    this.poke();
  }

  // Takes nothing more and hands what runs back to the hub now (`stopped`: ready for another agent at once, the
  // attempt not counted). Waits for that at most `waitMs`; a task not handed back by then stays in held/ and is
  // handed back on the next start.
  async release(waitMs = 4000) {
    this.stop();
    for (const c of this.tasks.values()) c.abort('stopped' satisfies GiveUp);
    const until = Date.now() + waitMs;
    while (this.busy() && Date.now() < until) await sleep(100);
  }

  private async runTask(task: LeasedTask) {
    const executor = this.o.executors[task.kind];
    const dir = join(this.tasksDir, `${process.pid}-${task.kind}-${randomUUID().slice(0, 8)}`);
    mkdirSync(join(dir, 'in'), { recursive: true });
    const giveUp = new AbortController();
    this.tasks.set(task.leaseToken, giveUp);
    const held = this.hold(task);
    const log = (line: string) => this.o.log(`[${task.kind} ${task.key}] ${line}`);
    const fileSignal = () => AbortSignal.any([giveUp.signal, AbortSignal.timeout(this.o.fileTimeoutMs)]);
    this.o.onEvent?.({ type: 'start', kind: task.kind, key: task.key, at: Date.now() });
    const beat = setInterval(() => {
      this.o.hub.heartbeat({ leaseToken: task.leaseToken }).catch((err) => {
        if (err instanceof HubError && err.code === 'LEASE_LOST') giveUp.abort('lost' satisfies GiveUp);
      });
    }, this.o.heartbeatMs);
    const phase = (p: TaskPhase) =>
      this.o.onEvent?.({ type: 'phase', kind: task.kind, key: task.key, at: Date.now(), phase: p });
    try {
      if (!executor) throw new AgentFailure('error', `no executor for ${task.kind}`);
      const inputs: Record<string, string> = {};
      if (Object.keys(task.files).length) phase('download');
      for (const [name, url] of Object.entries(task.files)) {
        const res = await fetch(url, { signal: fileSignal() });
        if (!res.ok) throw new AgentFailure('error', `download ${name}: HTTP ${res.status}`);
        const file = join(dir, 'in', name);
        mkdirSync(join(file, '..'), { recursive: true });
        writeFileSync(file, Buffer.from(await res.arrayBuffer()));
        inputs[name] = file;
      }
      phase('work');
      const out = await unlessGivenUp(executor({ task, dir, inputs, signal: giveUp.signal, log }), giveUp.signal);
      const names = Object.keys(out.files ?? {});
      if (names.length) {
        phase('upload');
        // The hub signs at most 30 names a request (try-on pictures of a product with many colours come to more).
        const put: Record<string, string> = {};
        for (let i = 0; i < names.length; i += 30) {
          Object.assign(
            put,
            (await this.o.hub.files({ leaseToken: task.leaseToken, put: names.slice(i, i + 30) })).put,
          );
        }
        for (const name of names) {
          const local = out.files?.[name] as string;
          const url = put[name] as string;
          const res = await fetch(url, {
            method: 'PUT',
            body: readFileSync(local),
            headers: { 'content-type': CONTENT_TYPES[extname(name)] ?? 'application/octet-stream' },
            signal: fileSignal(),
          });
          if (!res.ok) throw new AgentFailure('error', `upload ${name}: HTTP ${res.status}`);
        }
      }
      if (giveUp.signal.aborted) throw new Error(`given up (${String(giveUp.signal.reason)})`);
      phase('report');
      const accepted = await this.report(
        { kind: 'done', body: { leaseToken: task.leaseToken, result: out.result, files: names } },
        log,
      );
      this.o.onEvent?.({ type: 'done', kind: task.kind, key: task.key, at: Date.now(), accepted });
    } catch (err) {
      const why = giveUp.signal.aborted ? (giveUp.signal.reason as GiveUp) : null;
      if (why === 'lost') {
        log('lease lost: dropped');
        this.o.onEvent?.({ type: 'dropped', kind: task.kind, key: task.key, at: Date.now() });
        return;
      }
      const reason: FailReason =
        why === 'stopped'
          ? 'stopped'
          : err instanceof AgentFailure
            ? err.reason
            : unreachable(err)
              ? 'network'
              : 'error';
      if (reason === 'quota') {
        this.pausedUntil.set(task.kind, Date.now() + this.o.quotaPauseMs);
        log(`plan out of uses: no ${task.kind} for ${Math.round(this.o.quotaPauseMs / 60_000)} min`);
      }
      if (reason === 'network') {
        this.pausedUntil.set(task.kind, Date.now() + this.o.networkPauseMs);
        log(`no connection: no ${task.kind} for ${Math.round(this.o.networkPauseMs / 60_000)} min`);
      }
      const detail =
        reason === 'stopped'
          ? 'the agent was stopped before finishing'
          : String(err instanceof Error ? err.message : err).slice(0, 300);
      log(`✗ ${reason}: ${detail}`);
      this.o.onEvent?.({ type: 'fail', kind: task.kind, key: task.key, at: Date.now(), reason, detail });
      await this.report({ kind: 'fail', body: { leaseToken: task.leaseToken, reason, detail } }, log);
    } finally {
      clearInterval(beat);
      this.tasks.delete(task.leaseToken);
      rmSync(held, { force: true });
      if (!this.o.keepTaskDirs) rmSync(dir, { recursive: true, force: true });
    }
  }

  private hold(task: LeasedTask) {
    const file = join(this.heldDir, `${process.pid}-${randomUUID().slice(0, 8)}.json`);
    const held: Held = { pid: process.pid, leaseToken: task.leaseToken, kind: task.kind, key: task.key };
    writeAtomic(file, JSON.stringify(held));
    return file;
  }

  // Sends a result; the hub unreachable, it is kept in the spool and sent again before the next lease. True when the
  // hub took it (or it waits in the spool).
  private async report(r: Report, log: (line: string) => void): Promise<boolean> {
    try {
      const res = r.kind === 'done' ? await this.o.hub.done(r.body) : await this.o.hub.fail(r.body);
      log(res.accepted ? `✓ ${r.kind}` : `${r.kind} not accepted (lease no longer ours)`);
      return res.accepted;
    } catch (err) {
      if (err instanceof HubError) {
        log(`${r.kind} refused: ${err.code} ${err.message}`);
        // A result the hub cannot take (it does not match the step): say so now, so the task is tried again
        // without waiting for the lease to run out.
        if (r.kind === 'done' && err.code === 'INVALID') {
          await this.report(
            {
              kind: 'fail',
              body: { leaseToken: r.body.leaseToken, reason: 'error', detail: `result refused: ${err.message}` },
            },
            log,
          );
        }
        return false;
      }
      writeAtomic(join(this.spoolDir, `${Date.now()}-${randomUUID().slice(0, 8)}.json`), JSON.stringify(r));
      log(`${r.kind} kept to send again (${String(err).slice(0, 100)})`);
      return true;
    }
  }

  // What an earlier run left: results to send, then tasks it held when it was cut off.
  private async catchUp() {
    if (await this.flushSpool()) await this.releaseOrphans();
  }

  // False while the hub stays unreachable.
  private async flushSpool(): Promise<boolean> {
    for (const f of readdirSync(this.spoolDir).sort()) {
      const file = join(this.spoolDir, f);
      // A write cut off by the machine going off: nothing usable in it. (*.bad: kept for a person to look at.)
      if (f.endsWith('.tmp')) rmSync(file, { force: true });
      if (!f.endsWith('.json')) continue;
      let r: Report;
      try {
        r = JSON.parse(readFileSync(file, 'utf8')) as Report;
      } catch {
        this.o.log(`spool: ${f} unreadable, put aside as ${f}.bad`);
        renameSync(file, `${file}.bad`);
        continue;
      }
      try {
        if (r.kind === 'done') await this.o.hub.done(r.body);
        else await this.o.hub.fail(r.body);
      } catch (err) {
        if (!(err instanceof HubError)) return false; // still unreachable: try later
      }
      unlinkSync(file);
    }
    return true;
  }

  // Tasks held by a process that is gone: handed back (`stopped`). The hub takes it only while the lease is still
  // that process's (nobody else has the task); either way the file goes once the hub answered.
  private async releaseOrphans() {
    for (const f of readdirSync(this.heldDir)) {
      const file = join(this.heldDir, f);
      let held: Held;
      try {
        held = JSON.parse(readFileSync(file, 'utf8')) as Held;
      } catch {
        rmSync(file, { force: true });
        continue;
      }
      if (held.pid === process.pid || alive(held.pid)) continue;
      try {
        const res = await this.o.hub.fail({
          leaseToken: held.leaseToken,
          reason: 'stopped',
          detail: 'the agent was cut off (closed or the machine went off) before finishing',
        });
        this.o.log(
          `[${held.kind} ${held.key}] left unfinished last time: ${res.accepted ? 'handed back' : 'already gone'}`,
        );
      } catch (err) {
        if (!(err instanceof HubError)) return;
      }
      rmSync(file, { force: true });
    }
  }

  // Task folders of a process that is gone (or from before folders were named by process).
  private removeOrphanDirs() {
    for (const d of readdirSync(this.tasksDir)) {
      const pid = Number(d.split('-')[0]);
      if (Number.isInteger(pid) && pid > 0 && alive(pid)) continue;
      rmSync(join(this.tasksDir, d), { recursive: true, force: true });
    }
  }
}
