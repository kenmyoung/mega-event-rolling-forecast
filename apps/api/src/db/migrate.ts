import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDb } from './client.js';
import { config } from '../config.js';

const { db, close } = createDb(config.databaseUrl);
await migrate(db as any, { migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)) });
await close();
console.log('Database migrated.');
