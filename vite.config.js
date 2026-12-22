import { cpSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Excalidraw's Library heading names Excalidraw and is not configurable, so it is renamed as it is bundled (or pre-bundled, under dev).
const renameShown = {
  name: 'rename-shown-excalidraw-strings',
  transform(code, id) {
    if (!id.includes('node_modules')) return null
    const renamed = code.replace(/excalidrawLib:\s*"Excalidraw Library"/, 'excalidrawLib:"daigram Library"')
    return renamed === code ? null : renamed
  },
}

// The page loads Excalidraw's fonts from /assets/fonts. They ship in dist/, as the editor is only a development dependency.
const copyFonts = {
  name: 'copy-excalidraw-fonts',
  apply: 'build',
  closeBundle() {
    const from = (path) => fileURLToPath(new URL(path, import.meta.url))
    cpSync(from('./node_modules/@excalidraw/excalidraw/dist/prod/fonts'), from('./dist/frontend/assets/fonts'), { recursive: true })
  },
}

export default defineConfig({
  root: 'frontend',
  plugins: [react(), renameShown, copyFonts],
  build: {
    outDir: '../dist/frontend',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        // Excalidraw's font subsetting worker looks for these files by their
        // original (unhashed) names. Preserve them so the 404 doesn't break export.
        chunkFileNames: (chunkInfo) => {
          if (chunkInfo.name.startsWith('subset-')) {
            return 'assets/[name].js'
          }
          return 'assets/[name]-[hash].js'
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3000',
      },
      '/health': {
        target: 'http://127.0.0.1:3000',
      },
    },
  },
})
