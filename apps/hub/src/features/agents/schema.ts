import type { AgentKind, Network } from '@clogo-crawler/protocol';

export type Agent = {
  agentId: string;
  name: string;
  kinds: AgentKind[];
  network: Network | null;
  version: string | null;
  isActive: boolean;
  createdAt: string;
  lastSeenAt: string | null;
};
