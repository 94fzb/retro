import type {ArmCpu} from '../handset/arm';
import {crc32} from '../handset/crc32';
import type {Descriptors} from './descriptors';

// SymbianSource oss.FCL.sf.os.ossrv, compressionlibs/ziplib/eabi/ezlib2u.def.
// EZLib's z_stream uses 14 32-bit words. Support a single zlib or raw
// DEFLATE member between initialization or reset and the stream end.
const STREAM_ERROR=-2, DATA_ERROR=-3, BUF_ERROR=-5, VERSION_ERROR=-6, STREAM_END=1;
interface Member {
  format:CompressionFormat;
  input:Uint8Array<ArrayBuffer>[];
  pending:Uint8Array[];
  trailer:number;
  totalIn:number;
  totalOut:number;
  done:boolean;
  failed:boolean;
  busy:boolean;
}

// The Web API exposes neither a synchronous flush boundary nor the native
// end marker until close. Feed a finite prefix on each input update. Only
// recognized short-input errors permit another prefix; corruption never does.
function shortInput(error:unknown) {
  return error instanceof Error && (
    ('code' in error && error.code==='Z_BUF_ERROR') ||
    (error instanceof TypeError && error.message==='Compressed input was truncated.')
  );
}

function source(input:Member['input']) {
  let i=0, offset=0;
  return new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      const block=input[i];
      if(!block){controller.close();return;}
      // Bound how much a single native transform can expand before the
      // consumer gets a chance to check its output budget.
      const end=Math.min(offset+4096,block.length);
      controller.enqueue(block.subarray(offset,end));
      offset=end;
      if(end===block.length){i++;offset=0;}
    }
  });
}

// RFC 1951 canonical code lengths. Only the boundary scanner needs the
// symbols. DecompressionStream still validates and expands the member.
function alphabet(widths:Uint8Array){
  const counts=new Uint16Array(16),offsets=new Uint16Array(16),symbols=new Uint16Array(widths.length);
  for(const w of widths)if(w)counts[w]++;
  for(let w=1;w<16;w++)offsets[w]=offsets[w-1]+counts[w-1];
  widths.forEach((w,i)=>{if(w)symbols[offsets[w]++]=i;});
  return {counts,symbols};
}
const fixedLiteral=alphabet(new Uint8Array(288).fill(8).fill(9,144,256).fill(7,256,280));
const fixedDistance=alphabet(new Uint8Array(32).fill(5));
const codeOrder=[16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];

// Both inflate and uncompress accept bytes from the next archive record.
// The Web API may reject them and has no total_in counter. Walk through
// the final block and include Adler-32 only for zlib-wrapped data.
function firstMember(bytes:Uint8Array,chargeTable:()=>void,raw=false){
  if(!raw&&(bytes.length<8||(bytes[0]&15)!==8||bytes[0]>0x78||(bytes[1]&32)||
     ((bytes[0]<<8)+bytes[1])%31))return 0;
  const trailer=raw?0:4,limit=(bytes.length-trailer)*8,invalid={};
  let bit=raw?0:16;
  const read=(width:number)=>{
    const at=bit>>>3,shift=bit&7;
    bit+=width;
    if(bit>limit)throw invalid;
    return ((bytes[at]|bytes[at+1]<<8|bytes[at+2]<<16)>>>shift)&((1<<width)-1);
  };
  const symbol=({counts,symbols}:ReturnType<typeof alphabet>)=>{
    // Huffman codes are sent most significant bit first within the
    // otherwise little-endian bit stream.
    let code=0,offset=0;
    for(let w=1;w<=15;w++){
      if(bit>=limit)throw invalid;
      code=code*2+((bytes[bit>>>3]>>>(bit&7))&1);
      bit++;
      if(code<counts[w])return symbols[offset+code];
      code-=counts[w];
      offset+=counts[w];
    }
    throw invalid;
  };
  try{
    let last=0;
    do{
      last=read(1);
      const kind=read(2);
      if(kind===3)return 0;
      if(kind===0){
        bit=(bit+7)&~7;
        const length=read(16);
        if((length^read(16))!==65535)return 0;
        bit+=length*8;
        if(bit>limit)return 0;
        continue;
      }
      let literal=fixedLiteral,distance=fixedDistance;
      if(kind===2){
        chargeTable();
        const literals=257+read(5),distances=1+read(5),codes=4+read(4);
        if(literals>286)return 0;
        const widths=new Uint8Array(19);
        for(let i=0;i<codes;i++)widths[codeOrder[i]]=read(3);
        const lengths=alphabet(widths),all=new Uint8Array(literals+distances);
        for(let i=0;i<all.length;){
          const n=symbol(lengths);
          if(n<16){all[i++]=n;continue;}
          if(n===16&&!i)return 0;
          const count=n===16?3+read(2):n===17?3+read(3):11+read(7);
          if(i+count>all.length)return 0;
          if(n===16)all.fill(all[i-1],i,i+count);
          i+=count;
        }
        if(!all[256])return 0;
        literal=alphabet(all.subarray(0,literals));
        distance=alphabet(all.subarray(literals));
      }
      for(;;){
        const n=symbol(literal);
        if(n<256)continue;
        if(n===256)break;
        if(n>285)return 0;
        // Skip length and distance extra bits. The decoder checks the
        // actual distance against its history and bounds the output.
        if(n>=265&&n<285)bit+=(n-261)>>>2;
        const d=symbol(distance);
        if(d>=30)return 0;
        if(d>=4)bit+=(d>>>1)-1;
      }
    }while(!last);
    return Math.ceil(bit/8)+trailer;
  }catch(error){
    if(error!==invalid)throw error;
    return 0;
  }
}

