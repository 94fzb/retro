import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {S60Link} from './linker';
import {copyTextFormat} from './text-formats';

// S60 EABI: ETEXTU.DEF, TXTETEXT.H, TXTGLOBL.H, TXTRICH.H. Document
// positions and lengths count UTF-16 code units. The implicit last paragraph
// delimiter is visible to Read(), but excluded from Extract and DocumentLength.
const end='\u2029',pictureChar='\ufffc',maxUnits=1024*1024;
type Kind='plain'|'global'|'rich';
interface Picture {ptr:number;header:Uint8Array}
interface Style {data:Uint8Array;mask:number}
interface Run {start:number;stop:number;style:Style}
interface Document {
  kind:Kind;
  address:number;
  segment:number;
  text:string;
  view:number;
  indexed:boolean;
  pictures:Map<number,Picture>;
  runs:Run[];
  paragraphs:Map<number,Style>;
  pending?:{pos:number;style:Style};
}

// Both editor-owned and independent documents return a borrowed TPtrC16
// with an implicit final paragraph separator. Its lifetime ends on edit.
export function readDocumentView(cpu:ArmCpu,des:Descriptors,allocate:(size:number)=>number,
    doc:Pick<Document,'view'|'text'|'segment'>,out:number,pos:number,length=doc.text.length+1){
  if(pos>doc.text.length||length>0x7fffffff)throw Error('S60 文本读取范围无效');
  cpu.range(out,8);
  if(!doc.view){
    const size=doc.text.length+1;
    doc.view=allocate(8+size*2);
    des.initBuf16(doc.view,size);
    des.write16(doc.view,doc.text+end);
  }
  const limit=doc.segment?doc.segment-pos%doc.segment:length;
  cpu.u32(out,0x10000000|Math.min(length,limit,doc.text.length+1-pos));
  cpu.u32(out+4,doc.view+8+pos*2);
  return out;
}

// CEditableText inherits the three CBase virtual slots. Return-by-value
// descriptors and structs have a hidden destination before the this pointer.
const primary=new Map([
  [7,31],[8,33],[9,34],[10,32],[11,219],[12,220],[13,221],[14,222],
  [17,226],[18,206],[19,205],[20,208],[24,97],[28,210],[29,214],[30,202],
]);
const layout=[240,241,243,245,244,238,239,60,57];
const format=[237,56,236,55];

/** Host-side text backing, with guest-owned format layers and stable TPtrC
 * views until the next edit. Layer creation and masks live in TextFormats. */
