import {RAM_BASE,TRAP_BASE,type ArmCpu} from '../handset/arm';
import type {S60Link} from './linker';

// Count actual traversals including repeated virtual bases. Large E32
// classes can have more than 90 direct interfaces on one object.
const maxPaths=512;

// Arm C++ ABI / Itanium ABI §2.9.7. Only accept local polymorphic class
// hierarchies with public edges and a unique destination subobject. An
// invalid or unsupported layout is not evidence of a successful cast.
export function dynamicCast(cpu:ArmCpu,link:Pick<S60Link,'calls'|'modules'>,
                            source:number,from:number,to:number,charge?:(paths:number)=>void){
  if(!source)return 0;
  const object=(p:number)=>!(p&3)&&p>=RAM_BASE&&p+4<=RAM_BASE+cpu.size;
  if(!object(source))return;
  const table=cpu.u32(source);
  for(const {entry,image} of link.modules.values()){
    const base=entry-image.entryPoint,end=base+image.codeSize;
    const mapped=(p:number,size:number)=>!(p&3)&&p>=base&&p+size<=end;
    if(!mapped(table-8,12))continue;
    const root=source+(cpu.u32(table-8)|0),dynamic=cpu.u32(table-4);
    if(!object(root)||root>source)return;
    // E32 relocates the type_info vptr to the imported vtable + 8.
    const kinds=new Map<number,number>();
    function kind(type:number){
      const cached=kinds.get(type);
      if(cached!==undefined)return cached;
      // EUSERU.DEF #2132 is _ZTI5CBase. The linker represents this
      // imported type_info by its trap address, not an in-image object
      // with an imported vptr. CBase has no bases of its own.
      if(type>=TRAP_BASE){
        const symbol=link.calls[(type-TRAP_BASE)/4];
        return symbol?.library==='euser.dll'&&symbol.ordinal===2132?123:undefined;
      }
      if(!mapped(type,8))return;
      const call=link.calls[(cpu.u32(type)-8-TRAP_BASE)/4];
      const name=cpu.u32(type+4);
      if(call?.library!=='drtaeabi.dll'||name<base||name>=end||
          cpu.read(name,Math.min(512,end-name)).indexOf(0)<=0)return;
      if(call.ordinal===123||call.ordinal===127||call.ordinal===128){
        kinds.set(type,call.ordinal);return call.ordinal;
      }
    }
    if(!kind(from)||!kind(to))return;
    let found=false,result=0;
    const pending=[{ptr:root,type:dynamic}];
    for(let i=0;i<pending.length;i++){
      const {type,ptr}=pending[i];
      if(!object(ptr)||ptr<root)return;
      const vptr=cpu.u32(ptr),layout=kind(type);
      if(!layout||!mapped(vptr-8,12)||cpu.u32(vptr-4)!==dynamic||
          ptr+(cpu.u32(vptr-8)|0)!==root)return;
      if(type===from&&ptr===source)found=true;
      if(type===to){
        if(result&&ptr!==result)return; // Ambiguous or source-dependent.
        result=ptr;
      }
      if(layout===123)continue; // __class_type_info: leaf in the base graph.
      if(layout===127){ // __si_class_type_info: sole public base at +0.
        if(!mapped(type,12)||pending.length>=maxPaths)return;
        pending.push({ptr,type:cpu.u32(type+8)});
        continue;
      }
      // __vmi_class_type_info: signed 24-bit offset and one flags byte.
      // For a virtual base the offset indexes this subobject's vtable.
      if(!mapped(type,16)||cpu.u32(type+8)&~3)return;
      const count=cpu.u32(type+12);
      if(!count||pending.length+count>maxPaths||!mapped(type+16,count*8))return;
      for(let j=0;j<count;j++){
        const row=type+16+8*j,flags=cpu.u32(row+4);
        if((flags&0xfe)!==2)return; // Require a public, known edge.
        let delta=flags>>8;
        if(flags&1){
          if(delta> -12||!mapped(vptr+delta,4))return;
          delta=cpu.u32(vptr+delta)|0;
        }else if(delta<0)return;
        pending.push({ptr:ptr+delta,type:cpu.u32(row)});
      }
    }
    charge?.(pending.length);
    if(found)return result; // A valid hierarchy without the target returns null.
    return;
  }
}
