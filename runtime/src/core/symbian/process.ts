// EKA2 application-level execution. Each invocation gets private WASM RAM,
// an isolated drive set and one budget shared by every nested ARM callback.
import {OfflineSockets,type SocketNetwork} from './offline-sockets';
import {OfflineHttp} from './offline-http';
import {CommDb} from './commdb';
import {CentralRepository} from './central-repository';
import {ConnMon} from './connmon';
import {bdCategory} from './bidi';
import {InetProtUtil} from './inetprotutil';
import {Imut} from './imut';
import {Lbs} from './lbs';
import {Messaging} from './messaging';
import {EText} from './etext';
import {SendUi} from './send-ui';
import {telephonyCall,TelephonyNotifications} from './telephony';
import {Etel} from './etel';
import {SystemPanel} from './system-panel';
import {WaitNotes} from './wait-note';
import {Objects} from './objects';
import {Notifiers} from './notifiers';
import {RemCon} from './remcon';
import {AlarmClient} from './alarm-client';
import {InstallerClient} from './swinst';
import {Favourites} from './favourites';
import {Lights} from './lights';
import {Vibra} from './vibra';
import {SdpAgent} from './sdp-agent';
import {hasHandler} from './services';
import {LocalServers} from './local-servers';
import {MessageQueues} from './message-queues';
import {Contacts} from './contacts';
import {AknNotify} from './akn-notify';
import {AknIcons} from './akn-icon';
import {ResourceFiles} from './resource-files';
import {FileStores} from './file-stores';
import {Regions} from './regions';
import {PtiEngine} from './pti-engine';
import {CommandLines} from './command-line';
import {FeatureDiscovery} from './features';
import {availableCharacterSets,convertCharacters,detectCharacterSet} from './character-conversion';
import {ArmCpu,RAM_BASE,RETURN_ADDRESS,TRAP_BASE,TrapField} from '../handset/arm';
import {ArmServices} from '../handset/arm-services';
import {nativeService} from './native-services';
import {Heap} from '../handset/heap';
import {ProcessHeap,SharedPages} from './process-heap';
import {Allocators} from './allocators';
import {LocalChunks} from './chunks';
import {MemoryMeter,type MemoryUsage} from '../handset/memory';
import {GuestMutex,GuestThread,ThreadHandles} from './thread';
import {bindRequests,closeRequests,pending,setRequestStatus} from './request-status';
import {findLeaveHandler} from './unwind';
import {dynamicCast} from './rtti';
import {AudioPlayers,type SymbianAudioCommand} from './audio-player';
import {AudioStreams} from './audio-stream';
import {MidiClients} from './midi-client';
import {MmfResolver} from './mmf-resolver';
import {MmfServer} from './mmf-server';
import {ColumnLists} from './column-list';
import {systemClock,type HandsetClock} from '../handset/clock';
import type {HandsetBattery} from '../handset/devices';
import {formatTime,parseTime,setTime,timeCall} from './time';
import {ImageConversion} from './image-conversion';
import {BasicAnimations} from './animation';
import {CommonDialogs} from './common-dialogs';
import {MediaClientImage} from './media-client-image';
import {BitmapTransforms} from './bitmap-transforms';
import type {HandsetPixelDecoder} from '../handset/image';
import {heapSort,pointerSearch,recordSearch,sortRecords} from './array-sort';
import {lcdPixelOffset,type ScreenFrame} from './display';
import type {ImagePresenter} from './image-layer';
import {AppUi} from './ui';
import {SymbianGles} from './gles';
import {ZipFiles} from './zip-file';
import {Ezlib} from './ezlib';
import {rvctLong,aeabiLong} from './long-integer';
import {softFloat,mathFunction,symbianMath,openCMath} from './soft-float';
import {FileServer} from './file-server';
import {MAX_FRAME_STEPS,MAX_UI_START_STEPS,resourceContinuation} from './load-budget';
import {FileStreams,readWidths} from './file-streams';
import {IniStores} from './dictionary';
import {StreamDictionaries} from './stream-dictionary';
import {Descriptors} from './descriptors';
import {OpenCEnvironment} from './open-c-environment';
import {OpenCFiles,estlibStdio} from './open-c-files';
import {OpenCSystem} from './open-c-system';
import {openCScan} from './open-c-number';
import {estlibString,openCString,openCToken,stringPrimitive} from './open-c-string';
import {DescriptorArrays} from './descriptor-arrays';
import {FixedArrays} from './fixed-arrays';
import {Buffers} from './buffers';
import {StringPools} from './string-pools';
import {XmlFramework} from './xml-framework';
import {MessageDigests} from './message-digest';
import {queueCall} from './queues';
import {Directory} from './directory';
import {handleWsEvent,rawKey,sendKey,sendScan,setRawScan,windowKeyOverride,type FrameHost,type KeyChange} from './input';
import {linkS60,S60_RAM_SIZE,type LibraryCall,type S60Link} from './linker';
import {SymbianDrives,type SymbianDriveSnapshot,type SymbianCard} from './drives';
import {S60_MACHINE_UID,S60_MANUFACTURER,type SisPackage} from './sis';

export interface SymbianMemory {
  ram:MemoryUsage;
  heap:MemoryUsage;
}

export interface LaunchReport {
  exe:string;
  modules:string[];
  linked:number;
  instructions:number;
  calls:number;
  trace:{library:string;ordinal:number;lr:number}[];
  milestones:string[];
  warnings?:string[];
  restoredFiles?:number;
  savedFiles?:number;
  memory?:SymbianMemory;
  applicationUid?:number;
  frame?:ScreenFrame;
  blocked?:{library:string;ordinal:number};
  reason?:string;
  exitCode?:number;
  /** Unmodified reason supplied to User::Exit by the application's main thread. */
  userExitReason?:number;
}

const hex=(value:number)=>'0x'+value.toString(16);
const MAX_STEPS=12_000_000, MAX_CALLS=24_000, MAX_TRAPS=1_200_000;
// Keep yielding between callbacks at 8M. Once a foreground renderer
// has presented pixels, let it finish an expensive synchronous draw
// within one extra callback budget, even after an unchanged LCD tick.
const DRAW_FINISH_STEPS=MAX_FRAME_STEPS+MAX_FRAME_STEPS/2;
const currentProcessHandle=0xffff8000; // KCurrentProcessHandle, KHandleNoClose
// Open C (libcu.def) and the older ESTLIB have different ordinals.
// Share only calls with matching ARM signatures and implementations.
const openCShared=new Map([
  [26,108], [98,145], [161,166], [232,203], [269,214], [270,215],
  [313,233], [340,240], [341,241], [397,270],
]);
// Symbian HALData::TAttribute, with a 1 ms virtual system tick.
const hal=new Map([[0,S60_MANUFACTURER],[5,S60_MACHINE_UID],[14,1000],[18,4096],[31,240],[32,320],[35,16777216],[36,1],[41,0],
  [49,0], // EMouse. The virtual handset has no hardware mouse.
  [76,16],[77,1],[79,lcdPixelOffset],[80,480], // RGB565, one 240-pixel mode
  [93,1_000_000],[94,1]]); // FastCounter counts upwards in microseconds.
// Profile description only: no ROM build number or firmware date is known.
const softwareVersion='Symbian OS 9.2\nS60 3rd Edition FP1\nRM-243\nNokia 6120 classic';
const paths=new Map([[1,'Images'],[2,'Others'],[3,'Sounds'],[4,'Videos'],[5,'Z:'],[6,'Installs'],
  [10,'Sounds\\Digital'],[12,'E:'],[14,'C:'],[17,'Games']]);
class Exit {constructor(readonly code:number){}}
class ProcessExit extends Exit {}
class Leave extends Error {
  constructor(readonly reason:number,name:string){super('S60 User::'+name+' '+reason);}
}
class OfflineLeave extends Leave {
  constructor(reason:number,name:string,readonly service:string){super(reason,name);}
}

class Process {
  private thread:GuestThread;
  private readonly workerParents=new WeakMap<GuestThread,GuestThread>();
  private readonly threads:ThreadHandles;
  private waitTable=0;
  private readonly allocators:Allocators;
  private get heap(){return this.allocators.current(this.thread);}
  private get scheduler(){return this.thread.scheduler;}
  private get cleanup(){return this.thread.cleanup;}
  private readonly des:Descriptors;
  private readonly environment:OpenCEnvironment;
  private readonly stdio:OpenCFiles;
  private readonly openC:OpenCSystem;
  private readonly arrays:DescriptorArrays;
  private readonly buffers:Buffers;
  private readonly fixed:FixedArrays;
  private readonly strings:StringPools;
  private readonly xml:XmlFramework;
  private readonly digests:MessageDigests;
  private readonly directory:Directory;
  private sliceStart=0;
  private readonly report:LaunchReport;
  private traceNext=64;
  private readonly weights:number[]=[];
  private readonly native?:ArmServices;
  private bound=0;
  private copied=0;
  private callCost=0;
  private sliceCalls=0;
  private clockReads=0;
  private startupInline=0;
  private readonly ini:IniStores;
  private readonly streamDictionaries:StreamDictionaries;
  private readonly fileStreams:FileStreams;
  private readonly libraries=new Map<number,(ordinal:number)=>number>();
  private readonly semaphores=new Map<number,{name?:string;count:number}>();
  private readonly sockets:OfflineSockets;
  private readonly connmon:ConnMon;
  private readonly http:OfflineHttp;
  private readonly inet:InetProtUtil;
  private readonly imut:Imut;
  private readonly lbs:Lbs;
  private readonly messaging:Messaging;
  private readonly text:EText;
  private readonly sendUi:SendUi;
  private readonly panel:SystemPanel;
  private readonly objects:Objects;
  private readonly notifiers:Notifiers;
  private readonly remcon:RemCon;
  private readonly mmf:MmfResolver;
  private readonly mmfServer:MmfServer;
  private readonly columns:ColumnLists;
  private displayScale=1;
  private displaySharp=false;
  private readonly sdp:SdpAgent;
  private readonly appSessions=new Map<number,MapIterator<number>|undefined>();
  private readonly pathInfo=new Map<number,number>();
  private readonly servers:LocalServers;
  private readonly queues:MessageQueues;
  private readonly contacts:Contacts;
  private readonly pti:PtiEngine;
  private readonly regions:Regions;
  private readonly stores:FileStores;
  private readonly zipFiles:ZipFiles;
  private readonly resourceFiles:ResourceFiles;
  private readonly aknNotify:AknNotify;
  private readonly aknIcons:AknIcons;
  private readonly commandLines:CommandLines;
  private readonly features:FeatureDiscovery;
  private readonly waitNotes:WaitNotes;
  private readonly exitCallbacks:number[]=[];
  private readonly schedulerTables=new Map<number,number>();
  private readonly documentHandlers=new Map<number,number>();
  private readonly errorHandlers=new Set<number>();
  private readonly properties=new Map<number,{category:number;key:number;status?:number}>();
  private readonly phones=new Map<number,TelephonyNotifications>();
  private readonly etel:Etel;
  private readonly commDb:CommDb;
  private readonly repository:CentralRepository;
  private readonly initializing=new Map<number,number>();
  private readonly mutexes=new Map<number,GuestMutex>();
  private readonly chunks:LocalChunks;
  private readonly streams:AudioStreams;
  private readonly converters=new Map<number,number>();
  private readonly chunkSpace:Heap;
  private readonly mainHeap:Heap;
  private readonly ram:MemoryMeter;
  private readonly maxFreeRam:number;
  private nextMemorySample=0;
  private startupFrame?:S60Devices['onStartupFrame'];
  private nextProgress=500_000;
  private readonly loggers=new Map<number,{connected:boolean;open:boolean}>();
  private readonly logs:string[]=[];
  private seed=1;
  private randomSeed=1;
  private readonly clock:HandsetClock;
  private readonly startedAt:number;
  private lastActivity:number;
  private readonly activity={
    sequence:0,
    elapsedUs:()=>Math.max(0,Math.floor((this.clock.monotonicMs()-this.lastActivity)*1000)),
  };
  private recordActivity(){
    this.lastActivity=this.clock.monotonicMs();
    this.activity.sequence++;
  }
  private readonly inputQueue:KeyChange[]=[];
  private readonly pressed=new Set<KeyChange['key']>();
  private editId=0;
  private handlingInput=false;
  private presentedFrame=false;
  private bytesReadInSlice=0;
  private readCheckpoint=0;
  private loadSteps=0;
  private nextHandle=1;
  private readonly ui:AppUi;
  private gles?:SymbianGles;
  private readonly images:ImageConversion;
  private readonly animations:BasicAnimations;
  private readonly commonDialogs:CommonDialogs;
  private readonly mediaImages:MediaClientImage;
  private readonly transforms:BitmapTransforms;
  private readonly ezlib:Ezlib;
  private readonly fs:FileServer;
  private readonly players:AudioPlayers;
  private readonly midi:MidiClients;
  private readonly alarms:AlarmClient;
  private readonly installerClient:InstallerClient;
  private readonly favourites:Favourites;
  private readonly lights:Lights;
  private readonly vibra:Vibra;
  constructor(private readonly cpu:ArmCpu,private readonly link:S60Link,exe:string,private readonly drives:SymbianDrives,
              private readonly frameHost?:FrameHost,http?:SocketNetwork['http'],private readonly devices:S60Devices={}){
    this.clock=devices.clock??systemClock;
    this.native=ArmServices.create(cpu);
    if(frameHost)this.startupFrame=devices.onStartupFrame;
    this.panel=new SystemPanel(!!http);
    this.startedAt=this.lastActivity=this.clock.monotonicMs();
    this.des=new Descriptors(cpu);
    this.waitNotes=new WaitNotes(cpu,n=>this.allocate(n,true),p=>this.heap.free(p,0),link.virtual,
      this.invoke.bind(this),this.runEvent.bind(this));
    this.etel=new Etel(cpu,this.des,()=>this.nextHandle++,n=>this.allocate(n,true),link.virtual);
    const processName=exe.split('\\').at(-1)!.replace(/\.exe$/i,'')+'['+link.main.image.uid3.toString(16).padStart(8,'0')+']0001';
    this.servers=new LocalServers(cpu,this.des,()=>this.nextHandle++,processName,{
      invoke:this.invoke.bind(this),resume:this.runChild.bind(this),
      openThread:(id,owner)=>this.threads.open(0,id,0,owner),free:ptr=>this.heap.free(ptr,0),
    });
    this.regions=new Regions(cpu,n=>this.allocate(n,false),p=>this.heap.free(p,0));
    this.pti=new PtiEngine(cpu,this.des,n=>this.allocate(n,true),p=>this.heap.free(p,0),link.virtual,
      reason=>{throw new Leave(reason,'CPtiEngine');},this.invoke.bind(this));
    this.commandLines=new CommandLines(cpu,this.des,exe,size=>this.allocate(size,true),p=>this.heap.free(p,0),
      link.virtual,ptr=>this.cleanup.push({ptr,base:true}),code=>{throw new Leave(code,'CommandLine');});
    this.features=new FeatureDiscovery(cpu,n=>this.allocate(n,true),p=>this.heap.free(p,0),
      link.virtual,ptr=>this.cleanup.push({ptr,base:true}),code=>{throw new Leave(code,'CFeatureDiscovery');});
    this.arrays=new DescriptorArrays(cpu,this.des,n=>this.allocate(n,true),p=>this.heap.free(p,0),link.virtual,
      reason=>{throw new Leave(reason,'CDesCArray');});
    this.fixed=new FixedArrays(cpu,n=>this.allocate(n,true),p=>this.heap.free(p,0),
      reason=>{throw new Leave(reason,'CArrayFixBase');},link.virtual,this.des);
    this.contacts=new Contacts(cpu,this.des,this.fixed,n=>this.allocate(n,true),p=>this.heap.free(p,0),link.virtual,
      ptr=>this.cleanup.push({ptr,base:true}),reason=>{throw new Leave(reason,'Contacts');});
    this.columns=new ColumnLists(cpu,this.fixed,n=>this.allocate(n,false),p=>this.heap.free(p,0),link.virtual,
      reason=>{throw new Leave(reason,'CColumnListBoxData');},this.invoke.bind(this));
    this.messaging=new Messaging(cpu,this.fixed,n=>this.allocate(n,false),p=>this.heap.free(p,0),
      link.virtual,this.invoke.bind(this),reason=>{throw new Leave(reason,'CMsvSession');});
    this.strings=new StringPools(cpu,this.des,n=>this.allocate(n,true),p=>this.heap.free(p,0));
    this.digests=new MessageDigests(cpu,this.des,n=>this.allocate(n,false),p=>this.heap.free(p,0),link.virtual,
      reason=>{throw new Leave(reason,'CMD5');});
    this.xml=new XmlFramework(cpu,this.des,this.strings,n=>this.allocate(n,true),p=>this.heap.free(p,0),
      link.virtual,ptr=>this.cleanup.push({ptr,base:true}),reason=>{throw new Leave(reason,'Xml::CParser');},this.invoke.bind(this));
    this.buffers=new Buffers(cpu,this.des,n=>this.allocate(n,false),this.reallocate.bind(this),
      p=>this.heap.free(p,0),link.virtual,reason=>{throw new Leave(reason,'CBufBase');});
    // Count the image, reserved main stack and alignment gaps once. The two
    // disjoint allocators share a high-water mark. Private child heaps live
    // inside an already charged chunk and must not be counted a second time.
    const pageTop=Math.floor(link.stackStart/4096)*4096;
    const chunkStart=Math.min(pageTop,Math.ceil(link.heapEnd/4096)*4096);
    this.maxFreeRam=link.heapEnd-link.heapStart+pageTop-chunkStart;
    this.ram=new MemoryMeter(cpu.size,cpu.size-this.maxFreeRam);
    const main=new ProcessHeap(cpu,link.heapStart,link.heapEnd,this.ram);
    this.mainHeap=main;
    this.environment=new OpenCEnvironment(cpu,this.des,this.mainHeap,code=>this.errno(code));
    this.imut=new Imut(cpu,this.des,n=>this.mainHeap.alloc(n),link.virtual);
    this.lbs=new Lbs(cpu);
    const min=link.main.image.heapMin;
    this.chunkSpace=chunkStart===pageTop&&link.heapStart+Math.ceil(min/4096)*4096<Math.floor(link.heapEnd/4096)*4096?
      new SharedPages(main,min,this.ram):new Heap(cpu,chunkStart,pageTop,this.ram);
    this.chunks=new LocalChunks(cpu,(n,max)=>this.reserveChunk(n,max),this.chunkSpace,(n,grow)=>{
      if(this.copied+n>64*1024*1024||grow&&!grow())return false;
      this.copied+=n;return true;
    },()=>this.nextHandle++,()=>this.thread.id);
    this.allocators=new Allocators(cpu,this.chunkSpace,link.virtual,n=>this.reserveChunk(n));
    this.thread=new GuestThread(cpu,1,this.mainHeap,link.stackStart,
      link.stackTop,this.invoke.bind(this),this.allocate.bind(this),link.virtual,0,0,this.runActive.bind(this));
    this.threads=new ThreadHandles(this.thread,()=>this.thread,()=>this.nextHandle++,
      child=>this.chunkSpace.free(this.allocators.forget(child),0),this.runChild.bind(this));
    bindRequests(cpu,()=>this.scheduler.signals);
    this.queues=new MessageQueues(cpu,this.des,n=>this.reserveChunk(n),p=>this.chunkSpace.free(p,0),
      ()=>this.nextHandle++,worker=>this.threads.wake(worker,this.runChild.bind(this)));
    this.scheduler.alignSeconds(this.clock.wallMs());
    this.ezlib=new Ezlib(cpu);
    this.fs=new FileServer(cpu,this.des,drives,()=>this.thread.id,n=>{this.bytesReadInSlice+=n;});
    this.stdio=new OpenCFiles(cpu,this.des,this.fs,n=>this.mainHeap.alloc(n),p=>this.mainHeap.free(p),code=>this.errno(code),
      line=>{this.logs.push(line);if(this.logs.length>64)this.logs.shift();});
    this.fileStreams=new FileStreams(cpu,this.des,this.fs,n=>this.allocate(n,true),p=>this.heap.free(p,0),
      error=>{throw new Leave(error,'RFileStream');},link.virtual);
    this.sockets=new OfflineSockets(cpu,this.des,n=>this.allocate(n,true),p=>this.heap.free(p,0),link.virtual,
      ()=>this.nextHandle++,http?{http,scheduler:()=>this.scheduler}:undefined);
    this.connmon=new ConnMon(cpu,this.des,()=>this.nextHandle++,!!http,()=>this.sockets.linkOpen,link.main.image.sid);
    this.inet=new InetProtUtil(cpu,this.des,n=>this.allocate(n,false),p=>this.heap.free(p,0),
      link.virtual,ptr=>this.cleanup.push({ptr,base:true}),reason=>{throw new Leave(reason,'InetProtUtil');});
    this.http=new OfflineHttp(cpu,this.des,this.strings,this.inet,n=>this.allocate(n,true),p=>this.heap.free(p,0),
      this.invoke.bind(this),(reason,name)=>{throw new OfflineLeave(reason,'HTTP::'+name,'HTTP 服务');},http,link.virtual);
    // The stored Internet profile survives disabling network access.
    // ESock and RHTTPSession share the same host policy and HTTP bridge.
    this.commDb=new CommDb(cpu,this.des,n=>this.allocate(n,false),p=>this.heap.free(p,0),link.virtual,
      (ptr,base)=>this.cleanup.push({ptr,base}),(reason,name)=>{throw new OfflineLeave(reason,'CommDb::'+name,'接入点配置');},true,!!http);
    this.repository=new CentralRepository(cpu,n=>this.allocate(n,false),p=>this.heap.free(p,0),link.virtual,
      ptr=>this.cleanup.push({ptr,base:true}),reason=>{throw new Leave(reason,'CRepository');});
    this.text=new EText(cpu,this.des,n=>this.allocate(n,true),p=>this.heap.free(p,0),link.virtual,this.invoke.bind(this));
    this.objects=new Objects(cpu,this.des,n=>this.allocate(n,false),p=>this.heap.free(p,0),link.virtual,
      this.invoke.bind(this),reason=>{throw new Leave(reason,'CObject');});
    this.remcon=new RemCon(cpu,n=>this.allocate(n,true),p=>this.heap.free(p,0),link.virtual,
      reason=>{throw new Leave(reason,'RemCon');});
    this.alarms=new AlarmClient(cpu,()=>this.nextHandle++);
    this.installerClient=new InstallerClient(cpu,n=>this.allocate(n,true),link.virtual);
    this.favourites=new Favourites(cpu,this.des,this.fixed,()=>this.nextHandle++,n=>this.allocate(n,true),
      p=>this.heap.free(p,0),link.virtual,ptr=>this.cleanup.push({ptr,base:true}),
      code=>{throw new Leave(code,'Favourites');});
    this.lights=new Lights(cpu,n=>this.allocate(n,true),p=>this.heap.free(p,0),link.virtual,
      p=>this.cleanup.push({ptr:p,base:true}),reason=>{throw new Leave(reason,'CHWRMLight');},()=>this.clock.monotonicMs());
    this.vibra=new Vibra(cpu,n=>this.allocate(n,true),p=>this.heap.free(p,0),link.virtual,
      ptr=>this.cleanup.push({ptr,base:true}),reason=>{throw new Leave(reason,'CHWRMVibra');},
      ()=>this.clock.monotonicMs(),devices.vibrate);
    this.sdp=new SdpAgent(cpu,n=>this.allocate(n,false),p=>this.heap.free(p,0),link.virtual,
      ptr=>this.cleanup.push({ptr,base:true}),(reason,name)=>{throw new OfflineLeave(reason,'SDP::'+name,'蓝牙服务发现');},
      task=>this.scheduler.schedule(0,task),this.invoke.bind(this));
    this.notifiers=new Notifiers(cpu,this.des,()=>this.nextHandle++,content=>{
      this.panel.show({title:'蓝牙设备',content,note:'仅供预览，无法连接附近的设备'});
    });
    this.sendUi=new SendUi(cpu,this.des,n=>this.allocate(n,true),p=>this.heap.free(p,0),link.virtual,
      ptr=>this.cleanup.push({ptr,base:true}),p=>this.text.text(p),model=>this.panel.show(model));
    this.players=new AudioPlayers(cpu,this.fs,n=>this.allocate(n,true),p=>this.heap.free(p,0),link.virtual,this.invoke.bind(this),devices.audio,this.des);
    this.midi=new MidiClients(cpu,this.des,this.fs,n=>this.allocate(n,false),p=>this.heap.free(p,0),
      link.virtual,this.invoke.bind(this),reason=>{throw new Leave(reason,'CMidiClientUtility');},devices.audio);
    this.streams=new AudioStreams(cpu,this.des,n=>this.allocate(n,true),p=>this.heap.free(p,0),
      link.virtual,this.invoke.bind(this),reason=>{throw new Leave(reason,'CMdaAudioOutputStream');},devices.audio);
    this.mmf=new MmfResolver(cpu,this.des,n=>this.allocate(n,false),p=>this.heap.free(p,0),link.virtual,
      ptr=>this.cleanup.push({ptr,base:true}),reason=>{throw new Leave(reason,'MMF');},this.invoke.bind(this));
    this.mmfServer=new MmfServer(cpu,this.des,n=>this.allocate(n,false),p=>this.heap.free(p,0),link.virtual,
      (reason,method)=>{throw new Leave(reason,method);});
    this.directory=new Directory(cpu,this.des,drives,this.fs,n=>this.allocate(n,true),p=>this.heap.free(p,0),link.virtual);
    this.openC=new OpenCSystem(cpu,this.des,this.fs,drives,this.directory,this.mainHeap,code=>this.errno(code));
    this.ini=new IniStores(cpu,this.des,drives,{fs:this.fs,alloc:n=>this.allocate(n,false),free:p=>this.heap.free(p,0),
      leave:error=>{throw new Leave(error,'CDictionaryFileStore');},virtual:link.virtual});
    this.resourceFiles=new ResourceFiles(cpu,this.des,this.fs,n=>this.allocate(n,true),p=>this.heap.free(p,0),
      link.virtual,(ptr,base)=>this.cleanup.push({ptr,base}),reason=>{throw new Leave(reason,'RResourceFile');});
    this.zipFiles=new ZipFiles(cpu,this.des,this.fs,n=>this.allocate(n,true),p=>this.heap.free(p,0),
      link.virtual,reason=>{throw new Leave(reason,'CZipFile');});
    this.stores=new FileStores(cpu,this.fs,link,n=>this.allocate(n,true),p=>this.heap.free(p,0),
      reason=>{throw new Leave(reason,'CFileStore');},ptr=>this.cleanup.push({ptr,base:true}),
      ptr=>this.cleanup.push({ptr,close:()=>this.stores.close(ptr)}),this.ini);
    this.streamDictionaries=new StreamDictionaries(cpu,n=>this.allocate(n,true),p=>this.heap.free(p,0),
      link.virtual,ptr=>this.cleanup.push({ptr,base:true}),code=>{throw new Leave(code,'CStreamDictionary');},
      n=>this.streamCall(n));
    const resources=drives.appResource(exe);
    // FBS DataAddress maps server pixels shared across client heaps and
    // threads. Use the bounded chunk region, falling back to the process
    // heap when the E32 heap reservation leaves no contiguous chunk.
    this.ui=new AppUi(cpu,this.des,n=>this.allocate(n,true),link.virtual,this.fs,resources,
      p=>this.heap.free(p,0),this.arrays,this.columns,n=>this.allocate(n,false),()=>this.scheduler.nowUs,{
        allocate:n=>this.reserveChunk(n)||this.allocate(n,true,this.mainHeap),
        free:ptr=>(this.chunkSpace.allocations.has(ptr)?this.chunkSpace:this.mainHeap).free(ptr),
      });
    this.aknIcons=new AknIcons(cpu,this.des,this.fs,this.ui,n=>this.allocate(n,true),p=>this.heap.free(p,0),
      ptr=>this.cleanup.push({ptr,base:true}),code=>{throw new Leave(code,'AknIconUtils::CreateIconL');});
    this.aknNotify=new AknNotify(cpu,this.des,this.panel,()=>this.scheduler.nowUs,n=>this.allocate(n,true),
      p=>this.heap.free(p,0),link.virtual,ptr=>this.cleanup.push({ptr,base:true}),
      code=>{throw new Leave(code,'AknNotify');},id=>this.ui.buttonSet(id));
    this.images=new ImageConversion(cpu,this.des,this.fs,this.ui.bitmaps,n=>this.allocate(n,false),
      p=>this.heap.free(p,0),link.virtual,reason=>{throw new Leave(reason,'CImageDecoder');},devices.decodeImage);
    this.animations=new BasicAnimations(cpu,this.fs,this.images,this.ui,this.scheduler,n=>this.allocate(n,false),
      p=>this.heap.free(p,0),link.virtual,reason=>{throw new Leave(reason,'CBasicAnimation');});
    this.commonDialogs=new CommonDialogs(cpu,this.des,drives,this.ui,n=>this.allocate(n,false),
      p=>this.heap.free(p,0),link.virtual,reason=>{throw new Leave(reason,'CommonDialogs');});
    this.transforms=new BitmapTransforms(cpu,this.ui.bitmaps,this.images,n=>this.allocate(n,false),
      p=>this.heap.free(p,0),link.virtual,reason=>{throw new Leave(reason,'BitmapTransforms');});
    this.mediaImages=new MediaClientImage(cpu,this.des,this.ui.bitmaps,this.images,n=>this.allocate(n,false),
      p=>this.heap.free(p,0),link.virtual,this.invoke.bind(this),reason=>{throw new Leave(reason,'CMdaImageUtility');});
    if(devices.createPresenter)this.ui.setImagePresenter(devices.createPresenter(()=>this.ui.invalidateFrame()));
    this.report={exe,modules:[...link.modules.keys()],linked:link.linked,
      instructions:0,calls:0,trace:[],milestones:[]};
  }
  async start(){
    // EKA2's ARM EXE entry receives the thread reason in R4 (0 = first
    // thread) and a thread creation record at SP, not a C main(argc,argv).
    const {cpu,report,link}=this;
    cpu.reg(4,0);
    cpu.reg(13,link.stackTop);
    try {
      report.exitCode=await this.invoke(link.main.entry)|0;
      await this.runExitCallbacks();
    } catch(error) {
      if(error instanceof Exit)report.exitCode=error.code;
      else report.reason=error instanceof Error?error.message:String(error);
    }finally{this.panel.cancelBusy();this.http.dispose();this.sockets.dispose();this.vibra.close();}
    // Unroll the circular tail once on exit, including failed invocations.
    if(this.traceNext>64)report.trace.push(...report.trace.splice(64,this.traceNext-64));
    report.memory=this.memoryStats();
    report.frame=this.ui.snapshot();
    return report;
  }

