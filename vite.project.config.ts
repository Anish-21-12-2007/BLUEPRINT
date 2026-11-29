import {defineConfig} from 'vite'
export default defineConfig({build:{outDir:'dist/main',emptyOutDir:false,target:'es2023',lib:{entry:'src/projects/container.ts',formats:['cjs'],fileName:()=> 'project-format.cjs'}}})
