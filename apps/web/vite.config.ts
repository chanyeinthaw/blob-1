import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite-plus'

const core = process.env.BLOB_CORE_URL ?? 'http://127.0.0.1:7878'

export default defineConfig({
  plugins: [tailwindcss()],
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
