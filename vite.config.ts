import {defineConfig} from 'vite';

export default defineConfig({
  worker: {format:'es'},
  base: './', publicDir: false,
  define: {'process.env.NODE_ENV': JSON.stringify('production')},
  build: {
    target: 'es2022',
    lib: {entry: {runtime:'src/index.ts', firmware:'src/firmware.ts'}, formats: ['es'], fileName: (_format, name) => name+'.js'},
    rollupOptions: {external: ['react', 'react/jsx-runtime']},
  },
});
