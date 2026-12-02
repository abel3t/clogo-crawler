// Whether the machine was set up is kept in its config, so every build of the app on it agrees.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const file = join(mkdtempSync(join(tmpdir(), 'clogo-config-')), 'config.json');
process.env.CLOGO_AGENT_CONFIG = file;
const { loadConfig, saveConfig } = await import('../src/config.ts');

describe('đã thiết lập xong', () => {
  it('máy mới: chưa; lưu từ bước cuối của phần thiết lập', () => {
    expect(loadConfig().setupDone).toBe(false);
    expect(saveConfig({ setupDone: true }).setupDone).toBe(true);
    expect(loadConfig().setupDone).toBe(true);
  });

  it('cấu hình cũ chưa có cờ này: máy đang nhận việc là máy đã thiết lập', () => {
    writeFileSync(file, JSON.stringify({ keepRunning: true }));
    expect(loadConfig().setupDone).toBe(true);
    writeFileSync(file, JSON.stringify({ keepRunning: false }));
    expect(loadConfig().setupDone).toBe(false);
  });
});