  private closeScheduler(ptr:number,deleting:boolean){
    const table=this.schedulerTables.get(ptr);
    if(!table)return;
    this.schedulerTables.delete(ptr);
    if(this.thread.schedulerAddress===ptr)this.thread.schedulerAddress=0;
    this.heap.free(table,0);
    if(deleting)this.heap.free(ptr,0);
    return ptr;
  }

  private async runExitCallbacks(){
    for(let i=0;this.exitCallbacks.length;i++){
      if(i===256)throw Error('S60 退出回调超过预算');
      await this.invoke(this.exitCallbacks.pop()!);
    }
  }

  private memoryStats():SymbianMemory{
    return {ram:this.ram.snapshot(),heap:this.mainHeap.usage};
  }

  // Keep the first 64 calls and the last 64 in order, including native
  // operations immediately before a fault, budget exit or nested callback.
  private record({library,ordinal}:LibraryCall,lr:number){
    const {trace}=this.report;
    if(trace.length<128)trace.push({library,ordinal,lr});
    else{
      const entry=trace[this.traceNext++];
      entry.library=library;entry.ordinal=ordinal;entry.lr=lr;
      if(this.traceNext===128)this.traceNext=64;
    }
  }

  private async invoke(address:number,...args:number[]):Promise<number>{
    const {cpu,report}=this;
    if(++this.thread.depth>24)throw Error('S60 回调嵌套超过限制');
    const sp=cpu.reg(13);
    if(address<TRAP_BASE)cpu.range(address&~1,address&1?2:4);
    args.forEach((v,i)=>cpu.reg(i,v));
    cpu.reg(14,RETURN_ADDRESS);
    cpu.branch(address);
    for(;;){
      const starting=this.sliceStart===0&&this.ui.appUi;
      const allowance=starting||this.handlingInput?2:1;
      // A foreground action can build a full view synchronously, including
      // text layout and image caches. Still bound the entire input batch.
      // A timer can decode a compressed bundle synchronously. Scale the
      // extra work by bytes actually read, capped for the whole slice.
      // Preserve the existing input allowance for opening a page of text.
      const steps=starting?MAX_UI_START_STEPS:Math.max(
        this.presentedFrame&&this.thread.id===1?DRAW_FINISH_STEPS:0,
        this.loadSteps,this.handlingInput?(this.bytesReadInSlice?60_000_000:36_000_000):0,
        (this.sliceStart?MAX_FRAME_STEPS:MAX_STEPS)+Math.min(128_000_000,this.bytesReadInSlice*1024));
      const budget=Math.min(20000,steps-(report.instructions-this.sliceStart));
      // A large single read and a sequence of small reads both fund bounded
      // decoding. Each continuation yields without resetting service limits.
      if(budget<=0&&this.sliceStart&&this.frameHost&&this.thread.id===1){
        const next=resourceContinuation(steps,this.bytesReadInSlice,this.readCheckpoint);
        if(next){
          this.readCheckpoint=next.charged;
          this.loadSteps=next.steps;
          await this.waitFrame(false);
          continue;
        }
      }
      if(budget<=0)throw Error(this.sliceStart?'S60 单帧指令超过预算':'S60 启动指令超过预算');
      const {native,link,thread}=this;
      let status:number;
      if(native){
        // Link slots are append-only. Only zero-weight primitives are
        // eligible, and every one consumes a trap from this thread's slice.
        while(this.bound<link.calls.length){
          const index=this.bound++,call=link.calls[index],op=nativeService(call);
          if(op!==undefined&&callWeight(call)===0)native.bind(index,op);
        }
        // UI resource parsers often index a descriptor once per byte.
        // During UI construction allow one extra bounded batch budget for
        // Wasm-only primitives. Never add capacity to JS dispatch, guest
        // instruction, byte or weighted service budgets.
        const left=MAX_TRAPS*allowance*(starting?2:1)-(report.calls-this.sliceCalls);
        native.byteBudget=this.des.remainingBytes;
        status=native.run(budget,left,thread.stackStart,thread.stackTop);
        const count=native.count;
        if(count&&native.byteBudget!==this.des.remainingBytes)
          this.des.charge(this.des.remainingBytes-native.byteBudget);
        report.calls+=count;
        if(starting)this.startupInline+=count;
        for(let i=0;i<count;i++)this.record(link.calls[native.slot(i)],native.lr(i));
      }else status=cpu.run(budget);
      const trap=status===1?cpu.trapState:undefined;
      report.instructions+=trap?.[TrapField.Steps]??cpu.exports.mrp_steps();
      // Sample the cumulative count between bounded CPU runs, including
      // long stretches of pure ARM code with no system calls. No yield,
      // clock adjustment or replenishment of the guest's execution budget.
      if(report.instructions>=this.nextProgress){
        this.nextProgress=this.devices.onStartupProgress?report.instructions+500_000:Infinity;
        this.devices.onStartupProgress?.(report.instructions);
      }
      const stack=trap?.[TrapField.SP]??cpu.reg(13);
      if(stack<this.thread.stackStart||stack>this.thread.stackTop)throw Error('S60 线程栈越界');
      if(status===0)continue;
      if(status===2){
        if(stack!==sp)throw Error('S60 回调未恢复栈指针');
        this.thread.depth--;
        return cpu.reg(0);
      }
      if(status!==1){
        const detail=status===3?'非法内存访问 '+hex(cpu.exports.mrp_fault()>>>0):
          status===4?'未支持的 ARM/Thumb 指令':'特权指令';
        throw cpu.diagnostic('S60 '+detail);
      }
      const index=((trap?.[TrapField.PC]??cpu.reg(15))-TRAP_BASE)/4;
      const call=this.link.calls[index];
      if(!call)throw cpu.diagnostic('S60 无效系统调用');
      const lr=trap?.[TrapField.LR]??cpu.reg(14);
      const {library,ordinal}=call;
      // Games scan levels one byte at a time and index RArray in inner loops.
      // Keep the actual call count and bound both reads and ARM execution.
      report.calls++;
      // Linker slots are append-only, including dynamically bound imports.
      this.callCost+=(this.weights[index]??=callWeight(call));
      const limit=MAX_TRAPS*allowance;
      const inlineCredit=starting?Math.min(this.startupInline,limit):0;
      if(this.callCost>MAX_CALLS*allowance||report.calls-this.sliceCalls>limit+inlineCredit)
        throw Error('S60 系统调用超过预算');
      this.record(call,lr);
      // Native games sometimes busy-wait on TTime instead of requesting
      // a timer. Let a frame-driven clock advance and queue input without
      // replenishing the enclosing slice's ARM, trap or service budgets.
      if(library==='euser.dll'&&(ordinal===855||ordinal===859||ordinal===584||ordinal===674||ordinal===2103)&&
          this.frameHost&&this.thread.id===1&&++this.clockReads<=65536&&!(this.clockReads%512))await this.waitFrame();
      if(library==='estlib.dll'&&ordinal===196||library==='libc.dll'&&ordinal===218){ // longjmp
        const env=cpu.reg(0),value=cpu.reg(1);
        cpu.range(env,40);
        const target=cpu.u32(env+32),resume=cpu.u32(env+36);
        // Unwind only guest frames within this invocation. Never jump out
        // through a host callback or switch to another thread's stack.
        if(target<cpu.reg(13)||target>sp||(target&3))throw Error('S60 longjmp 栈指针无效');
        cpu.range(resume&~1,resume&1?2:4);
        for(let i=0;i<8;i++)cpu.reg(4+i,cpu.u32(env+4*i));
        cpu.reg(13,target);cpu.reg(14,resume);
        cpu.reg(0,value||1);
        cpu.branch(resume);
        continue;
      }
      if(library==='drtrvct2_2.dll'&&ordinal===28&&(lr&1)){
        // RVCT __rt_switch8. Thumb LR points at the count byte, followed
        // by halfword offsets for each r3 index and one default entry.
        const base=lr-1;
        const count=cpu.read(base,1)[0],index=Math.min(cpu.reg(3),count);
        const offset=cpu.read(base+1+index,1)[0]*2;
        if(offset<count+2)throw Error('S60 Thumb 跳转表无效');
        cpu.range(base+offset,2);
        cpu.branch(lr+offset);
        continue;
      }
      let result:number|undefined;
      try{
        const value=this.dispatch(call,trap?.[TrapField.R0],trap?.[TrapField.R1]);
        result=typeof value==='number'?value:await value;
      }catch(error){
        if(!(error instanceof Leave))throw error;
        await this.handleLeave(error,sp);
        continue;
      }
      if(result===undefined){
        report.blocked={library,ordinal};
        const reason=hasHandler(library,ordinal)?'当前调用条件暂不支持 ':'尚未实现 ';
        throw Error(reason+library+' #'+ordinal+'，已停止运行，本次更改未保存。');
      }
      cpu.returnFromHost(result,lr);
    }
  }

