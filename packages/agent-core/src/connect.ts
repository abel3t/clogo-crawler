// Connecting this machine to a hub: the hub's key, given once, is traded for a token of this machine's own, kept by
// token-store. The key itself is not kept.
import { connectHub } from './hub-client.ts';
import { saveToken } from './token-store.ts';

export async function connectAgent(hub: string, name: string, key: string) {
  const got = await connectHub(hub, { name, key });
  saveToken(hub, { agentId: got.agentId, token: got.token });
  return got.agentId;
}
