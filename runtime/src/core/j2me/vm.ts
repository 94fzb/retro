import { parseClass, descriptor, zero, D, number, wide } from './classfile.js';
import {handsetMemory} from '../handset/memory.js';

// Slots passed to a native are decoded by the JVM descriptor at the call site.
export type NativeMethod = (self: any, args: any[], thread: VmThread) => any;
interface VmFrame {
  method: any;
  locals: any[];
  stack: any[];
  pc: number;
  [key: string]: any;
}
export interface VmThread {
  id: number;
  frames: VmFrame[];
  onUncaught?: (error: JavaThrow) => void;
  [key: string]: any;
}

export class JavaThrow {
  readonly object: any;
  trace?: string[];
  constructor(object: any) { this.object = object; }
}
export class Unsupported extends Error {}
const long = (x: bigint) => BigInt.asIntN(64, x);
const int = (x: number) => Number.isNaN(x) ? 0 : Math.max(-2147483648, Math.min(2147483647, Math.trunc(x)));

/** A bounded, cooperative bytecode VM. No eval(), host Java, or JIT dependencies. */
export class VM {
  declare midlet: any;
  declare eventThread: any;

  declare alertOverflow: (s: any, value: boolean) => void;
  declare alertShown: (s: any, old: any, next: any) => void;
  declare audioStatus: (data: any) => void;
  declare backlight: any;
  declare command: (index: number) => void;
  declare closeNetwork?: () => void;
  declare customScreenChanged: (old: any) => void;
  declare defaultFont: any;
  declare draws: any[];
  declare exit: (status?: number, reason?: string, thread?: VmThread) => void;
  declare exitCode: number;
  declare fileProperties: Record<string, string> | undefined;
  declare files: Record<string, any>;
  declare flush: () => void;
  declare graphics: (image?: any) => any;
  declare height: number;
  declare highLevelCommand: (command: any) => boolean;
  declare highLevelKey: (key: number, pressed?: boolean, repeated?: boolean) => void;
  declare images: Map<number, any>;
  declare input: (key: number, pressed: boolean) => void;
  declare keyLatch: number;
  declare keys: Set<number>;
  declare mediaPlayers: Map<number, any>;
  declare openFile?: (url: string, access?: number) => any;
  declare outputBytes: (stream: any) => number[];
  declare paint: () => void;
  declare paintCompleted: number;
  declare painting: boolean;
  declare paintStarted: number;
  declare platform: any;
  declare pointer: (kind: string, x: number, y: number) => void;
  declare pollMediaStops: () => void;
  declare pollTimers: () => void;
  declare pollUI: () => void;
  declare prepareCustomUI: () => boolean;
  declare readerValue: (reader: any) => any;
  declare readFile?: (url: string) => any;
  declare readStreamBytes: (stream: any) => any;
  declare repaintRequested: boolean;
  declare screen: any;
  declare setScreen: (screen: any, next?: any) => void;
  declare stores: import('./rms.js').RecordStores;
  declare timers: Set<any>;
  declare uiInput: (data: any) => void;
  declare uiModel: () => any;
  declare updateCommands: () => any;
  declare width: number;
  declare writeStreamBytes: (s: any, bytes: any, direct?: boolean) => any;
  declare jar: Awaited<ReturnType<typeof import('./jar.js').readJar>>;
  declare host: Record<string, any>;
  declare classes: Map<string, any>;
  declare natives: Map<string, any>;
  declare methodCache: Map<string, any>;
  declare fieldCache: WeakMap<object, any>;
  declare callCache: WeakMap<object, any>;
  declare threads: VmThread[];
  declare events: {self: any; name: string; desc: string; args: any[]; onDone?: (value?: any) => void}[];
  declare nextId: number;
  declare instructions: number;
  declare clock: number;
  declare stopped: boolean;
  declare paused: boolean;
  declare maxThreads: number;
  declare maxFrames: number;
  declare allocated: number;

