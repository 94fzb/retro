// Symbian OS 9 non-dictionary RSC. Layout: SymbianSource ossrv,
// lowlevellibsandfws/apputils/src/BaRscImpl.cpp. Compressed Unicode runs
// use the Standard Compression Scheme for Unicode (Unicode TR #6).
const fixed=[0,0x80,0x100,0x300,0x2000,0x2080,0x2100,0x3000];
const special=[0xc0,0x250,0x370,0x530,0x3040,0x30a0,0xff60];

export class ScsuError extends Error {}

function windowBase(index:number){
  if(index>=1 && index<0x68)return 128*index;
  if(index>=0x68 && index<0xa8)return 0xac00+128*index;
  if(index>=0xf9)return special[index-0xf9];
  throw new ScsuError('RSC Unicode 窗口编号无效');
}

// RSC supplies a byte count, ESTOR supplies a UTF-16 unit count. In both
// cases the caller marks the end of a complete run by returning undefined.
export function decodeScsu(next:()=>number|undefined,putUnit:(value:number)=>void){
  const windows=[0x80,0xc0,0x400,0x600,0x900,0x3040,0x30a0,0xff00];
  let active=0, unicode=false;
  function emit(value:number){
    if(value>0xffff){
      value-=0x10000;
      putUnit(0xd800+(value>>>10));
      value=0xdc00+(value&1023);
    }
    putUnit(value);
  }
  function byte(){
    const b=next();
    if(b===undefined)throw new ScsuError('RSC Unicode 指令不完整');
    return b;
  }
  for(let b=next();b!==undefined;b=next()){
    if(unicode){
      if(b<0xe0 || b>=0xf3){emit(b*256+byte());continue;}
      if(b===0xf0){emit(byte()*256+byte());continue;}
      if(b===0xf2)throw new ScsuError('RSC Unicode 保留指令');
      unicode=false;
      if(b<0xf0){
        active=b&7;
        if(b>=0xe8)windows[active]=windowBase(byte());
        continue;
      }
    }else{
      if(b>=0x80){emit(windows[active]+b-0x80);continue;}
      if(b>=0x20 || b===0 || b===9 || b===10 || b===13){emit(b);continue;}
      if(b<=8){
        const value=byte();
        emit(value<128?fixed[b-1]+value:windows[b-1]+value-128);
        continue;
      }
      if(b===0x0c)throw new ScsuError('RSC Unicode 保留指令');
      if(b===0x0e){emit(byte()*256+byte());continue;}
      if(b===0x0f){unicode=true;continue;}
      if(b>=0x10){
        active=b&7;
        if(b>=0x18)windows[active]=windowBase(byte());
        continue;
      }
    }
    // SDX / UDX: an extended window spans 128 supplementary code points.
    const hi=byte();
    active=hi>>>5;
    windows[active]=0x10000+128*((hi&31)*256+byte());
  }
}

function expand(data:Uint8Array,maximum:number){
  if(!maximum || !data.length)throw Error('RSC Unicode 资源长度无效');
  const output=new Uint8Array(maximum);
  let pos=0, used=0, unicode=true;
  function put(b:number){
    if(used>=maximum)throw Error('RSC 解压结果超过声明大小');
    output[used++]=b;
  }
  function emit(value:number){put(value);put(value>>>8);}
  while(pos<data.length){
    let size=data[pos++];
    if(size&0x80){
      if(pos>=data.length)throw Error('RSC 数据段长度不完整');
      size=(size&0x7f)*256+data[pos++];
    }
    if(pos+size>data.length)throw Error('RSC 数据段越界');
    if(unicode && size){
      if(used&1)put(0xab); // align the next UTF-16 field in the record
      let offset=pos;
      decodeScsu(()=>offset<pos+size?data[offset++]:undefined,emit);
    }else{
      if(used+size>maximum)throw Error('RSC 解压结果超过声明大小');
      output.set(data.subarray(pos,pos+size),used);
      used+=size;
    }
    pos+=size;
    unicode=!unicode;
  }
  return output.slice(0,used);
}

/** Accept local IDs (1..4095), or a qualified ID matching RSS_SIGNATURE. */
export function readResource(bytes:Uint8Array,id:number):Uint8Array{
  if(bytes.length<24 || bytes.length>0xffff+2*4096)throw Error('RSC 文件长度无效');
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
  const u16=(pos:number)=>view.getUint16(pos,true);
  const uid=view.getUint32(0,true);
  if(uid!==0x101f4a6b)throw Error(uid===0x101f5010?'尚不支持字典压缩的 RSC':'不支持的 RSC 类型 0x'+uid.toString(16));
  // The last word is the absolute index offset and the end of the last item.
  const index=u16(bytes.length-2), count=(bytes.length-index)/2-1;
  if(!Number.isInteger(count) || count<1 || count>4095 || index<19+Math.ceil(count/8))
    throw Error('RSC 索引长度无效');
  let previous=19+Math.ceil(count/8);
  for(let i=0;i<=count;i++){
    const offset=u16(index+2*i);
    if(offset<previous || offset>index)throw Error('RSC 资源偏移越界');
    previous=offset;
  }
  const local=id&0xfff;
  if(!Number.isInteger(id) || id< -0x80000000 || id>0xffffffff || !local || local>count)
    throw Error('RSC 资源编号无效');
  function record(i:number){
    const entry=index+i*2;
    const data=bytes.subarray(u16(entry),u16(entry+2));
    const compressed=bytes[19+(i>>3)]&(1<<(i&7));
    return compressed?expand(data,u16(17)):new Uint8Array(data);
  }
  if(id>>>12){
    const first=record(0);
    const link=((id&0xfffff000)|1)>>>0;
    if(first.length!==8 || new DataView(first.buffer,first.byteOffset,8).getUint32(4,true)!==link)
      throw Error('RSC 资源编号与文件签名不符');
    if(local===1)return first;
  }
  return record(local-1);
}

/** CCoeEnv::ReadResourceAsDes16L consumes the whole UTF-16LE record.
 * Structured records containing lengths and multiple fields use readResource. */
export function readResourceText(bytes:Uint8Array,id:number):string{
  const data=readResource(bytes,id);
  if(data.length%2)throw Error('RSC UTF-16 文本字节数必须为偶数');
  try{return new TextDecoder('utf-16le',{fatal:true,ignoreBOM:true}).decode(data);}
  catch{throw Error('RSC UTF-16 文本编码无效');}
}
