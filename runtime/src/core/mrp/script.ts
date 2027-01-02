// SPDX-License-Identifier: MIT
// Independently implemented, bounded MR bytecode bridge. The deployed format
// uses Lua 5.0 instruction semantics with a short MRP header and int32 numbers.
import {mrScriptHeader} from './entry.js';
export const binaryString=(bytes: Uint8Array)=>{let s='';for(let i=0;i<bytes.length;i+=8192)s+=String.fromCharCode(...bytes.subarray(i,i+8192));return s;};
export const binaryBytes=(s: string)=>Uint8Array.from(s,c=>c.charCodeAt(0));
const fail=(message: string): never=>{throw new Error('MRP 脚本：'+message);};
interface ScriptPrototype {
  source: string; line: number; nups: number; params: number; vararg: number; stack: number;
  constants: (string | number | null)[]; children: ScriptPrototype[]; code: number[];
}
export interface ScriptContext {
  spend(cost: number): void;
  put(table: Map<any,any>, key: any, value: any): void;
  call(fn: any, args: any[]): Promise<any[]>;
}
export function readMrScript(bytes: Uint8Array<ArrayBuffer>){
  let p=mrScriptHeader(bytes),total=0;
  if(!p)fail('尚未支持此 Lua/MR 格式');
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const take=(n: number)=>{if(n<0||p>bytes.length-n)fail('字节码截断');const start=p;p+=n;return start;};
  const byte=()=>bytes[take(1)],word=()=>view.getUint32(take(4),true);
  const count=()=>{const n=word();total+=n;if(total>200000)fail('字节码项目超过上限');return n;};
  const string=()=>{const n=word();if(!n)return '';const start=take(n);if(bytes[start+n-1]!==0)fail('字符串缺少终止符');return binaryString(bytes.subarray(start,start+n-1));};
  function proto(depth: number,parent=""): ScriptPrototype {
    if(depth>32)fail('函数嵌套超过上限');
    const source=string()||parent,line=word(),nups=byte(),params=byte(),vararg=byte(),stack=byte();
    if(stack>250||params>stack)fail('函数寄存器无效');
    take(count()*4);for(let n=count();n>0;n--){string();word();word();}for(let n=count();n>0;n--)string();
    const constants=Array.from({length:count()},()=>{const type=byte();if(type===0)return null;if(type===3)return word()|0;if(type===4)return string();return fail('未知常量类型 '+type);});
    const children=Array.from({length:count()},()=>proto(depth+1,source));
    const code=Array.from({length:count()},word);
    return {source,line,nups,params,vararg,stack,constants,children,code};
  }
  const result=proto(0);if(p!==bytes.length)fail('字节码尾部存在多余数据');return result;
}
const truth=(v: any)=>v!==null&&v!==undefined&&v!==false;
const nil=(v: any)=>v===undefined?null:v;
export class MrScript {
  declare globals: Map<any, any>;
  declare tableEntries: number;
  inputLimit=100000;

