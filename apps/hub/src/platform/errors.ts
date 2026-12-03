// One table of error codes so the hub, the agents and the admin page agree on them; `{}` is filled from the AppError
// arguments.
export const ERRORS = {
  INVALID: { status: 400, message: '{} is invalid' },
  KEY_WRONG: { status: 401, message: 'the hub key is missing or wrong' },
  AGENT_UNKNOWN: { status: 401, message: 'agent token is missing, wrong or revoked' },
  NOT_FOUND: { status: 404, message: '{} not found' },
  LEASE_LOST: { status: 409, message: 'the lease is no longer yours' },
  ITEM_BUSY: { status: 409, message: 'the product is being worked on or just changed: look again' },
  NOT_POSSIBLE: { status: 409, message: '{} is not possible for this product now' },
  PROTOCOL_OLD: { status: 426, message: 'agent speaks protocol {}, the hub {}: update the agent' },
  RATE_LIMITED: { status: 429, message: 'too many requests; wait a minute' },
  INTERNAL: { status: 500, message: 'internal error' },
} as const;

export type ErrorCode = keyof typeof ERRORS;

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;

  constructor(code: ErrorCode, ...args: (string | number)[]) {
    let i = 0;
    super(ERRORS[code].message.replace(/\{\}/g, () => String(args[i++] ?? '')));
    this.name = 'AppError';
    this.code = code;
    this.status = ERRORS[code].status;
  }
}
