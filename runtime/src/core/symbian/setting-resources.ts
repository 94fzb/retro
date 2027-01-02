// SymbianSource/oss.FCL.sf.mw.classicui, avkon.rh (AVKON_SETTING_ITEM_LIST
// and AVKON_POPUP_SETTING_TEXTS) and uifw/AvKon/src/AknSettingItemList.cpp.
// Each input is one unpacked readResource() record. Keep links unsigned and
// let the caller resolve them only for the setting subclass being constructed.
export interface SettingItem {
  id:number;
  name:string;
  page:number;
  type:number;
  editor:number;
  associated:number;
  emptyText:string;
  compulsoryText:string;
}
export interface SettingList {
  flags:number;
  title:string;
  ordinal:number;
  items:SettingItem[];
}

const utf16=new TextDecoder('utf-16le',{fatal:true,ignoreBOM:true});

// Also used by the registration and localisable application records in appinfo.rh.
export class Reader {
  private readonly view:DataView;
  private pos=0;

  constructor(private readonly bytes:Uint8Array){
    if(bytes.length>0xffff)throw Error('S60 设置资源过长');
    this.view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
  }
  private take(size:number){
    const start=this.pos;
    if(size>this.bytes.length-start)throw Error('S60 设置资源截断');
    this.pos+=size;
    return start;
  }
  byte(){return this.bytes[this.take(1)];}
  word(){return this.view.getInt16(this.take(2),true);}
  link(){return this.view.getUint32(this.take(4),true);}
  text(){
    // TResourceReader::ReadTPtrC16: only non-empty LTEXT is aligned.
    const units=this.byte();
    if(!units)return '';
    if((this.pos&1)&&this.byte()!==0xab)throw Error('S60 设置文本对齐无效');
    const start=this.take(units*2);
    try{return utf16.decode(this.bytes.subarray(start,this.pos));}
    catch{throw Error('S60 设置文本编码无效');}
  }
  array<T>(minimum:number,read:()=>T,limit=1024){
    const count=this.word();
    if(count<0||count>limit||count*minimum>this.bytes.length-this.pos)
      throw Error('S60 设置项目数量无效');
    return Array.from({length:count},read);
  }
  done(){
    if(this.pos!==this.bytes.length)throw Error('S60 设置资源含多余数据');
  }
}

export function readSettingList(data:Uint8Array):SettingList {
  const r=new Reader(data);
  const flags=r.word(),title=r.text(),ordinal=r.word();
  const items=r.array(23,()=>{
    const id=r.word(),name=r.text(),page=r.link(),type=r.word();
    const editor=r.link(),associated=r.link(),emptyText=r.text(),compulsoryText=r.text();
    r.link(); // reserved
    return {id,name,page,type,editor,associated,emptyText,compulsoryText};
  });
  r.done();
  return {flags,title,ordinal,items};
}

/** Associated resource for enumerated and binary popups. A zero popup link
 * means there is no separate array of selection-page labels. */
export function readSettingPopup(data:Uint8Array){
  const r=new Reader(data);
  const flags=r.word(),enumerated=r.link(),popup=r.link();
  r.link(); // reserved
  r.done();
  return {flags,enumerated,popup};
}

export function readSettingValues(data:Uint8Array){
  const r=new Reader(data);
  const values=r.array(3,()=>({value:r.word(),text:r.text()}));
  r.done();
  return values;
}

export function readSettingTexts(data:Uint8Array){
  const r=new Reader(data);
  const texts=r.array(1,()=>r.text());
  r.done();
  return texts;
}

// EIKON.RH CBA / CBA_BUTTON, in left, right, middle softkey order.
// Enhanced groups and linked/long-press buttons use different record layouts.
export function readSettingButtons(data:Uint8Array){
  const r=new Reader(data);
  if(r.link()&0x08)throw Error('S60 设置暂不支持增强型软键栏'); // EEikEnhancedButtonGroup
  r.word(); // breadth
  r.link(); // related_buttons
  const buttons=r.array(9,()=>{
    if(r.byte()!==0)throw Error('S60 设置软键版本不支持');
    const id=r.word(),text=r.text();
    r.text(); // bitmap file
    r.word(); // bitmap id
    r.word(); // mask id
    return {id,text};
  },3);
  r.done();
  return buttons;
}
