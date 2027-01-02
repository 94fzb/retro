// Symbian EABI v2, Arm EHABI §9/§10. Read compact or GCCE catch tables.
// Never guess a PC from stack contents.
import {TRAP_BASE,type ArmCpu} from '../handset/arm';
import type {S60Link} from './linker';

type Tables=Pick<S60Link,'modules'|'calls'>;

// GCCE emits the ARM generic personality model followed by GCC's LSDA.
// Decode only the S60 layout: omitted LPStart, absolute RTTI entries and
// ULEB128 call sites. Never run a personality routine or a foreign cleanup.
function gccFrame(cpu:ArmCpu,link:Tables,base:number,top:number,end:number,fn:number,pc:number,
                  cursor:number,word:(at:number)=>number){
  const header=word(cursor);
  const ops=[header>>>16&255,header>>>8&255,header&255];
  cursor+=4;
  for(let n=header>>>24;n>0;n--){
    const value=word(cursor);
    cursor+=4;
    ops.push(value>>>24,value>>>16&255,value>>>8&255,value&255);
  }
  function invalid():never{throw Error('S60 GCC 异常表无效');}
  function byte(limit=end){
    if(cursor<base||cursor>=limit||cursor>=end)invalid();
    return cpu.read(cursor++,1)[0];
  }
  function leb(limit=end,signed=false){
    let value=0;
    for(let shift=0;shift<=28;shift+=7){
      const b=byte(limit);
      value+=(b&127)*2**shift;
      if(!(b&128)){
        if(signed&&b&64)value-=2**(shift+7);
        if(value< -0x80000000||value>0xffffffff)invalid();
        return value;
      }
    }
    return invalid();
  }
  if(byte()!==0xff)invalid();
  const typeFormat=byte();
  if(typeFormat!==0&&typeFormat!==0xff)invalid();
  const types=typeFormat===0?leb()+cursor:0;
  if(types>end||types%4||byte()!==1)invalid();
  const actions=leb()+cursor;
  if(actions>(types||end))invalid();
  for(let i=0;cursor<actions;i++){
    if(i>=4096)invalid();
    const first=fn+leb(actions),limit=first+leb(actions),pad=leb(actions),action=leb(actions);
    if(pc<first||pc>=limit)continue;
    if(!pad)return {ops};
    if(!action||!types)throw Error('S60 未支持 C++ 局部对象异常清理');
    const landing=fn+pad;
    if(landing>=top||(!(landing&1)&&landing%4))throw Error('S60 异常入口越界');
    cursor=actions+action-1;
    for(let j=0;j<64;j++){
      if(cursor<actions||cursor>=types)invalid();
      const selector=leb(types,true),at=cursor,next=leb(types,true);
      if(selector<=0||types-selector*4<actions)invalid();
      const type=word(types-selector*4);
      const imported=link.calls[(type-TRAP_BASE)/4];
      if(!type||imported?.library==='drtaeabi.dll'&&imported.ordinal===206)
        return {ops,landing,selector};
      if(type>=base&&type+8<=end){
        // A local __class_type_info has a vtable pointer then an ABI name.
        const vtable=link.calls[(word(type)-8-TRAP_BASE)/4],name=word(type+4);
        const expected='15XLeaveException\0';
        if(vtable?.library==='drtaeabi.dll'&&vtable.ordinal===123&&name>=base&&name+expected.length<=end&&
            cpu.read(name,expected.length).every((b,i)=>b===expected.charCodeAt(i)))
          return {ops,landing,selector};
      }
      if(!next)return {ops};
      cursor=at+next;
    }
    invalid();
  }
  return {ops};
}

