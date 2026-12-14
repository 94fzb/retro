import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {readFile,readdir,writeFile} from 'node:fs/promises';
import {transformWithEsbuild,type Plugin} from 'vite';

const digest=(data:Buffer|string)=>'sha256-'+createHash('sha256').update(data).digest('base64');

export function playgroundOffline():Plugin{
  return {
    name:'retro-playground-offline',
    apply:'build',
    enforce:'post',
    async writeBundle({dir},bundle){
      if(!dir)throw Error('Missing Playground output directory');
      const files=['index.html','manifest.json','retro-192.png','retro-512.png','checker.nes','probe.mrp'];
      for(const path of Object.keys(bundle)){
        if(/^assets\/[\w.-]+\.(js|css|wasm|webp|png|svg|woff2?)$/.test(path)||/^assets\/counter-[\w-]+\.jar$/.test(path))files.push(path);
      }
      for(const path of await readdir(join(dir,'engine'),{recursive:true})){
        const portable=path.replaceAll('\\','/');
        if(/^(assets\/)?[\w.-]+\.(js|css|wasm)$/.test(portable))files.push('engine/'+portable);
      }
      const integrity:Record<string,string>={};
      for(const file of files.sort())integrity[file]=digest(await readFile(join(dir,file)));
      const source='playground/web/offline-worker.ts';
      const {code}=await transformWithEsbuild(await readFile(source,'utf8'),source,{format:'iife',target:'es2022'});
      const revision=createHash('sha256').update(code).update(JSON.stringify(integrity)).digest('hex');
      const page=join(dir,'index.html');
      const html=(await readFile(page,'utf8')).replace('</head>',`<meta name="retro-build" content="${revision}"></head>`);
      await writeFile(page,html);
      integrity['index.html']=digest(html);
      await writeFile(join(dir,'offline-worker.js'),`const revision="${revision}",assets=${JSON.stringify(integrity)};\n${code}`);
    },
  };
}
