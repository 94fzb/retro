// Symbian E32 UID 0x101f7afc uses MSB-first prefix codes and a 4 KiB
// history window. It is distinct from the zlib data in a SIS container.
// Format references: Symbian kernelhwsrv sf_deflate.h and us_decode.cpp.
class Bits {
  private pos=0;
  constructor(private readonly data:Uint8Array) {}
  // Nine bits fit in two bytes even for an unaligned code. Leave the
  // cursor untouched for long codes and the last partial lookahead.
  lookup(prefix:Uint16Array){
    if(this.pos+9>this.data.length*8)return -1;
    const i=this.pos>>>3,word=(this.data[i]<<8)|this.data[i+1];
    const entry=prefix[(word>>>(7-(this.pos&7)))&511];
    if(!entry)return -1;
    this.pos+=entry>>>9;
    return entry&511;
  }
  read(width=1) {
    if(this.pos+width>this.data.length*8)throw Error('E32 压缩数据截断');
    let n=0;
    for(let i=0;i<width;i++){
      const bit=this.pos++;
      n=2*n+((this.data[bit>>>3]>>>(7-(bit&7)))&1);
    }
    return n;
  }
}

// Canonical tables. At each depth codes are consecutive in symbol order.
function tree(widths:Uint8Array){
  const counts=new Uint16Array(28), base=new Uint32Array(28);
  const symbols:number[]=[];
  for(const w of widths) if(w)counts[w]++;
  let depth=0;
  for(let w=1;w<=27;w++){
    base[w]=2*(base[w-1]+counts[w-1]);
    if(base[w]+counts[w]>2**w)throw Error('E32 压缩码表冲突');
    if(counts[w]){
      depth=w;
      for(let i=0;i<widths.length;i++)if(widths[i]===w)symbols.push(i);
    }
  }
  if(symbols.length>1 && base[depth]+counts[depth]!==2**depth)throw Error('E32 压缩码表不完整');
  // Entries store the bit count above the 9-bit symbol (at most 284).
  const prefix=new Uint16Array(512);
  let first=0;
  for(let w=1;w<=Math.min(9,depth);w++){
    const span=1<<(9-w);
    for(let i=0;i<counts[w];i++){
      const start=(base[w]+i)*span;
      prefix.fill((w<<9)|symbols[first++],start,start+span);
    }
  }
  return (bits:Bits)=>{
    const quick=bits.lookup(prefix);
    if(quick>=0)return quick;
    let code=0,offset=0;
    for(let w=1;w<=depth;w++){
      code=code*2+bits.read();
      const at=code-base[w];
      if(at>=0 && at<counts[w])return symbols[offset+at];
      offset+=counts[w];
    }
    throw Error('E32 压缩符号无效');
  };
}

const readMeta=tree(Uint8Array.of(2,3,2,3,4,4,5,6,6,6,7,7,7,7,8,8,8,9,10,11,12,14,15,15,15,15,15,16,16));
function tables(bits:Bits){
  // Codes 0 and 1 extend the run of the front item in bijective base 2.
  // All other codes select a new length by its move-to-front rank.
  const list=Array.from({length:28},(_,i)=>i);
  const widths=new Uint8Array(285+44);
  let used=0,run=0;
  while(used<widths.length){
    const token=readMeta(bits);
    if(token<2){
      const additional=run+1+token;
      if(used+additional>widths.length)throw Error('E32 压缩码表越界');
      widths.fill(list[0],used,used+additional);
      used+=additional;
      run+=additional;
    }else{
      list.unshift(list.splice(token-1,1)[0]);
      widths[used++]=list[0];
      run=0;
    }
  }
  if(!widths[284])throw Error('E32 压缩码表缺少结束符');
  return [tree(widths.subarray(0,285)),tree(widths.subarray(285))];
}

function magnitude(bits:Bits,code:number){
  if(code<8)return code;
  const extra=(code>>>2)-1;
  return ((4+(code&3))<<extra)+bits.read(extra);
}

export function expandE32Payload(bytes:Uint8Array,compressionUid:number,uncompressedSize:number,codeSize:number):Uint8Array {
  if(compressionUid!==0x101f7afc)throw Error('未支持的 E32 压缩类型 0x'+compressionUid.toString(16));
  if(!Number.isSafeInteger(uncompressedSize)||uncompressedSize<codeSize||codeSize<0||uncompressedSize>64*1024*1024)
    throw Error('E32 解压大小无效');
  const bits=new Bits(bytes);
  const [symbol,distance]=tables(bits);
  const output=new Uint8Array(uncompressedSize);
  let pos=0;
  for(;;){
    const code=symbol(bits);
    if(code===284)break;
    if(pos>=output.length)throw Error('E32 解压数据过长');
    if(code<256){
      output[pos++]=code;
      continue;
    }
    const length=3+magnitude(bits,code-256);
    const back=1+magnitude(bits,distance(bits));
    if(back>pos||pos+length>output.length)throw Error('E32 压缩回溯越界');
    for(let i=0;i<length;i++,pos++)output[pos]=output[pos-back];
  }
  if(pos!==output.length)throw Error('E32 解压长度与声明不符');
  return output;
}
