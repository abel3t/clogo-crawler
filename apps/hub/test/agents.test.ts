import { describe, expect, it } from 'vitest';
import { authenticateAgentUseCase } from '../src/features/agents/usecases/authenticate-agent.ts';
import { connectAgentUseCase } from '../src/features/agents/usecases/connect-agent.ts';
import { listAgentsUseCase } from '../src/features/agents/usecases/list-agents.ts';
import { revokeAgentUseCase } from '../src/features/agents/usecases/revoke-agent.ts';
import { openTestDb } from './db.ts';

const KEY = 'hub-key-hub-key-hub-key-hub-key-1234';
const now = Date.parse('2026-12-01T08:00:00Z');

describe('kết nối agent bằng key của hub', () => {
  it('đúng key: nhận token riêng của máy ngay; token dùng được; thu hồi thì thôi', async () => {
    const { db, close } = await openTestDb();
    const got = await connectAgentUseCase(db, { name: 'MacBook của Abel', key: KEY }, KEY, now);
    expect(got.token).toMatch(/^cca_/);
    expect(got.token).not.toContain(KEY);

    const agent = await authenticateAgentUseCase(db, `Bearer ${got.token}`);
    expect(agent).toMatchObject({ agentId: got.agentId, name: 'MacBook của Abel', isActive: true });
    expect((await listAgentsUseCase(db)).agents).toMatchObject([{ agentId: got.agentId }]);
    // The key itself is not an agent's token.
    await expect(authenticateAgentUseCase(db, `Bearer ${KEY}`)).rejects.toMatchObject({ code: 'AGENT_UNKNOWN' });

    // Two machines, two tokens: revoking one leaves the other.
    const other = await connectAgentUseCase(db, { name: 'PC của Phú', key: KEY }, KEY, now);
    await revokeAgentUseCase(db, { agentId: got.agentId });
    await expect(authenticateAgentUseCase(db, `Bearer ${got.token}`)).rejects.toMatchObject({ code: 'AGENT_UNKNOWN' });
    expect(await authenticateAgentUseCase(db, `Bearer ${other.token}`)).toMatchObject({ name: 'PC của Phú' });
    await close();
  });

  it('sai key, thiếu key, hay hub chưa đặt key: không vào được, không ghi gì', async () => {
    const { db, meter, close } = await openTestDb();
    meter.reset();
    for (const [given, hubKey] of [
      ['wrong', KEY],
      [KEY.slice(0, -1), KEY],
      [KEY, ''],
      [KEY, undefined],
    ] as const) {
      await expect(connectAgentUseCase(db, { name: 'x', key: given }, hubKey, now)).rejects.toMatchObject({
        code: 'KEY_WRONG',
      });
    }
    expect(meter.written).toBe(0);
    expect((await listAgentsUseCase(db)).agents).toEqual([]);
    await expect(authenticateAgentUseCase(db, undefined)).rejects.toMatchObject({ code: 'AGENT_UNKNOWN' });
    await close();
  });
});
