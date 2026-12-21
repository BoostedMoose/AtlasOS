import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// `npm run dev:web` serves the app with hot reload and forwards /api and /ws to the AtlasOS server.
const server = `http://127.0.0.1:${process.env.ATLAS_PORT ?? 4780}`;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 1500 },
  server: {
    port: Number(process.env.ATLAS_WEB_PORT ?? 4785),
    // changeOrigin stays off: the server refuses requests whose Host does not match the page they came from
    proxy: { '/api': { target: server, changeOrigin: false }, '/ws': { target: server, ws: true, changeOrigin: false } },
  },
});
