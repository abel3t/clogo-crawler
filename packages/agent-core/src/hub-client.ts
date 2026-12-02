// The hub's API as an agent sees it (packages/protocol), each answer checked against its schema.
import {
  type ConnectRequest,
  ConnectResponse,
  type DoneRequest,
  DoneResponse,
  type FailRequest,
  type FilesRequest,
  FilesResponse,
  type HeartbeatRequest,
  HeartbeatResponse,
  type LeaseRequest,
  LeaseResponse,
} from '@clogo-crawler/protocol';
import type { z } from 'zod';

// The hub answered with an error ({ error: { code, message } }).
export class HubError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'HubError';
  }
}

// What the runner needs of the hub; the tests give it a fake.
export interface Hub {
  lease(body: LeaseRequest): Promise<LeaseResponse>;
  heartbeat(body: HeartbeatRequest): Promise<HeartbeatResponse>;
  files(body: FilesRequest): Promise<FilesResponse>;
  done(body: DoneRequest): Promise<DoneResponse>;
  fail(body: FailRequest): Promise<DoneResponse>;
}

// No hub call takes this long; a connection that hangs would otherwise hold a task (and its slot) for ever.
export const HUB_TIMEOUT_MS = 30_000;

async function call<S extends z.ZodType>(base: string, path: string, body: unknown, schema: S, token?: string) {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(HUB_TIMEOUT_MS),
  });
  const json = (await res.json().catch(() => null)) as { error?: { code: string; message: string } } | null;
  if (!res.ok) {
    throw new HubError(json?.error?.code ?? 'HTTP', res.status, json?.error?.message ?? `HTTP ${res.status}`);
  }
  return schema.parse(json) as z.output<S>;
}

export function hubClient(base: string, token: string): Hub {
  const url = base.replace(/\/$/, '');
  return {
    lease: (b) => call(url, '/pool/lease', b, LeaseResponse, token),
    heartbeat: (b) => call(url, '/pool/heartbeat', b, HeartbeatResponse, token),
    files: (b) => call(url, '/pool/files', b, FilesResponse, token),
    done: (b) => call(url, '/pool/done', b, DoneResponse, token),
    fail: (b) => call(url, '/pool/fail', b, DoneResponse, token),
  };
}

export const connectHub = (base: string, body: ConnectRequest) =>
  call(base.replace(/\/$/, ''), '/agent/connect', body, ConnectResponse);
