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

/** The code the app gave the risk the first test adds. */
let firstCode = '';

describe('risk register', () => {
  it('prices risks by PERT and feeds open exposure into the forecast', async () => {
    const production = await ctx.as('production@example.com');
    const before = (await production('GET', url('/contingency'))).json();
    // The app gives the code: one that is typed is not taken. The owner starts as whoever adds the risk.
    const res = await production('POST', url('/risks'), { code: 'MINE', title: 'Late access to venue', probability: 0.5, min: 10000, mostLikely: 20000, max: 60000, lineId: await lineId('L-001') });
    expect(res.statusCode).toBe(201);
    const r = res.json();
    expect(r.code).toMatch(/^R-\d{3}$/);
    firstCode = r.code;
    const me = (await production('GET', '/me')).json();
    expect(r).toMatchObject({ ownerId: me.id, owner: me.displayName, ownerLeft: false, status: 'Open' });
    expect(r.pert).toBeCloseTo((10000 + 4 * 20000 + 60000) / 6, 6);
    expect(r.expected).toBeCloseTo(0.5 * r.pert, 6);
    expect(r.lineCode).toBe('L-001');
    const after = (await production('GET', url('/contingency'))).json();
    expect(after.requiredForOpenRisks - before.requiredForOpenRisks).toBeCloseTo(r.expected, 6);
    expect(after.openRisks).toBe(before.openRisks + 1);
    expect(before.riskAdjustedGp - after.riskAdjustedGp).toBeCloseTo(r.expected, 6);

    // Impacts must be ordered; closing a risk takes it out of exposure.
    expect((await production('POST', url('/risks'), { title: 'x', probability: 0.1, min: 5, mostLikely: 1, max: 9 })).statusCode).toBe(400);
    expect((await production('PATCH', url(`/risks/${r.id}`), { max: 15000, version: r.version })).statusCode).toBe(400);
    const closed = await production('PATCH', url(`/risks/${r.id}`), { status: 'Closed', version: r.version });
    expect(closed.statusCode).toBe(200);
    expect((await production('GET', url('/contingency'))).json().requiredForOpenRisks).toBeCloseTo(before.requiredForOpenRisks, 6);
    const reopened = await production('PATCH', url(`/risks/${r.id}`), { status: 'Open', version: closed.json().version });
    await expect(ctx.client.query(`update risks set status = 'Parked' where id = $1`, [r.id])).rejects.toThrow(/risks_status_listed/);

    // The owner is a person on the program's team, or nobody. The code never changes.
    const outsider = (await ctx.client.query<{ id: string }>(`insert into users (email, display_name) values ('outsider@example.com', 'Out Sider') returning id`)).rows[0]!;
    expect((await production('PATCH', url(`/risks/${r.id}`), { ownerId: outsider.id, version: reopened.json().version })).json().error).toBe("The owner must be someone on the program's team.");
    expect((await production('POST', url('/risks'), { title: 'x', probability: 0.1, min: 1, mostLikely: 2, max: 3, ownerId: outsider.id })).statusCode).toBe(400);
    const nobody = await production('PATCH', url(`/risks/${r.id}`), { ownerId: null, code: 'CHANGED', version: reopened.json().version });
    expect(nobody.json()).toMatchObject({ ownerId: null, owner: '', code: firstCode });
    const finance = (await (await ctx.as('finance@example.com'))('GET', '/me')).json();
    expect((await production('PATCH', url(`/risks/${r.id}`), { ownerId: finance.id, version: nobody.json().version })).json()).toMatchObject({ ownerId: finance.id, owner: finance.displayName });
  });

  it('adds several pasted risks at once, each with the next code, or none of them', async () => {
    const production = await ctx.as('production@example.com');
    const me = (await production('GET', '/me')).json();
    const finance = (await (await ctx.as('finance@example.com'))('GET', '/me')).json();
    const count = async () => (await production('GET', url('/risks'))).json().length;
    const had = await count();
    const row = (title: string, more: Record<string, unknown> = {}) => ({ title, probability: 0.2, min: 100, mostLikely: 200, max: 900, ...more });
    for (const [bad, said] of [
      [row('Bad line', { lineCode: 'L-999' }), /Row 2: No forecast line has the code L-999\. Nothing was added\./],
      [row('Bad owner', { owner: 'Nobody Here' }), /Row 2: Nobody Here is not on the program's team/],
      [row('Bad order', { min: 500 }), /Row 2: Impacts must run minimum/],
    ] as const) {
      const res = await production('POST', url('/risks/paste'), { risks: [row('Fine'), bad] });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toMatch(said);
    }
    expect(await count()).toBe(had);
    const res = await production('POST', url('/risks/paste'), { risks: [row('Supplier slips', { lineCode: 'l-002', owner: finance.displayName.toUpperCase() }), row('Weather stops the install')] });
    expect(res.statusCode, res.body).toBe(201);
    const next = Number(firstCode.slice(2)) + 1;
    expect(res.json().added.map((x: any) => x.code)).toEqual([`R-${String(next).padStart(3, '0')}`, `R-${String(next + 1).padStart(3, '0')}`]);
    const added = (await production('GET', url('/risks'))).json().filter((x: any) => res.json().added.some((a: any) => a.id === x.id));
    expect(added.map((x: any) => [x.title, x.lineCode, x.owner, x.status])).toEqual([['Supplier slips', 'L-002', finance.displayName, 'Open'], ['Weather stops the install', null, me.displayName, 'Open']]);
    // A code is never used twice, even after its risk is deleted.
    const last = added[1];
    expect((await production('DELETE', url(`/risks/${last.id}`), { reason: 'Duplicate', version: last.version })).statusCode).toBe(200);
    const after = await production('POST', url('/risks'), row('After a delete'));
    expect(after.json().code).toBe(`R-${String(next + 2).padStart(3, '0')}`);
    expect((await (await ctx.as('steering@example.com'))('POST', url('/risks/paste'), { risks: [row('x')] })).statusCode).toBe(403);
  });

  it('is hidden from venue roles and read-only for roles without risks.manage', async () => {
    const install = await ctx.as('install@example.com');
    expect((await install('GET', url('/risks'))).statusCode).toBe(403);
    expect((await install('GET', url('/contingency'))).statusCode).toBe(403);
    const steering = await ctx.as('steering@example.com');
    expect((await steering('GET', url('/risks'))).statusCode).toBe(200);
    expect((await steering('POST', url('/risks'), { title: 'x', probability: 0.1, min: 1, mostLikely: 2, max: 3 })).statusCode).toBe(403);
  });
});

describe('contingency drawdowns', () => {
  it('approve small drawdowns on entry and hold larger ones for someone else to approve', async () => {
    const director = await ctx.as('director@example.com');
    const finance = await ctx.as('finance@example.com');
    const steering = await ctx.as('steering@example.com');
    const program = (await director('GET', '/programs')).json().find((p: any) => p.id === ctx.programId);
    expect((await director('PATCH', url(''), { drawdownApprovalThreshold: 10000, version: program.version })).statusCode).toBe(200);
    const risk = (await finance('GET', url('/risks'))).json().find((r: any) => r.code === firstCode);
    const line = await lineId('L-001');
    const base = (await finance('GET', url('/contingency'))).json();

    const small = await finance('POST', url('/drawdowns'), { riskId: risk.id, lineId: line, amount: 4000, date: '2030-05-02' });
    expect(small.statusCode).toBe(201);
    // The app numbers each drawdown, so an approval can be referred to by number.
    expect(small.json()).toMatchObject({ number: 'D-001', status: 'Approved', riskCode: firstCode, lineCode: 'L-001' });

    const big = (await finance('POST', url('/drawdowns'), { riskId: risk.id, lineId: line, amount: 25000, date: '2030-05-03', note: 'Extra crew' })).json();
    expect(big).toMatchObject({ number: 'D-002', status: 'Pending' });
    await expect(ctx.client.query(`update contingency_drawdowns set status = 'Parked' where id = $1`, [big.id])).rejects.toThrow(/drawdowns_status_listed/);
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
    const r = (await finance('GET', url('/risks'))).json().find((x: any) => x.code === firstCode);
    expect(r.drawn).toBeCloseTo(29000, 6);

    // A risk with contingency drawn cannot be deleted.
    expect((await finance('DELETE', url(`/risks/${r.id}`), { reason: 'Not needed', version: r.version })).statusCode).toBe(409);
    // Area managers keep the register but cannot draw contingency.
    const production = await ctx.as('production@example.com');
    expect((await production('POST', url('/drawdowns'), { riskId: risk.id, lineId: line, amount: 1, date: '2030-05-02' })).statusCode).toBe(403);
    expect((await finance('GET', url('/drawdowns'))).json().map((d: any) => d.number).sort()).toEqual(['D-001', 'D-002', 'D-003']);
  });

  it('keeps showing an owner who has left the team, marked as having left', async () => {
    const finance = await ctx.as('finance@example.com');
    const production = (await (await ctx.as('production@example.com'))('GET', '/me')).json();
    const mine = (await finance('GET', url('/risks'))).json().find((r: any) => r.ownerId === production.id);
    expect(mine).toMatchObject({ ownerLeft: false });
    // The last test of the file: the person is taken off the team behind the API.
    await ctx.client.query(`delete from program_members where program_id = $1 and user_id = $2`, [ctx.programId, production.id]);
    const after = (await finance('GET', url('/risks'))).json().find((r: any) => r.id === mine.id);
    expect(after).toMatchObject({ ownerId: production.id, owner: production.displayName, ownerLeft: true });
    // Other fields can still be edited while the old owner stays; a new owner must be on the team.
    expect((await finance('PATCH', url(`/risks/${mine.id}`), { title: 'Renamed', ownerId: production.id, version: after.version })).json()).toMatchObject({ title: 'Renamed', ownerLeft: true });
  });
});
