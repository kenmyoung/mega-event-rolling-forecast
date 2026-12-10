import { buildApp } from './app.js';
import { config } from './config.js';
import { createDb } from './db/client.js';

const { db } = createDb(config.databaseUrl);
const app = await buildApp({
  db,
  authMode: config.authMode,
  sessionSecret: config.sessionSecret,
  secureCookies: config.production,
  logger: true,
  exposeErrors: !config.production,
});
await app.listen({ port: config.port, host: '127.0.0.1' });
if (config.authMode === 'dev') app.log.warn('Developer sign-in is ON (AUTH_MODE=dev). Local use only.');
