// Runs Codex (ChatGPT plan, not a pay-per-call API) without a terminal. Kept lean: none of the user's plugins or MCP
// servers, whose tool definitions would otherwise be sent (and paid in tokens) with every call.
import { spawn } from 'node:child_process';
import { existsSync, openSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

function leanConfig(effort: 'low' | 'medium' | 'high'): string[] {
  // No hooks, plugins, skill search or AGENTS.md: measured 5.8k → 4.9k tokens of fixed cost per call.
  const args = [
    '-c',
    `model_reasoning_effort="${effort}"`,
    '--disable',
    'hooks',
    '--disable',
    'plugins',
    '--disable',
    'skill_search',
    '-c',
    'project_doc_max_bytes=0',
  ];
  const cfg = join(homedir(), '.codex/config.toml');
  if (!existsSync(cfg)) return args;
  for (const line of readFileSync(cfg, 'utf8').split('\n')) {
    const plugin = line.match(/^\[plugins\."([^"]+)"\]$/)?.[1];
    if (plugin) args.push('-c', `plugins."${plugin}".enabled=false`);
    const mcp = line.match(/^\[mcp_servers\.([\w-]+)\]$/)?.[1];
    if (mcp) args.push('-c', `mcp_servers.${mcp}.enabled=false`);
  }
  return args;
}

// generated: images the built-in image tool saved for this session (~/.codex/generated_images/<session id>/), so a
// drawing is not lost when the model copies it to the wrong place (seen with gpt-6-luna).
export type CodexRun = { ok: boolean; tokens: number | null; log: string; generated: string[] };

// One session in `dir`. The log (with "tokens used") stays in dir/codex.log.
export function runCodex(opts: {
  dir: string;
  prompt: string;
  images: string[];
  timeoutMin: number;
  sandbox: 'read-only' | 'workspace-write';
  effort?: 'low' | 'medium' | 'high';
  model?: string; // e.g. gpt-6-luna; the user's default when omitted
  outputSchema?: string; // JSON Schema file for the final message
  lastMessage?: string; // file the final message is written to
}): Promise<CodexRun> {
  const args = ['exec', '--skip-git-repo-check', '--ephemeral', '-s', opts.sandbox, '-C', opts.dir];
  args.push(...leanConfig(opts.effort ?? 'low'));
  if (opts.model) args.push('-m', opts.model);
  if (opts.outputSchema) args.push('--output-schema', opts.outputSchema);
  if (opts.lastMessage) args.push('-o', opts.lastMessage);
  for (const i of opts.images) args.push('-i', i);
  const logFile = join(opts.dir, 'codex.log');
  return new Promise((resolve) => {
    const log = openSync(logFile, 'w');
    const child = spawn('codex', args, { stdio: ['pipe', log, log] });
    const timer = setTimeout(() => child.kill('SIGTERM'), opts.timeoutMin * 60_000);
    child.on('close', (code) => {
      clearTimeout(timer);
      const text = existsSync(logFile) ? readFileSync(logFile, 'utf8') : '';
      const session = text.match(/session id:\s*([\w-]+)/)?.[1];
      const gen = session ? join(homedir(), '.codex/generated_images', session) : null;
      const generated =
        gen && existsSync(gen)
          ? readdirSync(gen)
              .filter((f) => f.endsWith('.png'))
              .map((f) => join(gen, f))
              .sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs)
          : [];
      resolve({ ok: code === 0, tokens: tokensUsed(text), log: logFile, generated });
    });
    child.stdin?.end(opts.prompt);
  });
}

// "tokens used\n12,345" (or "tokens used: 12345") at the end of a Codex log.
export function tokensUsed(log: string): number | null {
  const m = [...log.matchAll(/tokens used[:\s]*([\d,.]+)/gi)].at(-1);
  return m ? Number((m[1] as string).replace(/[,.]/g, '')) : null;
}