  private async handleLeave(error:Leave,stackTop:number){
    const {cpu,thread}=this,mark=thread.marks.at(-1);
    if(!mark||thread.exceptions.length>=16)throw error;
    const handler=findLeaveHandler(cpu,this.link,thread.stackStart,stackTop);
    if(!handler)throw error;
    // A Symbian TRAP destroys CleanupStack entries on Leave. The compiled
    // catch body then reads the reason through __cxa_begin_catch/GetReason.
    await this.popCleanup(this.cleanup.length-mark.depth,true);
    thread.marks.pop();
    const ptr=this.allocate(8,true);
    thread.exceptions.push({ptr,reason:error.reason,caught:false});
    cpu.u32(ptr,this.link.virtual('drtaeabi.dll',207)+8);
    cpu.u32(ptr+4,error.reason);
    for(let i=1;i<=14;i++)cpu.reg(i,handler.registers[i]);
    cpu.reg(0,ptr);
    cpu.branch(handler.landing);
  }

  private async popCleanup(count:number,destroy:boolean){
    const {cpu}=this;
    if(count<0||count>this.cleanup.length-(this.thread.marks.at(-1)?.depth??0))
      throw Error('S60 CleanupStack 下溢');
    for(let i=0;i<count;i++){
      const item=this.cleanup.pop()!;
      if(!destroy)continue;
      if(item.close)item.close();
      else if(item.destroy)await this.invoke(item.destroy,item.ptr);
      else if(item.base&&item.ptr)await this.invoke(cpu.u32(cpu.u32(item.ptr)+4),item.ptr);
      else this.heap.free(item.ptr,0);
    }
  }

  private errno(code?:number){
    // The linker leaves the first RAM page free. Child threads reserve a
    // word above the descending stack, released with the stack chunk.
    // Reporting ENOMEM must work even if the guest heap is completely full.
    const ptr=this.thread.id===1?RAM_BASE:this.thread.stackTop;
    if(code!==undefined)this.cpu.u32(ptr,code);
    return ptr;
  }

  private screenAddress(){
    const address=this.ui.display.mapLcd(n=>this.reserveChunk(Math.ceil(n/4096)*4096));
    return address?address-lcdPixelOffset:0;
  }

  private reserveChunk(length:number,maximum=length){
    if(this.chunkSpace instanceof SharedPages)length=Math.ceil(Math.max(1,length)/4096)*4096;
    if(length+this.copied>64*1024*1024)return 0;
    const base=this.chunkSpace instanceof SharedPages?
      this.chunkSpace.reserve(length,maximum):this.chunkSpace.alloc(length);
    if(base)this.copied+=length;
    return base;
  }

  private allocate(length:number,required:boolean,heap=this.heap){
    if(length>this.cpu.size&&!required)return 0;
    // View transitions can briefly retain two sets of small glyphs and
    // descriptors. The EXE's heap byte limit is independent of block count.
    if(heap.allocations.size>=65536)throw Error('S60 分配块过多');
    this.copied+=Math.min(length,heap.left);
    if(this.copied>64*1024*1024)throw Error('S60 初始化内存超过预算');
    const p=heap.alloc(length);
    if(!p && required)throw Error('S60 堆内存不足');
    return p;
  }

  private reallocate(ptr:number,length:number){
    if(!ptr)return this.allocate(length,false);
    if(length>this.cpu.size)return 0;
    this.copied+=length+Math.min(length,this.heap.allocationLength(ptr,0));
    if(this.copied>64*1024*1024)throw Error('S60 内存操作超过预算');
    return this.heap.realloc(ptr,length,false,0);
  }

  // Symbian descriptors may have borrowed views into the old cell.
  // Use the same in-place shrink/grow policy as User::ReAlloc.
  private resizeCell(ptr:number,length:number,neverMove=false){
    if(!ptr)return this.allocate(length,false);
    if(this.heap.shrinkInPlace(ptr,length))return ptr;
    if(length>this.cpu.size)return 0;
    const growth=length-this.heap.allocationLength(ptr);
    if(this.heap.growInPlace(ptr,length)){
      this.copied+=growth;
      if(this.copied>64*1024*1024)throw Error('S60 内存操作超过预算');
      return ptr;
    }
    return neverMove?0:this.reallocate(ptr,length);
  }

  private memory(dst:number,src:number,size:number,fill=false){
    this.copied+=size;
    if(this.copied>64*1024*1024)throw Error('S60 内存操作超过预算');
    if(size && fill)this.cpu.fill(dst,src,size);
    else if(size)this.cpu.write(dst,this.cpu.read(src,size));
    return dst;
  }

  private compareBytes(a:number,alen:number,b:number,blen:number){
    const size=Math.min(alen,blen);
    this.copied+=2*size;
    if(this.copied>64*1024*1024)throw Error('S60 内存比较超过预算');
    if(size){
      const left=this.cpu.read(a,size),right=this.cpu.read(b,size);
      for(let i=0;i<size;i++)if(left[i]!==right[i])return left[i]-right[i];
    }
    return alen-blen;
  }

  private async vector(ptr:number,count:number,size:number,callback:number,destroy=false){
    if(!size||count*size>this.cpu.size)throw Error('S60 C++ 数组大小无效');
    if(!count||!callback)return ptr;
    this.cpu.range(ptr,count*size);
    this.callCost+=count/32;
    if(this.callCost>MAX_CALLS*(this.handlingInput||this.sliceStart===0&&this.ui.appUi?2:1))
      throw Error('S60 数组回调次数超过预算');
    for(let i=0;i<count;i++)await this.invoke(callback,ptr+(destroy?count-i-1:i)*size);
    return ptr;
  }

  private runActive(object:number){
    return this.runEvent(()=>this.invoke(this.cpu.u32(this.cpu.u32(object)+4*4),object),object);
  }

  // User input also reaches Avkon via an active object on device. Restore
  // its caller and cleanup level on Leave. Guest active objects get their
  // own RunError first. Never swallow faults or broken exception scopes.
  private async runEvent(run:()=>Promise<unknown>,object?:number,errorSlot=5){
    const {cpu,thread}=this;
    const saved=Uint32Array.from({length:17},(_,i)=>cpu.reg(i));
    const depth=thread.depth,cleanup=this.cleanup.length,marks=thread.marks.length,exceptions=thread.exceptions.length;
    try{
      // An Avkon key dispatch may destroy both observers and their owner
      // before it unwinds. Avoid recycling their addresses in the same event.
      if(object===undefined)await this.heap.withDeferredReuse(run);
      else await run();
    }catch(error){
      if(!(error instanceof Leave)||thread!==this.thread||thread.marks.length!==marks||
          thread.exceptions.length!==exceptions||this.cleanup.length<cleanup)throw error;
      thread.depth=depth;
      saved.forEach((value,i)=>cpu.reg(i,value));
      await this.popCleanup(this.cleanup.length-cleanup,true);
      const reason=object===undefined?error.reason:
        await this.invoke(cpu.u32(cpu.u32(object)+errorSlot*4),object,error.reason)|0;
      if(!reason)return;
      if(!(error instanceof OfflineLeave)||reason!==-18||!this.ui.appUi||thread.id!==1){
        if(object===undefined)throw error;
        throw new Leave(reason,'RunError');
      }
      if(object===undefined)this.panel.unavailable(this.scheduler.nowUs);
      const warnings=this.report.warnings??=[];
      const message='无法打开'+error.service+'（KErrNotReady）。';
      if(!warnings.includes(message))warnings.push(message);
    }
  }

  private currentProcess(address:number){
    const handle=this.cpu.u32(address);
    return handle===currentProcessHandle||this.servers.ownsProcess(handle,this.thread);
  }

  private async runChild(child:GuestThread){
    const parent=this.thread;
    // Completing a request on the caller or the main thread only queues
    // work for its existing scheduler. Neither is a suspended child.
    if(child===parent||child.id===1)return 0;
    // A worker may synchronously launch its own helper on the process
    // heap. Other cross-worker wakes still use the main scheduler.
    if(parent.id!==1&&this.workerParents.get(child)!==parent)throw Error('S60 暂不支持跨线程嵌套切换');
    parent.save();
    this.thread=child;
    child.restore();
    try{
      await child.run();
    }catch(error){
      if(!(error instanceof Exit)||error instanceof ProcessExit)throw error;
      child.completeExit(error.code);
    }finally{
      if(child.exited){
        this.gles?.releaseThread(child.id);
        this.http.closeThread(child.scheduler);
        this.streams.closeThread(child.scheduler);
        this.midi.closeThread(child.scheduler);
        this.sockets.closeThread(child.scheduler);
        this.images.closeThread(child.scheduler);
        this.transforms.closeThread(child.scheduler);
        this.mediaImages.closeThread(child.scheduler);
        this.messaging.closeThread(child.scheduler);
        this.threads.closeOwned();
        this.servers.closeOwnedProcesses(child);
        await this.queues.closeOwned(child);
        this.chunks.closeOwned();
        this.fs.closeOwned();
        closeRequests(this.cpu,child.scheduler.signals);
        // A shared heap belongs to the parent. Only the child's stack
        // occupies chunkSpace in that case.
        this.chunkSpace.free(this.allocators.forget(child),0);
      }
      child.save();
      this.thread=parent;
      parent.restore();
    }
    return 0;
  }

  // Arithmetic, per-character and per-pixel operations never suspend the guest.
  // Avoid queuing a microtask for every element of an inner loop.
  private dispatch(call:LibraryCall,a=this.cpu.reg(0),b=this.cpu.reg(1)):number|undefined|Promise<number|undefined>{
    const {library,ordinal:n}=call;
    const {cpu}=this;
    // GDI and FBS calls complete synchronously without foreground callbacks.
    if(library==='libgles_cm.dll'){
      this.gles??=new SymbianGles(cpu,this.ui.display,ptr=>this.ui.windowGeometry(ptr),
        size=>this.reserveChunk(Math.ceil(size/4096)*4096),ptr=>this.chunkSpace.free(ptr),this.ui.bitmaps);
      return this.gles.call(n,this.thread.id);
    }
    if(library==='fbscli.dll'){
      // FBS SESSION.CPP: the static connection is per thread and reference counted.
      const session=this.thread.fbsSession;
      if(n===44||n===45){cpu.fill(a,0,12);return a;}
      if(n===37)return session?.address??0;
      if(n===41||n===221){
        if(session){session.count++;return 0;}
        if(n===221&&!this.fs.session(a))return -8;
        const address=this.heap.alloc(64);
        if(!address)return -4;
        cpu.u32(address,this.nextHandle++);
        this.thread.fbsSession={address,count:1,heap:this.heap};
        return 0;
      }
      if(n===36){
        if(session&&!--session.count){
          session.heap.free(session.address);
          this.thread.fbsSession=undefined;
        }
        return 0;
      }
    }
    if(library==='gdi.dll'||library==='fbscli.dll')return this.ui.call(call,a,b);
    if(library==='libm.dll')return openCMath(cpu,n);
    if(library==='libc.dll'||library==='estlib.dll'){
      const primitive=stringPrimitive(library,n);
      if(primitive!==undefined)return openCString(cpu,this.des,primitive,()=>0);
    }
    if(library==='drtaeabi.dll'&&(n===135||n===155)){
      const x=n===135?a|0:a,y=n===135?b|0:b;
      if(y===0)throw Error('S60 整数除零');
      cpu.reg(1,x%y);
      return Math.trunc(x/y);
    }
    if(library==='euser.dll'){
      if(isPtrConstructor(n))return this.des.call(n);
      switch(n){
        case 1649:case 1651:{ // TRect::Width / Height
          const p=a+(n===1651?4:0);
          return cpu.u32(p+8)-cpu.u32(p);
        }
        case 758:case 966:
        case 1718:case 1719:case 1733:case 1736:case 1806:case 1807:case 1822:case 1826:
          return this.des.call(n);
        case 1553:case 243:
          return this.arrays.call(library,n)??this.fixed.call(n)??this.ui.settings.at(cpu.reg(0),cpu.reg(1));
        case 891:case 1116:{
          const capacity=(this.heap.allocationLength(cpu.reg(1),0)-4)/(n===891?1:2);
          cpu.reg(2,capacity);
          return this.des.call(n===891?817:1028);
        }
      }
    }
    return this.dispatchService(call);
  }

  private accountFread(records:number|undefined,size:number){
    if(!records||records<0)return;
    const bytes=records*size;
    this.bytesReadInSlice+=bytes;
    // Successful scalar reads use the buffered FILE path. The descriptor,
    // file, trap and CPU budgets still apply. Failed/EOF polls pay full cost.
    if(bytes>0&&bytes<=8)this.callCost=Math.max(0,this.callCost-0.1875);
  }

  private streamCall(n:number){
    return this.buffers.streamCall(n,ptr=>this.cleanup.push({ptr,close:()=>this.buffers.closeWriter(ptr)}))
      ??this.ini.call(n,ptr=>this.cleanup.push({ptr,close:()=>this.ini.close(ptr)}))
      ??this.fileStreams.call(n,ptr=>this.cleanup.push({ptr,close:()=>this.fileStreams.close(ptr)}));
  }

