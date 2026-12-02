import type { Db } from '#/db/client.ts';
import { AppError } from '#/platform/errors.ts';
import { sha256 } from '#/platform/secrets.ts';
import { agentsRepository } from '../repository.ts';
import type { Agent } from '../schema.ts';

// `Authorization: Bearer <token>` from an agent; a revoked agent is refused like an unknown one.
export async function authenticateAgentUseCase(db: Db, authorization: string | undefined): Promise<Agent> {
  const token = authorization?.match(/^Bearer\s+(\S+)$/i)?.[1];
  const agent = token ? await agentsRepository.findActiveAgentByTokenHash(db, await sha256(token)) : null;
  if (!agent) throw new AppError('AGENT_UNKNOWN');
  return agent;
}
