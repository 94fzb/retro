import {systemClock} from '../handset/clock';
import {openFreeBook} from './book.js';
import {ArmService,ArmServices} from '../handset/arm-services';
import {handsetMemory} from '../handset/memory';
import {mrpFont} from '../handset/font.js';
import {MAX_DATAGRAM} from '../handset/datagram.js';
import {intersectRect,rgb565,type Rect} from '../handset/raster.js';
import {adjustContrast,bitmapCheck,layoutText,lcdBounds,textArguments,type DrawTarget} from './drawing.js';
// SPDX-License-Identifier: MIT
// Independent Mythroad host implementation. Table offsets describe the guest ABI,
// not an imported Mythroad runtime. No external cfunction.ext is installed.
import simProfile from '../handset/sim-profile.json' with {type: 'json'};
import {ArmCpu,RAM_BASE,TRAP_BASE} from './cpu.js';
import {readMrp,readMrpRamResources} from './package.js';
import {mrpBigEndian,resolveMrpEntry} from './entry.js';
import {MrpRom} from './rom.js';
import {readSplitPak} from './split-pak.js';
import {MR_SMS_RESULT,MrpSms} from './sms.js';
import {makeSmsPlugin,needsSmsPlugin} from './sms-plugin.js';
import {mapCmapLiterals} from './cmap-literals.js';
import {mrpScreen,MrpScreenProbe,MrpStartupScreen,mrpStripWidths} from './screen.js';
import {Heap} from './heap.js';
import {MrpInflateBuffer} from './inflate-buffer.js';
import {MrpEngineMemory,MrpPlatformMemory,validPlatformOutputs} from './platform-memory.js';
import {mrpFontMetrics,mrpDisplayMetrics,mrpGlyphWidth} from './display-metrics.js';
import {MrpMenus} from './menu.js';
import {MrpWindows} from './windows.js';
import {MrpWap} from './wap.js';
import {gray565,orientRecord,transformRegion,type Orientation} from './bitmap.js';
import {MrpPlatformImage} from './platform-image.js';
import {MrpEditors} from './editors.js';
import {rasterSystemPage} from './system-screen.js';
import {MrpNetwork} from './network.js';
import {md5Init,md5Append,md5Finish} from './md5.js';
import {formatMrp} from './format.js';
import {binaryBytes,binaryString,readMrScript} from './script.js';
import {createMrScript} from './script-host.js';
import {openScriptCatalogue} from './script-menu.js';
import {MrpDisplayList,rgb565Css,rgb565Rgba,writeRgb565} from './text-display.js';
import {MrpFiles,mrpPath,encodeMrpFilename} from './files.js';
export const MRP_VERSION='0.1.12';
export const EXT_BASE=RAM_BASE+0x10000;
// Legacy SDKs access an extended RAM window above the 8 MiB application
// region. Back it with real per-VM memory without exposing it as mr_malloc
// space. The ARM stack remains at the top of physical RAM.
const {mrpMainRam:APP_RAM,mrpExtraRam:EXTRA_RAM}=handsetMemory;
const gbk=new TextDecoder('gbk'),utf16=new TextDecoder('utf-16be');
const s16=(n: number)=>(n<<16)>>16;
export class MrpVM {
  private readonly services?:ArmServices;
  private rom?:MrpRom;
  romBytes(name:string){return this.rom?.bytes(name);}
  private fileError=0;
  private vibrationEnabled=false;
  private vibrationFlag=0;
  private vibrating=false;
  private readonly convertedStrings=new Map<number,number>();
  private readonly platformMemory=new MrpPlatformMemory();
  private readonly engineMemory:MrpEngineMemory;
  private screenProbe?: MrpScreenProbe;
  private visibleLcd?:{width:number;height:number};
  private screenBitmap=0;
  private screenCells?: number[];
  private get lcdBytes(): number {
    const device = this.screenProbe ?? this;
    return device.width * device.height * 2;
  }
  declare borrowedStrings: Map<any, any>;
  declare platformBuffers: Map<any, any>;
  declare package: any;
  declare glyphs: Map<any, any>;
  declare cpu: ArmCpu;
  declare host: any;
  declare paused: boolean;
  declare stopped: boolean;
  private clockBase = 0;
  private clockStart = 0;
  timerDue: number | null = null;
  private readonly frameKeys = new Map<number, {until: number; released: boolean; sampled: boolean}>();
  private presented = false;
  private frameLoop = false;
  private readonly windows=new MrpWindows();
  private get dialog(){return this.windows.dialog;}
  private readonly keyOwners=new Map<number,object>();
  private pointerOwner?:object;
  private wap?:MrpWap;
  private readonly images=new MrpPlatformImage();
  readonly menus=new MrpMenus(this.windows);
  declare audioSerial: number;
  declare recent: any[];
  declare network: MrpNetwork;
  readonly sms = new MrpSms();
  declare nextEditorId: number;
  declare editors: MrpEditors;
  declare filename: string;
  declare startFile: string;
  declare packageBytes: any;
  metrics=mrpDisplayMetrics(240,320);
  declare width: number;
  declare height: number;
  declare heap: Heap;
  private inflateBuffer?:MrpInflateBuffer;
  declare table: number;
  declare eventBuffer: number;
  declare framebuffer: any;
  declare displayList: MrpDisplayList;
  declare statePointer: any;
  declare memoryInfo: { start: number; end: number; minimum?: number; cells: Map<number, number>; };
  declare files: MrpFiles;
  declare script: ReturnType<typeof createMrScript>;
  declare scriptTimers: Map<number, {due: number; callback: string}>;
  declare loadingBase: number;
  declare restartDepth: any;
  declare random: number;
  declare helper: number;
  declare state: any;
  declare simInfo: any;

