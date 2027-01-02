// SPDX-License-Identifier: MIT
import type {ScriptContext} from './script.js';

// MR strings map each byte to one JS code unit, including NUL and GBK bytes.
// Lua's '-' repeats the preceding item as few times as the suffix permits.
// Use one row of match ends instead of backtracking over guest patterns.
export function scriptFind(this:ScriptContext, text:string, pattern:string, start=1, plain=false) {
  if(typeof text!=='string'||typeof pattern!=='string'||!Number.isInteger(start))
    throw Error('MRP 字符串查找参数无效');
  const pos=Math.max(0,start<0?text.length+start:start-1);
  if(pos>text.length)return [null];
  const length=text.length-pos;
  this.spend(1+Math.ceil(pattern.length/16));
  // MR readers use unpaired square brackets as markup delimiters.
  const bracket=pattern.indexOf('[');
  if(plain||pattern.startsWith('[/')||pattern.length===1||(bracket<0&&pattern.endsWith(']'))||(!/[.()%*+?^$-]/.test(pattern)&&(bracket<0||pattern.indexOf(']',bracket+1)<0))){
    const index=text.indexOf(pattern,pos);
    this.spend(Math.ceil(((index<0?text.length:index+pattern.length)-pos)/32));
    return index<0?[null]:[index+1,index+pattern.length];
  }
  if(/^\.[a-zA-Z0-9_]+$/.test(pattern)){
    const index=text.indexOf(pattern.slice(1),pos+1);
    this.spend(Math.ceil(((index<0?text.length:index+pattern.length-1)-pos)/32));
    return index<0?[null]:[index,index+pattern.length-1];
  }
  // Account for the scan before allocating a row or building pattern items.
  // Each item consumes one or two bytes, so this also bounds temporary memory.
  this.spend(Math.ceil((length+1)*(pattern.length+1)/16)+pattern.length);
  const items:{byte:string;minimal:boolean}[]=[];
  for(let i=0;i<pattern.length;i++){
    const ch=pattern[i];
    if('()%*+?^$['.includes(ch))throw Error('MRP 尚未支持此字符串模式');
    const minimal=pattern[i+1]==='-';
    items.push({byte:ch,minimal});
    if(minimal)i++;
  }
  const ends=new Int32Array(length+1);
  for(let j=0;j<=length;j++)ends[j]=pos+j;
  for(let i=items.length-1;i>=0;i--){
    const {byte,minimal}=items[i];
    if(minimal){
      for(let j=length-1;j>=0;j--)
        if(ends[j]===-1&&(byte==='.'||byte===text[pos+j]))ends[j]=ends[j+1];
    }else{
      for(let j=0;j<length;j++)ends[j]=byte==='.'||byte===text[pos+j]?ends[j+1]:-1;
      ends[length]=-1;
    }
  }
  for(let j=0;j<=length;j++)if(ends[j]!==-1)return [pos+j+1,ends[j]];
  // Older MR readers pass section names containing literal hyphens without
  // plain=true. Prefer a pattern match, then allow an exact byte sequence.
  if(pattern.includes('-')){
    const index=text.indexOf(pattern,pos);
    if(index>=0)return [index+1,index+pattern.length];
  }
  return [null];
}
