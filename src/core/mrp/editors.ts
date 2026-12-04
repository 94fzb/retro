// SPDX-License-Identifier: MIT
// Original host adapter for the public mr_edit* ABI: UTF-16BE, dialog event 6.
const LIMIT=32767;
function encode(text: string){
  const bytes=new Uint8Array((text.length+1)*2),view=new DataView(bytes.buffer);
  for(let i=0;i<text.length;i++)view.setUint16(i*2,text.charCodeAt(i),false);
  return bytes;
}
export class MrpEditors {
  declare vm: any;
  declare handles: Map<any, any>;
  declare active: null | { id: number; pointer: any; type: number; maxLength: any; title: any; text: any; pending: null | {accepted: boolean; value?: string}; };

  constructor(vm: import("./vm").MrpVM){this.vm=vm;this.handles=new Map();this.active=null;}
  create(title: string,text: string,type: number,maxLength: number){
    const v=this.vm;
    if(!v.host.edit||this.active||this.handles.size>=16||!Number.isInteger(maxLength)||maxLength<1||maxLength>LIMIT||![0,1,2,3].includes(type))return -1;
    if(text.length>maxLength)return -1;
    const pointer=v.allocate((maxLength+1)*2);if(!pointer)return -1;
    const id=++v.nextEditorId;
    const editor={id,pointer,type,maxLength,title,text,pending:null};
    v.cpu.write(pointer,encode(text));this.handles.set(id,editor);this.active=editor;this.publish();return id;
  }
  publish(error?: string|undefined){
    const e=this.active;
    this.vm.host.edit?.(e?{id:e.id,title:e.title,text:e.text,maxLength:e.maxLength,password:e.type===2,multiline:e.type===0,inputMode:e.type===1?'numeric':'text',...(error?{error}:{})}:null);
  }
  release(id: number){
    const e=this.handles.get(id);if(!e)return -1;
    if(this.active===e){this.active=null;this.publish();}
    this.vm.cpu.fill(e.pointer,0,(e.maxLength+1)*2);this.vm.free(e.pointer);this.handles.delete(id);return 0;
  }
  getText(id: number){return this.handles.get(id)?.pointer||0;}
  async complete({id,accepted,value}: {id?: number; accepted?: boolean; value?: string}={}){
    const e=this.active;
    if(this.vm.stopped||!e||e.id!==id||e.pending||typeof accepted!=='boolean')return;
    if(accepted&&(typeof value!=='string'||value.length>e.maxLength||value.includes('\0')||(e.type===1&&!/^\d*$/.test(value)))){this.publish('输入内容不符合要求。');return;}
    e.pending={accepted,value};await this.drain();
  }
  async drain(){
    const v=this.vm,e=this.active;if(v.stopped||v.paused||!e?.pending)return;
    const {accepted,value}=e.pending;
    if(accepted){v.cpu.fill(e.pointer,0,(e.maxLength+1)*2);v.cpu.write(e.pointer,encode(value!));e.text=value;}
    this.active=null;this.publish();
    // Guest code retrieves the buffer and releases its handle in this callback.
    await v.event(6,accepted?0:1,0);
  }
  clear(){for(const id of this.handles.keys())this.release(id);}
}