  static async create(wasm: ArrayBuffer|Uint8Array<ArrayBuffer>,host={}){return new MrpVM(await ArmCpu.create(wasm,APP_RAM+EXTRA_RAM),host,wasm);}
  constructor(cpu: ArmCpu,host: any,private readonly wasm?:BufferSource){
    this.cpu=cpu;this.host=host;this.paused=false;this.stopped=false;this.clock=0;this.timerDue=null;this.audioSerial=0;this.recent=[];
    this.services=ArmServices.create(cpu);
    this.services?.bind(0x0c/4,ArmService.CopySmall);
    this.services?.bind(0x10/4,ArmService.CopySmall);
    this.services?.bind(0x1dc/4,ArmService.DrawPoint);
    this.engineMemory=new MrpEngineMemory(cpu,EXT_BASE,RAM_BASE+Math.min(cpu.size,APP_RAM)-128*1024);
    this.network=new MrpNetwork(host.http,(message: string)=>this.log(message),host.datagram);this.nextEditorId=0;this.editors=new MrpEditors(this);
  }
  log(message: string){this.host.log?.(message);}
  setVibration(enabled:boolean){
    this.vibrationEnabled=enabled===true&&typeof this.host.vibrate==='function';
    // mr_shakeOn is an int8*, including on big-endian platforms.
    if(this.vibrationFlag)this.cpu.write(this.vibrationFlag,Uint8Array.of(Number(this.vibrationEnabled)));
    if(!this.vibrationEnabled)this.cancelVibration();
  }
  private cancelVibration(){
    if(!this.vibrating)return;
    this.vibrating=false;
    void this.vibrate(0);
  }
  private async vibrate(ms:number){
    try{return await this.host.vibrate(ms)===true?0:-1;}catch{return -1;}
  }
  private async shake(ms:number){
    if(!this.vibrationEnabled||this.paused||this.stopped||ms<0||ms>2000)return -1;
    if(ms&&this.vibrationFlag&&!this.cpu.read(this.vibrationFlag,1)[0])return -1;
    const result=await this.vibrate(ms);
    if(result===0){
      this.vibrating=ms>0;
      if(!this.vibrationEnabled||this.stopped||this.paused){this.cancelVibration();return -1;}
    }
    return result;
  }
  string(address: number,unicode=false){
    if(!address)return '';
    const step=unicode?2:1;let length=0;
    while(length<65536){const b=this.cpu.read(address+length,step);if(!b[0]&&(!unicode||!b[1]))return (unicode?utf16:gbk).decode(this.cpu.read(address,length));length+=step;}
    throw new Error('MRP 字符串超过长度限制');
  }
  rawString(address: number,limit=65536){if(!address||!limit)return new Uint8Array();let n=0;while(n<Math.min(limit,65536)&&this.cpu.read(address+n,1)[0])n++;if(n===65536&&limit>=65536)throw new Error('MRP 字符串超过长度限制');return this.cpu.read(address,n);}
  readHeap(){
    if(!this.memoryInfo)return;
    const {start,end,cells}=this.memoryInfo;
    for(const [offset,pointer] of cells)if(this.cpu.u32(this.table+offset)!==pointer)throw new Error('MRP 原生堆元数据指针被改写');
    for(const [offset,value] of [[0x1b0,start],[0x1b4,end-start],[0x1b8,end]] as const)if(this.cpu.u32(cells.get(offset)!)!==value)throw new Error('MRP 原生堆边界被改写');
    this.heap.readNative(this.cpu.u32(cells.get(0x1bc)!),(base,start,end)=>
      (base===this.framebuffer && start===base && end<=base+this.lcdBytes) ||
      this.platformMemory.containsWorkspace(base,start,end));
  }
  allocate(length: number,guest=false){this.readHeap();const p=this.heap.alloc(length,guest);this.syncHeap();return p;}
  // mrc_free forwards the four-byte size prefix even for borrowed storage.
  // Only accept these records from the ARM API. Neither owner is the heap.
  private borrowedRecord(address: number,length: number){
    if(!address||address%4||length<4||this.heap.allocations.has(address))return false;
    // A 16-byte SDK record holds a count and inline 4-byte entries.
    // The embedded view is borrowed. Only its owner can release the block.
    if(this.heap.guestSize(address-4)===20 && this.cpu.u32(address-4)===16 &&
        (length===5||length===8) && this.cpu.u32(address)===length-4 &&
        this.cpu.u16(address+4)===4)return true;
    if(length===4&&this.platformMemory.containsScratchHeader(address))return this.cpu.u32(address)===0;
    const top=RAM_BASE+this.cpu.size-256,sp=this.cpu.reg(13);
    return this.cpu.busy&&sp>=this.heap.end&&address>=sp&&address+length<=top&&
      this.cpu.u32(address)===length-4;
  }
  free(address: number,length?: number){
    this.readHeap();
    if(this.platformMemory.owns(address))throw new Error('MRP 临时屏幕内存须通过平台接口释放');
    // Some SDK resource loaders borrow the LCD as an unpacking buffer and
    // return it via mrc_free. Only the VM owns the backing framebuffer.
    if(address && address===this.framebuffer){
      if(!this.heap.hostAllocations.has(address) || length===undefined || !Number.isInteger(length) ||
          length<4 || length>this.lcdBytes || this.cpu.u32(address)!==length-4)
        throw new Error('MRP 屏幕缓冲区归还参数无效');
      return;
    }
    // Filename fields are borrowed for the VM's lifetime. Some SDK callers
    // nevertheless pass them through mrc_free, which reads a four-byte prefix.
    // Only our registered backing block and its exact ABI length are accepted.
    if(this.borrowedStrings?.has(address)){
      if(length!==this.borrowedStrings.get(address))throw new Error('MRP 固定字符串释放长度无效');
      return;
    }
    // SDK variants subtract either one or two words before calling mr_free.
    // Accept only the corresponding live UCS2GB result and exact size.
    if(this.convertedStrings.has(address-4)&&length===this.convertedStrings.get(address-4)!+4)address-=4;
    // The SDK heap can trim a tail. Only a validated inflate workspace
    // grants mr_free permission to split an existing guest allocation.
    const trim=this.inflateBuffer?.matchesTail(this.heap,address,length);
    if(!trim&&address&&!this.heap.allocations.has(address))this.heap.allocationLength(address,length);
    if(trim||address===this.inflateBuffer?.base)this.inflateBuffer=undefined;
    this.heap.free(address,length);this.convertedStrings.delete(address);this.syncHeap();
  }
  realloc(address: number,length: number,guest=false,oldLength?: number){
    this.readHeap();
    if(this.platformMemory.owns(address))throw new Error('MRP 不能 realloc 临时屏幕内存');
    if(address && address===this.framebuffer)throw new Error('MRP 不能 realloc 屏幕缓冲区');
    if(this.borrowedStrings?.has(address))throw new Error('MRP 不能 realloc 固定字符串');
    if(address===this.inflateBuffer?.base)this.inflateBuffer=undefined;
    const p=this.heap.realloc(address,length,guest,oldLength);this.syncHeap();return p;
  }
  syncHeap(){if(!this.memoryInfo)return;const {start,end,cells}=this.memoryInfo,left=this.heap.left;this.heap.writeNative();this.memoryInfo.minimum=Math.min(this.memoryInfo.minimum??left,left);for(const [offset,value] of [[0x1bc,left+this.heap.nativeBias],[0x21c,this.memoryInfo.minimum],[0x220,end-start-this.memoryInfo.minimum]] as const)this.cpu.u32(cells.get(offset)!,value);}

