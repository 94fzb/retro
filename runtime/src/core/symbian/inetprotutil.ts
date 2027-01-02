// SymbianSource/oss.FCL.sf.os.ossrv genericservices/httputils:
// eabi/InetProtUtilu.Def, inc/Uri{8,16,Common}.h and UriParser/.
// Uri descriptors are guest memory views. Never normalize, decode or fetch a URL.
import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {S60Link} from './linker';

const enum Field {Scheme,User,Host,Port,Path,Query,Fragment,Count}
type Width=1|2;
const full=Field.Count*8;
const vtable=8+full+8; // CBase vptr, iUriBuf, embedded TUriC8, then two local destructor slots.
const invalidUri=-5011;
// EscapeUtils.cpp: EscapeEncodeL(TDesC8, TEscapeMode) operates on octets.
// Query escapes commas, while the 8-bit URL mode escapes '*' but not ','.
const hex='0123456789ABCDEF';
const isHex=(c:number)=>c>=48&&c<=57||c>=65&&c<=70||c>=97&&c<=102;
const escaped=['',';/?:@&=+$,[]','/;=?[]',';:@?/[]',";/?:@&=+$[]!'()~*"].map(reserved=>{
  const excluded='{}|\\^\x60<>#%"'+reserved;
  return Uint8Array.from({length:256},(_,b)=>Number(b<=32||b>126||excluded.includes(String.fromCharCode(b))));
});
const sip=(scheme?:string)=>/^sips?$/i.test(scheme??'');
const months='Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const zoneHours=new Map(Object.entries({
  GMT:0,UT:0,UTC:0,EST:-5,EDT:-4,CST:-6,CDT:-5,MST:-7,MDT:-6,PST:-8,PDT:-7,
}));

function dateTime(year:number,month:number,day:number,hour:number,minute:number,second:number){
  if(year<0||year>9999||month<0||month>11||day<0||day>30||hour>23||minute>59||second>59)return;
  const date=new Date(0);
  date.setUTCFullYear(year,month,day+1);
  if(date.getUTCMonth()!==month)return;
  date.setUTCHours(hour,minute,second);
  return date;
}

// TInternetDate accepts RFC 1123, RFC 850 and ANSI asctime. Parse the
// offset explicitly so neither browser locale nor host timezone is involved.
function parseDate(input:string){
  const text=input.trim();
  const rfc=/^(?:[A-Za-z]{3}|[A-Za-z]{6,9}),\s*(\d{1,2})[ -]([A-Za-z]{3})[ -](\d{2}|\d{4})\s+(\d\d:\d\d:\d\d)\s+([A-Za-z]{1,3}|[+-]\d{4})$/.exec(text);
  const asc=/^[A-Za-z]{3}\s+([A-Za-z]{3})\s+(\d{1,2})\s+(\d\d:\d\d:\d\d)\s+(\d{4})$/.exec(text);
  if(!rfc&&!asc)return;
  const [,day,month,year,clock,zone]=rfc??['',asc![2],asc![1],asc![4],asc![3],'GMT'];
  let y=Number(year);
  if(year.length===2)y+=y>50?1900:2000;
  const [hour,minute,second]=clock.split(':').map(Number);
  const date=dateTime(y,months.indexOf(month),Number(day)-1,hour,minute,second);
  if(!date)return;
  if(zone.length===5){
    const hours=Number(zone.slice(1,3)),minutes=Number(zone.slice(3));
    if(hours>23||minutes>59)return;
    date.setUTCMinutes(minute-(hours*60+minutes)*(zone[0]==='-'?-1:1));
  }else if(zone.length>1){
    const delta=zoneHours.get(zone);
    if(delta===undefined)return;
    date.setUTCHours(hour-delta);
  }
  if(date.getUTCFullYear()<0||date.getUTCFullYear()>9999)return;
  return date;
}

