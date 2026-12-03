// What this machine can do, so the agent only asks for those kinds (docs/design.md §9). Checked at start; a plan that
// runs out while running is handled by FailReason quota instead, and the browser kinds while the extension runs.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AgentKind } from '@clogo-crawler/protocol';
import { picturesMissing } from './pictures-install.ts';
import { picturesInstalled } from './pipeline.ts';

export type Capability = { kind: AgentKind; ok: boolean; why: string };

const ran = (cmd: string, args: string[]) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 15_000 });
  return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
};

// The free plans' quota runs out after a handful of drawings, and a task that fails on quota halfway wastes the work
// before it: only a paid plan is asked for these kinds. The plans are read from what each CLI stores when signing in.

// Codex: `chatgpt_plan_type` in the ChatGPT sign-in token Codex keeps (free, plus, pro, team…).
export function codexPlan(authJson: string): string | null {
  try {
    const auth = JSON.parse(authJson) as { tokens?: { id_token?: string } };
    const body = auth.tokens?.id_token?.split('.')[1];
    if (!body) return null;
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Record<string, unknown>;
    const plan = (claims['https://api.openai.com/auth'] as { chatgpt_plan_type?: unknown } | undefined)
      ?.chatgpt_plan_type;
    return typeof plan === 'string' ? plan : null;
  } catch {
    return null;
  }
}

// Claude Code: `subscriptionType` next to its sign-in (pro, max, team…); none when it uses an API key instead.
export function claudePlan(credentialsJson: string): string | null {
  try {
    const plan = (JSON.parse(credentialsJson) as { claudeAiOauth?: { subscriptionType?: unknown } }).claudeAiOauth
      ?.subscriptionType;
    return typeof plan === 'string' ? plan : null;
  } catch {
    return null;
  }
}

const paid = (plan: string | null) => !!plan && plan !== 'free';

// Codex CLI signed in with a paid ChatGPT plan: the drawings.
export function codexReady(): { ok: boolean; why: string } {
  const r = ran('codex', ['login', 'status']);
  if (!r.ok) return { ok: false, why: 'Codex CLI chưa cài hoặc chưa đăng nhập (codex login)' };
  if (!/chatgpt/i.test(r.out)) return { ok: false, why: 'Codex không đăng nhập bằng gói ChatGPT' };
  const file = join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'auth.json');
  const plan = existsSync(file) ? codexPlan(readFileSync(file, 'utf8')) : null;
  return paid(plan)
    ? { ok: true, why: `Codex đăng nhập gói ChatGPT ${plan}` }
    : { ok: false, why: 'Codex cần gói ChatGPT trả phí (Plus trở lên), gói Free không đủ lượt vẽ' };
}

// Claude Code signed in with a paid Claude plan (its credentials in the macOS Keychain, or ~/.claude elsewhere):
// checking a drawing (render) and reading the size chart (tryon). Only the plan is read from them, never kept.
export function claudeReady(): { ok: boolean; why: string } {
  if (!ran('claude', ['--version']).ok) return { ok: false, why: 'Claude Code chưa cài' };
  const file = join(homedir(), '.claude', '.credentials.json');
  const keychain =
    process.platform === 'darwin'
      ? spawnSync('security', ['find-generic-password', '-s', 'Claude Code-credentials', '-w'], {
          encoding: 'utf8',
          timeout: 15_000,
        })
      : null;
  const credentials = keychain?.status === 0 ? keychain.stdout : existsSync(file) ? readFileSync(file, 'utf8') : null;
  if (!credentials) return { ok: false, why: 'Claude Code chưa đăng nhập' };
  const plan = claudePlan(credentials);
  return paid(plan)
    ? { ok: true, why: `Claude Code đăng nhập gói ${plan}` }
    : { ok: false, why: 'Claude Code cần đăng nhập gói Claude trả phí (Pro trở lên)' };
}

// The browser kinds: through the Chrome extension, when it runs (and is signed in to TikTok, if this machine's
// config asks for it), over the network the person chose, while it works.
// `held`: why the extension gets no page though it runs (bridge.held): its profile signed in to TikTok (never crawled
// with an account: it gets banned), or the machine resting (pace.ts).
export function browserState(
  ext: { connected: boolean; held: string | null },
  network: { usable: boolean; why: string },
) {
  if (!network.usable) return { ok: false, why: network.why };
  if (!ext.connected) {
    return { ok: false, why: 'cần extension "Clogo crawler" đang chạy trong Chrome' };
  }
  if (ext.held === 'LOGGED_IN') {
    return { ok: false, why: 'profile Chrome của extension đang đăng nhập TikTok: đăng xuất, hoặc dùng profile riêng' };
  }
  if (ext.held) return { ok: false, why: ext.held };
  return { ok: true, why: 'extension đang chạy' };
}

// `tools`: Codex and Claude as already checked (each takes a second), so the screens can show them too.
export type Tools = { codex: { ok: boolean; why: string }; claude: { ok: boolean; why: string } };
export const checkTools = (): Tools => ({ codex: codexReady(), claude: claudeReady() });

export function capabilities(opts: { browser?: { ok: boolean; why: string }; tools?: Tools }): Capability[] {
  const pictures = picturesInstalled();
  const noPictures = picturesMissing() ?? 'bản cài này chỉ crawl, không có các bước ảnh';
  const { codex, claude } = opts.tools ?? checkTools();
  const mac = process.platform === 'darwin';
  const browser = opts.browser ?? { ok: false, why: 'cần extension "Clogo crawler" đang chạy trong Chrome' };
  const viaBrowser = (kind: AgentKind): Capability => ({ kind, ok: browser.ok, why: browser.why });
  return [
    viaBrowser('search'),
    viaBrowser('pdp'),
    viaBrowser('refresh'),
    // Claude too: the style check, at the end of images, is what keeps a product from being drawn for nothing.
    {
      kind: 'images',
      ok: pictures && mac && claude.ok,
      why: !pictures
        ? noPictures
        : !mac
          ? 'đọc chữ trên ảnh cần Vision của macOS'
          : claude.ok
            ? 'SegFormer + FashionSigLIP + Vision (macOS), chấm gu bằng Claude'
            : claude.why,
    },
    {
      kind: 'render',
      ok: pictures && codex.ok && claude.ok,
      why: !pictures ? noPictures : !codex.ok ? codex.why : claude.why,
    },
    { kind: 'tryon', ok: pictures && claude.ok, why: pictures ? claude.why : noPictures },
  ];
}
