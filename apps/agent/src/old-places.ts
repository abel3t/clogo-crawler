// Before 02/12/2026 the agent kept its things in five places (~/.config, ~/.cache, ~/Library/Logs, ~/Downloads…).
// Everything now lives in one folder (agent-core home.ts); on start, whatever is still in an old place moves in, then
// the old places go. Pending results (work/spool) and tasks held when the machine went off (work/held) move with the
// work folder, so nothing done is lost.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export type OldPlaces = { config: string; cache: string; logs: string; downloadsExtension: string; home: string };

export const OLD_PLACES: OldPlaces = {
  config: join(homedir(), '.config', 'clogo-crawler'),
  cache: join(homedir(), '.cache', 'clogo-crawler'),
  logs: join(homedir(), 'Library', 'Logs', 'Clogo Agent'),
  downloadsExtension: join(homedir(), 'Downloads', 'Clogo Crawler extension'),
  // The one folder, visible, for a few hours on 02/12/2026.
  home: join(homedir(), 'Clogo Crawler'),
};

// A folder or file to its new place, unless something is there already; across disks by copying.
function move(from: string, to: string): boolean {
  if (!existsSync(from) || existsSync(to)) return false;
  mkdirSync(join(to, '..'), { recursive: true });
  try {
    renameSync(from, to);
  } catch {
    cpSync(from, to, { recursive: true });
    rmSync(from, { recursive: true, force: true });
  }
  return true;
}

// Ours only: a folder holding our extension's manifest.
const isOurExtension = (dir: string) => {
  try {
    return (JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as { name?: string }).name === 'Clogo crawler';
  } catch {
    return false;
  }
};

// What moved and what went, for the log.
export function moveOldPlaces(home: string, old: OldPlaces = OLD_PLACES): string[] {
  const done: string[] = [];
  const say = (ok: boolean, what: string) => ok && done.push(what);
  // The earlier one folder: whole, or what the new one lacks.
  if (old.home !== home && existsSync(old.home)) {
    if (!move(old.home, home)) {
      for (const f of readdirSync(old.home)) move(join(old.home, f), join(home, f));
      rmSync(old.home, { recursive: true, force: true });
    }
    done.push(`chuyển ${old.home}`);
  }
  say(move(join(old.config, 'agent.json'), join(home, 'config.json')), 'cấu hình');
  say(move(join(old.config, 'agent-tokens.json'), join(home, 'tokens.json')), 'token');
  say(move(join(old.cache, 'models'), join(home, 'models')), 'mô hình ảnh');
  say(move(join(old.cache, 'agent'), join(home, 'work')), 'thư mục làm việc');
  if (existsSync(old.logs)) {
    for (const f of readdirSync(old.logs)) move(join(old.logs, f), join(home, 'logs', f));
    done.push('nhật ký');
  }
  // Settings still naming an old place point at the new ones.
  const file = join(home, 'config.json');
  if (existsSync(file)) {
    const c = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    const stale = (v: unknown) =>
      typeof v === 'string' && [old.cache, old.config, old.downloadsExtension, old.home].some((p) => v.startsWith(p));
    let changed = false;
    if (stale(c.workDir)) {
      c.workDir = join(home, 'work');
      changed = true;
    }
    if (stale(c.extensionDir)) {
      c.extensionDir = join(home, 'extension');
      changed = true;
    }
    if ('pipelineDir' in c) {
      delete c.pipelineDir;
      changed = true;
    }
    if (changed) writeFileSync(file, JSON.stringify(c, null, 2));
  }
  for (const dir of [old.config, old.cache, old.logs]) {
    if (existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
      done.push(`xoá ${dir}`);
    }
  }
  if (isOurExtension(old.downloadsExtension)) {
    rmSync(old.downloadsExtension, { recursive: true, force: true });
    done.push(`xoá ${old.downloadsExtension}`);
  }
  return done;
}
