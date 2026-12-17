import { defineConfig } from 'vite';

export default defineConfig({
  base: '/particle-engine/',
  server: { open: true },
  build: {
    target: 'es2022',
    // The MediaPipe wasm binary is large by nature; it is lazy-loaded only for camera mode.
    chunkSizeWarningLimit: 1200,
  },
  optimizeDeps: { exclude: ['@mediapipe/tasks-vision'] },
});
