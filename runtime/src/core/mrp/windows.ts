// SPDX-License-Identifier: MIT
import {MrpDialog} from './dialog.js';
import type {MrpVM} from './vm.js';

type DialogKind='dialog'|'text';
type Layer=MrpDialog|{kind:'menu'|'window';id:number};
const maxDialogs=16,maxWindows=16;
function valid(kind:DialogKind,type:number){
  return Number.isInteger(type)&&type>=0&&(type<=2||(kind==='dialog'&&type===100));
}

// Dialogs, text, menus and guest-rendered windows share one focus order.
// Network confirmation and the host editor remain above this stack.
export class MrpWindows {
  private layers:Layer[]=[];
  private next=1;
  get top(){return this.layers.at(-1);}
  get dialog(){const top=this.top;return top instanceof MrpDialog?top:undefined;}
  get menu(){return this.top?.kind==='menu'?this.top.id:undefined;}
  clear(){this.layers=[];}
  private focus(vm:MrpVM,layer:Layer){
    this.dialog?.cancelPress();
    vm.menus.cancelPress();
    this.layers.push(layer);
    vm.redraw();
  }
  showMenu(vm:MrpVM,id:number){
    this.layers=this.layers.filter(layer=>layer.kind!=='menu'||layer.id!==id);
    this.focus(vm,{kind:'menu',id});
  }
  create(vm:MrpVM){
    if(vm.stopped||this.next>0x7fffffff||this.layers.filter(layer=>layer.kind==='window').length>=maxWindows)return -1;
    const id=this.next++;
    this.focus(vm,{kind:'window',id});
    return id;
  }
  canOpen(vm:MrpVM,kind:DialogKind,type:number){
    return !vm.stopped&&!!vm.host.text&&valid(kind,type)&&this.next<=0x7fffffff&&
      this.layers.filter(layer=>layer instanceof MrpDialog).length<maxDialogs;
  }
  open(vm:MrpVM,kind:DialogKind,title:string,text:string,type:number){
    if(!this.canOpen(vm,kind,type))return -1;
    const dialog=new MrpDialog(this.next++,type,kind);
    dialog.update(vm,title,text,false);
    this.focus(vm,dialog);
    return dialog.id;
  }
  refresh(vm:MrpVM,kind:DialogKind,id:number,title:number,text:number,type:number){
    const index=this.layers.findIndex(layer=>layer.kind===kind&&layer.id===id);
    const old=this.layers[index];
    if(!(old instanceof MrpDialog))return -1;
    if(kind==='text')type=old.type;
    if(!valid(kind,type))return -1;
    const dialog=new MrpDialog(id,type,kind);
    dialog.update(vm,vm.string(title,true),vm.string(text,true),false);
    this.layers[index]=dialog;
    if(this.top===dialog)vm.redraw();
    return 0;
  }
  release(vm:MrpVM,kind:Layer['kind'],id:number){
    const index=this.layers.findIndex(layer=>layer.kind===kind&&layer.id===id);
    if(index<0)return -1;
    this.layers.splice(index,1);
    if(index===this.layers.length){
      vm.menus.cancelPress();
      vm.redraw();
    }
    return 0;
  }
}
