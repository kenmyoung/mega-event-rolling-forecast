// Roles & Rights: roles are the program's own data, rights are a fixed system
// list, and nothing in the application depends on what a role is called.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RIGHTS } from '@rolling-forecast/domain';
import { setup } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.close(); });

const url = (path = '') => `/programs/${ctx.programId}${path}`;
type Send = Awaited<ReturnType<typeof ctx.as>>;
let n = 0;

/** Adds a person, gives them the roles, and returns a request helper signed in as them. */
async function person(roleIds: string[]): Promise<{ id: string; send: Send }> {
  const admin = await ctx.as('admin@example.com');
  const email = `person-${++n}@example.com`;
  const created = (await admin('POST', '/users', { email, displayName: `Person ${n}` })).json();
  for (const roleId of roleIds) expect((await admin('POST', url('/members'), { userId: created.id, roleId })).statusCode).toBe(201);
  const login = await ctx.app.inject({ method: 'POST', url: '/auth/dev-login', payload: { userId: created.id } });
  const rf_session = login.cookies.find((c) => c.name === 'rf_session')!.value;
  return { id: created.id, send: (method, u, payload) => ctx.app.inject({ method, url: u, payload: payload as any, cookies: { rf_session } }) };
}

async function makeRole(body: { name: string; venueAccess?: 'all' | 'assigned'; rights: string[] }) {
  const admin = await ctx.as('admin@example.com');
  const res = await admin('POST', url('/roles'), body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: string; name: string; version: number; rights: string[]; venueAccess: string; members: number };
}
const roles = async (send: Send) => (await send('GET', url('/roles'))).json() as { canManage: boolean; roles: { id: string; name: string; version: number; rights: string[]; venueAccess: string; members: number }[] };

