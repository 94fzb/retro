// SPDX-License-Identifier: MIT
/** Wall time is for calendar APIs. Monotonic time drives elapsed timers.
 * A host or a test can supply both without changing browser globals. */
export interface HandsetClock {
  wallMs():number;
  monotonicMs():number;
}

export const systemClock:HandsetClock={
  wallMs:()=>Date.now(),
  monotonicMs:()=>performance.now(),
};

/** Only the running clock stops during a user prompt or a suspended frame.
 * The calendar still reflects the actual time when the device resumes. */
export class SessionClock implements HandsetClock {
  private offset=0;
  private held?:number;

  constructor(private readonly source:HandsetClock=systemClock){}
  wallMs(){return this.source.wallMs();}
  monotonicMs(){return (this.held??this.source.monotonicMs())-this.offset;}
  pause(){this.held??=this.source.monotonicMs();}
  resume(){
    if(this.held===undefined)return;
    this.offset+=this.source.monotonicMs()-this.held;
    this.held=undefined;
  }
}