function readFrame(cpu:ArmCpu,link:Tables,lr:number){
  const pc=lr-2;
  for(const {image,entry} of link.modules.values()){
    const base=entry-image.entryPoint,end=base+image.codeSize;
    if(pc<base||pc>=end)continue;
    const descriptor=image.exceptionDescriptor??0;
    if(!(descriptor&1)||descriptor===0xffffffff)return;
    const addr=base+descriptor-1;
    if(addr%4||addr+16>end)throw Error('S60 异常描述符越界');
    const start=cpu.u32(addr),limit=cpu.u32(addr+4);
    const ro=cpu.u32(addr+8),top=cpu.u32(addr+12);
    // GCCE also emits .ARM.extab and .ARM.exidx after the region covered
    // by the descriptor. Tables stay inside the E32 code mapping, but
    // only instructions and landing pads must be below the region limit.
    if(ro!==base+1||top<=base||top>end||start<base||limit>end||start%4||limit<=start||(limit-start)%8||
        (start<top&&limit>top))
      throw Error('S60 异常索引范围无效');
    if(pc>=top)return;
    const word=(at:number)=>{
      if(at%4||at<base||at+4>end)throw Error('S60 异常表读取越界');
      return cpu.u32(at);
    };
    const prel=(at:number)=>at+(word(at)<<1>>1);
    let lo=0,hi=(limit-start)/8;
    while(lo<hi){
      const mid=(lo+hi)>>>1;
      if(prel(start+mid*8)<=pc)lo=mid+1;
      else hi=mid;
    }
    if(!lo)return;
    const record=start+(lo-1)*8,fn=prel(record),data=word(record+4);
    if(fn<base||fn>pc||data===1)return;
    const inline=data>=0x80000000;
    let cursor=inline?record+4:prel(record+4);
    const header=word(cursor);
    cursor+=4;
    if(!inline&&header<0x80000000){
      const personality=prel(cursor-4);
      if(personality<base||personality>=top||personality%4)throw Error('S60 异常处理函数越界');
      return gccFrame(cpu,link,base,top,end,fn,pc,cursor,word);
    }
    const kind=header>>>24;
    if(kind<0x80||kind>0x82||(inline&&kind!==0x80))throw Error('S60 未支持的异常展开格式');
    const ops:number[]=[];
    if(kind===0x80)ops.push(header>>>16&255);
    ops.push(header>>>8&255,header&255);
    for(let n=kind===0x80?0:header>>>16&255;n>0;n--){
      const value=word(cursor);
      cursor+=4;
      ops.push(value>>>24,value>>>16&255,value>>>8&255,value&255);
    }
    if(!inline){
      for(let i=0;i<256;i++){
        const size=word(cursor),large=kind===0x82;
        cursor+=4;
        const length=large?size:size&0xffff,offset=large?word(cursor):size>>>16;
        if(!length)return {ops};
        if(large)cursor+=4;
        const first=fn+(offset&~1),hit=lr>=first&&lr<first+(length&~1);
        if(offset&1)throw Error('S60 未支持的异常声明');
        const landing=prel(cursor);
        cursor+=4;
        if(!(length&1)){
          if(hit)throw Error('S60 未支持 C++ 局部对象异常清理');
          continue;
        }
        const type=word(cursor);
        cursor+=4;
        if(!hit)continue;
        if(type===0xfffffffe)return;
        const rtti=link.calls[(type-TRAP_BASE)/4];
        if(type!==0xffffffff&&!(rtti?.library==='drtaeabi.dll'&&rtti.ordinal===206))continue;
        if(landing<base||landing>=top||(!(landing&1)&&landing%4))
          throw Error('S60 异常入口越界');
        return {ops,landing};
      }
      throw Error('S60 异常描述符过多');
    }
    return {ops};
  }
}

export function findLeaveHandler(cpu:ArmCpu,link:Tables,stackStart:number,stackTop:number){
  const registers=Uint32Array.from({length:16},(_,i)=>cpu.reg(i));
  const check=(sp:number)=>{
    if(sp%4||sp<stackStart||sp>stackTop)throw Error('S60 异常展开超出线程栈');
    return sp;
  };
  registers[15]=registers[14];
  for(let frame=0;frame<128;frame++){
    // The return address can be exactly at the next protected range.
    const lr=registers[15],sp=check(registers[13]);
    const info=readFrame(cpu,link,lr);
    if(!info)return;
    if(info.landing){
      if('selector' in info&&info.selector!==undefined)registers[1]=info.selector;
      return {registers,landing:info.landing};
    }
    let vsp=sp,restoredPC=false;
    const pop=(mask:number)=>{
      for(let i=0;i<16;i++)if(mask&(1<<i)){
        check(vsp+4);
        registers[i]=cpu.u32(vsp);
        vsp+=4;
      }
      if(mask&0x2000)vsp=check(registers[13]);
      if(mask&0x8000)restoredPC=true;
    };
    const {ops}=info;
    for(let i=0;i<ops.length;i++){
      const op=ops[i];
      if(op===0xb0)break;
      if(op<=0x7f)vsp=check(vsp+(op&64?-4:4)*((op&63)+1));
      else if(op<=0x8f&&i+1<ops.length){
        const mask=((op&15)<<8|ops[++i])<<4;
        if(!mask)return;
        pop(mask);
      }else if(op>=0x90&&op<=0x9e&&op!==0x9d)vsp=check(registers[op&15]);
      else if(op>=0xa0&&op<=0xaf)pop(((2<<(op&7))-1)<<4|(op&8?0x4000:0));
      else if(op===0xb1&&ops[i+1]>0&&ops[i+1]<16)pop(ops[++i]);
      else if(op===0xb2){
        let count=0,shift=0;
        do{
          if(++i>=ops.length||shift>28)throw Error('S60 异常栈增量无效');
          count+=(ops[i]&127)*2**shift;
          shift+=7;
        }while(ops[i]&128);
        vsp=check(vsp+0x204+4*count);
      }else throw Error('S60 未支持的异常栈操作 '+op);
    }
    registers[13]=vsp;
    if(!restoredPC)registers[15]=registers[14];
    if(vsp<sp||(registers[15]===lr&&vsp===sp))return;
  }
  throw Error('S60 异常展开层数超过限制');
}
