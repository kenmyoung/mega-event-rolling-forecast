// Venues as records with true links: cluster, windows, the rows placed on
// windows, the program-wide venue, retiring, pasting several and the guards
// that keep them in step.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { auditEvents } from '../src/db/schema.js';
import { setup } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.close(); });
const url = (p: string) => `/programs/${ctx.programId}${p}`;
const director = () => ctx.as('director@example.com');

type Venue = { id: string; code: string; name: string; version: number; clusterId: string | null; cluster: string; isShared: boolean; retired: boolean; lines: number; windows: any[] };
const venues = async () => (await (await director())('GET', url('/venues'))).json() as Venue[];
const venue = async (code: string) => (await venues()).find((v) => v.code === code)!;

describe('venue codes, names and kind', () => {
  it('keeps codes and names unique within the program, ignoring capitals and spaces at the ends', async () => {
    const send = await director();
    const code = await send('POST', url('/venues'), { code: ' nar ', name: 'Another Arena' });
    expect(code.statusCode).toBe(409);
    expect(code.json().error).toBe('Another venue already has the code nar.');
    const name = await send('POST', url('/venues'), { code: 'NA2', name: 'north arena' });
    expect(name.statusCode).toBe(409);
    expect(name.json().error).toBe('Another venue is already called north arena.');
    const hst = await venue('HST');
    expect((await send('PATCH', url(`/venues/${hst.id}`), { code: 'Rvp', version: hst.version })).statusCode).toBe(409);
    // A venue can keep its own code and name, and change its code: lines link to it by id.
    const renamed = await send('PATCH', url(`/venues/${hst.id}`), { code: 'HBR', name: 'Harbour Stadium', version: hst.version });
    expect(renamed.statusCode).toBe(200);
    expect((await send('PATCH', url(`/venues/${hst.id}`), { code: 'HST', version: renamed.json().version })).statusCode).toBe(200);
    // The database refuses them too, whatever wrote the row.
    await expect(ctx.client.query(`insert into venues (program_id, code, name) values ($1, 'hst', 'Somewhere New')`, [ctx.programId])).rejects.toThrow(/venues_code_live/);
    await expect(ctx.client.query(`insert into venues (program_id, code, name) values ($1, 'NEW', ' harbour stadium')`, [ctx.programId])).rejects.toThrow(/venues_name_live/);
    await expect(ctx.client.query(`update venues set plan_status = 'approved' where id = $1`, [hst.id])).rejects.toThrow(/venues_plan_status_listed/);
  });

  it('has one program-wide venue, which can be renamed and stays in use', async () => {
    const send = await director();
    const all = await venue('ALL');
    expect(all.isShared).toBe(true);
    const second = await send('POST', url('/venues'), { code: 'PW2', name: 'Second shared', isShared: true });
    expect(second.statusCode).toBe(409);
    expect(second.json().error).toBe('This program already has a program-wide venue (ALL, All venues). A program has one.');
    const rvp = await venue('RVP');
    expect((await send('PATCH', url(`/venues/${rvp.id}`), { isShared: true, version: rvp.version })).statusCode).toBe(409);
    await expect(ctx.client.query(`insert into venues (program_id, code, name, is_shared) values ($1, 'PW3', 'Third shared', true)`, [ctx.programId])).rejects.toThrow(/venues_one_program_wide/);
    const renamed = await send('PATCH', url(`/venues/${all.id}`), { code: 'PROG', name: 'Whole program', version: all.version });
    expect(renamed.statusCode).toBe(200);
    const retire = await send('POST', url(`/venues/${all.id}/retire`), { retired: true, version: renamed.json().version });
    expect(retire.statusCode).toBe(409);
    expect(retire.json().error).toMatch(/stays in use/);
    // An expense line added with no venue goes to it.
    const line = await send('POST', url('/lines'), await ctx.lineBody({ workstream: 'Shared', category: 'Freight', model: 'Expense' }));
    expect(line.statusCode).toBe(201);
    expect((await send('GET', url(`/lines/${line.json().id}`))).json().venueId).toBe(all.id);
  });
});

