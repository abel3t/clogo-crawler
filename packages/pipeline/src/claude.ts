// Runs Claude Code headless (the Claude plan, not a pay-per-call API) for one structured answer. Kept lean: no MCP
// servers, skills, user settings or saved session, and a short system prompt instead of the coding one.
//
// Images go one of two ways. Given `images`, they are sent in the message itself with no tools at all: one turn,
// each picture paid for once (~3k tokens for three photos and a long brief). Without, Claude opens the files in `dir`
// with the Read tool, a turn per file that sends everything before it again (~13k for the same three photos).
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

export type ClaudeRun = { ok: boolean; output: unknown; tokens: number | null; log: string };

const LEAN_SYSTEM =
  'You review product listings for a fashion app. Use the Read tool only to view the image files you are given. Reply only with the structured output.';

// By the file's first bytes, not its name: a shop photo saved as shop.jpg is often a webp or a png.
export function mediaType(b: Buffer): string {
  if (b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG') return 'image/png';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (b.toString('latin1', 0, 3) === 'GIF') return 'image/gif';
  return 'image/jpeg';
}

export function runClaude(opts: {
  dir: string; // working directory: images are read from here when not sent inline
  prompt: string;
  schema: object;
  // Sent as the system prompt: what stays the same between calls belongs here, where it is cached.
  system?: string;
  // Image files sent with the prompt (jpeg, png or webp), each after its name; the Read tool is then off.
  images?: string[];
  model?: string;
  timeoutMin: number;
}): Promise<ClaudeRun> {
  const inline = !!opts.images?.length;
  const args = [
    '-p',
    ...(inline ? ['--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--tools', ''] : []),
    ...(inline ? [] : [opts.prompt, '--tools', 'Read', '--allowedTools', 'Read', '--output-format', 'json']),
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
    opts.system ?? LEAN_SYSTEM,
    '--json-schema',
    JSON.stringify(opts.schema),
  ];
  const log = join(opts.dir, 'claude.json');
  return new Promise((resolve) => {
    let out = '';
    const child = spawn('claude', args, { cwd: opts.dir, stdio: [inline ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    child.stdout?.on('data', (b) => {
      out += b;
    });
    child.stderr?.on('data', (b) => {
      out += b;
    });
    if (inline && child.stdin) {
      // Each picture after its file name, so a prompt can still say which is which ("./drawn-2.jpg").
      const content = [
        ...(opts.images ?? []).flatMap((f) => {
          const b = readFileSync(f);
          return [
            { type: 'text', text: `./${basename(f)}:` },
            { type: 'image', source: { type: 'base64', media_type: mediaType(b), data: b.toString('base64') } },
          ];
        }),
        { type: 'text', text: opts.prompt },
      ];
      child.stdin.end(`${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`);
    }
    const timer = setTimeout(() => child.kill('SIGTERM'), opts.timeoutMin * 60_000);
    child.on('close', () => {
      clearTimeout(timer);
      writeFileSync(log, out);
      const j = inline ? resultLine(out) : parse(out);
      if (!j) return resolve({ ok: false, output: null, tokens: null, log });
      const u = (j.usage ?? {}) as Record<string, number | undefined>;
      const tokens =
        (u.input_tokens ?? 0) +
        (u.output_tokens ?? 0) +
        (u.cache_creation_input_tokens ?? 0) +
        (u.cache_read_input_tokens ?? 0);
      resolve({ ok: !j.is_error && j.structured_output != null, output: j.structured_output, tokens, log });
    });
  });
}

type Result = { is_error?: boolean; structured_output?: unknown; usage?: unknown };

function parse(s: string): Result | null {
  try {
    return JSON.parse(s) as Result;
  } catch {
    return null;
  }
}

// stream-json writes one event per line; the answer and the usage are on the last `result` one.
function resultLine(out: string): Result | null {
  for (const line of out.split('\n').reverse()) {
    const j = parse(line.trim()) as (Result & { type?: string }) | null;
    if (j?.type === 'result') return j;
  }
  return null;
}