  private async dispatchService(call:LibraryCall):Promise<number|undefined> {
    const {library,ordinal:n}=call;
    const {cpu,des,report}=this;
    const a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2);
    if(library==='egul.dll'&&n===109)return this.arrays.appendText(b,'Sans Serif');
    const array=this.arrays.call(library,n);
    if(array!==undefined)return array;
    if(library==='imageconversion.dll'||library==='CImageDecoder')return this.images.call(library,n,this.scheduler);
    if(library==='bitmaptransforms.dll')return this.transforms.call(n,this.scheduler);
    if(this.thread.id===1&&(library==='animation.dll'||library==='CBasicAnimation'||library==='CICLAnimationDataProvider'))
      return this.animations.call(library,n);
    if(this.thread.id===1&&(library==='commondialogs.dll'||library==='CAknMemorySelectionDialog'||library==='CAknFileSelectionDialog'))
      return this.commonDialogs.call(library,n,()=>this.modalKey('选择文件'));
    if(library==='mediaclientimage.dll'||library==='CMdaImageDescToBitmapUtility'||
        library==='CMdaImageFileToBitmapUtility'||library==='CMdaBitmapScaler')
      return this.mediaImages.call(library,n,this.scheduler);
    if(library==='mediaclientaudio.dll'||library==='CMdaAudioPlayerUtility')
      return this.players.call(library,n,this.scheduler);
    if(library==='midiclient.dll'||library==='CMidiClientUtility')return this.midi.call(library,n,this.scheduler);
    if(library==='mmfcontrollerframework.dll'||library==='CMmfSelector')return this.mmf.call(library,n);
    if(library==='mmfserverbaseclasses.dll'||library==='CMMFDataBuffer')return this.mmfServer.call(library,n);
    if(library==='avkon.dll'&&n===120){
      const result=this.ui.wrapText(this.fixed);
      if(result===-9)throw new Leave(result,'WrapToStringAndClipL');
      return result;
    }
    if(library==='avkon.dll'&&n>=238&&n<=242)return this.columns.iconArray(n);
    if(library==='CAknSingleGraphicStyleListBox'||library==='CAknDoubleGraphicStyleListBox'||library==='CListBoxView'||
       library==='avkon.dll'&&[2310,2311,2313,2315,2322,2564,2565,2584,2585,3283,3286,3321,3377,3383].includes(n)||library==='eikctl.dll'||library==='eikcoctl.dll'){
      const result=this.ui.graphics?.call(library,n,this.invoke.bind(this));
      if(result!==undefined)return result;
    }
    if(library==='eikctl.dll'){
      const result=this.columns.call(n);
      if(result!==undefined)return result;
    }
    if(library==='mediaclientaudiostream.dll'||library==='CMdaAudioOutputStream')
      return this.streams.call(library,n,this.scheduler,this.threads.scheduleDevice(this.runChild.bind(this)));
    if(library==='CTrapCleanup'&&(n===0||n===1)&&this.thread.trapHandler===a){
      this.thread.trapHandler=cpu.u32(a+4);
      if(n===1)this.heap.free(a,0);
      return 0;
    }
    if(library==='etext.dll'&&n===77){ // CParaFormat::NewLC
      const ptr=await this.text.call(library,74);
      if(!ptr)return;
      this.cleanup.push({ptr,base:true});
      return ptr;
    }
    if(library==='apmime.dll'&&(n===59||n===63||n===61||n===65)){
      const type=n===59||n===63?des.read8(b):'';
      des.initBuf8(a,256);des.write8(a,type.slice(0,256));
      cpu.u32(a+264,0);
      return a;
    }
    if(library==='apparc.dll'||library==='bafl.dll'){
      const line=this.commandLines.call(library,n);
      if(line!==undefined)return line;
    }
    if(library==='eikcore.dll'&&n===462&&a&&a===this.ui.appUi)
      return this.drives.appLanguage(report.exe); // CEikAppUi::ApplicationLanguageL
    if(library==='eikcore.dll'&&(n===298||n===299)){
      const stem=report.exe.split('\\').at(-1)!.slice(0,-4);
      des.initBuf16(a,256);
      des.write16(a,report.exe.slice(0,2)+'\\resource\\apps\\'+stem+(n===298?'.mbm':'.rsc'));
      return a;
    }
    if(library==='commonui.dll'){
      // CommonUi/src/ErrorUI.cpp uses a non-blocking global note for
      // both entry points. Keep it local to the virtual screen.
      if(n>=56&&n<=59){
        if(this.errorHandlers.size>=64)throw new Leave(-4,'CErrorUI');
        const ptr=this.allocate(20,true);
        cpu.u32(ptr,ptr+8);
        cpu.u32(ptr+8,this.link.virtual(library,61));
        cpu.u32(ptr+12,this.link.virtual(library,60));
        cpu.u32(ptr+16,this.link.virtual('euser.dll',2129));
        this.errorHandlers.add(ptr);
        if(n>=58)this.cleanup.push({ptr,base:true});
        return ptr;
      }
      if(this.errorHandlers.has(a)){
        if(n===54||n===55){
          const code=b|0;
          if(!code||code===-3)return 0;
          const message='系统错误（'+code+'）';
          this.panel.infoPrint(message,this.scheduler.nowUs);
          this.ui.invalidateFrame();
          const warnings=this.report.warnings??=[];
          if(warnings.length<64&&!warnings.includes(message))warnings.push(message);
          return 1;
        }
        if(n>=60&&n<=62){
          this.errorHandlers.delete(a);
          if(n===60)this.heap.free(a,0);
          return a;
        }
      }
      // No external handlers registered. The application can still keep
      // a CDocumentHandler and ask whether a type is supported.
      if(n===31||n===32||n===36||n===37){
        if(this.documentHandlers.size>=64)throw new Leave(-4,'CDocumentHandler');
        const ptr=this.allocate(20,true);
        cpu.u32(ptr,ptr+8);cpu.u32(ptr+8,this.link.virtual(library,46));
        cpu.u32(ptr+12,this.link.virtual(library,45));cpu.u32(ptr+16,this.link.virtual('euser.dll',2129));
        this.documentHandlers.set(ptr,0);
        if(n>=36)this.cleanup.push({ptr,base:true});
        return ptr;
      }
      if(!this.documentHandlers.has(a))return;
      if(n===27){this.documentHandlers.set(a,b);return 0;}
      if(n===20||n===41||n===42)return 0;
      if(n===24){cpu.u32(b,0);return -1;}
      if(n===28||n===29||n===30||n===43||n===44)throw new Leave(-5,'CDocumentHandler::OpenFileL');
      if(n>=45&&n<=47){
        this.documentHandlers.delete(a);
        if(n===45)this.heap.free(a,0);
        return a;
      }
    }
    if(library==='apgrfx.dll'){
      if(n===118){ // TApaTask::EndTask requests an orderly shutdown.
        // Snapshot the target, never a borrowed TApaTask on the guest stack.
        // No host task or other app can be addressed by this guest.
        const ui=this.ui.appUi;
        if(ui&&this.ui.ownsTask(a)&&this.thread.id===1)this.scheduler.schedule(0,async()=>{
          if(this.ui.appUi===ui)await this.runEvent(()=>this.invoke(cpu.u32(cpu.u32(ui)+24*4),ui,0x100));
        });
        return 0;
      }
      if(n===58||n===60||n===61||n===63){
        const name=this.ui.groupName(a,n===60||n===63?b:undefined,this.link.main.image.uid3);
        if(!name)throw new Leave(-1,'CApaWindowGroupName');
        if(n>=61)this.cleanup.push({ptr:name,base:true});
        return name;
      }
      if(n>=19&&n<=21||n===26||n===27){ // No external apps or document handlers.
        return this.appSessions.has(cpu.u32(a))?-1:-8;
      }
      if(n===28||n===29){cpu.u32(a,0);return a;}
      if(n===25){
        if(cpu.u32(a))return -14;
        if(this.appSessions.size>=32)return -4;
        const handle=this.nextHandle++;
        this.appSessions.set(handle,undefined);cpu.u32(a,handle);return 0;
      }
      if(n===152||n===153){ // No external MIME handlers in the private application list.
        if(!this.appSessions.has(cpu.u32(a)))return -8;
        cpu.u32(c,0);
        return -1;
      }
      if(n===173){ // RApaLsSession::IsProgram is scoped to installed EXEs.
        if(!this.appSessions.has(cpu.u32(a)))return -8;
        if((cpu.u32(b)&0xfffffff)>256)return -28;
        const name=des.read16(b).toLowerCase();
        cpu.u32(c,Number(this.drives.executables.some(path=>path.toLowerCase()===name)));
        return 0;
      }
      // APGCLI.CPP: each RApaLsSession owns its enumeration cursor.
      // Only the installed package can contribute applications.
      if(n===143||n===144||n===172){
        const handle=cpu.u32(a);
        if(!this.appSessions.has(handle))return -8;
        if(n===172)cpu.u32(b,this.drives.applications.size);
        else{
          if(n===143&&b)return -5;
          this.appSessions.set(handle,this.drives.applications.keys());
        }
        return 0;
      }
      if(n>=147&&n<=149){
        const handle=cpu.u32(a);
        if(!this.appSessions.has(handle))return -8;
        if(n===149&&c)return -5;
        const uid=n===147?c:this.appSessions.get(handle)?.next().value;
        if(uid===undefined)return 1; // RApaLsSession::ENoMoreAppsInList
        const path=this.drives.applications.get(uid);
        if(!path)return -1;
        const name=path.split('\\').at(-1)!.slice(0,-4);
        cpu.u32(b,uid);
        des.write16(b+4,path);des.write16(b+524,name);des.write16(b+1044,name);
        return 0;
      }
      if(n===323){this.appSessions.delete(cpu.u32(a));cpu.u32(a,0);return 0;}
    }
    if(library==='apparc.dll'&&(n===22||n===25)){ // TApaAppInfo
      cpu.u32(a,0);
      for(let i=0;i<3;i++)des.initBuf16(a+4+520*i,256);
      return a;
    }
    if(library==='avkon.dll'&&n===14)return this.ui.appUi?this.fs.completeWithAppPath(a,report.exe):-5;
    // apaapp.cpp: AppFullName delegates to DllName, both return TFileName by value.
    if(library==='apparc.dll'&&(n===132||n===135)){
      des.initBuf16(a,256);des.write16(a,report.exe);return a;
    }
    if(library==='featdiscovery.dll'||library==='CFeatureDiscovery')return this.features.call(library,n);
    if(library==='platformenv.dll'&&paths.has(n)){
      if(!this.pathInfo.has(n)){
        const value=paths.get(n)+'\\',ptr=this.allocate(4+2*value.length,true);
        cpu.u32(ptr,value.length);
        for(let i=0;i<value.length;i++)cpu.u16(ptr+4+2*i,value.charCodeAt(i));
        this.pathInfo.set(n,ptr);
      }
      return this.pathInfo.get(n);
    }
    if(library==='sysutil.dll'&&n===9){ // SysUtil::GetSWVersion
      const text=softwareVersion.slice(0,Math.min(cpu.u32(a+4),64));
      des.write16(a,text);
      return text.length===softwareVersion.length?0:-40; // KErrTooBig on truncation
    }
    if(library==='hal.dll'&&(n===2||n===5)){
      // halu.def: HAL::Set. No virtual attributes have ESettable, including
      // EMouseState on a keypad handset. Never change host device settings.
      return -5; // KErrNotSupported
    }
    if(library==='hal.dll'&&(n===1||n===4)){
      // HAL::Get(device, attribute, value). This profile exposes only
      // device zero, the same display as the two-argument overload.
      if(n===4&&a!==0)return -5;
      const attribute=n===4?b:a,out=n===4?c:b;
      if(attribute===78){ // EDisplayMemoryAddress, guest address only
        const addr=this.screenAddress();
        if(!addr)return -4;
        cpu.u32(out,addr);return 0;
      }
      // hal_data.h: EMemoryRAM, EMemoryRAMFree and EMemoryROM. No ROM image.
      const value=attribute===15?cpu.size:attribute===16?this.ram.left:attribute===17?0:hal.get(attribute);
      if(value===undefined)return -5; // KErrNotSupported
      cpu.u32(out,value);return 0;
    }
    if(library==='esock.dll'||library==='insock.dll'||library==='RConnection')
      return this.sockets.call(library,n);
    if(library==='commdb.dll'||library==='apengine.dll'||library==='commsdat.dll')return this.commDb.call(library,n);
    if(library==='centralrepository.dll')return this.repository.call(n);
    if(library==='connmon.dll')return this.connmon.call(n);
    if(library==='alarmclient.dll')return this.alarms.call(n);
    if(library==='favouritesengine.dll')return this.favourites.call(n);
    if(library==='swinstcli.dll'||library==='RSWInstLauncher')return this.installerClient.call(library,n);
    if(library==='hwrmlightclient.dll'||library==='CHWRMLight')return this.lights.call(library,n);
    if(library==='hwrmvibraclient.dll'||library==='CHWRMVibra')return this.vibra.call(library,n);
    if(library==='etel.dll')return this.etel.call(n);
    if(library==='etel3rdparty.dll'||library==='CTelephony'){
      if(library==='etel3rdparty.dll'){
        const battery=this.devices.battery;
        const result=telephonyCall(cpu,des,n,this.phones.get(a),battery&&(()=>battery.read()));
        if(result!==undefined)return result;
      }
      if(n===53||n===54){
        const ptr=this.allocate(12,true);
        cpu.u32(ptr,ptr+4);
        for(let i=0;i<2;i++)cpu.u32(ptr+4+4*i,this.link.virtual('CTelephony',i));
        this.phones.set(ptr,new TelephonyNotifications(cpu));
        if(n===54)this.cleanup.push({ptr,base:true});
        return ptr;
      }
      if(library==='CTelephony'&&this.phones.has(a)){
        this.phones.get(a)!.close();
        this.phones.delete(a);
        if(n===1)this.heap.free(a,0);
        return 0;
      }
    }
    if(library==='sendui.dll'||library==='CSendUi'||library==='CMessageData')return this.sendUi.call(library,n);
    if(library==='remconinterfacebase.dll'||library==='remconcoreapi.dll')return this.remcon.call(library,n);
    if(library==='flogger.dll'){
      // Volatile diagnostic ring for the guest. Never write a log to a host
      // pathname or include its (potentially private) text in launch reports.
      if(n===1){this.loggers.set(a,{connected:false,open:false});cpu.u32(a,0);return a;}
      if(n===10)return 0; // static WriteFormat
      const logger=this.loggers.get(a);
      if(!logger)return;
      switch(n){
        case 2: logger.connected=true;return 0;
        case 3: logger.open=logger.connected;return 0;
        case 4: return logger.connected?0:-8;
        case 5: return Number(logger.open);
        case 7: return 0;
        // Keep only the template for WriteFormat. Never expand potentially
        // sensitive varargs into the diagnostic ring.
        case 9:case 11:
          if(logger.open){
            this.logs.push(des.read16(b).slice(0,512));
            if(this.logs.length>64)this.logs.shift();
          }
          return 0;
        case 13:this.loggers.delete(a);return 0;
        case 14:logger.open=false;return 0;
      }
      return;
    }
    if(library==='cntmodel.dll')return this.contacts.call(n);
    if(library==='ptiengine.dll')return this.pti.call(n);
    if(library==='MPtiLanguage')return this.pti.language(n);
    if(library==='charconv.dll'){
      if(n===14)return detectCharacterSet(cpu,des,this.fixed);
      if(n===19||n===20){
        const ptr=availableCharacterSets(cpu,this.fixed);
        if(n===20)this.cleanup.push({ptr,base:true});
        return ptr;
      }
      if(n===28||n===29){ // CCnvCharacterSetConverter::NewL / NewLC
        const ptr=this.allocate(16,true);
        cpu.u32(ptr,ptr+4);
        cpu.u32(ptr+4,this.link.virtual('CCnvCharacterSetConverter',0));
        cpu.u32(ptr+8,this.link.virtual('CCnvCharacterSetConverter',1));
        cpu.u32(ptr+12,0);
        this.converters.set(ptr,0);
        if(n===29)this.cleanup.push({ptr,base:true});
        return ptr;
      }
      if(n<30||n>32)return convertCharacters(cpu,des,n,this.converters,size=>this.allocate(size,true),
        code=>{throw new Leave(code,'CharConv');});
    }
    if(((library==='charconv.dll'&&n>=30&&n<=32)||library==='CCnvCharacterSetConverter')&&this.converters.delete(a)){
      if(n===30||n===1)this.heap.free(a,0);
      return 0;
    }
    if(library==='libc.dll'){
      switch(n){
        case 6:return this.errno();
        // Separate process-local 31-bit random()/srandom() state from rand().
        case 271:
          this.randomSeed=(Math.imul(this.randomSeed,1103515245)+12345)>>>0;
          return this.randomSeed>>>1;
        case 342:this.randomSeed=a;return 0;
        case 125:case 308:case 412:return this.environment.call(n);
        case 378:return openCToken(cpu,des,this.thread);
        case 343:case 380:case 384:return openCScan(cpu,des,n,code=>this.errno(code));
        case 47:case 221:case 276:{
          const size=n===47?a*b:n===221?a:b;
          const result=n===276?this.reallocate(a,size):this.allocate(size,false);
          if(!result&&size)this.errno(12); // ENOMEM
          return result;
        }
      }
      const value=this.openC.call(n)??this.stdio.call(n)??openCString(cpu,des,n,size=>this.allocate(size,false));
      if(n===97)this.accountFread(value,b);
      if(n===272&&value!==undefined&&value>0)this.bytesReadInSlice+=value;
      if(value!==undefined)return value;
    }
    if(library==='estlib.dll'){
      if(n===17)return this.errno();
      if(n===33){ // _epoc32_atexit
        if(!a||this.exitCallbacks.length>=256)return -1;
        this.exitCallbacks.push(a);
        return 0;
      }
      if(n===22){await this.runExitCallbacks();return 0;}
      if(n===34||n===130){
        if(n===130)await this.runExitCallbacks();
        throw new Exit(a|0);
      }
      if(n===113)return Number.parseInt(des.readCString(a,1,65536)??'',10)|0;
      if(n===263)return openCToken(cpu,des,this.thread);
      if(n===242||n===265||n===266)return openCScan(cpu,des,n===242?343:n===265?380:384,code=>this.errno(code));
      const stringOrdinal=estlibString.get(n);
      if(stringOrdinal!==undefined)return openCString(cpu,des,stringOrdinal,size=>this.allocate(size,false));
      const directory=this.openC.estlib(n);
      if(directory!==undefined)return directory;
      const ordinal=estlibStdio.get(n);
      if(ordinal!==undefined){
        const value=this.stdio.call(ordinal);
        if(ordinal===97)this.accountFread(value,b);
        return value;
      }
    }
    if(library==='estlib.dll'||library==='libc.dll'){
      switch(library==='estlib.dll'?n:openCShared.get(n)){
        case 1:return 0; // CloseSTDLIB. No host FILE streams are opened.
        case 32:return this.memory(a,b,c);
        case 108:return Math.abs(a|0);
        case 116:return this.allocate(a*b,false); // calloc, heap allocations are zero-filled
        case 145:this.heap.free(a,0);return 0;
        case 166:{ // gettimeofday: 32-bit Unix seconds and microseconds.
          const ms=this.clock.wallMs(),seconds=Math.floor(ms/1000);
          if(a){cpu.range(a,8);cpu.u32(a,seconds);cpu.u32(a+4,Math.floor((ms-seconds*1000)*1000));}
          if(b)cpu.fill(b,0,8);
          return 0;
        }
        // S60 uses little-endian ARM. Convert host words to network byte order.
        case 169:return (a>>>24|(a>>>8&0xff00)|(a<<8&0xff0000)|a<<24)>>>0; // htonl
        case 170:return (a>>>8&255)|(a&255)<<8; // htons
        case 198:return this.allocate(a,false);
        case 218:return this.reallocate(a,b);
        case 203:return this.compareBytes(a,c,b,c);
        case 214:return sortRecords(cpu,a,b,c,cpu.reg(3),this.invoke.bind(this));
        case 215:
          this.seed=(Math.imul(this.seed,1103515245)+12345)>>>0;
          return (this.seed>>>16)&0x7fff;
        case 233: // setjmp, ESTLIB LSIGNAL/JMP_MARM.CPP
          cpu.range(a,40);
          for(let i=0;i<8;i++)cpu.u32(a+4*i,cpu.reg(4+i));
          cpu.u32(a+32,cpu.reg(13));cpu.u32(a+36,cpu.reg(14));
          return 0;
        case 240:return des.sprintf(a,b);
        case 280:return des.sprintf(a,b,undefined,c);
        case 200:return des.multibyteToWide(a,b,c);
        case 241:this.seed=a;return 0;
        case 245:case 249:return des.copyString(a,b,1,n===245);
        case 246:case 260:case 262:return des.findString(a,b,n===246?'first':n===260?'last':'substring');
        case 256:return des.copyString(a,b,1,true,c);
        case 258:return des.copyPadded(a,b,c);
        case 287:case 289:return des.copyString(a,b,2,n===287);
        case 288:return des.compareStrings(a,b,2); // wcscmp
        case 291:return des.call(596); // ESTLIB wcslen (16-bit wchar_t)
        case 363:return mathFunction(cpu,Math.acos);
        case 364:return mathFunction(cpu,Math.asin);
        case 365:return mathFunction(cpu,Math.atan);
        case 366:return openCMath(cpu,31);
        case 368:return mathFunction(cpu,Math.ceil);
        case 370:return mathFunction(cpu,Math.cos);
        case 371:return mathFunction(cpu,Math.cosh);
        case 373:return mathFunction(cpu,Math.exp);
        case 374:return mathFunction(cpu,Math.expm1);
        case 375:return mathFunction(cpu,Math.abs);
        case 377:return mathFunction(cpu,Math.floor);
        case 382:return mathFunction(cpu,Math.log);
        case 383:return mathFunction(cpu,Math.log10);
        case 385:return openCMath(cpu,122);
        case 389:return mathFunction(cpu,Math.sinh);
        case 393:return mathFunction(cpu,Math.tanh);
        case 388:return mathFunction(cpu,Math.sin);
        case 390:return mathFunction(cpu,Math.sqrt);
        case 392:return mathFunction(cpu,Math.tan);
        case 270:{
          const seconds=Math.floor(this.clock.wallMs()/1000);
          if(a)cpu.u32(a,seconds);
          return seconds;
        }
      }
    }
    if(library==='MHTTPDataSupplier')return this.http.supplier(n,this.scheduler);
    if(library==='http.dll'){
      const result=this.http.call(n,this.scheduler);
      // Opening a transaction is not a connection failure. Only describe
      // the offline device here, without covering the UI during online startup.
      if(!this.panel.online&&n===48&&result&&this.thread.id===1)this.panel.unavailable(this.scheduler.nowUs);
      return result;
    }
    if(library==='inetprotutil.dll'||library==='CUri8')return this.inet.call(library,n);
    if(library==='xmlframework.dll'||library==='CXmlParser')return this.xml.call(library,n);
    if(library==='hash.dll'||library==='CMD5')return this.digests.call(library,n);
    if(library==='imut.dll'||library==='TImCodecB64')return this.imut.call(library,n);
    if(library==='lbs.dll')return this.lbs.call(n);
    if(library==='msgs.dll'||library==='CMsvSession')return this.messaging.call(library,n,this.scheduler);
    // EComu.def. No ROM plug-ins to enumerate. Only explicitly implemented
    // services can be created by UID. Other requests leave with KErrNotFound.
    if(library==='ecam.dll'&&n===2)return 0; // CCamera::CamerasAvailable, no camera plug-ins
    if(library==='ecom.dll'){
      if(n===1)return 0; // FinalClose does not close an open RHTTPSession.
      if(n===4){cpu.range(b,16);return 0;}
      if(n===14&&a===0x101f447c)return this.http.installAuthentication(b,c,this.scheduler);
      if(n===13||n===14)throw new Leave(-1,'REComSession::CreateImplementationL');
    }
    if(library==='CEnvironmentChangeNotifier'||library==='bafl.dll'&&n>=242&&n<=247)
      return this.thread.callbacks.call(library,n);
    if(library==='bafl.dll'&&n===257)return Number(this.fs.exists(a,b));
    if(library==='bafl.dll'&&(n===256||n===260||n===288))return this.fs.fileOperation(n,a,b,c,cpu.reg(3));
    if(library==='bafl.dll'&&(n===258||n===263))return Number(this.fs.pathExists(a,b,n===263));
    if(library==='bafl.dll'&&n===272){
      const status=this.fs.call(70,a,b)!;
      if(status<0&&status!==-11)throw new Leave(status,'BaflUtils::EnsurePathExistsL');
      return 0;
    }
    if(library==='bafl.dll'&&n===280)return this.fs.driveAndPath(a,b);
    if(library==='bafl.dll')return this.resourceFiles.call(n)??this.ui.call(call)??this.strings.call(n);
    if(library==='ezip.dll'||library==='RZipFileMemberReaderStream')return this.zipFiles.call(library,n);
    if(library==='ezlib.dll'&&n===32){
      const err=await this.ezlib.decompress(des);
      if(err)throw new Leave(err,'CEZDecompressor::DecompressL');
      return 0;
    }
    if(library==='ezlib.dll')return this.ezlib.call(n);
    if(library==='dfpaeabi.dll')return softFloat(cpu,n);
    if(library==='efsrv.dll'||library==='CDir'||library==='CDirScan'||library==='CFileMan'){
      const dir=this.directory.call(library,n,ptr=>this.cleanup.push({ptr,base:true}));
      return dir??(library==='efsrv.dll'?this.fs.call(n):undefined);
    }
    if(library==='eikcore.dll'&&n===297&&a===this.ui.application&&this.fs.session(b)){
      const ptr=this.allocate(8,true);
      this.ini.open(ptr);
      this.cleanup.push({ptr,close:()=>{this.ini.close(ptr);this.heap.free(ptr,0);}});
      return ptr;
    }
    if(library==='aknnotify.dll')return this.aknNotify.call(n);
    if(library==='aknicon.dll')return this.aknIcons.call(n);
    if(library==='eikcore.dll'&&(n===266||n===267)){
      this.panel.alert(des.read16(b),n===267?des.read16(c):undefined);
      return this.waitPanel();
    }
    if(library==='CFileStore')return this.stores.virtual(n);
    if(library==='HPermanentStoreBuf')return this.ini.buffer(n);
    if(library==='RFileBuf')return this.fileStreams.buffer(n);
    if(library==='CDictionaryFileStore')return this.ini.destroy(n);
    if(library==='estor.dll'){
      if(n===491||n===492){
        const value=this.ini.readHeapText(a,b)??this.fileStreams.readHeapText(a,b);
        if(value===undefined)return;
        const ptr=this.allocate(4+2*value.length,true);
        cpu.u32(ptr,value.length);
        for(let i=0;i<value.length;i++)cpu.u16(ptr+4+i*2,value.charCodeAt(i));
        if(n===492)this.cleanup.push({ptr});
        return ptr;
      }
      // File stream Close also accepts a detached (zero) handle. Give a
      // dictionary stream that owns this address first refusal.
      if(n>=395&&n<=404||n>=615&&n<=617)return this.streamDictionaries.call(n);
      const value=this.stores.call(n)??this.streamCall(n);
      // RReadStream decodes one scalar at a time. Charge successful
      // fixed-width reads as small operations. EOF leaves before here.
      // File and dictionary reads already account for the actual bytes.
      if(value!==undefined&&readWidths.has(n))this.callCost=Math.max(0,this.callCost-0.75);
      return value;
    }
    if(library==='CActiveScheduler'&&(n===0||n===1))return this.closeScheduler(a,n===1);
    if(library==='CIdle'||library==='CPeriodic'||library==='CHeartbeat'||library==='CAsyncCallBack')return this.thread.callbacks.call(library,n);
    if(library==='sdpagent.dll'||library==='sdpdatabase.dll'){
      const result=this.sdp.call(library,n);
      if(result!==undefined||library==='sdpagent.dll')return result;
    }
    if(library==='bluetooth.dll'||library==='btextnotifiers.dll'||library==='sdpdatabase.dll'||
        library==='euser.dll'&&(n>=1420&&n<=1435||n===2064))
      return this.notifiers.call(library,n);
    if(library==='euser.dll'){
      if(n>=1139&&n<=1152||n>=1177&&n<=1194||n>=1829&&n<=1833||n===2195)
        return this.ui.direct.call(library,n)??this.regions.call(n);
      const object=this.objects.call(n);
      if(object!==undefined)return object;
      const fixed=n===244||n===1557||n===1599?this.fixed.keyCall(n,this.invoke.bind(this)):this.fixed.call(n);
      if(fixed!==undefined)return fixed;
      const buffer=this.buffers.call(n);
      if(buffer!==undefined)return buffer;
      if((n>=149&&n<=174)||(n>=392&&n<=413)||n===1521||n===1522){
        const queue=queueCall(cpu,n);
        if(queue!==undefined)return queue;
      }
      switch(n){
        case 666:{ // User::Available returns total free space and the largest free cell.
          cpu.u32(a,this.heap.largestFreeBlock);
          return this.heap.left;
        }
        case 665:return this.allocators.address(this.thread);
        case 618:return this.allocators.select(this.thread,a);
        case 1363:return this.allocators.create(a,b,c,cpu.reg(3),cpu.argument(4));
        case 31:case 32:return this.allocators.access(a,n===31);
        case 33:case 34:case 35:case 36:case 37:{
          const heap=this.allocators.lookup(a);
          if(!heap)return;
          if(n===33){heap.free(cpu.u32(b));cpu.u32(b,0);return 0;}
          // Heap.alloc clears every cell, including cells reused by AllocZ(L).
          // The cleanup operation must use this heap even after SwitchHeap.
          const ptr=this.allocate(b,false,heap);
          if(!ptr&&n!==35)throw new Leave(-4,'RAllocator::Alloc');
          if(n===36)this.cleanup.push({ptr,close:()=>heap.free(ptr)});
          return ptr;
        }
        case 694:case 695:case 698:case 1604:case 1605:case 1606:{
          const heap=this.allocators.lookup(a);
          if(!heap)return;
          if(n===694){heap.free(b);return 0;}
          if(n===695)return this.allocate(b,false,heap);
          if(n===698)return 0; // No decommit on fixed mappings.
          if(n===1604)return heap.allocationLength(b);
          if(n===1605){cpu.u32(b,heap.usage.used);return heap.allocations.size;}
          cpu.u32(b,heap.freeBlocks.reduce((size,block)=>Math.max(size,block.end-block.start),0));
          return heap.left;
        }
        // An RBuf created with a capacity is a writable TPtr owning its
        // allocation. HBufC-backed RBufs have a different descriptor kind.
        case 900:case 901:case 1125:case 1126:return des.assignHeap(n,a,b,this.heap.allocationLength(a));
        case 2030:case 2033:case 2053:case 2056:
          return this.initBuffer(a,0,0,0);
        case 2011:case 2019:case 2020:case 2021:case 2022:case 2023:case 2024:case 2027:
        case 2034:case 2042:case 2043:case 2044:case 2045:case 2046:case 2047:case 2050:{
          // kernel/eka/common/des8.cpp and des16.cpp. Create(source,max)
          // copies the leftmost min(length,max) units into an owned cell.
          const width=n>=2034?2:1,op=width===2?n-23:n;
          const source=op===2019||op===2020||op===2022||op===2023?des.source(b,width):undefined;
          const capacity=source?(op===2020||op===2023?c:source.length):b;
          if(capacity>0xfffffff)throw Error('S60 RBuf 长度无效');
          const ptr=capacity?this.allocate(capacity*width,false):0;
          if(capacity&&!ptr){
            if(op===2011||op>=2022&&op<=2024)throw new Leave(-4,'RBuf::CreateL');
            return -4;
          }
          const length=source?Math.min(capacity,source.length):op===2011||op===2027?capacity:0;
          if(source&&length)this.memory(ptr,source.ptr,length*width);
          this.initBuffer(a,ptr,capacity,length);
          return 0;
        }
        case 2025:case 2026:case 2048:case 2049:{ // RBuf::ReAlloc(L)
          if(cpu.u32(a)>>>28!==2)return;
          const width=n>=2048?2:1,{ptr,length}=des.source(a,width);
          if(b>0xfffffff||b<length)throw Error('S60 RBuf 长度无效');
          if(!b)this.heap.free(ptr,0);
          const next=b?this.resizeCell(ptr,b*width):0;
          if(b&&!next){
            if(n===2026||n===2049)throw new Leave(-4,'RBuf::ReAllocL');
            return -4;
          }
          this.initBuffer(a,next,b,length);
          return 0;
        }
        case 2012:case 2035:{
          if(cpu.u32(a)>>>28!==2)return;
          this.cleanup.push({ptr:a,close:()=>{
            if(cpu.u32(a)>>>28!==2)throw Error('S60 RBuf 清理时类型无效');
            this.heap.free(cpu.u32(a+8),0);
            this.initBuffer(a,0,0,0);
          }});
          return 0;
        }
        case 2013:case 2036:{
          const saved=cpu.read(a,12).slice();
          cpu.write(a,cpu.read(b,12));cpu.write(b,saved);
          return 0;
        }
        case 2014:case 2037:
          if(cpu.u32(a)>>>28!==2)return;
          this.heap.free(cpu.u32(a+8),0);
          this.initBuffer(a,0,0,0);
          return 0;
        case 2124: case 2125: case 2126: // CBase has no fields besides the vptr.
          if(n===2124)this.heap.free(a,0);
          return a;
        case 9:case 10:case 11:case 12:case 13:case 14:case 15:case 16:case 17:
        case 342: case 343: case 344: case 345: case 346: case 347: case 348: case 349: case 350:
        case 678: case 679: case 681: case 685: case 686: case 687:
        case 1378: case 1379: case 1381: case 1384: case 1385: case 1386:
          return this.thread.callbacks.call(library,n);
        case 63:case 64:case 65:{
          // A named RSemaphore is visible only to this guest's threads.
          const owner=n===65?cpu.reg(3):c;
          if(owner>1)return -6;
          if(this.semaphores.size>=256)return -4;
          if(n!==64&&(cpu.u32(b)&0x0fffffff)>80)return -6;
          const name=n===64?undefined:des.read16(b).toLowerCase();
          if(name&&/[^\x20-\x7e]|[*?:]/.test(name))return -28;
          const existing=name?[...this.semaphores.values()].find(s=>s.name===name):undefined;
          if(n===63&&!existing)return -1;
          if(n===65&&existing)return -11;
          const count=(n===64?b:c)|0;
          if(n!==63&&count<0)return -6;
          const handle=this.nextHandle++;
          cpu.u32(a,handle);
          this.semaphores.set(handle,existing??{name,count});
          return 0;
        }
        case 69:case 70:case 71:{
          const semaphore=this.semaphores.get(cpu.u32(a));
          if(!semaphore)return;
          if(n===69&&!semaphore.count)throw Error('S60 信号量正在等待辅助线程');
          const amount=n===70?b:1;
          if(n!==69&&amount>0x7fffffff-semaphore.count)throw Error('S60 信号量计数越界');
          semaphore.count+=n===69?-1:amount;
          return 0;
        }
        case 214:return this.fs.share(a,b); // RSessionBase::DoShare
        case 308:case 309:case 310:case 311:case 312:case 313:
        case 314:case 315:case 316:case 317:case 320:case 321:
          return this.queues.call(n,this.thread);
        case 1547:case 1548:case 1549:{
          if(n===1547&&this.servers.owns(cpu.u32(a)))return this.servers.call(n,this.thread);
          // A closed session has no server. Do not accept arbitrary IPC
          // on a live handle or forward it to the host.
          if(cpu.u32(a))return;
          if(n!==1548)return -8;
          const status=cpu.reg(3);
          setRequestStatus(cpu,status,-8);
          return 0;
        }
        case 1160:return this.threads.rename(des.read16(a));
        case 587: // Criticality belongs to the guest, never the host.
          if(a>=4&&a<=5)return -46;
          if(a>2)return -6;
          this.thread.critical=a;return 0;
        case 661:return this.thread.critical;
        case 1155:{ // RThread::Open, 64-bit TThreadId aligned at R2:R3.
          const handle=this.threads.open(cpu.u32(a),c,cpu.reg(3),cpu.argument(4));
          if(handle<0)return handle;
          cpu.u32(a,handle);
          return 0;
        }
        case 1158:case 1159:{ // RThread::Create, initially suspended.
          // A null RAllocator* selects the creator's allocator. Custom
          // guest allocators would require dispatching their virtual methods.
          const shared=n===1158,size=cpu.reg(3);
          const allocator=shared&&cpu.argument(4)?this.allocators.lookup(cpu.argument(4)):this.heap;
          if(!allocator)return -5;
          const min=shared?0:cpu.argument(4),max=shared?0:cpu.argument(5);
          const argument=cpu.argument(shared?5:6),owner=cpu.argument(shared?6:7);
          if(this.threads.owns(cpu.u32(a)))return -14;
          if(!this.threads.canCreate)return -5;
          // A private worker heap can go away before its descendants.
          // Never lend it to a nested thread.
          if(this.thread.id!==1&&(!shared||allocator!==this.mainHeap||this.workerParents.has(this.thread)))return -5;
          if(owner>1)return -6;
          if(!c||!size||min>max||(!shared&&!max)||size>cpu.size||max>cpu.size)return -6;
          // Estlib and dynamically loaded Open C also use errno. Keep
          // its aligned slot outside the guest stack in every worker.
          const tls=8;
          const stack=Math.ceil((size+tls)/4096)*4096,capacity=Math.ceil(max/4096)*4096;
          const length=stack+capacity;
          const base=this.reserveChunk(length);
          if(!base)return -4;
          const handle=this.nextHandle++;
          const heap=shared?allocator:new Heap(cpu,base,base+max);
          const child=new GuestThread(cpu,handle+1,heap,base+capacity,
            base+length-tls,this.invoke.bind(this),this.allocate.bind(this),this.link.virtual,c,argument,this.runActive.bind(this));
          child.scheduler.alignSeconds(this.clock.wallMs());
          if(shared)this.allocators.share(child);
          if(this.thread.id!==1)this.workerParents.set(child,this.thread);
          this.threads.add(handle,child,owner);
          cpu.u32(a,handle);
          return 0;
        }
        case 914:case 915:{ // RDebug::Print/Printf. Keep only the guest-local format, never expand varargs.
          const format=n===914?des.read16(a):des.readCString(a,1,4096);
          if(format===undefined)return;
          this.logs.push(format.slice(0,512));
          if(this.logs.length>64)this.logs.shift();
          return 0;
        }
        case 1783:case 1785:case 1791:case 1794:{
          const child=this.threads.get(cpu.u32(a));
          if(n===1791)return child.cancelRendezvous(b);
          if(n===1785)return child.cancelLogon(b);
          if(n===1794)child.logon(b);
          else child.rendezvous(b);
          return 0;
        }
        case 1153:this.thread.completeRendezvous(a);return 0;
        case 604:case 605:{
          const other=n===605?b:undefined;
          if(this.scheduler.takeRequest(a,other))return 0;
          if(this.aknNotify.waiting(a,other))await this.waitPanel();
          else if(!await this.images.wait(this.scheduler,a,other))await this.sockets.wait(a,other);
          if(await this.threads.waitForRequest(a,other,this.runChild.bind(this),this.frameHost&&this.waitFrame.bind(this)))return 0;
          throw Error('S60 正在等待异步请求完成');
        }
        case 1790:{ // RThread::RequestComplete(TRequestStatus*&,TInt)
          const child=this.threads.get(cpu.u32(a));
          if(child.exited)throw Error('S60 线程已退出');
          await child.scheduler.call(617,b,c);
          await this.threads.wake(child,this.runChild.bind(this));
          return 0;
        }
        case 1786:case 1795:{
          const child=this.threads.get(cpu.u32(a));
          if(child.exited)throw Error('S60 线程已退出');
          if(n===1786){child.priority=b|0;return 0;}
          return this.runChild(child);
        }
        case 196:{ // CTrapCleanup::New
          const ptr=this.allocate(16,false);
          if(!ptr)return 0;
          cpu.u32(ptr,ptr+8);cpu.u32(ptr+4,this.thread.trapHandler);
          for(let i=0;i<2;i++)cpu.u32(ptr+8+4*i,this.link.virtual('CTrapCleanup',i));
          this.thread.trapHandler=ptr;return ptr;
        }
        case 432:case 433:case 434:return this.closeScheduler(a,n===432);
        case 430:case 431:{
          if(this.schedulerTables.has(a))return;
          const table=this.allocate(32,true);
          this.schedulerTables.set(a,table);
          for(let i=0;i<8;i++)cpu.u32(table+4*i,this.link.virtual('CActiveScheduler',i));
          cpu.u32(a,table);return a;
        }
        case 424:
          this.threads.adoptActive(a);
          return this.scheduler.call(n);
        case 427:return this.thread.schedulerAddress;
        case 428:this.thread.schedulerAddress=a;return 0;
        case 508:case 509:{
          // CActiveSchedulerWait inherits CBase. A heap-allocated wait
          // may be destroyed through either the deleting or base dtor.
          if(!this.waitTable){
            const table=this.mainHeap.alloc(8);
            if(!table)throw new Leave(-4,'CActiveSchedulerWait');
            cpu.u32(table,this.link.virtual('euser.dll',511));
            cpu.u32(table+4,this.link.virtual('euser.dll',510));
            this.waitTable=table;
          }
          cpu.u32(a,this.waitTable);
          return this.scheduler.call(n);
        }
        case 510:
          if(await this.scheduler.call(511,a)===undefined)return;
          this.heap.free(a,0);
          return 0;
        case 505:
          if(this.thread.id===1&&this.frameHost&&this.ui.appUi&&report.milestones.includes('scheduler'))
            return this.scheduler.startWait(a,()=>this.displayLoop());
          return this.scheduler.call(n);
        case 426:
          if(this.thread.id!==1)return this.threads.runScheduler(this.runChild.bind(this));
          if(this.frameHost&&this.ui.appUi&&report.milestones.includes('scheduler'))
            return this.scheduler.startLoop(()=>this.displayLoop());
          return this.scheduler.call(n);
        case 882:case 924:return this.scheduler.call(n,a,b,c,this.activity);
        // us_exec.cpp: RCriticalSection starts with iBlocked=1. The
        // uncontended path doesn't touch the backing semaphore at all.
        case 462:case 463:cpu.u32(a,0);cpu.u32(a+4,1);return a;
        case 460:this.mutexes.delete(cpu.u32(a));cpu.fill(a,0,8);return 0;
        case 917:case 919:{
          // Named mutexes have the lifetime of their last handle in this
          // guest process. No other running or installed app can open one.
          if(c>1||(cpu.u32(b)&0x0fffffff)>80)return -6;
          if(this.mutexes.size>=256)return -4;
          const name=des.read16(b).toLowerCase();
          if(/[^\x20-\x7e]|[*?:]/.test(name))return -28;
          const existing=name?[...this.mutexes.values()].find(m=>m.name===name):undefined;
          if(n===917&&!existing)return -1;
          if(n===919&&existing)return -11;
          const handle=this.nextHandle++;
          cpu.u32(a,handle);
          this.mutexes.set(handle,existing??new GuestMutex(name));
          return 0;
        }
        case 458:case 918:{
          if(n===458){
            if(b>1)return -6;
            if(this.mutexes.has(cpu.u32(a)))return -14;
            cpu.u32(a+4,1);
          }
          const handle=this.nextHandle++;
          cpu.u32(a,handle);this.mutexes.set(handle,new GuestMutex());
          return 0;
        }
        case 459:case 461:case 922:case 923:{
          const mutex=this.mutexes.get(cpu.u32(a));
          const enter=n===459||n===922;
          if((n===459||n===461)&&!cpu.u32(a)){
            if(cpu.u32(a+4)!==Number(enter))return;
            cpu.u32(a+4,Number(!enter));return 0;
          }
          if(!mutex||(!mutex.depth&&!enter))return;
          if(n===459&&mutex.depth)throw Error('S60 线程正在等待临界区');
          if(enter){
            if(mutex.owner&&mutex.owner!==this.thread.id)await mutex.wait(this.thread);
            mutex.acquire(this.thread);
          }else{
            const next=mutex.release(this.thread);
            if(next)await this.threads.wake(next,this.runChild.bind(this));
          }
          if(n===459||n===461)cpu.u32(a+4,1-mutex.depth);
          return 0;
        }
        case 903:case 905:case 907:case 908:
        case 1700:case 1701:case 1702:case 1703:case 1704:
        case 1705:case 1706:case 1707:case 1708:case 1709:
          return this.chunks.call(n);
        case 1436:case 1437:case 1438:return -1; // No external system properties published.
        case 1439:case 1440:case 1441:return this.properties.has(cpu.u32(a))?-1:-8;
        case 1448:{ // RProperty::Attach allows an as yet undefined property.
          if(this.properties.size>=256)return -4;
          const handle=this.nextHandle++;
          this.properties.set(handle,{category:b,key:c});cpu.u32(a,handle);return 0;
        }
        case 1452:{
          const prop=this.properties.get(cpu.u32(a));
          if(!prop||prop.status)return;
          setRequestStatus(cpu,b,pending);prop.status=b;
          return 0;
        }
        case 1449:case 120: case 1311:{
          const handle=cpu.u32(a);
          if(n===120&&(handle===currentProcessHandle||this.servers.closeProcess(handle,this.thread))){
            cpu.u32(a,0);return 0;
          }
          const prop=this.properties.get(handle);
          if(prop){
            if(prop.status){
              setRequestStatus(cpu,prop.status,-3);
              prop.status=undefined;
            }
            if(n===120){this.properties.delete(handle);cpu.u32(a,0);}
            return 0;
          }
          if(n===1449)return;
          if(n===120&&this.queues.owns(handle)){
            if(await this.queues.close(handle,this.thread)===undefined)return;
            cpu.u32(a,0);return 0;
          }
          if(n===120&&this.servers.owns(handle)){
            if(await this.servers.close(handle,this.thread)===undefined)return;
            cpu.u32(a,0);return 0;
          }
          if(handle&&!this.libraries.delete(handle)&&!(n===120&&(this.chunks.close(handle)||this.fs.close(handle)||
            this.scheduler.close(handle)||this.sockets.close(handle)||this.etel.close(handle)||this.notifiers.close(handle)||this.appSessions.delete(handle)||this.alarms.close(handle)||
            this.favourites.close(handle)||this.semaphores.delete(handle)||this.mutexes.delete(handle)||this.threads.close(handle))))return undefined;
          cpu.u32(a,0);return 0;
        }
        case 1307: case 1308: case 1309: case 1310:{
          // RLibrary::Load. An optional search path cannot widen the
          // installation's sys/bin scope. Version follows TUidType on SP.
          const type=n===1307?c:n===1308?0:cpu.reg(3);
          const kind=type?cpu.u32(type):0;
          if(kind&&kind!==0x10000079)return -1;
          const lookup=this.link.openLibrary(des.read16(b),type?cpu.u32(type+8):0,
            {reserve:n=>this.reserveChunk(n),release:p=>this.chunkSpace.free(p)},
            n===1310?cpu.argument(4):undefined,type?cpu.u32(type+4):0);
          if(typeof lookup==='number')return lookup;
          if(!lookup)return -1;
          if(report.modules.length!==this.link.modules.size){
            report.modules=[...this.link.modules.keys()];
            report.linked=this.link.linked;
          }
          const handle=this.nextHandle++;
          this.libraries.set(handle,lookup);
          cpu.u32(a,handle);return 0;
        }
        case 1838:return this.libraries.get(cpu.u32(a))?.(b)??0;
        case 2060: // A TRAP scope gets a new level on the thread's cleanup stack.
          this.thread.marks.push({handler:this.thread.trapHandler,depth:this.cleanup.length});
          return this.thread.trapHandler;
        case 2061:{
          const mark=this.thread.marks.pop();
          if(!mark||a!==mark.handler||mark.depth!==this.cleanup.length)
            throw Error('S60 TRAP 清理栈不平衡');
          return 0;
        }
        case 202: case 203: case 204: case 205: {
          const count=n===202||n===204?a:1;
          await this.popCleanup(count,n<204);
          return 0;
        }
        case 207: this.cleanup.push({ptr:b,destroy:a});return 0;
        case 208: case 209: this.cleanup.push({ptr:a,base:n===208});return 0;
        case 637:{ // User::QueryVersionSupported ignores the build.
          const version=(ptr:number)=>(cpu.read(ptr,1)[0]<<24>>24)*256+(cpu.read(ptr+1,1)[0]<<24>>24);
          return Number(version(b)<=version(a));
        }
        case 1284:case 1287:case 1288:case 1289:case 1290:case 1292:case 1293:case 1294:
        case 1387:case 1388:case 1392:case 1393:case 1394:case 1395:case 1396:
        case 1540:case 1544:
        case 1291:case 1285:case 1286:case 211:case 159:case 216:case 119:
        case 402:case 403:case 404:case 405:case 406:{
          const result=await this.servers.call(n,this.thread);
          if(n===1286&&result!==undefined&&result<0)throw new Leave(result,'CServer2::StartL');
          return result;
        }
        case 1320:{ // RProcess::Kill is scoped to this guest, including calls on a worker.
          if(!this.currentProcess(a))throw Error('S60 进程句柄无效');
          throw new ProcessExit(b|0);
        }
        case 1324:case 1325:return -5; // Cannot launch another process in this profile
        case 55: case 57: case 59: case 61:{ // RArrayBase, complete and base constructors
          const step=n===57||n===61?c:8;
          if(!b||b>640||!step||step>=0x80000000)throw Error('S60 数组大小无效');
          cpu.fill(a,0,32);cpu.u32(a+8,(b+3)&~3);cpu.u32(a+20,step);return a;
        }
        case 46: case 47: case 470: case 471:
          this.heap.free(cpu.u32(a+4),0);
          cpu.u32(a,0);cpu.u32(a+4,0);cpu.u32(a+(n<100?16:8),0);return 0;
        case 466:case 469:case 478:case 1582:case 1584:case 1586:case 1588:case 1594:
        case 48:case 49:case 54:case 1511:case 472:case 473:{
          const pointers=n>=466&&n!==1511,allocated=a+(pointers?8:16);
          const size=pointers?4:cpu.u32(a+8),count=cpu.u32(a);
          let index=n===473||n===49?c:count;
          if(n===54||n===1511){
            const repeats=n===54&&!!cpu.reg(3);
            const result=await recordSearch(cpu,a,b,repeats,(x,y)=>this.invoke(c,x,y));
            index=result.index;
            if(n===1511)return result.found?index:-1;
            if(result.found&&!repeats)return -11;
          }
          if(n===466||n===469||n===478||n>=1582){
            const repeats=n===478?!!cpu.reg(3):n<1582&&!!c;
            const result=await pointerSearch(cpu,a,b,n===469||n===1584||n===1588,repeats,
              n===478||n===1594?(x,y)=>this.invoke(c,x,y):undefined);
            index=result.index;
            if(n===1586||n===1588){cpu.u32(c,index);return result.found?0:-1;}
            if(n>=1582)return result.found?index:-1;
            if(result.found&&!repeats)return -11;
          }
          if(index>count)throw Error('S60 数组下标越界');
          let data=cpu.u32(a+4);
          if(!size||size>640||count>cpu.u32(allocated))throw Error('S60 数组状态无效');
          const record=!pointers&&b>=data&&b<data+size*count?cpu.read(b,size).slice():undefined;
          if(count===cpu.u32(allocated)){
            const capacity=count+cpu.u32(allocated+4);
            if(capacity<=count||capacity*size>cpu.size)return -4;
            const next=this.allocate(capacity*size,false);
            if(!next)return -4;
            this.memory(next,data,count*size);
            this.heap.free(data,0);data=next;
            cpu.u32(a+4,next);cpu.u32(allocated,capacity);
          }
          if(index<count)this.memory(data+size*(index+1),data+size*index,size*(count-index));
          if(pointers)cpu.u32(data+4*index,b);
          else if(record)cpu.write(data+size*index,record);
          else this.memory(data+size*index,b,size);
          cpu.u32(a,count+1);
          return 0;
        }
        case 2169:case 2170:{ // DoReserve must not change count or the old storage on failure.
          const size=n===2170?4:cpu.u32(a+8),count=cpu.u32(a),at=a+(n===2170?8:16);
          if((b|0)<0)return -6;
          if(!size||size>640||count>cpu.u32(at))throw Error('S60 数组状态无效');
          if(b<=cpu.u32(at))return 0;
          if(b*size>cpu.size)return -4;
          const next=this.resizeCell(cpu.u32(a+4),b*size);
          if(!next)return -4;
          cpu.u32(a+4,next);cpu.u32(at,b);return 0;
        }
        case 51:case 475:{ // RArrayBase / RPointerArrayBase::Compress
          const count=cpu.u32(a),data=cpu.u32(a+4),size=n===475?4:cpu.u32(a+8);
          const capacity=a+(n===475?8:16),allocated=cpu.u32(capacity);
          if(!size||size>640||count>allocated||allocated*size>cpu.size)throw Error('S60 数组状态无效');
          if(count===allocated)return 0;
          const next=count?this.allocate(count*size,false):0;
          if(count&&!next)return 0; // A failed shrink leaves the original intact.
          if(count)this.memory(next,data,count*size);
          this.heap.free(data,0);
          cpu.u32(a+4,next);cpu.u32(capacity,count);
          return 0;
        }
        case 53:case 477:return heapSort(cpu,a,b,this.invoke.bind(this),n===477);
        case 1591:{ // RPointerArrayBase::Find compares the stored pointer values.
          const count=cpu.u32(a),base=cpu.u32(a+4);
          if(count>cpu.u32(a+8))throw Error('S60 数组状态无效');
          this.copied+=count*4;
          if(this.copied>64*1024*1024)throw Error('S60 数组查找超过预算');
          if(count)cpu.range(base,count*4);
          for(let i=0;i<count;i++)if(cpu.u32(base+i*4)===b)return i;
          return -1;
        }
        case 1510: case 1593:return cpu.u32(a);
        case 50: case 1507: case 474: case 1590:{ // Remove / At
          const pointers=n===474||n===1590;
          const count=cpu.u32(a),base=cpu.u32(a+4),stride=pointers?4:cpu.u32(a+8);
          if(!stride||stride>640||b>=count||count>cpu.u32(a+(pointers?8:16)))
            throw Error('S60 数组下标越界');
          cpu.range(base,count*stride);
          const address=base+b*stride;
          if(n===1507||n===1590)return address;
          this.memory(address,address+stride,(count-b-1)*stride);
          cpu.u32(a,count-1);return 0;
        }
        case 480: case 481: case 483: case 484:{
          const step=n===480||n===483?b:8;
          if((step|0)<=0||step>cpu.size/4)throw Error('S60 数组大小无效');
          cpu.fill(a,0,24);cpu.u32(a+12,step);return a;
        }
        case 1722:case 1728:case 1732:case 1810:case 1817:case 1821:{
          const length=cpu.u32(a)&0x0fffffff,size=length*(n>=1800?2:1);
          const src=des.call(n>=1800?1807:1719);
          if(src===undefined)return;
          const ptr=this.allocate(4+size,n!==1722&&n!==1810);
          if(!ptr)return 0;
          cpu.u32(ptr,length);
          this.memory(ptr+4,src,size);
          if(n===1732||n===1821)this.cleanup.push({ptr});
          return ptr;
        }
        case 897: case 899: case 1122: case 1124:{
          if((b|0)<0||b<(cpu.u32(a)&0x0fffffff))throw Error('S60 缓冲区长度无效');
          const size=4+b*(n>1000?2:1);
          if(this.heap.shrinkInPlace(a,size))return a;
          const next=this.reallocate(a,size);
          if(!next&&(n===899||n===1124))throw new Leave(-4,'HBufC::ReAllocL');
          return next;
        }
        case 892:case 893:case 894:case 895:case 896:case 898:
        case 1117:case 1118:case 1119:case 1120:case 1121:case 1123:{
          const op=n>1000?n-225:n;
          const ptr=this.allocate(4+a*(n>1000?2:1),op!==892&&op!==895);
          if(ptr&&op>=895)cpu.u32(ptr,a);
          if(op===894||op===898)this.cleanup.push({ptr});
          return ptr;
        }
        case 1360: // UserHeap::SetupThreadHeap
          if(a!==0||b!==this.thread.stackTop)throw Error('尚未支持 S60 辅助线程');
          report.milestones.push('thread-heap');
          return 0;
        case 585: // User::InitProcess, no additional threads or DLL constructors yet
          report.milestones.push('process-init');
          return 0;
        case 583: des.write16(a,'');return 0;
        case 584:return Math.floor((this.clock.monotonicMs()-this.startedAt)*1000)>>>0;
        case 622:return 0; // User::CommandLineLength, same empty tail as #583.
        case 586: if(!a)throw new Leave(-4,'LeaveIfNull');return a;
        case 593: if((a|0)<0)throw new Leave(a|0,'LeaveIfError');return a;
        case 599: throw new Leave(-4,'LeaveNoMemory');
        case 2082:{
          const exception=this.thread.exceptions.at(-1);
          if(exception?.caught&&a===exception.ptr)return exception.reason;
          return;
        }
        case 557: // Math::Random, process-local pseudo-random state.
          this.seed=(Math.imul(this.seed,1664525)+1013904223)>>>0;
          return this.seed;
        case 601:return Math.floor((this.clock.monotonicMs()-this.lastActivity)/1000);
        case 602:return this.thread.raiseException(a);
        case 620:return this.thread.exceptionHandler;
        case 629:return Number(this.thread.handlesException(a));
        case 633:this.thread.exceptionMask=((this.thread.exceptionMask&~a)|b)>>>0;return 0;
        case 635:this.thread.exceptionHandler=a;this.thread.exceptionMask=b;return 0;
        case 619:return 0; // Fixed WASM heaps already coalesce free blocks, no pages to unmap.
        case 634:this.recordActivity();return 0;
        case 640:return -5; // User::Beep without the legacy ESoundHalBeep driver
        case 641:{ // User::Exit(TInt)
          if(this.thread.id!==1)throw new Exit(a|0);
          this.report.userExitReason=a|0;
          // EIKON.HRH, CEikAppUi::Exit(): EEikCmdExit is the standard
          // application exit command. Console and child exits remain literal.
          if(this.ui.appUi&&a===0x100)throw new Exit(0);
          throw new Exit(a|0);
        }
        case 644: this.heap.free(a,0);return 0;
        case 590:case 645: // User::AfterHighRes / After (microseconds)
          if(this.thread.id!==1)return n===645?this.threads.afterTicks(a|0,this.runChild.bind(this)):
            this.threads.after(a|0,this.runChild.bind(this));
          return this.scheduler.after(a|0,this.frameHost&&this.waitFrame.bind(this));
        case 646: case 652: return this.allocate(a,false);
        case 651: case 654: return this.allocate(a,true);
        case 653:{ // User::AllocLC, cleanup as raw memory, never CBase.
          const ptr=this.allocate(a,true);
          this.cleanup.push({ptr});
          return ptr;
        }
        case 648: this.heap.free(cpu.u32(a),0);cpu.u32(a,0);return 0;
        case 649: throw new Leave(a|0,'Leave');
        case 677: // CBase::Delete, via the object's deleting destructor.
          if(a)await this.invoke(cpu.u32(cpu.u32(a)+4),a);
          return 0;
        case 650: throw Error('S60 Panic '+des.read16(a)+' '+(b|0));
        case 656:case 663:{
          // RAllocator::TReAllocMode allows moving on shrink only by
          // request. Keep even a zero-length cell, unlike ESTLIB realloc.
          if(c&~3)return;
          const next=this.resizeCell(a,Math.max(1,b),!!(c&1));
          if(!next&&n===663)throw new Leave(-4,'User::ReAllocL');
          return next;
        }
        case 660: return this.heap.allocationLength(a,0);
        case 662: return this.drives.language;
        case 1195:{ // UserHal::MemoryInfo, TMemoryInfoV1 (e32hal.h)
          const values=new Uint32Array([cpu.size,0,this.maxFreeRam,this.ram.left,0,0]);
          des.write8(a,String.fromCharCode(...new Uint8Array(values.buffer)));
          return 0;
        }
        case 1196:cpu.u32(a,1000);return 0;
        case 1199:{ // TMachineInfoV1/V2 (e32hal.h). No hardware serial number.
          const capacity=cpu.u32(a+4);
          if(capacity<80)return -6;
          const info=new Uint32Array([9|(2<<8),0,1,1,240,320,0,0,1728,2304,
            0,0,0,0,0,0,0,369000,100,16777216,this.drives.language,0]);
          return des.writeBytes(a,[new Uint8Array(info.buffer,0,capacity>=88?88:80)])?0:-6;
        }
        case 1202:cpu.u32(a,4096);return 0;
        case 667: // User::IMB_Range. The interpreter fetches from RAM on each step.
          cpu.range(a,b-a);return 0;
        case 668:
          this.panel.infoPrint(des.read16(a),this.scheduler.nowUs);
          this.ui.invalidateFrame();return 0;
        case 669: throw Error('S60 User::Invariant');
        case 670:case 671:{ // LockedDec / LockedInc: return the old value (up_utl.cpp).
          // No other guest thread runs until the next cooperative yield.
          const before=cpu.u32(a);
          cpu.u32(a,before+(n===671?1:-1));
          return before;
        }
        case 1485: // TRawEvent::Set(TType) does not replace the payload.
          cpu.range(a,8);
          cpu.write(a,[b]);
          cpu.u32(a+4,Math.floor(this.clock.monotonicMs()-this.startedAt));
          return 0;
        case 1235: // UserSvr::AddEvent: only refresh the guest's own LCD.
          if(cpu.read(a,1)[0]!==5)return -46;
          this.ui.invalidateFrame();
          return 0;
        case 1486: // TRawEvent::Set(TType, TInt), timestamped like User::TickCount.
          setRawScan(cpu,a,b,c,Math.floor(this.clock.monotonicMs()-this.startedAt));
          return 0;
        case 674:case 2103:return Math.floor(this.clock.monotonicMs()-this.startedAt);
        case 821:case 822:
          for(let at=0;at<16;at+=4)
            cpu.u32(a+at,((at<8)===(n===821)?Math.min:Math.max)(cpu.u32(a+at)|0,cpu.u32(b+at)|0));
          return 0;
        case 1022:case 1023:case 1024:case 1025:{
          const sign=n<1024?-1:1;
          const x=cpu.u32(b),y=cpu.u32(b+4);
          cpu.u32(a,cpu.u32(a)+sign*x);cpu.u32(a+4,cpu.u32(a+4)+sign*y);
          return a;
        }
        case 823:case 824:case 825:case 826:case 827:case 828:case 829:case 830:{
          const ref=n&1;
          const x=ref?cpu.u32(b):b,y=ref?cpu.u32(b+4):c;
          // Grow, move, resize (bottom right only), shrink.
          const start=n<=824?-1:n===827||n===828?0:1;
          cpu.u32(a,cpu.u32(a)+start*x);cpu.u32(a+4,cpu.u32(a+4)+start*y);
          const factor=n>=829?-1:1;
          cpu.u32(a+8,cpu.u32(a+8)+factor*x);cpu.u32(a+12,cpu.u32(a+12)+factor*y);
          return a;
        }
        case 834:cpu.u32(a+8,cpu.u32(a)+cpu.u32(b));cpu.u32(a+12,cpu.u32(a+4)+cpu.u32(b+4));return 0;
        case 835:cpu.u32(a+8,cpu.u32(a)+b);return 0;
        case 836:
          for(const at of [a,a+4]){
            const start=cpu.u32(at)|0,end=cpu.u32(at+8)|0;
            if(end<start){cpu.u32(at,end);cpu.u32(at+8,start);}
          }
          return 0;
        case 837:cpu.u32(a+12,cpu.u32(a+4)+b);return 0;
        case 831: case 832: case 839: case 840: case 844: case 845:{
          const x=cpu.u32(b),y=cpu.u32(b+4),size=n===831||n===839||n===844;
          const right=cpu.u32(c)+(size?x:0),bottom=cpu.u32(c+4)+(size?y:0);
          cpu.u32(a,x);cpu.u32(a+4,y);cpu.u32(a+8,right);cpu.u32(a+12,bottom);
          return a;
        }
        case 833: case 841: case 846:
          cpu.u32(a,b);cpu.u32(a+4,c);cpu.u32(a+8,cpu.reg(3));cpu.u32(a+12,cpu.argument(4));return a;
        case 838: case 843:
          cpu.u32(a,0);cpu.u32(a+4,0);cpu.u32(a+8,cpu.u32(b));cpu.u32(a+12,cpu.u32(b+4));return a;
        case 842: case 847:cpu.fill(a,0,16);return a;
        case 848: case 1021:cpu.u32(a,b);cpu.u32(a+4,c);return a;
        case 1678:{
          const error=formatTime(cpu,des);
          if(error)throw new Leave(error,'TTime::FormatL');
          return 0;
        }
        case 857:case 860:case 862:return setTime(cpu,des,n);
        case 858:return parseTime(cpu,des,this.clock);
        case 855:case 859:case 861:case 863:case 864:case 2087:
        case 1474:case 1476:case 1478:case 1481:case 1482:case 1483:case 1484:
        case 865:case 866:case 869:case 870:case 871:case 872:
        case 873:case 874:case 877:case 878:case 879:case 880:
        case 1666:case 1667:case 1668:case 1669:case 1672:
        case 1670:case 1671:case 1677:case 1679:case 1680:case 1681:
        case 1683:case 1684:case 1687:case 1688:case 1689:case 1690:
        case 1691:case 1692:case 1695:case 1696:case 1697:case 1698:return timeCall(cpu,n,this.clock);
        case 1210: this.thread.tls.delete(a);return 0;
        case 1211:{ // TScreenInfoV01, e32event_private.h
          const address=this.screenAddress();
          const screen=new Uint32Array([0,0,Number(!!address),address,hal.get(31)!,hal.get(32)!]);
          des.write8(a,String.fromCharCode(...new Uint8Array(screen.buffer)));
          return 0;
        }
        case 1232: return this.thread.tls.get(a)??0;
        case 1237: this.thread.tls.set(a,b);return 0;
        case 1346:case 1347:case 1348:case 1349:case 1350:case 1351:case 1352:case 1353:{
          // TUidType: one, two, three or zero UIDs, both EABI constructors.
          const count=(n-1345)%4;
          cpu.range(a,12);
          for(let i=0;i<3;i++)cpu.u32(a+i*4,i<count?cpu.reg(1+i):0);
          return a;
        }
        case 1355:case 1357: // TVersion (int8 major, int8 minor, int16 build)
          cpu.u32(a,(b&255)|((c&255)<<8)|(cpu.reg(3)<<16));return a;
        case 1356:case 1358:cpu.u32(a,0);return a;
        case 1600:{ // TUid::Name, TBuf<10> returned through r0 (us_func.cpp).
          const hex=cpu.u32(b).toString(16).padStart(8,'0');
          des.initBuf16(a,10);des.write16(a,'['+hex+']');
          return a;
        }
        case 1601:case 1602:return Number((cpu.u32(a)===cpu.u32(b))===(n===1601));
        case 1616:return bdCategory(cpu.u32(a));
        case 1646:return Number([0,4].every(i=>
          Math.max(cpu.u32(a+i)|0,cpu.u32(b+i)|0)<Math.min(cpu.u32(a+i+8)|0,cpu.u32(b+i+8)|0)));
        case 1647:return Number([0,4].every(i=>(cpu.u32(a+i)|0)<=(cpu.u32(a+i+8)|0)));
        case 1652:return Number([0,4].some(i=>(cpu.u32(a+i)|0)>=(cpu.u32(a+i+8)|0)));
        case 1653:return Number([0,4].every(i=>
          (cpu.u32(a+i)|0)<=(cpu.u32(b+i)|0)&&(cpu.u32(b+i)|0)<(cpu.u32(a+i+8)|0)));
        case 1648:
          cpu.u32(a,cpu.u32(b+8)-cpu.u32(b));cpu.u32(a+4,cpu.u32(b+12)-cpu.u32(b+4));
          return a;
        case 1650:
          for(const i of [0,4])cpu.u32(a+i,Math.trunc(((cpu.u32(b+i)|0)+(cpu.u32(b+i+8)|0))/2));
          return a;
        case 1657:case 1660:case 1747:case 1750:
          return Number((cpu.u32(a)===cpu.u32(b)&&cpu.u32(a+4)===cpu.u32(b+4))===(n===1657||n===1747));
        case 1656:case 1661:case 1746:case 1751:{
          const sign=n===1661||n===1751?-1:1;
          const x=cpu.u32(b),y=cpu.u32(b+4);
          cpu.u32(a,x*sign);cpu.u32(a+4,y*sign);return a;
        }
        case 1658:case 1659:case 1662:case 1663:case 1748:case 1749:case 1752:case 1753:{
          const sign=n===1658||n===1659||n===1748||n===1749?-1:1;
          const x=cpu.u32(b)+sign*cpu.u32(c),y=cpu.u32(b+4)+sign*cpu.u32(c+4);
          cpu.u32(a,x);cpu.u32(a+4,y);return a;
        }
        case 1654:case 1655:{
          const equal=[0,4,8,12].every(i=>cpu.u32(a+i)===cpu.u32(b+i));
          return Number(n===1654?equal:!equal);
        }
        case 1793: // RThread::Id returns a TThreadId (TUint64) by value.
          cpu.u32(a,this.threads.get(cpu.u32(b)).id);cpu.u32(a+4,0);return a;
        case 1799:return this.threads.get(cpu.u32(a)).exitType;
        case 1987: // RThread::SecureId. All guest threads belong to the same E32 process.
          this.threads.get(cpu.u32(a));
          return this.link.main.image.sid;
        case 1844: // RProcess::SetPriority for this emulated application.
          if(!this.currentProcess(a)||![150,250,350,450].includes(b))return;
          this.ui.processPriority=b;
          return 0;
        case 1855:
          if(this.currentProcess(a))return this.ui.processPriority;
          return;
        case 1789:
          this.threads.get(cpu.u32(a)); // Validate guest ownership, including KCurrentThreadHandle.
          return this.ui.processPriority;
        case 1850: {
          const {uid1,uid2,uid3}=this.link.main.image;
          cpu.u32(a,uid1);cpu.u32(a+4,uid2);cpu.u32(a+8,uid3);
          return a;
        }
        case 1853: // AAPCS returns TFileName via a hidden destination pointer.
          des.initBuf16(a,256);des.write16(a,report.exe);return a;
        case 1854: // RProcess::SecureId returns the current EXE's single-word TSecureId.
          if(this.currentProcess(a))return this.link.main.image.sid;
          return;
        case 1860: if(b>=3)throw Error('TUidType 下标越界');return a+b*4;
        case 1951: return this.memory(a,0,b,true);
        case 1952: return this.compareBytes(a,b,c,cpu.reg(3));
        case 1953: case 1954: return this.memory(a,b,c);
        case 1955: return this.memory(a,b,c,true);
        // EKA2 common/mem.cpp: wordmove takes bytes, moves whole words
        // even when the rows overlap, and returns the destination.
        case 1956: return this.memory(a,b,c-(c&3));
        default: return symbianMath(cpu,n)??des.call(n)??this.ui.direct.call(library,n)??this.scheduler.call(n);
      }
    }
    if(library==='scppnwdl.dll'){
      if(n===1||n===3){this.heap.free(a,0);return 0;}
      if(n===5||n===7)return this.allocate(a,true);
    }
    if(library==='drtrvct2_2.dll')return rvctLong(cpu,n);
    if(library==='drtaeabi.dll'){
      switch(n){
        case 136:case 137:case 139:case 140:case 141:case 142:case 156:case 157:return aeabiLong(cpu,n);
        case 143: case 144: return this.memory(a,0,b,true);
        case 146: case 147: case 149: case 150: return this.memory(a,b,c);
        case 152: return this.memory(a,c,b,true);
        case 161:return cpu.u32(a); // Unaligned EABI reads/writes use DataView.
        case 162:cpu.reg(1,cpu.u32(a+4));return cpu.u32(a);
        case 163:cpu.u32(b,a);return a;
        case 164:cpu.range(c,8);cpu.u32(c,a);cpu.u32(c+4,b);return a;
        case 187:{ // ARM C++ ABI, bit zero marks a constructed function-local static.
          if(cpu.u32(a)&1)return 0;
          if(this.initializing.has(a))throw Error('S60 C++ 静态对象正在初始化');
          if(this.initializing.size>=256)throw Error('S60 C++ 静态对象嵌套超过预算');
          this.initializing.set(a,this.thread.id);
          return 1;
        }
        case 186:case 188:
          if(this.initializing.get(a)!==this.thread.id)return;
          this.initializing.delete(a);
          if(n===188)cpu.u32(a,cpu.u32(a)|1);
          return 0;
        case 167:return this.vector(a,cpu.reg(3),c,b); // __aeabi_vec_ctor_nocookie_nodtor
        case 194:case 198:return this.vector(a,b,c,cpu.reg(3),n===198); // __cxa_vec_ctor / dtor
        case 168:{ // __aeabi_vec_delete destroys elements in reverse order.
          if(!a)return 0;
          const base=a-8,size=cpu.u32(base),count=cpu.u32(base+4);
          if(!size||size*count+8>(this.heap.allocations.get(base)??0))
            throw Error('S60 C++ 数组头无效');
          await this.vector(a,count,size,b,true);
          this.heap.free(base,0);
          return 0;
        }
        case 200:{ // __cxa_vec_new2: ARM EABI's optional two-word array cookie.
          const ctor=cpu.reg(3),alloc=cpu.argument(5);
          if(!b||(c!==0&&c!==8)||a*b+c>cpu.size)throw Error('S60 C++ 数组大小无效');
          const base=await this.invoke(alloc,a*b+c);
          if(!base)return 0;
          cpu.range(base,a*b+c);
          if(c){cpu.u32(base,b);cpu.u32(base+4,a);}
          return this.vector(base+c,a,b,ctor);
        }
        case 180:case 183:{ // __cxa_begin_catch / __cxa_end_catch
          const exception=this.thread.exceptions.at(-1);
          if(!exception)return;
          if(n===180){
            if(exception.caught||a!==exception.ptr)return;
            exception.caught=true;
            return a;
          }
          if(!exception.caught)return;
          this.thread.exceptions.pop();
          this.heap.free(exception.ptr,0);
          return 0;
        }
        case 202:return dynamicCast(cpu,this.link,a,b,c,paths=>{this.callCost+=paths/32;});
        case 204: // Thread-local exception context.
          cpu.u32(a,0);cpu.u32(a+4,0);return a;
      }
    }
    if(library==='aknskins.dll'&&n===5)return this.ui.skins.controlContext(a,this.invoke.bind(this));
    if(library==='eikcore.dll'&&n===394 && a===0)return this.runApplication(b);
    if(library==='eikdlg.dll'&&(n===116||n===117))return this.ui.dialogs.construct(a);
    if(library==='eikdlg.dll'&&n===108)return this.ui.dialogs.tryExit(a,b|0,this.invoke.bind(this),this.scheduler);
    if(library==='eikdlg.dll'&&n===96){
      const control=this.ui.dialogs.control(a);
      if(control)return this.invoke(cpu.u32(cpu.u32(control)+9*4),control); // PrepareForFocusLossL
      return;
    }
    if(library==='avkon.dll'&&n>=1515&&n<=1520&&this.thread.id===1){
      const prompt=n===1516?des.read16(cpu.reg(3)):'';
      return this.waitNotes.call(n,this.scheduler,async()=>{
        if(!this.frameHost){
          await this.scheduler.runSlice(8,0);
          return false;
        }
        const now=this.scheduler.nowUs;
        const frame=this.ui.snapshot(this.displayScale,{notice:false,sharp:this.displaySharp});
        this.panel.showBusy(prompt||'请稍候',now,0);
        try{
          const {inputs,elapsedUs}=await this.present(this.panel.decorate(frame,now));
          const slice=await this.scheduler.runSlice(8,Math.min(elapsedUs,100000));
          if(slice.state==='stopped')throw new Exit(0);
          for(const event of inputs)if(!event.down&&this.pressed.has(event.key)&&this.inputQueue.length<32)
            this.inputQueue.push(event);
          return inputs.some(event=>event.down&&event.key==='SoftRight');
        }finally{this.panel.cancelBusy();this.ui.invalidateFrame();}
      });
    }
    if(library==='avkon.dll'&&this.ui.questions.handles(n,a)){
      if(n===809){
        const top=this.cleanup.at(-1);
        if(top?.ptr!==a||!top.base)return;
        await this.popCleanup(1,false);
      }
      const result=await this.ui.questions.call(n,this.panel,()=>this.waitPanel());
      if(n===35&&result===0)this.cleanup.push({ptr:a,base:true});
      return result;
    }
    if((library==='avkon.dll'||library==='eikdlg.dll')&&this.ui.dialogs.has(a)){
      const {dialogs}=this.ui;
      const avkon=library==='avkon.dll';
      if(avkon?n===40:n===119||n===120)return dialogs.destroy(a,this.invoke.bind(this));
      if(n===(avkon?33:109))return dialogs.execute(a,b,this.invoke.bind(this));
      // CAknDialog::OkToExitL. Mark/Unmark keep the dialog open.
      // The Options branch requires a separate dialog menu.
      if(avkon&&n===34&&b!==3000)return Number(b!==3002&&b!==3003);
      if(n===(avkon?31:106)&&this.cleanup.at(-1)?.ptr===a&&this.cleanup.at(-1)?.base){
        if(!this.frameHost||this.thread.id!==1)return;
        return dialogs.run(a,this.invoke.bind(this),this.scheduler,control=>this.ui.showDialog(control,async()=>{
          await this.popCleanup(1,false);
          await this.ui.drawPending(this.invoke.bind(this));
          return this.displayLoop(a);
        }));
      }
      if(n===(avkon?35:111)){
        this.cleanup.push({ptr:a,base:true});
        return dialogs.prepare(a,b,this.invoke.bind(this));
      }
    }
    if(library==='avkon.dll'&&n===35&&this.ui.prepareListQuery(a,b)){
      this.cleanup.push({ptr:a,base:true});
      return 0;
    }
    if(library==='avkon.dll'&&((n===811&&this.ui.listQuery(a,b))||
        (n===809&&this.ui.queries.get(a)?.prepared&&this.cleanup.at(-1)?.ptr===a&&this.cleanup.at(-1)?.base))){
      await this.invoke(cpu.u32(cpu.u32(a)+57*4),a); // PreLayoutDynInitL
      await this.invoke(cpu.u32(cpu.u32(a)+58*4),a); // PostLayoutDynInitL
      const query=this.ui.queries.get(a)!;
      const accept=await this.ui.chooseListQuery(a,this.invoke.bind(this),
        label=>this.commDb.isDefaultAccessPoint(label),()=>this.modalKey('列表'));
      if(accept===undefined)return;
      // EIKON.HRH: EEikBidOk = -2, EEikBidCancel = -1. Preserve the
      // derived dialog's veto, ownership and deleting destructor.
      if(!await this.invoke(cpu.u32(cpu.u32(a)+56*4),a,accept?-2:-1))return;
      if(accept)cpu.u32(query.selected,query.current);
      if(query.items&&!query.ownership)await this.invoke(cpu.u32(cpu.u32(query.items)+4),query.items);
      if(n===809)await this.popCleanup(1,false);
      await this.invoke(cpu.u32(cpu.u32(a)+4),a);
      return accept?-2:0;
    }
    if(library==='avkon.dll'&&n===1416){
      const view=this.ui.activeView-4;
      const buttons=this.ui.isAvkonView(view)?cpu.u32(view+52):0;
      return this.ui.settings.construct(a,b,buttons,this.invoke.bind(this));
    }
    if(library==='avkon.dll'&&n===1407)return this.ui.settings.offer(a,b,c,this.invoke.bind(this));
    if(library==='avkon.dll'&&n===1420){
      const result=this.ui.settings.call(n,a,b,c);
      // EditItemL is modal. The next guest instruction can call StoreL, so
      // wait for a selection or cancel before resuming the original caller.
      while(this.ui.settings.awaitingChoice(a)){
        const key=await this.modalKey('设置页');
        if(key)this.ui.settings.choose(a,key);
      }
      return result;
    }
    if(library==='CAknSettingItem'&&(n===3||n===4||n===6)){
      return this.ui.settings.call(n===3?2726:n===4?2725:846,a,b,c);
    }
    // No main direct file store is attached at EApaCommandRun. Report
    // this through the guest's TRAP instead of claiming a document save.
    if(library==='eikcore.dll'&&n===174&&a&&a===this.ui.appUi&&this.ui.applicationDocument)
      throw new Leave(-18,'CEikAppUi::SaveL');
    if(((library==='avkon.dll'&&n===215)||(library==='eikcore.dll'&&n===173))&&a&&a===this.ui.appUi)throw new Exit(0);
    if(library==='avkon.dll'&&(n===2902||n===3832)){
      // CAknView::ProcessCommandL, direct entry and MEikMenuObserver thunk.
      const view=n===3832?a-12:a;
      if(!this.ui.isAvkonView(view))return;
      return this.invoke(cpu.u32(cpu.u32(view)+7*4),view,b);
    }
    if(library==='avkon.dll'&&(n===2926||n===369&&b===4018)&&a&&a===this.ui.appUi){
      // ProcessCommandL delegates application-defined commands to
      // CEikAppUi::HandleCommandL, just as a softkey command does.
      // EAknCmdExit first gives the application a chance to save via EEikCmdExit.
      return this.invoke(cpu.u32(cpu.u32(a)+24*4),a,n===369?0x100:b);
    }
    if(library==='ws32.dll'&&n===28){
      // RWsSession::SimulateRawEvent(TRawEvent) passes its argument by
      // value. r1 contains the type byte and flags, r2 ticks, r3 the scan.
      // Do not put synthetic input in the physical or modal input queues.
      const key=rawKey(b&255,cpu.reg(3));
      if(!key||this.thread.id!==1)return 0;
      const receiver=this.ui.rawKeyReceiver(a);
      const allowed=()=>!this.panel.active&&!!receiver?.();
      if(allowed())this.scheduler.schedule(0,async()=>{
        if(!allowed())return;
        const event=this.allocate(16,true);
        try{
          await this.runEvent(()=>sendScan(cpu,event,this.ui.appUi,key,this.invoke.bind(this),
            ()=>this.ui.keyTargets(),allowed));
        }finally{this.heap.free(event);}
      });
      return 0;
    }
    if(library==='cone.dll'&&n===156&&this.ui.appUi){
      // CCoeEnv::SimulateKeyEventL builds a full TWsEvent, including the
      // time and inline key data, before invoking the application's override.
      const ui=this.ui.appUi;
      await this.windowKey(ui,cpu.u32(cpu.u32(ui)+4*4),b,c);
      return 0;
    }
    if(a===this.ui.appUi&&a&&((library==='avkon.dll'&&n===2925)||(library==='eikcore.dll'&&n===153))){
      return handleWsEvent(cpu,b,a,this.invoke.bind(this),()=>this.ui.keyTargets(),async key=>{
        const command=this.ui.softkey(key);
        if(command===undefined)return false;
        await this.ui.menuKey(key,command,this.invoke.bind(this));
        return true;
      });
    }
    if(a===this.ui.appUi&&a&&((library==='avkon.dll'&&n===2928)||(library==='eikcore.dll'&&n===160))){
      // HandleSystemEventL: defer a normal task shutdown to the AppUi
      // command handler. Unknown system events have an empty base action.
      if(cpu.u32(b)!==1000)return;
      const id=cpu.u32(b+16);
      if(id===1)this.scheduler.schedule(0,async()=>{
        if(this.ui.appUi===a)await this.invoke(cpu.u32(cpu.u32(a)+24*4),a,0x100);
      });
      else if(id===4)this.ui.scheduleForeground(this.scheduler,this.invoke.bind(this));
      return 0;
    }
    if(library==='avkon.dll'&&(n===3022||n===370)&&a===this.ui.appUi&&a){
      for(const view of this.ui.avkonViews()){
        if(await this.invoke(cpu.u32(cpu.u32(view)+3*4),view)!==b)continue;
        if(n===3022)return view;
        // ConstructL can explicitly request the view that runApplication
        // will activate. A second activation would re-enter DoActivateL
        // while it is still constructing controls in a nested wait.
        if(!report.milestones.includes('command')&&this.ui.initialView===view+4)return 0;
        // Finish handling the initiating key before the view can tear
        // down its controls. Deliver the activation on this scheduler.
        this.scheduler.schedule(0,()=>this.ui.activateLocal(view,report.applicationUid!,this.invoke.bind(this)));
        return 0;
      }
      if(n===370)throw new Leave(-1,'ActivateLocalViewL');
      return 0;
    }
    if(library==='cone.dll'&&(n===204||n===205)&&a&&a===this.ui.appUi){
      // COEAUI.CPP: CCoeAppUi::ActivateViewL returns after activation.
      // Callers may immediately query and populate the new view. Snapshot
      // the binary message before invoking any guest callbacks.
      const message=n===205?des.read8(cpu.reg(3)):'';
      const view=await this.ui.findView(b,report.applicationUid!,this.invoke.bind(this));
      if(!view)throw new Leave(-1,'ActivateViewL');
      await this.ui.activateView(view,report.applicationUid!,this.invoke.bind(this),n===205?c:0,message);
      return 0;
    }
    if(library==='cone.dll'&&n===353&&a===this.ui.appUi){
      const view=this.ui.activeView;
      if(!view)return -1;
      await this.ui.readViewId(view,b,report.applicationUid!,this.invoke.bind(this));
      return 0;
    }
    if(library==='avkon.dll'&&(n===3948||n===2903)){
      const view=n===3948?a-4:a;
      if(!this.ui.isAvkonView(view))return;
      return this.invoke(cpu.u32(cpu.u32(view)+15*4),view);
    }
    if(library==='avkon.dll'&&(n===3947||n===2900||n===2904)){
      // MCoeView::ViewActivatedL thunk adjusts this to the CAknView base.
      // Dispatch the application's own DoActivateL with the original message.
      const view=n===3947?a-4:a;
      if(!this.ui.isAvkonView(view))return;
      return this.invoke(cpu.u32(cpu.u32(view)+14*4),view,b,c,cpu.reg(3));
    }
    if(library==='eikcore.dll'&&n===169&&b===2)return 0; // no document to open
    if(library==='eikcoctl.dll'&&n===86)return this.ui.tryDisplayMenu(a,this.invoke.bind(this));
    if(library==='cone.dll'&&n===11)return this.ui.makeVisible(a,!!b,this.invoke.bind(this));
    if(library==='eikcore.dll'&&(n===197||n===268||n>=271&&n<=273)){
      const status=this.ui.busyMessage(n,this.panel,this.scheduler.nowUs);
      if(status!==undefined&&status<0)throw new Leave(status,'CEikonEnv::BusyMsgL');
      return status;
    }
    if(library==='cone.dll'&&n===343){
      this.cleanup.push(this.ui.openReader(b,c));return 0;
    }
    if(library==='commonengine.dll'&&(n===1||n===2||n===16||n===17)){
      // FP1 StringLoader::Load / LoadL, or the later compatibility ordinals.
      const copy=n===1||n===16;
      const ptr=this.ui.loadStringResource(copy?b:a,copy?c:b);
      if(!ptr)return;
      if(!copy)return ptr;
      try{des.write16(a,des.read16(ptr));return 0;}
      finally{this.heap.free(ptr,0);}
    }
    if(library==='commonengine.dll'&&(n===5||n===14||n===20||n===29)){
      const ptr=this.ui.loadStringResource(a,c,b);
      if(ptr&&(n===14||n===29))this.cleanup.push({ptr});
      return ptr;
    }
    if(library==='commonengine.dll'&&(n===11||n===26)){
      // 3rd edition StringLoader::LoadLC(TInt,CCoeEnv*). The later
      // compatibility DLL has CSharedDataI::Signal at #11 instead. Only
      // accept a resource ID and an actual environment or its null default.
      const ptr=this.ui.loadStringResource(a,b);
      if(ptr)this.cleanup.push({ptr});
      return ptr;
    }
    if(library==='cone.dll'&&(n===346||n===348)){
      const ptr=this.ui.call({...call,ordinal:n===346?344:345});
      if(ptr)this.cleanup.push({ptr});
      return ptr;
    }
    if(a===this.ui.appUi&&a&&((library==='avkon.dll'&&(n===212||n===373||n===2931))||
        (library==='eikcore.dll'&&n===167)||(library==='cone.dll'&&n===227)))return 0;
    const wasForeground=this.ui.foreground;
    if(library==='cone.dll'&&n>=66&&n<=68)
      await this.ui.destroyingControl(a,this.invoke.bind(this));
    const result=this.ui.call(call);
    if(library==='cone.dll'&&result===0&&(n===60||n===169))
      this.ui.queueFocus(this.scheduler,this.invoke.bind(this));
    if(library==='ws32.dll'&&n===72&&result===0&&cpu.u32(b)){
      try{cpu.reg(0,b+8);timeCall(cpu,855,this.clock);}
      finally{cpu.reg(0,a);}
    }
    if(library==='cone.dll'&&n===153&&result!==undefined&&result<0)throw new Leave(result,'CCoeEnv::CreateScreenFontL');
    if(library==='egul.dll'&&n===97&&result)this.cleanup.push({ptr:result,base:true});
    if(library==='cone.dll'&&result!==undefined&&(n===50||n===57||n===58||n===60||n===63))
      await this.ui.notifyControl(a,n,c,this.invoke.bind(this));
    if(library==='eikcore.dll'&&(n===190||n===198)&&result!==undefined&&result<0)
      throw new Leave(result,n===190?'CEikonEnv::CreateIconL':'CEikonEnv::CreateBitmapL');
    if(library==='eikcoctl.dll'&&n===1376&&result===-1)throw new Leave(-1,'CEikStatusPaneBase::ControlL');
    if(library==='eikcoctl.dll'&&n===1105&&result!==undefined&&result<0)
      throw new Leave(result,'CEikImage::CreatePictureFromFileL');
    if(library==='eikcoctl.dll'&&n===1380&&result===-1)throw new Leave(-1,'CEikStatusPaneBase::PaneRectL');
    if(library==='egul.dll'&&n===21&&result!==undefined&&result<0)throw new Leave(result,'ColorUtils');
    if(result===undefined&&(library==='etext.dll'||library==='CNativeText'))return this.text.call(library,n);
    if(this.ui.foreground!==wasForeground)this.ui.scheduleForeground(this.scheduler,this.invoke.bind(this));
    const drawNow=library==='cone.dll'&&(n===280||n===620)&&result!==undefined;
    if(drawNow)await this.ui.drawPending(this.invoke.bind(this));
    // DrawNow and RWsSprite::Activate may both present a splash before
    // scheduler startup. Publish one LCD copy without polling input,
    // suspending construction or replenishing CPU and drawing budgets.
    if(this.startupFrame&&(drawNow||library==='ws32.dll'&&n===166&&result===0)){
      const frame=drawNow?this.ui.display.snapshot():this.ui.snapshot();
      if(frame){
        const send=this.startupFrame;
        this.startupFrame=undefined;
        if(frame.rgba.some(value=>value!==255))send(frame);
      }
    }
    return result;
  }

  private initBuffer(address:number,ptr:number,capacity:number,length:number){
    this.cpu.range(address,12);
    this.cpu.u32(address,0x20000000|length);
    this.cpu.u32(address+4,capacity);
    this.cpu.u32(address+8,ptr);
    return address;
  }

  private async waitFrame(display=true){
    const {elapsedUs,inputs}=await this.present(display?this.ui.snapshot(this.displayScale,{notice:false,sharp:this.displaySharp}):undefined);
    // User::After is synchronous. Defer input until the guest returns to
    // its event loop without resetting any instruction or service budget.
    this.inputQueue.push(...inputs.slice(0,Math.max(0,32-this.inputQueue.length)));
    return Math.min(elapsedUs,100000);
  }

  private async waitPanel(){
    if(!this.frameHost)throw Error('S60 系统提示正在等待按键');
    while(this.panel.active){
      const {inputs}=await this.present(this.panel.frame(this.displayScale));
      for(const change of inputs){
        if(!change.down&&this.pressed.has(change.key)&&this.inputQueue.length<32)this.inputQueue.push(change);
      }
      this.panel.input(inputs);
    }
    this.ui.invalidateFrame();
    return 0;
  }

  private async modalKey(name:string){
    if(!this.frameHost)throw Error('S60 '+name+'正在等待选择');
    if(!this.inputQueue.length){
      const {inputs}=await this.present(this.ui.snapshot(this.displayScale,{notice:false,sharp:this.displaySharp}));
      this.inputQueue.push(...inputs.slice(0,32));
    }
    const change=this.inputQueue.shift();
    if(change?.down){
      this.recordActivity();
      return change.key;
    }
  }

  private async present(frame?:ScreenFrame){
    this.startupFrame=undefined;
    this.nextProgress=Infinity;
    if(this.devices.onMemory){
      const now=this.clock.monotonicMs();
      if(now>=this.nextMemorySample){
        this.nextMemorySample=now+500;
        this.devices.onMemory(this.memoryStats());
      }
    }
    const tick=await this.frameHost!(frame);
    if(tick.scale&&Number.isInteger(tick.scale)&&tick.scale>=1&&tick.scale<=8)this.displayScale=tick.scale;
    if(typeof tick.sharp==='boolean')this.displaySharp=tick.sharp;
    return {...tick,inputs:this.ui.filterKeys(tick.inputs)};
  }

  private async runApplication(factory:number):Promise<number> {
    const {cpu,report}=this;
    this.thread.trapHandler||=this.allocate(4,true);
    const app=await this.invoke(factory);
    if(!app)throw Error('应用工厂返回空指针');
    this.ui.application=app;
    report.milestones.push('application');
    const vtable=cpu.u32(app);
    // S60 EABI CApaApplication::AppDllUid and CEikApplication::CreateDocumentL.
    report.applicationUid=await this.invoke(cpu.u32(vtable+5*4),app);
    this.ui.applicationUid=report.applicationUid;
    const document=await this.invoke(cpu.u32(vtable+17*4),app);
    if(!document)throw Error('应用未创建文档');
    this.ui.applicationDocument=document;
    report.milestones.push('document');
    const ui=await this.invoke(cpu.u32(cpu.u32(document)+19*4),document);
    if(!ui || ui!==this.ui.appUi)throw Error('应用未创建已知的界面对象');
    report.milestones.push('app-ui');
    await this.invoke(cpu.u32(cpu.u32(ui)+16*4),ui); // CEikAppUi::ConstructL
    report.milestones.push('constructed');
    const name=this.allocate(520,true),tail=this.allocate(8,true);
    this.des.initBuf16(name,256);this.des.initBuf8(tail,0);
    // EApaCommandRun, with empty document and command tail.
    await this.invoke(cpu.u32(cpu.u32(ui)+18*4),ui,2,name,tail);
    report.milestones.push('command');
    const view=this.ui.initialView;
    if(view){
      // First activation, no previous TVwsViewId and no custom message.
      this.ui.activeView=view;
      const previous=this.allocate(8,true);
      await this.invoke(cpu.u32(cpu.u32(view)+4),view,previous,0,tail);
      report.milestones.push('view');
    }
    await this.ui.drawPending(this.invoke.bind(this));
    report.milestones.push('scheduler');
    this.ui.scheduleForeground(this.scheduler,this.invoke.bind(this));
    if(!this.frameHost){
      // Include the transition out of timed splash screens and into nested
      // application waits. All callbacks share the same CPU and service budgets.
      const {state}=await this.scheduler.sample(48);
      if(state==='stopped')return 0;
      throw Error(state==='idle'?'S60 调度器正在等待外部事件':'已完成启动采样，可尝试交互运行');
    }
    return this.displayLoop();
  }

  private async windowKey(ui:number,handler:number,key:number,type:number){
    const {cpu}=this,event=this.allocate(64,true);
    try{
      cpu.u32(event,type);cpu.write(event+16,cpu.read(key,16));
      cpu.reg(0,event+8);timeCall(cpu,855,this.clock);
      await this.invoke(handler,ui,event,0);
    }finally{this.heap.free(event,0);}
  }

  private async displayLoop(dialog?:number){
    const event=this.allocate(16,true);
    try{return await this.runFrames(event,dialog);}
    finally{this.heap.free(event);}
  }

  private async runFrames(event:number,dialog?:number):Promise<number>{
    const {cpu,report,pressed}=this,ui=this.ui.appUi;
    // A slow host frame can cover several animation timers. Once half
    // the budget is spent, defer the next callback and leave room for
    // drawPending. invoke() still enforces hard limits within a callback.
    const shouldYield=()=>{
      const allowance=this.handlingInput?2:1;
      if(this.inputQueue.length)return true;
      return report.instructions-this.sliceStart>=(this.handlingInput?18_000_000:MAX_FRAME_STEPS/2)||
        this.callCost>=MAX_CALLS*allowance/2||report.calls-this.sliceCalls>=MAX_TRAPS*allowance/2;
    };
    const deliver=(change:KeyChange)=>this.runEvent(()=>{
      // An override may consume the key or delegate to its base. Only
      // the base then calls offerEvent, so controls see each event once.
      const handler=windowKeyOverride(cpu,ui,this.link.modules.values());
      return sendKey(cpu,event,ui,change,this.invoke.bind(this),()=>this.ui.keyTargets(),
        handler?type=>this.windowKey(ui,handler,event,type):undefined);
    });
    const releases:KeyChange[]=[];
    const suspendInput=(changes:KeyChange[])=>{
      // Preserve the release of the key that opened a system panel, even
      // when the browser batches it with the keydown in a single frame.
      for(const change of changes)if(!change.down&&pressed.delete(change.key))releases.push(change);
    };
    for(;;){
      if(this.panel.active){
        // The device editor or notification owns the keyboard until dismissed.
        const {inputs}=await this.present(this.panel.frame(this.displayScale));
        suspendInput(inputs);
        this.panel.input(inputs);
        if(!this.panel.active)this.ui.invalidateFrame();
        continue;
      }
      const now=this.scheduler.nowUs;
      const frame=this.ui.snapshot(this.displayScale,{notice:this.panel.overlay(now),sharp:this.displaySharp});
      const {elapsedUs,inputs,edit}=await this.present(this.panel.decorate(frame,now));
      // Only a host yield replenishes budgets. Arbitrary nested callbacks
      // and all guest threads still share the same finite allowance.
      this.sliceStart=report.instructions;
      if(frame)this.presentedFrame=true;
      this.bytesReadInSlice=this.readCheckpoint=this.loadSteps=0;
      this.sliceCalls=report.calls;
      this.clockReads=0;
      this.callCost=this.copied=0;
      this.ui.nextSlice();
      this.images.nextSlice();
      this.animations.nextSlice();
      // The guest is suspended on the very frame that the user touched.
      // Never edit through a modal panel, or retarget a reply after navigation.
      if(!dialog&&edit&&!inputs.length&&!pressed.size&&!releases.length){
        const editor=this.ui.editorAt(edit.point);
        if(editor){
          const request=editor.request(++this.editId);
          const {reply}=await this.frameHost!(undefined,request);
          if(reply?.id===request.id&&reply.accepted){
            await this.runEvent(()=>this.ui.commitEditor(editor,reply.value,this.invoke.bind(this)));
            if(this.scheduler.stopping)return 0;
          }
          continue;
        }
      }
      this.handlingInput=!!(releases.length||this.inputQueue.length||inputs.length);
      for(const change of releases)await deliver(change);
      releases.length=0;
      this.inputQueue.push(...inputs.slice(0,32));
      while(this.inputQueue.length&&!this.panel.active){
        const change=this.inputQueue.shift()!;
        if(change.down)this.panel.dismissNotice();
        this.recordActivity();
        if(dialog){
          const button=change.down?this.ui.dialogCommand(dialog,change.key):undefined;
          if(button!==undefined){
            await this.ui.dialogs.tryExit(dialog,button,this.invoke.bind(this),this.scheduler);
            if(this.scheduler.stopping)return 0;
          }
          continue;
        }
        const command=this.ui.softkey(change.key);
        if(!change.down&&pressed.delete(change.key)){
          // A key held while the menu opened still belongs to the view.
          await deliver(change);
        }else if(!change.down)continue;
        // An E32 HandleWsEventL override sees the physical sequence first.
        // Its base call above handles any delegated CBA command exactly once.
        else if(this.ui.menu.frame||command!==undefined&&!windowKeyOverride(cpu,ui,this.link.modules.values())){
          await this.runEvent(()=>this.ui.menuKey(change.key,command,this.invoke.bind(this)));
        }else{
          pressed.add(change.key);
          await deliver(change);
        }
        if(this.scheduler.stopping)return 0;
      }
      if(this.panel.active)suspendInput(this.inputQueue.splice(0));
      const slice=await this.scheduler.runSlice(8,Math.min(elapsedUs,100000),shouldYield);
      await this.ui.drawPending(this.invoke.bind(this));
      this.handlingInput=false;
      if(slice.state==='stopped')return 0;
    }
  }
}

