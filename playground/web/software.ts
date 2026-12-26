import {
  AudioEngine, J2meCore, MrpCore, MrpRenderer, NesAudio, NesCore, Renderer, RemoteHdImagePack,
  resolveHandsetScreen,validateMrpFrame,
  loadNesData, loadSave, saveData, saveNesData, loadNesState, saveNesState, type NesSaveSlot, saveKey, sha256Hex,
  type RuntimeSettingsStore,type UIScreen, type LcdCommand,
} from 'retro-software-runtime';
import type {TextInputRequest, UIInput} from 'retro-software-runtime';

export const programs = {
  java: {name: 'Java ME', format: 'JAR', demo: '蹦球传说', file: 'demos/bounce-tales.jar',
    sha256:'c8265a2f10b3c69c7c4c835f86c40f98f44a776a2911b04b88d47b1594d8f18d',
    detail: 'Canvas 游戏与 AI 重绘', guide: '按中键选择「新游戏」。全屏游戏模式下，用左右方向键移动，「跳跃」键也能确认和开炮。解锁新形态后按「变身」切换。'},
  mrp: {name: 'MRP', format: 'MRP', demo: '方块采集', file: 'probe.mrp',
    detail: 'ARM 程序、触屏与声音', guide: '用方向键移动绿色方块，也可以直接点屏幕。按「确定」加分并播放提示音，按 0 清零。'},
  nes: {name: 'NES', format: 'NES', demo: '棋盘测试卡', file: 'checker.nes',
    detail: '手柄、PCM 音频与即时存档', guide: '按住 A 看棋盘变色。保存即时存档后，可以退出并重新运行同一张卡带，再读取进度。'},
} as const;
export type Platform = keyof typeof programs;
interface SoftwareHost {
  settings:RuntimeSettingsStore;
  resize(width:number,height:number):void;
  canvas: HTMLCanvasElement; signal: AbortSignal;
  ready(title: string,hash:string): void; note(text: string): void; end(text: string): void;
  artStatus(text:string):void;
  screenPainted():void;
  screen(value: UIScreen | null): void; commands(value: LcdCommand[]): void;
  editor(value: TextInputRequest | null): void;
}
export interface Player {
  setFastForward?(enabled:boolean):void;
  input(key:number,down:boolean):void; pause():void; resume():void;
  pointer?(name:string,x:number,y:number):void;
  command?(index:number):void; uiInput?(input:UIInput):void;
  image?(id:number): Promise<HTMLCanvasElement|ImageBitmap|undefined>;
  edit?(accepted:boolean,text:string,id:number):void;
  slotInfo?(slot:NesSaveSlot):Promise<{savedAt:number|null}|undefined>;
  state?(save:boolean,slot?:NesSaveSlot):Promise<{savedAt:number|null}>;
}
let writes = Promise.resolve();
function persist(write:()=>Promise<void>, ack:(error?:unknown)=>void) {
  writes = writes.then(write).then(()=>ack(),error=>ack(error));
}
export async function openSoftware(platform: Platform, file: File | undefined, host: SoftwareHost): Promise<Player> {
  const {canvas,signal} = host;
  const audio = platform === 'nes' ? new NesAudio(host.note) : new AudioEngine();
  signal.addEventListener('abort',()=>audio.dispose(),{once:true});
  const applyAudio=()=>{
    const {volume,muted}=host.settings.getSnapshot().audio;
    if(audio instanceof NesAudio){audio.volume(volume);audio.mute(muted);}
    else{audio.setVolume(volume);audio.setMuted(muted);}
  };
  applyAudio();
  signal.addEventListener('abort',host.settings.subscribe(applyAudio),{once:true});
  void audio.unlock();
  if (file && file.size > 32*1024*1024) throw Error('所选文件超过 32 MiB');
  const demo = programs[platform];
  const source = file ?? await fetch(demo.file,{signal});
  if (source instanceof Response && !source.ok) throw Error('无法读取示例文件');
  const bytes = new Uint8Array(await source.arrayBuffer());
  const hash = await sha256Hex(bytes);
  if (!file && 'sha256' in demo && demo.sha256!==hash) throw Error('网络示例 JAR 的版本校验失败');
  const name = file?.name ?? demo.demo;
  await writes;
  signal.throwIfAborted();
  const launch=platform==='nes'?null:await resolveHandsetScreen(
    platform==='java'?'j2me':'mrp',bytes,host.settings.getSnapshot());
  signal.throwIfAborted();
  const width=launch?.width??256,height=launch?.height??240;
  let logicalWidth=width,logicalHeight=height;
  canvas.width=width;
  canvas.height=height;
  host.resize(width,height);
  if (audio instanceof NesAudio) {
    const {battery} = await loadNesData('battery',hash) as {battery?: number[]};
    signal.throwIfAborted();
    const imagePack = new RemoteHdImagePack(hash,new URL('hd-library/',document.baseURI));
    const core = new NesCore(data=>{
      if (signal.aborted) return;
      if (data.type === 'ready') host.ready(name,hash);
      if (data.battery) void saveNesData('battery',hash,{battery:data.battery}).catch(error=>host.note(String(error)));
      if (data.type === 'error') host.end(data.message || 'NES 执行失败');
    },audio);
    signal.addEventListener('abort',()=>core.dispose(),{once:true});
    const mode = () => host.settings.getSnapshot().display.imageMode;
    signal.addEventListener('abort',host.settings.subscribe(()=>core.setImageMode(mode())),{once:true});
    await core.load(bytes,{width,height,battery,display:{canvas,imagePack,imageMode:mode(),onStatus:host.artStatus}});
    return Object.assign(core,{
      async slotInfo(slot:NesSaveSlot){
        const saved=await loadNesState(hash,slot);
        return saved&&{savedAt:saved.savedAt};
      },
      async state(save:boolean,slot:NesSaveSlot=1){
        if(save){
          const snapshot=await core.snapshot();
          signal.throwIfAborted();
          const info=await saveNesState(hash,name,snapshot,slot);
          host.note('即时存档已保存');
          return info;
        }
        const saved=await loadNesState(hash,slot);
        signal.throwIfAborted();
        if(!saved)throw Error('此槽位还没有即时存档');
        await core.restore(saved.snapshot);
        host.note('即时存档已读取');
        return {savedAt:saved.savedAt};
      },
    });
  }
  function configure(renderer:Renderer|MrpRenderer){
    const resize=()=>{
      const {sharp,imageMode,protectSmall}=host.settings.getSnapshot().display;
      // The Java canvas is hidden while a Form covers it. Its LCD still determines the scale.
      const pixels=(canvas.clientWidth || canvas.parentElement?.clientWidth || logicalWidth)*window.devicePixelRatio;
      renderer.setImageMode(imageMode,protectSmall);
      const minimum=platform==='java'&&imageMode==='hd'?2:1;
      renderer.resize(sharp?Math.max(minimum,Math.ceil(pixels/logicalWidth)):1,sharp);
    };
    resize();
    const observer=new ResizeObserver(resize);
    observer.observe(canvas);
    window.addEventListener('resize',resize);
    const unsubscribe=host.settings.subscribe(resize);
    signal.addEventListener('abort',()=>{observer.disconnect();unsubscribe();window.removeEventListener('resize',resize);},{once:true});
    return resize;
  }
  if (platform === 'mrp') {
    const id = saveKey('mrp',hash), stores = await loadSave(id);
    signal.throwIfAborted();
    const renderer = new MrpRenderer(canvas);
    const resize=configure(renderer);
    const core = new MrpCore(data=>{
      if (signal.aborted) return;
      switch (data.type) {
        case 'ready': host.ready(data.title || name,hash); break;
        case 'framebuffer': {
          const frame=data.payload;
          if(!frame)break;
          try{
            validateMrpFrame(launch!,frame);
            if(logicalWidth!==frame.width||logicalHeight!==frame.height){
              logicalWidth=frame.width;
              logicalHeight=frame.height;
              host.resize(logicalWidth,logicalHeight);
              resize();
            }
            renderer.frame(frame);
          }catch(error){host.end(String(error));}
          break;
        }
        case 'editor': host.editor(data.editor ?? null); break;
        case 'store': persist(()=>saveData(id,data.stores),error=>core.storeResult(data.requestId!,error)); break;
        case 'log': if (data.message?.includes('失败')) host.note(data.message); break;
        case 'error': case 'exited': host.end(data.message || '软件已退出'); break;
      }
    },audio);
    signal.addEventListener('abort',()=>{core.dispose(); renderer.dispose();},{once:true});
    await core.load(bytes,{width,height,stores,httpBridge:null,lcdPages:true,autoResolution:launch!.allowResize});
    return Object.assign(core,{edit:(accepted:boolean,value:string,id:number)=>core.editResult(id,accepted,value)});
  }
  const id = saveKey('j2me',hash), stores = await loadSave(id);
  signal.throwIfAborted();
  const imagePack = new RemoteHdImagePack(hash,new URL('hd-library/',document.baseURI),message=>{
    if (!signal.aborted) host.artStatus(message);
  });
  const renderer = new Renderer(canvas,{imagePack});
  configure(renderer);
  const screenPainted = () => {
    if (!signal.aborted && !canvas.hidden) host.screenPainted();
  };
  let paint = Promise.resolve();
  const core = new J2meCore(data=>{
    if (signal.aborted) return;
    switch (data.type) {
      case 'ready': host.ready(data.title || name,hash); break;
      case 'image': renderer.image(data.id,data.payload); break;
      case 'frame': paint=paint.then(()=>{if (!signal.aborted) return renderer.frame(data.commands || [],screenPainted);}).catch(e=>{if(!signal.aborted)host.end(String(e));}); break;
      case 'ui': host.screen(data.ui ?? null); break;
      case 'commands': host.commands(data.commands as LcdCommand[]); break;
      case 'store': persist(()=>saveData(id,data.stores),error=>core.storeResult(data.requestId!,error)); break;
      case 'error': case 'exited': host.end(data.message || '软件已退出'); break;
    }
  },audio);
  signal.addEventListener('abort',()=>{core.dispose();renderer.dispose();},{once:true});
  if (renderer.imageMode==='hd') await imagePack.preload();
  signal.throwIfAborted();
  await core.load(bytes,{width,height,stores,sharedCardId:hash,profile:host.settings.getSnapshot().j2me.profile,httpBridge:null});
  return Object.assign(core,{image:(id:number)=>renderer.images.get(id)});
}
