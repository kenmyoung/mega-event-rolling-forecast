// Sessions and sign-in.
//
// AUTH_MODE=dev   developer sign-in: pick any seeded user. Local use only;
//                 refused when NODE_ENV=production.
// AUTH_MODE=entra Microsoft Entra ID (M365) single sign-on. The session format
//                 is the same; only how the user is identified changes.

import { createHmac, timingSafeEqual } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Principal, Role } from '@rolling-forecast/domain';
import type { Db } from './db/client.js';
import { programMembers, programs, users } from './db/schema.js';
import { HttpError, notFound } from './http.js';

export const SESSION_COOKIE = 'rf_session';
const SESSION_HOURS = 12;

export interface SessionUser {
  id: string;
  email: string;
  displayName: string;
  isSystemAdmin: boolean;
}

declare module 'fastify' {
  interface FastifyRequest {
    user: SessionUser | null;
  }
}

function sign(payload: string, secret: string) {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

export function issueToken(userId: string, secret: string, now = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ uid: userId, exp: now + SESSION_HOURS * 3600_000 })).toString('base64url');
  return `${body}.${sign(body, secret)}`;
}

export function verifyToken(token: string, secret: string, now = Date.now()): string | null {
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = Buffer.from(sign(body, secret));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const { uid, exp } = JSON.parse(Buffer.from(body, 'base64url').toString());
    return typeof uid === 'string' && typeof exp === 'number' && exp > now ? uid : null;
  } catch {
    return null;
  }
}

export function registerAuth(app: FastifyInstance, opts: { db: Db; mode: 'dev' | 'entra'; secret: string; secureCookies: boolean }) {
  const { db, secret } = opts;
  app.decorateRequest('user', null);

  app.addHook('onRequest', async (req) => {
    const token = req.cookies[SESSION_COOKIE];
    const uid = token ? verifyToken(token, secret) : null;
    if (!uid) return;
    const [u] = await db.select().from(users).where(eq(users.id, uid));
    if (u) req.user = { id: u.id, email: u.email, displayName: u.displayName, isSystemAdmin: u.isSystemAdmin };
  });

  const setSession = (reply: any, userId: string) =>
    reply.setCookie(SESSION_COOKIE, issueToken(userId, secret), {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: opts.secureCookies,
      maxAge: SESSION_HOURS * 3600,
    });

  app.get('/auth/mode', async () => ({ mode: opts.mode }));

  if (opts.mode === 'dev') {
    // Lists users so the developer sign-in screen can offer them.
    app.get('/auth/dev-users', async () => {
      const rows = await db.select({ id: users.id, email: users.email, displayName: users.displayName, isSystemAdmin: users.isSystemAdmin }).from(users);
      const roles = await db.select({ userId: programMembers.userId, role: programMembers.role, program: programs.name }).from(programMembers).innerJoin(programs, eq(programs.id, programMembers.programId));
      return rows.map((u) => ({ ...u, roles: roles.filter((r) => r.userId === u.id).map(({ role, program }) => ({ role, program })) }));
    });

    app.post('/auth/dev-login', async (req, reply) => {
      const { userId } = z.object({ userId: z.string().uuid() }).parse(req.body);
      const [u] = await db.select().from(users).where(eq(users.id, userId));
      if (!u) throw notFound('No such user');
      setSession(reply, u.id);
      return { id: u.id, email: u.email, displayName: u.displayName };
    });
  } else {
    app.get('/auth/login', async () => {
      throw new HttpError(501, 'Microsoft 365 sign-in is not configured yet. Register the app in Entra ID and set the ENTRA_* variables.');
    });
  }

  app.post('/auth/logout', async (_req, reply) => {
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });
}

export function requireUser(req: FastifyRequest): SessionUser {
  if (!req.user) throw new HttpError(401, 'Please sign in');
  return req.user;
}

/** The signed-in user's principal for one program. Non-members get a 404, so programs stay private. */
export async function principalFor(db: Db, req: FastifyRequest, programId: string): Promise<Principal> {
  const user = requireUser(req);
  const [program] = await db.select({ id: programs.id, executivesSeeCosts: programs.executivesSeeCosts, deletedAt: programs.deletedAt }).from(programs).where(eq(programs.id, programId));
  if (!program || program.deletedAt) throw notFound('Program not found');
  const rows = await db
    .select({ role: programMembers.role })
    .from(programMembers)
    .where(and(eq(programMembers.programId, programId), eq(programMembers.userId, user.id)));
  const principal: Principal = {
    userId: user.id,
    isSystemAdmin: user.isSystemAdmin,
    roles: rows.map((r) => r.role as Role),
    executivesSeeCosts: program.executivesSeeCosts,
  };
  if (!principal.isSystemAdmin && principal.roles.length === 0) throw notFound('Program not found');
  return principal;
}
