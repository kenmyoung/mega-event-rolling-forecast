import { defineConfig } from 'vitest/config';

// Unit tests cover the pure view logic (formatting, chart scales, firmness);
// they need no browser and no React plugin.
export default defineConfig({ test: { include: ['src/**/*.test.ts'] } });
