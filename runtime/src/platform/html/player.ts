import {sandboxDocument} from './bridge';
import {captureGame} from './capture';
import type {HtmlGame} from './package';
import {htmlBackup,loadHtmlSave,readHtmlBackup,storageLimit,storeHtmlSave,validateHtmlSave,withSaveLock,type HtmlSave} from './saves';

export interface HtmlGameOptions {
  game:HtmlGame;
  /** SHA-256 of the installed file, before decompression. */
  sha256:string;
  /** A host that already read the package and save can avoid a second lookup. */
  save?:HtmlSave;
  /** Optional host transaction, e.g. to check that the app is still installed. */
  store?(save:HtmlSave):Promise<void>;
  onStart?():void;
  onReady?():void;
  onError(message:string,stack?:string):void;
  onMenu?():void;
  onNotice?(message:string):void;
}

export function htmlViewport(game:HtmlGame,availableWidth:number,availableHeight:number){
  const fixed=game.viewport===undefined;
  const width=fixed?480:game.viewport||Math.max(1,availableWidth);
  const scale=Math.max(0.01,fixed?Math.min(availableWidth/width,availableHeight/640):availableWidth/width);
  const height=fixed?640:Math.floor(availableHeight/scale);
  return {fixed,width,height,scale};
}

/** Attach to a dedicated, empty iframe. The host controls its layout only. */
export function openHtmlGame(frame:HTMLIFrameElement,options:HtmlGameOptions){
  const {game,sha256}=options;
  if(!/^[a-f0-9]{64}$/i.test(sha256))throw Error('HTML 安装包标识无效');
  const id='html:'+sha256;
  const store=options.store??(data=>withSaveLock(id,()=>storeHtmlSave(id,data)));
  const source=sandboxDocument(game.files.size>0);
  let latest=options.save&&validateHtmlSave(options.save);
  let launch:AbortController|undefined,port:MessagePort|null=null;
  let writes=Promise.resolve(),queued:HtmlSave|undefined;
  let paused=false;

  // Resetting srcdoc can emit a load for an empty opaque document. Reading a
  // missing cross-origin frame index throws SecurityError in Chromium.
  function guest(){
    const outer=frame.contentWindow;
    return outer?.length?outer[0]:undefined;
  }
  // Coalesce snapshots while one IndexedDB write is pending. Keep the queue
  // across restarts so an older session cannot overwrite a newer snapshot.
  function persist(data:HtmlSave){
    if(queued){queued=data;return;}
    queued=data;
    writes=writes.then(()=>{
      const snapshot=queued!;
      queued=undefined;
      return store(snapshot);
    }).catch(()=>options.onNotice?.('存档写入失败，请检查浏览器存储空间。'));
  }
  function stop(){
    if(!launch)return;
    launch.abort();
    launch=undefined;
    port?.close();
    port=null;
    frame.removeAttribute('srcdoc');
  }
  function start(){
    stop();
    launch=new AbortController();
    const {signal}=launch;
    frame.setAttribute('sandbox','allow-scripts');
    frame.referrerPolicy='no-referrer';
    frame.removeAttribute('src');
    frame.inert=paused=false;
    options.onStart?.();
    const timer=setTimeout(()=>fail('游戏未能启动，请检查入口和浏览器的脚本设置。'),15000);
    signal.addEventListener('abort',()=>clearTimeout(timer),{once:true});
    function fail(message:string,stack?:string){
      if(signal.aborted)return;
      stop();
      options.onError(message,stack);
    }
    function connect(){
      if(port||signal.aborted)return;
      const target=guest();
      if(!target)return;
      const {port1,port2}=new MessageChannel();
      port=port1;
      port1.onmessage=({data})=>{
        if(signal.aborted)return;
        if(data?.type==='ready'){clearTimeout(timer);options.onReady?.();}
        if(data?.type==='error')fail('游戏加载失败：'+String(data.message).slice(0,120),typeof data.stack==='string'?data.stack.slice(0,8192):undefined);
        if(data?.type==='menu')options.onMenu?.();
        if(data?.type==='save'){
          try{persist(latest=validateHtmlSave(data.save));}
          catch{options.onNotice?.('游戏存档无效，未写入本机。');}
        }
      };
      // The nested window has an opaque origin. No save data is sent over a
      // public listener after this one transfer of the per-launch channel.
      try{
        target.postMessage({game,save:latest,limit:storageLimit},'*',[port2]);
        if(paused)port1.postMessage({type:'pause',paused});
      }catch(error){port2.close();fail(String(error),error instanceof Error?error.stack:undefined);}
    }
    async function load(){
      // A restart may race the commit of an imported backup. Wait until its
      // outcome is known before handing a snapshot to another guest.
      await writes;
      if(signal.aborted)return;
      const save=latest??await loadHtmlSave(id);
      if(signal.aborted)return;
      latest=save;
      frame.addEventListener('load',connect,{signal});
      frame.srcdoc=source;
    }
    void load().catch(error=>fail(String(error),error instanceof Error?error.stack:undefined));
  }
  function pause(value:boolean){
    frame.inert=paused=value;
    port?.postMessage({type:'pause',paused});
  }
  async function restore(file:Blob){
    const signal=launch?.signal,active=port;
    if(!signal||!active)throw Error('请先启动游戏');
    if(file.size>6*storageLimit+4096)throw Error('存档文件过大');
    const data=readHtmlBackup(sha256,await file.text());
    signal.throwIfAborted();
    if(!active.onmessage)throw Error('正在导入存档');
    active.onmessage=null;
    const pending=writes.then(async()=>{
      signal.throwIfAborted();
      await store(data);
      latest=data;
    });
    // The caller receives any import failure. Subsequent launches can still
    // read the last successful snapshot after a failed or cancelled import.
    writes=pending.catch(()=>{});
    try{
      await pending;
      signal.throwIfAborted();
    }finally{
      if(!signal.aborted)start();
    }
  }
  start();
  return {
    stop,restart:start,restore,
    pause:()=>pause(true),resume:()=>pause(false),
    input(key:string,down:boolean){port?.postMessage({type:'key',key,down});},
    focus(){if(!paused&&port){frame.focus({preventScroll:true});guest()?.focus();}},
    flushSaves:()=>writes,
    backup(name:string){
      if(!latest)throw Error('请先启动游戏');
      return htmlBackup(sha256,name,latest);
    },
    async capture(){
      if(!launch||!port)throw Error('请先启动游戏');
      return captureGame(port,launch.signal);
    },
  };
}
export type HtmlPlayer=ReturnType<typeof openHtmlGame>;
