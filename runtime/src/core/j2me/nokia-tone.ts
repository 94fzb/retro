// Nokia Smart Messaging 3.0 §3.6: basic/temporary OTA songs, not textual RTTTL.
const TEMPOS=[25,28,31,35,40,45,50,56,63,70,80,90,100,112,125,140,160,180,200,225,250,285,320,355,400,450,500,565,635,715,800,900];
export function parseNokiaTone(input: Uint8Array<ArrayBuffer>){
  const bytes=input instanceof Uint8Array?input:new Uint8Array(input);let bit=0,unicode=false,program=false,ended=false,title='';const songs=[];
  const fail=()=>{throw new Error('无效或暂不支持的 Nokia OTA 铃声');};
  if(!bytes.length||bytes.length>64*1024)fail();
  const read=(n: number)=>{if(bit+n>bytes.length*8)fail();let value=0;while(n--)value=value*2+((bytes[bit>>3]>>(7-(bit++&7)))&1);return value;};
  const align=()=>{while(bit%8)read(1);};
  while(bit<bytes.length*8){
    const count=read(8);if(!count){ended=true;break;}
    for(let part=0;part<count;part++){
      const command=read(7);
      if(command===0x25)program=true;
      else if(command===0x22)unicode=true;
      else if(command===5){if(read(7)!==0x22)fail();unicode=false;}
      else if(command===0x1d){
        if(!program)fail();const type=read(3);if(type!==1&&type!==2)fail();
        if(type===1){title='';for(let n=read(4);n>0;n--)title+=String.fromCharCode(read(unicode?16:8));}
        const sequence=[],patterns=new Map(),count=read(8);if(!count)fail();
        for(let p=0;p<count;p++){
          if(read(3)!==0)fail();const id=read(2),loops=read(4),length=read(8);let instructions=patterns.get(id);
          if(length){
            instructions=[];
            for(let i=0;i<length;i++){
              const op=read(3);let args;
              if(op===1){args=[read(4),read(3),read(2)];if(args[0]>12||args[1]>5)fail();}
              else if(op===2||op===3){args=[read(2)];if(op===3&&args[0]===3)fail();}
              else if(op===4)args=[read(5)];else if(op===5)args=[read(4)];else fail();
              instructions.push({op,args});
            }
            patterns.set(id,instructions);
          }
          if(!instructions)fail();sequence.push({instructions,loops});
        }
        songs.push(sequence);
      }else fail();
      align();
    }
  }
  if(!ended||!songs.length)fail();
  const events=[];let time=0,loopStart;
  outer:for(const sequence of songs){
    let scale=1,style=0,tempo=63,volume=7;
    for(const {instructions,loops}of sequence){
      const start=time;
      for(let repeat=0;repeat<(loops===15?1:loops+1);repeat++)for(const {op,args:a}of instructions){
        if(op===2)scale=a[0];else if(op===3)style=a[0];else if(op===4)tempo=TEMPOS[a[0]];else if(op===5)volume=a[0];
        else{
          const length=240/tempo/2**a[1]*[1,1.5,1.75,2/3][a[2]];
          if(a[0]&&volume)events.push({time,frequency:440*2**(scale+(a[0]-10)/12),duration:length*[.9,1,.5][style],volume:volume/15});
          time+=length;if(time>3600||events.length>100000)fail();
        }
      }
      if(loops===15){if(time===start)fail();loopStart=start;break outer;}
    }
  }
  if(!time)fail();return {kind:'tone',title,duration:time,events,...loopStart!==undefined?{loopStart}:{}};
}
