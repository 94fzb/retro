// SPDX-License-Identifier: MIT
import {scriptGraphics} from "./script-graphics.js";
import {scriptFind} from './script-find.js';
import {mrpGlyphs} from './display-metrics.js';
import {scriptMenus} from './script-menu.js';
import simProfile from '../handset/sim-profile.json' with {type: 'json'};
import {MrScript,readMrScript,binaryString,binaryBytes} from './script.js';
import {mrpPath} from './files.js';
import type {ScriptContext} from './script.js';
import type {MrpVM} from './vm.js';
type ScriptFunction = (this: ScriptContext, ...args: any[]) => any;
// Mythroad's _strCom(501) is a Base64 byte-string encoder with a different
// alphabet. Some scripts use it to prepare the body before phone.sendSms.
const base64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const mrBase64 = 'abcdefgDijkABChEFGHIJKLMNOPQRSTUVWXYZ0123456789lmnopqrstuvw/yz+x';
export function createMrScript(vm: MrpVM): MrScript{
  const cpu=vm.cpu,pinned=new Map(),scripts=new Map();
  const loadScript=(name: string)=>{name=mrpPath(name);if(scripts.has(name))return scripts.get(name);const bytes=vm.package.files.get(name);if(!bytes)throw new Error('MRP 脚本文件不存在：'+name);const fn={proto:readMrScript(bytes),up:[]};scripts.set(name,fn);return fn;};
  const pin=(s: any)=>{if(typeof s!=='string')throw new Error('MRP 脚本需要二进制字符串');if(pinned.has(s))return pinned.get(s);if(pinned.size>=4096)throw new Error('MRP 脚本字符串缓存超过上限');const p=vm.allocate(s.length+1);if(!p)throw new Error('MRP 脚本内存不足');cpu.write(p,binaryBytes(s));pinned.set(s,p);return p;};
  const pair=(input: any): [number,number]=>{if(!(input instanceof Map)||!Number.isInteger(input.get(1))||!Number.isInteger(input.get(2)))throw new Error('MRP 本地指针参数无效');return [input.get(1),input.get(2)];};
  const checkFormat=(format: string)=>{if(typeof format!=='string'||! /^[iI]{1,64}$/.test(format))throw new Error('MRP 未支持的打包格式：'+format);};
  const strings=new Map<string,ScriptFunction>([
    ['pack',(format: any,...args: number[])=>{checkFormat(format);const bytes=new Uint8Array(format.length*4),view=new DataView(bytes.buffer);for(let i=0;i<format.length;i++){if(typeof args[i]!=='number')throw new Error('MRP 打包参数无效');view.setUint32(i*4,args[i]>>>0,cpu.littleEndian);}return binaryString(bytes);}],
    ['unpack',(format: any,s: any)=>{checkFormat(format);if(typeof s!=='string'||s.length<format.length*4)throw new Error('MRP 解包字符串过短');const b=binaryBytes(s),v=new DataView(b.buffer);return Array.from(format,(f,i)=>f==='i'?v.getInt32(i*4,cpu.littleEndian):v.getUint32(i*4,cpu.littleEndian));}],
    ['subV',(s: any)=>[pin(s),s.length]],
    ['sub',(s: any,i: number,j=s.length)=>s.slice(i<0?s.length+i:i-1,j<0?s.length+j+1:j)],
    ['byte',(s: string,i=1)=>s.charCodeAt(i<0?s.length+i:i-1)],
    ['len',(s: any)=>s.length],
    ['lower',function(this: ScriptContext,s:string){this.spend(1+Math.ceil(s.length/16));return s.replace(/[A-Z]/g,c=>c.toLowerCase());}],
    ['clen',(s: string)=>s.split('\0',1)[0].length],
    ['find',scriptFind],
  ]);
  const tableLength=(t: any)=>{if(!(t instanceof Map))throw new Error('MRP 需要表参数');let n=0;while(t.get(n+1)!=null){if(++n>65536)throw new Error('MRP 表长度超过上限');}return n;};
  const command=(code: string|number,value: number)=>{if(code===1)return vm.clock>>>0;if(code===300||code===301||code===304)return -1;if(code===3629&&value===2913||code===403)return 0;if(code===102)return vm.heap.freeBlocks.reduce((n: number,b: any)=>n+b.end-b.start,0);if(code===100)return vm.memoryInfo.minimum;if(code===101)return vm.memoryInfo.end-vm.memoryInfo.start-vm.memoryInfo.minimum!;throw new Error('MRP 未支持的脚本查询：'+code);};
  const info=()=>new Map<string,string|number>([['vmver',2000],['packname',vm.filename],['scrw',vm.width],['scrh',vm.height],['screenw',vm.width],['screenh',vm.height],['ScreenW',vm.width],['ScreenH',vm.height],...Object.entries(mrpGlyphs),['IMEI','000000000000000'],['IMSI',simProfile.imsi],['hsman','Retro'],['hstype','Browser']]);
  const fileInfo=(name:string)=>vm.files.info(name);
  const graphics=scriptGraphics(vm);
  const mod=(x:number,y:number)=>{if(!y)throw Error("MRP 除零");return (x%y)|0;};
  const toUnicode=function(this: ScriptContext,s:string){
    if(typeof s!=='string'||s.length>65536)throw Error('MRP 编码参数无效');
    this.spend(100+s.length*4);
    const text=new TextDecoder('gbk').decode(binaryBytes(s)),out=new Uint8Array(text.length*2);
    for(let i=0;i<text.length;i++){out[2*i]=text.charCodeAt(i)>>>8;out[2*i+1]=text.charCodeAt(i);}
    return binaryString(out);
  };
  return new MrScript({
    ...graphics, _dispUp:graphics.DispUpEx, _bmpLoad:graphics.BitmapLoad, _bmpShow:graphics.BitmapShow,
    mod, _mod:mod,
    _error:(message:unknown)=>{throw Error('MRP 脚本主动报错：'+(typeof message==='string'?new TextDecoder('gbk').decode(binaryBytes(message.slice(0,256))):'未知原因'));},
    _mr_entry:vm.startFile, _mr_param:'',
    string:strings,
    ...scriptMenus(vm),
    type:(value: any)=>value==null?'nil':value instanceof Map?'table':typeof value==='function'||value?.proto?'function':typeof value,
    _num:(value: unknown,base=10)=>{
      if(typeof value==='number'&&base===10)return value|0;
      if(typeof value!=='string'||value.length>128||!Number.isInteger(base)||base<2||base>36)return null;
      const text=value.trim(),digits=text.replace(/^[+-]/,'');
      if(!digits||[...digits].some(c=>Number.isNaN(parseInt(c,base))))return null;
      return parseInt(text,base)|0;
    },
    _str:(value: any)=>value==null?'nil':String(value),
    table:new Map<string,ScriptFunction>([
      ['getArrSize',function(t: any){const n=tableLength(t);this.spend(n);return n;}],
      ['getn',function(t: any){const n=tableLength(t);this.spend(n);return n;}],
      ['insert',function(t: any,...args: any[]){const n=tableLength(t);this.spend(n+1);const pos=args.length===1?n+1:args[0],value=args.at(-1);if(n>=65536||!Number.isInteger(pos)||pos<1||pos>n+1)throw new Error('MRP 表插入位置无效');for(let i=n;i>=pos;i--)this.put(t,i+1,t.get(i));this.put(t,pos,value);return [];}],
      ['remove',function(t: any,pos: any){const n=tableLength(t);this.spend(n);pos??=n;if(!Number.isInteger(pos)||pos<1||pos>n)return null;const value=t.get(pos);for(let i=pos;i<n;i++)this.put(t,i,t.get(i+1));t.delete(n);return value;}],
    ]),
    file:new Map([['open',async(name: string,mode: any)=>{
      const fd=await vm.files.open(name,mode);if(!fd)return null;
      return new Map<string,ScriptFunction>([
        ['read',(_self: unknown,length: number)=>{if(!Number.isInteger(length)||length<0||length>8*1024*1024)throw new Error('MRP 脚本文件读取长度无效');const bytes=vm.files.read(fd,length);return bytes?binaryString(bytes):null;}],
        ['write',(_self: unknown,text: string)=>{if(typeof text!=='string')throw new Error('MRP 脚本文件写入类型无效');return vm.files.write(fd,binaryBytes(text));}],
        ['seek',(_self: unknown,whence: number,offset: number)=>vm.files.seek(fd,offset,whence)],
        ['close',()=>vm.files.close(fd)],
      ]);
    }]]),
    loadfile:(name: string)=>loadScript(name),
    runFile:async function(this: ScriptContext,name: string,...args:any[]){return this.call(loadScript(name),args);},
    dofile:async function(this: ScriptContext,name: string){return this.call(loadScript(name),[]);},
    _t:(value: any)=>typeof value==='string'?'str':typeof value==='number'?'num':value instanceof Map?'table':value==null?'nil':'function',
    _gc:()=>0,
    _com:command,
    TestCom:command,
    GetSysInfo:info,
    c2u:toUnicode, charToUnicode:toUnicode,
    phone:new Map<string,ScriptFunction>([
      ['getNetID',()=>vm.network.enabled?0:3],
      ['sendSms',(number,content,flags)=>vm.sms.script(number,content,flags)],
    ]),
    sys:new Map<string,ScriptFunction>([['info',info],['getInfo',info],['getFileInfo',fileInfo],['getfileinfo',fileInfo],['mkdir',(name:string)=>vm.files.mkdir(name)]]),
    GetNetworkID:()=>vm.network.enabled?0:3,
    TimerStop:(id: number)=>{vm.scriptTimers?.delete(id);return 0;},
    TimerStart:(id: number,delay: any,callback: any)=>{
      if(!Number.isInteger(id)||id<0||id>65535||!Number.isInteger(delay)||delay<1||delay>60000||typeof callback!=='string'||callback.length>128)throw new Error('MRP 脚本定时器参数无效');
      vm.scriptTimers??=new Map();if(!vm.scriptTimers.has(id)&&vm.scriptTimers.size>=64)throw new Error('MRP 脚本定时器超过上限');
      vm.scriptTimers.set(id,{due:vm.clock+delay,callback});return 0;
    },
    print:(...args: any[])=>{vm.log(args.join(' '));return [];},
    Exit:()=>{vm.stop();vm.host.exited?.({reason:'script_exit',status:0});return [];},
    _strCom:async function(this: ScriptContext,code: string|number,input: string | Map<number, number>,param=0,length: number){
      if(code===501){
        if(typeof input!=='string' || input.length>65536)throw new Error('MRP 编码参数无效');
        this.spend(100+input.length);
        return btoa(input).replace(/[^=]/g, c=>mrBase64[base64.indexOf(c)]);
      }
      if(code===601){if(typeof input!=='string')throw new Error('MRP 文件名无效');const bytes=vm.package.files.get(input.split("\0",1)[0]);return bytes?binaryString(bytes):null;}
      if(code===600){if(input!=='*'+vm.filename)throw new Error('MRP 未支持的跨包读取：'+input);if(!Number.isInteger(param)||!Number.isInteger(length)||param<0||length<0||param>vm.packageBytes.length-length)throw new Error('MRP 包读取越界');return binaryString(vm.packageBytes.subarray(param,param+length));}
      if(code===800){
        const bytes=typeof input==='string'?binaryBytes(input):cpu.read(...pair(input)).slice(),size=bytes.length;
        if(size<12||size>4*1024*1024||binaryString(bytes.subarray(0,8))!=='MRPGCMAP')throw new Error('MRP 脚本 EXT 格式无效');
        // Strings are immutable in the script VM; each loaded module owns its
        // writable ARM image, including the table/state words patched by its SDK.
        const base=vm.allocate(size);if(!base)throw new Error('MRP EXT 内存不足');cpu.write(base,bytes);
        vm.loadingBase=base;vm.helper=0;vm.state=0;cpu.u32(base,vm.table);cpu.u32(base+4,0);
        const result=await vm.invoke(base+8,[param]);if(!vm.helper||!vm.state)throw new Error('MRP EXT 未注册应用回调');return result;
      }
      if(code===801){
        const direct=input instanceof Map;if(!direct&&typeof input!=='string')throw new Error('MRP 回调数据无效');
        const persistent=!direct&&param===8;
        const [address,size]=direct?pair(input):[persistent?pin(input):vm.allocate(input.length+1),input.length];
        if(!direct&&!address)throw new Error('MRP 回调输入内存不足');
        if(!direct&&!persistent)cpu.write(address,binaryBytes(input));
        const output=vm.allocate(8);if(!output){if(!direct&&!persistent)vm.free(address);throw new Error('MRP EXT 输出内存不足');}
        try{
          const result=await vm.invoke(vm.helper,[vm.state,param,address,size,output,output+4]);
          const p=cpu.u32(output),n=cpu.u32(output+4);if(n>4*1024*1024)throw new Error('MRP EXT 输出超过上限');
          const text=p?binaryString(cpu.read(p,n)):null;
          if(p)vm.free(p,n);return [text,result];
        }finally{vm.free(output);if(!direct&&!persistent)vm.free(address);}
      }
      throw new Error('MRP 未支持的脚本字符串命令：'+code);
    },
  });
}
