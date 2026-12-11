import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Dev: `npm run dev:server` (port 8080) + `npm run dev:web` (port 5173, proxies the API).
const target = process.env.QRMENU_API ?? 'http://127.0.0.1:8080';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    outDir: 'dist',
    // fonts are bundled as files in dist/assets (no CDN, works offline)
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 800,
  },
  server: {
    host: true,
    proxy: {
      '/api': target,
      '/uploads': target,
      '/ping': target,
      '/ws': { target: target.replace(/^http/, 'ws'), ws: true },
    },
  },
});
