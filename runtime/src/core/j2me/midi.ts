/** Bounded Standard MIDI File format 0/1 reader with tempo-map timing. */
export function parseMidi(input: Uint8Array<ArrayBuffer>){
  const bytes=input instanceof Uint8Array?input:new Uint8Array(input),view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const fail=()=>{throw new Error('无效或暂不支持的 MIDI 文件');};
  const tag=(offset: number,name: string)=>name.split('').every((c: string,i)=>bytes[offset+i]===c.charCodeAt(0));
  if(bytes.length<14||!tag(0,'MThd'))fail();
  const header=view.getUint32(4),format=view.getUint16(8),tracks=view.getUint16(10),division=view.getUint16(12);
  if(bytes.length>4*1024*1024||header<6||header+8>bytes.length||format>1||tracks<1||tracks>128||(format===0&&tracks!==1)||!division||(division&0x8000))fail();
  const raw=[];let offset=8+header,endTick=0,eventCount=0;
  for(let track=0;track<tracks;track++){
    if(offset+8>bytes.length||!tag(offset,'MTrk'))fail();
    const end=offset+8+view.getUint32(offset+4);if(end>bytes.length)fail();
    let pos=offset+8,tick=0,running=0;
    const byte=()=>{if(pos>=end)fail();return bytes[pos++];};
    const vlq=()=>{let n=0;for(let i=0;i<4;i++){const b=byte();n=n*128+(b&127);if(!(b&128))return n;}return fail();};
    while(pos<end){
      if(++eventCount>100000)fail();
      tick+=vlq();let status=byte();if(status<128){if(!running)fail();pos--;status=running;}
      if(status===255){
        const type=byte(),length=vlq();if(pos+length>end)fail();
        if(type===81){if(length!==3)fail();const tempo=(bytes[pos]<<16)|(bytes[pos+1]<<8)|bytes[pos+2];if(!tempo)fail();raw.push({tick,tempo});}
        pos+=length;if(type===47){if(length!==0)fail();break;}
      }else if(status===240||status===247){
        const length=vlq();if(pos+length>end)fail();if(status===240)raw.push({tick,message:[240,...bytes.slice(pos,pos+length)]});pos+=length;running=0;
      }else{
        if(status<128||status>239)fail();running=status;const message=[status,byte()];if((status&240)!==192&&(status&240)!==208)message.push(byte());if(message.slice(1).some(b=>b>127))fail();raw.push({tick,message});
      }
      if(raw.length>100000||tick>0x7fffffff)fail();
    }
    endTick=Math.max(endTick,tick);offset=end;
  }
  raw.sort((a,b)=>a.tick-b.tick);let tick=0,time=0,tempo=500000;const events=[];
  for(const event of raw){time+=(event.tick-tick)*tempo/division/1e6;tick=event.tick;if(event.tempo)tempo=event.tempo;else events.push({time,message:event.message});}
  const duration=time+(endTick-tick)*tempo/division/1e6;if(!Number.isFinite(duration)||duration<=0||duration>3600)fail();
  return {events,duration};
}
