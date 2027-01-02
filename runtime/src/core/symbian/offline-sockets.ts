import {setRequestStatus} from './request-status';
import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {S60Link} from './linker';
import type {ActiveScheduler} from './active';
import {HttpSockets,dotted,parseIp,type SocketNetwork} from './http-sockets';
export type {SocketNetwork} from './http-sockets';

// SymbianSource: esockserver/{eabi/esockU.DEF,csock/CS_NET.CPP,inc/ES_SOCK.H}
// and internetsockets/{eabi/insockU.DEF,src/in_addr.cpp,inc/in_sock.h}.
const enum Err {NotFound=-1,NoMemory=-4,NotSupported=-5,Argument=-6,BadHandle=-8,InUse=-14,NotReady=-18}
const inet=0x0800,inet6=0x0806;
// NIF progress stages for the virtual bearer.
const uninitialised=0,linkLayerOpen=7000,linkLayerClosed=8000;
interface Connection {server:number;handle:number;stage:number;enumerated?:boolean;traffic?:{sent:number;received:number}}

/** Local ESock bookkeeping. Only an explicitly provided HTTP bridge enables
 * virtual IPv4 endpoints. No direct network or system resolver is used. */
export class OfflineSockets {
  private readonly servers=new Set<number>();
  private readonly connections=new Map<number,Connection>();
  private table=0;
  private readonly http?:HttpSockets;

  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,
              private readonly allocate:(n:number)=>number,private readonly free:(ptr:number)=>void,
              private readonly virtual:S60Link['virtual'],private readonly nextHandle:()=>number,
              network?:SocketNetwork) {
    if(network?.http)this.http=new HttpSockets(cpu,des,network,nextHandle,
      ptr=>this.inetAddress(16,ptr,0,0)??0,(ptr,ip,port)=>this.inetAddress(1,ptr,ip,port));
  }

  async wait(status:number,other?:number){return this.http?.requests.wait(status,other)??false;}
  get linkOpen(){return [...this.connections.values()].some(item=>item.stage===linkLayerOpen);}
  closeThread(scheduler:ActiveScheduler){this.http?.closeThread(scheduler);}
  dispose(){
    for(const item of this.connections.values())this.http?.requests.cancel(item,undefined,true);
    this.http?.dispose();
    this.servers.clear();
    this.connections.clear();
  }

  private stop(item:Connection,notify=false){
    const requests=this.http?.requests;
    if(notify){
      requests?.cancel(item,'start');
      requests?.cancel(item,'traffic');
      if(item.stage===linkLayerOpen){
        item.stage=linkLayerClosed;
        requests?.wake(item,'progress');
      }
    }else{
      requests?.cancel(item);
      item.stage=uninitialised;
    }
    if(item.handle)this.http?.closeFor(item.server,item.handle);
    item.traffic=undefined;
  }

  private progress(ptr:number,stage:number){
    // TNifProgress is a pair of TInt, iStage followed by iError.
    this.cpu.range(ptr,8);
    this.cpu.u32(ptr,stage);
    this.cpu.u32(ptr+4,0);
    return 0;
  }

  close(handle:number):boolean {
    if (!this.servers.delete(handle)) return false;
    this.http?.closeFor(handle);
    // A closed session cannot revive a subsession by reusing the same number.
    for (const item of this.connections.values()) {
      if (item.server===handle){
        this.stop(item);
        item.server=item.handle=0;
      }
    }
    return true;
  }

  // TSockAddr is TBuf8<32>. Its first two words are the family and port.
  // TInetAddr::Init shortens the descriptor to the selected address format.
  private address(a:number,family:number,port:number,length=32) {
    const {cpu}=this;
    this.des.initBuf8(a,32);
    cpu.u32(a,0x30000000|length);
    cpu.u32(a+8,family);
    cpu.u32(a+12,port);
    cpu.fill(a+16,0,24);
    return a;
  }

  private inetAddress(n:number,a:number,b:number,c:number) {
    const {cpu}=this;
    switch (n) {
      case 3:{
        if(this.des.source(b,2).length>64)return Err.Argument;
        const ip=parseIp(this.des.read16(b).trim());
        if(ip===undefined)return Err.Argument;
        this.address(a,inet,cpu.u32(a+12),12);
        cpu.u32(a+16,ip);
        return 0;
      }
      case 9:{
        if(cpu.u32(a+8)===inet6)return;
        this.des.write16(b,cpu.u32(a+8)===inet?dotted(cpu.u32(a+16)):'');
        return 0;
      }
      case 13: case 91: return this.address(a,0,0);
      case 15: case 90: return this.address(a,0,b);
      case 14: case 88: // Raw TSockAddr copy constructor
        cpu.write(a,cpu.read(b,40));
        return a;
      case 1: case 94: case 10: // IPv4 constructor / SetAddress
        this.address(a,inet,n===10 ? cpu.u32(a+12) : c,12);
        cpu.u32(a+16,b);
        return n===10 ? 0 : a;
      case 48: case 89: case 44: { // TIp6Addr, flow and scope are reset
        const bytes=cpu.read(b,16).slice();
        this.address(a,inet6,n===44 ? cpu.u32(a+12) : c);
        cpu.write(a+16,bytes);
        return n===44 ? 0 : a;
      }
      case 84: // Init keeps the port
        this.address(a,b===inet || b===inet6 ? b : 0,cpu.u32(a+12),b===inet ? 12 : b===inet6 ? 32 : 8);
        return 0;
      case 16: { // Address, including IPv4-compatible and mapped addresses
        if (cpu.u32(a+8)===inet) return cpu.u32(a+16);
        if (cpu.u32(a+8)!==inet6 || cpu.u32(a+16) || cpu.u32(a+20) || cpu.u16(a+24)) return 0;
        const marker=cpu.u16(a+26),bytes=cpu.read(a+28,4);
        const ip=new DataView(bytes.buffer,bytes.byteOffset,4).getUint32(0,false);
        return marker===0xffff || (!marker && ip>1) ? ip : 0;
      }
    }
  }

  private construct(a:number) {
    const {cpu}=this;
    cpu.range(a,12);
    if (!this.connections.has(a) && this.connections.size>=64) throw Error('S60 离线连接对象超过上限');
    // A single runtime-owned table lives for the process lifetime. Never
    // interpret guest vptr contents as allocations to release.
    if (!this.table) {
      const table=this.allocate(8);
      if (!table) throw Error('S60 离线连接虚表内存不足');
      for (let i=0;i<2;i++) cpu.u32(table+4*i,this.virtual('RConnection',i));
      this.table=table;
    }
    if (a<this.table+8 && a+12>this.table) throw Error('S60 连接对象与虚表重叠');
    const previous=this.connections.get(a);
    if(previous)this.stop(previous);
    this.connections.set(a,{server:0,handle:0,stage:uninitialised});
    cpu.u32(a,this.table);
    cpu.fill(a+4,0,8);
    return a;
  }

  private connection(n:number,a:number,b:number,c:number) {
    const {cpu}=this;
    const item=this.connections.get(a);
    if (n===46 || n===61 || n===62 || n===63) { // Close or D0/D1/D2
      if (!item) return;
      this.stop(item);
      item.server=item.handle=0;
      cpu.fill(a+4,0,8);
      if (n!==46) {
        this.connections.delete(a);
        if (n===61 && cpu.u32(a)===this.table) this.free(a);
      }
      // ARM EABI complete and base destructors return this. The caller
      // may use it to recover the containing object for the next destructor.
      return n===62||n===63?a:0;
    }
    if (n===41) {
      const server=cpu.u32(b);
      if (!item || !this.servers.has(server)) return Err.BadHandle;
      if (item.handle) return Err.InUse;
      item.server=server;
      item.handle=this.nextHandle();
      item.enumerated=false;
      cpu.u32(a+4,server);
      cpu.u32(a+8,item.handle);
      return 0;
    }
    const valid=item && this.servers.has(item.server) &&
      cpu.u32(a+4)===item.server && cpu.u32(a+8)===item.handle;
    if(n===57)return valid?this.progress(b,item.stage):Err.BadHandle;
    if(n===24)return valid?(this.http?.requests.cancel(item,'progress')??0):Err.BadHandle;
    if(n===15)return valid?(this.http?.requests.cancel(item,'traffic')??0):Err.BadHandle;
    if(this.http&&valid){
      const http=this.http;
      const start=()=>{
        if(item.stage===linkLayerOpen)return Err.InUse;
        item.stage=linkLayerOpen;
        item.traffic={sent:0,received:0};
        http.requests.wake(item,'progress');
        return 0;
      };
      switch(n){
        case 4:{ // RConnection::GetIntSetting: expose only the active virtual IDs.
          if(item.stage!==linkLayerOpen)return Err.NotReady;
          if(this.des.source(b,2).length>64)return Err.NotFound;
          const key=this.des.read16(b).toLowerCase();
          if(key!=='iap\\id'&&key!=='iap\\iapnetwork'&&key!=='network\\id')return Err.NotFound;
          cpu.u32(c,1);
          return 0;
        }
        case 6:{ // TConnectionInfo v1: one virtual IAP and network.
          if(!item.enumerated||b!==1)return Err.Argument;
          const ptr=this.http.output(c,12);
          cpu.u32(ptr,1);cpu.u32(ptr+4,1);cpu.u32(ptr+8,1);
          return 0;
        }
        case 9:
          item.enumerated=this.linkOpen;
          cpu.u32(b,Number(item.enumerated));return 0;
        case 12:{ // ProgressNotification(TPckgBuf<TNifProgress>&, TRequestStatus&, TUint)
          const requested=cpu.reg(3);
          // Latch only the first matching transition, never the state at
          // subscription time. A RunL that rearms cannot replay the same event.
          let stage=uninitialised;
          return http.requests.start(item,'progress',c,()=>this.progress(http.output(b,8),stage),true,()=>{
            if(requested&&requested!==item.stage)return false;
            stage=item.stage;
            return true;
          });
        }
        // DataTransferredRequest uses two writable TPckg<TUint> descriptors.
        // Count the virtual HTTP wire once, including buffered but unread data.
        case 16:return http.requests.start(item,'traffic',cpu.reg(3),()=>{
          if(!item.traffic)return Err.NotReady;
          const sent=http.output(b,4),received=http.output(c,4);
          cpu.u32(sent,item.traffic.sent);
          cpu.u32(received,item.traffic.received);
          return 0;
        });
        case 42:case 45:this.stop(item,true);return 0;
        case 49:case 51:return this.http.requests.start(item,'start',n===49?b:c,start);
        case 50:case 52:return start();
      }
    }
    switch (n) {
      case 4:return valid?Err.NotReady:Err.BadHandle;
      case 6:return valid?Err.Argument:Err.BadHandle;
      case 9: case 18: // EnumerateConnections / EnumerateSubConnections
        if (!valid) return Err.BadHandle;
        cpu.u32(b,0);
        return 0;
      case 42: case 43: case 44: case 45: case 50: case 52: case 53:
        return valid ? Err.NotReady : Err.BadHandle;
      case 12: case 16: case 49: case 51: { // Asynchronous calls complete immediately, offline.
        const status=n===16?cpu.reg(3):n===49?b:c;
        setRequestStatus(cpu,status,valid ? Err.NotReady : Err.BadHandle);
        return 0;
      }
    }
  }

  private open(n:number,a:number,b:number,c:number){
    const {cpu,http}=this,server=cpu.u32(b);
    if(!this.servers.has(server))return Err.BadHandle;
    if(!http||n===134||n===209||n===213)return Err.NotSupported;
    const resolver=n===120||n===121;
    if(n===210){
      if(this.des.source(c,2).length!==3||this.des.read16(c).toLowerCase()!=='tcp')return Err.NotSupported;
    }else{
      if(c!==inet)return Err.NotSupported;
      const protocol=resolver?cpu.reg(3):cpu.argument(4);
      if(!resolver&&cpu.reg(3)!==1||protocol!==0&&protocol!==6&&!(resolver&&protocol===17))return Err.NotSupported;
    }
    let connection:Connection|undefined;
    if(n===121||n===212){
      const ptr=cpu.argument(n===121?4:5),item=this.connections.get(ptr);
      if(!item||item.server!==server||item.handle!==cpu.u32(ptr+8)||cpu.u32(ptr+4)!==server)return Err.BadHandle;
      if(item.stage!==linkLayerOpen)return Err.NotReady;
      connection=item;
    }
    return http.open(resolver?'resolver':'socket',a,server,connection?.handle??0,connection?.traffic);
  }

  call(library:string,n:number):number|undefined {
    const {cpu}=this;
    const a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2);
    if (library==='insock.dll') return this.inetAddress(n,a,b,c);
    if (library==='RConnection') {
      if (n!==0 && n!==1) return;
      return this.connection(n===1 ? 61 : 62,a,b,c);
    }
    if (library!=='esock.dll') return;
    if (n===59 || n===60) return this.construct(a);
    if (n<=63) return this.connection(n,a,b,c);
    if(this.http&&(n>=114&&n<=127||n>=195&&n<=241||n===558)){
      const result=this.http.call(n,a,b,c,cpu.reg(3));
      if(result!==undefined)return result;
    }
    switch (n) {
      case 82: case 83: cpu.u32(a,0);return a; // RSocketServ
      case 81: case 298: {
        if (cpu.u32(a)) return Err.InUse;
        if (this.servers.size>=32) return Err.NoMemory;
        const handle=this.nextHandle();
        this.servers.add(handle);
        cpu.u32(a,handle);
        return 0;
      }
      case 65: // RSocketServ::NumProtocols
        if (!this.servers.has(cpu.u32(a))) return Err.BadHandle;
        cpu.u32(b,0);
        return 0;
      case 138: case 139: case 242: case 243: // RSubConnection, RSocket
        this.http?.close(a);
        cpu.fill(a,0,8);
        return a;
      case 122: case 135: case 219: // No live resolver, subconnection or socket
        return !cpu.u32(a+4) ? 0 : undefined;
      case 120: case 121: case 134: case 209: case 210: case 211: case 212: case 213:
        return this.open(n,a,b,c);
      case 261: case 263: return this.address(a,b,0);
      case 262: case 264: return this.address(a,0,0);
      case 257: return (cpu.u32(a)&0x0fffffff)-8;
      case 258:
        if (b>24) return Err.Argument;
        cpu.u32(a,0x30000000|(8+b));
        return 0;
      case 259: cpu.u32(a+12,b);return 0;
      case 260: cpu.u32(a+8,b);return 0;
      case 279: return cpu.u32(a+12);
      case 280: return cpu.u32(a+8);
      case 281: return Number(cpu.u32(a+8)===cpu.u32(b+8) && cpu.u32(a+12)===cpu.u32(b+12));
    }
  }
}
