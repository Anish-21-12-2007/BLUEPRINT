import { defineConfig } from 'vite'
export default defineConfig({
  base: './',
  build: { outDir: 'dist/renderer', rolldownOptions: { output: {
    codeSplitting: { groups: [{ name: 'three', test: /node_modules[\\/]three[\\/]/ }] }
  } } }
})
