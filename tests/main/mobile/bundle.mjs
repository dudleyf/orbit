import { build } from 'vite'
import { resolve } from 'node:path'

if (!process.env.MOBILE_BUILD) throw new Error('Set MOBILE_BUILD to a private build directory')
await build({
  configFile: false,
  ssr: { noExternal: ["ws"] },
  build: {
    ssr: resolve('tests/main/mobile/demo.ts'),
    outDir: process.env.MOBILE_BUILD,
    emptyOutDir: false,
    // Keep the keeper's executable entry check apart from the launcher.
    rollupOptions: {
      output: {
        entryFileNames: 'demo.mjs',
        chunkFileNames: 'assets/[name]-[hash].mjs',
        manualChunks: (id) => id.endsWith('/keeper/keeper.ts') ? 'keeper' : undefined,
      },
    },
  },
})
