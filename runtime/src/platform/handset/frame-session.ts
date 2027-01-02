// SPDX-License-Identifier: MIT
/** One outstanding frame or modal editor per worker. During suspension
 * withhold the reply and release the keys already delivered to the device.
 * This also covers a pause triggered synchronously by the paint callback. */
export class FrameSession<Key extends string> {
  private readonly held=new Set<Key>();
  private readonly queue:{key:Key;down:boolean}[]=[];
  private pending?:()=>void;
  private suspend?:()=>void;
  private stopped=false;
  private suspended=false;

  get paused(){return this.suspended;}
  key(key:Key,down:boolean){
    if(this.stopped||this.suspended)return;
    if(this.queue.length>=64){
      if(down)return;
      // Keep releases even if a guest has taken a long time to paint.
      let i=this.queue.length-1;
      while(i>=0&&this.queue[i].key!==key)i--;
      if(i<0){
        // Losing the release of a held key would leave it stuck. Reset
        // the stream to a balanced state after an input flood.
        if(this.held.has(key))this.release();
        return;
      }
      this.queue.splice(i,1);
    }
    this.queue.push({key,down});
  }
  take(){
    const inputs=this.queue.splice(0,32);
    for(const {key,down} of inputs)if(down)this.held.add(key);else this.held.delete(key);
    return inputs;
  }
  release(){
    this.queue.length=0;
    for(const key of this.held)this.queue.push({key,down:false});
  }
  waiting(suspend:()=>void){
    this.suspend=suspend;
    if(this.suspended)suspend();
  }
  reply(send:()=>void){
    if(this.stopped)return;
    if(this.suspended){this.pending=send;return;}
    this.suspend=undefined;
    send();
  }
  pause(){
    if(this.stopped||this.suspended)return;
    this.suspended=true;
    this.release();
    this.suspend?.();
  }
  resume(){
    if(this.stopped||!this.suspended)return;
    this.suspended=false;
    const send=this.pending;
    this.pending=undefined;
    if(send)this.reply(send);
  }
  close(){
    this.stopped=true;
    this.pending=this.suspend=undefined;
    this.queue.length=0;
    this.held.clear();
  }
}
