import { defineConfig } from 'vite'

export default defineConfig({
  build: {
    outDir: 'dist/main',
    emptyOutDir: false,
    target: 'es2023',
    lib: {
      entry: 'src/core/ai/mainBundle.ts',
      formats: ['cjs'],
      fileName: () => 'ai-core.cjs',
    },
  },
})
