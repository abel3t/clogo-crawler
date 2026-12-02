// The picture kinds are only asked for on a paid plan: what the CLIs store when signing in says which.
import { describe, expect, it } from 'vitest';
import { claudePlan, codexPlan } from '../src/capabilities.ts';

const token = (claims: object) => ['x', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'sig'].join('.');

describe('gói Codex và Claude', () => {
  it('Codex: đọc gói trong token đăng nhập ChatGPT', () => {
    const auth = (plan: string) =>
      JSON.stringify({ tokens: { id_token: token({ 'https://api.openai.com/auth': { chatgpt_plan_type: plan } }) } });
    expect(codexPlan(auth('plus'))).toBe('plus');
    expect(codexPlan(auth('free'))).toBe('free');
    expect(codexPlan(JSON.stringify({ OPENAI_API_KEY: 'k' }))).toBeNull();
    expect(codexPlan('not json')).toBeNull();
  });

  it('Claude: đọc gói cạnh thông tin đăng nhập; đăng nhập bằng API key thì không có gói', () => {
    expect(claudePlan(JSON.stringify({ claudeAiOauth: { subscriptionType: 'max' } }))).toBe('max');
    expect(claudePlan(JSON.stringify({ claudeAiOauth: { subscriptionType: null } }))).toBeNull();
    expect(claudePlan('{}')).toBeNull();
  });
});