export class EText {
  private docs=new Map<number,Document>();
  private tables=new Map<number,number>();
  private ownedPictures=new Set<number>();
  private remaining=64*1024*1024;
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,
              private readonly allocate:(bytes:number)=>number,private readonly free:(ptr:number)=>void,
              private readonly virtual:S60Link['virtual'],
              private readonly invoke?:(address:number,...args:number[])=>Promise<number>){}

  text(address:number){return this.docs.get(address)?.text;}

  private table(start:number,count:number){
    let table=this.tables.get(start);
    if(!table){
      table=this.allocate(count*4);
      for(let i=0;i<count;i++)this.cpu.u32(table+4*i,this.virtual('CNativeText',start+i));
      this.tables.set(start,table);
    }
    return table;
  }
  private create(kind:Kind,storage:number,granularity:number,para=0,char=0,paraType=1){
    if(storage>1||!granularity||granularity>maxUnits)return;
    if(kind!=='plain'&&(!para||!char))return;
    if(this.docs.size>=256)throw Error('S60 文本文档过多');
    const size=kind==='plain'?32:kind==='global'?52:80;
    const ptr=this.allocate(size);
    const {cpu}=this;
    cpu.fill(ptr,0,size);
    cpu.u32(ptr,this.table(0,48));
    if(kind!=='plain'){
      // The non-virtual thunks in ETEXTU.DEF adjust MLayDoc and MFormatText
      // by 32 and 36 bytes respectively. Neither owns the format layers.
      cpu.u32(ptr+32,this.table(64,10));
      cpu.u32(ptr+36,this.table(80,4));
      cpu.u32(ptr+40,para);
      cpu.u32(ptr+44,char);
      if(kind==='rich'&&!paraType)cpu.u32(ptr+60,2); // KParaTypeIsSingle
    }
    this.docs.set(ptr,{kind,address:ptr,segment:storage?granularity:0,text:'',view:0,indexed:false,
      pictures:new Map(),runs:[],paragraphs:new Map()});
    return ptr;
  }

  private charge(units:number){
    this.remaining-=units;
    if(this.remaining<0)throw Error('S60 文本操作超过预算');
  }
  private styleAt(doc:Document,pos:number){
    this.charge(doc.runs.length);
    return doc.runs.find(run=>run.start<=pos&&pos<run.stop)?.style;
  }

  // Keep disjoint UTF-16 runs, including a styled implicit delimiter.
  // Immutable snapshots belong to this document, never to the caller.
  private spliceRuns(doc:Document,pos:number,count:number,length:number,style?:Style){
    this.charge(doc.runs.length+length);
    const runs:Run[]=[];
    const delta=length-count;
    for(const {start,stop,style} of doc.runs){
      if(start<pos)runs.push({start,stop:Math.min(pos,stop),style});
      if(stop>pos+count)runs.push({start:Math.max(start,pos+count)+delta,stop:stop+delta,style});
    }
    if(style&&length)runs.push({start:pos,stop:pos+length,style});
    if(runs.length>4096)throw Error('S60 文本格式段过多');
    doc.runs=runs;
  }

  private edit(doc:Document,pos:number,count:number,insert:string,header?:Picture){
    if(pos+count>doc.text.length)throw Error('S60 文本编辑范围无效');
    const size=doc.text.length-count+insert.length;
    if(size>maxUnits)throw Error('S60 文档过长');
    this.charge(size+count+doc.pictures.size);
    if(insert.length&&doc.pending&&doc.pending.pos!==pos)throw Error('S60 文本格式插入位置不符');
    if(doc.runs.length||doc.pending){
      const prior=pos&&doc.text[pos-1]!==end?pos-1:pos;
      this.spliceRuns(doc,pos,count,insert.length,doc.pending?.style??this.styleAt(doc,prior));
      doc.pending=undefined;
    }
    if(doc.paragraphs.size){
      this.charge(doc.paragraphs.size);
      const paragraphs=new Map<number,Style>();
      for(const [at,style] of doc.paragraphs){
        if(at<pos)paragraphs.set(at,style);
        else if(at>=pos+count)paragraphs.set(at-count+insert.length,style);
      }
      doc.paragraphs=paragraphs;
    }
    const removed:Picture[]=[],pictures=new Map<number,Picture>();
    for(const [at,picture] of doc.pictures){
      if(at<pos)pictures.set(at,picture);
      else if(at<pos+count)removed.push(picture);
      else pictures.set(at-count+insert.length,picture);
    }
    if(header){
      this.ownedPictures.add(header.ptr);
      pictures.set(pos,header);
      doc.indexed=true;
    }
    // CRichText without a markup index takes the plain-text deletion path,
    // which never requests paragraph reformatting even for a separator.
    const merged=doc.indexed&&pos>0&&doc.text[pos-1]!==end&&
      doc.text.slice(pos,pos+count).includes(end);
    doc.pictures=pictures;
    doc.text=doc.text.slice(0,pos)+insert+doc.text.slice(pos+count);
    if(doc.view)this.free(doc.view);
    doc.view=0;
    this.cpu.u32(doc.address+4,1); // CEditableText::HasChanged is inline.
    const result=Number(merged);
    return removed.length?this.disposePictures(removed,result):result;
  }
  private async disposePictures(pictures:Picture[],result:number){
    for(const {ptr} of pictures){
      await this.invoke!(this.cpu.u32(this.cpu.u32(ptr)+4),ptr);
      this.ownedPictures.delete(ptr);
    }
    return result;
  }
  private destroy(doc:Document,deleting:boolean){
    const {address,view,pictures}=doc;
    this.docs.delete(address);
    if(view)this.free(view);
    if(deleting)this.free(address);
    return pictures.size?this.disposePictures([...pictures.values()],address):address;
  }
  private read(doc:Document,out:number,pos:number,length=doc.text.length+1){
    return readDocumentView(this.cpu,this.des,this.allocate,doc,out,pos,length);
  }
  private paragraph(doc:Document,n:number,ref:number,number:number){
    const {text}=doc;
    this.charge(text.length);
    if(n===210||n===312){
      let start=0;
      for(let i=0;i<number;i++){
        start=text.indexOf(end,start)+1;
        if(!start)return -1;
      }
      const stop=text.indexOf(end,start);
      this.cpu.u32(ref,(stop===-1?text.length:stop)-start+1);
      return start;
    }
    const count=n===206||n===303;
    const pos=count?text.length:this.cpu.u32(ref);
    if(pos>text.length)throw Error('S60 段落位置无效');
    let index=0,start=0;
    for(let i=0;i<pos;i++)if(text[i]===end){start=i+1;index++;}
    if(count)return index+1;
    this.cpu.u32(ref,start);
    return n===208||n===241?pos-start:index;
  }

  // CParaFormat owns its tab list, border array and bullet. Only scalar
  // formats can be copied or destroyed here; never alias a guest allocation.
  private scalar(ptr:number){
    return !this.cpu.u32(ptr+4)&&!this.cpu.u32(ptr+8)&&!this.cpu.u32(ptr+84);
  }
  private paraFormat(n:number,a:number,b:number){
    const {cpu}=this;
    if(n===73||n===74||n===82||n===83){
      if(n===73&&!this.scalar(a))return;
      const ptr=n<=74?this.allocate(92):a;
      cpu.fill(ptr,0,92);
      cpu.u32(ptr,this.table(96,3));
      if(n===73)cpu.write(ptr+12,cpu.read(a+12,80));
      else this.paraFormat(72,ptr,0);
      return ptr;
    }
    if(n===72||n===78){
      if(n===78&&!this.scalar(a))return;
      cpu.fill(a+12,0,72);
      cpu.u32(a+12,0xffffffff);
      cpu.u32(a+16,0xff000000); // logical system background
      cpu.u32(a+40,4);         // EUnspecifiedAlign
      cpu.u32(a+44,200);       // line spacing in twips
      cpu.u32(a+76,1);         // wrap
      cpu.u32(a+88,360);       // default tab width
      return 0;
    }
    if(n===75&&this.scalar(a)&&this.scalar(b)){
      cpu.write(a+12,cpu.read(b+12,80));
      return 0;
    }
    if(n===79&&this.scalar(a))return 0;
    if(n>=84&&n<=86&&this.scalar(a)){
      if(n===84)this.free(a);
      return a;
    }
  }
  private copyFormat(doc:Document,out:number,paragraph:boolean,pos=0){
    // TextFormats stores an unowned vtable pointer followed by the format.
    const layer=this.cpu.u32(doc.address+(paragraph?40:44));
    const offset=paragraph?12:0,size=paragraph?92:112;
    if(paragraph&&(!this.scalar(layer+4)||!this.scalar(out)))return false;
    this.cpu.write(out+offset,this.cpu.read(layer+4+offset,size-offset));
    const style=paragraph?doc.paragraphs.size&&doc.paragraphs.get(this.delimiter(doc,pos)):this.styleAt(doc,pos);
    if(style)copyTextFormat(this.cpu.read(out,size),style.data,paragraph,style.mask);
    return true;
  }

  private delimiter(doc:Document,pos:number){
    this.charge(doc.text.length-pos);
    const at=doc.text.indexOf(end,pos);
    return at<0?doc.text.length:at;
  }

  call(library:string,n:number):number|undefined|Promise<number>{
    const {cpu,des}=this;
    let a=cpu.reg(0);
    const b=cpu.reg(1),c=cpu.reg(2),d=cpu.reg(3);
    if(library==='CNativeText'){
      if(n===96||n===97){
        if(cpu.u32(a)===this.tables.get(96))return this.paraFormat(n===97?84:85,a,0);
        return;
      }
      if(n===0||n===1){
        const doc=this.docs.get(a);
        if(doc)return this.destroy(doc,n===1);
        return;
      }
      if(n>=80){a-=36;n=format[n-80];}
      else if(n>=64){a-=32;n=layout[n-64];}
      else if(n>=33&&n<=41)n=layout[n-33];
      else if(n>=42&&n<=45)n=format[n-42];
      else n=primary.get(n)??-1;
    }else if(library!=='etext.dll')return;
    else{
      if(n===29)return this.create('plain',a,b);
      if(n===61)return this.create('global',c,d,a,b);
      if(n>=72&&n<=86)return this.paraFormat(n,a,b);
      if(n===111){cpu.u32(a,0);return 0;}
      if(n===178&&cpu.argument(4)<=1)return this.create('rich',c,d,a,b,cpu.argument(4));
      if(n>=348&&n<=360){
        a-=32;
        n=[57,60,238,239,240,241,243,244,245,305,314,316,325][n-348];
      }else if(n>=365&&n<=368){
        a-=36;
        n=[236,237,299,302][n-365];
      }
    }
    const indirect=n===219||n===220||n===202||n===295||n===301;
    const doc=this.docs.get(indirect?b:a);
    if(!doc)return;
    // MFormatText::ApplyParaFormatL is overridden by CRichText. A direct
    // CGlobalText #56 call would instead mutate the shared format layer.
    if(library==='CNativeText'&&n===56&&doc.kind==='rich')n=154;
    if(doc.kind!=='rich'&&(n>=142&&n<=193||n>=294&&n<=325))return;
    if(doc.kind==='plain'&&(n>=57&&n<=69||n>=236&&n<=245))return;
    const {text,pictures}=doc;
    switch(n){
      case 38:case 39:case 40:case 67:case 68:case 69:case 191:case 192:case 193:
        return this.destroy(doc,n===38||n===67||n===191);
      case 58:case 59:
        if(!b)return;
        cpu.u32(a+(n===58?44:40),b);cpu.u32(a+4,1);return 0;
      case 31:case 182:
        doc.indexed=false;
        doc.runs=[];doc.pending=undefined;doc.paragraphs.clear();
        return this.edit(doc,0,text.length,'');
      case 32:case 183:return this.edit(doc,b,c,'');
      case 152:
        if(b>maxUnits-text.length)throw Error('S60 文档过长');
        return this.edit(doc,text.length,0,end.repeat(b));
      case 33:case 185:{
        const char=cpu.u32(c);
        if(char>0x10ffff||doc.kind==='rich'&&char===0xfffc)return;
        return this.edit(doc,b,0,String.fromCodePoint(char));
      }
      case 34:case 35:case 186:case 188:
        if(des.source(c,2).length>maxUnits-text.length)throw Error('S60 文档过长');
        return this.edit(doc,b,0,des.read16(c));
      case 97:case 146:cpu.u32(a+4,b);return 0;
      case 163:{
        if(b>text.length)return;
        const pic=pictures.get(b);
        if(!pic)return 0;
        pictures.delete(b);
        this.ownedPictures.delete(pic.ptr);
        return this.edit(doc,b,1,'');
      }
      case 154:{ // MFormatText::ApplyParaFormatL on a CRichText
        if(!this.scalar(b)||d>text.length)return;
        const length=cpu.argument(4),stop=this.delimiter(doc,d),mask=cpu.u32(c);
        // One complete or partial paragraph. Do not copy dynamic attributes.
        if(d+length>stop+1||mask&(31<<17))return;
        if(!doc.paragraphs.has(stop)&&doc.paragraphs.size>=4096)throw Error('S60 段落格式过多');
        const prior=doc.paragraphs.get(stop);
        const data=prior?.data.slice()??new Uint8Array(92);
        copyTextFormat(data,cpu.read(b,92),true,mask);
        doc.paragraphs.set(stop,{data,mask:mask|(prior?.mask??0)});
        doc.indexed=true;cpu.u32(a+4,1);
        return 0;
      }
      case 164:{ // TXTRICH.CPP SetInsertCharFormatL
        if(d>text.length||doc.pending&&doc.pending.pos!==d)return;
        const prior=doc.pending?.style??this.styleAt(doc,d);
        const data=prior?.data.slice()??new Uint8Array(112),mask=cpu.u32(c);
        copyTextFormat(data,cpu.read(b,112),false,mask);
        const style={data,mask:mask|(prior?.mask??0)};
        if(d===text.length||text[d]===end)this.spliceRuns(doc,d,1,1,style);
        doc.pending={pos:d,style};
        doc.indexed=true;cpu.u32(a+4,1);
        return 0;
      }
      case 168:
        if(doc.pending){doc.pending=undefined;cpu.u32(a+4,1);}
        return 0;
      case 184:{
        if(!this.invoke||this.ownedPictures.size>=1024)return;
        const ptr=cpu.u32(c);
        if(!ptr||ptr&3||this.ownedPictures.has(ptr))return; // no deferred streams
        cpu.range(cpu.u32(ptr),8);
        return this.edit(doc,b,0,pictureChar,{ptr,header:cpu.read(c,16).slice()});
      }
      case 194:return 0; // No fields can be created through this subset.
      case 202:case 295:
        cpu.fill(a,0,12);cpu.u32(a+4,pictures.size);return a;
      case 205:case 240:return text.length;
      case 206:case 208:case 210:case 214:case 241:case 303:case 312:case 318:
        return this.paragraph(doc,n,b,c);
      case 219:case 220:return this.read(doc,a,c,n===220?d:undefined);
      case 221:case 222:{
        const count=n===221?text.length-c:d;
        if(c>text.length||count>cpu.u32(b+4))throw Error('S60 文本提取范围无效');
        des.write16(b,text.slice(c,c+count));return 0;
      }
      case 226:
        this.charge(text.length);
        return text.match(/[^\p{Z}\t\f]+/gu)?.length??0;
      case 57:case 60:return 0; // CGlobalText does not expose paragraph labels.
      case 236:case 237:case 299:case 302:
        if(d>text.length)return;
        // Do not report uniform attributes across different local runs.
        if((n===236||n===299)&&doc.runs.length){
          const length=cpu.argument(4);
          this.charge(doc.runs.length);
          if(doc.runs.some(({start,stop})=>start>d&&start<d+length||stop>d&&stop<d+length))return;
        }
        if((n===237||n===302)&&doc.paragraphs.size&&d+cpu.argument(4)>this.delimiter(doc,d)+1)return;
        if(!this.copyFormat(doc,b,n===237||n===302,d))return;
        cpu.u32(c,0);
        return 0;
      case 238:case 305:return b<=text.length?pictures.get(b)?.ptr??0:undefined;
      case 243:case 314:
        if(c<=text.length&&this.copyFormat(doc,b,true,c))return 0;
        return;
      case 244:case 316:{
        if(c>text.length)return;
        const pic=pictures.get(c);
        if(!pic)return -1;
        cpu.write(b,pic.header.subarray(8));
        return 0;
      }
      case 245:case 325:{
        if(d>text.length||!this.copyFormat(doc,c,false,d))return;
        let count=text.length+1-d;
        for(const {start,stop} of doc.runs)if(stop>d)count=Math.min(count,(start>d?start:stop)-d);
        for(const pos of pictures.keys())if(pos>=d)count=Math.min(count,pos===d?1:pos-d);
        this.read(doc,b,d,count);
        return 0;
      }
      case 294:return pictures.size;
      case 300:return Number(pictures.size!==0);
      case 301:{
        if(c>text.length)return;
        const pic=pictures.get(c);
        if(pic)cpu.write(a,pic.header);
        else cpu.fill(a,0,16);
        return a;
      }
    }
  }
}