  cell(value=0){const p=this.allocate(4);if(!p)throw new Error('MRP 初始化内存不足');this.cpu.u32(p,value);return p;}
  putString(text: string,capacity=0,borrowed=false){
    const bytes=new TextEncoder().encode(text+'\0'),length=Math.max(capacity,bytes.length),prefix=borrowed?4:0,p=this.allocate(length+prefix);
    if(!p)throw new Error('MRP 内存不足');
    if(borrowed){this.cpu.u32(p,length);this.borrowedStrings??=new Map();this.borrowedStrings.set(p,length+prefix);}
    this.cpu.write(p+prefix,bytes);return p+prefix;
  }
  platformStatus(code: number, param: number) {
    switch(code){
      case 1001:return this.network.state(param);
      case 1205:return 1001; // The handset supports touch and physical keys.
      case 1206:return 1000; // Chinese, the first SDK language resource.
      case 1218:return 1001; // Virtual storage card present.
      case 1231:return this.files.handles.get(param)?.position??-1; // MR_GET_FILE_POS
      default:return -1;
    }
  }
  platformResult(name: string,bytes: Uint8Array<ArrayBuffer>,output: number,lengthOut: number,callbackOut: number){
    const c=this.cpu;
    if(!validPlatformOutputs(c,output,lengthOut,callbackOut))return -1;
    this.platformBuffers??=new Map();let buffer=this.platformBuffers.get(name);
    if(!buffer||buffer.length<bytes.length){
      const pointer=buffer?this.realloc(buffer.pointer,bytes.length):this.allocate(bytes.length);if(!pointer)return -1;
      buffer={pointer,length:bytes.length};this.platformBuffers.set(name,buffer);
    }
    c.write(buffer.pointer,bytes);c.u32(output,buffer.pointer);if(lengthOut)c.u32(lengthOut,bytes.length);if(callbackOut)c.u32(callbackOut,0);return 0;
  }
  findResult(handle: number,output: any,length: number){
    const name=this.files.findName(handle);if(name===null)return -1;
    const bytes=encodeMrpFilename(name);if(bytes.length>=length)return -1;
    this.cpu.write(output,Uint8Array.from([...bytes,0]));this.files.findAdvance(handle);return 0;
  }
  // mr_ferrno reports the last failed operation. The platform selects
  // the error numbers. Use ENOENT, EIO, EBADF and EINVAL for the VM volume.
  private fileResult(value:number,errno=5,failure=-1) {
    if(value===failure)this.fileError=errno;
    return value;
  }
  // SDK applications may cache the device dimensions before drawing. Probe
  // in isolation, without files, network, audio, input or persistence hooks.
  // Stop at the first LCD submission, never replay a live session.
  private bookEvent?:ReturnType<typeof openFreeBook>;
  private loading=false;
  private startup?:MrpStartupScreen;
  private startupSize?:{width:number;height:number};
  private async initialSize(bytes:Uint8Array<ArrayBuffer>,width:number,height:number,entry?:string){
    if(!this.wasm || bytes.length>1024*1024 || !this.package.files.has('game.ext'))return;
    const widths=mrpStripWidths(this.package.files,width);
    if(!widths.size)return;
    let probe:MrpVM|undefined;
    try{
      probe=new MrpVM(await ArmCpu.create(this.wasm,APP_RAM+EXTRA_RAM),{
        text:()=>({width:1,height:1,rgba:new Uint8Array(4)}),
      });
      probe.startup=new MrpStartupScreen(widths,height);
      await probe.load(bytes,{width,height,entry,filename:this.filename,start:this.startFile,autoResolution:false});
      for(const time of [250,500,750,1000]){
        if(probe.stopped || probe.cpu.instructions>4000000)break;
        await probe.tick(time);
      }
    }catch{
      // A failed or unsupported probe must not block normal startup.
    }finally{probe?.stop();}
    return probe?.startupSize;
  }
  async load(bytes: Uint8Array<ArrayBuffer>,{width,height,autoResolution,stores={},entry,filename='application.mrp',start='start.mr'}: {width?: number; height?: number; autoResolution?:boolean; stores?: Record<string, unknown>; entry?: string; filename?: string; start?: string}={}){
    this.filename=mrpPath(filename);this.startFile=mrpPath(start);bytes=new Uint8Array(bytes);this.packageBytes=bytes;this.package=await readMrp(bytes,{verifyCrc:false});for(const warning of this.package.warnings)this.log(warning);
    const automatic=autoResolution??(width===undefined&&height===undefined);
    const pak=readSplitPak(this.package.packageFilename,this.package.files,this.package.duplicates);
    const detected=automatic?mrpScreen(this.package,pak??null):undefined;
    width=detected?.width??width??240;
    height=detected?.height??height??320;
    if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width>640||height>640)throw new Error('MRP 屏幕尺寸无效');
    if(automatic&&!detected){
      const size=await this.initialSize(bytes,width,height,entry);
      if(size){
        width=size.width;height=size.height;
        this.log('MRP 自动适配 '+width+'x'+height+'（首帧画布）');
      }else this.screenProbe=new MrpScreenProbe(width,height);
    }
    this.width=width;this.height=height;
    this.metrics=mrpDisplayMetrics(width,height);
    this.cpu.setBigEndian(mrpBigEndian(this.package.platform,this.package.files));
    mapCmapLiterals(this.cpu,this.package.files,this.package.duplicates);
    const launch=resolveMrpEntry(this.package.files,this.startFile,entry);
    this.startFile=launch.start;
    const {script:scriptBytes,selected,ext}=launch;
    const script=scriptBytes?readMrScript(scriptBytes):null;
    if(launch.error)throw new Error(launch.error);
    const arena=this.engineMemory.start(Math.ceil((EXT_BASE+(ext?.length||0))/16)*16);
    if(ext)this.cpu.write(EXT_BASE,ext);
    this.convertedStrings.clear();
    this.heap=new Heap(this.cpu,arena.start,arena.end);
    this.table=RAM_BASE+0x1000;this.eventBuffer=RAM_BASE+0x2000;
    for(let offset=0;offset<0x400;offset+=4)this.cpu.u32(this.table+offset,TRAP_BASE+offset);
    if(ext){this.cpu.u32(EXT_BASE,this.table);this.cpu.u32(EXT_BASE+4,0);}
    this.framebuffer=this.allocate(width*height*2);if(!this.framebuffer)throw new Error('MRP 屏幕内存不足');
    this.displayList=new MrpDisplayList(this.cpu,this.framebuffer,width,height);
    const data=(offset: number,value: any)=>this.cpu.u32(this.table+offset,value);
    data(0x16c,this.cell(this.framebuffer));data(0x170,this.cell(width));data(0x174,this.cell(height));data(0x178,this.cell(16));
    this.screenCells=[0x16c,0x170,0x174,0x178].map(offset=>this.cpu.u32(this.table+offset));
    // Native SDKs keep their timer state in an internal pointer table.
    const internal=this.allocate(128);for(let p=4;p<128;p+=4)this.cpu.u32(internal+p,this.allocate(32));
    // The first internal pointer indexes built-in packages *A through *Z.
    // SDKs inspect the magic bytes directly even when a ROM slot is empty.
    const slots=this.allocate(26*4),emptyRom=this.allocate(26*256);
    for(let i=0;i<26;i++)this.cpu.u32(slots+i*4,emptyRom+i*256);
    this.rom=new MrpRom(this.cpu,slots,emptyRom);
    this.cpu.u32(internal,slots);
    data(0x5c,internal);this.statePointer=this.cpu.u32(internal+8);this.cpu.u32(this.statePointer,1);data(0x60,this.allocate(32));
    for(const offset of [0x17c,0x180,0x184,0x188,0x18c])data(offset,this.allocate(2048));
    // The final SDK bitmap slot (BITMAPMAX) describes the primary RGB565 LCD.
    // Flash reads this 16-byte descriptor instead of mr_getScreenInfo.
    const lcd=this.screenBitmap=this.cpu.u32(this.table+0x17c)+30*16;
    this.cpu.u16(lcd,width);this.cpu.u16(lcd+2,height);
    this.cpu.u32(lcd+4,width*height*2);this.cpu.u32(lcd+8,0);this.cpu.u32(lcd+12,this.framebuffer);
    data(0x190,this.putString(this.filename,128,true));data(0x194,this.putString(this.startFile,128,true));data(0x198,this.putString('',128,true));data(0x19c,this.putString('',128,true));
    for(const offset of [0x1a0,0x1a4,0x1b0,0x1b4,0x1b8,0x1bc,0x21c,0x220,0x22c,0x230,0x238,0x23c])data(offset,this.cell());
    data(0x1a8,this.cell(1));
    this.vibrationFlag=this.cell();
    data(0x1ac,this.vibrationFlag);
    this.setVibration(this.vibrationEnabled);
    data(0x1c0,this.allocate(4096));data(0x228,this.putString('',128,true));data(0x240,this.putString(selected||'',128,true));
    this.memoryInfo={start:this.heap.start,end:this.heap.end,cells:new Map([0x1b0,0x1b4,0x1b8,0x1bc,0x21c,0x220].map(offset=>[offset,this.cpu.u32(this.table+offset)]))};for(const [offset,value] of [[0x1b0,this.memoryInfo.start],[0x1b4,this.memoryInfo.end-this.memoryInfo.start],[0x1b8,this.memoryInfo.end]] as const)this.cpu.u32(this.memoryInfo.cells.get(offset)!,value);this.syncHeap();
    this.files=new MrpFiles(stores,(data: any)=>this.host.store?.(data),(message: string)=>this.log(message),this.host.resources);
    this.files.mount(this.filename,bytes);
    if(pak&&this.files.mountResource(pak))this.log('MRP 只读分块资源：'+pak.folder+'/'+pak.name);
    if(!this.files.hasResource('plugins/netpay.mrp') && needsSmsPlugin(this.package.files,this.package.duplicates) &&
       this.files.mountSmsPlugin(makeSmsPlugin(this.cpu.littleEndian)))
      this.log('MRP 已挂载本地模拟短信插件，不会发送真实短信');
    if(script){
      this.script=createMrScript(this);
      this.loading=true;
      try{await this.script.run(script);}finally{this.loading=false;}
      if(!launch.hasExtensions&&!this.wap&&!this.windows.top&&!this.editors.active)this.bookEvent=openFreeBook(this);
      if(!launch.hasExtensions&&!this.wap&&!this.windows.top&&!this.editors.active&&this.cpu.u32(this.statePointer)===1)
        await openScriptCatalogue(this);
      await this.files.flushCache();await this.settleRestart();this.redraw();return this.package;
    }
    this.loadingBase=EXT_BASE;
    const result=await this.invoke(EXT_BASE+8,[0]);
    if(result<0||!this.helper||!this.state)throw new Error('MRP EXT 初始化失败：未注册应用回调');
    this.loading=true;
    try{await this.callback(0);}finally{this.loading=false;}
    await this.files.flushCache();await this.settleRestart();this.redraw();return this.package;
  }
  // The worker supplies one monotonic time source from startup onwards.
  // Offline callers can instead advance time explicitly with tick(ms).
  get clock(): number {
    if (this.paused || this.stopped || !this.host.now) return this.clockBase;
    return this.clockBase + Math.floor(this.host.now() - this.clockStart);
  }
  set clock(value: number) {
    this.clockBase = value;
    this.clockStart = this.host.now?.() ?? 0;
  }
  private callStarted?: number;
  private elapsedClock(){
    // A manually driven clock still needs to advance inside a busy wait.
    if(this.host.now||this.callStarted===undefined)return this.clock;
    return this.clock+Math.floor(systemClock.monotonicMs()-this.callStarted);
  }
  private nativeServices(){
    // The next API call closes a pending glyph before any new writes.
    // Preserve that ordering and any SDK overrides or instrumentation.
    if(!this.services||!this.cpu.littleEndian||this.displayList?.glyph||
       this.api!==sdkApi||this.point!==sdkPoint||this.cpu.call!==sdkCall)return;
    this.services.setDisplay(this.table??0,this.framebuffer??0,this.width??0,this.height??0);
    return this.services;
  }
  async invoke(address: number,args: any[]){
    if(this.callStarted!==undefined)throw new Error('MRP 不允许重入 ARM 执行器');
    this.callStarted=systemClock.monotonicMs();
    try{return await this.cpu.call(address,args,(id: number)=>this.api(id*4),{
      services:()=>this.nativeServices(),recent:this.recent,loading:this.loading,budget:this.startup?4000000:undefined
    });}
    catch(e){throw new Error(((e instanceof Error ? e.message : String(e))||e)+'；最近接口：'+this.recent.join(' → '),{cause:e});}
    finally{this.inflateBuffer=undefined;if(!this.host.now)this.clock=this.elapsedClock();this.callStarted=undefined;}
  }
  callback(code: number,input=0,length=0){if(this.stopped)return Promise.resolve(0);return this.invoke(this.helper,[this.state,code,input,length,0,0]);}
  async settleRestart(){
    if(this.stopped||this.cpu.u32(this.statePointer)!==3)return;
    if(this.startup)throw new Error('MRP 采样不跨包');
    if((this.restartDepth||0)>=8)throw new Error('MRP 跨包启动链超过上限');
    // Restart only after ARM and its script callback have fully returned. No
    // CPU reentry and no old native pointers survive into the new application.
    if(this.cpu.busy)throw new Error('MRP 不能在原生回调中重启');
    const request=this.string(this.cpu.u32(this.table+0x190));
    const start=mrpPath(this.string(this.cpu.u32(this.table+0x194)));
    const bytes=await this.files.readResource(request);
    if(this.stopped)return;
    const filename=this.files.resolve(request);
    if(!bytes?.length)throw new Error('MRP 请求启动的依赖包缺失或为空：'+filename);
    for(const id of [1,2,3])this.host.audio?.({action:'close',id,serial:++this.audioSerial});
    this.wap?.close();
    this.network.close();this.sms.stop();this.editors.clear();
    this.cancelVibration();
    const {host,width,height,clock,audioSerial,nextEditorId,vibrationEnabled}=this,stores=this.files.data,depth=(this.restartDepth||0)+1;
    const cpu=new ArmCpu({exports:this.cpu.exports},this.cpu.size);
    for(const key of Object.keys(this) as (keyof this)[])if(typeof this[key]!=='function')delete this[key];
    Object.assign(this,new MrpVM(cpu,host));this.editors.vm=this;this.restartDepth=depth;this.clock=clock;this.audioSerial=audioSerial;this.nextEditorId=nextEditorId;
    this.log('MRP 启动内嵌应用：'+filename);
    this.setVibration(vibrationEnabled);
    await this.load(bytes,{width,height,stores,filename,start});
  }
  // Games that poll a key state once per frame can miss a complete tap
  // between timers. Defer only the key-up, at most through the next frame.
  // Keep raw event() available for SDK events and system UI.
  async key(key: number, pressed: boolean) {
    if (this.stopped || this.paused) return;
    const tracked = this.frameKeys.get(key);
    if (!pressed && tracked) {
      tracked.released = true;
      await this.flushKeys();
      return;
    }
    if (pressed) {
      if (tracked && !tracked.released) return;
      // A second press must not overtake a real release from a previous tap.
      const current = this.frameKeys;
      await this.flushKeys(true);
      if (this.stopped || this.frameKeys !== current) return;
      if (this.frameLoop && this.timerDue !== null && this.timerDue <= this.clock + 100 &&
          !this.wap && !this.windows.top && !this.editors.active &&
          Number.isInteger(key) && key >= 0 && key <= 30)
        this.frameKeys.set(key,{until:this.clock+100,released:false,sampled:false});
    }
    await this.event(pressed ? 0 : 1,key,0);
  }
  private async flushKeys(force = false) {
    const current = this.frameKeys;
    for (const [key,state] of current) {
      if (!force && !state.sampled && this.clock < state.until && this.timerDue !== null && this.timerDue <= state.until) continue;
      if (!state.released) { state.sampled = true; continue; }
      current.delete(key);
      this.keyOwners.delete(key);
      // Pair with the original guest press, even if the frame just opened
      // a dialog. Never turn a pending release into a dialog confirmation.
      await this.guestEvent(1,key,0);
      if (this.stopped || this.frameKeys !== current) return;
    }
  }
  async event(type: number,a=0,b=0){
    if(this.paused||this.stopped||this.editors.active&&[0,1,2,3,12].includes(type))return;
    // Never let a held softkey select an overlay that was opened or
    // refreshed after the press. Raw releases without a press are valid.
    const owner=this.wap??this.windows.top??this;
    if(type===0&&Number.isInteger(a)&&a>=0&&a<=30){
      this.keyOwners.set(a,owner);
    }else if(type===1){
      const held=this.keyOwners.get(a);
      this.keyOwners.delete(a);
      if(held&&held!==owner){
        if(held===this)await this.guestEvent(type,a,b);
        return;
      }
    }else if(type===2){
      this.pointerOwner=owner;
    }else if(type===3||type===12){
      const pressed=this.pointerOwner;
      if(type===3)this.pointerOwner=undefined;
      if(pressed&&pressed!==owner)return;
    }
    if(this.wap&&[0,1,2,3,12].includes(type)){
      if(this.wap.input(this,type,a,b)){this.wap.close();this.wap=undefined;this.redraw();}
      return;
    }
    if(this.dialog&&[0,1,2,3,12].includes(type)){
      const choice=this.dialog.input(this,type,a,b);
      if(choice===null)return;
      type=6;a=choice;b=0;
    }else if(this.menus.active&&[0,1,2,3,12].includes(type)){
      const choice=this.menus.input(this,type,a,b);
      if(!choice)return;
      [type,a]=choice;b=0;
    }
    await this.guestEvent(type,a,b);
  }
  private async guestEvent(type: number,a: number,b: number){
    if(this.bookEvent)return this.bookEvent(type,a);
    if(this.script)await this.script.event('dealevent',[type,a,b,0]);
    else{this.cpu.u32(this.eventBuffer,type);this.cpu.u32(this.eventBuffer+4,a);this.cpu.u32(this.eventBuffer+8,b);await this.callback(1,this.eventBuffer,12);}
    await this.settleRestart();
  }
  async tick(now?: number){
    if(this.paused||this.stopped)return;
    if(now!==undefined&&now>this.clock)this.clock=now;
    this.wap?.tick(this);
    const network=this.network;
    // One requested result per tick, after the sending callback has returned.
    // A handler may enqueue another SMS, exit or start a different package.
    if(this.sms.takeResult()){
      await this.guestEvent(MR_SMS_RESULT,0,0);
      if(network!==this.network||this.stopped)return;
    }
    for(const cb of network.callbacks.splice(0)){
      if(network!==this.network||this.stopped)return;
      if(cb.generation!==network.generation)continue;
      const saved=this.cpu.reg(9);this.cpu.reg(9,cb.staticBase);
      try{await this.invoke(cb.address,[cb.value]);}finally{this.cpu.reg(9,saved);}
      await this.settleRestart();
    }
    if(network!==this.network||this.stopped)return;
    const script=this.script, deadline=this.clock;
    // Snapshot once. The first callback may replace or cancel later entries.
    const timers=[...this.scriptTimers||[]].sort((a,b)=>a[1].due-b[1].due);
    for(const [id,timer] of timers){
      if(deadline<timer.due)break;
      if(this.scriptTimers.get(id)!==timer)continue;
      this.scriptTimers.delete(id);if(!this.script.globals.has(timer.callback))throw new Error('MRP 脚本定时回调不存在：'+timer.callback);
      await this.script.event(timer.callback);await this.settleRestart();if(this.stopped||this.script!==script)return;
    }
    const sample = this.timerDue!==null && deadline>=this.timerDue;
    if(sample){
      this.timerDue=null;this.presented=false;
      if(this.script)await this.script.event('dealtimer');else await this.callback(2);
      await this.settleRestart();
      if(network!==this.network||this.stopped)return;
      this.frameLoop=this.presented;
    }
    if(this.frameKeys.size)await this.flushKeys(sample);
  }
  async pause(){
    if(this.paused||this.stopped)return;
    for(const state of this.frameKeys.values())state.released=true;
    await this.flushKeys(true);
    if(this.stopped)return;
    if(this.script)await this.script.event('suspend');else await this.callback(4);
    await this.settleRestart();
    if(this.stopped)return;
    this.menus.cancelPress();
    this.dialog?.cancelPress();
    this.wap?.cancelPress();
    this.clockBase=this.clock;
    this.paused=true;
    this.cancelVibration();
    this.cpu.u32(this.statePointer,2);
  }
  async resume(){
    if(!this.paused||this.stopped)return;
    this.clockStart=this.host.now?.()??0;
    this.paused=false;
    this.cpu.u32(this.statePointer,1);
    if(this.script)await this.script.event('resume');else await this.callback(5);
    await this.settleRestart();
    if(!this.stopped)await this.editors.drain();
  }
  stop(){
    if(this.stopped)return;
    this.clockBase=this.clock;
    this.timerDue=null;
    this.frameKeys.clear();
    this.keyOwners.clear();
    this.pointerOwner=undefined;
    this.windows.clear();
    this.scriptTimers?.clear();
    this.wap?.close();this.wap=undefined;
    this.network.close();
    this.sms.stop();
    this.editors.clear();
    if(this.statePointer)this.cpu.u32(this.statePointer,4);
    this.stopped=true;
    this.cancelVibration();
    this.engineMemory.close();
    this.cpu.stopped=true;
  }
  openDialog(kind: 'text' | 'dialog', title: string, text: string, type: number) {
    return this.windows.open(this,kind,title,text,type);
  }
  closeDialog(kind: 'text' | 'dialog', id: number) {
    return this.windows.release(this,kind,id);
  }
  redraw(){
    if(!this.framebuffer||this.stopped)return;
    this.displayList.sync();
    const system=this.wap?.model()??this.dialog?.model()??this.menus.model(this);
    // A host with the handset renderer consumes the model directly. Do not
    // rasterize the same system page again, or copy a hidden guest screen.
    if(system&&this.host.lcdPages===true){
      this.host.frame?.({width:this.width,height:this.height,system,drawings:[],texts:[]});
      return;
    }
    if(!system && this.visibleLcd){
      // The SDK still clears the entire physical LCD. Its cached pitch
      // remains valid. Pack only visible scanlines for display and export.
      const {width,height}=this.visibleLcd;
      const source=this.cpu.read(this.framebuffer,this.width*height*2);
      const bytes=new Uint8Array(width*height*2);
      for(let y=0;y<height;y++){
        const start=y*this.width*2;
        bytes.set(source.subarray(start,start+width*2),y*width*2);
      }
      // Edge-crossing patches are already rasterized. Replaying them with
      // their original background dimensions would overwrite the next row.
      const drawings=this.displayList.snapshot().filter(({rect:[x,y,w,h]})=>x+w<=width && y+h<=height);
      const rgba=rgb565Rgba(bytes,this.cpu.littleEndian);
      this.host.frame?.({width,height,rgba,drawings,texts:drawings.filter(r=>r.kind==='text')});
      return;
    }
    const rgba=system?new Uint8ClampedArray(this.width*this.height*4):
      rgb565Rgba(this.cpu.read(this.framebuffer,this.width*this.height*2),this.cpu.littleEndian);
    if(system)rasterSystemPage(this,rgba,system);
    const drawings=system?[]:this.displayList.snapshot();
    this.host.frame?.({width:this.width,height:this.height,rgba,drawings,texts:drawings.filter((r)=>r.kind==='text'),system});
  }
  nextRandom(){this.random=((this.random||12345)*1664525+1013904223)>>>0;return this.random>>>1;}
  presentScript(x:number,y:number,w:number,h:number){
    if(this.screenProbe && !this.windows.top && !this.wap && !this.editors.active){
      const size=this.screenProbe.scriptFrame(x,y,w,h);
      if(size)this.visibleLcd=size.width===this.width && size.height===this.height?undefined:size;
    }
    this.redraw();
  }
  private observeScreen(pointer: number, x: number, y: number, w: number, h: number) {
    const probe = this.screenProbe, cells = this.screenCells;
    if (!probe || !cells) return;
    // Only follow the VM's own initialized LCD fields. Never write through
    // an application-supplied pointer or resize for an offscreen surface.
    const cpu = this.cpu;
    if (pointer !== this.framebuffer || this.wap || this.dialog || this.menus.active || this.editors.active ||
        cells.some((p,i) => cpu.u32(this.table + 0x16c + i*4) !== p) ||
        cpu.u32(cells[0]) !== pointer || cpu.u32(cells[1]) !== this.width ||
        cpu.u32(cells[2]) !== this.height || cpu.u32(cells[3]) !== 16) {
      probe.present(-1,-1,0,0);
      return;
    }
    const next = probe.present(x,y,w,h,this.displayList.records);
    if (!next) return;
    if(next.keepStride){
      this.visibleLcd={width:next.width,height:next.height};
      this.log('MRP 自动适配 '+next.width+'x'+next.height+'（保留原画布行宽）');
      return;
    }
    if(this.visibleLcd){
      this.visibleLcd=undefined;
      return;
    }
    // SDK rectangles use the previous LCD stride until this presentation.
    // Compact the transition frame once. Raw RGB565 uploads are already packed.
    if(next.sdkFill && next.width<this.width){
      for(let row=1;row<next.height;row++){
        const pixels=cpu.read(pointer+row*this.width*2,next.width*2);
        cpu.write(pointer+row*next.width*2,pixels.slice());
      }
    }
    const lcd=this.screenBitmap;
    if(lcd && cpu.u32(lcd+12)===pointer && cpu.u16(lcd)===this.width && cpu.u16(lcd+2)===this.height){
      cpu.u16(lcd,next.width);cpu.u16(lcd+2,next.height);
    }
    this.width = next.width;
    this.height = next.height;
    cpu.u32(cells[1], this.width);
    cpu.u32(cells[2], this.height);
    this.displayList = new MrpDisplayList(cpu, pointer, this.width, this.height);
    this.log('MRP 自动适配 '+this.width+'x'+this.height+'（连续整屏填充与刷新）');
  }
  // SDK drawing primitives use *mr_screenBuf and the current dimensions.
  // mr_drawBitmap still presents to the physical LCD. Games redirect these
  // cells to compose a background off screen before showing it.
  private sdkTarget(): DrawTarget {
    if (!this.table) return this;
    const c = this.cpu;
    const field = (offset: number) => c.u32(c.u32(this.table + offset));
    const framebuffer = field(0x16c), width = field(0x170), height = field(0x174);
    if (field(0x178) !== 16 || !width || !height || width > 640 || height > 640)
      throw new Error('MRP 绘图画布尺寸或色深无效');
    if (framebuffer === this.framebuffer && width === this.width && height === this.height) return this;
    this.checkScreenSpan(framebuffer, width * height * 2);
    return {framebuffer,width,height};
  }
  private checkScreenSpan(framebuffer: number, size: number) {
    this.cpu.range(framebuffer, size);
    const check = (start: number, length: number) => {
      if (framebuffer < start + length && framebuffer + size > start &&
          (framebuffer < start || framebuffer + size > start + length))
        throw new Error('MRP 绘图超出屏幕缓冲区');
    };
    check(this.framebuffer, this.lcdBytes);
    this.platformMemory.checkDrawing(check);
  }
  point(x: number,y: number,color: number,target: DrawTarget=this){if(x>=0&&x<target.width&&y>=0&&y<target.height)this.cpu.u16(target.framebuffer+(y*target.width+x)*2,color);}
  rectangle(x: number,y: number,w: number,h: number,color: number,target: DrawTarget=this){
    if(target===this){
      this.startup?.fill(x,y,w,h);
      this.screenProbe?.fill(x,y,w,h);
    }
    const record=target===this && this.displayList.prepare({kind:'rect',x,y,width:w,height:h,color:rgb565Css(color)},x,y,w,h);
    for(let yy=Math.max(0,y);yy<Math.min(target.height,y+h);yy++)for(let xx=Math.max(0,x);xx<Math.min(target.width,x+w);xx++)this.point(xx,yy,color,target);
    if(target===this)this.displayList.commit(record,true);
  }
  character(code: number,widthPointer: number,heightPointer: number){
    const width=mrpGlyphWidth(code,this.metrics),height=code<128?this.metrics.EnglishHigh:this.metrics.ChineseHigh,c=this.cpu;
    c.u32(widthPointer,width);c.u32(heightPointer,height);
    this.glyphs??=new Map();const cached=this.glyphs.get(code);
    if(cached){
      if(c.read(cached.ptr,cached.bits.length).every((v,i: string|number)=>v===cached.bits[i]))this.displayList.trackGlyph(String.fromCharCode(code),cached.bits,width,height,cached.ascent);
      return cached.ptr;
    }
    if(!this.host.text)throw new Error('MRP 字符位图服务不可用');
    if(this.glyphs.size>=4096)throw new Error('MRP 字符缓存超过上限');
    const glyph=this.host.text(String.fromCharCode(code),height),bits=new Uint8Array(width*height/8);
    // The guest SDK consumes each byte least-significant bit first. Reversing
    // this order mirrors each eight-pixel group in software-rendered text.
    for(let y=0;y<Math.min(height,glyph.height);y++)for(let x=0;x<Math.min(width,glyph.width);x++)if(glyph.rgba[(y*glyph.width+x)*4+3]>=128)bits[(y*width+x)>>3]|=1<<((y*width+x)&7);
    const ptr=this.allocate(bits.length);if(!ptr)return 0;c.write(ptr,bits);this.glyphs.set(code,{ptr,bits,ascent:glyph.ascent});
    this.displayList.trackGlyph(String.fromCharCode(code),bits,width,height,glyph.ascent);return ptr;
  }
  bitmap(address: number,x: number,y: number,w: number,h: number,rop: number,transparent: number,sx: number,sy: number,stride: number,target: DrawTarget=this,orientation?:Orientation){
    if(!Number.isInteger(rop)||rop<0||rop>9)throw new Error('MRP 未支持的位图操作：'+rop);
    if(!w||!h)return;
    // SDK digit atlases may encode the same linear offset with a negative column.
    if(stride>0&&sx<0&&sy>=0){
      const offset=sy*stride+sx;
      if(offset>=0){
        sx=offset%stride;sy=Math.floor(offset/stride);
        if(sx+w>stride)throw new Error('MRP 位图源尺寸无效');
      }
    }
    // Some SDKs pass the destination clip width for a narrower source strip.
    // Clip to the source row and keep the destination aligned with its pixels.
    if(stride<=0||sy<0||sx>=stride||sx+w<=0)throw new Error('MRP 位图源尺寸无效');
    if(sx<0){x-=sx;w+=sx;sx=0;}
    w=Math.min(w,stride-sx);
    if(target===this && !orientation && this.screenProbe){
      this.screenProbe.bitmap(x,y,w,h);
      if(this.screenProbe.centeredOrigin){x+=this.width>>1;y+=this.height>>1;}
    }
    const c=this.cpu;c.range(address,((sy+h-1)*stride+sx+w)*2);
    const left=Math.max(0,x),top=Math.max(0,y),width=Math.max(0,Math.min(target.width,x+w)-left),height=Math.max(0,Math.min(target.height,y+h)-top);
    if(!width||!height)return;
    // Retain the same sprite when it scrolls through an LCD edge. Only
    // source-copy and transparent-copy have independent offscreen pixels.
    // Keep large blits and destination-dependent ROPs on the clipped path.
    const masked=rop===6||rop===8||rop===9;
    const whole=target===this&&(rop===2||rop===6)&&(width!==w||height!==h)&&w*h<=256*1024;
    const rw=whole?w:width,rh=whole?h:height,rx=whole?x:left,ry=whole?y:top;
    const record=target===this && this.displayList.prepare({kind:'bitmap',x:rx,y:ry,width:rw,height:rh,rgba:new Uint8ClampedArray(rw*rh*4)},left,top,width,height);
    if(whole&&record){
      for(let yy=0;yy<h;yy++)for(let xx=0;xx<w;xx++){
        const color=c.u16(address+((sy+yy)*stride+sx+xx)*2);
        if(rop===2||color!==transparent)writeRgb565(record.rgba,(yy*w+xx)*4,color);
      }
    }
    for(let yy=top;yy<top+height;yy++)for(let xx=left;xx<left+width;xx++){
      const src=c.u16(address+((sy+yy-y)*stride+sx+xx-x)*2),dest=target.framebuffer+(yy*target.width+xx)*2,old=c.u16(dest);let color=src;
      if(masked&&src===transparent)continue;
      if(rop===0)color=src|old;else if(rop===1)color=src^old;else if(rop===3||rop===9)color=~src;
      else if(rop===4)color=old|~src;else if(rop===5)color=old&~src;else if(rop===7)color=old&src;
      else if(rop===8)color=gray565(src);
      c.u16(dest,color);
      if(record&&!whole)writeRgb565(record.rgba,((yy-top)*width+xx-left)*4,color);
    }
    if(record&&orientation&&rw===w&&rh===h)orientRecord(record,orientation);
    if(target===this)this.displayList.commit(record,!masked);
  }
  transformBitmap(source:number,destination:number,w:number,h:number,matrix:number,transparent:number){
    const cpu=this.cpu;
    const descriptor=(p:number)=>({p:cpu.u32(p),w:cpu.u16(p+4),h:cpu.u16(p+6),x:cpu.u16(p+8),y:cpu.u16(p+10)});
    const src=descriptor(source),dst=descriptor(destination);
    const values={a:s16(cpu.u16(matrix)),b:s16(cpu.u16(matrix+2)),c:s16(cpu.u16(matrix+4)),
      d:s16(cpu.u16(matrix+6)),rop:cpu.u16(matrix+8)};
    if(!w||!h)return;
    this.checkScreenSpan(src.p,src.w*src.h*2);
    this.checkScreenSpan(dst.p,dst.w*dst.h*2);
    const lcd=dst.p===this.framebuffer&&dst.w===this.width&&dst.h===this.height;
    transformRegion(cpu,src,dst,w,h,values,transparent,lcd?this.displayList:undefined);
  }
  checkBitmap(pointer:number,rect:Rect,key:number,background:number,target:DrawTarget=this){
    if(!rect.width||!rect.height)return 0;
    this.checkScreenSpan(pointer,rect.width*rect.height*2);
    return bitmapCheck(this.cpu,target,pointer,rect,key,background);
  }
  contrast(rect:Rect,r:number,g:number,b:number,target:DrawTarget=this){
    adjustContrast(this.cpu,target,rect,r,g,b);
  }
  drawTextEx(text:string,x:number,y:number,rect:Rect,color:number,flags:number,target:DrawTarget=this){
    return layoutText(text,x,y,rect,!!(flags&2),target,
      (line,px,py,clip)=>this.drawText(line,px,py,color,target,clip),this.metrics);
  }
  drawText(text: string,x: number,y: number,color: number,target: DrawTarget=this,clip?:Rect){
    if(!this.host.text)throw new Error('MRP 中文/文字绘制服务不可用');
    // Extended text lays out fixed cells. Preserve those origins in both
    // the RGB565 raster and the high-resolution display replay.
    const advances=clip?new Uint8Array(text.length):undefined;
    if(advances)for(let i=0;i<text.length;i++)advances[i]=mrpGlyphWidth(text.charCodeAt(i),this.metrics);
    if(target===this && !clip && this.screenProbe?.centeredOrigin){x+=this.width>>1;y+=this.height>>1;}
    const glyph=this.host.text(text,this.metrics.ChineseHigh,advances);
    const area=intersectRect(clip??lcdBounds(target),{x,y,width:glyph.width,height:glyph.height});
    if(!area.width||!area.height)return;
    const record=target===this && this.displayList.prepare({kind:'text',text,x,y,advances,color:rgb565Css(color),font:mrpFont(this.metrics.ChineseHigh)},area.x,area.y,area.width,area.height);
    for(let yy=area.y;yy<area.y+area.height;yy++)for(let xx=area.x;xx<area.x+area.width;xx++)
      if(glyph.rgba[((yy-y)*glyph.width+xx-x)*4+3]>=128)this.point(xx,yy,color,target);
    if(target===this)this.displayList.commit(record);
  }
  formatted(format: string,argStart: number){
    return formatMrp(format,argStart,this.cpu,(address,limit)=>this.rawString(address,limit));
  }
  async api(offset: number){
    if(this.displayList?.glyph)this.displayList.sync();
    const c=this.cpu,a=(n: number)=>c.argument(n),p=a(0),q=a(1),r=a(2),s=a(3);
    this.recent.push('0x'+offset.toString(16));if(this.recent.length>8)this.recent.shift();
    switch(offset){
      case 0x00:return this.allocate(p,true);
      case 0x04:
        if(this.borrowedRecord(p,q))this.readHeap();
        // mrc_free subtracts a size word even for headerless mr_readFile
        // results. Look up the live resource, never free the preceding word.
        else if(this.heap.resourceSize(p+4)!==undefined && !this.heap.allocations.has(p) &&
                ((c.u32(p)+4)>>>0)===q)this.free(p+4,this.heap.resourceSize(p+4));
        else if(q>0 && this.heap.guestSize(p-8)===q+8 && c.u32(p-8)===q && c.u32(p-4)===0 &&
                [...this.package.files.values()].some(bytes=>bytes.length===q && c.read(p,q).every((b,i)=>bytes[i]===b)))
          this.free(p-8,q+8);
        else this.free(p,q);
        return 0;
      case 0x08:return this.realloc(p,r,true,q);
      case 0x0c:case 0x10:if(r)c.write(p,c.read(q,r).slice());return p;
      case 0x14:{const b=this.rawString(q).slice();c.write(p,b);c.fill(p+b.length,0,1);return p;}
      case 0x18:{const b=this.rawString(q,r).slice();c.fill(p,0,r);c.write(p,b);return p;}
      case 0x1c:case 0x20:{const start=this.rawString(p).length,source=this.rawString(q,offset===0x20?r:65536).slice();c.write(p+start,source);c.fill(p+start+source.length,0,1);return p;}
      case 0x24:{const left=c.read(p,r),right=c.read(q,r);for(let i=0;i<r;i++)if(left[i]!==right[i])return left[i]-right[i];return 0;}
      case 0x28:case 0x2c:case 0x30:{
        const n=offset===0x2c?r:65536;
        for(let i=0;i<Math.min(n,65536);i++){
          const x=c.read(p+i,1)[0],y=c.read(q+i,1)[0];
          if(x!==y||!x){if(offset===0x28)c.compared(i+1);return x-y;}
        }
        if(n>=65536)throw new Error('MRP 字符串超过长度限制');
        return 0;
      }
      case 0x34:{const i=c.read(p,r).indexOf(q&255);return i<0?0:p+i;}
      case 0x38:
        if(p===this.framebuffer){
          if(r>this.lcdBytes)throw new Error('MRP 清屏范围超过画布，请使用自动适配或调整分辨率');
          this.screenProbe?.clear(r);
        }
        if(r)c.fill(p,q&255,r);return p;
      case 0x3c:return this.rawString(p).length;
      case 0x40:{const hay=String.fromCharCode(...this.rawString(p)),needle=String.fromCharCode(...this.rawString(q)),i=hay.indexOf(needle);return i<0?0:p+i;}
      case 0x44:{const value=this.formatted(binaryString(this.rawString(q)),2),bytes=binaryBytes(value+'\0');c.write(p,bytes);return bytes.length-1;}
      case 0x48:return parseInt(this.string(p),10)|0;
      case 0x4c:{
        const text=String.fromCharCode(...this.rawString(p));let i=0,negative=false,radix=r,value=0,overflow=false;
        if(radix!==0&&(radix<2||radix>36)){if(q)c.u32(q,p);return 0;}
        while(/[ \t\r\n\v\f]/.test(text[i]||'!'))i++;
        if(text[i]==='-'||text[i]==='+')negative=text[i++]==='-';
        if((radix===0||radix===16)&&/^0x[0-9a-f]/i.test(text.slice(i))){radix=16;i+=2;}
        if(!radix)radix=text[i]==='0'?8:10;
        const start=i;
        for(;i<text.length;i++){const digit='0123456789abcdefghijklmnopqrstuvwxyz'.indexOf(text[i].toLowerCase());if(digit<0||digit>=radix)break;value=value*radix+digit;if(value>0xffffffff){overflow=true;value=0xffffffff;}}
        if(q)c.u32(q,p+(i===start?0:i));return overflow?0xffffffff:(negative?-value:value)>>>0;
      }
      case 0x50:return this.nextRandom();
      case 0x64:{if(this.helper)throw new Error('MRP 重复注册 EXT 回调');c.range(p&~1,2);const state=this.allocate(q);if(!state)return -1;this.helper=p;this.state=state;c.u32(this.loadingBase+4,state);return 0;}
      case 0x68:this.log(gbk.decode(binaryBytes(this.formatted(binaryString(this.rawString(p)),1))));return 0;
      case 0x6c:return this.engineMemory.get(p,q);
      case 0x70:return this.engineMemory.release(p,q);
      case 0x74:{
        const x=s16(q),y=s16(r),w=s&65535,h=a(4)&65535;
        if(this.startup){
          if(p===this.framebuffer)this.startupSize=this.startup.present(x,y,w,h);
          throw new Error('MRP 首帧采样结束');
        }
        // mr_drawBitmap receives a packed w*h RGB565 image. Only the
        // physical LCD pointer itself represents a refresh in place.
        if(p!==this.framebuffer&&w&&h){
          this.checkScreenSpan(p,w*h*2);
          this.bitmap(p,x,y,w,h,2,0,0,0,w);
        }
        this.observeScreen(p,x,y,w,h);
        this.presented=true;this.redraw();return 0;
      }
      case 0x78:return this.character(p&65535,r,s);
      case 0x7c:this.timerDue=this.elapsedClock()+Math.max(1,p&65535);return 0;
      case 0x80:this.timerDue=null;return 0;
      case 0x84:return this.elapsedClock()>>>0;
      case 0x88:{const d=new Date(systemClock.wallMs());c.fill(p,0,8);c.u16(p,d.getFullYear());c.write(p+2,Uint8Array.of(d.getMonth()+1,d.getDate(),d.getHours(),d.getMinutes(),d.getSeconds()));return 0;}
      case 0x8c:c.fill(p,0,64);c.write(p,new TextEncoder().encode('000000000000000'));c.write(p+16,new TextEncoder().encode(simProfile.imsi));c.write(p+32,new TextEncoder().encode('Retro'));c.write(p+40,new TextEncoder().encode('Browser'));c.u32(p+48,2000);return 0;
      case 0x90:if(this.startup)throw new Error('MRP 采样不等待');if(p>60000)throw new Error('MRP 休眠超过上限');await new Promise(resolve=>setTimeout(resolve,p));return 0;
      case 0x94:return this.platformStatus(p,q);
      case 0x98:{
        if(p===3001||p===3002||p===3010)
          return this.images.call(this,p,q,r,s,p===3001?a(4):0,p===3001?a(5):0,
            ()=>this.sdkTarget(),(ptr,size)=>this.checkScreenSpan(ptr,size));
        if(p===1001||p===1012||p===1014)return q ? -1 : this.platformMemory.allocate(this,p,r,s,a(4),a(5));
        if(p===1002||p===1013||p===1015)return this.platformMemory.release(this,p,q,r);
        if(p===1201)return q||r||!s ? -1 : this.platformResult('font',mrpFontMetrics(c.littleEndian,this.metrics),s,a(4),a(5));
        if(p===1207){
          // MR_UCS2GB returns an SDK-owned string: mrc_free reads its length
          // from the preceding word. It must not share a platform query cache.
          if(r>65536||r%2||r&&!q||!s)return -1;
          const lengthOut=a(4),callbackOut=a(5);c.range(s,4);if(lengthOut)c.range(lengthOut,4);if(callbackOut)c.range(callbackOut,4);
          const input=r?c.read(q,r):new Uint8Array();let bytes;
          try{bytes=encodeMrpFilename(new TextDecoder('utf-16be',{fatal:true}).decode(input).split('\0',1)[0]+'\0');}catch{return -1;}
          const pointer=this.allocate(bytes.length+8);if(!pointer)return -1;
          this.convertedStrings.set(pointer,bytes.length);
          c.u32(pointer,bytes.length+4);
          c.u32(pointer+4,bytes.length);c.write(pointer+8,bytes);c.u32(s,pointer+8);if(lengthOut)c.u32(lengthOut,bytes.length);if(callbackOut)c.u32(callbackOut,0);return 0;
        }
        if(p===1204||p===1305){
          if(r>2048||r&&!q)return -1;
          const input=r?gbk.decode(c.read(q,r)).replace(/\0$/,''):'';
          if(p===1204){
            // 'Y' queries the current directory; it is not a drive letter.
            if(input==='Y')return this.platformResult('directory',encodeMrpFilename(this.files.currentDirectory+'\0'),s,a(4),a(5));
            return this.files.changeDirectory(input);
          }
          if(input&&!/^c:?$/i.test(input))return -1;
          const {total,free}=this.files.diskSpace,bytes=new Uint8Array(16),v=new DataView(bytes.buffer);
          // T_DSM_DISK_INFO: counts multiplied by their units yield bytes.
          [total,1,free,1].forEach((value,i)=>v.setUint32(i*4,value,c.littleEndian));
          return this.platformResult('disk',bytes,s,a(4),a(5));
        }
        if(p!==1307||q||r||!s)return -1;
        const lengthOut=a(4),callbackOut=a(5);
        c.range(s,4);if(lengthOut)c.range(lengthOut,4);if(callbackOut)c.range(callbackOut,4);
        // MR_GET_SIM_INFO: legacy callers read the slot count at byte 0,
        // followed by two aligned slot IDs. Expose one virtual slot (ID 0)
        // with HTTP enabled, or no slots offline; never real SIM identities.
        if(!this.simInfo){this.simInfo=this.allocate(12);if(!this.simInfo)return -1;}
        c.fill(this.simInfo,0,12);c.u32(this.simInfo,this.network.enabled?1:0);
        c.u32(s,this.simInfo);if(lengthOut)c.u32(lengthOut,12);if(callbackOut)c.u32(callbackOut,0);
        return 0;
      }
      case 0x9c:return this.fileError;
      case 0xa0:{
        const name=this.string(p),fd=await this.files.open(name,q);
        return this.fileResult(fd,!fd&&this.files.info(name)===8?2:5,0);
      }
      case 0xa4:return this.fileResult(this.files.close(p),9);
      case 0xa8:
      case 0xb8:{
        const name=this.string(p);
        await this.files.prepareResource(name);
        return offset===0xa8?this.fileResult(this.files.info(name),2,8):this.fileResult(this.files.length(name),2);
      }
      case 0xac:return this.fileResult(await this.files.write(p,c.read(q,r).slice(),this.loading),this.files.handles.get(p)?.write?5:9);
      case 0xb0:{
        const handle=this.files.handles.get(p);
        if(!handle?.read)return this.fileResult(-1,9);
        if(!r)return 0;
        c.range(q,r);
        const offset=handle.position,bytes=this.files.read(p,r);
        if(!bytes)return this.fileResult(-1);
        c.write(q,bytes);
        if(this.files.isSystemFont(handle.mounted))c.fontRead(offset,bytes.length);
        if(handle.mounted && handle.name===this.filename){
          const member=this.package.gzipMembers.get(offset);
          if(member && bytes.length===member.size){
            c.compressedRead(member.expanded,offset);
            if(this.heap)this.inflateBuffer=MrpInflateBuffer.identify(this.heap,q,member.size,member.data);
          }
        }
        return bytes.length;
      }
      case 0xb4:return this.fileResult(this.files.seek(p,q|0,r),this.files.handles.has(p)?22:9);
      case 0xc0:return this.fileResult(await this.files.rename(this.string(p),this.string(q)));
      case 0xbc:return this.fileResult(await this.files.remove(this.string(p)));
      case 0xc4:return this.fileResult(await this.files.mkdir(this.string(p)));
      case 0xc8:return this.fileResult(await this.files.remove(this.string(p),true));
      case 0xcc:{
        if(!p||!r)return this.fileResult(-1,22);c.range(q,r);const handle=this.files.findStart(this.string(p));if(handle<0)return this.fileResult(-1,2);
        try{if(this.findResult(handle,q,r)===0)return handle;}catch(e){this.files.findStop(handle);throw e;}
        this.files.findStop(handle);return this.fileResult(-1,22);
      }
      case 0xd0:if(!r)return this.fileResult(-1,22);c.range(q,r);return this.fileResult(this.findResult(p,q,r),this.files.searches.has(p)?2:9);
      case 0xd4:return this.fileResult(this.files.findStop(p),9);
      case 0xd8:this.stop();this.host.exited?.({reason:'mr_exit',status:0});return 0;
      case 0xdc:return (p|0)>0?this.shake(p|0):-1;
      case 0xe0:return this.shake(0);
      case 0xe4:{if(p>2){this.log('MRP 暂不支持此声音格式：'+p);return -1;}const id=p+1,serial=++this.audioSerial,bytes=c.read(q,r).slice();this.host.audio?.({action:'create',id,serial,type:['audio/midi','audio/x-wav','audio/mpeg'][p],bytes});this.host.audio?.({action:'start',id,serial,position:0,loops:s?-1:1});return 0;}
      case 0xe8:this.host.audio?.({action:'close',id:p+1,serial:++this.audioSerial});return 0;
      case 0xec:return this.sms.native(c,p,q,r);
      case 0xf0:return -1;
      case 0xf8:{
        if(!this.host.http||!this.host.text){this.log('本站未启用 MRP 网页预览');return -1;}
        if(this.wap||this.editors.active||this.paused||this.stopped)return -1;
        const raw=this.rawString(p,257);
        this.wap=raw.length<=256?MrpWap.create(gbk.decode(raw)):undefined;
        if(!this.wap){this.log('MRP 网页地址无效或超出 256 字节');return -1;}
        this.dialog?.cancelPress();this.menus.cancelPress();
        this.wap.show(this);
        return 0;
      }
      case 0xf4:return this.network.enabled?0:3;
      case 0xfc:return this.host.text?this.menus.create(this.string(p,true),s16(q)):-1;
      case 0x100:return this.menus.setItem(p,this.string(q,true),r|0);
      case 0x104:return this.menus.show(this,p);
      // SDK table slot 0x108 is reserved.
      case 0x10c:return this.menus.release(this,p);
      case 0x110:return this.menus.refresh(this,p);
      case 0x114:case 0x120:{
        const kind=offset===0x114?'dialog':'text';
        if(!this.windows.canOpen(this,kind,r))return -1;
        return this.openDialog(kind,this.string(p,true),this.string(q,true),r);
      }
      case 0x118:case 0x124:{
        return this.closeDialog(offset===0x118?'dialog':'text',p);
      }
      case 0x11c:case 0x128:{
        const kind=offset===0x11c?'dialog':'text';
        return this.windows.refresh(this,kind,p,q,r,s);
      }
      case 0x12c:return this.wap?-1:this.editors.create(this.string(p,true),this.string(q,true),r,s|0);
      case 0x130:return this.editors.release(p);
      case 0x138:return this.windows.create(this);
      case 0x13c:return this.windows.release(this,'window',p);
      case 0x134:return this.editors.getText(p);
      case 0x140:c.u32(p,this.width);c.u32(p+4,this.height);c.u32(p+8,16);return 0;
      case 0x144:if(p)c.range(p&~1,2);return this.network.init({address:p,staticBase:c.reg(9)});
      case 0x148:return this.network.close();
      case 0x14c:if(q)c.range(q&~1,2);return this.network.resolve(this.string(p),{address:q,staticBase:c.reg(9)});
      case 0x150:return this.network.socket(p,q);
      case 0x154:return this.network.connect(p,q,r&65535,s);
      case 0x158:return this.network.closeSocket(p);
      case 0x15c:{if(r>8*1024*1024)return -1;c.range(q,r);const bytes=this.network.recv(p,r);if(!bytes)return -1;c.write(q,bytes);return bytes.length;}
      case 0x164:if(r>1024*1024+16384)return -1;return this.network.send(p,c.read(q,r).slice());
      case 0x160:{
        if(r>8*1024*1024)return -1;
        const port=a(4);
        if(!s||!port)return -1;
        c.range(s,4);c.range(port,2);if(r)c.range(q,r);
        // Check all three outputs before consuming the pending reply.
        if((s<port+2&&port<s+4)||(r&&((q<s+4&&s<q+r)||(q<port+2&&port<q+r))))return -1;
        const packet=this.network.receiveFrom(p,r);
        if(!packet)return packet===null?-1:0;
        c.write(q,packet.bytes);c.u32(s,packet.ip);c.u16(port,packet.port);
        return packet.bytes.length;
      }
      case 0x168:{
        if(!r||r>MAX_DATAGRAM)return -1;
        return this.network.sendTo(p,c.read(q,r),s,a(4)&65535);
      }
      case 0x1c4:md5Init(c,p);return 0;
      case 0x1c8:if((r|0)<0)throw new Error('MRP MD5 数据长度无效');md5Append(c,p,r?c.read(q,r):new Uint8Array());return 0;
      case 0x1cc:md5Finish(c,p,q);return 0;
      case 0x1d8:this.redraw();return 0;
      case 0x1dc:this.point(s16(p),s16(q),r&65535,this.sdkTarget());return 0;
      case 0x1e0:{
        // The ARM SDK also passes linear sprite offsets in the column
        // argument. Normalize one carried row only for a complete source
        // strip that fits the following row. bitmap still checks RAM bounds.
        const width=s&65535,stride=s16(a(9));
        let x=s16(a(7)),y=s16(a(8));
        if(stride>0 && y>=0 && x>=stride && x-stride+width<=stride){x-=stride;y++;}
        this.bitmap(p,s16(q),s16(r),width,a(4)&65535,a(5)&65535,a(6)&65535,x,y,stride,this.sdkTarget());
        return 0;
      }
      case 0x1e4:this.transformBitmap(p,q,r&65535,s&65535,a(4),a(5)&65535);return 0;
      case 0x1e8:this.rectangle(s16(p),s16(q),s16(r),s16(s),rgb565(a(4),a(5),a(6)),this.sdkTarget());return 0;
      case 0x1ec:this.drawText(this.string(p,!!a(6)),s16(q),s16(r),rgb565(s,a(4),a(5)),this.sdkTarget());return 0;
      case 0x1f0:return this.checkBitmap(p,{x:s16(q),y:s16(r),width:s&65535,height:a(4)&65535},a(5)&65535,a(6)&65535,this.sdkTarget());
      case 0x1f4:{let pkg=this.package;
        const active=this.string(c.u32(this.table+0x190));
        if(active.startsWith('*')){
          const files=this.rom?.files(active);
          if(!files)return 0;
          pkg={files};
        }else if(active.startsWith('$')){
          const address=c.u32(c.u32(this.table+0x1a0)),length=c.u32(c.u32(this.table+0x1a4));
          if(address&&length){const bytes=c.read(address,length).slice();pkg=bytes.length>=8&&new DataView(bytes.buffer).getUint32(4,true)===4?await readMrpRamResources(bytes):await readMrp(bytes,{verifyCrc:false});}
        }
        const bytes=pkg.files.get(mrpPath(this.string(p)));if(!bytes)return 0;if(r===1)return 1;if(r!==0)throw new Error('MRP 未支持的资源读取模式：'+r);const ptr=this.allocate(bytes.length,true);if(!ptr)return 0;this.heap.markResource(ptr);c.write(ptr,bytes);if(q)c.u32(q,bytes.length);return ptr;}
      case 0x1f8:{let n=0;while(n<65536&&c.u16(p+n))n+=2;if(n===65536)throw new Error('MRP Unicode 字符串超过限制');return n;}
      case 0x1fc:return this.rom?.register(p,q,r)??-1;
      case 0x200:{
        const {rect,color,flags}=textArguments(c);
        return this.drawTextEx(this.string(p,!!(flags&1)),s16(q),s16(r),rect,color,flags,this.sdkTarget());
      }
      case 0x204:this.contrast({x:s16(p),y:s16(q),width:s16(r),height:s16(s)},s16(a(4)),s16(a(5)),s16(a(6)),this.sdkTarget());return 0;
      case 0x208:if(q===7)return 2000;this.log(`MRP 未支持的设备查询：${q}`);return -1;
      case 0x20c:if(q===9){c.range(r,s);return 0;}throw new Error('MRP 未支持的扩展命令：'+q);
      case 0x210:{
        if(q)c.range(q,4);if(r)c.range(r,4);
        const text=this.string(p),length=(text.length+1)*2,ptr=this.allocate(length,true);
        if(q)c.u32(q,0);if(r)c.u32(r,ptr?length:0);if(!ptr)return 0;
        const bytes=new Uint8Array(length),view=new DataView(bytes.buffer);
        for(let i=0;i<text.length;i++)view.setUint16(i*2,text.charCodeAt(i),false);
        c.write(ptr,bytes);return ptr;
      }
      case 0x214:{
        if(!q)throw new Error('MRP 除零');
        // Some SDKs tail-call _mr_div from the ARM divmod helper. Return
        // both values per RTABI32. Quotient-only callers use just r0.
        c.reg(1,(p|0)%(q|0));
        return ((p|0)/(q|0))|0;
      }
      case 0x218:if(!q)throw new Error('MRP 除零');return (p|0)%(q|0);
      case 0x244:{
        const code=p&65535;
        this.drawTextEx(String.fromCharCode(code),q|0,r|0,lcdBounds(this),s&65535,0);
        return 0;
      }
      default:throw c.diagnostic('尚未实现 Mythroad 接口，表偏移 0x'+offset.toString(16));
    }
  }
}

// Capture the original handlers once so prototype-level wrappers are observed too.
const sdkApi=MrpVM.prototype.api,sdkPoint=MrpVM.prototype.point,sdkCall=ArmCpu.prototype.call;
