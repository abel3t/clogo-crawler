import { z } from 'zod';
import type { Db } from '#/db/client.ts';
import { AppError } from '#/platform/errors.ts';
import { agentsRepository } from '../repository.ts';

export const revokeAgentSchema = z.object({ agentId: z.uuid() });
export type RevokeAgentInput = z.infer<typeof revokeAgentSchema>;

// Its token stops working at once; what it had leased goes back to the queue when the leases run out.
export async function revokeAgentUseCase(db: Db, input: RevokeAgentInput) {
  if (!(await agentsRepository.deactivateAgent(db, input.agentId))) throw new AppError('NOT_FOUND', 'agent');
  return { revoked: true };
}