export class InetProtUtil {
  private readonly owned=new Map<number,number>();

  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,
              private readonly allocate:(size:number)=>number,private readonly free:(address:number)=>void,
              private readonly virtual:S60Link['virtual'],private readonly push:(address:number)=>void,
              private readonly leave:(reason:number)=>never){}

  private text(address:number,width:Width){
    return width===1?this.des.read8(address):this.des.read16(address);
  }
  private ptr(address:number,ptr:number,length:number){
    this.cpu.u32(address,0x10000000|length);
    this.cpu.u32(address+4,ptr);
  }
  private reset(uri:number){
    this.cpu.range(uri,full+8);
    for(let offset=0;offset<=full;offset+=8)this.ptr(uri+offset,0,0);
    return uri;
  }
  private component(uri:number,index:number){
    if(index<0||index>=Field.Count)throw Error('S60 URI 组件索引无效 (-5000)');
    this.cpu.range(uri,full+8);
    return uri+index*8;
  }
  private field(uri:number,index:number,width:Width){
    const ref=this.component(uri,index);
    return this.cpu.u32(ref+4)?this.text(ref,width):undefined;
  }

  private parse(uri:number,source:number,width:Width){
    const {ptr,length}=this.des.source(source,width);
    const text=this.text(source,width);
    this.reset(uri);
    this.ptr(uri+full,ptr,length);
    if(text.startsWith(':'))return invalidUri;
    const slice=(field:Field,start:number,end:number)=>this.ptr(uri+field*8,ptr+start*width,end-start);
    const before=(ch:string,start:number,end:number)=>{
      const i=text.indexOf(ch,start);
      return i<0||i>end?end:i;
    };
    const colon=text.search(/[:/?#]/);
    let start=0;
    if(colon>=0&&text[colon]===':'){
      slice(Field.Scheme,0,colon);
      start=colon+1;
    }
    const isSip=start>0&&sip(text.slice(0,colon));
    const sip8=isSip&&width===1;
    const fragment=sip8?length:before('#',start,length);
    const query=before('?',sip8?Math.max(start,text.indexOf('@',start)+1):start,fragment);
    if(isSip||text.startsWith('//',start)){
      let host=start+(isSip?0:2);
      let end=sip8?query:before('/',host,query);
      const at=before('@',host,end);
      if(at<end){
        slice(Field.User,host,at);
        host=at+1;
      }
      end=before(';',host,end);
      let port=before(':',host,end);
      if(text[host]==='['){
        const close=before(']',host+1,end);
        if(close===end||close===host+1)return invalidUri;
        slice(Field.Host,host+1,close);
        port=close+1;
        if(port<end&&text[port]!==':')return invalidUri;
      }else slice(Field.Host,host,port);
      if(port<end)slice(Field.Port,port+1,end);
      start=end;
    }
    // Missing fields have a null pointer. Empty fields, including the
    // path after a host and an empty '?' or '#', still reference the input.
    slice(Field.Path,start,query);
    if(query<fragment)slice(Field.Query,query+1,fragment);
    if(fragment<length)slice(Field.Fragment,fragment+1,length);
    return 0;
  }

  private inspect(n:number,uri:number,b:number,c:number,width:Width){
    switch(n){
      case 281:return Number(/^\p{L}[\p{L}\p{Nd}+.-]*$/u.test(this.field(uri,Field.Scheme,width)??''));
      case 282:{
        const {ptr,length}=this.des.source(uri+full,width);
        const end=this.cpu.u32(uri+Field.Fragment*8+4)?this.text(uri+full,width).indexOf('#'):length;
        if(end<0)throw Error('S60 URI 片段无效');
        this.ptr(b,ptr,end);
        return 0;
      }
      case 283:this.cpu.range(uri,full+8);return uri+full;
      case 284:{
        let left=this.field(uri,c,width),right=this.field(b,c,width);
        if(left===undefined||right===undefined)return -1;
        if(c===Field.Scheme||c===Field.Host){left=left.toLowerCase();right=right.toLowerCase();}
        return left===right?0:left<right?-1:1;
      }
      case 285:return this.component(uri,b);
      case 286:return Number(this.cpu.u32(this.component(uri,b)+4)!==0);
    }
  }

  private alloc(size:number){
    const ptr=this.allocate(size);
    if(!ptr)this.leave(-4);
    return ptr;
  }
  private buffer(value:string){
    const buf=this.alloc(4+value.length);
    this.cpu.u32(buf,value.length); // HBufC8 uses EBufC, with bytes after the length.
    const bytes=this.cpu.read(buf+4,value.length);
    for(let i=0;i<value.length;i++)bytes[i]=value.charCodeAt(i);
    this.cpu.markWritten(buf+4,value.length);
    return buf;
  }
  private fields(uri:number|undefined){
    return Array.from({length:Field.Count},(_,i)=>uri===undefined?undefined:this.field(uri,i,1));
  }
  private escape8(source:number,mode:number){
    const table=escaped[mode];
    if(!table)return 0; // The release DLL returns NULL for an unknown mode.
    const {cpu,des}=this,{ptr,length}=des.source(source,1);
    if(!length)return this.buffer('');
    des.charge(length);
    return this.escapeBytes(cpu.read(ptr,length),table,false);
  }
  private escapeBytes(bytes:Uint8Array,table:Uint8Array,uri:boolean){
    const {cpu,des}=this;
    // ReEscapeEncodeL preserves a fragment delimiter and valid %hh triplets.
    const encode=(b:number,i:number)=>table[b]&&
      !(uri&&(b===35||b===37&&isHex(bytes[i+1])&&isHex(bytes[i+2])));
    let size=bytes.length;
    for(let i=0;i<bytes.length;i++)if(encode(bytes[i],i))size+=2;
    des.charge(size);
    const result=this.alloc(4+size),output=cpu.read(result+4,size);
    cpu.u32(result,size); // Caller owns the returned HBufC8.
    let i=0;
    for(let j=0;j<bytes.length;j++){
      const byte=bytes[j];
      if(!encode(byte,j))output[i++]=byte;
      else{
        output[i++]=0x25;
        output[i++]=hex.charCodeAt(byte>>>4);
        output[i++]=hex.charCodeAt(byte&15);
      }
    }
    cpu.markWritten(result+4,size);
    return result;
  }
  // CUri8::FormUriL rebases component pointers into a private HBufC8.
  // Re-parsing the resulting string would lose empty fields and split raw
  // delimiters supplied to SetComponentL. Preserve the component boundaries.
  private form(self:number,fields:(string|undefined)[]){
    let value='';
    const offsets:number[]=[];
    function append(key:Field,prefix='',suffix=''){
      const text=fields[key];
      if(text===undefined)return;
      value+=prefix;
      offsets[key]=value.length;
      value+=text+suffix;
    }
    append(Field.Scheme,'',':');
    const host=fields[Field.Host];
    if(host!==undefined){
      if(!sip(fields[Field.Scheme]))value+='//';
      append(Field.User,'','@');
      if(host.includes(':'))append(Field.Host,'[',']');
      else append(Field.Host);
      append(Field.Port,':');
    }
    append(Field.Path);
    append(Field.Query,'?');
    append(Field.Fragment,'#');
    const buf=this.buffer(value),uri=self+8;
    const previous=this.owned.get(self);
    this.reset(uri);
    offsets.forEach((offset,key)=>this.ptr(uri+key*8,buf+4+offset,fields[key]!.length));
    this.ptr(uri+full,buf+4,value.length);
    this.cpu.u32(self+4,buf);
    this.owned.set(self,buf);
    if(previous)this.free(previous);
  }
  private create(source:number|undefined,cleanup:boolean){
    const fields=this.fields(source);
    const self=this.alloc(vtable+8);
    try{
      this.cpu.u32(self,self+vtable);
      for(let i=0;i<2;i++)this.cpu.u32(self+vtable+4*i,this.virtual('CUri8',i));
      this.form(self,fields);
    }catch(error){
      this.free(self);
      throw error;
    }
    if(cleanup)this.push(self);
    return self;
  }
  // UriUtils::CreateUriL(TDesC16) owns the UTF-8 result independently of
  // its input. Only parse the encoded descriptor here, never open a socket.
  private fromUnicode(source:number){
    const text=this.des.read16(source);
    if(/[\ud800-\udfff]/u.test(text))this.leave(-20);
    const bytes=new TextEncoder().encode(text);
    this.des.charge(bytes.length);
    const buffer=this.escapeBytes(bytes,escaped[0],true);
    try{
      const parser=this.alloc(full+8);
      try{
        const error=this.parse(parser,buffer,1);
        if(error)this.leave(error);
        return this.create(parser,false);
      }finally{this.free(parser);}
    }finally{this.free(buffer);}
  }
  // Clients such as RHTTPRequest own the URI after the input buffer and
  // stack-allocated parser have gone out of scope.
  copy8(uri:number){
    const self=this.create(uri,false);
    return {uri:self+8,close:()=>this.destroy(self,true)};
  }
  uriText8(uri:number){return this.des.read8(uri+full);}
  private destroy(self:number,deleting:boolean){
    const buf=this.owned.get(self);
    if(!buf)return;
    this.owned.delete(self);
    this.free(buf);
    if(deleting)this.free(self);
    return 0;
  }

  private date(n:number,a:number,b:number){
    this.cpu.range(a,28); // TInternetDate contains a single inline TDateTime.
    if(n===43)return a;
    if(n===44){
      const value=parseDate(this.des.read8(b));
      if(!value)this.leave(-20); // KErrCorrupt
      const fields=[value.getUTCFullYear(),value.getUTCMonth(),value.getUTCDate()-1,
        value.getUTCHours(),value.getUTCMinutes(),value.getUTCSeconds(),0];
      fields.forEach((field,i)=>this.cpu.u32(a+4*i,field));
      return 0;
    }
    const field=(i:number)=>this.cpu.u32(a+4*i);
    const value=dateTime(field(0),field(1),field(2),field(3),field(4),field(5));
    if(!value||field(6)>=1000000)this.leave(-20);
    return this.buffer(value.toUTCString());
  }

  call(library:string,n:number):number|undefined{
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2);
    if(library==='CUri8'&&(n===0||n===1))return this.destroy(a,n===1);
    if(library!=='inetprotutil.dll')return;
    switch(n){
      case 13:return this.escape8(a,b);
      case 23:case 38:case 238:case 239:case 240:case 241:return this.reset(a);
      case 22:case 37:return this.parse(a,b,n===22?1:2);
      case 42:case 43:case 44:return this.date(n,a,b);
      case 218:case 219:{
        if(!this.owned.has(a))return;
        const key=n===218?c:b;
        if(key>=Field.Count)this.leave(-6);
        const fields=this.fields(a+8);
        if(n===219&&fields[key]===undefined)return 0;
        fields[key]=n===218&&this.des.source(b,1).ptr?this.des.read8(b):undefined;
        this.form(a,fields);
        return 0;
      }
      case 220:case 221:case 222:case 223:return this.create(n%2?undefined:a,n>=222);
      case 225:case 226:case 227:return this.destroy(a,n===225);
      case 279:if(this.owned.has(a))return a+8;return;
      case 360:return this.fromUnicode(a);
    }
    if(n>=281&&n<=286)return this.inspect(n,a,b,c,1);
    if(n>=287&&n<=292)return this.inspect(n-6,a,b,c,2);
  }
}
