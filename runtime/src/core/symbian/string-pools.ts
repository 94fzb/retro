import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';

// BAFL stringpool.h: RStringBase contains the pool followed by a token.
// Inline comparisons only inspect the token. Keep table strings alive until
// pool close, and release dynamic strings at the last RStringBase::Close.
// StringPoolImplementation.cpp AddTableL pins earlier dynamic duplicates
// until the pool closes. The pool still owns their descriptor allocations.
const pinned=-1;
interface Entry {ptr:number;key:string;refs:number;fixed:boolean}
interface Pool {entries:Map<number,Entry>;keys:Map<string,number>;tables:Map<number,number[]>}

export class StringPools {
  private readonly pools=new Map<number,Pool>();
  private empty=0;
  private http=0;
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,
    private readonly allocate:(bytes:number)=>number,private readonly free:(ptr:number)=>void){}

  // RHTTPSession::GetTable is a static vocabulary lookup used by clients
  // even offline. Protocol tokens only, no sessions or transport.
  httpTable(){
    if(this.http)return this.http;
    const names=[
      'CONNECT DELETE GET HEAD OPTIONS POST PUT',
      'TRACE HTTP/1.0 HTTP/1.1 Cache-Control Connection Date Pragma',
      'Transfer-Encoding Upgrade Via Warning Host Accept Accept-Charset',
      'Accept-Encoding Accept-Language Authorization Cookie Cookie2 Expect From',
      'If-Modified-Since If-Match If-None-Match If-Range If-Unmodified-Since Keep-Alive Max-Forwards',
      'Proxy-Authorization Range Referer User-Agent Accept-Ranges Age ETag',
      'Location Proxy-Authenticate Retry-After Server Set-Cookie Set-Cookie2 Vary',
      'WWW-Authenticate Allow Content-Base Content-Disposition Content-Encoding Content-Language Content-Length',
      'Content-Location Content-MD5 Content-Range Content-Type Expires Last-Modified q',
      'gzip compress deflate bytes none no-cache no-store',
      'max-age max-stale min-fresh no-transform only-if-cached public private',
      'must-revalidate proxy-revalidate s-maxage close charset 100-continue TE',
      'Trailer chunked Basic Digest realm domain nonce',
      'opaque stale algorithm qop auth response uri',
      'cnonce nc 00000001 _000 _Auth _Red _Val _ProtH Client _clf _shf _ckf _cnf',
      '_001 _002 _003 _004 _005 _006 _007 _008 Protocol HTTP HTTPS WSP',
      '_009 _00A _00B _00C _00D _00E _00F _010 _011 _012 _013 _014 _015',
      '_016 _017 _018 _019 _01A _01B _01C _01D _01E _01F _020',
      'username Password Authentication:Status _021 _022 */* text/* text/html text/plain',
      'text/vnd.wap.wml application/octet-stream application/x-www-form-urlencoded',
      '_023 _024 Path Comment CommentURL Discard Port Secure Version _025 _026',
      '_027 _028 _029 _02A _02B _02C _02D _02E _2F _030 _031 _32 _033 _034 _035 _036',
      'Profile Profile-Diff _UaProf _037 _038 _03A _03B _03C _03D _03E _03F _040 NTLM',
      '_041 _042 _043 _051 _052 _053 _054 _055 _056 _057 _061 _062',
    ].join(' ').split(' ');
    // The table and its ASCII TBufC8 literals live for the process. Keep
    // each descriptor word-aligned while charging just one heap allocation.
    const literalSize=(name:string)=>4+Math.ceil(name.length/4)*4;
    const header=12+4*names.length;
    const table=this.allocate(names.reduce((size,name)=>size+literalSize(name),header));
    if(!table)throw Error('S60 HTTP 字符串表内存不足');
    const {cpu}=this,encoder=new TextEncoder();
    let ptr=table+header;
    cpu.u32(table,names.length);cpu.u32(table+4,table+12);cpu.u32(table+8,0);
    names.forEach((name,index)=>{
      cpu.u32(ptr,name.length);cpu.write(ptr+4,encoder.encode(name));
      cpu.u32(table+12+4*index,ptr);
      ptr+=literalSize(name);
    });
    return this.http=table;
  }

  private read(source:number){
    if((this.cpu.u32(source)&0x0fffffff)>65536)throw Error('S60 字符串过长');
    return this.des.read8(source);
  }

  // Service reads borrow the token. A new service string, like OpenStringL,
  // owns one reference until the caller releases it or closes the pool.
  text(pool:number,token:number):string{
    if(!token)return '';
    const entry=this.pools.get(pool)?.entries.get(token);
    if(!entry)throw Error('S60 字符串令牌无效');
    return this.read(entry.ptr);
  }

  fromText(pool:number,value:string,fold:boolean):number{
    const state=this.pools.get(pool);
    if(!state)throw Error('S60 字符串池无效');
    if(value.length>65536)throw Error('S60 字符串过长');
    if(/[^\x00-\xff]/.test(value))throw Error('S60 字符串不是 8 位数据');
    return this.intern(state,value,fold);
  }

  private intern(pool:Pool,value:string,fold:boolean,source?:number){
    const fixed=source!==undefined;
    if(!value)return 0;
    const key=fold?'i'+value.toLowerCase():'s'+value;
    const existing=pool.keys.get(key);
    if(existing){
      const entry=pool.entries.get(existing)!;
      if(entry.refs!==pinned){
        if(fixed)pool.entries.set(existing,{...entry,refs:pinned});
        else entry.refs++;
      }
      return existing;
    }
    if(pool.entries.size>=4096)throw Error('S60 字符串池过大');
    const ptr=fixed?source:this.allocate(4+value.length);
    if(!fixed){
      if(!ptr)throw Error('S60 字符串内存不足');
      this.cpu.u32(ptr,value.length);
      const bytes=this.cpu.read(ptr+4,value.length);
      for(let i=0;i<value.length;i++)bytes[i]=value.charCodeAt(i);
      this.cpu.markWritten(ptr+4,value.length);
    }
    const token=ptr*2+Number(fold);
    pool.keys.set(key,token);
    pool.entries.set(token,{ptr,key,refs:fixed?pinned:1,fixed});
    return token;
  }

  open(a:number,b:number){
    const {cpu}=this;
    const id=cpu.u32(a),previous=this.pools.get(id);
    if(id&&!previous)return;
    if(!id&&this.pools.size>=64)throw Error('S60 字符串池数量过多');
    if(previous?.tables.has(b))return 0;
    const count=cpu.u32(b),table=cpu.u32(b+4),fold=!cpu.u32(b+8);
    if(count>4096||(previous&&previous.tables.size>=64))throw Error('S60 字符串表过大');
    if(count)cpu.range(table,count*4);
    // Validate all pointers and descriptors before publishing the table or
    // pinning a dynamic string. Existing entries are copied only on change.
    const pool:Pool={entries:new Map(previous?.entries),keys:new Map(previous?.keys),tables:new Map(previous?.tables)};
    const tokens=Array.from({length:count},(_,i)=>{
      const source=cpu.u32(table+4*i);
      return this.intern(pool,this.read(source),fold,source);
    });
    pool.tables.set(b,tokens);
    const handle=id||this.allocate(4);
    this.pools.set(handle,pool);
    if(!id)cpu.u32(a,handle);
    return 0;
  }

  close(a:number){
    const {cpu}=this,id=cpu.u32(a),pool=this.pools.get(id);
    if(!id)return 0;
    if(!pool)return;
    for(const entry of pool.entries.values())if(!entry.fixed)this.free(entry.ptr);
    this.pools.delete(id);this.free(id);cpu.u32(a,0);return 0;
  }

  // Other guest services store RString values by their two words, without
  // a handle address. Here pool is the ID in the first word of RString.
  tableToken(pool:number,table:number,index:number):number|undefined{
    return this.pools.get(pool)?.tables.get(table)?.[index];
  }

  retain(pool:number,token:number):boolean{
    if(token===0)return true;
    const entry=this.pools.get(pool)?.entries.get(token);
    if(!entry)return false;
    if(entry.refs!==pinned)entry.refs++;
    return true;
  }

  release(pool:number,token:number):boolean{
    if(token===0)return true;
    const state=this.pools.get(pool),entry=state?.entries.get(token);
    if(!state||!entry)return false;
    if(entry.refs!==pinned&&--entry.refs===0){
      state.entries.delete(token);
      state.keys.delete(entry.key);
      this.free(entry.ptr);
    }
    return true;
  }

  call(n:number):number|undefined{
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2);
    if(n===34)return this.open(a,b);
    if(n===33)return this.close(a);
    if(n===31||n===303||n===304||n===307||n===308){
      cpu.range(a,8);
      const id=cpu.u32(b),pool=this.pools.get(id);
      if(n===31&&!id&&!cpu.u32(b+4)){cpu.fill(a,0,8);return a;}
      if(!pool)return;
      let token:number;
      if(n===308){
        const table=pool.tables.get(cpu.reg(3));
        if(!table)return;
        // StringPoolAPI.cpp StringF(index, table) returns a default RStringF
        // for an out-of-range enumeration value.
        if(c>=table.length){cpu.fill(a,0,8);return a;}
        token=table[c];
      }else if(n===31){
        token=cpu.u32(b+4);
        if(!this.retain(id,token))return;
      }else if(n===307){
        token=c;
        if(token&&!pool.entries.has(token))return;
      }else token=this.intern(pool,this.read(c),n===304);
      cpu.u32(a,id);cpu.u32(a+4,token);return a;
    }
    if(n!==32&&n!==301&&n!==302)return;
    const id=cpu.u32(a),pool=this.pools.get(id);
    const token=cpu.u32(a+4);
    if(!token){
      if(n===301)return this.empty||=this.allocate(4);
      return n===302?-1:0;
    }
    const entry=pool?.entries.get(token);
    if(!entry||!pool)return;
    if(n===301)return entry.ptr;
    if(n===302)return pool.tables.get(b)?.indexOf(token)??-1;
    if(!this.release(id,token))return;
    if(!entry.fixed)cpu.u32(a+4,0);
    return 0;
  }
}