describe('roles', () => {
  it('are listed for every member, with their rights and how many people hold them', async () => {
    const install = await ctx.as('install@example.com');
    const list = await roles(install);
    expect(list.canManage).toBe(false);
    expect(list.roles.map((r) => r.name)).toEqual(['Steering Committee', 'Program Director', 'Finance / Commercial lead', 'Production / Install / Logistics manager', 'Venue Owner', 'Install Manager', 'Executive viewer', 'HR']);
    expect(list.roles.find((r) => r.name === 'Install Manager')).toMatchObject({ venueAccess: 'assigned', members: 1, rights: ['program.read', 'forecast.view', 'quantities.edit', 'plan.submit', 'plan.approve'] });
    expect((await roles(await ctx.as('director@example.com'))).canManage).toBe(true);
  });

  it('can only be added, changed or deleted with the right to manage roles and rights', async () => {
    const finance = await ctx.as('finance@example.com');
    const role = await makeRole({ name: 'Guarded', rights: ['program.read'] });
    expect((await finance('POST', url('/roles'), { name: 'Nope', rights: ['program.read'] })).statusCode).toBe(403);
    expect((await finance('PATCH', url(`/roles/${role.id}`), { name: 'Nope', version: role.version })).statusCode).toBe(403);
    expect((await finance('DELETE', url(`/roles/${role.id}`), { version: role.version })).statusCode).toBe(403);
  });

  it('take any name the program likes, once, and only rights from the system list', async () => {
    const director = await ctx.as('director@example.com');
    const created = await director('POST', url('/roles'), { name: 'Site Lead', venueAccess: 'assigned', rights: ['quantities.edit', 'program.read', 'quantities.edit'] });
    expect(created.statusCode).toBe(201);
    // Rights come back once each, in the system list's order.
    expect(created.json()).toMatchObject({ name: 'Site Lead', venueAccess: 'assigned', rights: ['program.read', 'quantities.edit'], members: 0 });
    expect((await director('POST', url('/roles'), { name: 'site lead', rights: [] })).statusCode).toBe(409);
    expect((await director('POST', url('/roles'), { name: 'Made up', rights: ['program.read', 'launch.rockets'] })).statusCode).toBe(400);
    expect((await director('POST', url('/roles'), { name: 'Bad access', venueAccess: 'some', rights: [] })).statusCode).toBe(400);
    expect((await director('POST', url('/roles'), { name: '  ', rights: [] })).statusCode).toBe(400);
    // The database refuses an unlisted right too.
    await expect(ctx.client.query(`insert into role_rights (role_id, right_key) values ($1, 'launch.rockets')`, [created.json().id])).rejects.toThrow(/role_rights_right_listed/);
  });

  it('can be renamed, with a stale copy refused, and the change is recorded', async () => {
    const director = await ctx.as('director@example.com');
    const role = await makeRole({ name: 'Before', rights: ['program.read'] });
    const renamed = await director('PATCH', url(`/roles/${role.id}`), { name: 'After', version: role.version });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json()).toMatchObject({ name: 'After', rights: ['program.read'], version: role.version + 1 });
    expect((await director('PATCH', url(`/roles/${role.id}`), { name: 'Stale', version: role.version })).statusCode).toBe(409);
    expect((await director('PATCH', url(`/roles/${role.id}`), { name: 'HR', version: role.version + 1 })).statusCode).toBe(409);
    const audit = await ctx.client.query<{ action: string; before: any; after: any }>(`select action, before, after from audit_events where entity = 'role' and entity_id = $1 order by id`, [role.id]);
    expect(audit.rows.map((r) => r.action)).toEqual(['create', 'update']);
    expect(audit.rows[1]).toMatchObject({ before: { name: 'Before' }, after: { name: 'After', rights: ['program.read'] } });
  });

  it('cannot be deleted while someone holds them', async () => {
    const director = await ctx.as('director@example.com');
    const role = await makeRole({ name: 'Short lived', rights: ['program.read'] });
    const p = await person([role.id]);
    const blocked = await director('DELETE', url(`/roles/${role.id}`), { version: role.version });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error).toMatch(/1 person holds the Short lived role/);
    expect((await director('DELETE', url(`/members/${p.id}/${role.id}`))).statusCode).toBe(200);
    expect((await director('DELETE', url(`/roles/${role.id}`), { version: role.version })).statusCode).toBe(200);
    expect((await roles(director)).roles.map((r) => r.name)).not.toContain('Short lived');
    // The name is free again.
    expect((await director('POST', url('/roles'), { name: 'Short lived', rights: [] })).statusCode).toBe(201);
  });
});