// Both EABI constructors borrow guest storage. NUL scans are charged to
// the descriptor byte budget for both 8- and 16-bit character widths.
function isPtrConstructor(n:number){
  return n>=815&&n<=820||n>=1026&&n<=1039||n>=1169&&n<=1176;
}

// Array lookups, borrowed views, uncontended critical sections and pixel
// primitives are bounded by trap and instruction limits. Memory comparisons
// also charge the byte budget.
function callWeight({library,ordinal}:LibraryCall){
  // User::Allocator is a thread-local handle lookup. Charge dynamic_cast
  // by the number of inspected subobjects, in addition to the trap cap.
  if(library==='drtaeabi.dll'&&ordinal===202)return 1/32;
  // Mid/Left/Right return two- or three-word borrowed views after validating
  // the range. Like TPtr constructors, they never scan or copy the payload.
  // LockedDec/Inc touch one guest word. FillZ, like Fill and Copy,
  // separately charges every byte in memory().
  const primitive=(library==='euser.dll'&&(isPtrConstructor(ordinal)||ordinal>=2104&&ordinal<=2111||[459,461,532,535,539,540,542,549,584,665,670,671,674,758,855,859,891,966,1116,1677,2103,
    1507,1510,1553,1590,1593,1616,1649,1651,1718,1719,1733,1736,1806,1807,1822,1826,1951,1952,1953,1954,1955,2053].includes(ordinal)))||
    (library==='drtrvct2_2.dll'&&ordinal===28)||
    library==='dfpaeabi.dll'||library==='libm.dll'||
    (library==='fbscli.dll'&&((ordinal>=49&&ordinal<=55)||ordinal===136))||
    (library==='gdi.dll'&&[124,128,131,132,219,221,222,286,287,288,311].includes(ordinal))||
    (library==='estlib.dll'&&(ordinal===32||ordinal===108||ordinal===203||ordinal===291))||
    (library==='libc.dll'&&ordinal===232)||stringPrimitive(library,ordinal)!==undefined||
    (library==='drtaeabi.dll'&&[135,143,144,146,147,149,150,152,155].includes(ordinal));
  // Open C font engines seek and read individual glyphs. Like small heap
  // operations these calls also have separate file, byte and block limits.
  // CArrayFixBase::InsertL charges the fixed-array byte budget, including
  // any tail shift or backing allocation when building numeric tables.
  const small=library==='scppnwdl.dll'||(library==='charconv.dll'&&(ordinal===2||ordinal===4))||
    (library==='euser.dll'&&[34,35,37,250,644,646,648,651,652,654,694,695,2037,2044].includes(ordinal))||
    (library==='estlib.dll'&&(ordinal===144||ordinal===145||ordinal===198))||
    (library==='libc.dll'&&[47,97,98,102,221,276].includes(ordinal));
  return primitive?0:small?0.25:1;
}

