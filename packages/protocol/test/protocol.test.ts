import { describe, expect, it } from 'vitest';
import { LeaseRequest, PageResult, PROTOCOL_VERSION } from '../src/index.ts';

describe('protocol', () => {
  it('đọc yêu cầu nhận việc; việc chạy ở hub (rules) không giao cho agent', () => {
    const agent = { version: '0.1.0', protocol: PROTOCOL_VERSION, kinds: ['pdp', 'render'], network: 'warp' };
    expect(LeaseRequest.parse({ agent, free: { pdp: 2 } }).free).toEqual({ pdp: 2 });
    expect(LeaseRequest.safeParse({ agent: { ...agent, kinds: ['rules'] }, free: {} }).success).toBe(false);
  });

  it('chữ mô tả dài quá thì cắt bớt chứ không bỏ cả trang; số vẫn kiểm chặt', () => {
    const name = 'Áo Len nam nữ cổ 3 phân '.repeat(10);
    const page = PageResult.parse({
      facts: { title: name, categoryPath: ['Trang phục nam', 'Áo nam', ' ', name], sold: 120 },
      dataHash: 'd',
      imageHash: 'i',
    });
    expect(page.facts.categoryPath).toEqual(['Trang phục nam', 'Áo nam', name.trim().slice(0, 100)]);
    expect(page.facts.title?.length).toBeLessThanOrEqual(500);
    expect(page.profile.outOfScope).toEqual([]);
    expect(PageResult.safeParse({ facts: { sold: -1 }, dataHash: 'd', imageHash: 'i' }).success).toBe(false);
  });
});
