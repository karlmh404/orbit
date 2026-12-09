import { defineConfig } from 'electron-vite'

export default defineConfig({
  main: {},
  preload: { build: { rollupOptions: { output: { format: 'cjs', entryFileNames: 'index.cjs' } } } },
  renderer: {
    resolve: { dedupe: ['react', 'react-dom'] },
    optimizeDeps: { exclude: ['@siwc/react'] },
    build: { minify: true },
    server: { host: '127.0.0.1' },
  },
})
