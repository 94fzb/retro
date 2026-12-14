import {defineConfig} from 'vite';
import {cp,mkdir,readFile,readdir,rm} from 'node:fs/promises';
import {resolve,join,basename} from 'node:path';
import {playgroundOffline} from './playground-offline';

const esbuild = {jsx: 'automatic' as const};
const runtime=resolve('playground/target/runtime/META-INF/retro-runtime');
const engine=join(runtime,'browser');
const entries:Record<string,string>={'retro-software-runtime':'../engine/runtime.js'};

async function prepareAssets(assets:string){
  await rm(assets,{recursive:true,force:true});
  await mkdir(assets,{recursive:true});
  await cp('playground/web/public',assets,{recursive:true});
  await cp(engine,join(assets,'engine'),{recursive:true});
  await cp(join(runtime,'licenses'),join(assets,'licenses/runtime'),{recursive:true});
  for(const file of ['NOTICE','LICENSE','THIRD_PARTY.md']){
    await cp(join(runtime,file),join(assets,'licenses/runtime',file));
  }
  await cp('playground/samples/mrp/LICENSE',join(assets,'licenses/mrp-example.txt'));
  await webLicenses(assets);
}
async function webLicenses(assets:string){
  for(const file of ['NOTICE','LICENSE','THIRD_PARTY.md'])await cp(join('web',file),join(assets,file));
  const lock=JSON.parse(await readFile('package-lock.json','utf8'));
  const destination=join(assets,'licenses/web');
  await mkdir(destination,{recursive:true});
  for(const [dir,info] of Object.entries(lock.packages)){
    if(!dir || (info as {dev?:boolean}).dev)continue;
    const license=(await readdir(dir)).filter(file=>/^(license|licence|notice)(\.|$)/i.test(file));
    for(const file of license)await cp(join(dir,file),join(destination,dir.replaceAll('node_modules/','').replaceAll('/','-')+'-'+file));
  }
}
export default defineConfig(async({command,mode})=>{
  if(mode==='homepage'){
    const publicDir=resolve('homepage/target/public');
    await mkdir(publicDir,{recursive:true});
    await webLicenses(publicDir);
    return {
      esbuild,root:'homepage/web',publicDir,base:'./',
      // Keep the two dev servers from invalidating each other's optimized modules.
      cacheDir:resolve('node_modules/.vite-homepage'),
      build:{outDir:resolve('homepage/site'),emptyOutDir:true,target:'es2022'}
    };
  }
  // A build must not delete the running dev server's watched public directory.
  const assets=resolve(command==='serve'?'playground/target/dev-public':'playground/target/web-public');
  await prepareAssets(assets);
  return {
    esbuild,root:'playground/web',publicDir:assets,base:'./',
    plugins:[playgroundOffline()],
    resolve:{alias:[
      // Let Vite fingerprint the firmware module and its ARM Wasm together.
      {find:'retro-software-runtime/firmware',replacement:join(engine,'firmware.js')},
      {find:'retro-software-runtime/nokia5310.css',replacement:join(engine,'nokia5310.css')},
      {find:'retro-software-runtime/nokia5310',replacement:join(engine,'nokia5310.js')},
      {find:'retro-software-runtime/lcdui',replacement:join(engine,'lcdui.js')},
      {find:'retro-software-runtime/lcdui.css',replacement:join(engine,'lcdui.css')},
      {find:'retro-software-runtime/player',replacement:join(engine,'player.js')},
      {find:'retro-software-runtime/player.css',replacement:join(engine,'player.css')},
      ...(command==='serve'?Object.entries(entries).map(([find,replacement])=>({find:new RegExp('^'+find+'$'),replacement:join(engine,basename(replacement))})):[])
    ]},
    build:{outDir:resolve('playground/site'),emptyOutDir:true,target:'es2022',rollupOptions:{
      external:Object.keys(entries),output:{paths:entries}
    }},
    server:{host:'0.0.0.0',proxy:{
      '^/firmware-library/(?:[a-z0-9-]{1,40}[.]json|[0-9a-f]{64}[.]zip)$':{target:'https://soft.pxmux.com',changeOrigin:true,rewrite:p=>p.replace('/firmware-library/','/attached/retro-firmware/v1/')},
      '^/hd-library/[0-9a-f]{64}[.]bin(?:[?]epoch=[0-9]{1,12})?$':{target:'https://soft.pxmux.com',changeOrigin:true,rewrite:p=>p.replace('/hd-library/','/attached/retro-hd/v1/')},
      '^/demos/bounce-tales[.]jar$':{target:'https://soft.pxmux.com',changeOrigin:true,rewrite:()=>'/attached/retro/bounce-tales/3628194f7c5815a39288a17c8dc1b03c.jar'}
    }}
  };
});
