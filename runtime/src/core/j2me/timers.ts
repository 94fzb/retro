import type {NativeMethod} from './vm.js';
import type {VM} from './vm.js';
export function installTimers(vm: VM) {
  const T='java/util/Timer',K='java/util/TimerTask';vm.nativeClass(T);vm.nativeClass(K,'java/lang/Object',['java/lang/Runnable']);
  const N=(c: string, n: string, d: string, f: NativeMethod)=>vm.native(c,n,d,f);vm.timers=new Set();
  N(T,'<init>','()V',s=>{s.tasks=new Set();s.cancelled=false;vm.timers.add(s);});
  N(K,'<init>','()V',s=>{s.scheduled=false;s.cancelled=false;});
  N(K,'cancel','()Z',s=>{const active=s.scheduled&&!s.cancelled&&!s.finished;s.cancelled=true;return active?1:0;});
  N(K,'scheduledExecutionTime','()J',s=>BigInt(Math.trunc(s.lastTime||0)));
  const cancel=(s:any)=>{s.cancelled=true;for(const task of s.tasks)task.cancelled=true;s.tasks.clear();vm.timers.delete(s);};
  N(T,'cancel','()V',cancel);
  for(const name of ['schedule','scheduleAtFixedRate'])for(const date of [false,true])for(const repeat of [false,true]){
    if(name==='scheduleAtFixedRate'&&!repeat)continue;
    const desc=`(L${K};${date?'Ljava/util/Date;':'J'}${repeat?'J':''})V`;
    N(T,name,desc,(s,[task,value,period=0n])=>{
    const due=date?vm.nonnull(value).time:vm.clock+Number(value);
    vm.nonnull(task);if(due<0||(!date&&value<0n)||(repeat&&period<=0n))vm.raise('java/lang/IllegalArgumentException');
    if(s.cancelled||task.scheduled||task.cancelled)vm.raise('java/lang/IllegalStateException');
    if(s.tasks.size>=256)throw new Error('Timer task limit exceeded');
    task.scheduled=true;task.due=due;task.period=Number(period);task.fixedRate=name==='scheduleAtFixedRate';s.tasks.add(task);
  });}
  vm.pollTimers=()=>{for(const timer of vm.timers){
    for(const task of timer.tasks)if(task.cancelled)timer.tasks.delete(task);
    if(timer.running)continue;
    const task=[...timer.tasks].filter(task=>vm.clock>=task.due).sort((a,b)=>a.due-b.due)[0];if(!task)continue;
    timer.running=true;task.running=true;task.lastTime=task.fixedRate?task.due:vm.clock;
    const thread=vm.spawn(vm.nameOf(task),'run','()V',task,[],()=>{
      timer.running=false;task.running=false;
      if(task.period&&!task.cancelled&&!timer.cancelled)task.due=task.lastTime+task.period;
      else{task.finished=true;timer.tasks.delete(task);}
    });
    // An uncaught task exception terminates this Timer's single execution thread.
    thread.onUncaught=error=>{
      timer.running=false;task.running=false;task.finished=true;
      cancel(timer);
      vm.host.log?.(`定时器异常终止：${error.object.className}: ${error.object.message||''}\n${(error.trace||[]).join('\n')}`);
    };
  }};
}
