import type { Db } from '#/db/client.ts';
import { agentsRepository } from '../repository.ts';

export async function listAgentsUseCase(db: Db) {
  return { agents: await agentsRepository.listAgents(db) };
}
