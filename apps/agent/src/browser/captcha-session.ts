import { randomUUID } from 'node:crypto';
import type { ComputerBrowser, TrialState } from './captcha-computer.ts';

export type CaptchaAction =
  | { type: 'state' | 'screenshot' | 'viewport' | 'release' }
  | { type: 'mouse'; event: object };
type Pending = {
  command: { id: string; action: CaptchaAction; expiresAt: number };
  taken: boolean;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
};
export type CaptchaSolve = (session: CaptchaSession, signal: AbortSignal) => Promise<void>;

// A session owns only one already-open tab; cancellation invalidates every queued command before handover.
export class CaptchaSession implements ComputerBrowser {
  readonly controller = new AbortController();
  phase: 'agent' | 'human' | 'done' | 'cancelled' = 'agent';
  attempt = 1;
  private readonly pending = new Map<string, Pending>();

  request<T>(action: CaptchaAction, signal = this.controller.signal): Promise<T> {
    const stop = AbortSignal.any([this.controller.signal, signal]);
    if (this.phase !== 'agent' || stop.aborted) return Promise.reject(new Error('phiên captcha đã dừng'));
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const finish = (error: Error | null, value?: unknown) => {
        clearTimeout(timer);
        this.pending.delete(id);
        stop.removeEventListener('abort', aborted);
        if (error) reject(error);
        else resolve(value as T);
      };
      const aborted = () => finish(new Error('phiên captcha đã dừng'));
      const timer = setTimeout(() => finish(new Error('extension không trả lời thao tác captcha')), 15_000);
      this.pending.set(id, {
        command: { id, action, expiresAt: Date.now() + 15_000 },
        taken: false,
        resolve: (value) => finish(null, value),
        reject: (err) => finish(err),
      });
      stop.addEventListener('abort', aborted, { once: true });
    });
  }

  take() {
    const next = [...this.pending.values()].find((entry) => !entry.taken);
    if (next) next.taken = true;
    return next?.command ?? null;
  }

  answer(id: string, result: unknown, error?: string) {
    const entry = this.pending.get(id);
    if (!entry?.taken) return false;
    if (error) entry.reject(new Error(error));
    else entry.resolve(result);
    return true;
  }

  current(id: string) {
    const entry = this.pending.get(id);
    return this.phase === 'agent' && !!entry?.taken && entry.command.expiresAt > Date.now();
  }

  finish(phase: 'human' | 'done' | 'cancelled') {
    this.phase = phase;
    this.controller.abort();
  }

  async loggedIn() {
    return false;
  } // The extension checks login and the network before each command.

  inspect() {
    return this.request<TrialState>({ type: 'state' });
  }

  evaluate<T>(expression: string, signal?: AbortSignal): Promise<T> {
    if (expression !== '({width: innerWidth, height: innerHeight})') throw new Error('không cho chạy mã trong trang');
    return this.request<T>({ type: 'viewport' }, signal);
  }

  send<T = unknown>(method: string, params?: object, signal?: AbortSignal): Promise<T> {
    if (method === 'Page.captureScreenshot') return this.request<T>({ type: 'screenshot' }, signal);
    if (method === 'Input.dispatchMouseEvent' && params)
      return this.request<T>({ type: 'mouse', event: params }, signal);
    throw new Error('lệnh Chrome không được phép');
  }

  scoped(signal: AbortSignal): ComputerBrowser {
    return {
      loggedIn: () => this.loggedIn(),
      evaluate: <T>(expression: string) => this.evaluate<T>(expression, signal),
      send: <T>(method: string, params?: object) => this.send<T>(method, params, signal),
    };
  }
}
