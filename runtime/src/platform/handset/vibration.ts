// SPDX-License-Identifier: MIT
// The session owns only vibrations that the device accepted for this app.
// A late worker request cannot turn on feedback after pause or opt-out.
export class HandsetVibration {
  private enabled=false;
  private paused=false;
  private until=0;
  private next=0;
  private readonly hidden=()=>{if(this.page.hidden)this.cancel();};
  constructor(private readonly page:Pick<Document,'hidden'|'addEventListener'|'removeEventListener'>=document,
      private readonly device:Pick<Navigator,'vibrate'>=navigator,
      private readonly now=()=>performance.now()) {}

  enable(value:boolean) {
    this.enabled=value===true&&typeof this.device.vibrate==='function';
    if(!this.enabled)this.cancel();
    return this.enabled;
  }
  pause(value:boolean) {
    this.paused=value;
    if(value)this.cancel();
  }
  request(ms:number) {
    if(!this.enabled||this.paused||this.page.hidden||!Number.isInteger(ms)||ms<0||ms>2000)return false;
    if(!ms)return this.cancel();
    const now=this.now();
    if(now<this.next)return false;
    try{
      if(!this.device.vibrate(ms))return false;
    }catch{return false;}
    this.until=now+ms;
    this.next=this.until+100;
    this.page.addEventListener('visibilitychange',this.hidden);
    return true;
  }
  cancel(){
    this.page.removeEventListener('visibilitychange',this.hidden);
    const active=this.now()<this.until;
    this.until=0;
    if(!active)return true;
    this.next=this.now()+100;
    try{return this.device.vibrate(0);}catch{return false;}
  }
}
