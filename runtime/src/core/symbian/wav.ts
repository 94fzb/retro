/** Metadata-only probes keep the original Symbian timing, even for clips
 * outside the browser's supported channel count or sample-rate range. */
export function readWav(bytes:Uint8Array){
  return openWav(bytes).metadata;
}

export function openWav(bytes:Uint8Array,availableSamples=0){
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const u16=(p:number)=>view.getUint16(p,true),u32=(p:number)=>view.getUint32(p,true);
  const tag=(p:number)=>String.fromCharCode(bytes[p],bytes[p+1],bytes[p+2],bytes[p+3]);
  if(bytes.length<12||tag(0)!=='RIFF'||tag(8)!=='WAVE')throw Error('WAV 文件头无效');
  const end=8+u32(4);
  if(end<12||end>bytes.length)throw Error('WAV RIFF 长度无效');
  let fmt=0,fmtSize=0,dataSize=-1,dataStart=0;
  for(let p=12;p<end;){
    if(end-p<8)throw Error('WAV 区块头不完整');
    const id=tag(p),size=u32(p+4);
    p+=8;
    if(size>end-p)throw Error('WAV 区块越界');
    if(id==='fmt '){
      if(fmt||size<16||size===17||(size>=18&&u16(p+16)>size-18))throw Error('WAV 格式区块无效');
      fmt=p;fmtSize=size;
    }else if(id==='data'){
      if(dataSize!==-1)throw Error('WAV 数据区块重复');
      dataSize=size;dataStart=p;
    }
    p+=size;
    // RIFF chunks are word-aligned. Older phone sounds sometimes omit the
    // final pad byte, even from the declared container size.
    if((size&1)&&p<end)p++;
  }
  if(!fmt||dataSize<=0)throw Error('WAV 缺少格式或音频数据');
  let codec=u16(fmt);
  const channels=u16(fmt+2),sampleRate=u32(fmt+4),byteRate=u32(fmt+8);
  const align=u16(fmt+12),bits=u16(fmt+14);
  if(codec===0xfffe){
    // WAVEFORMATEXTENSIBLE embeds the codec in the standard KSDATAFORMAT GUID.
    if(fmtSize<40||u16(fmt+16)<22||u16(fmt+18)>bits||
        u32(fmt+28)!==0x00100000||u32(fmt+32)!==0xaa000080||u32(fmt+36)!==0x719b3800)
      throw Error('WAV 扩展格式无效');
    codec=u32(fmt+24);
  }
  const supported=(codec===1&&[8,16,24,32].includes(bits))||
    (codec===3&&(bits===32||bits===64))||((codec===6||codec===7)&&bits===8);
  if(!supported)throw Error('尚不支持该 WAV 编码或位深');
  if(!channels||!sampleRate||align!==channels*bits/8||byteRate!==sampleRate*align||dataSize%align)
    throw Error('WAV 采样参数或数据长度无效');
  const metadata={durationUs:Math.round(dataSize/align*1_000_000/sampleRate),sampleRate,channels,bitRate:byteRate*8};
  const samples=dataSize/(bits/8);
  const audio=samples<=availableSamples&&channels<=2&&sampleRate>=8000&&sampleRate<=96000?
    transport(view,dataStart,samples,codec,bits,channels,sampleRate):undefined;
  return {metadata,audio};
}

// The shared AudioEngine accepts PCM and single-precision float RIFF files
// up to 4 MiB. Rebuild just fmt + data so the transfer never detaches the
// guest file, carries private LIST metadata, or includes unrelated bytes.
function transport(input:DataView,offset:number,samples:number,codec:number,bits:number,channels:number,rate:number){
  const outBits=codec===3?32:codec===1?bits:16;
  const size=samples*outBits/8,length=44+size+(size&1);
  if(length>4*1024*1024)return;
  const bytes=new Uint8Array(length),out=new DataView(bytes.buffer);
  const tag=(at:number,id:string)=>{
    for(let i=0;i<id.length;i++)bytes[at+i]=id.charCodeAt(i);
  };
  const align=channels*outBits/8;
  tag(0,'RIFF');out.setUint32(4,length-8,true);tag(8,'WAVEfmt ');
  out.setUint32(16,16,true);out.setUint16(20,codec===3?3:1,true);
  out.setUint16(22,channels,true);out.setUint32(24,rate,true);out.setUint32(28,rate*align,true);
  out.setUint16(32,align,true);out.setUint16(34,outBits,true);
  tag(36,'data');out.setUint32(40,size,true);
  if(codec===1)bytes.set(new Uint8Array(input.buffer,input.byteOffset+offset,size),44);
  else if(codec===3){
    for(let i=0;i<samples;i++){
      const sample=bits===32?input.getFloat32(offset+i*4,true):input.getFloat64(offset+i*8,true);
      if(!Number.isFinite(sample))return;
      out.setFloat32(44+i*4,Math.max(-1,Math.min(1,sample)),true);
    }
  }else{
    // G.711 A-law and µ-law each represent one signed PCM sample per byte.
    for(let i=0;i<samples;i++){
      const value=input.getUint8(offset+i)^(codec===6?0x55:0xff);
      const segment=(value>>>4)&7,step=value&15;
      const magnitude=codec===6?
        ((step<<4)+(segment?264:8))<<Math.max(0,segment-1):
        (((step<<3)+132)<<segment)-132;
      const positive=codec===6?!!(value&128):!(value&128);
      out.setInt16(44+i*2,positive?magnitude:-magnitude,true);
    }
  }
  return {bytes,samples};
}