describe('a venue’s cluster', () => {
  it('is a link to the Clusters list, set on the venue’s page', async () => {
    const send = await director();
    const rvp = await venue('RVP');
    expect(rvp).toMatchObject({ cluster: 'Central', clusterId: await ctx.listId('cluster', 'Central') });
    const coast = await ctx.listId('cluster', 'Coast');
    const saved = await send('PUT', url(`/venues/${rvp.id}/details`), { clusterId: coast, version: rvp.version });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({ cluster: 'Coast', clusterId: coast });
    // A value from another list is not a cluster.
    const phase = await ctx.listId('phase', 'Install');
    const wrong = await send('PUT', url(`/venues/${rvp.id}/details`), { clusterId: phase, version: saved.json().version });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error).toBe('That value is not in the Clusters list');

    // Renaming the cluster shows on the venue at once; the list counts the venue through the link.
    const lists = (await send('GET', url('/reference?list=cluster&usage=1'))).json() as { id: string; value: string; version: number; usedBy: string }[];
    const row = lists.find((r) => r.id === coast)!;
    expect(row.usedBy).toBe('2 venues');
    expect((await send('PATCH', url(`/reference/${coast}`), { value: 'Coastal', version: row.version })).statusCode).toBe(200);
    expect((await venue('RVP')).cluster).toBe('Coastal');
    // A cluster a venue has cannot be deleted; retired, it stays on the venues that have it and is not picked for another.
    const now = ((await send('GET', url('/reference?list=cluster'))).json() as { id: string; version: number }[]).find((r) => r.id === coast)!;
    expect((await send('DELETE', url(`/reference/${coast}`), { reason: 'Not needed', version: now.version })).statusCode).toBe(409);
    const retired = await send('PATCH', url(`/reference/${coast}`), { retired: true, version: now.version });
    expect(retired.statusCode).toBe(200);
    const again = await venue('RVP');
    expect((await send('PUT', url(`/venues/${again.id}/details`), { clusterId: coast, city: 'Riverside', version: again.version })).statusCode).toBe(200);
    const nar = await venue('NAR');
    const pick = await send('PUT', url(`/venues/${nar.id}/details`), { clusterId: coast, version: nar.version });
    expect(pick.statusCode).toBe(400);
    expect(pick.json().error).toMatch(/'Coastal' is retired in the Clusters list/);
  });
});

describe('pasting several venues', () => {
  it('adds every row or none, linking each cluster by name', async () => {
    const send = await director();
    const before = (await venues()).length;
    const bad = await send('POST', url('/venues/paste'), { venues: [{ code: 'P1', name: 'Paste One', cluster: 'north' }, { code: 'p1', name: 'Paste Two' }] });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe('Row 2: The code p1 is already taken. Nothing was added.');
    const unknown = await send('POST', url('/venues/paste'), { venues: [{ code: 'P1', name: 'Paste One', cluster: 'Nowhere' }] });
    expect(unknown.json().error).toBe('Row 1: "Nowhere" is not in the Clusters list. Nothing was added.');
    expect((await venues()).length).toBe(before);
    const ok = await send('POST', url('/venues/paste'), { venues: [{ code: 'P1', name: 'Paste One', cluster: 'north' }, { code: 'P2', name: 'Paste Two' }] });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().added.map((v: Venue) => [v.code, v.name, v.cluster])).toEqual([['P1', 'Paste One', 'North'], ['P2', 'Paste Two', '']]);
    // Owner and windows are left for the venue's own page.
    expect(ok.json().added.every((v: any) => v.ownerId === null && v.windows.length === 0)).toBe(true);
    expect((await (await ctx.as('finance@example.com'))('POST', url('/venues/paste'), { venues: [{ code: 'P3', name: 'Paste Three' }] })).statusCode).toBe(403);
  });
});

