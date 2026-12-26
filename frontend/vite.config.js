import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Druga instancja (np. test coop): API_TARGET=http://127.0.0.1:8001 npm run dev -- --port 5174
const api = process.env.API_TARGET || 'http://127.0.0.1:8000'

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': { target: api, changeOrigin: true },
      '/media': { target: api, changeOrigin: true },
    },
  },
  optimizeDeps: {
    exclude: ['@coderline/alphatab'],
  },
})
