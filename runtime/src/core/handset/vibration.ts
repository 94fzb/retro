// SPDX-License-Identifier: MIT
import {systemClock} from './clock';

type Pulse={requestId:number;ms:number;expires:number};

/** Worker side of a motor request. Only the browser can confirm delivery.
 * A host that goes away must not block a native call indefinitely. */
export function createVibrationBridge(send:(type:'vibrate',pulse:Pulse)=>void){
  const pending=new Map<number,(accepted:boolean)=>void>();
  let serial=0;
  return {
    vibrate(ms:number){
      const requestId=++serial;
      return new Promise<boolean>(resolve=>{
        function finish(accepted:boolean){
          clearTimeout(timer);
          pending.delete(requestId);
          resolve(accepted);
        }
        const timer=setTimeout(()=>finish(false),1000);
        pending.set(requestId,finish);
        try{send('vibrate',{requestId,ms,expires:systemClock.wallMs()+1000});}
        catch{finish(false);}
      });
    },
    acknowledge({requestId,accepted}:{requestId:number;accepted:boolean}){
      pending.get(requestId)?.(accepted===true);
    },
    cancel(){
      for(const finish of pending.values())finish(false);
    },
  };
}