export class Ezlib {
  private readonly streams=new Map<number,Member>();
  // Bound new bytes across all members, repeated decompression work, and
  // the number of passes (including adversarial one-byte input fragments).
  private budget=32*1024*1024;
  private work=128*1024*1024;
  private passes=1024;
  constructor(private readonly cpu:ArmCpu){}

  private reset(s:number,format:CompressionFormat){
    // inflateReset leaves the caller's next_in/out and avail_in/out intact.
    const {cpu}=this;
    cpu.u32(s+8,0);cpu.u32(s+20,0);cpu.u32(s+24,0);
    cpu.u32(s+28,s); // opaque non-null stream identifier
    cpu.u32(s+48,1); // initial adler
    this.streams.set(s,{format,input:[],pending:[],trailer:0,totalIn:0,totalOut:0,
      done:false,failed:false,busy:false});
    return 0;
  }

  private async decode(member:Member,finish:boolean,charged=0) {
    const reader=source(member.input).pipeThrough(new DecompressionStream(member.format)).getReader();
    let decoded=0;
    try {
      for(;;){
        const chunk=await reader.read();
        if(chunk.done){member.done=true;break;}
        const bytes=chunk.value;
        this.work-=bytes.length;
        const skip=Math.max(0,member.totalOut-decoded);
        decoded+=bytes.length;
        const fresh=Math.max(0,bytes.length-skip);
        this.budget-=Math.max(0,fresh-charged);
        charged=Math.max(0,charged-fresh);
        if(this.work<0 || this.budget<0)throw Error('EZLib 解压超过预算');
        // Keep only the new bytes, not the native decoder's backing slab.
        if(skip<bytes.length)member.pending.push(bytes.slice(skip));
      }
    } catch(error) {
      if(this.work<0 || this.budget<0)throw error;
      if(finish || !shortInput(error))return false;
    } finally {
      if(!member.done)await reader.cancel().catch(()=>{});
      reader.releaseLock();
    }
    if(decoded<member.totalOut)return false;
    member.pending.reverse();
    return true;
  }

  private boundary(bytes:Uint8Array,raw=false){
    this.work-=bytes.length;
    if(this.work<0)throw Error('EZLib 输入超过预算');
    return firstMember(bytes,()=>{
      // A short dynamic header can describe up to 318 code lengths.
      this.work-=320;
      if(this.work<0)throw Error('EZLib 码表超过预算');
    },raw);
  }

  // Inspect the complete prefix only at stream end or on a hard error,
  // never rescan every fragment of an unfinished stream. Older decoders
  // ignore trailing bytes. Strict ones need a retry with the exact extent.
  private async inflatePrefix(member:Member,length:number,finish:boolean){
    const ok=await this.decode(member,finish);
    if(ok&&!member.done)return length;
    const size=member.totalIn+length;
    let data=member.input[0];
    if(member.input.length>1){
      data=new Uint8Array(size);
      let pos=0;
      for(const block of member.input){data.set(block,pos);pos+=block.length;}
    }
    const end=this.boundary(data,member.format==='deflate-raw');
    if(end<=member.totalIn||end>size)return 0;
    if(!ok){
      // Do not expose partial data or accept invalid checksums. The
      // original failed pass and the retry both consume the work budget.
      if(end===size)return 0;
      if(--this.passes<0||(this.work-=end)<0)throw Error('EZLib 输入超过预算');
      // Bytes already decoded by the failed pass count once against the
      // output limit, even though computing them twice costs extra work.
      const charged=member.pending.reduce((sum,chunk)=>sum+chunk.length,0);
      member.pending.length=0;
      member.input=[data.subarray(0,end)];
      if(!await this.decode(member,true,charged))return 0;
    }
    member.input.length=0;
    return end-member.totalIn;
  }

  // CEZDecompressor::DecompressL uses one zlib member. Charge the same
  // process-wide limits as streaming inflate, including failed attempts.
  private async unpack(ptr:number,length:number,allowTrailing=false){
    if(length>this.budget||length>this.work||--this.passes<0)throw Error('EZLib 输入超过预算');
    this.budget-=length;
    this.work-=length;
    if(!length)return;
    const input=this.cpu.read(ptr,length);
    if(allowTrailing){
      length=this.boundary(input);
      if(!length)return;
    }
    const member:Member={format:'deflate',input:[input.slice(0,length)],pending:[],trailer:0,
      totalIn:0,totalOut:0,done:false,failed:false,busy:false};
    if(await this.decode(member,true))return member.pending.reverse();
  }
  async decompress(des:Descriptors){
    const {cpu}=this,out=cpu.reg(0),{ptr,length}=des.source(cpu.reg(1),1);
    const blocks=await this.unpack(ptr,length);
    if(!blocks)return -11502;
    return des.writeBytes(out,blocks)?0:-11503;
  }

