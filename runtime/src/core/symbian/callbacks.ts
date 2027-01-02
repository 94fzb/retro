import type {ArmCpu} from '../handset/arm';
import type {ActiveScheduler} from './active';
import type {S60Link} from './linker';
import {pending} from './request-status';

type Kind='CIdle'|'CPeriodic'|'CAsyncCallBack'|'CHeartbeat'|'CEnvironmentChangeNotifier';

// The system supplies the vtables. The TCallBack functions point into the
// application and must run on the active scheduler of the creating thread.
export class Callbacks {
  private readonly objects=new Map<number,Kind>();
  private readonly tables=new Map<Kind,number>();
  constructor(private readonly cpu:ArmCpu, private readonly scheduler:ActiveScheduler,
    private readonly allocate:(size:number,required:boolean)=>number,private readonly free:(p:number)=>void,
    private readonly virtual:S60Link['virtual'],
    private readonly invoke:(address:number,...args:number[])=>Promise<number>){}

  private table(kind:Kind){
    let table=this.tables.get(kind);
    if(!table){
      const count=kind==='CAsyncCallBack'?7:6; // CAsyncOneShot adds virtual Call.
      table=this.allocate(count*4,true);
      for(let i=0;i<count;i++)this.cpu.u32(table+4*i,
        i===2&&kind==='CAsyncCallBack'?this.virtual('euser.dll',2129):this.virtual(kind,i));
      this.tables.set(kind,table);
    }
    return table;
  }

