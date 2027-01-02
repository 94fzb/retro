import type {ArmCpu} from '../handset/arm';

// S60 3rd Edition, non-NGA. SymbianSource W32STD.H, RDirect.CPP,
// WS322U.DEF, e32base.h (CActive) and e32std.h (RRegion).
const width=240, height=320, mode=7; // EColor64K
const pending=0x80000001;
interface Session {
  address:number;
  ws:number;
  screen:number;
  window:number;
  observer:number;
  gc:number;
  device:number;
  region:number;
  active:boolean;
}

/** One fixed full-screen window per access request. There is no compositor,
 * automatic invalidation or host display access. The renderer owns drawing. */
export class DirectScreen {
  private readonly sessions=new Map<number,Session>();
  private readonly tables=new Map<string,number>();
  private nextHandle=0x44000001;

  constructor(private readonly cpu:ArmCpu,private readonly allocate:(n:number)=>number,
              private readonly virtual:(type:string,slot:number)=>number) {}

  getSession(address:number):Readonly<Session>|undefined {
    if (!address) return;
    for (const session of this.sessions.values()) {
      if (address===session.address || address===session.gc || address===session.device ||
          address===session.region) return session;
    }
  }

  ownsWindow(window:number){
    for(const session of this.sessions.values())if(session.window===window&&session.active)return true;
    return false;
  }

  private alloc(bytes:number) {
    const ptr=this.allocate(bytes);
    if (!ptr) throw Error('S60 直接屏幕访问内存不足');
    this.cpu.fill(ptr,0,bytes);
    return ptr;
  }

  private table(type:string,slots:number) {
    let ptr=this.tables.get(type);
    if (!ptr) {
      ptr=this.alloc(slots*4);
      for (let i=0;i<slots;i++) this.cpu.u32(ptr+4*i,this.virtual(type,i));
      this.tables.set(type,ptr);
    }
    return ptr;
  }

  private create(ws:number,screen:number,window:number,observer:number) {
    const {cpu}=this;
    if (this.sessions.size>=32) throw Error('S60 直接屏幕访问会话超过预算');
    cpu.range(ws,8);
    cpu.range(screen,4);
    cpu.range(window,8);
    cpu.range(observer,4);
    const address=this.alloc(104);
    cpu.u32(address,this.table('CDirectScreenAccess',6));
    // CActive occupies 28 bytes. Keep an isolated link for inline IsAdded().
    cpu.u32(address+12,address+12);
    cpu.u32(address+16,address+12);
    cpu.u32(address+20,2000); // EPriorityVeryHigh
    cpu.u32(address+40,window);
    cpu.u32(address+44,screen);
    cpu.u32(address+48,observer);
    // Embedded RDirectScreenAccess begins with MWsClientClass.
    cpu.u32(address+52,this.nextHandle++);
    cpu.u32(address+56,cpu.u32(ws+4));
    cpu.u32(address+60,ws);
    this.sessions.set(address,{address,ws,screen,window,observer,active:false,gc:0,device:0,region:0});
    return address;
  }

  private start(s:Session) {
    if (s.active) throw Error('S60 直接屏幕访问已启动');
    const {cpu}=this, a=s.address;
    // A fixed orientation and mode allow reuse on restart. The three inline
    // accessors in W32STD.H load iGc, iScreenDevice and iDrawingRegion.
    if (!s.gc) {
      const gc=this.alloc(32), device=this.alloc(32), region=this.alloc(20+16);
      cpu.u32(gc,this.table('CFbsBitGc',80));
      cpu.u32(device,this.table('CFbsScreenDevice',48));
      s.gc=gc;
      s.device=device;
      s.region=region;
    }
    const region=s.region, rect=region+20;
    // RRegion: iCount, iError, iAllocedRects, iGranularity, iRectangleList.
    cpu.u32(region,1);
    cpu.u32(region+4,0);
    cpu.u32(region+8,1);
    cpu.u32(region+12,5);
    cpu.u32(region+16,rect);
    cpu.u32(rect,0);cpu.u32(rect+4,0);
    cpu.u32(rect+8,width);cpu.u32(rect+12,height);
    cpu.u32(a+28,s.gc);
    cpu.u32(a+32,s.device);
    cpu.u32(a+36,region);
    cpu.u32(a+84,width);cpu.u32(a+88,height);
    cpu.u32(a+4,pending);
    cpu.u32(a+8,3); // EActive | ERequestPending
    s.active=true;
    return 0;
  }

  private cancel(s:Session) {
    if (s.active) {
      this.cpu.u32(s.address+4,-3); // KErrCancel
      this.cpu.u32(s.address+8,0);
      s.active=false;
    }
    return 0;
  }

  call(library:string,n:number):number|undefined {
    const {cpu}=this;
    const a=cpu.reg(0),b=cpu.reg(1);
    if (library==='ws32.dll') {
      if (n===233) return this.create(a,b,cpu.reg(2),cpu.reg(3));
      if (n===234) {
        const s=this.sessions.get(a);
        return s ? this.start(s) : undefined;
      }
      for (const s of this.sessions.values()) {
        if (n===69 && a===s.ws) return 0; // synchronous WS session, no queued commands
        if ((n===82 && a===s.window) || (n===392 && a===s.screen)) return mode;
        if (n===236 && a===s.address+52) return this.cancel(s);
      }
      return;
    }
    if (library==='CDirectScreenAccess' || (library==='euser.dll' && n===1088)) {
      const s=this.sessions.get(a);
      if (!s) return;
      if (n===3 || n===1088) return this.cancel(s); // DoCancel / CActive::Cancel
      if (n===0 || n===1) {
        this.cancel(s);
        this.sessions.delete(a);
        cpu.fill(a,0,104);
        return 0;
      }
      return;
    }
    if(library==='euser.dll'&&n===1829){
      // TRegion::BoundingRect returns a TRect by value through R0.
      // A direct-access region consists of a single device-owned rectangle.
      const session=this.getSession(b);
      if(b&&session?.region===b){
        cpu.write(a,cpu.read(b+20,16));
        return a;
      }
      return;
    }
    if (library==='euser.dll' && (n===1179 || n===1831)) {
      const s=this.getSession(a);
      if (s?.region===a) return n===1179 ? cpu.u32(a+16) : Number(cpu.u32(a)===0);
    }
    if (library==='CFbsBitGc' && n===3) {
      const s=this.getSession(a);
      if (s?.gc===a) return s.device;
    }
    if (library==='CFbsScreenDevice') {
      const s=this.getSession(n===4 ? b : a);
      if (n===3 && s?.device===a) return mode;
      if (n===4 && s?.device===b) {
        cpu.range(a,8);
        cpu.u32(a,width);cpu.u32(a+4,height);
        return a;
      }
    }
  }
}