  async call(ordinal:number){
    const {cpu}=this;
    const s=cpu.reg(0);
    if(ordinal===69){ // zlib uncompress(dst, &capacity, src, length)
      const count=cpu.reg(1),capacity=cpu.u32(count);
      const blocks=await this.unpack(cpu.reg(2),cpu.reg(3),true);
      if(!blocks)return DATA_ERROR;
      const size=blocks.reduce((total,b)=>total+b.length,0);
      if(size>capacity)return BUF_ERROR;
      if(size)cpu.range(s,size);
      let p=s;
      for(const block of blocks){cpu.write(p,block);p+=block.length;}
      cpu.u32(count,size);
      return 0;
    }
    if(ordinal===51){ // crc32(previous, buffer, length)
      const p=cpu.reg(1),length=cpu.reg(2);
      if(!p)return 0;
      if(length>this.work)throw Error('EZLib CRC32 超过预算');
      this.work-=length;
      return crc32(cpu.read(p,length),s);
    }
    if(ordinal===63 || ordinal===64){
      // inflateInit_ omits windowBits and shifts version and size to r1/r2.
      const bits=ordinal===63?cpu.reg(1)|0:15;
      const version=cpu.reg(ordinal===63?2:1),size=cpu.reg(ordinal===63?3:2);
      if(size!==56||!version||cpu.read(version,1)[0]!==49)return VERSION_ERROR;
      if(!s || this.streams.size>=64 || this.streams.has(s))return STREAM_ERROR;
      if(bits!==15 && bits!==-15)return;
      cpu.range(s,56);
      return this.reset(s,bits===15?'deflate':'deflate-raw');
    }
    if(ordinal!==61 && ordinal!==62 && ordinal!==65)return;
    const member=this.streams.get(s);
    if(!member || member.busy || cpu.u32(s+28)!==s)return STREAM_ERROR;
    if(ordinal===65)return this.reset(s,member.format);
    if(ordinal===62){
      this.streams.delete(s);cpu.u32(s+28,0);
      return 0;
    }
    if(member.failed)return DATA_ERROR;
    const flush=cpu.reg(1);
    // For inflate the partial, sync and full flush requests all drain
    // available output. Only Z_FINISH requires a complete input stream.
    if(flush>4)return;
    if(member.done && !member.pending.length)return STREAM_END;
    const input=cpu.u32(s),length=cpu.u32(s+4),output=cpu.u32(s+12),space=cpu.u32(s+16);
    if(!space)return BUF_ERROR;
    cpu.range(output,space);
    let consumed=0;
    if(member.trailer){
      if(length<member.trailer)return BUF_ERROR;
      cpu.range(input,member.trailer);
    }
    // Drain the preceding prefix first, leaving next_in and avail_in
    // untouched even if the guest has already supplied more compressed data.
    if(!member.pending.length){
      if(!length)return BUF_ERROR;
      if(length>this.budget || member.totalIn+length>this.work || --this.passes<0)
        throw Error('EZLib 输入超过预算');
      this.budget-=length;
      this.work-=member.totalIn+length;
      member.input.push(cpu.read(input,length).slice());
      member.busy=true;
      try {
        consumed=await this.inflatePrefix(member,length,flush===4);
        if(!consumed){
          member.failed=true;
          return DATA_ERROR;
        }
      } catch(error) {
        member.failed=true;
        throw error;
      } finally {
        member.busy=false;
        if(member.failed){member.input.length=0;member.pending.length=0;}
      }
      // libpng requests one scanline per partial flush. It fetches the
      // next IDAT as soon as avail_in reaches zero. The Web API has already
      // verified the zlib trailer, but expose its consumption only when the
      // final scanline has been delivered.
      if(member.done && member.format==='deflate' && flush>0 && flush<4)
        member.trailer=Math.min(4,consumed);
      consumed-=member.trailer;
    }
    let written=0;
    while(member.pending.length && written<space){
      const i=member.pending.length-1, chunk=member.pending[i];
      const n=Math.min(space-written,chunk.length);
      cpu.write(output+written,chunk.subarray(0,n));
      written+=n;
      if(n===chunk.length)member.pending.pop();
      else member.pending[i]=chunk.subarray(n);
    }
    member.totalOut+=written;
    cpu.u32(s+12,output+written);cpu.u32(s+16,space-written);cpu.u32(s+20,member.totalOut);
    if(!member.pending.length){
      consumed+=member.trailer;
      member.trailer=0;
    }
    if(consumed){
      member.totalIn+=consumed;
      cpu.u32(s,input+consumed);cpu.u32(s+4,length-consumed);cpu.u32(s+8,member.totalIn);
    }
    if(member.done && !member.pending.length)return STREAM_END;
    return flush===4 ? BUF_ERROR : 0;
  }
}
