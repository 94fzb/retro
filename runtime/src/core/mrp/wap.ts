// SPDX-License-Identifier: MIT
import {MrpDialog} from './dialog.js';
import type {MrpVM} from './vm.js';

type Page={status:number;headers:[string,string][];bytes:Uint8Array<ArrayBuffer>};

// Consume each tag only once, including malformed pages with many unmatched
// opening tags. No DOM, stylesheet, navigation or script interpretation.
function plainMarkup(input:string) {
  const parts:string[]=[];
  let skip='',start=0;
  for(const match of input.matchAll(/<[^<>]*>/g)){
    const tag=/^<\s*(\/?)\s*([a-z][a-z0-9]*)\b/i.exec(match[0]);
    const name=tag?.[2].toLowerCase();
    if(!skip){
      parts.push(input.slice(start,match.index),name&&/^(br|p|div|tr|h[1-6])$/.test(name)?'\n':' ');
      if((name==='script'||name==='style')&&!tag?.[1])skip=name;
    }else if(tag?.[1]&&name===skip)skip='';
    start=match.index+match[0].length;
  }
  if(!skip)parts.push(input.slice(start));
  return parts.join('')
    .replace(/&(?:amp|lt|gt|quot|nbsp);/gi,s=>({'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&nbsp;':' '})[s.toLowerCase()]!)
    .replace(/[ \t]+/g,' ').replace(/\r\n?/g,'\n').replace(/\n(?: ?\n)+/g,'\n');
}

// Use a plain text handset preview. Never pass markup to the document, submit a
// form, follow a redirect or load linked resources on the user's behalf.
export function wapPageText(page:Page) {
  if(page.status<200||page.status>=300)return 'HTTP '+page.status;
  const type=page.headers.find(([name])=>name.toLowerCase()==='content-type')?.[1]||'text/plain';
  const mime=type.split(';')[0].trim().toLowerCase();
  if(!['text/html','text/plain','text/vnd.wap.wml','application/xhtml+xml','application/vnd.wap.xhtml+xml'].includes(mime))
    return '不支持此网页格式';
  const data=page.bytes.subarray(0,65536);
  const meta=mime==='text/plain'?'':new TextDecoder().decode(data.subarray(0,1024));
  const charset=/\bcharset\s*=\s*["']?([a-z0-9_-]+)/i.exec(type)?.[1]??
    /(?:<meta\b[^<>]*?\bcharset|<\?xml\b[^<>]*?\bencoding)\s*=\s*["']?([a-z0-9_-]+)/i.exec(meta)?.[1]??'utf-8';
  let text:string;
  try{text=new TextDecoder(charset).decode(data);}catch{return '不支持此网页编码';}
  if(mime!=='text/plain')text=plainMarkup(text);
  return (text.trim()||'网页没有可显示的文字')+(page.bytes.length>65536?'\n仅显示前 64 KiB':'');
}

export class MrpWap {
  private readonly controller=new AbortController();
  private dialog=new MrpDialog(0,1);
  private pressed?:number;
  private state:'confirm'|'loading'|'reading'='confirm';
  private ready?:string;
  private constructor(private readonly url:URL){}

  static create(text:string){
    if(!/^https?:\/\/[^/?#]/i.test(text)||/[\x00-\x20\x7f\\]/.test(text))return;
    try{
      const url=new URL(text);
      if(url.username||url.password||!url.hostname)return;
      url.hash='';
      return new MrpWap(url);
    }catch{return;}
  }
  show(vm:MrpVM){
    this.dialog.update(vm,'访问网页？',this.url.origin+this.url.pathname+(this.url.search?'?…':''));
  }
  render(vm:MrpVM,rgba:Uint8ClampedArray){this.dialog.render(vm,rgba);}
  cancelPress(){this.pressed=undefined;this.dialog.cancelPress();}
  close(){this.controller.abort();this.ready=undefined;}
  tick(vm:MrpVM){
    if(this.ready===undefined)return;
    const text=this.ready;
    this.ready=undefined;this.state='reading';this.cancelPress();
    this.dialog=new MrpDialog(0,1);
    this.dialog.update(vm,'网页预览',text);
  }
  // A key held before the confirmation appeared cannot approve the URL.
  input(vm:MrpVM,event:number,a:number,b:number){
    if(event===0)this.pressed=a;
    if(event===1){
      const same=this.pressed===a;
      this.pressed=undefined;
      if(!same)return false;
    }
    const result=this.dialog.input(vm,event,a,b);
    if(result===null)return false;
    if(result!==0||this.state!=='confirm')return true;
    this.state='loading';
    this.dialog=new MrpDialog(0,2);
    this.dialog.update(vm,'访问网页','正在加载…');
    const signal=this.controller.signal;
    void Promise.resolve().then(async()=>{
      if(signal.aborted)return;
      const page=await vm.host.http({url:this.url.href,method:'GET',headers:{},signal});
      if(!signal.aborted)this.ready=wapPageText(page);
    }).catch(()=>{if(!signal.aborted)this.ready='网页加载失败';});
    return false;
  }
}
