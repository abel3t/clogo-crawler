import {
  EXPORT_FORMAT,
  type ExportItem,
  type ExportResponse,
  type ExportState,
  type StyleScore,
} from '@clogo-crawler/protocol';
import type { Db } from '#/db/client.ts';
import type { ItemState } from '#/db/schema.ts';
import { AppError } from '#/platform/errors.ts';
import { type ExportRow, exportRepository } from '../repository.ts';
import { type ExportQuery, isPictureFile, picturesVersion } from '../schema.ts';

const stateOf = (s: ItemState): ExportState => (s === 'active' ? 'active' : s === 'removed' ? 'removed' : 'hidden');

function reasonOf(row: ExportRow): string | null {
  if (row.itemState === 'out_of_stock' || row.itemState === 'needs_review') return row.itemState;
  if (row.itemState === 'rejected') return `rejected:${row.rejectReason ?? ''}`;
  return null;
}

const cursorOf = (r: ExportRow) => [r.changedAt, r.region, r.marketplace, r.itemId].join('|');

function parseCursor(after: string | undefined): [string, string, string, string] | null {
  if (!after) return null;
  const parts = after.split('|');
  if (parts.length !== 4 || parts.some((p) => !p)) throw new AppError('INVALID', 'after');
  return parts as [string, string, string, string];
}

// GET /export/items: what the app's backend pulls, oldest change first (item.v1). It keeps `next` and passes it back.
export async function listExportUseCase(db: Db, query: ExportQuery): Promise<ExportResponse> {
  const rows = await exportRepository.page(db, parseCursor(query.after), query.limit);
  const items = rows.map((r): ExportItem => {
    const files = r.files ? (JSON.parse(r.files) as Record<string, string>) : {};
    const version = picturesVersion(files);
    return {
      format: EXPORT_FORMAT,
      region: r.region,
      marketplace: r.marketplace,
      itemId: r.itemId,
      url: r.url,
      state: stateOf(r.itemState),
      reason: reasonOf(r),
      facts: r.facts ? (JSON.parse(r.facts) as Record<string, unknown>) : null,
      commissionRate: r.commissionRate,
      dataHash: r.dataHash,
      pictures: version ? { version, files: Object.keys(files).filter(isPictureFile).sort() } : null,
      coloursLeft: r.coloursLeft ? (JSON.parse(r.coloursLeft) as string[]) : [],
      style: r.style ? (JSON.parse(r.style) as StyleScore) : null,
      changedAt: r.changedAt,
    };
  });
  const last = rows.at(-1);
  return { items, next: last && rows.length === query.limit ? cursorOf(last) : null };
}
