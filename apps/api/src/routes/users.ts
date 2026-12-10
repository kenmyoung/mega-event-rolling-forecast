// People who can be added to programs. A system admin, or anyone who manages
// members in some program, can list and add them. Until Microsoft sign-in is
// connected, a person added here can use the developer sign-in in development.

import { asc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { capabilitiesOf, userCreateSchema, type Role } from '@rolling-forecast/domain';
import { audit } from '../audit.js';
import { requireUser } from '../auth.js';
import type { Db } from '../db/client.js';
import { programMembers, users } from '../db/schema.js';
import { conflict, forbidden } from '../http.js';

export function userRoutes(app: FastifyInstance, db: Db) {
  async function mayManagePeople(req: Parameters<typeof requireUser>[0]) {
    const user = requireUser(req);
    if (user.isSystemAdmin) return user;
    const roles = await db.select({ role: programMembers.role }).from(programMembers).where(eq(programMembers.userId, user.id));
    const ok = roles.some((r) => capabilitiesOf({ userId: user.id, isSystemAdmin: false, roles: [r.role as Role], executivesSeeCosts: false }).includes('members.manage'));
    if (!ok) throw forbidden();
    return user;
  }

  app.get('/users', async (req) => {
    await mayManagePeople(req);
    return db.select({ id: users.id, email: users.email, displayName: users.displayName }).from(users).orderBy(asc(users.displayName));
  });

  app.post('/users', async (req, reply) => {
    const actor = await mayManagePeople(req);
    const body = userCreateSchema.parse(req.body);
    const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, body.email));
    if (existing) throw conflict(`${body.email} is already set up. Pick them from the list.`);
    const row = await db.transaction(async (tx) => {
      const [u] = await tx.insert(users).values(body).returning({ id: users.id, email: users.email, displayName: users.displayName });
      await audit(tx as Db, { programId: null, actorId: actor.id, entity: 'user', entityId: u!.id, action: 'create', after: body });
      return u!;
    });
    reply.status(201);
    return row;
  });
}
