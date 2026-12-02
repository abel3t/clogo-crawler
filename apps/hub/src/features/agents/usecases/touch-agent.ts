import type { AgentInfo } from '@clogo-crawler/protocol';
import type { Db } from '#/db/client.ts';
import { agentsRepository } from '../repository.ts';
import type { Agent } from '../schema.ts';

// An idle agent asks every few seconds; writing "last seen" each time would cost a D1 row each. Written when it is
// a minute old, or when the agent's kinds, network or version changed.
const SEEN_EVERY_MS = 60_000;

export async function touchAgentUseCase(db: Db, agent: Agent, info: AgentInfo, now: number) {
  const same =
    agent.network === info.network &&
    agent.version === info.version &&
    agent.kinds.length === info.kinds.length &&
    agent.kinds.every((k) => info.kinds.includes(k));
  if (same && agent.lastSeenAt && now - Date.parse(agent.lastSeenAt) < SEEN_EVERY_MS) return;
  await agentsRepository.touchAgent(db, agent.agentId, {
    kinds: info.kinds,
    network: info.network,
    version: info.version,
    lastSeenAt: new Date(now).toISOString(),
  });
}
