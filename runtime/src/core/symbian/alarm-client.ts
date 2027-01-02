import {pending,setRequestStatus} from './request-status';
import type {ArmCpu} from '../handset/arm';

// AlarmClientU.DEF and ASCliSession.cpp. No host alarms. A change request
// on an empty, read-only alarm queue stays pending until cancel or close.
export class AlarmClient {
  private readonly sessions=new Map<number,number>();
  constructor(private readonly cpu:ArmCpu,private readonly next:()=>number){}
  private cancel(handle:number){
    const status=this.sessions.get(handle);
    if(status){
      setRequestStatus(this.cpu,status,-3);
      this.sessions.set(handle,0);
    }
  }
  close(handle:number){
    this.cancel(handle);
    return this.sessions.delete(handle);
  }
  call(n:number){
    const {cpu}=this,a=cpu.reg(0);
    if(n===6||n===7){cpu.u32(a,0);return a;}
    const handle=cpu.u32(a);
    if(n===5){
      if(this.sessions.has(handle))return -14;
      if(this.sessions.size>=32)return -4;
      const id=this.next();
      cpu.u32(a,id);this.sessions.set(id,0);return 0;
    }
    if(n===28){this.cancel(handle);return 0;}
    if(n!==1)return;
    const status=cpu.reg(1);
    cpu.range(status,8);cpu.range(cpu.reg(2),4);
    if(!this.sessions.has(handle)){
      setRequestStatus(cpu,status,-8);
      return 0;
    }
    if(this.sessions.get(handle))throw Error('S60 闹钟通知请求重复');
    setRequestStatus(cpu,status,pending);
    this.sessions.set(handle,status);
    return 0;
  }
}