export interface DriveStore {
  card?:SymbianCard;
  load(sid:number):Promise<SymbianDriveSnapshot|undefined>;
  save(sid:number,data:SymbianDriveSnapshot):Promise<void>;
}

export interface S60Devices {
  loadSystemFont?:()=>Promise<Uint8Array>;
  onStartupProgress?:(instructions:number)=>void;
  onStartupFrame?:(frame:ScreenFrame)=>void;
  decodeImage?:HandsetPixelDecoder;
  onMemory?:(stats:SymbianMemory)=>void;
  clock?:HandsetClock;
  battery?:HandsetBattery;
  vibrate?:((ms:number)=>void)|null;
  audio?:(audio:SymbianAudioCommand)=>void;
  createPresenter?:(invalidate:()=>void)=>ImagePresenter;
}

/** Run only the selected program with isolated drives and optional host HTTP.
 * Do not commit partial writes left by a panic, timeout or missing service. */
export async function probeS60(pkg:SisPackage,wasm:BufferSource,selected?:string,store?:DriveStore,host?:FrameHost,
                               installer?:Uint8Array,http?:SocketNetwork['http'],devices?:S60Devices){
  const drives=new SymbianDrives(pkg,{installer});
  const exe=selected??drives.mainExecutable??(drives.executables.length===1?drives.executables[0]:undefined);
  if(!exe)throw Error(drives.executables.length?'请选择 S60 启动程序':'安装包没有可启动的 S60 EXE');
  const cpu=await ArmCpu.create(wasm,S60_RAM_SIZE);
  const link=linkS60(cpu,drives,exe);
  const sid=link.main.image.sid;
  const volume=sid===pkg.uid?drives:new SymbianDrives(pkg,{sid,installer});
  volume.installVersionMarker();
  // Open C engines that read font files cannot use FBS text rendering.
  // Other apps keep the common browser font path without loading a TTF.
  if(devices?.loadSystemFont&&link.calls.some(c=>c.library==='libc.dll'&&[90,251,481].includes(c.ordinal)))
    volume.installSystemFont(await devices.loadSystemFont());
  const previous=await store?.load(sid);
  if(previous)volume.restore(previous);
  if(store?.card)volume.mountCard(store.card);
  const report=await new Process(cpu,link,exe,volume,host,http,devices).start();
  if(previous)report.restoredFiles=previous.files.length;
  if(store && report.exitCode===0){
    const snapshot=volume.snapshot();
    await volume.commitCard();
    if(previous||snapshot.files.length||snapshot.directories?.length){
      await store.save(sid,snapshot);
      report.savedFiles=snapshot.files.length;
    }
  }
  return report;
}