describe('rights', () => {
  it('take effect as soon as a role is changed, and the change is recorded', async () => {
    const director = await ctx.as('director@example.com');
    const role = await makeRole({ name: 'Risk reader', rights: ['program.read', 'forecast.view', 'costs.view'] });
    const p = await person([role.id]);
    const risk = { code: 'R-RGT', title: 'Late access', probability: 0.2, min: 1, mostLikely: 2, max: 3 };
    expect((await p.send('POST', url('/risks'), risk)).statusCode).toBe(403);
    const given = await director('PATCH', url(`/roles/${role.id}`), { rights: [...role.rights, 'risks.manage'], version: role.version });
    expect(given.statusCode).toBe(200);
    expect((await p.send('GET', url(''))).json().access.capabilities).toContain('risks.manage');
    expect((await p.send('POST', url('/risks'), risk)).statusCode).toBe(201);
    const taken = await director('PATCH', url(`/roles/${role.id}`), { rights: role.rights, version: given.json().version });
    expect(taken.statusCode).toBe(200);
    expect((await p.send('POST', url('/risks'), { ...risk, code: 'R-RGT-2' })).statusCode).toBe(403);
    const audit = await ctx.client.query<{ before: any; after: any }>(`select before, after from audit_events where entity = 'role' and entity_id = $1 and action = 'update' order by id`, [role.id]);
    expect(audit.rows[0]!.after.rights).toContain('risks.manage');
    expect(audit.rows[1]!.before.rights).toContain('risks.manage');
    expect(audit.rows[1]!.after.rights).not.toContain('risks.manage');
  });

  it('add up when a person holds several roles, and venue access is the widest of them', async () => {
    const a = await makeRole({ name: 'Counts quantities', venueAccess: 'assigned', rights: ['program.read', 'forecast.view', 'quantities.edit'] });
    const b = await makeRole({ name: 'Sees everything', venueAccess: 'all', rights: ['program.read', 'forecast.view', 'costs.view'] });
    const narrow = await person([a.id]);
    const wide = await person([a.id, b.id]);
    expect((await narrow.send('GET', url(''))).json().access).toMatchObject({ capabilities: ['program.read', 'forecast.view', 'quantities.edit'], venueScoped: true });
    expect((await wide.send('GET', url(''))).json().access).toMatchObject({ capabilities: ['program.read', 'forecast.view', 'costs.view', 'quantities.edit'], venueScoped: false });
    // Assigned to no venue, the narrow person sees none; the wide one sees them all.
    expect((await narrow.send('GET', url('/venues'))).json()).toEqual([]);
    expect((await wide.send('GET', url('/venues'))).json().length).toBeGreaterThan(1);
  });

  it('do not depend on what a role is called', async () => {
    const admin = await ctx.as('admin@example.com');
    const before = await roles(admin);
    const owner = before.roles.find((r) => r.name === 'Venue Owner')!;
    const lead = before.roles.find((r) => r.name === 'Program Director')!;
    expect((await admin('PATCH', url(`/roles/${owner.id}`), { name: 'Zone Captain', version: owner.version })).statusCode).toBe(200);
    expect((await admin('PATCH', url(`/roles/${lead.id}`), { name: 'Head of Delivery', version: lead.version })).statusCode).toBe(200);
    const cluster = await ctx.as('cluster@example.com');
    const access = (await cluster('GET', url(''))).json().access;
    expect(access).toMatchObject({ roles: [{ id: owner.id, name: 'Zone Captain' }], venueScoped: true });
    expect(access.capabilities).toEqual(owner.rights);
    const director = await ctx.as('director@example.com');
    expect((await director('GET', url(''))).json().access.capabilities).toEqual([...RIGHTS]);
    expect((await director('POST', url('/roles'), { name: 'Still in charge', rights: [] })).statusCode).toBe(201);
    // Put the names back for the tests that follow.
    const now = await roles(admin);
    await admin('PATCH', url(`/roles/${owner.id}`), { name: 'Venue Owner', version: now.roles.find((r) => r.id === owner.id)!.version });
    await admin('PATCH', url(`/roles/${lead.id}`), { name: 'Program Director', version: now.roles.find((r) => r.id === lead.id)!.version });
  });

  it('keep the forecast from a role without the right to see it, whatever its venue access', async () => {
    const role = await makeRole({ name: 'Payroll', venueAccess: 'all', rights: ['program.read', 'pay.view', 'team.people.view'] });
    const p = await person([role.id]);
    expect((await p.send('GET', url(''))).json().access.venueScoped).toBe(true);
    expect((await p.send('GET', url('/lines'))).json()).toEqual([]);
    expect((await p.send('GET', url('/venues'))).json()).toEqual([]);
  });

  it('separate submitting a venue plan to the client from recording the client’s approval', async () => {
    const admin = await ctx.as('admin@example.com');
    const submitter = await person([(await makeRole({ name: 'Plan submitter', rights: ['program.read', 'forecast.view', 'quantities.edit', 'plan.submit'] })).id]);
    const approver = await person([(await makeRole({ name: 'Approval recorder', rights: ['program.read', 'forecast.view', 'plan.approve'] })).id]);
    const editor = await person([(await makeRole({ name: 'Quantity editor', rights: ['program.read', 'forecast.view', 'quantities.edit'] })).id]);
    const venue = (await admin('GET', url('/venues'))).json().find((v: any) => v.code === 'HST');
    const plan = async (send: Send) => (await send('GET', url(`/venues/${venue.id}/plan`))).json();
    let p = await plan(editor.send);
    expect(p.canChangeStatus).toBe(false);
    expect((await editor.send('POST', url(`/venues/${venue.id}/plan/submit`), { version: p.venue.version })).statusCode).toBe(403);
    expect((await approver.send('POST', url(`/venues/${venue.id}/plan/submit`), { version: p.venue.version })).statusCode).toBe(403);
    expect((await plan(submitter.send)).canChangeStatus).toBe(true);
    const submitted = await submitter.send('POST', url(`/venues/${venue.id}/plan/submit`), { version: p.venue.version });
    expect(submitted.json()).toMatchObject({ planStatus: 'submitted', tier: 'Submitted' });
    p = await plan(submitter.send);
    expect(p.canChangeStatus).toBe(false);
    expect((await submitter.send('POST', url(`/venues/${venue.id}/plan/sign-off`), { version: p.venue.version })).statusCode).toBe(403);
    expect((await plan(approver.send)).canChangeStatus).toBe(true);
    const signed = await approver.send('POST', url(`/venues/${venue.id}/plan/sign-off`), { version: p.venue.version });
    expect(signed.json()).toMatchObject({ planStatus: 'signed_off', tier: 'Approved' });
    // Reopening starts a new version to submit, so it goes with submitting.
    p = await plan(approver.send);
    expect((await approver.send('POST', url(`/venues/${venue.id}/plan/reopen`), { version: p.venue.version })).statusCode).toBe(403);
    expect((await submitter.send('POST', url(`/venues/${venue.id}/plan/reopen`), { version: p.venue.version })).statusCode).toBe(200);
  });

  it('separate maintaining the catalog from working on client rates', async () => {
    const catalog = await person([(await makeRole({ name: 'Catalog keeper', rights: ['program.read', 'forecast.view', 'costs.view', 'catalog.manage'] })).id]);
    const pricing = await person([(await makeRole({ name: 'Client pricing', rights: ['program.read', 'forecast.view', 'client_rates.manage'] })).id]);
    const unitId = await ctx.listId('unit', 'Each');
    const item = await catalog.send('POST', url('/catalog'), { code: 'RGT-001', description: 'Rights test item', unitId });
    expect(item.statusCode).toBe(201);
    expect((await pricing.send('POST', url('/catalog'), { code: 'RGT-002', description: 'Rights test item', unitId })).statusCode).toBe(403);
    const proposal = { items: [{ itemId: item.json().id, rate: 10 }] };
    expect((await catalog.send('POST', url('/client-rates/proposals'), proposal)).statusCode).toBe(403);
    expect((await pricing.send('POST', url('/client-rates/proposals'), proposal)).statusCode).toBe(201);
    expect((await catalog.send('POST', url('/client-rates/adopt'), { itemIds: [item.json().id] })).statusCode).toBe(403);
    expect((await pricing.send('POST', url('/client-rates/adopt'), { itemIds: [item.json().id] })).statusCode).toBe(200);
  });
});

