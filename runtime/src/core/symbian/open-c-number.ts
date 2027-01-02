import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';

const blank=/^[\t-\r ]+/;
function readInteger(text:string,base:number,signed:boolean){
  let i=Number(/^[+-]/.test(text));
  const negative=text[0]==='-';
  if((!base||base===16)&&/^0[xX][\da-fA-F]/.test(text.slice(i,i+3))){base=16;i+=2;}
  else if(!base)base=text[i]==='0'?8:10;
  const start=i,limit=signed?(negative?0x80000000:0x7fffffff):0xffffffff;
  let value=0;
  for(;i<text.length;i++){
    const ch=text.charCodeAt(i),digit=ch>=48&&ch<=57?ch-48:ch>=65&&ch<=90?ch-55:ch>=97&&ch<=122?ch-87:36;
    if(digit>=base)break;
    value=Math.min(limit+1,value*base+digit);
  }
  const overflow=value>limit;
  value=overflow?limit:value;
  if(negative&&(!overflow||signed))value=-value;
  return {length:i===start?0:i,value:signed?value|0:value>>>0,overflow};
}

// Common integer and byte-string conversions in the default C
// locale. EABI int and long are both 32-bit. Do not silently consume an
// unsupported conversion, even if earlier fields were assigned.
export function openCScan(cpu:ArmCpu,des:Descriptors,n:number,errno:(code:number)=>void){
  const a=cpu.reg(0),b=cpu.reg(1),input=des.readCString(a,1,1024*1024);
  if(input===undefined)throw Error('S60 数值输入过长');
  if(n===380||n===384){
    const base=cpu.reg(2);
    if(base===1||base>36){errno(22);return 0;}
    const skip=blank.exec(input)?.[0].length??0;
    const number=readInteger(input.slice(skip),base,n===380);
    if(b)cpu.u32(b,number.length?a+skip+number.length:a);
    if(number.overflow)errno(34);
    return number.value;
  }
  const format=des.readCString(b,1,4096);
  if(format===undefined)throw Error('S60 sscanf 模板过长');
  let matched=0,pos=0;
  for(let i=0;i<format.length;){
    const ch=format[i++];
    if(blank.test(ch)){
      pos+=blank.exec(input.slice(pos))?.[0].length??0;
      continue;
    }
    if(ch!=='%'||format[i]==='%'){
      if(ch==='%')i++;
      if(pos===input.length)return matched||-1;
      if(input[pos++]!==ch)return matched;
      continue;
    }
    const field=/^(\*?)(\d{0,6})(l?)([diouxXcs])/.exec(format.slice(i,i+10));
    if(!field||matched>=64||/l[cs]$/.test(field[0]))return;
    i+=field[0].length;
    const [,ignore,width,,type]=field;
    if(type!=='c')pos+=blank.exec(input.slice(pos))?.[0].length??0;
    if(pos===input.length)return matched||-1;
    if(type==='c'||type==='s'){
      // %c consumes raw bytes including whitespace, with no terminator.
      // %s adds a NUL beyond the field width. Validate the entire write
      // before storing any bytes and keep high-bit input unchanged.
      const terminate=type==='s';
      const limit=Number(width)||(terminate?input.length:1);
      let end=Math.min(pos+limit,input.length);
      if(terminate){
        const stop=input.slice(pos,end).search(/[\t-\r ]/);
        if(stop>=0)end=pos+stop;
      }
      if(!ignore){
        const dest=cpu.argument(2+matched++);
        cpu.range(dest,end-pos+Number(terminate));
        cpu.write(dest,cpu.read(a+pos,end-pos));
        if(terminate)cpu.fill(dest+end-pos,0,1);
      }
      pos=end;
      continue;
    }
    const base=type==='i'?0:type==='o'?8:/[xX]/.test(type)?16:10;
    const part=readInteger(input.slice(pos,width?pos+Number(width):undefined),base,type==='d'||type==='i');
    if(!part.length)return matched;
    if(!ignore)cpu.u32(cpu.argument(2+matched++),part.value);
    pos+=part.length;
  }
  return matched;
}
