import { buildApp } from './app.js';
import { config } from './config.js';
import { createDb } from './db/client.js';
import { takeMonthEndSnapshots } from './forecast/snapshots.js';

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

// Month-end snapshots (SNP-01): check at start and then hourly; each closed month is taken once per program.
const monthEnd = () =>
  takeMonthEndSnapshots(db)
    .then((ids) => ids.length && app.log.info(`Month-end snapshot taken for ${ids.length} program(s)`))
    .catch((err) => app.log.error({ err }, 'Month-end snapshot failed'));
void monthEnd();
setInterval(monthEnd, 60 * 60 * 1000).unref();
