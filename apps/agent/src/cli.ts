import { CLOGO_HOME, connectAgent, homePath, loadToken } from '@clogo-crawler/agent-core';
import type { AgentKind } from '@clogo-crawler/protocol';
import { assembleRunner, BROWSER_KINDS, browserNow, machineChecks } from './assemble.ts';
import { Bridge } from './browser/bridge.ts';
import { codexCaptchaSolver } from './browser/captcha-solver.ts';
import { Pace } from './browser/pace.ts';
import { HUBS, loadConfig } from './config.ts';
import { NetworkGuard } from './network.ts';
import { moveOldPlaces } from './old-places.ts';

const [command, ...rest] = process.argv.slice(2);
const arg = (name: string) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : undefined;
};
const flag = (name: string) => rest.includes(`--${name}`);
const log = (line: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${line}`);
// Before the settings are read: they may still be in an old place.
const moved = moveOldPlaces(CLOGO_HOME);
if (moved.length) log(`đã gom về ${CLOGO_HOME}: ${moved.join(', ')}`);
const config = loadConfig();

// --hub production | staging | local, or an address.
const hubArg = () => {
  const hub = arg('hub') ?? config.hub;
  if (!hub) throw new Error(`cần --hub ${Object.keys(HUBS).join(' | ')} | <url>`);
  return HUBS[hub as keyof typeof HUBS] ?? hub;
};

async function main() {
  if (command === 'connect') {
    // The key from the environment rather than the command line keeps it out of the shell's history.
    const key = arg('key') ?? process.env.CLOGO_HUB_KEY;
    if (!key) throw new Error('cần key của hub: CLOGO_HUB_KEY=<key> pnpm agent connect --hub … (hoặc --key <key>)');
    const hub = hubArg();
    log(`đã kết nối ${hub}: agent ${await connectAgent(hub, arg('name') ?? config.name, key)}`);
    return;
  }
  if (command !== 'run' && command !== 'doctor') {
    console.log('Lệnh: connect | doctor | run (xem đầu file src/cli.ts)');
    process.exit(1);
  }
  let onConnect = () => {};
  const bridge = new Bridge(log, () => onConnect());
  bridge.solveCaptcha = codexCaptchaSolver(config.workDir, log);
  const net = new NetworkGuard(() => config.network, log);
  bridge.plan = () => net.plan();
  bridge.pageGapMs = config.pageGapMs;
  bridge.pace = new Pace(homePath('work', 'pace.json'), config.pagesPerDay);
  await net.check();
  const bridgeUp = await bridge.start().then(
    () => true,
    (err) => log(`không mở được cổng cho extension (${String(err).slice(0, 80)}): không nhận việc trình duyệt`),
  );
  if (command === 'doctor') {
    if (bridgeUp) {
      log('chờ extension báo (tối đa 35 giây)…');
      for (let i = 0; i < 35 && !bridge.connected(); i++) await new Promise((r) => setTimeout(r, 1000));
    }
    for (const c of machineChecks(bridge, net)) log(`${c.ok ? '✓' : '✗'} ${c.kind.padEnd(8)} ${c.why}`);
    bridge.stop();
    return;
  }
  const hub = hubArg();
  const saved = loadToken(hub);
  if (!saved) throw new Error(`máy này chưa kết nối ${hub}: chạy "pnpm agent connect --hub ${hub}" trước`);
  const { runner, slots, usesBrowser } = await assembleRunner({
    hub,
    token: saved.token,
    config,
    bridge,
    net,
    log,
    ...(arg('kinds') ? { wanted: arg('kinds')?.split(',') as AgentKind[] } : {}),
    keepTaskDirs: flag('keep'),
  });
  onConnect = () => runner.poke();
  setInterval(() => void net.check().then(() => net.usable() && runner.poke()), 30_000).unref();
  log(
    `agent ${saved.agentId} → ${hub}; ${Object.entries(slots)
      .map(([k, n]) => `${k}×${n}`)
      .join(' ')}`,
  );
  if (BROWSER_KINDS.some((k) => k in slots && usesBrowser(k)) && !browserNow(bridge, net).ok) {
    log(`việc trình duyệt đang chờ: ${browserNow(bridge, net).why}`);
  }
  // Ctrl-C: take nothing more, let what runs finish. Twice, or SIGTERM (a service manager stopping it): hand what runs
  // back to the hub (ready for another agent at once) and quit.
  let stops = 0;
  const quit = (code: number) => {
    log('thoát: trả việc đang chạy về hub');
    void runner.release(4000).finally(() => process.exit(code));
  };
  process.on('SIGINT', () => {
    if (++stops > 1) return quit(130);
    log('đang dừng: không nhận việc mới, chờ việc đang chạy xong (Ctrl-C lần nữa để thoát ngay)');
    runner.stop();
  });
  process.once('SIGTERM', () => quit(0));
  await runner.run();
  bridge.stop();
}

main().catch((err) => {
  console.error(String(err instanceof Error ? err.message : err));
  process.exit(1);
});
