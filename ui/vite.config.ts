import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The interface is built to static files that the Core serves. Nothing is loaded from the network.
export default defineConfig({
  root: __dirname,
  plugins: [react()],
  // Nothing is inlined as a data: address: the page's security policy allows fonts and images from the Core only.
  build: { assetsInlineLimit: 0, outDir: 'dist', emptyOutDir: true, sourcemap: false, target: 'es2022', chunkSizeWarningLimit: 900 },
});
