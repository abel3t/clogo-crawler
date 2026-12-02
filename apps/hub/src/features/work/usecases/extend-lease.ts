import type { HeartbeatRequest, HeartbeatResponse } from '@clogo-crawler/protocol';
import type { Db } from '#/db/client.ts';
import type { Agent } from '#/features/agents/schema.ts';
import { AppError } from '#/platform/errors.ts';
import { workRepository } from '../repository.ts';
import { LEASE_MS, parseLeaseToken } from '../schema.ts';

// A long task (a drawing) keeps its lease; LEASE_LOST tells the agent to drop it, another agent has it now.
export async function extendLeaseUseCase(
  db: Db,
  agent: Agent,
  input: HeartbeatRequest,
  now = Date.now(),
): Promise<HeartbeatResponse> {
  const lease = parseLeaseToken(input.leaseToken);
  const until = new Date(now + LEASE_MS).toISOString();
  const leaseUntil =
    lease &&
    (await workRepository.extendLease(db, lease.key, lease.secret, agent.agentId, until, new Date(now).toISOString()));
  if (!leaseUntil) throw new AppError('LEASE_LOST');
  return { leaseUntil };
}
