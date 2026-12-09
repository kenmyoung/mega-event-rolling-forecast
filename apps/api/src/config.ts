// Runtime configuration from environment variables (see .env.example).
// A .env file next to package.json is loaded when present.

import { existsSync } from 'node:fs';

if (existsSync('.env')) process.loadEnvFile('.env');

export type AuthMode = 'dev' | 'entra';

function required(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`Missing environment variable ${name}`);
  return v;
}

const authMode = (process.env.AUTH_MODE ?? 'dev') as AuthMode;
if (authMode !== 'dev' && authMode !== 'entra') throw new Error(`AUTH_MODE must be dev or entra, got ${authMode}`);

export const config = {
  port: Number(process.env.PORT ?? 3001),
  databaseUrl: required('DATABASE_URL', 'postgres://forecast:forecast@localhost:5432/forecast'),
  authMode,
  sessionSecret: required('SESSION_SECRET', authMode === 'dev' ? 'dev-only-insecure-secret-change-me' : undefined),
  production: process.env.NODE_ENV === 'production',
};

if (config.production && config.authMode === 'dev') {
  throw new Error('Developer sign-in (AUTH_MODE=dev) is not allowed in production.');
}
