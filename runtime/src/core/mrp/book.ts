// SPDX-License-Identifier: MIT
import {binaryBytes} from './script.js';
import type {MrpVM} from './vm.js';

// Only the explicitly free, self-contained format can be read without
// the optional handset reader. A missing price is not a zero price.
export function freeBook(files:ReadonlyMap<string,Uint8Array>,globals:ReadonlyMap<string,unknown>){
  const name=globals.get('book'),notice=globals.get('o_FACE_TEXT2');
  if(typeof name!=='string'||!/^\w{1,48}\.con$/.test(name)||typeof notice!=='string'||notice.length>4096||
     globals.get('g_PAY_MONEY')!==0||globals.has('o_PAYMENT')||globals.has('o_PAYMENT_WAY')||
     globals.has('o_PAYMENT_OUT')||files.size!==3||!files.has('start.mr'))return;
  const menu='menu_'+name.slice(0,-4)+'.txt',index=files.get(menu),book=files.get(name);
  if(globals.get('menus')!==menu||!index||!book||index.length>16384||book.length>512*1024)return;
  const gbk=new TextDecoder('gbk');
  if(!gbk.decode(binaryBytes(notice)).startsWith('免费。您可免费下载'))return;
  const lines=gbk.decode(index).split('\r\n'),title=lines[1];
  if(!title||title.length>80||lines[0]!=='[win]'||lines[2]!=='[/win]'||lines[4]!=='['+title+']')return;
  const ids=lines.filter(line=>/^\|\d{3}\|$/.test(line));
  const chunks=gbk.decode(book).trimEnd().split('\f');
  if(!ids.length||ids.length>128||chunks.shift()!==''||chunks.length!==ids.length)return;
  const chapters=[];
  for(const [i,chunk] of chunks.entries()){
    const match=/^(\|\d{3}\|)\r\n([^\r\n]{1,80})\r\n/.exec(chunk);
    if(!match||match[1]!==ids[i]||ids[i]!=='|'+String(i+1).padStart(3,'0')+'|')return;
    const text=chunk.slice(match[0].length).trim();
    if(!text||text.length>32768||chunk.includes('\0')||chunk.includes('\ufffd'))return;
    chapters.push({title:match[2],text});
  }
  return {title,chapters};
}

export function openFreeBook(vm:MrpVM){
  const timers=vm.scriptTimers,g=vm.script.globals;
  if(!vm.host.text||vm.stopped||vm.package.duplicates.size||g.get('err')!==1||
     timers?.size!==1||timers.get(0)?.callback!=='quit')return;
  const book=freeBook(vm.package.files,g);
  if(!book)return;
  const id=vm.menus.create('内置阅读器 · '+book.title,book.chapters.length);
  if(id<0)return;
  book.chapters.forEach(({title},index)=>vm.menus.setItem(id,title,index));
  timers.delete(0);
  vm.menus.show(vm,id);
  let dialog:number|undefined;
  return (type:number,index:number)=>{
    if(type===6 && dialog!==undefined){
      vm.closeDialog('text',dialog);
      dialog=undefined;
    }else if(type===4 && dialog===undefined && book.chapters[index]){
      const {title,text}=book.chapters[index];
      dialog=vm.openDialog('text',title,text,1);
    }else if(type===5 && dialog===undefined){
      vm.menus.release(vm,id);
      vm.stop();
      vm.host.exited?.({reason:'script_exit',status:0});
    }
  };
}