describe('retiring a venue', () => {
  it('keeps its lines in the forecast, takes no new lines, and comes back when restored', async () => {
    const send = await director();
    const rvp = await venue('RVP');
    expect(rvp.lines).toBe(1);
    // A venue with lines is not removed.
    const del = await send('DELETE', url(`/venues/${rvp.id}`), { reason: 'Closed', version: rvp.version });
    expect(del.statusCode).toBe(409);
    expect(del.json().error).toMatch(/1 forecast line, so it stays\. Retire it instead/);
    const total = async () => ((await send('GET', url('/lines'))).json() as { venueId: string; revenueEac: number }[]).filter((l) => l.venueId === rvp.id).reduce((s, l) => s + l.revenueEac, 0);
    const was = await total();
    const retired = await send('POST', url(`/venues/${rvp.id}/retire`), { retired: true, version: rvp.version });
    expect(retired.statusCode).toBe(200);
    expect(retired.json().retired).toBe(true);
    expect(await total()).toBe(was);
    expect(was).toBeGreaterThan(0);
    const body = await ctx.lineBody({ venueId: rvp.id, workstream: 'Signage', category: 'Production' });
    const fresh = await send('POST', url('/lines'), body);
    expect(fresh.statusCode).toBe(400);
    expect(fresh.json().error).toBe('Riverside Park is a retired venue. Restore it on Program setup to put a line there.');
    // Its own line can still be saved.
    const line = ((await send('GET', url('/lines'))).json() as { id: string; venueId: string; version: number }[]).find((l) => l.venueId === rvp.id)!;
    expect((await send('PATCH', url(`/lines/${line.id}`), { venueId: rvp.id, note: 'Kept', version: line.version })).statusCode).toBe(200);
    // And its plan still opens.
    expect((await send('GET', url(`/venues/${rvp.id}/plan`))).statusCode).toBe(200);
    const restored = await send('POST', url(`/venues/${rvp.id}/retire`), { retired: false, version: retired.json().version });
    expect(restored.json().retired).toBe(false);
    expect((await send('POST', url('/lines'), body)).statusCode).toBe(201);
    expect((await (await ctx.as('cluster@example.com'))('POST', url(`/venues/${rvp.id}/retire`), { retired: true, version: restored.json().version })).statusCode).toBe(403);
  });
});

