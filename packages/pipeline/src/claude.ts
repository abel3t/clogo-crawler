// Runs Claude Code headless (the Claude plan, not a pay-per-call API) for one structured answer. Kept lean: only the
// Read tool (to look at the attached images), no MCP servers, skills, user settings or saved session, and a short
// system prompt instead of the coding one. One call is then ~4k tokens instead of ~60k.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type ClaudeRun = { ok: boolean; output: unknown; tokens: number | null; log: string };

export function runClaude(opts: {
  dir: string; // working directory: images are read from here
  prompt: string;
  schema: object;
  model?: string;
  timeoutMin: number;
}): Promise<ClaudeRun> {
  const args = [
    '-p',
    opts.prompt,
    '--tools',
    'Read',
    '--allowedTools',
    'Read',
    '--strict-mcp-config',
    '--disable-slash-commands',
    '--no-session-persistence',
    '--setting-sources',
    '',
    '--model',
    opts.model ?? 'sonnet',
    '--effort',
    'low',
    '--system-prompt',
    'You review product listings for a fashion app. Use the Read tool only to view the image files you are given. Reply only with the structured output.',
    '--output-format',
    'json',
    '--json-schema',
    JSON.stringify(opts.schema),
  ];
  const log = join(opts.dir, 'claude.json');
  return new Promise((resolve) => {
    let out = '';
    const child = spawn('claude', args, { cwd: opts.dir, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (b) => {
      out += b;
    });
    child.stderr.on('data', (b) => {
      out += b;
    });
    const timer = setTimeout(() => child.kill('SIGTERM'), opts.timeoutMin * 60_000);
    child.on('close', () => {
      clearTimeout(timer);
      writeFileSync(log, out);
      try {
        const j = JSON.parse(out);
        const u = j.usage ?? {};
        const tokens =
          (u.input_tokens ?? 0) +
          (u.output_tokens ?? 0) +
          (u.cache_creation_input_tokens ?? 0) +
          (u.cache_read_input_tokens ?? 0);
        resolve({ ok: !j.is_error && j.structured_output != null, output: j.structured_output, tokens, log });
      } catch {
        resolve({ ok: false, output: null, tokens: null, log });
      }
    });
  });
}
