import tailwindcss from '@tailwindcss/vite'
import { tanstackRouter } from '@tanstack/router-plugin/vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite-plus'

const core = process.env.BLOB_CORE_URL ?? 'http://127.0.0.1:7878'

export default defineConfig({
  plugins: [tanstackRouter({ target: 'react', autoCodeSplitting: true }), react(), tailwindcss()],
  build: { license: { fileName: 'licenses.txt' } },
  resolve: {
    alias: { '~': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  server: {
    proxy: {
      '/api': core,
      '/e/': core,
      '/secret/': core,
      '/reveal/': core,
      '/ws': { target: core.replace(/^http/, 'ws'), ws: true },
    },
  },
})
