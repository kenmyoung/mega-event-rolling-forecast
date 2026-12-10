import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.close(); });
const url = (p: string) => `/programs/${ctx.programId}${p}`;

async function lineId(code: string) {
  const director = await ctx.as('director@example.com');
  return (await director('GET', url('/lines'))).json().find((l: any) => l.code === code).id as string;
}

describe('risk register', () => {
  it('prices risks by PERT and feeds open exposure into the forecast', async () => {
    const production = await ctx.as('production@example.com');
    const before = (await production('GET', url('/contingency'))).json();
    const res = await production('POST', url('/risks'), { code: 'R-01', title: 'Late access to venue', probability: 0.5, min: 10000, mostLikely: 20000, max: 60000, lineId: await lineId('L-001') });
    expect(res.statusCode).toBe(201);
    const r = res.json();
    expect(r.pert).toBeCloseTo((10000 + 4 * 20000 + 60000) / 6, 6);
    expect(r.expected).toBeCloseTo(0.5 * r.pert, 6);
    expect(r.lineCode).toBe('L-001');
    const after = (await production('GET', url('/contingency'))).json();
    expect(after.requiredForOpenRisks - before.requiredForOpenRisks).toBeCloseTo(r.expected, 6);
    expect(after.openRisks).toBe(before.openRisks + 1);
    expect(before.riskAdjustedGp - after.riskAdjustedGp).toBeCloseTo(r.expected, 6);

    // Impacts must be ordered; closing a risk takes it out of exposure.
    expect((await production('POST', url('/risks'), { code: 'R-02', title: 'x', probability: 0.1, min: 5, mostLikely: 1, max: 9 })).statusCode).toBe(400);
    expect((await production('PATCH', url(`/risks/${r.id}`), { max: 15000, version: r.version })).statusCode).toBe(400);
    const closed = await production('PATCH', url(`/risks/${r.id}`), { status: 'Closed', version: r.version });
    expect(closed.statusCode).toBe(200);
    expect((await production('GET', url('/contingency'))).json().requiredForOpenRisks).toBeCloseTo(before.requiredForOpenRisks, 6);
    await production('PATCH', url(`/risks/${r.id}`), { status: 'Open', version: closed.json().version });
  });

  it('is hidden from venue roles and read-only for roles without risks.manage', async () => {
    const install = await ctx.as('install@example.com');
    expect((await install('GET', url('/risks'))).statusCode).toBe(403);
    expect((await install('GET', url('/contingency'))).statusCode).toBe(403);
    const steering = await ctx.as('steering@example.com');
    expect((await steering('GET', url('/risks'))).statusCode).toBe(200);
    expect((await steering('POST', url('/risks'), { code: 'R-09', title: 'x', probability: 0.1, min: 1, mostLikely: 2, max: 3 })).statusCode).toBe(403);
  });
});

describe('contingency drawdowns', () => {
  it('approve small drawdowns on entry and hold larger ones for someone else to approve', async () => {
    const director = await ctx.as('director@example.com');
    const finance = await ctx.as('finance@example.com');
    const steering = await ctx.as('steering@example.com');
    const program = (await director('GET', '/programs')).json().find((p: any) => p.id === ctx.programId);
    expect((await director('PATCH', url(''), { drawdownApprovalThreshold: 10000, version: program.version })).statusCode).toBe(200);
    const risk = (await finance('GET', url('/risks'))).json().find((r: any) => r.code === 'R-01');
    const line = await lineId('L-001');
    const base = (await finance('GET', url('/contingency'))).json();

    const small = await finance('POST', url('/drawdowns'), { riskId: risk.id, lineId: line, amount: 4000, date: '2030-05-02' });
    expect(small.statusCode).toBe(201);
    expect(small.json()).toMatchObject({ status: 'Approved', riskCode: 'R-01', lineCode: 'L-001' });

    const big = (await finance('POST', url('/drawdowns'), { riskId: risk.id, lineId: line, amount: 25000, date: '2030-05-03', note: 'Extra crew' })).json();
    expect(big.status).toBe('Pending');
    let c = (await finance('GET', url('/contingency'))).json();
    expect(c.drawn - base.drawn).toBeCloseTo(4000, 6);
    expect(c).toMatchObject({ pendingCount: 1, pendingAmount: 25000, approvalThreshold: 10000 });

    // Finance cannot approve; the requester can never approve their own.
    expect((await finance('POST', url(`/drawdowns/${big.id}/approve`), { version: big.version })).statusCode).toBe(403);
    const own = (await director('POST', url('/drawdowns'), { riskId: risk.id, lineId: line, amount: 15000, date: '2030-05-04' })).json();
    expect((await director('POST', url(`/drawdowns/${own.id}/approve`), { version: own.version })).statusCode).toBe(403);
    expect((await director('GET', url('/drawdowns'))).json().find((d: any) => d.id === own.id).canDecide).toBe(false);
    expect((await steering('GET', url('/drawdowns'))).json().find((d: any) => d.id === own.id).canDecide).toBe(true);
    expect((await steering('POST', url(`/drawdowns/${own.id}/reject`), { version: own.version, note: 'Use the line budget' })).statusCode).toBe(200);

    expect((await director('POST', url(`/drawdowns/${big.id}/approve`), { version: big.version })).statusCode).toBe(200);
    expect((await director('POST', url(`/drawdowns/${big.id}/approve`), { version: big.version + 1 })).statusCode).toBe(409);
    c = (await finance('GET', url('/contingency'))).json();
    expect(c.drawn - base.drawn).toBeCloseTo(29000, 6);
    expect(c.pendingCount).toBe(0);
    expect(c.remaining).toBeCloseTo(c.budget - c.drawn, 6);
    const r = (await finance('GET', url('/risks'))).json().find((x: any) => x.code === 'R-01');
    expect(r.drawn).toBeCloseTo(29000, 6);

    // A risk with contingency drawn cannot be deleted.
    expect((await finance('DELETE', url(`/risks/${r.id}`), { reason: 'Not needed', version: r.version })).statusCode).toBe(409);
    // Area managers keep the register but cannot draw contingency.
    const production = await ctx.as('production@example.com');
    expect((await production('POST', url('/drawdowns'), { riskId: risk.id, lineId: line, amount: 1, date: '2030-05-02' })).statusCode).toBe(403);
  });
});
