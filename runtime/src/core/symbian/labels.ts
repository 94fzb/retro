import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {ScreenFonts} from './fonts';
import type {S60Link} from './linker';
import type {TextBlock} from './bitmap-text';
import {logicalColor} from './skins';

interface Label {ptr:number;capacity:number;alignment:number;margin:number;solid?:boolean}

// EIKLABEL.H and EIKLABEL.CPP. Text(), Font(), NumberOfLines() and the
// underline/strike getters are inline. The EABI label data starts after
// CEikBorderedControl, at +100. Text is an owned HBufC, not a TPtrC.
export class Labels {
  private table=0;
  private readonly labels=new Map<number,Label>();
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,
    private readonly fonts:ScreenFonts,private readonly allocate:(n:number)=>number,
    private readonly free:(ptr:number)=>void,private readonly virtual:S60Link['virtual'],
    private readonly cone:(ordinal:number,ptr:number,other?:number)=>number|undefined){}

  has(a:number){return this.labels.has(a);}

  create(a:number){
    if(this.labels.size>=512||this.labels.has(a))throw Error('S60 文本标签数量无效');
    const {cpu}=this;
    cpu.range(a,132);
    if(!this.table){
      this.table=this.allocate(48*4);
      for(let i=0;i<48;i++)cpu.u32(this.table+4*i,this.virtual('CEikLabel',i));
    }
    this.cone(64,a);
    cpu.u32(a,this.table);
    cpu.u32(a+100,0);
    cpu.u32(a+104,this.fonts.systemFont(16));
    cpu.u16(a+108,8<<8); // EUseLogicalToVisualConversion
    cpu.u32(a+112,0);
    cpu.u32(a+116,0);
    this.labels.set(a,{ptr:0,capacity:0,alignment:0,margin:0});
    return a;
  }

  private resize(a:number,buffer:Label,capacity:number){
    if(capacity>65536)throw Error('S60 文本标签过长');
    const ptr=this.allocate(4+2*capacity);
    const length=buffer.ptr?Math.min(capacity,this.cpu.u32(buffer.ptr)):0;
    this.cpu.u32(ptr,length);
    if(length)this.cpu.write(ptr+4,this.cpu.read(buffer.ptr+4,length*2));
    if(buffer.ptr)this.free(buffer.ptr);
    this.cpu.u32(a+100,ptr);
    buffer.ptr=ptr;buffer.capacity=capacity;
  }

  setText(a:number,text:string){
    const buffer=this.labels.get(a);
    if(!buffer)return;
    const {cpu}=this,flags=cpu.u16(a+108)&0xff00;
    if(!buffer.ptr||buffer.capacity<text.length){
      if(flags&0x4000)throw Error('S60 文本标签超过预留长度');
      this.resize(a,buffer,text.length);
    }
    let lines=1;
    cpu.u32(buffer.ptr,text.length);
    for(let i=0;i<text.length;i++){
      cpu.u16(buffer.ptr+4+2*i,text.charCodeAt(i));
      if(text[i]==='\n'&&i+1<text.length)lines++;
    }
    cpu.u16(a+108,flags|(lines&255));
    return 0;
  }

  destroy(a:number,deleting:boolean){
    const buffer=this.labels.get(a);
    if(!buffer)return;
    this.labels.delete(a);
    if(buffer.ptr)this.free(buffer.ptr);
    return this.cone(deleting?66:67,a);
  }

  layout(a:number,dimmed=false,colors?:ReadonlyMap<number,number>):TextBlock|undefined{
    const label=this.labels.get(a);
    if(!label)return;
    const {cpu}=this,flags=cpu.u16(a+108),font=this.fonts.fontAt(cpu.u32(a+104));
    if(!font)return;
    const {alignment,margin}=label,horizontal=alignment&3,vertical=(alignment>>4)&3;
    if(horizontal>2||vertical>2)return;
    const text=label.ptr?this.fonts.readText(label.ptr):'';
    const lines=text.replace(/\n$/,'').split('\n'),gap=cpu.u32(a+112)|0;
    if(lines.length>255)throw Error('S60 文本标签行数超限');
    const height=2*margin+lines.length*font.height+(lines.length-1)*gap;
    // GULCOLOR.H: label text, emphasis, dimmed text, partial/full highlight.
    const color=(id:number)=>colors?.get(id)??logicalColor(id);
    const emphasis=flags&0x3000;
    const pen=color(emphasis?55:dimmed?56:54);
    const background=(label.solid??!!emphasis)?color(emphasis?emphasis===0x2000?58:57:dimmed?8:2):undefined;
    return {lines,font,height,gap,margin,horizontal,vertical,pen,background,
      underline:!!(flags&0x200),strike:!!(flags&0x400)};
  }

  call(n:number,a:number,b:number){
    const {cpu}=this;
    if(n===1135||n===1136)return this.create(a);
    if(n===1116){ // MinimumSize returns TSize through the hidden first parameter.
      const layout=this.layout(b);
      if(!layout)return;
      let width=0;
      for(const line of layout.lines)width=Math.max(width,Math.round(this.fonts.measure(layout.font,line).width));
      cpu.u32(a,width+2*layout.margin);cpu.u32(a+4,layout.height);
      cpu.write(b+28,cpu.read(a,8));
      return a;
    }
    const buffer=this.labels.get(a);
    if(!buffer)return;
    const flags=cpu.u16(a+108);
    switch(n){
      case 618:buffer.alignment=b;return 0;
      case 619:buffer.margin=(b<<24)>>24;return 0;
      case 1117:cpu.u16(a+108,(flags&~0x3000)|((b&0x30)<<8));return 0;
      case 1118:if(b>1)return;buffer.solid=!!b;return 0;
      case 1130:buffer.solid=undefined;return 0;
      case 1119:case 1120:case 1131:{
        const mask=n===1119?0x200:n===1120?0x400:0x800;
        cpu.u16(a+108,b?flags|mask:flags&~mask);
        return 0;
      }
      case 1128:
        this.resize(a,buffer,b);
        cpu.u16(a+108,flags|0x4000);cpu.u32(a+116,b);return 0;
      case 1129:cpu.u32(a+112,b);return 0;
      case 1132:cpu.u32(a+104,b);return 0;
      case 1134:return this.setText(a,this.des.read16(b));
      case 1137:case 1138:case 1139:return this.destroy(a,n===1137);
      case 1500:return cpu.u32(a+116);
      case 1502:return cpu.u32(a+112);
      case 1503:return Number(!!(flags&0x800));
    }
  }
}
