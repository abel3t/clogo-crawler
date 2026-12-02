import type { FilesRequest, FilesResponse } from '@clogo-crawler/protocol';
import { FILE_URL_TTL_MS } from '@clogo-crawler/protocol';
import type { Db } from '#/db/client.ts';
import type { Agent } from '#/features/agents/schema.ts';
import { AppError } from '#/platform/errors.ts';
import { type FileUrls, itemFileKey } from '#/platform/files.ts';
import { workRepository } from '../repository.ts';
import { leaseFolder, parseLeaseToken } from '../schema.ts';

// Upload URLs for files of the product the agent holds: only under that product and the lease's own folder, and only
// until the lease ends.
export async function getUploadUrlsUseCase(
  db: Db,
  agent: Agent,
  input: FilesRequest,
  files: FileUrls,
  now = Date.now(),
): Promise<FilesResponse> {
  const lease = parseLeaseToken(input.leaseToken);
  if (lease?.key.table !== 'item') throw new AppError('LEASE_LOST');
  const { key } = lease;
  const held = await workRepository.findLeasedItem(db, key, lease.secret, agent.agentId);
  if (!held?.leaseUntil) throw new AppError('LEASE_LOST');
  const until = Math.min(Date.parse(held.leaseUntil), now + FILE_URL_TTL_MS);
  const folder = leaseFolder(lease.secret);
  const put: Record<string, string> = {};
  for (const name of input.put) {
    put[name] = await files.url(
      'PUT',
      itemFileKey(key.region, key.marketplace, key.itemId, `${folder}/${name}`),
      until,
    );
  }
  return { put, expiresAt: new Date(until).toISOString() };
}
