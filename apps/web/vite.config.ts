import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// In development the API runs separately (pnpm dev starts both). Requests to
// /api are passed to it, so the session cookie stays on one origin.
const api = process.env.API_URL ?? 'http://localhost:3001';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/api': { target: api, rewrite: (p) => p.replace(/^\/api/, '') } },
  },
});
