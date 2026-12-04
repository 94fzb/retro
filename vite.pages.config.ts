import {cp} from 'node:fs/promises';
import {defineConfig} from 'vite';
import {resolve} from 'node:path';

export default defineConfig({
  root: 'examples/web', base: './',
  server: {host: '0.0.0.0', proxy: {
    '^/font-library/(?:(?:sans|title)-[A-Za-z0-9_-]{8}[.]woff|han-(?:common|[0-9]{4})-[A-Za-z0-9_-]{8}[.]woff2)$': {
      target:'https://soft.pxmux.com',changeOrigin:true,
      rewrite:path=>path.replace('/font-library/','/p/retro-runtime/assets/'),
    },
    '^/hd-library/[0-9a-f]{64}\\.bin(?:\\?epoch=[0-9]{1,12})?$': {
      target:'https://soft.pxmux.com',changeOrigin:true,
      rewrite:path=>path.replace('/hd-library/','/attached/retro-hd/v1/'),
    },
    '^/demos/bounce-tales\\.jar$': {
      target:'https://soft.pxmux.com',changeOrigin:true,
      rewrite:()=>'/attached/retro/bounce-tales/3628194f7c5815a39288a17c8dc1b03c.jar',
    },
    '^/firmware-library/(?:[a-z0-9-]{1,40}\\.json|[0-9a-f]{64}\\.zip)$': {
      target:'https://soft.pxmux.com',changeOrigin:true,
      rewrite:path=>path.replace('/firmware-library/','/attached/retro-firmware/v1/'),
    },
  }},
  build: {outDir: '../../site', emptyOutDir: true, target: 'es2022',
    rollupOptions: {external: ['retro-software-runtime','retro-software-runtime/firmware'], output: {paths: {'retro-software-runtime': '../engine/runtime.js','retro-software-runtime/firmware':'../engine/firmware.js'}}}},
  plugins: [{
    name: 'example-runtime',
    async closeBundle() {
      await cp('dist', 'site/engine', {recursive: true});
      await cp('licenses', 'site/licenses', {recursive: true});
      for (const name of ['LICENSE','NOTICE','THIRD_PARTY.md']) await cp(name, 'site/'+name);
    },
  }],
  resolve: {alias: [
    {find: 'retro-software-runtime/lcdui', replacement: resolve('src/lcdui.ts')},
    {find: 'retro-software-runtime/nokia5310', replacement: resolve('src/platform/handset/nokia5310.tsx')},
    {find: /^retro-software-runtime$/, replacement: resolve('dist/runtime.js')},
    {find: /^retro-software-runtime\/firmware$/, replacement: resolve('dist/firmware.js')},
  ]},
});