  constructor(globals={}){this.globals=new Map(Object.entries(globals));this.tableEntries=0;}
  put(t: any,k: any,v: any){if(!(t instanceof Map)||k==null)fail('表或表键无效');if(!t.has(k)&&++this.tableEntries>200000)fail('表项目超过上限');t.set(k,v);}
  async run(proto: unknown,args: any[]=[]){return this.call({proto,up:[]},args,{left:100000,depth:0});}
  async event(name: string,args: any[]=[]){const fn=this.globals.get(name);if(fn===undefined)return [];return this.call(fn,args,{left:name==='dealevent'?this.inputLimit:100000,depth:0});}
  async call(fn: any,args: any[],work: {left:number;depth:number}): Promise<any[]> {
    if(--work.left<0||work.depth>=64)fail('执行预算耗尽');
    if(typeof fn==='function'){const result=await fn.call({put:(t: any,k: any,v: any)=>this.put(t,k,v),call:(value: any,params: any)=>this.call(value,params,work),spend:(n: number)=>{work.left-=n;if(work.left<0)fail('执行预算耗尽');}},...args);return Array.isArray(result)?result:[nil(result)];}
    if(!fn?.proto)fail('调用了未实现或空的函数');
    const f=fn.proto,R: {value:any;name?:string}[]=Array.from({length:f.stack},()=>({value:null})),up=fn.up;
    const cell=(i: number)=>{if(i<0||i>=f.stack)fail('寄存器越界');return R[i];};
    const get=(i: number)=>cell(i).value,set=(i: number,v: any,name?: string|undefined)=>{cell(i).value=nil(v);cell(i).name=name;};
    const put=(t: any,k: any,v: any)=>this.put(t,k,v);
    const constant=(i: number)=>{if(i>=f.constants.length)fail('常量越界');return f.constants[i];};
    const rk=(i: number)=>i>=250?constant(i-250):get(i);
    const table=(v: any,name?: string)=>{if(!(v instanceof Map))fail('访问了非表对象 '+(name||'?'));return v;};
    for(let i=0;i<f.params;i++)set(i,args[i]);
    if(f.vararg)fail('尚未支持可变参数函数');
    let pc=0,top=f.params;work.depth++;
    try{while(pc<f.code.length){
      if(--work.left<0)fail('执行预算耗尽');
      const w=f.code[pc++],op=w&63,a=w>>>24,b=w>>>15&511,c=w>>>6&511,bx=w>>>6&262143,sbx=bx-131071;
      switch(op){
        case 0:set(a,get(b));break;
        case 1:set(a,constant(bx));break;
        case 2:set(a,!!b);if(c)pc++;break;
        case 3:for(let i=a;i<=b;i++)set(i,null);break;
        case 4:if(!up[b])fail('闭包变量越界');set(a,up[b].value);break;
        case 5:set(a,this.globals.get(constant(bx)),String(constant(bx)));break;
        case 6:set(a,table(get(b),cell(b).name).get(rk(c)),(cell(b).name||'table')+'.'+rk(c));break;
        case 7:put(this.globals,constant(bx),get(a));break;
        case 8:if(!up[b])fail('闭包变量越界');up[b].value=get(a);break;
        case 9:put(table(get(a)),rk(b),rk(c));break;
        case 10:set(a,new Map());break;
        case 11:set(a+1,get(b));set(a,table(get(b),cell(b).name).get(rk(c)));break;
        case 12:case 13:case 14:case 15:case 16:{const x=rk(b),y=rk(c);if(typeof x!=='number'||typeof y!=='number')fail('算术操作数无效');if(op===15&&!y)fail('除零');set(a,(op===12?x+y:op===13?x-y:op===14?Math.imul(x,y):op===15?Math.trunc(x/y):x**y)|0);break;}
        case 17:set(a,-get(b)|0);break;
        case 18:set(a,!truth(get(b)));break;
        case 19:{let value='';for(let i=b;i<=c;i++){const item=get(i),v=item instanceof Uint8Array?binaryString(item):item;if(typeof v!=='number'&&typeof v!=='string')fail('无法连接此值');value+=v;if(value.length>4*1024*1024)fail('字符串超过上限');}set(a,value);break;}
        case 20:pc+=sbx;break;
        case 21:case 22:case 23:if((op===21?rk(b)===rk(c):op===22?rk(b)<rk(c):rk(b)<=rk(c))!==!!a)pc++;break;
        case 24:if(truth(get(b))===!!c)set(a,get(b));else pc++;break;
        case 25:case 26:{
          const end=b?a+b:top,params=[];for(let i=a+1;i<end;i++)params.push(get(i));
          if(get(a)==null)fail('未实现的脚本函数 '+(cell(a).name||'?')+'，'+f.source+' PC='+String(pc-1));
          const result=await this.call(get(a),params,work);if(op===26)return result;
          const n=c?c-1:result.length;for(let i=0;i<n;i++)set(a+i,result[i]);top=a+n;break;
        }
        case 27:{const result=[];for(let i=a;i<(b?a+b-1:top);i++)result.push(get(i));return result;}
        case 28:{const step=get(a+2),v=(get(a)+step)|0;set(a,v);if(step>0?v<=get(a+1):v>=get(a+1))pc+=sbx;break;}
        case 29:{const values=await this.call(get(a),[get(a+1),get(a+2)],work);for(let i=0;i<=c;i++)set(a+2+i,values[i]);if(get(a+2)===null)pc++;break;}
        case 30:{if(get(a) instanceof Map){const t=get(a),iterator=t.entries();set(a+1,t);set(a,function(this: ScriptContext){for(;;){this.spend(1);const item=iterator.next();if(item.done)return [null];if(item.value[1]!=null)return item.value;}});}pc+=sbx;break;}
        case 31:case 32:{const t=table(get(a)),n=op===31?bx%32+1:top-a-1,start=bx-bx%32;for(let i=1;i<=n;i++)put(t,start+i,get(a+i));break;}
        case 33:for(let i=a;i<f.stack;i++)R[i]={value:R[i].value};break;
        case 34:{const child=f.children[bx];if(!child)fail('函数索引越界');const refs=[];for(let i=0;i<child.nups;i++){const ins=f.code[pc++],kind=ins&63,index=ins>>>15&511;if(kind===0)refs.push(cell(index));else if(kind===4&&up[index])refs.push(up[index]);else fail('闭包绑定无效');}set(a,{proto:child,up:refs});break;}
        case 35:case 36:case 37:case 38:{
          const x=rk(b),y=op===35?0:rk(c);
          if(typeof x!=="number"||typeof y!=="number")fail("位运算操作数无效");
          set(a,op===35?~x:op===36?x&y:op===37?x|y:x^y);break;
        }
        default:fail('尚未实现字节码指令 '+op);
      }
      if(pc<0||pc>f.code.length)fail('跳转越界');
    }return fail('函数缺少返回指令');}catch(error){throw new Error(((error instanceof Error ? error.message : String(error))||error)+'（'+f.source+' PC='+String(pc-1)+'）',{cause:error});}finally{work.depth--;}
  }
}
