import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// relative base: the same build runs locally and under github.io/Matchscape/
export default defineConfig({
  base: './',
  plugins: [react()],
  build: { chunkSizeWarningLimit: 800 },
});
