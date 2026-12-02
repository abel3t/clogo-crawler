import type { ConnectRequest, ConnectResponse } from '@clogo-crawler/protocol';
import type { Db } from '#/db/client.ts';
import { AppError } from '#/platform/errors.ts';
import { randomToken, sameSecret, sha256 } from '#/platform/secrets.ts';
import { agentsRepository } from '../repository.ts';

// A machine joins with the hub's key and gets a token of its own, so it keeps no key and can be revoked alone.
// `hubKey`: HUB_KEY; a hub without one lets nobody in.
export async function connectAgentUseCase(
  db: Db,
  input: ConnectRequest,
  hubKey: string | undefined,
  now = Date.now(),
): Promise<ConnectResponse> {
  if (!hubKey || !(await sameSecret(input.key, hubKey))) throw new AppError('KEY_WRONG');
  const agentId = crypto.randomUUID();
  const token = randomToken('cca');
  await agentsRepository.insertAgent(db, {
    agentId,
    name: input.name,
    tokenHash: await sha256(token),
    createdAt: new Date(now).toISOString(),
  });
  return { agentId, token };
}