  constructor(jar: VM['jar'], host: VM['host'] = {}) {
    this.jar = jar; this.host = host; this.classes = new Map(); this.natives = new Map();
    this.methodCache = new Map(); this.fieldCache = new WeakMap(); this.callCache = new WeakMap();
    this.threads = []; this.events = []; this.nextId = 1; this.instructions = 0;
    this.clock = 0; this.stopped = false; this.paused = false;
    this.maxThreads = 64; this.maxFrames = 512; this.allocated = 0;
  }
  nativeClass(name: string, parent: string | null = 'java/lang/Object', interfaces: string[] = []) {
    if (this.classes.has(name)) return;
    this.classes.set(name, { name, superName: parent, interfaces, methods: [], fields: [], statics: new Map(), initialized: true, native: true });
  }
  native(owner: string, name: string, desc: string, fn: NativeMethod, isStatic = false) {
    this.natives.set(owner + '.' + name + desc, { owner: { name: owner }, name, desc, ...descriptor(desc), flags: isStatic ? 8 : 0, fn });
    this.methodCache.clear();
    this.callCache = new WeakMap();
  }
  abstract(owner: string, name: string, desc: string) {
    const cls=this.getClass(owner);
    cls.methods.push({owner:cls,name,desc,...descriptor(desc),flags:1025});
    this.methodCache.clear();
    this.callCache = new WeakMap();
  }
  getClass(name: string) {
    if (!this.classes.has(name)) {
      if (/^\[+(?:[BCDFIJSZ]|L[^;\[]+;)$/.test(name)) {
        const component=name.replace(/^\[+/,'');
        if(component[0]==='L')this.getClass(component.slice(1,-1));
        this.nativeClass(name,'java/lang/Object',['java/lang/Cloneable']);
        this.native(name,'clone','()Ljava/lang/Object;',self=>{
          const copy=this.array(name.slice(1),self.data.length);copy.data=[...self.data];return copy;
        });
        return this.classes.get(name);
      }
      const data = this.jar.files.get(name + '.class');
      if (!data) throw new Unsupported(`尚未实现类 ${name}`);
      const cls = parseClass(data);
      if (cls.name !== name) throw new Error('Class name mismatch');
      this.classes.set(name, cls);
    }
    return this.classes.get(name);
  }
  allocate(n: number) {
    this.allocated += n;
    if (this.allocated > handsetMemory.javaAllocationBudget) throw new Error('运行分配预算已用完，请重新启动游戏');
  }
  object(name: string): {className: string; id: number; fields: Map<string, any>; [key: string]: any} {
    this.allocate(64);
    const o = { className: name, fields: new Map(), id: this.nextId++ };
    const seen = new Set();
    for (let cls = this.getClass(name); cls; cls = cls.superName ? this.getClass(cls.superName) : null) {
      if (seen.has(cls.name)) throw new Error('Cyclic class hierarchy'); seen.add(cls.name);
      for (const f of cls.fields) if (!(f.flags & 8)) o.fields.set(cls.name + '.' + f.name + f.desc, zero(f.desc));
    }
    return o;
  }
  // Large resource packs are allocated repeatedly by CLDC loaders. Store
  // bytecode-created byte[] as signed octets and charge their actual size.
  newPrimitiveArray(type:string,length:number){
    if(type!=='B'||length<4096)return this.array(type,length);
    if(length>4*1024*1024)this.raise('java/lang/OutOfMemoryError','Java 数组超过内存限制');
    this.allocate(length+32);
    return {className:'[B',data:new Int8Array(length),id:this.nextId++};
  }
  array(type: string, length: number): {className: string; data: any[]; id: number} {
    if (length < 0) this.raise('java/lang/NegativeArraySizeException');
    if (length > 4 * 1024 * 1024) this.raise('java/lang/OutOfMemoryError','Java 数组超过内存限制');
    this.allocate(length * 8 + 32);
    return { className: '[' + type, data: Array.from({ length }, () => zero(type)), id: this.nextId++ };
  }
  nameOf(o: any) { return typeof o === 'string' ? 'java/lang/String' : o?.className; }
  instance(o: any, type: string) {
    if (o == null) return false;
    const name = this.nameOf(o);
    if (type === 'java/lang/Object' || name === type) return true;
    return this.subtype(name, type);
  }
  subtype(name: string, type: string, seen = new Set<string>()): boolean {
    if (!name || seen.has(name)) return false;
    if (name === type) return true; seen.add(name);
    if(name.startsWith('[')){
      if(type==='java/lang/Object'||type==='java/lang/Cloneable')return true;
      if(!type.startsWith('['))return false;
      const from=name.slice(1),to=type.slice(1),reference=(c: string)=>c[0]==='L'||c[0]==='[';
      if(!reference(from)||!reference(to))return from===to;
      return this.subtype(from[0]==='L'?from.slice(1,-1):from,to[0]==='L'?to.slice(1,-1):to,seen);
    }
    const cls = this.getClass(name);
    return this.subtype(cls.superName, type, seen) || cls.interfaces.some((i: string) => this.subtype(i, type, seen));
  }
  nonnull(o: any) { if (o == null) this.raise('java/lang/NullPointerException'); return o; }
  classObject(name: string) {
    const cls=this.getClass(name);
    return cls.classObject||=(Object.assign(this.object('java/lang/Class'),{name}));
  }
  bounds(a: any, i: number) { this.nonnull(a); if (!Number.isInteger(i) || i < 0 || i >= a.data.length) this.raise('java/lang/ArrayIndexOutOfBoundsException', String(i)); }
  raise(name: string, message = ''): never { const o = this.object(name); o.message = message; throw new JavaThrow(o); }
  findMethod(owner: string, name: string, desc: string) {
    // Cache by receiver class as well as signature: virtual calls must still
    // select an override, and constructors must never inherit a parent entry.
    const key = owner + '.' + name + desc, cached = this.methodCache.get(key);
    if (cached) return cached;
    const seen = new Set<string>();
    while (owner) {
      if (seen.has(owner)) throw new Error('Cyclic method hierarchy'); seen.add(owner);
      const cls = this.getClass(owner), m = cls.methods.find((m: any) => m.name === name && m.desc === desc) || this.natives.get(owner + '.' + name + desc);
      if (m) { this.methodCache.set(key, m); return m; }
      if (name === '<init>') break;
      owner = cls.superName;
    }
    // Abstract classes can inherit an interface method without redeclaring
    // it. Resolve the descriptor here, then dispatch on the concrete receiver.
    if(name!=='<init>' && name!=='<clinit>'){
      const queue=[...seen].flatMap(owner=>this.getClass(owner).interfaces);
      for(const iface of queue){
        if(seen.has(iface))continue;
        seen.add(iface);
        const cls=this.getClass(iface);
        const method=cls.methods.find((m:any)=>m.name===name&&m.desc===desc)??this.natives.get(iface+'.'+name+desc);
        if(method){this.methodCache.set(key,method);return method;}
        queue.push(...cls.interfaces);
      }
    }
    throw new Unsupported(`尚未实现方法 ${[...seen][0]}.${name}${desc}`);
  }
  field(ref: any) { return this.resolveField(ref).owner; }
  resolveField(ref: any) {
    const cached = this.fieldCache.get(ref);
    if (cached) return cached;
    const key = ref.name + ref.desc;
    let cls = this.getClass(ref.owner);
    while (cls) {
      if (cls.fields.some((f: any) => f.name === ref.name && f.desc === ref.desc) || cls.statics.has(key)) {
        const resolved = { owner: cls, key, instanceKey: cls.name + '.' + key };
        this.fieldCache.set(ref, resolved); return resolved;
      }
      cls = cls.superName ? this.getClass(cls.superName) : null;
    }
    throw new Unsupported(`尚未实现字段 ${ref.owner}.${ref.name}`);
  }
  resolveCall(ref: any) {
    let call = this.callCache.get(ref);
    if (!call) {
      call = { declared: this.findMethod(ref.owner, ref.name, ref.desc), receiver: null, target: null };
      this.callCache.set(ref, call);
    }
    return call;
  }
  initClass(name: string, t: VmThread) {
    const cls = this.getClass(name);
    if (cls.initFailed) throw new Error(`类初始化失败：${name}`);
    if (cls.initialized) return true;
    if (cls.initializing) {
      if (cls.initializing === t.id) return true;
      t.waitClass = cls; return false;
    }
    if (cls.superName && !this.initClass(cls.superName, t)) return false;
    const method = cls.methods.find((m: any) => m.name === '<clinit>');
    if (!method) { cls.initialized = true; return true; }
    cls.initializing = t.id;
    this.push(t, method, null, []);
    t.frames.at(-1)!.initClass = cls;
    return false;
  }
  push(t: VmThread, method: any, self: any, args: any[]) {
    if (t.frames.length >= this.maxFrames) this.raise('java/lang/StackOverflowError');
    if (method.fn) {
      const result = method.fn(self, args, t);
      if (result && typeof result.next === 'function') {
        t.frames.push({ locals: [], pc: 0, method, iterator: result, stack: [], lastPC: 0 }); return;
      }
      const caller = t.frames.at(-1)!;
      const complete = (value: any) => {
        if (method.result !== 'V') {
          if (caller) caller.stack.push(value);
          else t.result = value;
        }
      };
      if (result && typeof result.then === 'function') {
        t.nativeWait = true;
        t.nativePromise = result.then((value: any) => { complete(value); t.nativeWait = false; }, (error: any) => { t.nativeError = error; t.nativeWait = false; });
      } else complete(result);
      return;
    }
    if (!method.code) throw new Unsupported(`方法没有可执行代码 ${method.owner.name}.${method.name}`);
    const locals = new Array(method.maxLocals).fill(null);
    let index = 0;
    if (!(method.flags & 8)) locals[index++] = self;
    for (let i = 0; i < args.length; i++) { locals[index] = args[i]; index += (method.args[i]==='J'||method.args[i]==='D') ? 2 : 1; }
    const frame: VmFrame = { method, locals, stack: [], pc: 0, lastPC: 0 };
    if (method.flags & 32) frame.enterMonitor = method.flags & 8 ? method.owner : self;
    t.frames.push(frame);
  }
  spawn(owner: string, name: string, desc: string, self: any, args: any[] = [], onDone?: (value: any) => void) {
    if (this.threads.length >= this.maxThreads) throw new Error('Java 线程数超过限制');
    const t: VmThread = { id: this.nextId++, frames: [], wakeAt: 0, onDone, pending: { owner, name, desc, self, args } };
    this.threads.push(t); return t;
  }
  event(self: any, name: string, desc = '()V', args: any[] = [], onDone?: (value: any) => void) {
    if (this.events.length >= 256) throw new Error('事件队列超过限制');
    this.events.push({ self, name, desc, args, onDone });
  }
  launch(entry: string) {
    const t = this.spawn(entry, '<init>', '()V', this.object(entry), [], () => {
      this.spawn(entry, 'startApp', '()V', this.midlet);
    });
    this.midlet = t.pending.self;
    return this.midlet;
  }
  tick(now: number, budget = 20000) {
    if (this.stopped || this.paused) return false;
    let sliceExhausted = false;
    this.clock = now;
    this.pollTimers?.();
    this.pollMediaStops?.();
    if (!this.eventThread && this.events.length) {
      const e = this.events.shift()!;
      // A command may switch screens after repaint was queued. Complete the
      // barrier without painting a hidden canvas whose resources were released.
      if (e.name === 'paint' && e.self !== this.screen) e.onDone?.();
      else {
        this.eventThread = this.spawn(this.nameOf(e.self), e.name, e.desc, e.self, e.args, () => { this.eventThread = null; e.onDone?.(); });
        this.eventThread.canvasPaint = e.name==='paint' && e.self===this.screen ? e.self : null;
      }
    }
    // A yielding thread gives newly started runnable peers the next turn as well.
    const threads = [...this.threads].sort((a,b)=>Number(!!a.yielded)-Number(!!b.yielded)), slice = Math.max(1, Math.floor(budget / Math.max(1, threads.length)));
    for (const t of threads) {
      if (this.stopped) break;
      if (t.nativeWait) continue;
      if(t.waitJoin){if(this.threads.includes(t.waitJoin))continue;t.waitJoin=null;}
      if (t.waitPaint) { if (t.waitPaint.screen === this.screen && this.paintCompleted < t.waitPaint.sequence) continue; t.waitPaint = null; }
      if (t.waiting) {
        if (t.wakeAt && now >= t.wakeAt) t.waiting.notified = true;
        if (!t.waiting.notified || (t.waiting.object.monitor?.owner && t.waiting.object.monitor.owner !== t.id)) continue;
        t.waiting.object.monitor = { owner: t.id, depth: t.waiting.depth };
        t.waiting = null;
      }
      if (t.wakeAt > now) continue;
      t.sleeping=false;t.yielded=false;t.frameYield=false;
      if (t.waitClass) { if (!t.waitClass.initialized && !t.waitClass.initFailed) continue; t.waitClass = null; }
      try {
        if (t.nativeError) { const error = t.nativeError; t.nativeError = null; this.handle(t, error); }
        if (t.pending && !t.frames.length) {
          const p = t.pending;
          if (this.initClass(p.owner, t)) { t.pending = null; this.push(t, this.findMethod(p.owner, p.name, p.desc), p.self, p.args); }
        }
        if (this.run(t, slice)) sliceExhausted = true;
        if (!t.frames.length && !t.pending && !t.nativeWait) { this.threads = this.threads.filter(x => x !== t); t.onDone?.(); }
      } catch (e) {
        // Canvas.paint can race a loading thread or an image discarded during
        // a screen switch. Release the paint barrier and let the next repaint
        // run. Keep the trace visible and never swallow VM or linkage errors.
        if (e instanceof JavaThrow && t === this.eventThread && this.painting &&
            t.canvasPaint && e.object.className==='java/lang/NullPointerException' &&
            (t.canvasPaint.paintFailures??0)<3) {
          t.canvasPaint.paintFailures=(t.canvasPaint.paintFailures??0)+1;
          this.host.log?.('Canvas.paint 异常：'+e.object.className+' '+e.trace?.join(' '));
          this.threads = this.threads.filter(x => x !== t);
          t.onDone?.();
          continue;
        }
        if (e instanceof JavaThrow && t.onUncaught) {
          this.threads = this.threads.filter(x => x !== t);
          t.onUncaught(e);
          continue;
        }
        this.stopped = true;
        if (e instanceof JavaThrow) throw new Error(`Java 异常：${e.object.className}: ${e.object.message || ''}\n${(e.trace||[]).join('\n')}`);
        throw e;
      }
    }
    return sliceExhausted;
  }
  // CLDC string literals are represented by JS primitives, so their intrinsic
  // locks live in the VM, shared by all uses of the same interned literal.
  private stringLocks = new Map<string, object>();
  monitorTarget(o: any) {
    this.nonnull(o);
    if(typeof o!=='string')return o;
    let target=this.stringLocks.get(o);
    if(!target){this.allocate(32+o.length*2);target={};this.stringLocks.set(o,target);}
    return target;
  }
  acquire(o: any, t: VmThread) {
    o=this.monitorTarget(o);
    o.monitor ||= { owner: 0, depth: 0 };
    if (o.monitor.owner && o.monitor.owner !== t.id) return false;
    o.monitor.owner = t.id; o.monitor.depth++; return true;
  }
  release(o: any, t: VmThread) {
    o=this.monitorTarget(o);
    if (!o?.monitor || o.monitor.owner !== t.id) this.raise('java/lang/IllegalMonitorStateException');
    if (--o.monitor.depth === 0) o.monitor.owner = 0;
  }
  popFrame(t: VmThread, result?: any, returns = false) {
    const f = t.frames.pop()!;
    if (f.lock!=null) this.release(f.lock, t);
    if (f.initClass) { f.initClass.initialized = true; f.initClass.initializing = 0; }
    if (returns) { if (t.frames.length) t.frames.at(-1)!.stack.push(result); else t.result = result; }
  }
  handle(t: VmThread, error: any) {
    if (!(error instanceof JavaThrow)) throw error;
    while (t.frames.length) {
      const f = t.frames.at(-1)!;
      if (f.iterator) { f.incomingError = error; return; }
      const h = f.method.handlers.find((h: any) => f.lastPC >= h.start && f.lastPC < h.end && (!h.type || this.instance(error.object, h.type)));
      if (h) { f.stack = [error.object]; f.pc = h.pc; return; }
      (error.trace ||= []).push(`  at ${f.method.owner.name}.${f.method.name} @ ${f.lastPC}`);
      if (f.initClass) f.initClass.initFailed = true;
      this.popFrame(t);
    }
    throw error;
  }
  run(t: VmThread, budget: number) {
    // Ordinary bytecodes cannot change the active frame or suspend the thread.
    // Refresh after calls, returns, initialization and exceptions; coroutine
    // steps always refresh. Budgets and exception PCs still count every step.
    // Allocate operand readers once per slice, following the refreshed frame.
    let f!: VmFrame, s!: any[], cv!: DataView, code!: Uint8Array, m: any, l!: any[], refresh = true;
    const u1 = () => code[f.pc++];
    const u2 = () => { const v = cv.getUint16(f.pc); f.pc += 2; return v; };
    const i2 = () => { const v = cv.getInt16(f.pc); f.pc += 2; return v; };
    const i4 = () => { const v = cv.getInt32(f.pc); f.pc += 4; return v; };
    const pop = () => { if (!s.length) throw new Error('Java operand stack underflow'); return s.pop(); };
    const binary = (fn: (a: any, b: any) => any) => { const b = pop(), a = pop(); s.push(fn(a, b)); };
    let step = 0;
    for (; step < budget; step++) {
      if (refresh) {
        if (!t.frames.length || this.stopped) break;
        if (t.wakeAt > this.clock || t.waiting || t.waitClass || t.nativeWait || t.waitPaint || t.waitJoin) break;
        f = t.frames[t.frames.length - 1]; s = f.stack;
        m = f.method;
        // Native library coroutines can call overridden Java methods on the same thread.
        if (f.iterator) {
          try {
            if(f.initialize&&!f.incomingError){if(!this.initClass(f.initialize,t))continue;f.initialize=null;}
            if(f.incomingError)f.initialize=null;
            const incoming=f.incomingError;f.incomingError=null;
            let next;
            try { next=incoming?f.iterator.throw(incoming):f.iterator.next(s.pop()); }
            catch(e) { this.popFrame(t); throw e; }
            if(next.done)this.popFrame(t,next.value,m.result!=='V');
            else if(next.value.initialize)f.initialize=next.value.initialize;
            else if(next.value.promise){
              const stack = s;
              t.nativeWait=true;t.nativePromise=next.value.promise.then((value: any)=>{stack.push(value);t.nativeWait=false;},(error: any)=>{t.nativeError=error;t.nativeWait=false;});
            }else{
              const call=next.value,self=this.nonnull(call.self);
              this.push(t,this.findMethod(this.nameOf(self),call.name,call.desc),self,call.args||[]);
            }
          }catch(e){this.handle(t,e);}
          continue;
        }
        l = f.locals; cv = m.view; code = m.code;
        if (f.enterMonitor!=null) { if (!this.acquire(f.enterMonitor, t)) break; f.lock = f.enterMonitor; f.enterMonitor = null; }
        refresh = false;
      }
      const pc = f.pc; f.lastPC = pc;
      if (pc < 0 || pc >= code.length) throw new Error(`字节码跳转越界 ${m.owner.name}.${m.name}`);
      const op = code[f.pc++]; this.instructions++;
      try {
        if (op === 0) continue;
        if (op === 1) { s.push(null); continue; }
        if (op >= 2 && op <= 8) { s.push(op - 3); continue; }
        if (op === 9 || op === 10) { s.push(BigInt(op - 9)); continue; }
        if (op >= 11 && op <= 13) { s.push(op - 11); continue; }
        if (op === 14 || op === 15) { s.push(D(op - 14)); continue; }
        if (op === 16) { s.push((u1() << 24) >> 24); continue; }
        if (op === 17) { s.push(i2()); continue; }
        if (op >= 18 && op <= 20) { s.push(m.owner.constant(op === 18 ? u1() : u2())); continue; }
        if (op >= 21 && op <= 25) { s.push(l[u1()]); continue; }
        if (op >= 26 && op <= 45) { s.push(l[(op - 26) % 4]); continue; }
        if (op >= 46 && op <= 53) { const i = pop(), a = pop(); this.bounds(a, i); s.push(a.data[i]); continue; }
        if (op >= 54 && op <= 58) { l[u1()] = pop(); continue; }
        if (op >= 59 && op <= 78) { l[(op - 59) % 4] = pop(); continue; }
        if (op >= 79 && op <= 86) {
          let v = pop(); const i = pop(), a = pop(); this.bounds(a, i);
          if (op === 83 && v != null) { const type = a.className.slice(1); if (!this.instance(v, type.startsWith('L') ? type.slice(1, -1) : type)) this.raise('java/lang/ArrayStoreException'); }
          if (op === 84) v = a.className === '[Z' ? v & 1 : (v << 24) >> 24;
          if (op === 85) v &= 65535; if (op === 86) v = (v << 16) >> 16;
          a.data[i] = v; continue;
        }
        switch (op) {
          case 87: pop(); break;
          case 88: { if (!wide(pop())) pop(); break; }
          case 89: { const a = pop(); s.push(a, a); break; }
          case 90: { const a = pop(), b = pop(); s.push(a, b, a); break; }
          case 91: { const a = pop(), b = pop(); if (wide(b)) s.push(a, b, a); else { const c = pop(); s.push(a, c, b, a); } break; }
          case 92: { const a = pop(); if (wide(a)) s.push(a, a); else { const b = pop(); s.push(b, a, b, a); } break; }
          case 93: { const a = pop(), b = pop(); if (wide(a)) s.push(a, b, a); else { const c = pop(); s.push(b, a, c, b, a); } break; }
          case 94: { const a = pop(), b = pop(); if (wide(a)) { if (wide(b)) s.push(a, b, a); else { const c = pop(); s.push(a, c, b, a); } } else { const c = pop(); if (wide(c)) s.push(b, a, c, b, a); else { const d = pop(); s.push(b, a, d, c, b, a); } } break; }
          case 95: { const a = pop(), b = pop(); s.push(a, b); break; }
          case 96: binary((a: any,b: any)=>(a+b)|0); break;
          case 97: binary((a: any,b: any)=>long(a+b)); break;
          case 98: binary((a: any,b: any)=>Math.fround(a+b)); break;
          case 99: binary((a: any,b: any)=>D(number(a)+number(b))); break;
          case 100: binary((a: number,b: number)=>(a-b)|0); break;
          case 101: binary((a: bigint,b: bigint)=>long(a-b)); break;
          case 102: binary((a: number,b: number)=>Math.fround(a-b)); break;
          case 103: binary((a: any,b: any)=>D(number(a)-number(b))); break;
          case 104: binary(Math.imul); break;
          case 105: binary((a: bigint,b: bigint)=>long(a*b)); break;
          case 106: binary((a: number,b: number)=>Math.fround(a*b)); break;
          case 107: binary((a: any,b: any)=>D(number(a)*number(b))); break;
          case 108: binary((a: number,b: number)=>{ if (!b) this.raise('java/lang/ArithmeticException','/ by zero'); return (a/b)|0; }); break;
          case 109: binary((a: bigint,b: bigint)=>{ if (!b) this.raise('java/lang/ArithmeticException','/ by zero'); return long(a/b); }); break;
          case 110: binary((a: number,b: number)=>Math.fround(a/b)); break;
          case 111: binary((a: any,b: any)=>D(number(a)/number(b))); break;
          case 112: binary((a: number,b: number)=>{ if (!b) this.raise('java/lang/ArithmeticException','/ by zero'); return (a%b)|0; }); break;
          case 113: binary((a: bigint,b: bigint)=>{ if (!b) this.raise('java/lang/ArithmeticException','/ by zero'); return long(a%b); }); break;
          case 114: binary((a: number,b: number)=>Math.fround(a%b)); break;
          case 115: binary((a: any,b: any)=>D(number(a)%number(b))); break;
          case 116: s.push((-pop())|0); break;
          case 117: s.push(long(-(pop() as bigint))); break;
          case 118: s.push(-pop()); break;
          case 119: s.push(D(-number(pop()))); break;
          case 120: binary((a: number,b: number)=>a << b); break;
          case 121: binary((a: bigint,b: number)=>long(a << BigInt(b&63))); break;
          case 122: binary((a: number,b: number)=>a >> b); break;
          case 123: binary((a: bigint,b: number)=>a >> BigInt(b&63)); break;
          case 124: binary((a: number,b: number)=>(a >>> b)|0); break;
          case 125: binary((a: any,b: number)=>long(BigInt.asUintN(64,a) >> BigInt(b&63))); break;
          case 126: case 127: binary((a: number,b: number)=>a & b); break;
          case 128: case 129: binary((a: number,b: number)=>a | b); break;
          case 130: case 131: binary((a: number,b: number)=>a ^ b); break;
          case 132: { const i = u1(), v = (u1()<<24)>>24; l[i] = (l[i]+v)|0; break; }
          case 133: s.push(BigInt(pop())); break;
          case 134: s.push(Math.fround(pop())); break;
          case 135: s.push(D(pop())); break;
          case 136: s.push(Number(BigInt.asIntN(32,pop()))); break;
          case 137: s.push(Math.fround(Number(pop()))); break;
          case 138: s.push(D(Number(pop()))); break;
          case 139: case 142: s.push(int(number(pop()))); break;
          case 140: case 143: { const n=number(pop()); s.push(Number.isNaN(n)?0n:n>=9223372036854775807?9223372036854775807n:n<=-9223372036854775808?-9223372036854775808n:BigInt(Math.trunc(n))); break; }
          case 141: s.push(D(pop())); break;
          case 144: s.push(Math.fround(number(pop()))); break;
          case 145: s.push((pop()<<24)>>24); break;
          case 146: s.push(pop()&65535); break;
          case 147: s.push((pop()<<16)>>16); break;
          case 148: binary((a: any,b: any)=>a>b?1:a<b?-1:0); break;
          case 149: case 150: case 151: case 152: binary((a: any,b: any)=>{a=number(a);b=number(b);return Number.isNaN(a)||Number.isNaN(b)?(op%2?-1:1):a>b?1:a<b?-1:0;}); break;
          case 153: case 154: case 155: case 156: case 157: case 158: { const jump=i2(), v=pop(); if (op===153?v===0:op===154?v!==0:op===155?v<0:op===156?v>=0:op===157?v>0:v<=0) f.pc=pc+jump; break; }
          case 159: case 160: case 161: case 162: case 163: case 164: case 165: case 166: { const jump=i2(), b=pop(), a=pop(); if (op===159||op===165?a===b:op===160||op===166?a!==b:op===161?a<b:op===162?a>=b:op===163?a>b:a<=b) f.pc=pc+jump; break; }
          case 167: f.pc=pc+i2(); break;
          case 168: { const jump=i2(); s.push(f.pc); f.pc=pc+jump; break; }
          case 169: f.pc=l[u1()]; break;
          case 170: { while(f.pc%4)f.pc++; const def=i4(),low=i4(),high=i4(),v=pop(); if(high<low||high-low>code.length/4)throw new Error('Invalid tableswitch'); f.pc=pc+(v>=low&&v<=high?cv.getInt32(f.pc+(v-low)*4):def); break; }
          case 171: { while(f.pc%4)f.pc++; let jump=i4(); const count=i4(),v=pop(); if(count<0||count>code.length/8)throw new Error('Invalid lookupswitch'); for(let i=0;i<count;i++){const key=i4(),j=i4();if(key===v)jump=j;} f.pc=pc+jump; break; }
          case 172: case 173: case 174: case 175: case 176: this.popFrame(t,pop(),true); refresh=true; break;
          case 177: this.popFrame(t); refresh=true; break;
          case 178: case 179: case 180: case 181: {
            const ref=m.owner.reference(u2()), {owner:cls,key,instanceKey}=this.resolveField(ref);
            if (op<180 && !this.initClass(cls.name,t)) { f.pc=pc; refresh=true; break; }
            if(op===178)s.push(cls.statics.get(key));
            else if(op===179)cls.statics.set(key,pop());
            else if(op===180)s.push(this.nonnull(pop()).fields.get(instanceKey));
            else {const v=pop();this.nonnull(pop()).fields.set(instanceKey,v);} break;
          }
          case 182: case 183: case 184: case 185: {
            refresh=true;
            const ref=m.owner.reference(u2()); if(op===185){u1();u1();}
            const call=this.resolveCall(ref), declared=call.declared;
            if(op===184 && !this.initClass(declared.owner.name,t)){f.pc=pc;break;}
            // Avoid splice and its temporary array for the common small arities.
            // Each native still owns a fresh argument array.
            const count=declared.args.length;
            let args:any[];
            if(count===0)args=[];
            else if(count===1)args=[pop()];
            else if(count===2){const b=pop();args=[pop(),b];}
            else {args=s.slice(-count);s.length-=count;}
            const self=op===184?null:this.nonnull(pop());
            let method=declared;
            if(op===182||op===185){
              const receiver=this.nameOf(self);
              // One receiver per constant-pool entry keeps this fast path
              // bounded; polymorphic calls still use full method resolution.
              if(call.receiver!==receiver){call.target=this.findMethod(receiver,ref.name,ref.desc);call.receiver=receiver;}
              method=call.target;
            }
            this.push(t,method,self,args); break;
          }
          case 187: {const name=m.owner.className(u2());if(!this.initClass(name,t)){f.pc=pc;refresh=true;break;}s.push(this.object(name));break;}
          case 188: {const type={4:'Z',5:'C',6:'F',7:'D',8:'B',9:'S',10:'I',11:'J'}[u1()];if(!type)throw new Error('Invalid array type');s.push(this.newPrimitiveArray(type,pop()));break;}
          case 189: {const type=m.owner.className(u2());s.push(this.array(type.startsWith('[')?type:'L'+type+';',pop()));break;}
          case 190: s.push(this.nonnull(pop()).data.length); break;
          case 191: throw new JavaThrow(this.nonnull(pop()));
          case 192: {const type=m.owner.className(u2()),o=pop();if(o!=null&&!this.instance(o,type))this.raise('java/lang/ClassCastException');s.push(o);break;}
          case 193: s.push(this.instance(pop(),m.owner.className(u2()))?1:0); break;
          case 194: {const o=s.at(-1);if(!this.acquire(o,t)){f.pc=pc;return false;}pop();break;}
          case 195: this.release(pop(),t); break;
          case 196: {const sub=u1(),i=u2();if(sub>=21&&sub<=25)s.push(l[i]);else if(sub>=54&&sub<=58)l[i]=pop();else if(sub===132)l[i]=(l[i]+i2())|0;else if(sub===169)f.pc=l[i];else throw new Error('Invalid wide');break;}
          case 197: {const type=m.owner.className(u2()),dims=u1(),lengths=s.splice(s.length-dims,dims);const make=(d: any)=>{const a=this.array(type.slice(d+1),lengths[d]);if(d+1<dims)a.data=a.data.map(()=>make(d+1));return a;};s.push(make(0));break;}
          case 198: case 199: {const jump=i2(),o=pop();if(op===198?o==null:o!=null)f.pc=pc+jump;break;}
          case 200: f.pc=pc+i4(); break;
          case 201: {const jump=i4();s.push(f.pc);f.pc=pc+jump;break;}
          default: throw new Unsupported(`未支持字节码 0x${op.toString(16)}：${m.owner.name}.${m.name} @ ${pc}`);
        }
        if(s.length>Math.max(m.maxStack,1))throw new Error('Java operand stack overflow');
      } catch(e) { this.handle(t,e); refresh=true; }
    }
    return step === budget;
  }
}
