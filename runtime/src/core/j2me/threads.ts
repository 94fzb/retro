import type {NativeMethod} from './vm.js';
import type {VM} from './vm.js';
import {JavaThrow} from './vm.js';
export function installThreads(vm: VM){
  const T='java/lang/Thread',N=(name: string, desc: string, fn: NativeMethod, stat=false)=>vm.native(T,name,desc,fn,stat);
  const str=(v: any)=>typeof vm.nonnull(v)==='string'?v:v.value;
  const interrupted=(t: any)=>{if(t.interrupted){t.interrupted=false;vm.raise('java/lang/InterruptedException');}};
  for(const desc of ['()V','(Ljava/lang/Runnable;)V','(Ljava/lang/String;)V','(Ljava/lang/Runnable;Ljava/lang/String;)V'])N('<init>',desc,(s,args)=>{
    const named=desc.includes('Ljava/lang/String;'),runnable=desc.includes('Ljava/lang/Runnable;')?args[0]:null;
    Object.assign(s,{runnable:runnable||s,name:named?str(args.at(-1)):'Thread-'+s.id,priority:5,started:false});
  });
  N('run','()V',s=>{if(s.runnable&&s.runnable!==s)return(function*(){yield {self:s.runnable,name:'run',desc:'()V'};})();});
  N('start','()V',s=>{if(s.started)vm.raise('java/lang/IllegalThreadStateException');s.started=true;s.thread=vm.spawn(vm.nameOf(s),'run','()V',s);s.thread.javaThread=s;});
  N('currentThread',`()L${T};`,(_,a,t)=>t.javaThread||=(Object.assign(vm.object(T),{thread:t,started:true,priority:5,name:'Thread-'+t.id})),true);
  N('getName','()Ljava/lang/String;',s=>s.name);N('activeCount','()I',()=>vm.threads.length,true);
  N('sleep','(J)V',(_,[ms],t)=>{if(ms<0n)vm.raise('java/lang/IllegalArgumentException');interrupted(t);t.sleeping=true;t.wakeAt=vm.clock+Math.max(1,Number(ms));},true);
  N('join','()V',(s,a,t)=>{interrupted(t);if(vm.threads.includes(s.thread))t.waitJoin=s.thread;});
  N('interrupt','()V',s=>{const t=s.thread;if(!t||!vm.threads.includes(t))return;
    if(t.sleeping||t.waiting||t.waitJoin){t.nativeError=new JavaThrow(vm.object('java/lang/InterruptedException'));t.wakeAt=0;t.sleeping=false;t.waitJoin=null;if(t.waiting)t.waiting.notified=true;t.interrupted=false;}
    else t.interrupted=true;
  });
  const wait=vm.findMethod('java/lang/Object','wait','(J)V').fn;
  for(const desc of ['()V','(J)V','(JI)V'])vm.native('java/lang/Object','wait',desc,(s,[ms=0n,nanos=0],t)=>{
    if(ms<0n||nanos<0||nanos>999999)vm.raise('java/lang/IllegalArgumentException');
    s=vm.monitorTarget(s);if(s.monitor?.owner!==t.id)vm.raise('java/lang/IllegalMonitorStateException');interrupted(t);return wait(s,[ms+(nanos?1n:0n)],t);
  });
}