describe('venue windows and the rows placed on them', () => {
  const windowsOf = async (code: string) => (await venue(code)).windows as { id: string; label: string; phaseId: string | null; phase: string; start: string; end: string; rows: number }[];
  const saveWindows = async (code: string, windows: unknown[]) => {
    const v = await venue(code);
    return (await director())('PUT', url(`/venues/${v.id}/windows`), { windows, version: v.version });
  };
  const laborRows = async (code: string) => {
    const v = await venue(code);
    return ((await (await director())('GET', url(`/venues/${v.id}/plan`))).json().rows as any[]).filter((r) => r.shape === 'labor');
  };

  it('takes several windows of one phase, and windows with no phase that are information only', async () => {
    const install = await ctx.listId('phase', 'Install');
    const derig = await ctx.listId('phase', 'Derig');
    const res = await saveWindows('HST', [
      { label: 'Exclusive use period', phaseId: null, start: '2030-05-01', end: '2030-07-20' },
      { label: 'Install base theme', phaseId: install, start: '2030-05-03', end: '2030-05-10' },
      { label: 'Install court one', phaseId: install, start: '2030-05-11', end: '2030-05-14' },
      { label: 'Remove court one', phaseId: derig, start: '2030-06-01', end: '2030-06-02' },
      { label: 'Install court two', phaseId: install, start: '2030-06-03', end: '2030-06-05' },
      { label: 'Derig all', phaseId: derig, start: '2030-07-01', end: '2030-07-10' },
    ]);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().windows.map((w: any) => [w.label, w.phase, w.rows])).toEqual([
      ['Exclusive use period', '', 0], ['Install base theme', 'Install', 0], ['Install court one', 'Install', 0],
      ['Remove court one', 'Derig', 0], ['Install court two', 'Install', 0], ['Derig all', 'Derig', 0],
    ]);
    // A phase must be one of the program's phases.
    const wrong = await saveWindows('HST', [{ label: 'Odd', phaseId: await ctx.listId('cluster', 'North'), start: '2030-05-01', end: '2030-05-02' }]);
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error).toBe('That value is not in the Phases list');
    // The list counts windows through the link, whatever each is called.
    const phases = (await (await director())('GET', url('/reference?list=phase&usage=1'))).json() as { value: string; usedBy: string }[];
    expect(phases.find((p) => p.value === 'Install')!.usedBy).toBe('4 venue windows');
    // Two live windows at one venue cannot share a name, whatever wrote the row.
    const hst = await venue('HST');
    await expect(
      ctx.client.query(`insert into venue_windows (program_id, venue_id, label, starts_on, ends_on) values ($1, $2, ' derig ALL', '2030-08-01', '2030-08-02')`, [ctx.programId, hst.id]),
    ).rejects.toThrow(/venue_windows_label_live/);
  });

  it('places a labor row on a window, which gives it its phase and its first day', async () => {
    const send = await director();
    const hst = await venue('HST');
    const line = (await send('POST', url('/lines'), { ...(await ctx.lineBody({ venueId: hst.id, workstream: 'Look', category: 'Installation' })), description: 'HST labor' })).json();
    const windows = await windowsOf('HST');
    const byName = (label: string) => windows.find((w) => w.label === label)!;
    const row = { ...(await ctx.pick('LAB-INST')), crew: 4, days: 2 };
    const [install, derig] = [await ctx.listId('phase', 'Install'), await ctx.listId('phase', 'Derig')];

    // No window: the row holds a phase from the list and its days are not set.
    const loose = await send('POST', url(`/lines/${line.id}/rows`), { ...row, phaseId: install });
    expect(loose.statusCode, loose.body).toBe(201);
    expect(loose.json()).toMatchObject({ phase: 'Install', phaseId: install, windowId: null });
    // On a window: the row shows the window's phase and holds none of its own, whatever was sent.
    const placed = await send('POST', url(`/lines/${line.id}/rows`), { ...row, phaseId: derig, windowId: byName('Install court two').id });
    expect(placed.json()).toMatchObject({ phase: 'Install', phaseId: null, windowId: byName('Install court two').id });
    let rows = await laborRows('HST');
    expect(rows.find((r) => r.id === loose.json().id)).toMatchObject({ byDay: null, spreadAssumed: false });
    expect(rows.find((r) => r.id === placed.json().id)).toMatchObject({ byDay: { '2030-06-03': 4, '2030-06-04': 4 }, spreadAssumed: true });

    // A window with no phase holds no rows, and neither does another venue's window.
    const info = await send('POST', url(`/lines/${line.id}/rows`), { ...row, windowId: byName('Exclusive use period').id });
    expect(info.statusCode).toBe(400);
    expect(info.json().error).toBe('The Exclusive use period window has no phase, so it is information only. Pick a window that has a phase.');
    const elsewhere = (await windowsOf('NAR')).find((w) => w.label === 'Install')!;
    expect((await send('POST', url(`/lines/${line.id}/rows`), { ...row, windowId: elsewhere.id })).statusCode).toBe(400);

    // Moving the row to another window moves its days and its phase; taking it off leaves it with that window's phase as its own.
    const moved = await send('PATCH', url(`/lines/${line.id}/rows/${placed.json().id}`), { windowId: byName('Remove court one').id, version: placed.json().version });
    expect(moved.json()).toMatchObject({ phase: 'Derig', windowId: byName('Remove court one').id });
    rows = await laborRows('HST');
    expect(rows.find((r) => r.id === placed.json().id).byDay).toEqual({ '2030-06-01': 4, '2030-06-02': 4 });
    const off = await send('PATCH', url(`/lines/${line.id}/rows/${placed.json().id}`), { windowId: null, version: moved.json().version });
    expect(off.json()).toMatchObject({ phase: 'Derig', phaseId: derig, windowId: null });
    const back = await send('PATCH', url(`/lines/${line.id}/rows/${placed.json().id}`), { windowId: byName('Install court two').id, phaseId: derig, version: off.json().version });
    expect(back.json()).toMatchObject({ phase: 'Install', phaseId: null, windowId: byName('Install court two').id });
    expect((await windowsOf('HST')).find((w) => w.label === 'Install court two')!.rows).toBe(1);
    // Only a labor row is placed on a window.
    await expect(
      ctx.client.query(`insert into quantity_rows (program_id, line_id, legacy_code, tier, quantity, window_id) values ($1, $2, 'PRN-001', 'Estimate', 1, $3)`, [ctx.programId, line.id, byName('Install court two').id]),
    ).rejects.toThrow(/quantity_rows_labor_window/);
  });

  it('holds a window and its phase while rows are placed on it, and the line at its venue', async () => {
    const send = await director();
    const windows = await windowsOf('HST');
    const used = windows.find((w) => w.label === 'Install court two')!;
    const removed = await saveWindows('HST', windows.filter((w) => w !== used));
    expect(removed.statusCode).toBe(409);
    expect(removed.json().error).toBe('1 labor row is on the Install court two window. Move it to another window before removing this one.');
    const derig = await ctx.listId('phase', 'Derig');
    for (const phaseId of [derig, null]) {
      const changed = await saveWindows('HST', windows.map((w) => (w === used ? { ...w, phaseId } : w)));
      expect(changed.statusCode).toBe(409);
      expect(changed.json().error).toBe('1 labor row is on the Install court two window, so its phase stays as it is. Move it to another window first.');
    }
    // Its name and dates can change, windows with no rows can go, and two windows can trade names in one save.
    const a = windows.find((w) => w.label === 'Install base theme')!;
    const b = windows.find((w) => w.label === 'Install court one')!;
    const ok = await saveWindows('HST', [
      { ...used, label: 'Install court 2', end: '2030-06-06' },
      { ...a, label: b.label },
      { ...b, label: a.label },
      ...windows.filter((w) => ![used, a, b].includes(w) && w.label !== 'Derig all'),
    ]);
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().windows.map((w: any) => w.label)).toEqual(['Install court 2', 'Install court one', 'Install base theme', 'Exclusive use period', 'Remove court one']);
    expect(ok.json().windows.slice(0, 3).map((w: any) => w.id)).toEqual([used.id, a.id, b.id]);
    // Someone else's removal is noticed.
    const gone = await saveWindows('HST', [{ id: '00000000-0000-4000-8000-000000000000', label: 'Ghost', phaseId: null, start: '2030-05-01', end: '2030-05-02' }]);
    expect(gone.statusCode).toBe(409);
    expect(gone.json().error).toMatch(/Ghost window was removed by someone else/);

    // The line stays at its venue while one of its rows is on a window there.
    const line = ((await send('GET', url('/lines'))).json() as { id: string; description: string; version: number }[]).find((l) => l.description === 'HST labor')!;
    const rvp = await venue('RVP');
    const move = await send('PATCH', url(`/lines/${line.id}`), { venueId: rvp.id, version: line.version });
    expect(move.statusCode).toBe(400);
    expect(move.json().error).toBe('1 labor row on this line is placed on a window at its venue. Take it off the window before moving the line.');
  });

  it('says how many rows a window change would reprice, and refuses it on a signed-off plan', async () => {
    const send = await director();
    const hst = await venue('HST');
    // 2030-06-03 is a Monday. With a Sunday day type, starting the window a day earlier puts one of the row's two days on a Sunday.
    const settings = (await send('GET', url('/day-rates'))).json();
    const cal = await send('PUT', url('/day-rates'), { dayRates: { dayTypes: [{ name: 'Sunday', weekdays: [0], holidays: false }], holidays: [], shifts: settings.dayRates.shifts }, version: settings.version });
    expect(cal.statusCode, cal.body).toBe(200);
    const windows = await windowsOf('HST');
    const used = windows.find((w) => w.label === 'Install court 2')!;
    const earlier = windows.map((w) => (w === used ? { ...w, start: '2030-06-02' } : w));
    const later = windows.map((w) => (w === used ? { ...w, start: '2030-06-04' } : w));
    const preview = (list: unknown[]) => send('POST', url(`/venues/${hst.id}/windows/preview`), { windows: list });
    expect((await preview(earlier)).json()).toEqual({ rows: 1, signedOff: 0 });
    // Monday to Tuesday stays on ordinary days, and so does a change to the end or the name.
    expect((await preview(later)).json()).toEqual({ rows: 0, signedOff: 0 });
    expect((await preview(windows.map((w) => (w === used ? { ...w, end: '2030-06-30', label: 'Court two' } : w)))).json()).toEqual({ rows: 0, signedOff: 0 });
    expect((await (await ctx.as('install@example.com'))('POST', url(`/venues/${hst.id}/windows/preview`), { windows })).statusCode).toBe(404);

    // Signed off: the client agreed the charge, so the change waits until the plan is reopened.
    // The plan goes to the client once every line that has quantities is marked ready.
    let v = hst.version;
    const held = await send('POST', url(`/venues/${hst.id}/plan/submit`), { version: v });
    expect(held.statusCode).toBe(409);
    expect(held.json().error).toMatch(/quantities but .* not marked ready/);
    for (const l of ((await send('GET', url(`/venues/${hst.id}/plan`))).json().lines as { id: string; version: number; notReady: boolean }[]).filter((l) => l.notReady)) {
      expect((await send('POST', url(`/lines/${l.id}/steps/ready`), { version: l.version })).statusCode).toBe(200);
    }
    v = (await send('POST', url(`/venues/${hst.id}/plan/submit`), { version: v })).json().version;
    v = (await send('POST', url(`/venues/${hst.id}/plan/sign-off`), { version: v })).json().version;
    expect((await preview(earlier)).json()).toEqual({ rows: 1, signedOff: 1 });
    const refused = await send('PUT', url(`/venues/${hst.id}/windows`), { windows: earlier, version: v });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toBe("This would reprice 1 labor row on this venue's plan, which the client has signed off. Reopen the plan first, or leave the start of that row's window as it is.");
    expect((await windowsOf('HST')).find((w) => w.id === used.id)!.start).toBe('2030-06-03');
    // A change that reprices nothing still saves on a signed-off plan.
    const fine = await send('PUT', url(`/venues/${hst.id}/windows`), { windows: later, version: v });
    expect(fine.statusCode, fine.body).toBe(200);
    v = (await send('POST', url(`/venues/${hst.id}/plan/reopen`), { version: fine.json().version })).json().version;
    const saved = await send('PUT', url(`/venues/${hst.id}/windows`), { windows: earlier, version: v });
    expect(saved.statusCode).toBe(200);
    const events = await ctx.db.select().from(auditEvents).where(and(eq(auditEvents.entity, 'venue_window'), eq(auditEvents.entityId, used.id)));
    expect(events.filter((e) => e.action === 'update').length).toBeGreaterThanOrEqual(3);
  });
});

