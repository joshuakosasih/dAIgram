import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Excalidraw's English strings name Excalidraw where the page is daigram. The Library panel lists the shapes daigram adds under
// the heading "Excalidraw Library"; the strings are not configurable, so the one the page shows is replaced as it is bundled.
const renameShown = {
  name: 'rename-shown-excalidraw-strings',
  transform(code, id) {
    const shown = /excalidrawLib:\s*"Excalidraw Library"/
    if (!id.includes('@excalidraw/excalidraw/dist/') || !shown.test(code)) return null
    return code.replace(shown, 'excalidrawLib:"daigram Library"')
  },
}

export default defineConfig({
  root: 'frontend',
  plugins: [react(), renameShown],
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
