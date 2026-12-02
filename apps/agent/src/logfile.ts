// The agent's log on disk, so what happened on a machine can be read after the app closed (a friend sends the file).
// The screens keep only the last few hundred lines in memory. One file, renamed aside when it passes `maxBytes`; the
// `keep` older ones stay (agent.1.log is the newest of them), so it never grows past (keep + 1) × maxBytes.
import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { homePath } from '@clogo-crawler/agent-core';

// With everything else the agent keeps (agent-core home.ts).
export const LOG_FILE = process.env.CLOGO_AGENT_LOG ?? homePath('logs', 'agent.log');

export function fileLog(file: string, opts: { maxBytes?: number; keep?: number } = {}) {
  const maxBytes = opts.maxBytes ?? 2 * 1024 * 1024;
  const keep = opts.keep ?? 2;
  const aside = (n: number) => file.replace(/\.log$/, `.${n}.log`);
  let size = existsSync(file) ? statSync(file).size : 0;
  mkdirSync(dirname(file), { recursive: true });
  return (line: string, at = new Date()) => {
    const text = `${at.toISOString()}  ${line}\n`;
    try {
      if (size + text.length > maxBytes && size > 0) {
        rmSync(aside(keep), { force: true });
        for (let n = keep - 1; n >= 1; n--) if (existsSync(aside(n))) renameSync(aside(n), aside(n + 1));
        renameSync(file, aside(1));
        size = 0;
      }
      appendFileSync(file, text);
      size += Buffer.byteLength(text);
    } catch {
      // A log that cannot be written (disk full, folder removed) must never stop the work.
    }
  };
}
