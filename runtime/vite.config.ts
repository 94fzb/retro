import {defineConfig} from 'vite';

export default defineConfig({
  worker: {format:'es'},
  base: './', publicDir: false,
  define: {'process.env.NODE_ENV': JSON.stringify('production')},
  build: {
    target: 'es2022',
    cssCodeSplit:true,
    lib: {entry: {lcdui:'src/lcdui.ts',runtime:'src/index.ts', firmware:'src/firmware.ts', nokia5310:'src/platform/handset/nokia5310.tsx', player:'src/player.ts'}, formats: ['es'], fileName: (_format, name) => name+'.js'},
    rollupOptions: {external: ['react', 'react/jsx-runtime']},
  },
});
