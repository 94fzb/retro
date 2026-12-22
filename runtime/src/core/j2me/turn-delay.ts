import type {VM} from './vm.js';

// Poll only when there is no work ready. A paint completion can release
// serviceRepaints after the calling thread has already had its turn.
export function turnDelay(vm:VM,now:number,exhausted:boolean){
  if(exhausted || vm.events.length)return 0;
  let delay=16;
  for(const t of vm.threads){
    if(t.nativeWait)continue;
    if(t.waitPaint){
      if(t.waitPaint.screen!==vm.screen || t.waitPaint.sequence<=vm.paintCompleted)return 0;
      continue;
    }
    if(t.wakeAt && (t.sleeping || t.frameYield || t.yielded || (t.waiting && !t.waiting.notified))){
      delay=Math.min(delay,t.wakeAt-now);
    }
  }
  // TimerTask deadlines are wall-clock times. A running task owns its timer
  // until completion, including when that task is blocked.
  for(const timer of vm.timers){
    if(timer.running||timer.cancelled)continue;
    for(const task of timer.tasks)if(!task.cancelled)delay=Math.min(delay,task.due-now);
  }
  return Math.max(0,delay);
}
