import cookie from '@fastify/cookie';
import { and, desc, eq } from 'drizzle-orm';
import Fastify from 'fastify';
import { can } from '@rolling-forecast/domain';
import { principalFor, registerAuth, requireUser } from './auth.js';
import type { Db } from './db/client.js';
import { auditEvents, programMembers, programs, roles } from './db/schema.js';
import { forbidden, registerErrorHandler } from './http.js';
import { programRoutes } from './routes/programs.js';
import { assumptionRoutes } from './routes/assumptions.js';
import { cockpitRoutes } from './routes/cockpit.js';
import { teamRoutes } from './routes/team.js';
import { assignmentRoutes } from './routes/assignments.js';
import { commitmentRoutes } from './routes/commitments.js';
import { importRoutes } from './routes/imports.js';
import { lineRoutes } from './routes/lines.js';
import { venuePlanRoutes } from './routes/venue-plan.js';
import { snapshotRoutes } from './routes/snapshots.js';
import { riskRoutes } from './routes/risks.js';
import { rateRoutes } from './routes/rates.js';
import { listRoutes } from './routes/lists.js';
import { venueRoutes } from './routes/venues.js';
import { userRoutes } from './routes/users.js';
import { VERSION } from './version.js';

export interface AppOptions {
  db: Db;
  authMode: 'dev' | 'entra';
  sessionSecret: string;
  secureCookies?: boolean;
  logger?: boolean;
  /** Include the cause of unexpected errors in responses (development only). */
  exposeErrors?: boolean;
}

export async function buildApp(opts: AppOptions) {
  const app = Fastify({ logger: opts.logger ?? false });
  await app.register(cookie);
  registerErrorHandler(app, { exposeErrors: opts.exposeErrors ?? false });
  registerAuth(app, { db: opts.db, mode: opts.authMode, secret: opts.sessionSecret, secureCookies: opts.secureCookies ?? false });

  const { db } = opts;

  app.get('/health', async () => ({ ok: true, version: VERSION }));

  app.get('/me', async (req) => {
    const user = requireUser(req);
    const memberships = await db
      .select({ programId: programs.id, programName: programs.name, roleId: roles.id, role: roles.name })
      .from(programMembers)
      .innerJoin(programs, eq(programs.id, programMembers.programId))
      .innerJoin(roles, eq(roles.id, programMembers.roleId))
      .where(eq(programMembers.userId, user.id));
    return { ...user, memberships };
  });

  programRoutes(app, db);
  venueRoutes(app, db);
  listRoutes(app, db);
  userRoutes(app, db);
  rateRoutes(app, db);
  importRoutes(app, db);
  assumptionRoutes(app, db);
  lineRoutes(app, db);
  venuePlanRoutes(app, db);
  snapshotRoutes(app, db);
  riskRoutes(app, db);
  commitmentRoutes(app, db);
  cockpitRoutes(app, db);
  teamRoutes(app, db);
  assignmentRoutes(app, db);

  // Audit trail for a program, newest first. Program managers and admins only.
  app.get('/programs/:programId/audit', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'program.manage')) throw forbidden();
    const { entity, entityId } = req.query as { entity?: string; entityId?: string };
    return db
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.programId, programId), entity ? eq(auditEvents.entity, entity) : undefined, entityId ? eq(auditEvents.entityId, entityId) : undefined))
      .orderBy(desc(auditEvents.id))
      .limit(500);
  });

  return app;
}
