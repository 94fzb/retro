// SPDX-License-Identifier: MIT
import type {ScriptContext} from './script.js';

// Runtime-local table format. Preserve numeric keys and byte strings. A length
// prefix excludes stale bytes left by shorter, non-truncating handset writes.
const prefix='MRT1:';
const scalar=(x:unknown)=>typeof x==='string'||typeof x==='boolean'||Number.isSafeInteger(x);

function store(this:ScriptContext,_options:unknown,value:unknown){
  let remaining=65520;
  const encode=(v:unknown,depth:number):unknown=>{
    const cost=typeof v==='string'?v.length+2:1;
    this.spend(cost);
    remaining-=cost;
    if(depth>16||remaining<0)throw Error('MRP 存储表过大或嵌套过深');
    if(scalar(v))return v;
    if(!(v instanceof Map))throw Error('MRP 存储类型无效');
    const entries=[];
    for(const [key,item] of v){
      if(item==null)continue;
      if(!scalar(key))throw Error('MRP 存储键无效');
      entries.push([encode(key,depth+1),encode(item,depth+1)]);
    }
    return entries;
  };
  const data=JSON.stringify(encode(value,0));
  if(data.length>65520)throw Error('MRP 存储数据超限');
  return prefix+data.length+':'+data;
}

function load(this:ScriptContext,_options:unknown,data:unknown){
  if(typeof data!=='string'||data.length>65535||!data.startsWith(prefix))return null;
  this.spend(data.length);
  const start=data.indexOf(':',prefix.length)+1;
  const size=Number(data.slice(prefix.length,start-1));
  if(!start||!Number.isInteger(size)||size<1||size>data.length-start)return null;
  const decode=(v:unknown,depth:number):unknown=>{
    if(scalar(v))return v;
    if(depth>=16||!Array.isArray(v))throw Error('MRP 存储数据无效');
    const table=new Map();
    for(const pair of v){
      if(!Array.isArray(pair)||pair.length!==2||!scalar(pair[0]))throw Error('MRP 存储项无效');
      this.put(table,pair[0],decode(pair[1],depth+1));
    }
    return table;
  };
  let parsed:unknown;
  try{parsed=JSON.parse(data.slice(start,start+size));}catch{return null;}
  return decode(parsed,0);
}

export function scriptStore(){
  return new Map([['store',store],['load',load]] as const);
}