describe('members', () => {
  it('link to a role of their own program, enforced by the database', async () => {
    const admin = await ctx.as('admin@example.com');
    const other = (await admin('POST', '/programs', { code: 'ROLES-2', name: 'Other', currency: 'USD', asOfDate: '2031-01-31', phasingStart: '2031-01', phasingMonths: 6 })).json();
    const foreign = (await admin('GET', `/programs/${other.id}/roles`)).json().roles[0].id;
    await expect(ctx.client.query(`insert into program_members (program_id, user_id, role_id) values ($1, $2, $3)`, [ctx.programId, ctx.userId('exec@example.com'), foreign])).rejects.toThrow(/program_members_role_fk/);
    await expect(ctx.client.query(`insert into program_members (program_id, user_id, role_id) values ($1, $2, gen_random_uuid())`, [ctx.programId, ctx.userId('exec@example.com')])).rejects.toThrow(/program_members_role_fk/);
  });
});

describe('lock-out protection', () => {
  // A fresh program, where the creator is the only member who can manage roles and members.
  async function fresh(code: string) {
    const admin = await ctx.as('admin@example.com');
    const program = (await admin('POST', '/programs', { code, name: code, currency: 'USD', asOfDate: '2031-01-31', phasingStart: '2031-01', phasingMonths: 6 })).json();
    const at = (path = '') => `/programs/${program.id}${path}`;
    const list = (await admin('GET', at('/roles'))).json().roles as { id: string; name: string; version: number; rights: string[] }[];
    const [member] = (await admin('GET', at('/members'))).json() as { userId: string; roleId: string }[];
    return { admin, at, list, member: member!, lead: list.find((r) => r.id === member!.roleId)! };
  }

  it('refuses to remove the last member who can manage roles and members', async () => {
    const { admin, at, list, member } = await fresh('LOCK-1');
    const gone = await admin('DELETE', at(`/members/${member.userId}/${member.roleId}`));
    expect(gone.statusCode).toBe(409);
    expect(gone.json().error).toMatch(/nobody in the program able to manage roles and members/);
    expect((await admin('GET', at('/members'))).json()).toHaveLength(1);
    // Once someone else can do both, the first can go.
    const second = ctx.userId('director@example.com');
    expect((await admin('POST', at('/members'), { userId: second, roleId: member.roleId })).statusCode).toBe(201);
    expect((await admin('DELETE', at(`/members/${member.userId}/${member.roleId}`))).statusCode).toBe(200);
    // Other memberships come and go freely.
    const viewer = list.find((r) => !r.rights.includes('roles.manage'))!;
    expect((await admin('POST', at('/members'), { userId: member.userId, roleId: viewer.id })).statusCode).toBe(201);
    expect((await admin('DELETE', at(`/members/${member.userId}/${viewer.id}`))).statusCode).toBe(200);
  });

  it('refuses to take the managing rights off the last role that gives them to someone', async () => {
    const { admin, at, list, lead } = await fresh('LOCK-2');
    for (const right of ['roles.manage', 'members.manage']) {
      const res = await admin('PATCH', at(`/roles/${lead.id}`), { rights: lead.rights.filter((r) => r !== right), version: lead.version });
      expect(res.statusCode, right).toBe(409);
      expect(res.json().error).toMatch(/nobody in the program able to manage roles and members/);
    }
    // Nothing changed, rights included.
    expect((await admin('GET', at('/roles'))).json().roles.find((r: any) => r.id === lead.id)).toMatchObject({ rights: lead.rights, version: lead.version });
    // Other rights can still be taken off it.
    const trimmed = await admin('PATCH', at(`/roles/${lead.id}`), { rights: lead.rights.filter((r) => r !== 'snapshots.take'), version: lead.version });
    expect(trimmed.statusCode).toBe(200);
    // The two rights may sit on different roles, as long as one person holds both.
    const other = list.find((r) => r.id !== lead.id)!;
    const [me] = (await admin('GET', at('/members'))).json();
    expect((await admin('PATCH', at(`/roles/${other.id}`), { rights: [...other.rights, 'members.manage'], version: other.version })).statusCode).toBe(200);
    expect((await admin('POST', at('/members'), { userId: me.userId, roleId: other.id })).statusCode).toBe(201);
    const split = await admin('PATCH', at(`/roles/${lead.id}`), { rights: trimmed.json().rights.filter((r: string) => r !== 'members.manage'), version: trimmed.json().version });
    expect(split.statusCode).toBe(200);
  });

  it('cannot delete a role that is held, so the last managing role cannot be deleted either', async () => {
    const { admin, at, lead } = await fresh('LOCK-3');
    expect((await admin('DELETE', at(`/roles/${lead.id}`), { version: lead.version })).statusCode).toBe(409);
  });
});
