// SPDX-License-Identifier: MIT
import {softkeyAt} from './system-screen.js';
import {lcdPageRows,type LcdPage} from '../handset/lcd-ui.js';
import type {MrpVM} from './vm.js';

const rowHeight=21;

// Keep the system text window separate from the application's RGB565 buffer.
export class MrpDialog {
  private page = 0;
  private lines: string[] = [];
  private rows = 1;
  private title = '';
  constructor(readonly id: number, readonly type: number, readonly kind: "dialog" | "text" = "text") {}
  update(vm: MrpVM, title: string, text: string, redraw=true) {
    this.title = title;
    this.page = 0;
    // Preserve the native two-pixel text inset above and below each page.
    this.rows = lcdPageRows(vm.height-4,rowHeight);
    const columns = Math.max(1, Math.floor((vm.width - 16) / 16));
    this.lines = [];
    for (const line of text.replaceAll('\r', '').split('\n')) {
      for (let i = 0; i < Math.max(1, line.length); i += columns) this.lines.push(line.slice(i, i + columns));
    }
    if(redraw)vm.redraw();
  }
  private pressed: number | null = null;
  cancelPress() {this.pressed = null;}
  input(vm: MrpVM, event: number, a: number, b: number) {
    if (event === 1) return this.key(vm, a);
    const hit = softkeyAt(vm, a, b);
    if (event === 2) this.pressed = hit;
    if (event === 12 && hit !== this.pressed) this.pressed = null;
    if (event !== 3) return null;
    const accept = hit !== null && hit === this.pressed;
    this.pressed = null;
    return accept ? this.key(vm, hit) : null;
  }
  private key(vm: MrpVM, key: number) {
    const last = Math.max(0, Math.ceil(this.lines.length / this.rows) - 1);
    if (key === 12 || key === 13) {
      this.page = Math.max(0, Math.min(last, this.page + (key === 12 ? -1 : 1)));
      vm.redraw();
    }
    if ((key === 17 || key === 20) && this.type !== 100 && this.type !== 2) return 0;
    if (key === 18 && this.type !== 100 && this.type !== 0) return 1;
    return null;
  }
  model():LcdPage {
    const first=this.page*this.rows;
    const lines=this.lines.slice(first,first+this.rows);
    const indicator=this.lines.length>this.rows?(this.page+1)+'/'+Math.ceil(this.lines.length/this.rows):undefined;
    return {
      screen:{id:this.id,kind:'alert',title:this.title,selected:-1,page:{rowHeight,indicator},
        items:lines.map((text,id)=>({id,kind:'string',label:'',text,fitPolicy:2}))},
      commands:[
        {label:this.type===100||this.type===2?'':'确定',type:4},
        {label:this.type===100||this.type===0?'':'取消',type:3},
      ],
    };
  }
}