describe('the people named on a venue', () => {
  it('stay on the program team while a venue names them', async () => {
    const admin = await ctx.as('admin@example.com');
    const roleId = await ctx.roleId('Venue Owner');
    const owner = ctx.userId('cluster@example.com');
    const res = await admin('DELETE', url(`/members/${owner}/${roleId}`));
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('This person is the Venue Owner or Install Manager of 2 venues: HST Harbour Stadium, NAR North Arena. Name someone else there first, then take them off the team.');
    // With another role they are still on the team, so one of the two can go.
    const exec = await ctx.roleId('Executive viewer');
    expect((await admin('POST', url('/members'), { userId: owner, roleId: exec })).statusCode).toBe(201);
    expect((await admin('DELETE', url(`/members/${owner}/${roleId}`))).statusCode).toBe(200);
    expect((await admin('DELETE', url(`/members/${owner}/${exec}`))).statusCode).toBe(409);
    // Once no venue names them, they can leave.
    for (const code of ['HST', 'NAR']) {
      const v = await venue(code);
      expect((await admin('PATCH', url(`/venues/${v.id}`), { ownerId: null, version: v.version })).statusCode).toBe(200);
    }
    expect((await admin('DELETE', url(`/members/${owner}/${exec}`))).statusCode).toBe(200);
  });
});
