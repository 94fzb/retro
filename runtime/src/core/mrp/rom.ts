// SPDX-License-Identifier: MIT
import {MAX_EXPANDED_BYTES,MAX_MRP_BYTES, readMrp, readMrpRamResources} from './package.js';
import type {ArmCpu} from './cpu.js';

// The SDK describes ROM registrations as fixed blocks. Publish the pointer
// only after parsing succeeds. Access through the SDK rechecks the original
// block so a changed guest buffer cannot stand in for a validated package.
type Slot={address:number;bytes:Uint8Array<ArrayBuffer>;files:Map<string,Uint8Array<ArrayBuffer>>};
export class MrpRom {
  private readonly registered=new Map<number,Slot>();
  private size=0;
  private expanded=0;
  constructor(private readonly cpu:ArmCpu,private readonly table:number,private readonly empty:number){}

  private async parse(bytes:Uint8Array<ArrayBuffer>){
    const maxExpandedBytes=MAX_EXPANDED_BYTES-this.expanded;
    if(new DataView(bytes.buffer,bytes.byteOffset,bytes.length).getUint32(4,true)===4)
      return (await readMrpRamResources(bytes,maxExpandedBytes)).files;
    const pkg=await readMrp(bytes,{maxExpandedBytes});
    if(pkg.duplicates.size)throw new Error('MRP 固化包存在重复资源');
    return pkg.files;
  }

  async register(address:number,length:number,index:number) {
    if(!Number.isInteger(index)||index<0||index>=20||this.registered.has(index)||
        !address||length<12||length>MAX_MRP_BYTES-this.size)return -1;
    const cell=this.table+4*index;
    if(this.cpu.u32(cell)!==this.empty+index*256)return -1;
    const bytes=this.cpu.read(address,length).slice();
    let files:Slot['files'];
    try{files=await this.parse(bytes);}catch{return -1;}
    let expanded=0;
    for(const data of files.values())expanded+=data.length;
    if(expanded>MAX_EXPANDED_BYTES-this.expanded)return -1;
    this.registered.set(index,{address,bytes,files});
    this.expanded+=expanded;
    this.size+=length;
    this.cpu.u32(cell,address);
    return 0;
  }

  files(name:string){return this.slot(name)?.files;}
  bytes(name:string){return this.slot(name)?.bytes;}
  private slot(name:string) {
    if(!/^\*[A-T]$/.test(name))return;
    const index=name.charCodeAt(1)-65;
    const slot=this.registered.get(index);
    if(!slot||this.cpu.u32(this.table+index*4)!==slot.address)return;
    const live=this.cpu.read(slot.address,slot.bytes.length);
    for(let i=0;i<live.length;i++)if(live[i]!==slot.bytes[i])return;
    return slot;
  }
}
