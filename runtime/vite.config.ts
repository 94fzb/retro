import {fileURLToPath} from 'node:url';
import {collectMrpResources} from './tools/mrp-resources';
import {defineConfig,type Plugin} from 'vite';
import {entries,styles} from './tools/runtime-entries';

const resources=collectMrpResources(fileURLToPath(new URL('./src/vendor/mrp/mythroad/',import.meta.url)));
const react=['react','react/jsx-runtime'];
const publicEntries:Plugin={
  name:'runtime-public-entries',
  buildStart(){
    for(const {spec,source} of resources)
      this.emitFile({type:'asset',fileName:'mrp/mythroad/'+spec.path,source});
  },
  // Check final chunks, including code shared between optional UI and core.
  generateBundle:{order:'post',handler(_,bundle){
    for(const name of styles){
      if(bundle[name]?.type!=='asset')this.error('Missing public stylesheet '+name);
    }
    const engine=new Set<string>();
    for(const {script,ui} of entries){
      const files=new Set([script]);
      for(const file of files){
        if(!ui)engine.add(file);
        const chunk=bundle[file];
        if(chunk?.type!=='chunk')this.error('Missing browser module '+file+' required by '+script);
        for(const dependency of [...chunk.imports,...chunk.dynamicImports]){
          if(ui&&react.includes(dependency))continue;
          if(!bundle[dependency])this.error(script+' requires external '+dependency+' via '+file);
          files.add(dependency);
        }
      }
    }
    // Optional React components may share chunks with the public engines.
    // Publish this graph so hosts keep worker URLs relative to the JAR assets
    // instead of having a second library build turn them into data: URLs.
    this.emitFile({type:'asset',fileName:'engine-modules.json',source:JSON.stringify([...engine].sort())});
  }},
};

export default defineConfig({
  plugins:[publicEntries],
  worker: {format:'es'},
  base: './', publicDir: false,
  define: {__MRP_RESOURCES__:JSON.stringify(resources.map(r=>r.spec)),'process.env.NODE_ENV': JSON.stringify('production')},
  build: {
    target: 'es2022',
    cssCodeSplit:true,
    lib: {entry: {lcdui:'src/lcdui.ts',runtime:'src/index.ts', html:'src/html.ts', firmware:'src/firmware.ts', symbian:'src/symbian.ts', nokia5310:'src/platform/handset/nokia5310.tsx', player:'src/player.ts'}, formats: ['es'], fileName: (_format, name) => name+'.js'},
    rollupOptions: {external:react},
  },
});
