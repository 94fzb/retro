import {cp} from 'node:fs/promises';
import {defineConfig} from 'vite';
import {resolve} from 'node:path';

export default defineConfig({
  root: 'examples/web', base: './',
  build: {outDir: '../../site', emptyOutDir: true, target: 'es2022',
    rollupOptions: {external: ['retro-software-runtime'], output: {paths: {'retro-software-runtime': '../engine/runtime.js'}}}},
  plugins: [{
    name: 'example-runtime',
    async closeBundle() {
      await cp('dist', 'site/engine', {recursive: true});
      await cp('licenses', 'site/licenses', {recursive: true});
      for (const name of ['LICENSE','NOTICE','THIRD_PARTY.md']) await cp(name, 'site/'+name);
    },
  }],
  resolve: {alias: {'retro-software-runtime': resolve('dist/runtime.js')}},
});