  async call(library:string,n:number):Promise<number|undefined>{
    const {cpu,scheduler}=this;
    const a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2);
    const type=this.objects.get(a);
    if(library==='bafl.dll'){
      // BACNTF.H / BACNTF.CPP. The first Logon reports all changes.
      // No host locale or clock-change subscription in the virtual OS.
      if(n===243){
        const callback=cpu.read(b,8).slice(),ptr=this.allocate(44,true);
        cpu.u32(ptr,this.table('CEnvironmentChangeNotifier'));
        await scheduler.call(1091,ptr,a);
        await scheduler.call(424,ptr);
        cpu.write(ptr+32,callback);
        this.objects.set(ptr,'CEnvironmentChangeNotifier');
        return ptr;
      }
      if(type!=='CEnvironmentChangeNotifier')return;
      if(n===242){
        if(cpu.u32(a+8)&1)return -14;
        cpu.write(a+32,cpu.read(b,8));
        return 0;
      }
      if(n===244){
        await scheduler.call(1090,a);
        if(!cpu.u32(a+40)){
          cpu.u32(a+40,1);
          cpu.u32(a+4,0x1ff);
          scheduler.signals.signal();
        }else cpu.u32(a+4,pending);
        return 0;
      }
      if(n>=245&&n<=247)return this.call(type,Number(n===245));
      return;
    }
    if(library==='euser.dll'){
      switch(n){
        // kernel/eka/euser/cbase/ub_tim.cpp. A CHeartbeat extends CTimer
        // with the lock fraction and a borrowed MBeating interface.
        case 9:case 10:case 13:case 14:{
          const factory=n<=10;
          const object=factory?this.allocate(40,n===10):a;
          if(!object)return 0;
          if(this.objects.has(object))return;
          cpu.range(object,40);
          cpu.u32(object,this.table('CHeartbeat'));
          await scheduler.call(887,object,factory?a:b);
          if(factory){
            await scheduler.call(881,object);
            await scheduler.call(424,object);
          }
          this.objects.set(object,'CHeartbeat');
          return object;
        }
        case 12:{
          if(type!=='CHeartbeat'||!c||b>11)return;
          if(cpu.u32(a+8)&1)throw Error('S60 活动对象状态无效');
          cpu.u32(a+32,b);cpu.u32(a+36,c);
          return scheduler.call(884,a,b);
        }
        case 11:case 15:case 16:case 17:
          if(type!=='CHeartbeat')return;
          return this.call(type,n===11?4:Number(n===15));
        case 344: case 345: case 346: case 347:{ // C1/C2, caller supplies storage.
          if(type)return;
          const supplied=n===344||n===346;
          cpu.range(a,40);
          const callback=supplied?cpu.read(b,8).slice():undefined;
          cpu.u32(a,this.table('CAsyncCallBack'));
          await scheduler.call(1091,a,supplied?c:b);
          // Per-thread scheduler owns the request. Use KCurrentThreadHandle
          // for the inline Thread() accessor on that same thread.
          cpu.u32(a+28,0xffff8001);
          await scheduler.call(424,a);
          if(callback)cpu.write(a+32,callback);
          else cpu.fill(a+32,0,8);
          this.objects.set(a,'CAsyncCallBack');
          return a;
        }
        case 342: // Set takes a TCallBack by reference and retains a copy.
          if(type!=='CAsyncCallBack')return;
          if(cpu.u32(a+8)&1)throw Error('S60 活动请求尚未完成，无法更改回调');
          cpu.write(a+32,cpu.read(b,8));
          return 0;
        case 343: // CallBack coalesces requests, even if completion is already ready.
          if(type!=='CAsyncCallBack')return;
          if(cpu.u32(a+8)&1)return 0;
          return this.invoke(cpu.u32(cpu.u32(a)+6*4),a);
        case 348: case 349: case 350:
          if(type!=='CAsyncCallBack')return;
          return this.call(type,Number(n===348));
        case 678: case 679: case 1378: case 1379:{
          const kind=n<1000?'CIdle':'CPeriodic';
          const object=this.allocate(kind==='CIdle'?36:44,n===679||n===1379);
          if(!object)return 0;
          cpu.u32(object,this.table(kind));
          await scheduler.call(1091,object,a);
          if(kind==='CPeriodic')await scheduler.call(881,object);
          await scheduler.call(424,object);
          this.objects.set(object,kind);
          return object;
        }
        case 681:
          if(type!=='CIdle'||!b)return;
          cpu.u32(a+28,b);cpu.u32(a+32,c);cpu.u32(a+4,0);
          scheduler.signals.signal();
          return scheduler.call(1090,a);
        case 1381: // Start(delay, interval, TCallBack), data spills to SP.
          if(type!=='CPeriodic'||!cpu.reg(3))return;
          if((b|0)<0||(c|0)<0)throw Error('S60 周期定时器间隔无效');
          cpu.u32(a+32,c);cpu.u32(a+36,cpu.reg(3));cpu.u32(a+40,cpu.argument(4));
          return scheduler.call(885,a,b);
        case 685: case 686: case 687: case 1384: case 1385: case 1386:
          if(type!==(n<1000?'CIdle':'CPeriodic'))return;
          return this.call(type,Number(n===685||n===1384));
      }
      return;
    }
    if(library!==type)return;
    const timer=type==='CPeriodic'||type==='CHeartbeat';
    if(n===0||n===1){
      if(type==='CAsyncCallBack')cpu.u32(a,this.table(type));
      if(!timer)await scheduler.call(1088,a);
      if(type==='CAsyncCallBack')cpu.u32(a+28,0);
      await scheduler.call(timer?890:1094,a);
      this.objects.delete(a);
      if(n===1)this.free(a);
      return type==='CAsyncCallBack'&&n===0?a:0;
    }
    if(n===3)return timer?scheduler.call(886,a):0;
    if(n===5)return b; // CActive::RunError
    if(type==='CAsyncCallBack'&&n===6){
      // CAsyncOneShot::Call completes immediately. RunL is deferred until
      // the scheduler chooses this object, so Cancel still suppresses it.
      await scheduler.call(1090,a);
      cpu.u32(a+4,0);
      scheduler.signals.signal();
      return 0;
    }
    if(n!==4)return;
    if(type==='CEnvironmentChangeNotifier'){
      const changes=cpu.u32(a+4),fn=cpu.u32(a+32);
      cpu.u32(a+28,changes);
      await this.call('bafl.dll',244);
      if(changes&&fn)await this.invoke(fn,cpu.u32(a+36));
      if(this.objects.get(a)===type)cpu.u32(a+28,0);
    }else if(type==='CHeartbeat'){
      const observer=cpu.u32(a+36),slot=cpu.u32(a+4)===0?0:1;
      await scheduler.call(884,a,cpu.u32(a+32));
      await this.invoke(cpu.u32(cpu.u32(observer)+slot*4),observer);
    }else if(type==='CPeriodic'){
      // Re-arm before the callback, so it can cancel or destroy its own timer.
      await scheduler.call(885,a,cpu.u32(a+32));
      await this.invoke(cpu.u32(a+36),cpu.u32(a+40));
    }else if(type==='CAsyncCallBack'){
      const fn=cpu.u32(a+32);
      if(fn)await this.invoke(fn,cpu.u32(a+36)); // RunL ignores the return value.
    }else{
      const again=await this.invoke(cpu.u32(a+28),cpu.u32(a+32));
      if(again&&this.objects.has(a)){
        await scheduler.call(1090,a);
        scheduler.signals.signal();
      }
    }
    return 0;
  }
}
