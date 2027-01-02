import {pending,setRequestStatus} from './request-status';
import {pixelsFromTwips,ScreenFonts} from './fonts';
import type {FixedArrays} from './fixed-arrays';
import {logicalColor,SkinContexts} from './skins';
import {AvkonDialogs} from './avkon-dialog';
import {AvkonQueries} from './avkon-query';
import {TextFormats} from './text-formats';
import {readDocumentView} from './etext';
import {Editor,EditorDisplay} from './editor-display';
import {SettingLists} from './settings';
import {OptionsMenu} from './menus';
import {SettingDisplay,type SettingFrame} from './setting-display';
import type {KeyChange,SymbianKey} from './input';
import {depths,fromRgb565,indexedColor} from './mbm';
import {Bitmaps,type BitmapMemory} from './bitmaps';
import {WindowSprites} from './window-sprites';
import {egulCall} from './egul';
import {Display,intersectRects,readPoint,readRect,type Point,type Rect,type ScreenFrame} from './display';
import type {ImagePresenter} from './image-layer';
import {DirectScreen} from './direct-screen';
import {ScreenDevices} from './screen-device';
import {readSettingButtons} from './setting-resources';
import {readResource,readResourceText} from './resources';
// Partial CONE / Eikon / Avkon services for S60 3rd Edition.
// Native window and child control drawing without system bitmaps or ROM.
import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {DescriptorArrays} from './descriptor-arrays';
import type {ColumnLists} from './column-list';
import {GraphicLists} from './graphic-lists';
import {Labels} from './labels';
import type {LibraryCall,S60Link} from './linker';
import type {FileServer} from './file-server';
import type {SystemPanel} from './system-panel';
import type {ActiveScheduler} from './active';

interface Control {window?:number; active:boolean; hidden?:boolean; inheritVisibility?:boolean; dimmed?:boolean; observer?:number; focused?:boolean; colors?:Map<number,number>}
interface WindowNode {
  captures?:Map<number,{key:number;mask:number;modifiers:number;upDown:boolean;priority:number}>;
  standalone?:{origin:Point;size:Point;visible:boolean;active:boolean};
  attributes?:Map<number,number>;
  groupTitle?:{caption:string;doc:string};
  groupId?:number;clientHandle?:number;focusable?:boolean;background?:number;nonFading?:boolean;
  keyClickDisabled?:boolean;
  group:boolean;session:number;owner?:number;parent?:number;order?:number;priority?:number;
  invalid?:Rect;redraw?:Rect;pointerFilter?:number;pointerGrab?:boolean;
  groupListEvents?:boolean;modifierEvents?:{mask:number;control:number};
  screenEvents?:boolean;focusEvents?:boolean;groupEvents?:boolean;visibilityEvents?:boolean;shadowDisabled?:boolean;shadowHeight?:number;
}
interface ButtonCommand {id:number;dimmed?:boolean;label?:string}
interface CommandButton extends ButtonCommand {
  position:number;hidden?:boolean;
  history?:ButtonCommand[];
}
interface ImageControl {bitmap:number;mask:number;external:boolean;alignment:number}
interface ListQuery {
  selected:number;current:number;items?:number;ownership?:number;listBox?:number;
  prepared?:boolean;heading?:number;prompt?:number;promptCapacity?:number;
}
// avkon.hrh EEikStatusPaneUidTitle / Navi / Indic.
const titlePaneUid=0x100059bc,naviPaneUid=0x100059bd,indicatorPaneUid=0x100059be;
// EIKBTGRP.H virtuals that share the container method's arguments.
const groupCommands:Readonly<Record<number,number>>={2:880,6:889,9:892,10:1433,11:869,
  12:1436,13:886,14:1439,20:1434,21:1440,26:1922,27:1925,28:1924,29:1926};
export class AppUi {
  application=0;
  applicationUid=0;
  private busy=false;
  applicationDocument=0;
  appUi=0;
  private readonly controls=new Map<number,Control>();
  private readonly scrollbars=new Map<number,number>();
  private imageTable=0;
  private readonly images=new Map<number,ImageControl>();
  private readonly icons=new Map<number,ImageControl>();

  // EIKENV.CPP CreateBitmapL / CreateIconL and GULICON.CPP. A mask ID
  // of -1 means no mask. Both CFbsBitmap handles are owned by the icon.
  createBitmap(file:Uint8Array,index:number,path:string,source:'fbs'|'akn'='fbs'){
    const address=this.allocate(24),previous=this.cpu.reg(0);
    this.cpu.reg(0,address);
    try{
      this.call({library:'fbscli.dll',identity:'fbscli.dll',ordinal:31});
      const error=this.bitmaps.load(address,file,index,path,source);
      if(!error)return address;
      this.bitmaps.call('fbscli.dll',34);
      this.free(address);
      return error;
    }finally{this.cpu.reg(0,previous);}
  }

  private createIcon(file:Uint8Array,index:number,maskId:number,path:string,image?:ImageControl){
    const bitmap=this.createBitmap(file,index,path);
    if(bitmap<0)return bitmap;
    const icon={bitmap,mask:0,external:false,alignment:0};
    let result=0;
    try{
      if(maskId!==-1){
        const mask=this.createBitmap(file,maskId,path);
        if(mask<0)return mask;
        icon.mask=mask;
      }
      if(image){
        this.releasePicture(image);
        image.bitmap=bitmap;image.mask=icon.mask;image.external=false;
        result=bitmap;
        return 0;
      }
      result=this.wrapIcon(icon);
      return result;
    }finally{if(!result)this.releasePicture(icon);}
  }

  private wrapIcon(icon:ImageControl){
    const ptr=this.allocate(28);
    this.cpu.u32(ptr,ptr+16);
    this.cpu.u32(ptr+4,icon.bitmap);
    this.cpu.u32(ptr+8,icon.mask);
    this.cpu.u32(ptr+12,0);
    this.cpu.u32(ptr+16,this.virtual('egul.dll',101));
    this.cpu.u32(ptr+20,this.virtual('egul.dll',100));
    this.cpu.u32(ptr+24,this.virtual('euser.dll',2129));
    this.icons.set(ptr,icon);
    return ptr;
  }

  releasePicture(image:Pick<ImageControl,'bitmap'|'mask'|'external'>){
    if(image.external)return;
    const {cpu}=this,previous=cpu.reg(0);
    try{
      for(const ptr of new Set([image.bitmap,image.mask])){
        if(!ptr)continue;
        cpu.reg(0,ptr);
        if(this.bitmaps.call('fbscli.dll',34)!==undefined)this.free(ptr);
      }
    }finally{cpu.reg(0,previous);}
  }

  private controlBounds(address:number){
    const window=this.controls.get(address)?.window,owner=window&&this.windows.get(window)?.owner;
    const origin=owner?readPoint(this.cpu,owner+20):{x:0,y:0};
    const {x:left,y:top}=owner===address?origin:readPoint(this.cpu,address+20,origin);
    const {x:w,y:h}=readPoint(this.cpu,address+28);
    const rect={left,top,right:left+w,bottom:top+h};
    let bounds=rect;
    if(owner){
      const size=readPoint(this.cpu,owner+28);
      bounds=intersectRects(rect,{left:origin.x,top:origin.y,right:origin.x+size.x,bottom:origin.y+size.y});
    }
    return {rect,bounds};
  }

  private drawPicture(address:number,image:ImageControl){
    if(!image.bitmap)return 0;
    const source=this.bitmaps.bitmapSource(image.bitmap),mask=this.bitmaps.bitmapSource(image.mask);
    if(!source||image.mask&&(!mask?.width||!mask.height))return;
    const {rect:{left,top,right,bottom},bounds}=this.controlBounds(address);
    // GULALIGN.H: low two bits are left/centre/right, bits 4..5 vertical.
    const offset=(space:number,align:number)=>space<=0?0:align===1?Math.floor(space/2):align===2?space:0;
    const x=left+offset(right-left-source.width,image.alignment&3);
    const y=top+offset(bottom-top-source.height,image.alignment>>4&3);
    return this.windowGc.drawPicture({x,y},bounds,source,mask);
  }
  private editorTable=0;
  private documentTable=0;
  private readonly documents=new Map<number,Editor>();
  private readonly documentViews=new WeakMap<Editor,{text:string;segment:number;view:number}>();
  private readonly insertFormat=new WeakMap<Editor,{color?:number;height?:number;position:number}>();
  // TXTRICH.CPP: a zero-length ApplyCharFormatL is SetInsertCharFormatL.
  // Keep masked values, never pointers to the caller's temporary TCharFormat.
  private editorCharFormat(doc:Editor,format:number,maskPtr:number,position:number,length:number){
    const pending=doc.rich&&!length;
    if(doc.rich&&(position>doc.text.length||length&&
      (position!==0||length!==doc.text.length)))return; // no mixed runs yet
    // TCharFormatMask::SetAll sets every bit, including reserved bits.
    // Keep the attributes the single-style editor can display. A mask
    // requesting only an unsupported attribute still has no handler.
    const requested=this.cpu.u32(maskPtr),mask=requested&0x12;
    if(requested&&!mask)return;
    const prior=this.insertFormat.get(doc);
    const style={...pending&&prior?.position===position?prior:{},position};
    if(mask&2)style.color=this.cpu.u32(format+4);
    if(mask&16){
      style.height=pixelsFromTwips(this.cpu.u32(format+96));
      if(style.height<1||style.height>512)return;
    }
    if(pending)this.insertFormat.set(doc,style);
    else this.applyEditorStyle(doc,style);
    return 0;
  }
  private applyEditorStyle(doc:Editor,style:{color?:number;height?:number}){
    if(style.color!==undefined)doc.options.set(299,style.color);
    if(style.height!==undefined)doc.fontHeight=style.height;
    this.invalidateFrame();
  }
  private document(editor:Editor){
    for(const [address,value] of this.documents)if(value===editor)return address;
    if(!this.documentTable){
      this.documentTable=this.allocate(48*4);
      for(let i=0;i<48;i++)this.cpu.u32(this.documentTable+4*i,this.virtual('CGlobalText',i));
    }
    const address=this.allocate(8);
    this.cpu.u32(address,this.documentTable);
    this.documents.set(address,editor);
    return address;
  }
  private readonly textViews=new Map<number,number>();
  private readonly textLayouts=new Map<number,number>();
  private readonly editors=new Map<number,Editor>();
  private readonly editorDisplay=new EditorDisplay();
  private readonly settingDisplay=new SettingDisplay();
  readonly settings:SettingLists;
  readonly graphics?:GraphicLists;
  readonly dialogs:AvkonDialogs;
  readonly questions:AvkonQueries;
  private readonly settingBoxes=new Map<number,number>();
  private readonly windows=new Map<number,WindowNode>();
  private readonly sprites:WindowSprites;
  private hadSprites=false;
  private readonly groupTitles=new Map<number,{caption:string;doc:string}>();
  private readonly groupNames=new Map<number,Map<number,number>>();
  groupName(session:number,id:number|undefined,uid:number){
    if(!this.wsSessions.has(session)||this.groupNames.size>=64)return;
    const group=id===undefined?undefined:[...this.windows.values()].find(w=>w.group&&w.groupId===id);
    if(id!==undefined&&!group&&id!==1)return;
    const ptr=this.allocate(16),{cpu}=this;
    cpu.u32(ptr,ptr+4);
    cpu.u32(ptr+4,this.virtual('apgrfx.dll',70));cpu.u32(ptr+8,this.virtual('apgrfx.dll',69));
    cpu.u32(ptr+12,this.virtual('euser.dll',2129));
    this.groupTitles.set(ptr,{...group?.groupTitle??{caption:'',doc:''}});
    this.groupNames.set(ptr,new Map(group?.attributes??[[197,id===1?uid:0]]));
    return ptr;
  }
  private windowGc:ReturnType<Display['createWindowContext']>;
  private modal?:{control:number;display:Display;gc:ReturnType<Display['createWindowContext']>};
  private activeWindow=0;
  private readonly wsSessions=new Set<number>();
  // RWsSession can be assigned by value to a helper before constructing
  // its window group. Resolve a copy by the live process-local handle.
  private wsOwner(ptr:number){
    if(!ptr||this.wsSessions.has(ptr))return ptr;
    const handle=this.cpu.u32(ptr+8);
    if(handle)for(const active of this.wsSessions)if(this.cpu.u32(active+8)===handle)return active;
    return ptr;
  }
  // Only this process's live CCoeEnv (or a by-value copy) can feed the
  // focused application. Do not retain an address into the caller's stack.
  rawKeyReceiver(session:number){
    const id=this.env+44,app=this.appUi;
    if(!this.env||!app||this.wsOwner(session)!==id||!this.wsSessions.has(id))return;
    const handle=this.cpu.u32(id+8);
    if(!handle)return;
    return ()=>this.appUi===app&&this.wsSessions.has(id)&&this.cpu.u32(id+8)===handle&&
      this.foreground&&!this.modal&&!this.queryFrame&&!this.menu.frame;
  }
  ownsTask(task:number){
    return !!this.env&&this.wsSessions.has(this.cpu.u32(task))&&this.cpu.u32(task+4)===1;
  }
  private readonly wsPending=new Map<number,number>();
  private readonly wsFocus=new Map<number,number>();
  private completeWs(session:number,code:number){
    const status=this.wsPending.get(session);
    if(!status)return;
    setRequestStatus(this.cpu,status,code);
    this.wsPending.delete(session);
  }
  private readonly wsDevices=new Map<number,number>();
  private nextWsHandle=0x57000001;
  private readonly views=new Set<number>();
  private readonly stack=new Map<number,{view:number;priority:number;flags:number}>();

  // AknAppUi.h / avkon.hrh: the default mode filters simultaneous
  // hardware keys. Keep the filter upstream of softkeys and modal loops,
  // separate from the controls that own each delivered key release.
  private allowChords=false;
  private readonly heldKeys=new Set<SymbianKey>();
  filterKeys(inputs:KeyChange[]){
    if(!this.appUi||!inputs.length)return inputs;
    return inputs.filter(({key,down})=>{
      if(!down)return this.heldKeys.delete(key);
      if(!this.allowChords&&this.heldKeys.size&&!this.heldKeys.has(key))return false;
      this.heldKeys.add(key);
      return true;
    });
  }

  keyTargets(){
    return [...this.stack].reverse().filter(([address,entry])=>{
      const control=this.controls.get(address);
      return control?.active&&!control.hidden&&!control.dimmed&&!(entry.flags&1)&&(!entry.view||entry.view===this.activeView);
    }).sort((a,b)=>b[1].priority-a[1].priority).map(([address])=>address);
  }
  private displayingBetween(low:number,high:number){
    for(const [address,{view,priority}] of this.stack){
      if(priority<=low||priority>=high||view&&view!==this.activeView)continue;
      const control=this.controls.get(address);
      if(control&&!control.hidden)return true;
    }
    return false;
  }
  private readonly aknViews=new Set<number>();
  private readonly registeredViews=new Set<number>();
  private readonly notes=new Set<number>();
  private noteTable=0;
  readonly queries=new Map<number,ListQuery>();
  private queryTable=0;
  private queryFrame?:SettingFrame;

  // EIKDIALG.H: ExecuteLD, PrepareLC and RunLD are consecutive virtuals.
  // A guest subclass may subsequently install its own table and overrides.
  private listQueryTable(){
    if(!this.queryTable){
      const methods=new Map([[0,1370],[1,1369],[45,811],[46,35],[47,809],[56,1364],[57,1352],[58,1354]]);
      const table=this.allocate(64*4);
      for(let slot=0;slot<64;slot++){
        const ordinal=methods.get(slot);
        this.cpu.u32(table+slot*4,ordinal?this.virtual('avkon.dll',ordinal):this.virtual('CAknListQueryDialog',slot));
      }
      this.queryTable=table;
    }
    return this.queryTable;
  }

  private setQueryHeading(query:ListQuery,bytes:Uint8Array){
    const prompt=this.allocate(4+bytes.length);
    this.cpu.u32(prompt,bytes.length/2);
    this.cpu.write(prompt+4,bytes);
    if(query.prompt)this.free(query.prompt);
    query.prompt=prompt;
    query.promptCapacity=bytes.length/2;
  }

  // AVKON_LIST_QUERY with a single AVKON_LIST_QUERY_DLG_LINE and the
  // standard version-zero LISTBOX. The app can supply rows during layout.
  listQuery(address:number,id:number){
    const query=this.queries.get(address),file=this.resourceFile(id);
    if(!query||query.prepared||query.items||!file||!this.cpu.u32(address))return false;
    const record=readResource(file,id);
    if(record.length<40)return false;
    const view=new DataView(record.buffer,record.byteOffset,record.byteLength);
    if(record[4]!==0||view.getUint16(13,true)!==1||view.getUint16(15,true)!==0x1674||
        record[17]!==0||record[26]!==0||view.getUint32(35,true)!==0||40+2*record[39]>record.length)return false;
    if(record[39])this.setQueryHeading(query,record.subarray(40,40+2*record[39]));
    return true;
  }

  prepareListQuery(address:number,id:number){
    if(!this.listQuery(address,id))return false;
    this.queries.get(address)!.prepared=true;
    return true;
  }

  // Read the guest's MDesC16Array after layout. MdcaPoint returns a borrowed
  // TPtrC16 by value through a hidden first argument. A later call can reuse
  // its backing buffer, so copy each label before asking for the next one.
  async chooseListQuery(address:number,invoke:(fn:number,...args:number[])=>Promise<number>,
      isDefault:(label:string)=>boolean,nextKey:()=>Promise<SymbianKey|undefined>){
    const query=this.queries.get(address),{cpu}=this;
    if(!query||this.queryFrame)return;
    const {items}=query;
    if(!items)return false;
    const count=await invoke(cpu.u32(cpu.u32(items)+8),items);
    if(!count)return false;
    if(!query.selected||count<0||count>256)return;
    const rows:SettingFrame['rows']=[],item=this.allocate(8);
    try{
      for(let i=0;i<count;i++){
        await invoke(cpu.u32(cpu.u32(items)+12),item,items,i);
        const header=cpu.u32(item);
        if(header>>>28!==1||(header&0x0fffffff)>4096)return;
        rows.push({label:this.des.read16(item),value:''});
      }
    }finally{this.free(item);}
    if(count===1&&isDefault(rows[0].label)){
      query.current=0;
      return true;
    }
    const title=(query.prompt&&this.des.read16(query.prompt))||'请选择';
    if(query.current<0||query.current>=count)query.current=0;
    const model={title,rows,selected:query.current,buttons:['确定','取消']};
    const key=await this.chooseRow(model,()=>{
      query.current=model.selected;
      return nextKey();
    });
    return key!==undefined&&key!=='SoftRight';
  }

  async chooseRow(model:SettingFrame,nextKey:()=>Promise<SymbianKey|undefined>){
    if(this.queryFrame)return;
    this.queryFrame=model;
    this.invalidateFrame();
    try{
      const count=model.rows.length;
      for(;;){
        const key=await nextKey();
        if(key==='SoftRight'||count&&(key==='Enter'||key==='SoftLeft'))return key;
        if(count&&(key==='ArrowUp'||key==='ArrowDown'))
          model.selected=(model.selected+count+(key==='ArrowUp'?-1:1))%count;
      }
    }finally{this.queryFrame=undefined;this.invalidateFrame();}
  }
  private readonly statics=new Map<number,number>();
  private readonly files=new Map<number,{data:Uint8Array;refs:number}>();
  private readonly readers=new Map<number,{ptr:number;length:number}>();
  private defaultView=0;
  private factory=0;
  private statusPane=0;
  private statusLayout=0;
  private statusVisible=true;
  private fullScreenApp=false;
  private systemFaded=false;
  private statusDimmed=false;
  private statusFaded=false;
  private statusPaneControl(){
    if(this.statusPane)return this.statusPane;
    // eikspane.h: two destructor slots and CBase::Extension_ precede SwitchLayoutL.
    const methods=[333,332,0,695,324,331,330,326,328,0,0];
    const pane=this.allocate(32+methods.length*4),table=pane+32;
    this.cpu.u32(pane,table);
    methods.forEach((ordinal,slot)=>this.cpu.u32(table+slot*4,ordinal?
      this.virtual('eikcoctl.dll',ordinal):this.virtual('CEikStatusPane',slot)));
    return this.statusPane=pane;
  }
  private indicatorPane=0;
  private naviPane=0;
  private readonly navigationStack:number[]=[];
  private readonly navigationItems=new Map<number,{control:number;label:boolean;scroll:boolean;dimmed:number}>();

  // AknNavi.cpp: a decorator owns its label or image and both bitmaps, but the
  // navigation stack only borrows the decorator. In full-screen mode
  // applications can manage the stack without reserving a status strip.
  private navigation(n:number,a:number,b:number,c:number){
    const {cpu}=this,stack=this.navigationStack;
    const remove=(address:number)=>{
      const index=stack.indexOf(address);
      if(index>=0)stack.splice(index,1);
    };
    if(a===this.naviPane&&a)switch(n){
      case 2613:return 0; // No resource decorator in the default full-screen pane.
      case 2621:case 2624:{
        if(this.navigationItems.size>=128)throw Error('S60 导航控件过多');
        const label=n===2624;
        const text=label?this.des.read16(b):'';
        const control=this.allocate(label?132:128),decorator=this.allocate(144);
        if(label){
          this.labels.create(control);
          this.labels.setText(control,text);
        }else{
          this.call({library:'eikcoctl.dll',identity:'eikcoctl.dll',ordinal:1110},control);
          this.images.set(control,{bitmap:b,mask:c,alignment:0x11,external:false});
        }
        cpu.u32(decorator,decorator+112);
        cpu.u32(decorator+112,this.virtual('avkon.dll',2095));
        cpu.u32(decorator+116,this.virtual('avkon.dll',2094));
        cpu.u32(decorator+120,this.virtual('euser.dll',2129));
        cpu.u32(decorator+84,decorator+124);
        cpu.u32(decorator+124,this.virtual('avkon.dll',4011));
        cpu.u32(decorator+128,this.virtual('avkon.dll',4010));
        cpu.u32(decorator+132,this.virtual('avkon.dll',4009));
        cpu.u32(decorator+12,this.environment());
        this.controls.set(decorator,{active:false,hidden:true});
        this.navigationItems.set(decorator,{control,label,scroll:false,dimmed:0});
        return decorator;
      }
      case 2627:remove(b);return 0;
      case 2628:stack.pop();return 0;
      case 2629:return stack.at(-1)??0;
      case 2631:
        if(!this.navigationItems.has(b))return;
        remove(b);stack.push(b);return 0;
    }
    const item=this.navigationItems.get(a);
    if(!item)return;
    switch(n){
      case 2086:return item.control;
      case 2090:item.dimmed=c?item.dimmed|b:item.dimmed&~b;return 0;
      case 2091:item.scroll=!!b;return 0;
      case 2094:case 2095:case 2096:
        remove(a);
        this.navigationItems.delete(a);
        if(item.label)this.labels.destroy(item.control,true);
        else this.call({library:'eikcoctl.dll',identity:'eikcoctl.dll',ordinal:1112},item.control);
        return this.call({library:'cone.dll',identity:'cone.dll',ordinal:n===2094?66:67},a);
      case 3235:return item.label?2:3; // ENaviLabel / ENaviImage
      case 3237:return Number(item.scroll);
      case 3238:return Number(!!(item.dimmed&b));
    }
  }
  private enumeratedTable=0;
  private titlePane=0;
  private titleText=0;

  // EABI CAknTitlePane has MCoeControlContext at +76 (avkon.dll #4000),
  // then iTitlePaneObserver and iTitleText. Text() is inline in akntitle.h.
  private titleControl(){
    if(!this.titlePane){
      const address=this.allocate(108);
      this.cpu.u32(address+12,this.environment());
      // Both iTitleText and iDefaultTitleText can be read before SetTextL.
      // The default remains valid after replacing the active title.
      this.cpu.u32(address+104,0);
      this.cpu.u32(address+84,address+104);
      this.cpu.u32(address+88,address+104);
      this.controls.set(address,{active:false,hidden:true});
      this.titlePane=address;
    }
    return this.titlePane;
  }

  private heapText(text:string){
    const ptr=this.allocate(4+text.length*2);
    this.cpu.u32(ptr,text.length);
    for(let i=0;i<text.length;i++)this.cpu.u16(ptr+4+2*i,text.charCodeAt(i));
    return ptr;
  }
  loadStringResource(id:number,env:number,substitution?:number){
    if(!id||env&&env!==this.env)return;
    const file=this.resourceFile(id);
    if(!file)return;
    const text=readResourceText(file,id);
    if(substitution===undefined)return this.heapText(text);
    // StringLoader::LoadL[C](id, text, env). A single substitution
    // replaces %U. Avoid expanding unbounded or numbered array patterns.
    const index=text.indexOf('%U');
    if(index<0||text.indexOf('%U',index+2)>=0||/\d/.test(text[index+2]??''))return;
    return this.heapText(text.slice(0,index)+this.des.read16(substitution)+text.slice(index+2));
  }

  dialogResource(id:number){
    const file=this.resourceFile(id);
    return file&&readResource(file,id);
  }

  private setTitle(source:number,transfer:boolean){
    const text=this.des.read16(source);
    const ptr=transfer?source:this.heapText(text);
    if(this.titleText&&this.titleText!==ptr)this.free(this.titleText);
    this.titleText=ptr;
    this.cpu.u32(this.titlePane+84,ptr);
    return 0;
  }

  // akntitle.cpp, CAknTitlePane::ReadFromResourceFileL. Parse through a
  // temporary TResourceReader so a truncated record cannot change the pane
  // or consume part of the caller's resource. The caller owns the RSC data.
  private setTitleFromResource(reader:number){
    const {cpu}=this;
    const cursor=this.allocate(24),title=cursor+8,file=cursor+16;
    try{
      cpu.write(cursor,cpu.read(reader,8));
      this.readResourceValue(156,title,cursor,0);
      this.readResourceValue(156,file,cursor,0);
      const bitmapId=this.readResourceValue(165,cursor,0,0);
      this.readResourceValue(165,cursor,0,0); // mask ID
      // Empty LTEXT has no alignment padding. Do not dereference its pointer.
      const hasFile=!!(cpu.u32(file)&0x0fffffff);
      if(hasFile&&bitmapId!==-1)return; // Bitmap title panes are not implemented.
      const useDefault=hasFile||!(cpu.u32(title)&0x0fffffff);
      this.setTitle(useDefault?cpu.u32(this.titlePane+88):title,false);
      cpu.u32(reader+4,cpu.u32(cursor+4));
      return 0;
    }finally{this.free(cursor);}
  }

  activeView=0;
  get initialView(){return this.defaultView||this.registeredViews.values().next().value;}
  isAvkonView(address:number){return this.aknViews.has(address);}
  avkonViews(){return [...this.aknViews].filter(address=>this.registeredViews.has(address+4));}

  async readViewId(view:number,out:number,appUid:number,invoke:(fn:number,...args:number[])=>Promise<number>){
    const {cpu}=this;
    if(this.isAvkonView(view-4)){
      const id=await invoke(cpu.u32(cpu.u32(view-4)+3*4),view-4);
      cpu.u32(out,appUid);cpu.u32(out+4,id);
    }else await invoke(cpu.u32(cpu.u32(view)),out,view); // TVwsViewId returned indirectly in r0
  }

  async findView(request:number,appUid:number,invoke:(fn:number,...args:number[])=>Promise<number>){
    const {cpu}=this;
    if(cpu.u32(request)!==appUid)return;
    const id=cpu.u32(request+4),out=this.allocate(8);
    try{
      for(const view of this.registeredViews){
        await this.readViewId(view,out,appUid,invoke);
        if(cpu.u32(out)===appUid&&cpu.u32(out+4)===id)return view;
      }
    }finally{this.free(out);}
  }

  activateLocal(view:number,appUid:number,invoke:(fn:number,...args:number[])=>Promise<number>){
    return this.activateView(view+4,appUid,invoke);
  }

  async activateView(view:number,appUid:number,invoke:(fn:number,...args:number[])=>Promise<number>,
    messageId=0,message=''){
    const {cpu,activeView:previous}=this;
    if(!this.registeredViews.has(view))throw Error('S60 目标视图未注册');
    const args=this.allocate(16+message.length);
    try{
      cpu.fill(args,0,16);
      this.des.initBuf8(args+8,message.length);
      if(message)this.des.write8(args+8,message);
      if(previous){
        await this.readViewId(previous,args,appUid,invoke);
        if(previous!==view)await invoke(cpu.u32(cpu.u32(previous)+2*4),previous);
      }
      this.activeView=view;
      await invoke(cpu.u32(cpu.u32(view)+4),view,args,messageId,args+8);
    }finally{this.free(args);}
  }
  readonly bitmaps:Bitmaps;
  private readonly fonts:ScreenFonts;
  readonly skins:SkinContexts;
  private readonly formats:TextFormats;
  readonly direct:DirectScreen;
  private readonly screens:ScreenDevices;
  readonly display:Display;
  // eikkeysoundserver.cpp: every session owns a stack, TopContext reads
  // the foreground one. Context selection does not trigger host audio.
  private readonly sounds=new Map<number,number[]>();
  private soundOwner=0;
  private soundLocked=false;
  private keySounds=0;
  private aknEnv=0;
  private env=0;
  private gc=0;
  private bitmapTable=0;
  private readonly repaint=new Set<number>();
  private readonly redrawAreas=new Map<number,Rect>();
  private readonly components=new Map<number,Set<number>>();
  // Explicit CCoeControlArray ownership is separate from the last observed
  // children returned by overridden ComponentControl() during a redraw.
  private readonly componentArrays=new Map<number,number>();
  private window?:{flags:number;width:number;height:number};
  foreground=true;
  private queuedForeground?:boolean;
  private readonly foregroundObservers=new Set<number>();
  private readonly fepObservers=new Set<number>();
  private readonly focusObservers=new Set<number>();
  private readonly losingFocus=new Set<number>();
  private focusQueued=false;

  // CoeEnvExtra.cpp: changes coalesce until the scheduler runs. Callbacks
  // run newest first and may remove other observers before their turn.
  private async notifyFocus(offset:number,invoke:(fn:number,...args:number[])=>Promise<number>){
    for(const observer of [...this.focusObservers].reverse()){
      if(!this.focusObservers.has(observer))continue;
      const fn=this.cpu.u32(this.cpu.u32(observer)+offset);
      if(fn)await invoke(fn,observer);
    }
  }
  queueFocus(scheduler:ActiveScheduler,invoke:(fn:number,...args:number[])=>Promise<number>){
    if(this.focusQueued||!this.focusObservers.size)return;
    scheduler.schedule(0,async()=>{
      this.focusQueued=false;
      this.losingFocus.clear();
      await this.notifyFocus(0,invoke);
    });
    this.focusQueued=true;
  }
  async destroyingControl(ptr:number,invoke:(fn:number,...args:number[])=>Promise<number>){
    const lost=this.losingFocus.delete(ptr);
    if(this.focusObservers.size&&(lost||this.controls.get(ptr)?.focused))
      await this.notifyFocus(4,invoke);
  }
  // The window group receives focus once on startup, then only on actual
  // transitions. A task may already have changed focus during ConstructL.
  scheduleForeground(scheduler:ActiveScheduler,invoke:(fn:number,...args:number[])=>Promise<number>){
    const {appUi,foreground,cpu}=this;
    if(!appUi||this.queuedForeground===foreground)return;
    // RWindowGroup::EnableFocusChangeEvents listens for focus-group
    // changes even when the listening group itself cannot receive focus.
    for(const w of this.windows.values()){
      if(w.focusEvents&&this.wsSessions.has(w.session)){
        this.wsFocus.set(w.session,w.clientHandle??0);
        this.completeWs(w.session,0);
      }
    }
    scheduler.schedule(0,async()=>{
      if(this.appUi!==appUi)return;
      const fn=cpu.u32(cpu.u32(appUi)+8*4); // CCoeAppUi::HandleForegroundEventL
      if(fn)await invoke(fn,appUi,Number(foreground));
      for(const observer of [...this.foregroundObservers]){
        if(!this.foregroundObservers.has(observer))continue;
        const callback=cpu.u32(cpu.u32(observer)+(foreground?0:4));
        if(callback)await invoke(callback,observer);
      }
    });
    this.queuedForeground=foreground;
  }
  // w32std.h TComputeMode controls the guest process priority, not the
  // per-thread active object queue or the browser worker's CPU allowance.
  private computeMode=2;
  processPriority=350; // EPriorityForeground
  private updatePriority(){
    if(this.computeMode!==0)this.processPriority=this.computeMode===1||!this.foreground?250:350;
  }

  private cba=0;
  private menuBar=0;
  private menuBarControl=0;
  private menuPane=0;
  private menuObserver=0;
  private readonly menuResource=(id:number)=>{
    const file=this.resourceFile(id);
    if(!file)throw Error('缺少 S60 菜单资源文件');
    return readResource(file,id);
  };
  private currentMenu?:{view:number;options:OptionsMenu};
  get menu(){
    // A view change dismisses any open cascade. Never send a selection
    // from the old view's menu to the new guest command handler.
    if(this.currentMenu?.view!==this.activeView)
      this.currentMenu={view:this.activeView,options:new OptionsMenu(this.menuResource)};
    return this.currentMenu.options;
  }

  private menuView(){
    const view=this.activeView-4;
    return this.isAvkonView(view)&&this.cpu.u32(view+48)?view:0;
  }

  private menuInitializer(view:number,invoke:(fn:number,...args:number[])=>Promise<number>){
    const {cpu}=this;
    return async(id:number)=>{
      // DynInitMenuPaneL uses the MEikMenuObserver secondary table. In
      // EABI it is at +12 on CAknView and +24 on CEikAppUi.
      const observer=this.menuObserver=view?view+12:this.appUi+24;
      const callback=cpu.u32(cpu.u32(observer)+7*4);
      const pane=this.menuPane=this.allocate(128);
      try{await invoke(callback,observer,id,pane);}
      finally{this.menuObserver=this.menuPane=0;this.free(pane);}
    };
  }

  // CEikMenuBar::TryDisplayMenuBarL may be called directly from a custom
  // key handler. Never dispatch an extra EAknSoftkeyOptions on failure.
  async tryDisplayMenu(bar:number,invoke:(fn:number,...args:number[])=>Promise<number>){
    if(!bar||bar!==this.menuBarControl)return;
    this.commandBar();
    this.invalidateFrame();
    return Number(await this.menu.open(this.menuBar,this.menuInitializer(0,invoke)));
  }

  async menuKey(key:SymbianKey,command:number|undefined,invoke:(fn:number,...args:number[])=>Promise<number>){
    const {cpu,menu}=this,view=this.menuView();
    const initialize=this.menuInitializer(view,invoke);
    this.invalidateFrame();
    const selecting=!!menu.frame;
    if(selecting)command=await menu.key(key,initialize);
    else if(command===3000&&await menu.open(view?cpu.u32(view+48):this.menuBar,initialize))return;
    if(command===undefined||this.menu!==menu)return;
    // A menu item goes to its menu owner. A direct softkey instead
    // belongs to the view only when the view supplied its own CBA.
    if(view&&(selecting||cpu.u32(view+68)))await invoke(cpu.u32(cpu.u32(view)+7*4),view,command);
    else await invoke(cpu.u32(cpu.u32(this.appUi)+24*4),this.appUi,command);
  }
  private cbaTable=0;
  private buttonGroupTable=0;
  private cbaButtonTable=0;
  private readonly buttonControls=new Map<number,Map<number,number>>();
  private readonly buttonLabels=new Map<number,number>();
  private readonly labels:Labels;
  private readonly commandGroups=new Map<number,CommandButton[]>();
  buttonSet(id:number){
    // avkon.rss, R_AVKON_SOFTKEYS_* (position 1 is reserved).
    if(id===0x08cc0010||id===0x08cc0011)return [];
    if(id===0x08cc0012)return [{id:-2,position:0},{id:0,position:2}];
    if(id===0x08cc0013)return [{id:-6,position:0},{id:-1,position:2}];
    if(id===0x08cc0024)return [{id:3005,position:0},{id:3006,position:2}];
    if(id===0x08cc0014)return [{id:-2,position:0},{id:-1,position:2}];
    if(id===0x08cc0017)return [{id:3000,position:0},{id:3001,position:2}];
    // avkon.hrh: EAknSoftkeyExit is 3009. 3003 is EAknSoftkeyUnmark.
    if(id===0x08cc001a)return [{id:3000,position:0},{id:3009,position:2}];
    if(id===0x08cc001b)return [{id:-2,position:0},{id:3001,position:2}];
    if(id===0x08cc001c)return [{id:-1,position:2}];
    if(id===0x08cc001d)return [{id:3001,position:2}];
    // Other built-in Avkon button sets require a system resource file.
    // Do not read a ROM resource ID from an unrelated application RSC.
    if((id>>>12)===0x08cc0)return;
    const file=this.resourceFile(id);
    if(!id||!file)return;
    // EIKBTGPC.H TCommandPosition reserves index 1.
    return readSettingButtons(readResource(file,id)).map(({id,text},i)=>({id,label:text,position:i?i+1:0}));
  }

  private setButton(buttons:CommandButton[],item:CommandButton,push:boolean){
    const current=buttons.find(button=>button.position===item.position);
    if(!current){buttons.push(item);return;}
    if(push){
      const history=current.history??=[];
      if(history.length>=256)throw Error('S60 软键命令栈已满');
      history.push({id:current.id,dimmed:current.dimmed,label:current.label});
    }
    current.id=item.id;
    current.label=item.label;
    current.dimmed=false;
  }

  private commandBar(){
    if(this.cba||!this.resources)return this.cba;
    let buttons:CommandButton[]|undefined;
    try{
      const info=readResource(this.resources,3); // EIK_APP_INFO
      if(info.length<20)return 0;
      const record=new DataView(info.buffer,info.byteOffset,info.length);
      this.menuBar=record.getUint32(4,true);
      const resource=record.getUint32(16,true);
      buttons=resource?this.buttonSet(resource):[];
    }catch{return 0;}
    return this.cba=this.createButtonGroup(buttons);
  }

  private createButtonGroup(buttons:CommandButton[]|undefined){
    if(!buttons)return 0;
    if(!this.cbaTable){
      this.cbaTable=this.allocate(48*4);
      for(let i=0;i<48;i++)this.cpu.u32(this.cbaTable+4*i,this.virtual('CEikButtonGroupContainer',i));
    }
    if(!this.buttonGroupTable){
      this.buttonGroupTable=this.allocate(31*4);
      for(let i=0;i<31;i++)this.cpu.u32(this.buttonGroupTable+4*i,this.virtual('MEikButtonGroup',i));
    }
    const group=this.allocate(112);
    this.cpu.u32(group,this.cbaTable);
    this.cpu.u32(group+12,this.environment());
    // EIKBTGPC.H ButtonGroup() is inline on S60v3. Its MEikButtonGroup
    // interface is owned by the container and shares the live button stack.
    this.cpu.u32(group+84,group+88);
    this.cpu.u32(group+88,this.buttonGroupTable);
    this.controls.set(group,{active:false});
    this.commandGroups.set(group,buttons);
    return group;
  }

  // CEikCba::GroupControlById returns the same child at a given position
  // across command replacements. Its visibility and dimming affect dispatch.
  private cbaButton(group:number,position:number){
    let children=this.buttonControls.get(group);
    if(!children)this.buttonControls.set(group,children=new Map());
    const existing=children.get(position);
    if(existing)return existing;
    if(!this.cbaButtonTable){
      this.cbaButtonTable=this.allocate(48*4);
      for(let i=0;i<48;i++)this.cpu.u32(this.cbaButtonTable+4*i,this.virtual('CEikCbaButton',i));
    }
    const address=this.allocate(256);
    this.cpu.u32(address,this.cbaButtonTable);
    this.cpu.u32(address+12,this.environment());
    const current=()=>this.commandGroups.get(group)?.find(button=>button.position===position);
    this.controls.set(address,{active:false,
      get dimmed(){return current()?.dimmed;},
      set dimmed(value){const button=current();if(button)button.dimmed=value;},
      get hidden(){const button=current();return !button||button.hidden;},
      set hidden(value){const button=current();if(button)button.hidden=value;}
    });
    children.set(position,address);
    const label=this.labels.create(this.allocate(132));
    this.buttonLabels.set(address,label);
    this.labels.setText(label,this.buttonText(current()));
    return address;
  }

  private buttonText(button?:CommandButton){
    const id=button?.id;
    return button?.label??(id===-2?'确定':id===-1?'取消':id===3000?'选项':id===3001?'返回':
      id===3005?'是':id===3006?'否':id===3009?'退出':'');
  }

  private updateButtons(group:number,buttons:CommandButton[]){
    for(const [position,address] of this.buttonControls.get(group)??[]){
      const command=buttons.find(button=>button.position===position);
      this.labels.setText(this.buttonLabels.get(address)!,this.buttonText(command));
    }
    return 0;
  }

  // A visible CBA consumes its softkeys before the raw CCoeAppUi handler.
  softkey(key:string){
    if(key!=='SoftLeft'&&key!=='SoftRight')return;
    const view=this.menuView();
    return this.groupCommand((view&&this.cpu.u32(view+68))||this.commandBar(),key==='SoftLeft'?0:2);
  }

  dialogCommand(dialog:number,key:string){
    const group=this.dialogs.query(217,dialog,0);
    if(!group)return;
    if(key==='SoftLeft'||key==='SoftRight')return this.groupCommand(group,key==='SoftLeft'?0:2);
    if(key==='Enter'&&this.groupCommand(group,0)===-2)return -2;
  }

  private groupCommand(group:number,position:number){
    if(!group||this.controls.get(group)?.hidden)return;
    const command=this.commandGroups.get(group)?.find(button=>button.position===position);
    if(command&&!command.dimmed&&!command.hidden&&command.id)return command.id;
  }

  private groupLabels(group:number){
    const buttons=this.commandGroups.get(group);
    if(!buttons||this.controls.get(group)?.hidden)return [];
    return [0,2,3].map(position=>{
      const id=this.groupCommand(group,position);
      if(!id)return '';
      return this.buttonText(buttons.find(button=>button.position===position));
    });
  }

  private dialogLabels(control:number){
    const window=this.controls.get(control)?.window;
    const owner=window&&this.windows.get(window)?.owner;
    const group=owner&&this.dialogs.query(217,owner,0);
    if(group)return this.groupLabels(group);
  }

  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,
              private readonly allocate:(n:number)=>number,private readonly virtual:S60Link['virtual'],
              private readonly fs:FileServer,private readonly resources:Uint8Array|undefined,
              private readonly free:(address:number)=>void,private readonly arrays?:DescriptorArrays,
              columns?:ColumnLists,tryAllocate=allocate,nowUs=()=>0,bitmapMemory?:BitmapMemory){
    this.fonts=new ScreenFonts(cpu,des,allocate,free,virtual);
    this.labels=new Labels(cpu,des,this.fonts,allocate,free,virtual,
      (ordinal,ptr,other=0)=>this.call({library:'cone.dll',identity:'cone.dll',ordinal},ptr,other));
    if(columns)this.graphics=new GraphicLists(cpu,des,columns,allocate,free,virtual,
      (ordinal,ptr,other=0)=>this.call({library:'cone.dll',identity:'cone.dll',ordinal},ptr,other),arrays);
    this.dialogs=new AvkonDialogs(cpu,allocate,free,(ordinal,ptr,other=0)=>
      this.call({library:'cone.dll',identity:'cone.dll',ordinal},ptr,other),this.openReader.bind(this),
      id=>this.createButtonGroup(this.buttonSet(id)));
    this.questions=new AvkonQueries(cpu,des,allocate,free,virtual,id=>this.dialogResource(id),
      id=>this.buttonSet(id)?.map(button=>({...button,label:this.buttonText(button)})));
    this.settings=new SettingLists(cpu,id=>{
      const file=this.resourceFile(id);
      if(!file)throw Error('缺少 S60 设置资源文件');
      return readResource(file,id);
    },allocate,free,virtual);
    this.formats=new TextFormats(cpu,allocate,free,virtual);
    this.bitmaps=new Bitmaps(cpu,allocate,virtual,this.fonts,bitmapMemory??{allocate,free},des);
    this.sprites=new WindowSprites(cpu,this.bitmaps,nowUs,parent=>{
      const window=this.windows.get(parent);
      if(window?.group)return {left:0,top:0,right:240,bottom:320};
      if(window?.standalone){
        const {visible,active,origin:{x,y},size}=window.standalone;
        if(visible&&active)return {left:x,top:y,right:x+size.x,bottom:y+size.y};
      }
      if(window?.owner){
        const control=this.controls.get(window.owner);
        if(!control?.active||control.hidden)return;
        const {x,y}=readPoint(cpu,window.owner+20),size=readPoint(cpu,window.owner+28);
        return {left:x,top:y,right:x+size.x,bottom:y+size.y};
      }
    });
    this.direct=new DirectScreen(cpu,allocate,virtual);
    this.display=new Display(cpu,this.bitmaps,this.fonts);
    this.windowGc=this.display.createWindowContext();
    this.skins=new SkinContexts(cpu,allocate,free,virtual,(gc,slot,arg)=>{
      if(!this.gc||gc!==this.gc)return;
      const previous=cpu.reg(1);
      cpu.reg(1,arg);
      try{return this.windowGc.draw(slot);}
      finally{cpu.reg(1,previous);}
    });
    this.screens=new ScreenDevices(cpu,this.display,allocate,free,virtual,tryAllocate);
  }

  // avkon.hrh and AknFontIdOffsets.hrh. Reuse the Eikon system faces at
  // QVGA sizes. AknLayoutUtils borrows custom fonts, falling back to the
  // secondary face for null. LafEnv::MatchFont uses 12 px for unknown IDs.
  private layoutFont(id:number,custom=0):number{
    switch(id){
      case 9:return custom||this.layoutFont(0x101);
      case 0x100:return this.fonts.systemFont(16); // primary
      case 0x101:return this.fonts.systemFont(14); // secondary
      case 0x102:return this.fonts.systemFont(20); // title
      case 0x103:return this.fonts.systemFont(12); // primary small
      case 0x104:return this.fonts.systemFont(16); // digital
    }
    // Legacy fixed-layout IDs use their nominal heights with host fonts.
    const height=[12,12,12,13,17,19,5,30,14,0,12,16,18,24,16,21,21,13][id];
    return this.fonts.systemFont(height??12);
  }

  private environment(){
    if(!this.env){
      this.env=this.allocate(512);
      this.windows.set(this.env+56,{group:true,session:this.env+44,groupId:1});
      this.wsSessions.add(this.env+44);
      this.cpu.u32(this.env+52,this.nextWsHandle++);
      if(this.fs.connect(this.env+40))throw Error('S60 界面文件会话初始化失败');
      const screen=this.allocate(32),vtable=this.allocate(128);
      // CCoeEnv::NormalFont() and ScreenDevice() are inline in COEMAIN.INL.
      // Use a 16-pixel default between DenseFont and TitleFont. The primary
      // CGraphicsDevice vtable begins after CBase's three virtual entries.
      this.cpu.u32(this.env+68,this.layoutFont(0x100));
      this.cpu.u32(this.env+72,screen);
      this.cpu.u32(screen,vtable);
      for(let i=0;i<32;i++)this.cpu.u32(vtable+4*i,this.virtual('CGraphicsDevice',i));
      this.cpu.u32(screen+4,this.fonts.deviceMapTable());
    }
    return this.env;
  }

  nextSlice(){
    this.fonts.nextSlice();
    this.bitmaps.nextSlice();
    this.display.nextSlice();
    this.modal?.display.nextSlice();
  }

  // The app can continue painting its window from a timer, including
  // ActivateGc calls outside Draw. Keep the modal pixels separate until
  // compositing, so closing the dialog reveals the latest app frame.
  async showDialog(control:number,loop:()=>Promise<number>){
    const previous=this.modal,display=new Display(this.cpu,this.bitmaps,this.fonts);
    display.setForeground(true);
    this.modal={control,display,gc:display.createWindowContext()};
    this.invalidateFrame();
    try{return await loop();}
    finally{this.modal.gc.draw(22);this.modal=previous;this.invalidateFrame();}
  }

  private lastOverlay?:string;
  invalidateFrame(){this.lastOverlay=undefined;}
  setImagePresenter(presenter?:ImagePresenter){
    this.display.setImagePresenter(presenter);
    this.invalidateFrame();
  }

  private bitmapPath(name:number){
    if(!this.bitmaps.trackingImages)return '';
    // FileServer.readResource already checked the name (at most 256 UTF-16
    // units) and charged the descriptor. Presentation must not charge again.
    const {ptr,length}=this.des.source(name,2);
    const bytes=this.cpu.read(ptr,length*2);
    return String.fromCharCode(...new Uint16Array(bytes.buffer,bytes.byteOffset,length));
  }

  private listFrame(){
    if(this.queryFrame)return this.queryFrame;
    if(this.menu.frame)return this.menu.frame;
    for(const address of this.keyTargets()){
      const model=this.settings.model(address)??this.graphics?.frame(address,ptr=>{
        const control=this.controls.get(ptr);
        return !!control?.active&&!control.hidden;
      });
      if(!model)continue;
      if(model.window&&this.titleText)model.title=this.des.read16(this.titleText);
      // A plain MCoeView can push its own resource on the application CBA.
      // Mirror the visible labels without taking over its command handler.
      if(!model.buttons.length&&this.cba)model.buttons=this.groupLabels(this.cba);
      return model;
    }
  }

  // A live tick still polls input and advances guest time without transferring
  // another LCD-sized buffer when nothing visible changed. Reports always
  // request a complete snapshot. Do not cache secret values in the paint key.
  snapshot(scale=1,live?:{notice:boolean|'busy';sharp?:boolean}){
    // The first host reply may enable text replay without changing scale.
    // Include it in the cache key so an idle screen updates on that tick.
    const sharp=scale>1||live?.sharp===true;
    const model=this.listFrame();
    if(model&&!model.control){
      // Query rows are immutable for the lifetime of this modal. Avoid
      // serializing the whole guest array at every input poll.
      const key=live&&JSON.stringify([scale,sharp,live.notice,this.queryFrame||this.menu.frame?model.selected:model]);
      if(key&&key===this.lastOverlay)return;
      this.lastOverlay=key;
      const frame={width:240*scale,height:320*scale,rgba:new Uint8Array(240*320*4*scale*scale).fill(255)};
      this.settingDisplay.draw(frame,model,address=>{
        const icon=this.icons.get(address);
        if(!icon)return;
        const bitmap=this.bitmaps.bitmapSource(icon.bitmap);
        if(bitmap)return {bitmap,mask:this.bitmaps.bitmapSource(icon.mask)};
      });
      return frame;
    }
    const listArea=model?.control&&this.controlBounds(model.control.address).bounds;
    const editors=[...this.visibleEditors()];
    // Leave full-screen views and custom softkey handlers in charge of
    // their own display. Only paint the active native Options menu CBA.
    const view=this.menuView(),group=(view&&this.cpu.u32(view+68))||this.cba;
    const rich=editors.some(({editor})=>editor.rich);
    const buttons=this.modal?this.dialogLabels(this.modal.control):
      (rich||(view||this.menuBar)&&this.groupCommand(group,0)===3000)?this.groupLabels(group):undefined;
    const sprites=this.sprites.visible();
    const key=live&&JSON.stringify([scale,sharp,live.notice,buttons,sprites?.stamp,model,listArea,editors.map(({rect,focus,editor:e})=>
      [rect,focus,e.cursor,e.cursorXor,e.cursorWeight,e.secret?e.text.length:e.text,e.options.get(1034),e.options.get(299),e.fontHeight])]);
    const unchanged=!!key&&key===this.lastOverlay;
    let frame=this.display.snapshot(scale,unchanged,!!live?.notice||!!editors.length||!!this.modal||!!buttons?.length||!!listArea,sharp);
    // A floating sprite may be the first client to draw to the LCD. On
    // removal publish the clean background once, even without a window.
    if(!frame&&!unchanged&&(sprites||this.hadSprites||listArea))
      frame={width:240*scale,height:320*scale,rgba:new Uint8Array(240*320*4*scale*scale).fill(255)};
    if(!frame)return;
    this.hadSprites=!!sprites;
    this.lastOverlay=key;
    if(listArea&&model)this.settingDisplay.drawList(frame,model,listArea);
    for(const {rect,editor,focus} of editors){
      const area=editor.rich&&buttons?.some(Boolean)?{...rect,bottom:Math.min(296,rect.bottom)}:rect;
      this.editorDisplay.draw(frame,area,editor,focus&&!editor.readOnly,this.display.foregroundMask);
    }
    if(this.modal){
      const layer=this.modal.display.snapshot(scale,false,true,sharp);
      const mask=this.modal.display.foregroundMask;
      if(layer&&mask&&layer.width===frame.width&&layer.height===frame.height){
        const dst=new Uint32Array(frame.rgba.buffer),src=new Uint32Array(layer.rgba.buffer);
        const factor=frame.width/240;
        for(let i=0;i<mask.length;i++){
          if(!mask[i])continue;
          const pos=(Math.floor(i/240)*frame.width+i%240)*factor;
          for(let row=0;row<factor;row++){
            const start=pos+row*frame.width;
            for(let x=start;x<start+factor;x++)dst[x]=src[x];
          }
        }
      }
    }
    if(sprites)this.sprites.paint(frame,sprites.draws);
    if(buttons?.some(Boolean))this.settingDisplay.drawButtons(frame,buttons,!!this.modal);
    return frame;
  }

  // Use the same component tree for painting and input. Avkon can keep a
  // previous view's controls allocated after the owner has changed screens.
  private *visibleEditors(){
    const {cpu}=this;
    for(const [address,editor] of this.editors){
      const control=this.controls.get(address);
      if(!control?.window||control.hidden)continue;
      const window=this.windows.get(control.window),owner=window?.owner;
      if(!owner)continue;
      const root=this.controls.get(owner);
      if(!root?.active||root.hidden)continue;
      const children=this.components.get(owner);
      if(children&&!children.has(address)&&!control.active)continue;
      // Embedded editors may be activated as part of their owner. Exclude
      // dormant editors constructed for other views in the same window.
      if(!children&&!control.active&&control.hidden!==false&&control.focused===undefined)continue;
      const left=(cpu.u32(address+20)|0)+(address===owner?0:cpu.u32(owner+20)|0);
      const top=(cpu.u32(address+24)|0)+(address===owner?0:cpu.u32(owner+24)|0);
      const right=left+(cpu.u32(address+28)|0),bottom=top+(cpu.u32(address+32)|0);
      const focus=control.focused||(editor.secret&&root.focused&&owner!==address);
      yield {rect:{left,top,right,bottom},editor,focus:!!focus,dimmed:!!(control.dimmed||root.dimmed)};
    }
  }

  editorAt(point?:{x:number;y:number}){
    if(!this.foreground||this.modal)return;
    const model=this.listFrame();
    if(model&&!model.control)return;
    let selected:Editor|undefined;
    for(const {rect,editor,focus,dimmed} of this.visibleEditors()){
      const {left,top,right,bottom}=rect;
      if(!point&&!focus)continue;
      const {x,y}=point??{x:Math.floor((left+right)/2),y:Math.floor((top+bottom)/2)};
      if(!(x>=0&&x<240&&y>=0&&y<320&&x>=left&&x<right&&y>=top&&y<bottom))continue;
      if(this.display.foregroundMask?.[Math.floor(y)*240+Math.floor(x)])return;
      selected=editor.readOnly||dimmed?undefined:editor;
    }
    return selected;
  }

  async commitEditor(editor:Editor,value:string,invoke:(fn:number,...args:number[])=>Promise<number>){
    for(const [address,current] of this.editors){
      if(editor!==current)continue;
      const before=editor.text;
      if(!editor.commit(value)||before===editor.text)return;
      this.invalidateFrame();
      // MEikEdwinObserver::HandleEdwinEventL expects one EEventTextUpdate
      // per completed edit. Programmatic SetTextL is not a user edit.
      const observer=editor.options.get(995);
      if(observer)await invoke(this.cpu.u32(this.cpu.u32(observer)),observer,address,2);
      return;
    }
  }

  // CCoeControl's MObjectProvider is the second base, four bytes past
  // CBase. Don't introduce cycles when reparenting known controls.
  private setMopParent(control:number,provider:number){
    const seen=new Set<number>([control+4]);
    for(let next=provider;next&&this.controls.has(next-4);next=this.cpu.u32(next-4+48)){
      if(seen.has(next))return;
      seen.add(next);
    }
    this.cpu.u32(control+48,provider);
  }

  private controlRect(address:number,out:number){
    const {cpu}=this,window=this.controls.get(address)?.window;
    const own=window&&this.windows.get(window)?.owner===address;
    const x=own?0:cpu.u32(address+20),y=own?0:cpu.u32(address+24);
    cpu.u32(out,x);cpu.u32(out+4,y);
    cpu.u32(out+8,x+cpu.u32(address+28));cpu.u32(out+12,y+cpu.u32(address+32));
    return out;
  }

  private windowBounds(owner:number){
    const {x,y}=readPoint(this.cpu,owner+28);
    return {left:0,top:0,right:x,bottom:y};
  }

  windowGeometry(ptr:number){
    const entry=this.windows.get(ptr);
    if(entry?.standalone)return entry.standalone;
    if(entry?.owner&&!entry.group)
      return {origin:readPoint(this.cpu,entry.owner+20),size:readPoint(this.cpu,entry.owner+28)};
  }

  private setWindowClip(owner:number,region:Rect|undefined,activate=false){
    const origin=readPoint(this.cpu,owner+20);
    const {left,top,right,bottom}=region??this.windowBounds(owner);
    const clip={left:left+origin.x,top:top+origin.y,right:right+origin.x,bottom:bottom+origin.y};
    if(activate)this.windowGc.activate(origin,clip);
    else this.windowGc.setRedrawClip(clip);
  }

  private activateWindow(address:number){
    if(address){
      const window=this.windows.get(address);
      if(!window?.owner)return;
      this.setWindowClip(window.owner,window.redraw,true);
    }else this.windowGc.activate();
    this.activeWindow=address;
    return 0;
  }

  private closeWindow(address:number){
    if(this.activeWindow===address)this.activateWindow(0);
    this.sprites.remove(address);
    this.windows.delete(address);
  }

  // w32std.h TPointerFilter. A filter is shared by controls drawing into
  // one RWindow; enabling delivery does not add a touchscreen to the device.
  pointerFilter(address:number,mask=0,value=0){
    const window=this.windows.get(address);
    if(!window||window.group)return;
    const previous=window.pointerFilter??6; // EPointerFilterMove | EPointerFilterDrag
    return window.pointerFilter=((previous&~mask)|(value&mask))>>>0;
  }

  ownsWindow(session:number,address:number){
    const window=this.windows.get(address);
    return !!window?.owner&&window.session===session&&this.wsSessions.has(session);
  }

  drawAnimation(gc:number,position:Point,frame:ScreenFrame){
    if(gc&&gc===this.gc)return this.windowGc.drawFrame(position,frame);
  }

  invalidateWindow(address:number,region:Rect){
    const window=this.windows.get(address);
    if(!window?.owner)return;
    const rect=intersectRects(this.windowBounds(window.owner),region),dirty=window.invalid;
    if(rect.left<rect.right&&rect.top<rect.bottom)
      window.invalid=dirty?{left:Math.min(dirty.left,rect.left),top:Math.min(dirty.top,rect.top),
        right:Math.max(dirty.right,rect.right),bottom:Math.max(dirty.bottom,rect.bottom)}:rect;
  }

  private redrawWindow(address:number,window:WindowNode,n:number,pointer:number){
    if(n===276){ // EndRedraw
      if(!window.redraw)return;
      window.redraw=undefined;
    }else{
      const bounds=this.windowBounds(window.owner!);
      const rect=n===263||n===265?intersectRects(bounds,readRect(this.cpu,pointer)):bounds;
      const dirty=window.invalid;
      if(n===263||n===264){ // Invalidate: coalesce until the next draw cycle.
        this.invalidateWindow(address,rect);
        return 0;
      }
      if(window.redraw)return;
      // An explicit BeginRedraw consumes the matching invalidation, so the
      // UI scheduler must not dispatch a second Draw for the same pixels.
      window.redraw=dirty?intersectRects(dirty,rect):rect;
      if(dirty&&rect.left<=dirty.left&&rect.top<=dirty.top&&rect.right>=dirty.right&&rect.bottom>=dirty.bottom)
        window.invalid=undefined;
    }
    if(this.activeWindow===address)this.setWindowClip(window.owner!,window.redraw);
    return 0;
  }

  private async componentCount(address:number,invoke:(addr:number,...args:number[])=>Promise<number>){
    const count=this.cpu.u32(this.cpu.u32(address)+29*4);
    if(!count)return;
    const length=await invoke(count,address);
    if(length>256)throw Error('S60 子控件数量超限');
    return length;
  }

  // COECNTRL.CPP calls these virtuals after updating the control. Composite
  // controls use them to lay out and focus their actual editor children.
  async notifyControl(address:number,ordinal:number,drawNow:number,invoke:(addr:number,...args:number[])=>Promise<number>){
    const control=this.controls.get(address);
    if(!control)return;
    const table=this.cpu.u32(address);
    if(!table)return;
    const focus=ordinal===60;
    const method=this.cpu.u32(table+(focus?26:27)*4);
    if(!method)return;
    if(focus)await invoke(method,address,Number(!!drawNow&&control.active&&!control.hidden));
    else await invoke(method,address);
  }

  // COECNTRL.CPP: only a visibility transition enumerates components.
  // Enumerate the current guest tree even before its first Draw, and honor
  // each child's virtual MakeVisible override (EABI slot 4).
  async makeVisible(address:number,visible:boolean,invoke:(addr:number,...args:number[])=>Promise<number>){
    const control=this.controls.get(address);
    if(!control)return;
    const changed=(!control.hidden)!==visible;
    this.setVisible(control,address,visible);
    if(changed&&control.inheritVisibility){
      const length=await this.componentCount(address,invoke);
      for(let i=0;i<(length??0);i++){
        const child=await invoke(this.cpu.u32(this.cpu.u32(address)+30*4),address,i);
        await invoke(this.cpu.u32(this.cpu.u32(child)+4*4),child,Number(visible));
      }
    }
    return 0;
  }

  private setVisible(control:Control,address:number,visible:boolean){
    // Without a separate WSERV backing surface, hiding a popup must
    // explicitly invalidate the part of its sibling windows it exposed.
    if(!visible&&!control.hidden&&control.active&&control.window){
      const node=this.windows.get(control.window);
      if(node?.owner===address){
        const origin=readPoint(this.cpu,address+20),size=readPoint(this.cpu,address+28);
        for(const [handle,window] of this.windows){
          if(window===node||window.parent!==node.parent||!window.owner)continue;
          const sibling=this.controls.get(window.owner);
          if(!sibling?.active||sibling.hidden)continue;
          const pos=readPoint(this.cpu,window.owner+20),left=origin.x-pos.x,top=origin.y-pos.y;
          this.invalidateWindow(handle,{left,top,right:left+size.x,bottom:top+size.y});
        }
      }
    }
    control.hidden=!visible;
    if(control.active&&visible)this.repaint.add(address);
    return 0;
  }

  async drawPending(invoke:(addr:number,...args:number[])=>Promise<number>){
    let regions:Map<number,Rect>|undefined;
    for(const window of this.windows.values()){
      if(!window.owner||!window.invalid||window.redraw)continue;
      if(!this.repaint.has(window.owner))(regions??=new Map()).set(window.owner,window.invalid);
      this.repaint.add(window.owner);
      window.invalid=undefined;
    }
    if(!this.repaint.size)return;
    // Shared-window controls draw over their owner. Redrawing the backing
    // window invalidates an already visible foreground control, even when
    // the child has not independently requested another DrawDeferred.
    const children=new Set<number>(),composites=new Set<number>();
    for(const [address,control] of this.controls){
      if(!control.window||control.hidden)continue;
      const owner=this.windows.get(control.window)?.owner;
      if(!owner||owner===address)continue;
      composites.add(owner);
      if(!control.active)continue;
      if(this.repaint.has(address)||(this.repaint.has(owner)&&control.focused))
        children.add(address);
    }
    const order=new Set([...this.repaint].filter(p=>!children.has(p)).concat([...children]));
    for(const address of order){
      this.repaint.delete(address);
      const control=this.controls.get(address),area=this.redrawAreas.get(address);
      this.redrawAreas.delete(address);
      if(!control?.active||control.hidden)continue;
      const rect=this.allocate(16);
      const original=this.windowGc;
      if(address===this.modal?.control){
        this.windowGc=this.modal.gc;
        this.invalidateFrame();
      }
      try{
        const region=regions?.get(address)??area;
        const own=control.window&&this.windows.get(control.window)?.owner===address;
        this.activeWindow=0;
        if(region){
          this.cpu.u32(rect,region.left);this.cpu.u32(rect+4,region.top);
          this.cpu.u32(rect+8,region.right);this.cpu.u32(rect+12,region.bottom);
          const owner=control.window&&this.windows.get(control.window)?.owner;
          if(owner)this.setWindowClip(owner,region,true);
          else this.windowGc.activate({x:0,y:0},region);
        }else{
          this.controlRect(address,rect);
          const dialog=address===this.modal?.control&&control.window&&this.windows.get(control.window)?.owner;
          if(dialog)this.setWindowClip(dialog,undefined,true);
          else if(own&&this.cpu.u32(address+28)&&this.cpu.u32(address+32))
            this.setWindowClip(address,undefined,true);
          else this.windowGc.activate();
        }
        const overlay=this.editors.size&&children.has(address)&&control.focused&&!this.editors.has(address);
        if(overlay)this.display.setForeground(true);
        try{await invoke(this.cpu.u32(this.cpu.u32(address)+41*4),address,rect);}
        finally{
          if(overlay)this.display.setForeground(false);
          if(region||own)this.windowGc.activate();
        }
        if(own&&(this.editors.size||composites.has(address))){
          const table=this.cpu.u32(address),length=await this.componentCount(address,invoke);
          if(length!==undefined){
            const list=new Set<number>();
            for(let i=0;i<length;i++)list.add(await invoke(this.cpu.u32(table+30*4),address,i));
            this.components.set(address,list);
            // CONE draws visible, window-sharing components after their
            // container. Passive labels and images inherit its activation.
            // Editors are composited separately in snapshot().
            for(const ptr of list){
              const child=this.controls.get(ptr);
              if(!child||ptr===address||child.window!==control.window||child.hidden||this.editors.has(ptr))continue;
              if(!child.active&&!this.labels.has(ptr)&&!this.images.has(ptr))continue;
              child.active=true;
              if(region&&!this.repaint.has(ptr)){
                this.controlRect(ptr,rect);
                const area=intersectRects(region,readRect(this.cpu,rect));
                if(area.left>=area.right||area.top>=area.bottom)continue;
                (regions??=new Map()).set(ptr,area);
              }
              children.add(ptr);
              order.delete(ptr);
              order.add(ptr);
            }
          }
        }
      }finally{this.windowGc=original;this.free(rect);}
    }
  }

  wrapText(fixed:FixedArrays){
    const {cpu}=this,widths=fixed.records(cpu.reg(1),4);
    if(widths)return this.fonts.wrapAndClip(cpu.reg(0),widths,cpu.reg(2),cpu.reg(3));
  }

  private gdi(n:number,a:number,b:number){
    const {cpu}=this;
    if(n>=203&&n<=206){
      // MGraphicsDeviceMap is the secondary base at screen + 4. A custom
      // guest map can have different units and cannot use the LCD's DPI.
      if((!this.env||b!==cpu.u32(this.env+72)+4)&&!this.wsDevices.has(b-4)&&!this.bitmaps.hasDevice(b-4))return;
    }
    if(n===97)return [0,2,4,16,256,16,256,65536,16777216,16777216,4096,16777216,16777216,16777216][a];
    if(n===98)return depths[a]; // TDisplayModeUtils::NumDisplayModeBitsPerPixel
    // TRgb static colour constructors return the packed value in r0.
    if(n===121||n===122||n===123||n===127){
      const level=n===121?Number(!!a)*255:n===122?(a&3)*85:n===123?(a&15)*17:a&255;
      return (0xff000000|level*0x010101)>>>0;
    }
    if(n===125||n===130)return indexedColor(n===125?5:6,a)>>>0;
    if(n===126)return (0xff000000|(((a&0xf00)<<8)|((a&0xf0)<<4)|(a&15))*17)>>>0;
    if(n===129||n===133)return (0xff000000|a)>>>0;
    if(n===219||n===222)return cpu.u32(a)&0xffffff; // Color16M, Color16MU
    if(n===287)return a; // Color16MA preserves all four ARGB channels.
    if(n===288)return cpu.u32(a);
    if(n===124||n===128||n===132||n===286){ // TRgb red, blue, green, alpha
      const shift=n===124?16:n===128?0:n===132?8:24;
      cpu.u32(a,(cpu.u32(a)&~(255<<shift))|((b&255)<<shift));
      return 0;
    }
    if(n===131)return fromRgb565(a)>>>0; // TRgb::Color64K(TInt)
    if(n===211){ // TRgb::Difference ignores alpha (sgdi/RGB.CPP).
      const x=cpu.u32(a),y=cpu.u32(b);
      return Math.abs((x&255)-(y&255))+Math.abs((x>>>8&255)-(y>>>8&255))+
        Math.abs((x>>>16&255)-(y>>>16&255));
    }
    if(n===221){
      const rgb=cpu.u32(a);
      return ((rgb>>>8)&0xf800)|((rgb>>>5)&0x7e0)|((rgb>>>3)&31);
    }
    return this.fonts.call('gdi.dll',n);
  }

  call({library,ordinal:n}:LibraryCall,a=this.cpu.reg(0),b=this.cpu.reg(1)):number|undefined{
    // Pixel primitives already have their arguments in the host-call
    // snapshot. Avoid walking the window and graphics-device handlers.
    if(library==='gdi.dll')return this.gdi(n,a,b);
    if(library==='cone.dll'&&(n===165||n===171)){
      if(n===171){this.foregroundObservers.delete(b);return 0;}
      if(this.foregroundObservers.size>=128)throw Error('S60 前台观察者过多');
      this.cpu.range(b,4);
      this.foregroundObservers.add(b);return 0;
    }
    if(library==='cone.dll'&&n===183)return 5|(256<<16); // COEVER.H, TVersion 5.0.256
    if(library==='cone.dll'&&n===250)return Number(this.fs.exists(this.environment()+40,a));
    // No idle screen or slideshow server. Never alter host wallpaper.
    if(library==='aknswallpaperutils.dll'&&(n===1||n===2))return -5;
    if(library==='aknskins.dll'||library==='CAknsBasicBackgroundControlContext'||library==='MAknsControlContext')
      return this.skins.call(library,n,a,b);
    if(library==='fbscli.dll'&&((n>=46&&n<=57)||n===136))return this.bitmaps.bitmapUtil(n,a,b);
    const {cpu,des}=this;
    if(library==='bafl.dll'&&(n>=151&&n<=154||n>=156&&n<=168))
      return this.readResourceValue(n,a,b,cpu.reg(2));
    if(library==='CWindowGc'&&this.gc&&a===this.gc){
      if(n===3)return cpu.u32(this.environment()+72); // CGraphicsContext::Device
      if(n===68)return b?this.activateWindow(b):undefined;
      if(n===69)return this.activateWindow(0);
      // W32STD.H: CWsBitmap adds two BitBlt overloads and BitBltMasked.
      // DrawBitmapMasked is already in the base CGraphicsContext vtable.
      if(n>=70&&n<=72)return this.windowGc.draw(n-70+57);
      if(n===42)return this.windowGc.draw(41);
      return this.windowGc.draw(n);
    }
    // One application window group. The task object holds an RWsSession
    // reference followed by its group ID. No other host tasks are exposed.
    if(library==='apgrfx.dll'){
      const info=this.groupNames.get(a);
      if(info){
        if(n>=69&&n<=71){
          this.groupNames.delete(a);this.groupTitles.delete(a);
          if(n===69)this.free(a);
          return a;
        }
        if(n===194){
          const group=this.windows.get(b);
          if(!group?.group)return -8;
          group.attributes=new Map(info);group.groupTitle={...this.groupTitles.get(a)!};
          return 0;
        }
        if(n===52){
          const group=[...this.windows.values()].find(w=>w.group&&w.groupId===b);
          if(!group&&b!==1)return;
          this.groupTitles.set(a,{...group?.groupTitle??{caption:'',doc:''}});
          this.groupNames.set(a,new Map(group?.attributes));
          return 0;
        }
        if(n===46||n===47){
          if((cpu.u32(b)&0xfffffff)>1024)throw Error('S60 窗口标题过长');
          this.groupTitles.get(a)![n===46?'caption':'doc']=des.read16(b);
          return 0;
        }
        const field=({45:191,51:192,55:195,56:196,65:198,66:197,67:64,68:201} as Record<number,number>)[n];
        if(field){info.set(field,n===66?b:Number(!!b));return 0;}
        if([64,191,192,195,196,197,198,201].includes(n))return info.get(n)??0;
      }
      // MApaAppListServObserver base constructor, the derived class
      // installs its own vtable immediately afterwards.
      if(n===332){cpu.range(a,4);return a;}
      if(n===17||n===18){cpu.u32(a,b);return a;} // TApaTaskList(RWsSession&)
      if(n===13){ // FindApp(TUid) returns TApaTask indirectly in r0.
        const session=cpu.u32(b);
        if(!this.wsSessions.has(session))return;
        const found=this.applicationUid!==0&&this.applicationUid===cpu.reg(2);
        cpu.u32(a,session);cpu.u32(a+4,Number(found));
        return a;
      }
      if(n===123||n===124){cpu.u32(a,b);cpu.u32(a+4,0);return a;}
      // TApaTask::SendMessage may not open a file or reach another
      // installation. There is no window-group message queue yet.
      if(n===112)return this.ownsTask(a)?-5:-1;
      if(n===121){cpu.u32(a+4,b);return 0;}
      if(n===212)return cpu.u32(a+4);
      if(n===213)return Number(!!cpu.u32(a+4));
      // TApaTask can have its own RWsSession. Only the current guest's
      // application group can change focus, never a closed or foreign task.
      if((n===115||n===117)&&this.ownsTask(a)){
        this.foreground=n===117;
        this.updatePriority();
        this.windows.get(this.env+56)!.order=this.foreground?0:-1;
        return 0;
      }
    }
    // InputCapabilities returns a TCoeInputCapabilities by value via r0,
    // including for an editor reached through CCoeControl virtual slot 18.
    if((library==='CEikEdwin'&&n===18||library==='eikcoctl.dll'&&n===1476)&&this.editors.has(b)){
      cpu.fill(a,0,44);return a;
    }
    if(library==='cone.dll'){
      // The browser owns text composition. No guest FEP is installed.
      if((n===355&&b&&b===this.appUi)||(n===270&&this.controls.has(b))){
        cpu.fill(a,0,44);return a;
      }
      if(a&&a===this.appUi){
        // COEAUI.H: menu=10, dialog=50, CBA=60, alert=200. Visible
        // controls still count when dimmed or refusing keyboard focus.
        if(n===356||n===357)
          return Number(this.displayingBetween(n===356?49:9,60)||this.displayingBetween(60,201));
        if(n===358)return Number(this.displayingBetween(b|0,cpu.reg(2)|0));
      }
      if(n===311)return cpu.u32(a);
      if(n===314&&!cpu.u32(a))return 0; // FepAwareTextEditor for empty capabilities
      if(n===315)return cpu.u32(a)&0x02000000;
      if(n===327)return Number(!cpu.u32(a));
    }
    if(library==='ws32.dll'){
      if(this.wsSessions.has(a)){
        if(n===1){
          if(this.wsPending.has(a))throw Error('S60 窗口通知重复');
          cpu.range(b,8);
          setRequestStatus(cpu,b,pending);
          this.wsPending.set(a,b);
          if(this.wsFocus.has(a))this.completeWs(a,0);
          return 0;
        }
        if(n===23){this.completeWs(a,-3);return 0;}
        if(n===72){
          cpu.fill(b,0,16);
          if(this.wsFocus.has(a)){
            cpu.u32(b,21);cpu.u32(b+4,this.wsFocus.get(a)!);
            this.wsFocus.delete(a);
          }
          return 0;
        }
      }
      if(n===5&&this.wsSessions.has(a)&&b<=2){
        this.computeMode=b;
        this.updatePriority();
        return 0;
      }
      // W32STD.H: RWsSession derives from MWsClientClass (two words)
      // and RSessionBase. These handles only address our own virtual LCD.
      if(n===76||n===77){
        if(this.wsSessions.has(a))return;
        cpu.fill(a,0,12);
        return a;
      }
      if(n===70){
        if(this.wsSessions.has(a))return -14;
        if(this.wsSessions.size>=32)return -4;
        cpu.range(a,12);
        cpu.u32(a+8,this.nextWsHandle++);
        this.wsSessions.add(a);
        return 0;
      }
      if(n===68){
        if(this.env&&a===this.env+44)return;
        this.completeWs(a,-3);
        this.sprites.remove(undefined,a);
        this.wsFocus.delete(a);
        if(this.wsSessions.delete(a))cpu.fill(a,0,12);
        return 0;
      }
      if(n===32&&this.wsSessions.has(a))return Number(this.foreground); // virtual focus group ID
      if(n===470&&this.wsSessions.has(this.wsOwner(a)))return 0; // GetFocusScreen: one LCD
      // RWsSession::SetPointerCursorMode. EPointerCursorNone is the only
      // supported mode on the keypad LCD. Do not change the browser cursor.
      if(n===39&&b===0&&this.wsSessions.has(this.wsOwner(a)))return 0;
      if(n===106&&this.windows.has(a))return Number(!this.windows.get(a)!.nonFading&&(!this.foreground||this.systemFaded));
      if(n===69&&this.wsSessions.has(a))return 0;
      // CWsBitmap is a CFbsBitmap with window-server flushing. All LCD
      // draws are synchronous here, so it shares the same FBS backing.
      if(n>=357&&n<=367){
        if((n===361||n===363)&&!this.wsSessions.has(b))return;
        if(n>=365)return this.call({library:'CFbsBitmap',identity:'CFbsBitmap',ordinal:n===365?1:0});
        return this.call({library:'fbscli.dll',identity:'fbscli.dll',ordinal:[22,25,26,30,31,31,32,32][n-357]});
      }
      if(this.gc&&a===this.gc){
        if(n===341)return b?this.activateWindow(b):undefined;
        if(n===292)return this.activateWindow(0);
        if(n>=293&&n<=295)return this.windowGc.draw([39,40,38][n-293]);
        if(n>=332&&n<=335)return this.windowGc.draw(57+(n&1));
        if(n===306||n===307)return this.windowGc.draw(59);
        if(n===467||n===501)return this.windowGc.draw(41);
        if(n===451||n===452)return this.windowGc.draw(n===451?62:63);
      }
      if(n===185||n===187){
        if(!this.wsSessions.has(b)||this.wsDevices.size>=64)return;
        const screen=cpu.u32(this.environment()+72);
        cpu.write(a,cpu.read(screen,8));
        this.wsDevices.set(a,b);
        return a;
      }
      const session=this.wsDevices.get(a);
      if(session&&(n===189||n===190||n===191)){
        this.wsDevices.delete(a);
        if(n===189)this.free(a);
        return 0;
      }
      if(session&&n===184){
        if(!this.wsSessions.has(session))return -8;
        cpu.u32(a+8,this.nextWsHandle++);
        cpu.u32(a+12,cpu.u32(session+4));
        return 0;
      }
      if((session&&this.wsSessions.has(session))||(this.env&&a===cpu.u32(this.env+72))){
        if(n===392)return 7;
        if(n===503&&cpu.u32(b)===0)return 7; // GetScreenModeDisplayMode(const TInt&)
        // One portrait LCD mode. Explicit and default queries must agree.
        if(n===398)return 1;
        if(n===401||n===469)return 0; // CurrentScreenMode / GetScreenNumber
        if(n===415&&b===0){
          const out=cpu.reg(2);
          cpu.range(out,20);
          [240,320,1728,2304,0].forEach((value,i)=>cpu.u32(out+i*4,value));
          return 0;
        }
        if(n===414||n===416){
          if(n===414&&b!==0)return;
          const out=n===414?cpu.reg(2):b;
          cpu.range(out,12);
          cpu.u32(out,240);cpu.u32(out+4,320);cpu.u32(out+8,0);
          return 0;
        }
      }
      // RWsSprite(Base) constructors create an unbound value handle.
      // Construct is a separate request to WSERV, not a window creation.
      if((n>=167&&n<=170)||(n>=370&&n<=373)){
        const session=this.wsOwner(n<200?(n%2?b:0):(n%2?0:b));
        cpu.range(a,8);cpu.u32(a,session);cpu.u32(a+4,0);return a;
      }
      if(n===369){
        const session=cpu.u32(a),parent=this.windows.get(b);
        if(!parent||parent.session!==session||!this.wsSessions.has(session))return -8;
        return this.sprites.construct(a,b,session,()=>this.nextWsHandle++);
      }
      if((n>=162&&n<=166)||n===368)return this.sprites.call(n,a,b);
      if((n>=158&&n<=161)||(n>=278&&n<=281)){
        if(this.windows.size>=512)throw Error('S60 窗口过多');
        const session=n%2?0:this.wsOwner(b);
        this.windows.set(a,{group:n<200,session});
        // RWindowGroup is a value type. The guest may copy a temporary
        // wrapper into its owning control before calling Construct.
        cpu.u32(a,session);cpu.u32(a+4,0);return a;
      }
      if(n===387||n===388){ // Size / Position return TSize / TPoint via hidden r0.
        const entry=this.windows.get(b),owner=entry?.owner;
        if(entry?.standalone){
          const point=n===387?entry.standalone.size:entry.standalone.origin;
          cpu.u32(a,point.x);cpu.u32(a+4,point.y);return a;
        }
        if(!owner)return;
        cpu.write(a,cpu.read(owner+(n===387?28:20),8));return a;
      }
      if(n===275){
        const parent=this.windows.get(b),session=cpu.u32(a);
        if(!parent||parent.session!==session||!this.wsSessions.has(session))return -8;
        if(this.windows.get(a)?.standalone)return -11;
        if(this.windows.size>=512)return -4;
        this.windows.set(a,{session,parent:b,group:false,clientHandle:cpu.reg(2),
          standalone:{origin:{x:0,y:0},size:{x:240,y:320},visible:false,active:false}});
        cpu.u32(a+4,this.nextWsHandle++);return 0;
      }
      if((n===156||n===157)&&!this.windows.get(a)?.session&&this.wsSessions.has(cpu.u32(a))&&!cpu.u32(a+4)){
        if(this.windows.size>=512)return -4;
        this.windows.set(a,{group:true,session:cpu.u32(a)});
      }
      const window=this.windows.get(a);
      if(window){
        // Only the foreground guest receives keys. A capture cannot grab
        // input from the browser or from another emulator session.
        if(window.group&&(n===132||n===133||n===146||n===147)){
          const mask=cpu.reg(2),modifiers=cpu.reg(3);
          if(modifiers&~mask)return -6;
          const captures=window.captures??=new Map();
          if(captures.size>=128)return -4;
          const handle=this.nextWsHandle++,priority=n%2?cpu.u32(cpu.reg(13))|0:0;
          captures.set(handle,{key:b,mask,modifiers,upDown:n>=146,priority});
          return handle;
        }
        if(window.group&&(n===141||n===154)){
          if(window.captures?.get(b)?.upDown===(n===154))window.captures.delete(b);
          return 0;
        }
        if((n===156||n===157)&&window.group){
          if(!this.wsSessions.has(window.session))return -8;
          if(window.groupId)return -11;
          window.groupId=this.nextWsHandle++;
          window.clientHandle=b;window.focusable=n===156||!!cpu.reg(2);
          cpu.u32(a+4,window.groupId);return 0;
        }
        const native=window.standalone;
        if(native){
          if(n===81){native.visible=!!b;return 0;}
          if(n===107){native.active=true;return 0;}
          if(n===85){native.origin=readPoint(cpu,b);return 0;}
          if(n===274||n===80||n===277||n===87){
            const extent=n===277||n===87,size=readPoint(cpu,extent?cpu.reg(2):b);
            if(size.x<0||size.y<0)return -6;
            if(extent)native.origin=readPoint(cpu,b);
            native.size=size;return 0;
          }
          if(n===264||n===263){
            const bounds={left:0,top:0,right:native.size.x,bottom:native.size.y};
            const rect=n===264?bounds:intersectRects(bounds,readRect(cpu,b));
            window.invalid=rect;
            // An active direct-screen client has just drawn on the LCD.
            // Invalidate queues redraw, it must not erase that window here.
            if(native.visible&&native.active&&window.background!==undefined&&!this.direct.ownsWindow(a))
              this.display.background(native.origin,rect,window.background);
            return 0;
          }
        }
        if((n===269||n===270)&&!window.group){
          window.background=n===269?b:undefined;
          if(window.owner)this.invalidateWindow(a,this.windowBounds(window.owner));
          return 0;
        }
        if(n===88&&!window.group){this.pointerFilter(a,b,cpu.reg(2));return 0;}
        if(n===91&&!window.group){window.pointerGrab=!!b;return 0;}
        if(n===92&&!window.group){window.shadowHeight=b|0;return 0;}
        if(n===96&&!window.group){window.shadowDisabled=!!b;return 0;}
        // RWindowBase::SetRequiredDisplayMode returns the actual mode.
        if(n===99&&!window.group)return 7; // EColor64K, as for DisplayMode.
        // WSERV subscriptions belong to this node and expire on Close.
        // A fixed LCD and one foreground task produce no synthetic changes.
        if(n===148&&window.group){window.focusable=!!b;return 0;}
        if(n===140&&window.group){window.keyClickDisabled=!!b;return 0;} // no WSERV key click sound
        if(n===206){window.nonFading=!!b;return 0;}
        if((n===151||n===153)&&window.group){window.screenEvents=n===151;return 0;}
        if(n===216||n===218){window.focusEvents=n===216;return 0;}
        if(n===217||n===219){window.groupEvents=n===217;return 0;}
        if(n===220||n===222){window.groupListEvents=n===220;return 0;}
        if(n===221){
          const control=cpu.reg(2); // W32STD.H TEventControl
          if(control>2)return -6;
          window.modifierEvents={mask:b,control};return 0;
        }
        if(n===223){window.modifierEvents=undefined;return 0;}
        if(n===485||n===486){window.visibilityEvents=n===485;return 0;}
        if(window.owner&&((n>=263&&n<=266)||n===276))return this.redrawWindow(a,window,n,b);
        if(n===389&&window.group)return a===this.env+56?1:window.groupId;
        if(n===224){this.closeWindow(a);return 0;}
        if(n===211||n===212){
          window.order=b|0;
          if(n===212)window.priority=cpu.reg(2)|0;
          return 0;
        }
        if(n===421)return window.order??0;
        if(n===422)return window.priority??0;
        if(n===82&&!window.group)return 7;
      }
    }
    if(library==='cone.dll'&&this.env&&a===this.env){
      // COEMAIN.CPP: observe FEP loading separately from focus changes.
      // The host editor bridge never installs a guest CCoeFep plug-in.
      if(n===150||n===167){
        const observers=n===150?this.focusObservers:this.fepObservers;
        cpu.range(b,4);
        if(observers.has(b))throw Error('S60 输入观察者重复注册');
        if(observers.size>=128)throw Error('S60 输入观察者过多');
        observers.add(b);return 0;
      }
      if(n===163){this.focusObservers.delete(b);return 0;}
      if(n===174){this.fepObservers.delete(b);return 0;}
      if(n===349||n===350)return 0; // Fep() and FepUid() when unloaded
      if(n===169)return 0; // InputCapabilitiesChanged queues a focus event in process.ts
      if(n===153)return this.fonts.fromSpec(b);
      if(n===336)return this.fonts.call('MGraphicsDeviceMap',9);
      // CCoeEnv::Flush(0) submits the current WS command buffer immediately.
      // Our RWsSession rasterises each operation synchronously. Presentation
      // still happens on the next host tick, independently of WS flushing.
      if(n===180&&b===0&&this.wsSessions.has(a+44))return 0;
      if(n===168||n===170){
        const file=this.resourceFile(b);
        if(file)return this.arrays?.fromResource(readResource(file,b),n===168?1:2);
        return;
      }
      if(n===344||n===345){ // AllocReadResourceAsDes8L / AsDes16L
        const data=this.resourceFile(b);
        if(!data)return;
        const bytes=readResource(data,b);
        if(n===345&&bytes.length%2)throw Error('RSC UTF-16 文本字节数必须为偶数');
        const ptr=this.allocate(4+bytes.length);
        cpu.u32(ptr,n===345?bytes.length/2:bytes.length);
        if(bytes.length)cpu.write(ptr+4,bytes);
        return ptr;
      }
      if(n===148){ // CCoeEnv::AddResourceFileL, RSS_SIGNATURE links to record 1.
        const data=this.fs.readResource(b);
        if(typeof data==='number')throw Error('S60 资源文件打开失败 '+data);
        const signature=readResource(data,1);
        if(signature.length!==8)throw Error('S60 资源签名长度无效');
        const link=new DataView(signature.buffer,signature.byteOffset).getUint32(4,true);
        if((link&4095)!==1||link===1)throw Error('S60 资源签名编号无效');
        const offset=link-1,existing=this.files.get(offset);
        if(existing)existing.refs++;
        else{
          if(this.files.size>=128)throw Error('S60 资源文件数量超过预算');
          this.files.set(offset,{data,refs:1});
        }
        return offset;
      }
      if(n===158){
        const file=this.files.get(b);
        if(file&&!--file.refs)this.files.delete(b);
        return 0;
      }
    }
    if(library==='cone.dll'&&[337,339,340,342].includes(n)){
      const id=cpu.reg(2),data=this.resourceFile(id);
      if(!data)return;
      if(n===339||n===342)des.write16(b,readResourceText(data,id));
      else{
        const bytes=readResource(data,id);
        let text='';
        for(let i=0;i<bytes.length;i+=4096)text+=String.fromCharCode(...bytes.subarray(i,i+4096));
        des.write8(b,text);
      }
      return 0;
    }
    if(library==='CDirectScreenAccess'&&(n===0||n===1)){
      const session=this.direct.getSession(a);
      if(session?.address===a&&session.device)this.screens.releaseFonts(session.device);
    }
    const direct=this.direct.call(library,n);
    if(direct!==undefined)return direct;
    if(library==='CFbsBitGc'||library==='CFbsScreenDevice'||library==='bitgdi.dll'||
       library==='scdv.dll'||library==='CDirectScreenBitmap'){
      const device=library==='CFbsScreenDevice'&&this.direct.getSession(a)?.device===a;
      const result=this.screens.call(library,n,this.fs,this.fonts,device);
      if(result!==undefined)return result;
    }
    if(library==='CFbsBitGc'||library==='bitgdi.dll'){
      const session=this.direct.getSession(a);
      if(session?.active){
        if(library==='CFbsBitGc'&&a===session.gc)return this.display.draw(n);
        if((n===139||n===140)&&a===session.gc)return this.display.draw(n===139?57:58,true);
        if(n===115&&a===session.gc&&b===session.region)return 0;
        if(n===53&&a===session.device)return -1; // RHardwareBitmap for the single built-in LCD
        if((n===52||n===58||n===59)&&a===session.device)return 0; // synchronous LCD, including Update(region)
      }
    }
    if(library==='egul.dll'){
      if(n>=49&&n<=56)return this.fonts.logicalFont(n);
      if(n===117)return des.columnText(a,b|0,cpu.reg(2),cpu.reg(3));
      if(n>=95&&n<=97)return this.wrapIcon({bitmap:n===95?a:0,mask:n===95?b:0,external:false,alignment:0});
      const icon=this.icons.get(a);
      if(icon)switch(n){
        case 94:icon.external=!!b;cpu.u32(a+12,Number(icon.external));return 0;
        case 98:case 99:{
          // A self-masked icon may still need the previous image as its mask.
          const key=n===98?'mask':'bitmap',old=icon[key];
          if(old!==b&&old&&icon.mask!==icon.bitmap)this.releasePicture({...icon,bitmap:old,mask:0});
          icon[key]=b;cpu.u32(a+(n===98?8:4),b);return 0;
        }
        case 100:case 101:case 102:
          this.releasePicture(icon);
          this.icons.delete(a);
          if(n===100)this.free(a);
          return n===100?0:a;
        case 143:return Number(icon.external);
        case 144:return icon.mask;
        case 145:return icon.bitmap;
      }
      return egulCall(cpu,this.bitmaps,n);
    }
    if(library==='MGraphicsDeviceMap'||library==='CFont'||library==='fbscli.dll'&&((n>=168&&n<=187)||n===222))
      return this.fonts.call(library,n);
    if(library==='CGraphicsDevice'){
      if((n===0||n===1)&&this.wsDevices.has(a))
        return this.call({library:'ws32.dll',identity:'ws32.dll',ordinal:n===1?189:190});
      if(n===3)return 7; // EColor64K
      if(n===4){cpu.u32(a,240);cpu.u32(a+4,320);return a;}
      // SizeInTwips for the 6120c profile, 2-inch diagonal at 200 dpi.
      if(n===5){cpu.u32(a,1728);cpu.u32(a+4,2304);return a;}
      if((n>=7&&n<=9)||n===17)return this.fonts.call(library,n);
      // CWsScreenDevice overrides the separate MGraphicsDeviceMap base
      // after the primary CBitmapDevice methods in its EABI vtable.
      if(n>=21&&n<=28)return this.fonts.call('MGraphicsDeviceMap',n-19);
      return;
    }
    if(library==='fbscli.dll'&&n===22){
      const file=this.fs.readResource(b);
      return typeof file==='number'?file:this.bitmaps.load(a,file,cpu.reg(2),this.bitmapPath(b));
    }
    if(library==='fbscli.dll'&&n===24){
      const file=this.bitmaps.save(a);
      return typeof file==='number'?file:this.fs.writeResource(b,file);
    }
    if(library==='eikcore.dll'&&(n===190||n===198)&&a&&a===this.env){
      const file=this.fs.readResource(b);
      if(typeof file==='number')return file;
      const path=this.bitmapPath(b);
      return n===190?this.createIcon(file,cpu.reg(2),cpu.reg(3)|0,path):this.createBitmap(file,cpu.reg(2),path);
    }
    if(library==='fbscli.dll'&&(n===31||n===32)){
      const address=this.bitmaps.call(library,n);
      if(!address)return;
      if(!this.bitmapTable){
        this.bitmapTable=this.allocate(8);
        for(let slot=0;slot<2;slot++)cpu.u32(this.bitmapTable+slot*4,this.virtual('CFbsBitmap',slot));
      }
      cpu.u32(address,this.bitmapTable);return address;
    }
    if(library==='CFbsBitmap'&&(n===0||n===1)){
      if(this.bitmaps.call('fbscli.dll',34)===undefined)return;
      if(n===1)this.free(a);
      return 0;
    }
    if(library==='bitgdi.dll'||library==='fbscli.dll'||library==='OffscreenGc'||library==='OffscreenDevice')return this.bitmaps.call(library,n);
    if(library==='apparc.dll'&&n===171){
      // TApaApplicationFactory(ETypeFunction), passed by value to EikStart.
      cpu.u32(a,0);cpu.u32(a+4,b);cpu.u32(a+8,0);
      return a;
    }
    if(library==='apparc.dll'&&(n===300||n===303)){
      // MApaEmbeddedDocObserver / MApaServerAppExitObserver base constructors.
      // No resources are owned here. The derived class installs its own vptr.
      cpu.range(a,4);
      return a;
    }
    if(library==='eikcore.dll'&&n===64){
      // CEikApplication's derived constructor installs its own vtable.
      cpu.u32(a+16,this.environment());
      des.initBuf16(a+28,256);
      return a;
    }
    if((library==='eikcore.dll'&&n===34)||(library==='avkon.dll'&&n===131)){
      cpu.u32(a+8,b);return a;
    }
    if(library==='eikdlg.dll')return this.dialogs.query(n,a,b);
    if(library==='avkon.dll'){
      if(n===2107||n===2108){
        const ptr=this.call({library:'eikctl.dll',identity:'eikctl.dll',ordinal:152});
        if(ptr!==undefined)this.editors.get(ptr)!.mode=2;
        return ptr;
      }
      // Fixed-height legacy faces use the same host font service as Eikon.
      if(n>=1&&n<=11)return this.fonts.systemFont([0,12,16,30,12,13,16,17,19,14,12,5][n]);
      if(n===4068||n===4069||n===4072||n===4073){
        if((!this.env||a!==cpu.u32(this.env+72))&&!this.wsDevices.has(a)&&!this.screens.hasDevice(a)&&
            !this.bitmaps.hasDevice(a)&&this.direct.getSession(a)?.device!==a)return;
        return this.fonts.avkonFont(n);
      }
      // AVKONU.def: interface thunks for the decorator and container.
      if(n>=4009&&n<=4011)return this.navigation(n===4009?2086:n===4010?2094:2095,a-84,b,cpu.reg(2));
      if(n===4026||n===4027)return this.navigation(n===4026?2628:2631,a-92,b,cpu.reg(2));
      if(this.naviPane&&(a===this.naviPane||this.navigationItems.has(a)))return this.navigation(n,a,b,cpu.reg(2));
      switch(n){
        case 379:return this.layoutFont(a,b);
        case 4135:return 0; // Bottom softkeys on the portrait keypad.
        case 37:return this.dialogs.construct(a);
        // AknSettingItemList.h: CAknEnumeratedItemBase stores a TInt and
        // a borrowed TAny*. Only the guest template destructor owns *iValue.
        case 1805:case 1806:
          cpu.range(a,12);
          if(!this.enumeratedTable){
            const table=this.allocate(12);
            cpu.u32(table,this.virtual('avkon.dll',1808));
            cpu.u32(table+4,this.virtual('avkon.dll',1807));
            cpu.u32(table+8,this.virtual('euser.dll',2129));
            this.enumeratedTable=table;
          }
          cpu.u32(a,this.enumeratedTable);cpu.u32(a+4,b);cpu.u32(a+8,cpu.reg(2));
          return a;
        case 1803:case 1804:cpu.u32(a+(n===1803?4:8),b);return 0;
        case 3200:case 3201:return cpu.u32(a+(n===3200?4:8));
        case 1807:case 1808:case 1809:
          if(!this.enumeratedTable)return;
          cpu.u32(a,this.enumeratedTable);
          if(n===1807)this.free(a);
          return a;
        case 2919: // CAknAppUi::StatusPane
          if(a&&a===this.appUi)return this.statusPaneControl();
          return;
        case 2927: // CAknAppUi::SetKeyBlockMode(TAknKeyBlockMode)
          if(!a||a!==this.appUi||b>1)return;
          this.allowChords=b===1;
          return 0;
        // AknIndicatorContainer.cpp: a universal indicator pane starts
        // empty, with unknown IDs reporting EAknIndicatorStateOff. The
        // full-screen profile has no status icons to arrange or animate.
        case 1810:case 1811:case 1812:
          if(!a||a!==this.indicatorPane)return;
          if(n===1810)this.controls.set(a,{active:false,hidden:true});
          if(n===1811)this.invalidateFrame();
          return 0;
        case 2936:
          if(a===this.appUi&&a)return this.commandBar();
          return;
        case 351:
          if(a&&a===this.titlePane)return this.setTitleFromResource(b);
          return;
        case 359:case 360:case 4136:case 4137:
          if(a&&a===this.titlePane)return this.setTitle(b,n===359||n===4136);
          return;
        case 1419:{ // CAknSettingItemList::ListBox, borrowed until list destruction.
          if(!this.settings.model(a))return;
          let box=this.settingBoxes.get(a);
          if(!box){
            box=this.allocate(112+48*4);
            const table=box+112,parent=this.controls.get(a)!;
            cpu.u32(box,table);
            for(let i=0;i<48;i++)cpu.u32(table+4*i,this.virtual('CAknSettingListBox',i));
            cpu.u32(box+12,this.environment());
            cpu.write(box+28,cpu.read(a+28,8));
            cpu.u32(box+40,parent.window??0);
            this.controls.set(box,{active:parent.active,window:parent.window,focused:parent.focused});
            this.settingBoxes.set(a,box);
          }
          return box;
        }
        case 1405:{
          const control=this.controls.get(a);
          if(!control||!this.settings.model(a))return;
          const box=this.settingBoxes.get(a);
          if(box)this.controls.get(box)!.focused=control.focused;
          if(b)this.invalidateFrame();
          return 0;
        }
        case 1421:case 1422:{
          // CAknSettingItemList is a CCoeControl. Plain MCoeView clients
          // also own lists, without a CAknView command handler or CBA.
          const view=this.activeView-4;
          this.settings.create(a,this.isAvkonView(view)?view:0);
          cpu.u32(a+12,this.environment());
          this.controls.set(a,{active:false});
          return a;
        }
        case 1423:case 1424:case 1425:{
          if(!this.settings.destroy(a))return;
          const box=this.settingBoxes.get(a);
          if(box){
            this.settingBoxes.delete(a);this.controls.delete(box);
            this.stack.delete(box);this.repaint.delete(box);this.free(box);
          }
          this.controls.delete(a);this.stack.delete(a);this.repaint.delete(a);
          if(n===1423)this.free(a);
          return a;
        }
        case 3418: // CAknView::StatusPane() delegates to the AppUi factory.
          if(this.isAvkonView(a))return this.statusPaneControl();
          return;
        case 3417:
          if(!this.isAvkonView(b)||!this.window)return;
          cpu.u32(a,0);cpu.u32(a+4,0);
          cpu.u32(a+8,this.window.width);cpu.u32(a+12,this.window.height);
          return a;
        case 417: // Screen and application window in the 6120c profile.
          if(a>1)return 0;
          cpu.u32(b,0);cpu.u32(b+4,0);cpu.u32(b+8,240);cpu.u32(b+12,320);
          return 1;
        case 217: case 218:
          this.appUi=a;cpu.u32(a+4,this.environment());cpu.u32(this.env+36,a);return a;
        case 229: case 1341: case 1544:{
          // Error, information and confirmation notes can be deleted
          // through CBase without ever calling ExecuteLD.
          if(!this.noteTable){
            this.noteTable=this.allocate(96*4);
            for(let i=0;i<96;i++)cpu.u32(this.noteTable+i*4,i===2?
              this.virtual('euser.dll',2129):this.virtual('CAknResourceNoteDialog',i));
          }
          cpu.u32(a,this.noteTable);
          this.notes.add(a);return a;
        }
        case 1366:case 1368:
          if(this.queries.size>=16)throw Error('S60 对话框过多');
          if(this.queries.has(a))return;
          cpu.u32(a,this.listQueryTable());
          this.queries.set(a,{selected:b,current:-1});return a;
        case 1369:case 1370:case 1371:{
          const dialog=this.queries.get(a);
          if(!dialog)return;
          if(dialog.listBox)this.free(dialog.listBox);
          if(dialog.heading)this.free(dialog.heading);
          if(dialog.prompt)this.free(dialog.prompt);
          this.queries.delete(a);
          if(n===1369)this.free(a);
          return a;
        }
        case 3062:case 3064:case 3133:{ // QueryHeading and Heading
          const dialog=this.queries.get(a);
          if(dialog)return dialog.prompt?(dialog.heading??=this.allocate(8)):0;
          return;
        }
        case 1592:case 3159:{
          for(const dialog of this.queries.values()){
            if(!dialog.heading||!dialog.prompt||dialog.heading!==(n===1592?a:b))continue;
            if(n===1592){ // SetTextL(TPtrC16) passed by value in r1/r2
              const length=b&0x0fffffff,ptr=cpu.reg(2);
              if(b>>>28!==1||length>65535||ptr&1)return;
              this.setQueryHeading(dialog,length?cpu.read(ptr,2*length):new Uint8Array());
              return 0;
            }
            // PromptText returns the owned HBufC's mutable TPtr by value.
            const length=cpu.u32(dialog.prompt),capacity=dialog.promptCapacity!;
            if(length>capacity)return;
            cpu.range(a,12);
            cpu.u32(a,0x40000000|length);cpu.u32(a+4,capacity);cpu.u32(a+8,dialog.prompt);
            return a;
          }
          return;
        }
        case 3135:{ // CAknListQueryDialog::ListBox, borrowed until dialog destruction.
          const dialog=this.queries.get(a);
          if(dialog)return dialog.listBox??=this.allocate(8);
          return;
        }
        case 1364:{ // OkToExitL for single-selection dialogs.
          const dialog=this.queries.get(a);
          if(!dialog)return;
          if((b|0)===-1)return 1;
          if((b|0)!==-2&&(b|0)!==-6)return 0;
          if(!dialog.selected)return;
          cpu.u32(dialog.selected,dialog.current);
          return 1;
        }
        case 1352:case 1354:
          if(this.queries.has(a))return 0;
          return;
        case 1350:case 1351:{
          const dialog=this.queries.get(a);
          if(!dialog)return;
          if(n===1350)dialog.items=b;else dialog.ownership=b;
          return 0;
        }
        case 1996:
          if(!this.notes.has(a))return;
          throw Error('应用提示：'+des.read16(b).slice(0,256));
        case 2924: case 367:
          if(!a||a!==this.appUi)return;
          this.window={flags:b,width:240,height:320};
          return 0;
        case 2914: // CAknView's MCoeView subobject is at +4.
          cpu.range(a,80);
          cpu.u32(a+32,this.environment());cpu.u32(a+36,this.appUi);
          this.aknViews.add(a);this.views.add(a+4);return a;
        case 2898:{ // CAknView::BaseConstructL, optional AVKON_VIEW resource.
          if(!this.aknViews.has(a)||cpu.u32(a+76))return;
          if(b){
            const file=this.resourceFile(b);
            if(!file)throw Error('缺少 S60 视图资源文件');
            const data=readResource(file,b);
            if(data.length<21)throw Error('S60 视图资源不完整');
            const view=new DataView(data.buffer,data.byteOffset,data.byteLength);
            cpu.u32(a+40,data[0]);
            for(let i=0;i<5;i++)cpu.u32(a+44+i*4,view.getUint32(1+4*i,true));
            // aknview.h SAknViewInfo: AVKON_VIEW supplies its own menu
            // and optional CBA. Custom button layouts keep raw key handling.
            if(cpu.u32(a+48)&&cpu.u32(a+52)){
              let buttons:CommandButton[]|undefined;
              try{buttons=this.buttonSet(cpu.u32(a+52));}catch{ /* custom CBA */ }
              cpu.u32(a+68,this.createButtonGroup(buttons));
            }
          }
          cpu.u32(a+76,this.allocate(32));
          return 0;
        }
        case 375: // AddViewL registers but does not activate the view.
          if(a!==this.appUi||!this.aknViews.has(b)||this.registeredViews.has(b+4))return;
          this.registeredViews.add(b+4);return 0;
        case 3420: // CAknView::Cba, prefer the view's own button group.
          if(this.isAvkonView(a))return cpu.u32(a+68)||this.commandBar();
          return;
        case 3421:if(this.aknViews.has(a))return this.appUi;return;
        // AknAppUi.h, AknAppUi.cpp. Orientation reports the application's
        // preference. Both automatic and the default CenRep setting follow
        // the device (0), whose only available mode remains 240×320.
        case 2994:{
          if(!a||a!==this.appUi)return;
          const flags=this.window?.flags??0;
          if(!(flags&0x10000)||flags&0x40000)return 0;
          return flags&0x20000?2:1;
        }
        case 207: // SetOrientationL changes only the orientation flags.
          if(!a||a!==this.appUi||!this.window||b>3)return;
          this.window.flags=(this.window.flags&~0x70000)|[0,0x10000,0x30000,0x50000][b];
          return 0;
        case 210:case 2999:
          // AknAppUi.cpp deprecates ELayoutAwareApp. SetLayoutAwareApp
          // ignores its flag and IsLayoutAwareApp always returns ETrue.
          if(a&&a===this.appUi)return Number(n===2999);
          return;
        // CAknAppUiBase and CAknSgcClient query the same per-device flag.
        // The 240x320 profile does not broadcast changes to other tasks.
        case 216:case 3001:
          if(!a||a!==this.appUi)return;
          if(n===3001)return Number(this.systemFaded);
          this.systemFaded=!!b;return 0;
        case 329:return Number(this.systemFaded);
        case 330:this.systemFaded=!!a;return 0;
        case 208:case 2998: // CAknAppUiBase::SetFullScreenApp / IsFullScreenApp
          if(!a||a!==this.appUi)return;
          if(n===2998)return Number(this.fullScreenApp);
          this.fullScreenApp=!!b;
          return 0;
        case 2996: // IsForeground.
          if(a&&a===this.appUi)return Number(this.foreground);
          return;
        case 2933:{ // HideApplicationFromFSW changes task visibility, not focus.
          if(!a||a!==this.appUi)return;
          const group=this.windows.get(this.env+56);
          if(!group?.group)return;
          group.attributes??=new Map([[197,this.applicationUid]]);
          group.attributes.set(64,Number(!!b)); // CApaWindowGroupName::Hidden
          return 0;
        }
        case 4381: // OrientationCanBeChanged compares the physical modes.
          if(a&&a===this.appUi)return 0;
          return;
        case 3002:case 1146:{
          if(n===3002&&this.keySounds)return this.keySounds;
          if(this.sounds.size>=32)throw Error('S60 键音会话超过限制');
          const ptr=this.allocate(20);
          cpu.u32(ptr,ptr+8);cpu.u32(ptr+8,this.virtual('avkon.dll',1151));
          cpu.u32(ptr+12,this.virtual('avkon.dll',1150));cpu.u32(ptr+16,this.virtual('euser.dll',2129));
          this.sounds.set(ptr,[]);
          if(n===3002){
            this.keySounds=ptr;
            if(!this.soundOwner)this.soundOwner=ptr;
          }
          return ptr;
        }
        case 2825:return this.aknEnv||=this.allocate(8);
        case 2816:if(a===this.aknEnv&&a)return 0;return; // No FEP indicator.
        case 1139:case 1140:case 1141:case 1142:case 1143:case 1150:case 1151:case 1152:case 4198:{
          const stack=this.sounds.get(a);
          if(!stack)return;
          if(n===4198)return this.sounds.get(this.soundOwner)?.at(-1)??0;
          if(n===1139)stack.pop();
          if(n===1140&&this.soundOwner===a)this.soundLocked=true;
          if(n===1141){
            if(stack.length>=256)throw Error('S60 键音上下文超过限制');
            stack.push(b);
          }
          if(n===1142)this.soundLocked=false;
          if(n===1143&&!this.soundLocked)this.soundOwner=a;
          if(n>=1150){
            this.sounds.delete(a);
            if(this.keySounds===a)this.keySounds=0;
            if(this.soundOwner===a){this.soundOwner=0;this.soundLocked=false;}
            if(n===1150)this.free(a);
            return a;
          }
          return 0;
        }
      }
      const result=this.settings.call(n,a,b,cpu.reg(2));
      if(result!==undefined)return result;
    }
    if(library==='CAknResourceNoteDialog'&&n<2&&this.notes.delete(a)){
      if(n===1)this.free(a);
      return n===1?0:a;
    }
    if(library==='eikcore.dll'&&n===316)return this.application;
    // CEikAppUi::Document() borrows the document returned by the application's
    // own CreateDocumentL. Its derived class and data live in guest memory.
    if(library==='eikcore.dll'&&n===319&&a&&a===this.appUi)return this.applicationDocument;
    if(this.menuPane&&this.menu.initializing){
      // The default MEikMenuObserver does not modify the resource.
      if(library==='eikcore.dll'&&n===75&&a===this.menuObserver&&cpu.reg(2)===this.menuPane)return 0;
      if(library==='eikcoctl.dll'&&a===this.menuPane){
        if(n===133){
          // CEikMenuPaneItem::SData has three TInt fields and an inline
          // TBuf<40> title. Copy it while the guest's stack frame is live.
          if(cpu.u32(b+12)>>>28!==3||cpu.u32(b+16)!==40)return;
          return this.menu.add(cpu.u32(b)|0,cpu.u32(b+4),cpu.u32(b+8),des.read16(b+12));
        }
        if(n===140)return this.menu.setDimmed(b|0,!!cpu.reg(2));
        if(n===160)return this.menu.deleteRange(b|0,cpu.reg(2)|0);
      }
    }
    if(library==='eikcore.dll'&&n===541){ // MEikCommandObserver base constructor
      cpu.range(a,4);return a;
    }
    if(library==='eikcore.dll'&&n===538){
      // MEikMenuObserver base C2. Empty base constructor, derived class
      // installs its vptr and owns the two reserved words (EIKMOBS.H).
      cpu.range(a,12);return a;
    }
    // MEikAppUiFactory inherits four MObjectProvider slots. Full-screen
    // layout still lets the application update its own hidden title.
    if(library==='MEikAppUiFactory'&&n===20&&a===this.factory&&a)
      return this.statusPaneControl();
    if(library==='MEikAppUiFactory'&&n===13&&a===this.factory&&a){
      if(!this.menuBarControl)this.menuBarControl=this.allocate(8);
      return this.menuBarControl;
    }
    if(library==='eikcoctl.dll'&&a===this.menuBarControl&&a){
      if(n===76)return Number(!!this.menu.frame);
      if(n===90){
        this.currentMenu=undefined;
        this.invalidateFrame();
        return 0;
      }
      if(n===93){this.menuBar=b;return 0;}
    }
    if(library==='MEikButtonGroup'){
      const buttons=this.commandGroups.get(a-88);
      if(!buttons)return;
      // EIKBTGRP.H CommandId returns the configured command even when
      // dimmed or hidden. Key dispatch applies those checks separately.
      if(n===22)return buttons.find(item=>item.position===b)?.id??0;
      if(n===23)return buttons.length;
      if(n===16||n===17)return a-88;
      const ordinal=groupCommands[n];
      if(ordinal===undefined)return;
      cpu.reg(0,a-88);
      try{return this.call({library:'eikcoctl.dll',identity:'eikcoctl.dll',ordinal});}
      finally{cpu.reg(0,a);}
    }
    if(library==='eikcoctl.dll'&&n===1504||library==='CEikLabel'&&n===41){
      const control=this.controls.get(a);
      if(!control)return;
      if(control.hidden)return 0;
      const layout=this.labels.layout(a,control.dimmed,control.colors);
      if(!layout)return;
      const {rect,bounds}=this.controlBounds(a);
      return this.windowGc.drawTextBlock(rect,bounds,layout);
    }
    if(library==='eikcoctl.dll'&&(n>=1115&&n<=1139||n>=1498&&n<=1503||
      n===619||n===618&&!this.images.has(a)))
      return this.labels.call(n,a,b);
    if(library==='CEikCbaButton'&&this.buttonLabels.has(a)){
      if(n===29)return 1;
      if(n===30)return b===0?this.buttonLabels.get(a):0;
    }
    if(library==='CEikImage'||library==='CEikCbaButton'||library==='CEikLabel'||
        library==='CEikButtonGroupContainer'&&this.commandGroups.has(a)){
      if(library==='CEikImage'&&n===41)return this.call({library:'eikcoctl.dll',identity:'eikcoctl.dll',ordinal:1495});
      if(library==='CEikLabel'&&(n===0||n===1))return this.labels.destroy(a,n===1);
      if(library==='CEikImage'&&(n===0||n===1))return this.call({library:'eikcoctl.dll',identity:'eikcoctl.dll',ordinal:n===0?1113:1112});
      // CCoeControl handles focus, geometry changes and child enumeration.
      const base=n===3&&(library==='CEikLabel'||library==='CEikImage')?26:
        n===4?11:n===6?39:n===8?61:n===26?19:n===27?18:n===29?272:undefined;
      if(base!==undefined)return this.call({library:'cone.dll',identity:'cone.dll',ordinal:base});
    }
    if(library==='eikcoctl.dll'&&(n===1110||n===1111)){
      if(!this.imageTable){
        this.imageTable=this.allocate(48*4);
        for(let i=0;i<48;i++)cpu.u32(this.imageTable+4*i,this.virtual('CEikImage',i));
      }
      this.call({library:'cone.dll',identity:'cone.dll',ordinal:64},a);
      this.images.set(a,{bitmap:0,mask:0,external:false,alignment:0});
      cpu.u32(a,this.imageTable);
      return a;
    }
    if(library==='eikcoctl.dll'){
      if((n===1154||n===1162||n===1171)&&a){ // CurrentItemIndex / SetCurrentItemIndex[AndDraw]
        for(const dialog of this.queries.values())if(dialog.listBox===a){
          if(n===1154)return dialog.current;
          dialog.current=b|0;return 0;
        }
      }
      const image=this.images.get(n===1098?b:a);
      if(image)switch(n){
        case 618:image.alignment=b;return 0;
        case 1097:case 1101:
          this.releasePicture(image);
          image.bitmap=b;image.mask=cpu.reg(2);return 0;
        case 1098:{
          const source=this.bitmaps.bitmapSource(image.bitmap);
          cpu.u32(a,source?.width??0);cpu.u32(a+4,source?.height??0);
          return a;
        }
        case 1105:{
          const file=this.fs.readResource(b);
          if(typeof file==='number')return file;
          return this.createIcon(file,cpu.reg(2),cpu.reg(3)|0,this.bitmapPath(b),image);
        }
        case 1106:return Number(image.external);
        case 1107:image.external=!!b;return 0;
        case 1108:image.mask=b;return 0;
        case 1109:image.bitmap=b;return 0;
        case 1112:case 1113:case 1114:
          this.releasePicture(image);
          this.images.delete(a);
          return this.call({library:'cone.dll',identity:'cone.dll',ordinal:n===1112?66:67},a);
        case 1495:return this.drawPicture(a,image);
        case 1496:return image.mask;
        case 1497:return image.bitmap;
      }
    }
    if(library==='eikcoctl.dll'&&n===897)return this.commandBar();
    const buttons=library==='eikcoctl.dll'?this.commandGroups.get(a):undefined;
    if(buttons){
      if(n>=898&&n<=900)return this.call({library:'cone.dll',identity:'cone.dll',ordinal:n===898?66:67});
      if(n===875){
        // DoSetCommandL(position,id,text,bitmap,mask,ESet/EAdd/EPush).
        const op=cpu.argument(6),label=cpu.reg(3);
        if(![0,2,3].includes(b)||op>2||cpu.argument(4)||cpu.argument(5))return;
        this.setButton(buttons,{position:b,id:cpu.reg(2)|0,label:label?des.read16(label):''},op===2);
        return this.updateButtons(a,buttons);
      }
      if(n===880||n===889){
        const next=this.buttonSet(b);
        if(!next)return;
        // CEikCba keeps one stack per position. A push saves the command
        // and dim state, while visibility belongs to the control itself.
        if(n===880&&!next.length)buttons.length=0;
        for(const item of next)this.setButton(buttons,item,n===889);
        return this.updateButtons(a,buttons);
      }
      if(n===1431)return buttons.length;
      if(n===1432)return 3;
      const byPosition=n===892||n>=1922&&n<=1926;
      const button=buttons.find(item=>byPosition?item.position===b:item.id===(b|0));
      switch(n){
        case 892:{
          if(!button)return;
          const id=cpu.reg(2)|0;
          if(button.id===id){
            const previous=button.history?.pop();
            button.id=previous?.id??-1;
            button.dimmed=previous?.dimmed;
            button.label=previous?.label;
          }else{
            const index=button.history?.findIndex(item=>item.id===id)??-1;
            if(index>=0)button.history!.splice(index,1);
          }
          return this.updateButtons(a,buttons);
        }
        case 869:case 1922:if(button)button.dimmed=!!cpu.reg(2);return 0;
        case 886:case 1924:if(button)button.hidden=!cpu.reg(2);return 0;
        case 1434:return button?this.cbaButton(a,button.position):0;
        case 1440:return 0; // CEikCbaButton cannot be cast to CEikCommandButton.
        case 1433:return button?.position??-1;
        case 1436:case 1925:return Number(!!button?.dimmed);
        case 1438:return Number(!!button);
        case 1439:case 1926:return Number(!!button&&!button.hidden);
      }
    }
    if(library==='eikcoctl.dll'&&n===699)return this.statusPane;
    if(library==='eikcoctl.dll'&&n===1380&&b===this.statusPane&&b){
      // PaneRectL returns a TRect via r0. This profile reserves no status
      // strip: all three controls are hosted outside the full LCD client.
      const uid=cpu.reg(2);
      if(uid!==titlePaneUid&&uid!==naviPaneUid&&uid!==indicatorPaneUid)return -1;
      cpu.fill(a,0,16);
      return a;
    }
    if(library==='eikcoctl.dll'&&a===this.statusPane&&a){
      if(n===695){this.statusLayout=b;return 0;}
      if(n===700){this.invalidateFrame();return 0;} // CEikStatusPaneBase::DrawNow
      if(n===1373)return this.statusLayout;
      if(n===324||n===693){this.statusVisible=!!b;return 0;}
      if(n===331||n===703){this.statusDimmed=!!b;return 0;}
      if(n===330||n===701){this.statusFaded=!!b;return 0;}
      if(n===1379)return Number(this.statusVisible);
      if(n===1377)return Number(this.statusDimmed);
      if(n===1375)return Number(this.statusFaded);
      if(n===1371)return b===titlePaneUid||b===indicatorPaneUid||b===naviPaneUid?3:0; // Present | AppOwned
      if(n===1376&&b===naviPaneUid){
        if(!this.naviPane){
          this.naviPane=this.allocate(352);
          const table=this.naviPane+128;
          cpu.u32(this.naviPane,table);
          for(let i=0;i<49;i++)cpu.u32(table+i*4,i===47||i===48?
            this.virtual('avkon.dll',i===47?2631:2628):this.virtual('CAknNavigationControlContainer',i));
          cpu.u32(this.naviPane+92,table+196);
          cpu.u32(table+212,this.virtual('avkon.dll',4027));
          cpu.u32(table+216,this.virtual('avkon.dll',4026));
          cpu.u32(this.naviPane+12,this.environment());
          this.controls.set(this.naviPane,{active:false,hidden:true});
        }
        return this.naviPane;
      }
      if(n===1376&&b===indicatorPaneUid){
        if(!this.indicatorPane){
          this.indicatorPane=this.allocate(80);
          cpu.u32(this.indicatorPane+12,this.environment());
          this.controls.set(this.indicatorPane,{active:false,hidden:true});
        }
        return this.indicatorPane;
      }
      if(n===1376)return b===titlePaneUid?this.titleControl():-1;
    }
    if(library==='eikcore.dll'&&a===this.env&&a){
      // runApplication enters via EApaCommandRun, never the embedded server
      // path. StartedAsServerApp() is false and AppServer() is null even if
      // the guest separately creates an RServer2 for its own local IPC.
      if(n===472||n===473)return 0;
      if(n===264){this.busy=!!b;return 0;}
      if(n===348)return Number(this.busy);
      if(n===346){
        const id=cpu.u32(b),category=cpu.u32(b+4),style=cpu.u32(b+8),zoom=cpu.u32(b+16);
        if(id)return this.layoutFont(id);
        const base=[16,16,12,20][category];
        if(!base||style>7||!zoom||zoom>32000)return;
        return this.fonts.systemFont(Math.min(512,Math.max(1,Math.round(base*zoom/1000))),style<=3?style:0);
      }
      if(n===327){
        const control=this.controls.get(cpu.reg(2));
        if(control)return control.colors?.get(b)??logicalColor(b);
      }
      if(n===326){
        if(!this.factory){
          const table=this.allocate(27*4);
          for(let slot=0;slot<27;slot++)cpu.u32(table+4*slot,this.virtual('MEikAppUiFactory',slot));
          this.factory=this.allocate(4);
          cpu.u32(this.factory,table);
        }
        return this.factory;
      }
      if(n===352)return this.layoutFont(0x101);
      if(n===354)return this.layoutFont(0x102);
      if(n===333||n===322||n===323)return this.layoutFont(0x103);
    }
    if(library==='eikcore.dll'&&n===339)return 7;
    if((library==='avkon.dll'&&n===2997)||(library==='eikcore.dll'&&n===315)){
      // ClientRect is also queried before the first application window exists.
      cpu.u32(a,0);cpu.u32(a+4,0);
      cpu.u32(a+8,this.window?.width??240);cpu.u32(a+12,this.window?.height??320);
      return a;
    }
    if(library==='etext.dll'||library==='eikcore.dll'||library==='CFormatLayer'){
      const result=this.formats.call(library,n);
      if(result!==undefined)return result;
    }
    if(library==='etext.dll'){
      if(n===152){
        const editor=this.documents.get(a);
        if(!editor||b>65535-editor.text.length)return;
        des.charge(2*(b+editor.text.length));
        editor.text+='\u2029'.repeat(b);
        this.insertFormat.delete(editor);
        this.invalidateFrame();
        return 0;
      }
      if(n===168||n===164){
        const editor=this.documents.get(a);
        if(!editor)return;
        if(n===164)return this.editorCharFormat(editor,b,cpu.reg(2),cpu.reg(3),0);
        this.insertFormat.delete(editor);
        return 0;
      }
      if(n===110||n===112||n===113){cpu.u32(a,n===113?0:0xffffffff);return 0;}
      if(n===87||n===88){ // TCharFormat, TFontPresentation, TFontSpec
        const name=n===87?des.read16(b):'';
        if(name.length>24)return;
        cpu.fill(a,0,112);
        cpu.u32(a+4,0xff000000);cpu.u32(a+12,0xffffffff);
        cpu.u32(a+40,name.length);
        for(let i=0;i<name.length;i++)cpu.u16(a+44+2*i,name.charCodeAt(i));
        cpu.u32(a+96,n===87?cpu.reg(2):100);
        return a;
      }
    }
    if(library==='form.dll'){
      if(n===234){
        const field=this.textLayouts.get(a);
        if(!field)return;
        // The native editor currently supports single-line input only.
        return this.editors.get(field)!.text.split(/[\u2028\u2029\n]/).length;
      }
      const owner=this.textViews.get(a);
      if(owner&&n===159){
        this.editors.get(owner)!.cursorWeight=Math.max(1,Math.min(240,b|0));return 0;
      }
      if(owner&&n===163){
        this.editors.get(owner)!.cursorXor=b;return 0;
      }
      if(owner&&n===167){
        this.editors.get(owner)!.options.set(1034,b);return 0;
      }
      if(owner&&n===181){cpu.u32(a+4,b);cpu.u32(a+8,cpu.reg(2));return 0;}
    }
    if(library==='CGlobalText'){
      if(n===11||n===12){
        const editor=this.documents.get(b);
        if(!editor)return;
        let view=this.documentViews.get(editor);
        if(view?.text!==editor.text){
          if(view?.view)this.free(view.view);
          view={text:editor.text,segment:0,view:0};
          this.documentViews.set(editor,view);
        }
        return readDocumentView(cpu,des,this.allocate,view,a,cpu.reg(2),n===12?cpu.reg(3):undefined);
      }
      const doc=this.documents.get(a);
      if(!doc)return;
      if(n===19)return doc.text.length;
      if(n===45)return this.editorCharFormat(doc,b,cpu.reg(2),cpu.reg(3),cpu.argument(4));
      if(n===7){this.insertFormat.delete(doc);doc.setText('');return 0;}
      if(n>=8&&n<=10){ // Same editable-text slots as EText.primary.
        const value=cpu.reg(2),remove=n===10?value:0;
        if(b+remove>doc.text.length)return;
        if(n===8&&cpu.u32(value)>0x10ffff)return;
        if(n===9&&des.source(value,2).length>65535)throw Error('S60 编辑框内容过长');
        const insert=n===10?'':n===9?des.read16(value):String.fromCodePoint(cpu.u32(value));
        const length=doc.text.length-remove+insert.length;
        if(length>65535)throw Error('S60 编辑框内容过长');
        des.charge(2*length);
        const format=this.insertFormat.get(doc);
        if(format&&format.position===b&&insert&&!doc.text.length)this.applyEditorStyle(doc,format);
        this.insertFormat.delete(doc);
        const cursor=doc.cursor,anchor=doc.anchor;
        doc.setText(doc.text.slice(0,b)+insert+doc.text.slice(b+remove));
        doc.cursor=Math.min(cursor,doc.text.length);
        doc.anchor=Math.min(anchor,doc.text.length);
        this.invalidateFrame();
        return 0;
      }
      if(n===13||n===14){ // CEditableText::Extract
        const start=cpu.reg(2);
        const count=n===13?doc.text.length-start:cpu.reg(3);
        if(start+count>doc.text.length||start>doc.text.length)return;
        des.write16(b,doc.text.slice(start,start+Math.min(count,cpu.u32(b+4))));
        return 0;
      }
    }
    if((library==='CEikEdwin'&&n<2)||(library==='eikcoctl.dll'&&n>=1093&&n<=1095)||
        (library==='eikctl.dll'&&[85,86,87,154,155,156,272,273,274,319,320,321].includes(n))){
      if(!this.editors.has(a))return;
      const deleting=[1,1093,85,154,272,319].includes(n);
      return this.call({library:'cone.dll',identity:'cone.dll',ordinal:deleting?66:67});
    }
    if(library==='CAknSettingListBox'&&this.controls.has(a)){
      // The setting list paints its own rows and selection in listFrame.
      if(n===26||n===27||n===41){this.invalidateFrame();return 0;}
      if(n===29)return 0;
    }
    if(library==='CEikEdwin'&&this.editors.has(a)){
      if(n===26||n===27){
        if(this.controls.get(a)?.active)this.repaint.add(a);
        return 0;
      }
      if(n===3)return this.call({library:'eikcoctl.dll',identity:'eikcoctl.dll',ordinal:980});
      if(n===7&&this.editors.get(a)?.secret)
        return this.call({library:'eikctl.dll',identity:'eikctl.dll',ordinal:138}); // ConstructFromResourceL
      if(n===5)return this.call({library:'cone.dll',identity:'cone.dll',ordinal:62}); // SetDimmed
      if(n===4||n===6||n===8)return this.call({library:'cone.dll',identity:'cone.dll',ordinal:n===4?11:n===6?39:61});
      if(n===41)return 0; // Composited after the owning window is painted.
    }
    if((library==='eikctl.dll'&&(n===316||n===269||n===271||n===152))||(library==='eikcoctl.dll'&&n===1090)){
      if(!this.editorTable){
        this.editorTable=this.allocate(96*4);
        for(let i=0;i<96;i++)cpu.u32(this.editorTable+4*i,this.virtual('CEikEdwin',i));
      }
      cpu.u32(a,this.editorTable);
      cpu.u32(a+12,this.environment());
      this.controls.set(a,{active:false});
      if(this.editors.size>=128)throw Error('S60 编辑框过多');
      this.editors.set(a,new Editor(n===152,n===269||n===271));
      return a;
    }
    if(library==='eikcoctl.dll'){
      // Inline editor scrolling has no separate bar consuming layout space.
      if(n===1353&&this.scrollbars.has(a)&&b<=1)return 0;
      if(n===660&&this.scrollbars.has(a)){
        cpu.u32(a,b);cpu.u32(a+4,cpu.reg(2));return 0;
      }
      const editor=this.editors.get(a);
      if(!editor)return;
      switch(n){
        case 715:case 716:case 961:case 969:case 970:case 971:case 973:case 993:case 995:case 1000:case 1006:
        case 1017:case 1026:case 1027:case 1034:case 1062:case 1065:case 1066:case 1068:case 1070:case 1074:
          editor.options.set(n,b);return 0;
        case 1050:case 1051:return this.editorBars(a);
        case 1052:this.invalidateFrame();return 0; // Inline scrolling follows the cursor on repaint.
        case 1057:this.insertFormat.delete(editor);return 0;
        case 1054:case 1067:editor.mode=b;return 0;
        case 1058:return this.constructEditor(a,b,editor,false);
        case 1064:return editor.mode;
        case 954:editor.anchor=0;editor.cursor=editor.text.length;return 0;
        case 958:return editor.move(b,!!cpu.reg(2));
        case 980:
          if(cpu.reg(2)!==1||!this.controls.get(a)?.focused)return 0;
          return editor.offer(cpu.u32(b),cpu.u32(b+4));
        case 972:editor.limit=b;return 0;
        case 1021:case 1023:
          editor.cursor=Math.min(editor.cursor,editor.text.length);
          if(this.controls.get(a)?.active)this.repaint.add(a);
          return 0;
        case 975:case 976:
          if(b>editor.text.length)return;
          editor.anchor=n===976?cpu.reg(2):cpu.reg(2)?editor.anchor:b;
          editor.cursor=b;return 0;
        case 1035:return this.call({library:'cone.dll',identity:'cone.dll',ordinal:39});
        case 950:
          editor.flags=b;editor.limit=cpu.reg(3);
          this.editorBars(a);
          return 0;
        case 1083:return this.call({library:'cone.dll',identity:'cone.dll',ordinal:61});
        case 1485:return 0;
        case 1481:return 0;
        case 1088:editor.options.set(n,b);return 0;
        case 962:case 966:
          if(this.controls.get(a)?.active)this.repaint.add(a);
          return 0;
        case 1082:
          editor.setText(b?this.fonts.readText(b):'');
          return 0;
        case 1456:return Number(!!editor.options.get(961));
        case 1458:return editor.text.length;
        case 1470:return editor.text.length?this.heapText(editor.text):0;
        case 1473:return Math.abs(editor.cursor-editor.anchor);
        case 1486:return this.document(editor);
        case 1488:des.write16(b,editor.text);return editor.text.length;
        case 1457:case 1490:{
          // TextLayout and TextView return distinct, editor-owned objects.
          const objects=n===1457?this.textLayouts:this.textViews;
          for(const [view,owner] of objects)if(owner===a)return view;
          const view=this.allocate(32);
          objects.set(view,a);return view;
        }
        case 1491:return editor.cursor;
      }
    }
    if(library==='eikctl.dll'){
      const editor=this.editors.get(a);
      if(!editor)return;
      if(n===249&&editor.rich)return this.call({library:'eikcoctl.dll',identity:'eikcoctl.dll',ordinal:980});
      if(n===264&&editor.rich||n===310&&!editor.secret)return this.constructEditor(a,b,editor,true);
      if(n===492||n===497)return this.document(editor);
      if(n===447||n===491)return 0; // Composited child Draw.
      if(n===267||n===313)return this.call({library:'cone.dll',identity:'cone.dll',ordinal:61});
      if(n===442)return editor.text.length;
      if(n===445||n===450)return editor.limit;
      if(n===449){des.write16(b,editor.text);return 0;}
      if(n===138){ // SECRETED stores only the maximum length.
        editor.limit=this.readResourceValue(152,b,0,0)!;
        return 0;
      }
      if(n===124){editor.limit=b;return 0;}
      if(n===142&&editor.secret){
        // CEikSecretEditor borrows the background control context. A null
        // context explicitly selects the unskinned background.
        editor.options.set(n,b);
        this.invalidateFrame();
        return 0;
      }
      if(n===123&&editor.secret){
        // The password overlay takes its clip and baseline from the new
        // control rectangle. Never copy the password into a host widget.
        this.invalidateFrame();
        if(this.controls.get(a)?.active)this.repaint.add(a);
        return 0;
      }
      if(n===125&&editor.secret){
        if(cpu.reg(2)!==1||this.editorAt()!==editor)return 0;
        return editor.offer(cpu.u32(b),cpu.u32(b+4));
      }
      if(n===118||n===130||n===134){editor.options.set(n,b);return 0;}
      if(n===148||n===151){
        editor.setText(n===148?'':this.fonts.readText(b));
        return 0;
      }
      if(n===300){
        editor.options.set(n,cpu.u32(b+36));
        return 0;
      }
      if(n===299){
        editor.options.set(n,cpu.u32(b+4));return 0;
      }
      if(n===289||n===239){
        if(b&&this.call({library:'cone.dll',identity:'cone.dll',ordinal:39})===undefined)return;
        editor.flags=cpu.argument(4);editor.limit=cpu.reg(3);
        this.editorBars(a);
        return 0;
      }
    }
    if(library==='cone.dll'){
      switch(n){
        case 2:case 3:case 4:case 5:
          if(this.statics.has(b)||this.statics.size>=512)throw Error('S60 CCoeStatic 注册失败');
          this.statics.set(b,a);return a;
        case 6:case 7:case 8:
          for(const [key,value] of this.statics)if(a===value){
            this.statics.delete(key);
            if(n===6)this.free(a);
            return 0;
          }
          return;
        case 93:return 0; // MObjectProvider::MopNext
        case 396:case 397: // non-virtual thunks for the second base
          if(!this.controls.has(a-4))return;
          return n===396?0:cpu.u32(a-4+48);
        case 137:return this.statics.get(b)??0;
        case 181:return this.statics.get(a)??0;
        case 182:return this.environment();
        case 273:{ // PositionRelativeToScreen: owning windows plus any shared-window offset.
          let window=this.controls.get(b)?.window;
          if(!window)return;
          const own=this.windows.get(window)?.owner===b;
          let x=own?0:cpu.u32(b+20),y=own?0:cpu.u32(b+24);
          let remaining=this.windows.size;
          while(window){
            if(!remaining--)return;
            const node=this.windows.get(window);
            if(!node)return;
            if(node.owner){x+=cpu.u32(node.owner+20);y+=cpu.u32(node.owner+24);}
            window=node.parent;
          }
          cpu.u32(a,x);cpu.u32(a+4,y);return a;
        }
        case 277:case 286:{
          if(!this.controls.has(b))return;
          const source=b+(n===277?28:20);
          cpu.write(a,cpu.read(source,8));return a;
        }
        case 276: // CCoeControl::Rect() is relative to the window being drawn.
          if(!this.controls.has(b))return;
          return this.controlRect(b,a);
        case 672:this.views.add(a);return a;
        case 202:case 203:case 209:{
          const address=n===202?b:cpu.reg(2),view=n===202?0:b;
          if(a!==this.appUi||!this.controls.has(address)||view&&!this.views.has(view))return;
          const priority=cpu.reg(n===202?2:3)|0,flags=cpu.argument(n===202?3:4);
          this.stack.set(address,{view,priority,flags});return 0;
        }
        case 211:case 219:
          if(a!==this.appUi)return;
          this.stack.delete(n===211?b:cpu.reg(2));return 0;
        case 210:if(a===this.appUi)return 0;return;
        case 206:
          if(!this.views.has(b))return;
          this.registeredViews.add(b);return 0;
        case 207:
          this.registeredViews.delete(b);
          if(this.defaultView===b)this.defaultView=0;
          if(this.activeView===b)this.activeView=0;
          return 0;
        case 213:
          if(!this.registeredViews.has(b))return;
          this.defaultView=b;return 0;
        // CONEU.DEF: stateless observer bases, including
        // MCoeForegroundObserver. The derived class installs the vptr.
        case 640:case 643:case 644:case 645:case 648:case 649:case 652:case 655:case 656:case 657:
        case 660:case 661:case 662:case 663:case 664:return a;
        case 64: case 65: // CCoeControl derives from CBase and MObjectProvider.
          cpu.u32(a+12,this.environment());
          this.controls.set(a,{active:false});return a;
      }
      const control=this.controls.get(a);
      if(!control)return;
      switch(n){
        case 18:case 19:return 0; // Base SizeChanged (no layout manager) and FocusChanged.
        case 42:return 0; // Default CCoeControl::PrepareForFocusLossL has no validation.
        case 26:case 275:return 0; // Base OfferKeyEventL and Draw.
        case 592:{ // CCoeControl::InitComponentArrayL, idempotent for this owner.
          if(!this.componentArrays.has(a)){
            const array=this.allocate(8);
            cpu.u32(array,0);cpu.u32(array+4,a);
            this.componentArrays.set(a,array);
          }
          return 0;
        }
        case 607:case 616:return this.componentArrays.get(a);
        case 715:return Number(this.componentArrays.has(a));
        case 265:return this.componentArrays.has(a)?undefined:0;
        case 272:return 0; // Base control has no children until an insertion is supported.
        case 66:case 67:case 68:{
          this.redrawAreas.delete(a);
          const array=this.componentArrays.get(a);
          if(array){this.componentArrays.delete(a);this.free(array);}
          const window=control.window;
          if(window&&this.windows.get(window)?.owner===a){
            this.closeWindow(window);
            this.free(window);
          }
          const editor=this.editors.get(a);
          if(editor){
            for(const map of [this.scrollbars,this.textViews,this.textLayouts]){
              for(const [ptr,editorAddress] of map)if(editorAddress===a){map.delete(ptr);this.free(ptr);}
            }
            const view=this.documentViews.get(editor);
            if(view?.view)this.free(view.view);
            this.documentViews.delete(editor);
            for(const [ptr,document] of this.documents)if(document===editor){this.documents.delete(ptr);this.free(ptr);}
            this.editors.delete(a);
          }
          if(this.commandGroups.delete(a)){
            if(this.cba===a)this.cba=0;
            for(const child of this.buttonControls.get(a)?.values()??[]){
              this.labels.destroy(this.buttonLabels.get(child)!,true);
              this.buttonLabels.delete(child);
              this.controls.delete(child);this.stack.delete(child);this.repaint.delete(child);this.free(child);
            }
            this.buttonControls.delete(a);
          }
          this.components.delete(a);this.controls.delete(a);this.stack.delete(a);this.repaint.delete(a);
          if(n===66)this.free(a);
          return a;
        }
        case 11:return this.setVisible(control,a,!!b);
        case 54:control.inheritVisibility=!!b;return 0;
        case 32:
          if(!control.window||this.pointerFilter(control.window,4,0)===undefined)return;
          return 0;
        case 16:control.observer=b;return 0;
        case 27:{ // CCoeControl::OverrideColorL(TInt, TRgb), colour passed by value.
          const colors=control.colors??=new Map();
          if(!colors.has(b)&&colors.size>=128)throw Error('S60 控件颜色数量超限');
          colors.set(b,cpu.reg(2));
          return 0;
        }
        case 283:{ // GetColor leaves the output untouched when there is no override.
          const color=control.colors?.get(b);
          if(color===undefined)return 0;
          cpu.u32(cpu.reg(2),color);return 1;
        }
        case 285:return control.observer??0;
        // COECNTRL.H: the borrowed MCoeControlContext follows iCoeEnv.
        case 34:cpu.u32(a+16,b);return 0;
        case 49:
          if(!this.controls.has(b))return;
          cpu.u32(a+16,cpu.u32(b+16));return 0;
        case 261:return cpu.u32(a+16);
        case 60:
          if(b)this.losingFocus.delete(a);
          else if(control.focused&&this.focusObservers.size)this.losingFocus.add(a);
          control.focused=!!b;
          if(control.active&&cpu.reg(2))this.repaint.add(a);
          return 0;
        case 289:{
          if(control.focused!==undefined)return Number(control.focused);
          // A foreground view with no explicit SetFocus receives focus
          // through the control stack. Never override an explicit owner.
          if(!this.foreground||!this.stack.has(a))return 0;
          const targets=this.keyTargets();
          return Number(targets[0]===a&&!targets.some(ptr=>this.controls.get(ptr)?.focused));
        }
        case 62:control.dimmed=!!b;return 0;
        case 284:return Number(!!control.dimmed);
        case 290:return Number(!control.hidden);
        case 17:case 52:case 58:case 63:
          if(n===17||n===63)cpu.write(a+20,cpu.read(b,8));
          if(n!==17)cpu.write(a+28,cpu.read(n===63?cpu.reg(2):b,8));
          return 0;
        case 21:this.setMopParent(a,b);return 0;
        case 444:this.setMopParent(a,b?b+4:0);return 0;
        case 29:return 0; // CCoeControl itself supplies no object
        case 56:return cpu.u32(a+48);
        case 287:
          if(!this.gc){
            this.gc=this.allocate(16);
            const table=this.allocate(80*4);
            cpu.u32(this.gc,table);
            for(let i=0;i<80;i++)cpu.u32(table+i*4,this.virtual('CWindowGc',i));
          }
          return this.gc;
        // CCoeControl::ActivateGc / DeactivateGc target the same
        // standard CWindowGc as the direct ws32 Activate calls.
        case 252:return control.window?this.activateWindow(control.window):undefined;
        case 256:return this.activateWindow(0);
        case 620:{
          if(!control.active||control.hidden||this.repaint.has(a))return 0;
          const own=control.window&&this.windows.get(control.window)?.owner===a;
          const {x,y}=own?{x:0,y:0}:readPoint(cpu,a+20);
          const bounds={left:x,top:y,right:x+cpu.u32(a+28),bottom:y+cpu.u32(a+32)};
          const area=intersectRects(bounds,readRect(cpu,b));
          if(area.left>=area.right||area.top>=area.bottom)return 0;
          this.redrawAreas.set(a,area);
          this.repaint.add(a);return 0;
        }
        case 257:case 280:
          // DrawNow on an inactive or invisible control has no effect.
          if(!control.active || control.hidden)return 0;
          this.redrawAreas.delete(a);
          this.repaint.add(a);return 0;
        case 22:case 23:case 24:case 25:{ // CCoeControl::CreateWindowL
          if(control.window)throw Error('控件已有窗口');
          const parent=n===25||!b?this.environment()+56:n===23?this.controls.get(b)?.window:b;
          const node=parent&&this.windows.get(parent);
          if(!node||this.windows.size>=512)return;
          control.window=this.allocate(16);
          this.windows.set(control.window,{group:false,parent,owner:a,session:node.session});
          if(n===23)this.setMopParent(a,b?b+4:0);
          cpu.u32(a+40,control.window);
          return 0;
        }
        case 35:{ // SetPointerCapture forwards to RWindowBase::SetPointerGrab.
          const node=control.window&&this.windows.get(control.window);
          if(!node||node.group)return;
          node.pointerGrab=!!b;return 0;
        }
        case 39:{ // A non-window-owning child draws on the container window.
          const parent=this.controls.get(b);
          if(!parent?.window||a===b)return;
          if(control.window&&this.windows.get(control.window)?.owner===a){
            if(control.window===parent.window)return;
            this.closeWindow(control.window);
            this.free(control.window);
          }
          control.window=parent.window;
          this.setMopParent(a,b+4);
          cpu.u32(a+40,parent.window);
          return 0;
        }
        case 50:
          if(!this.window)return;
          cpu.u32(a+20,0);cpu.u32(a+24,0);
          cpu.u32(a+28,this.window.width);cpu.u32(a+32,this.window.height);
          return 0;
        case 61:control.active=true;this.repaint.add(a);return 0;
        case 262:return control.window??0; // DrawableWindow returns a pointer.
        case 279:return control.window;
        case 57: { // SetRect. Store TPoint and TSize, not two TPoints.
          const x=cpu.u32(b),y=cpu.u32(b+4),r=cpu.u32(b+8),bottom=cpu.u32(b+12);
          cpu.u32(a+20,x);cpu.u32(a+24,y);
          cpu.u32(a+28,r-x);cpu.u32(a+32,bottom-y);
          return 0;
        }
      }
    }
  }

  // Inline CEikEdwin::ScrollBarFrame() in the 3rd Edition SDK.
  private editorBars(editor:number){
    const current=this.cpu.u32(editor+148);
    if(this.scrollbars.get(current)===editor)return current;
    const bars=this.allocate(8);
    this.cpu.fill(bars,0,8);
    this.scrollbars.set(bars,editor);
    this.cpu.u32(editor+148,bars);
    return bars;
  }

  // EIKGTED.CPP and EIKEDWIN.CPP. RTED shares GTED's fixed header.
  // Both end with CEikEdwin::ReadAknResourceL. Validate the entire record
  // before changing the cursor or exposing the editor to the input bridge.
  private constructEditor(address:number,reader:number,editor:Editor,global:boolean){
    const {cpu}=this;
    const {ptr,length}=this.des.source(cpu.u32(reader),1);
    const at=cpu.u32(reader+4),header=global?16:10,end=at+header+22;
    if(at<ptr||end>ptr+length)throw Error('S60 编辑框资源读取越界');
    const word=(offset:number)=>cpu.u16(at+offset)<<16>>16;
    const limit=word(global?6:8);
    if(limit<0)return;
    if(global){cpu.u32(address+28,word(0));cpu.u32(address+32,word(2));}
    editor.limit=limit;
    editor.flags|=cpu.u32(at+(global?8:0));
    editor.options.set(961,Number(!!(editor.flags&0x2800))); // EReadOnly | EDisplayOnly
    for(const [i,key] of [1062,1070,1066,1068].entries())editor.options.set(key,word(header+2*i));
    editor.mode=word(header+8);
    editor.options.set(1074,cpu.u32(at+header+10));
    cpu.u32(reader+4,end);
    return 0;
  }

  // TResourceReader stores a borrowed TDesC8* and a cursor in its data.
  // Only advance on a complete field, including LTEXT alignment padding.
  private readResourceValue(n:number,a:number,b:number,c:number){
    const {cpu,des}=this;
    const text=n===151||n===156,reader=text?b:a;
    if(n===168){
      const data=des.source(b,1);
      cpu.range(a,8);cpu.u32(a,b);cpu.u32(a+4,data.ptr);return 0;
    }
    const {ptr,length}=des.source(cpu.u32(reader),1),end=ptr+length;
    let at=cpu.u32(reader+4);
    const take=(bytes:number)=>{
      const start=at;
      if(start<ptr||start>end||start+bytes<ptr||start+bytes>end)throw Error('S60 资源读取越界');
      at+=bytes;
      return start;
    };
    let result=0;
    switch(n){
      case 158:case 159:{
        if(!this.arrays)return;
        take(0);
        const {self,offset}=this.arrays.readArray(cpu.read(at,end-at),n===158?1:2,at);
        at+=offset;result=self;break;
      }
      case 151:case 154:case 156:case 157:{
        const width=n>=156?2:1;
        const units=cpu.read(take(1),1)[0];
        if(width===2&&units&&(at&1)&&cpu.read(take(1),1)[0]!==0xab)throw Error('S60 资源文本对齐无效');
        const data=take(units*width);
        if(!text){ // ReadHBufCL returns null for a zero-length LTEXT.
          if(!units)break;
          result=this.allocate(4+units*width);
          cpu.u32(result,units);cpu.write(result+4,cpu.read(data,units*width));
          break;
        }
        cpu.range(a,8);cpu.u32(a,0x10000000|units);cpu.u32(a+4,data);result=a;break;
      }
      case 152:result=cpu.u16(take(2));break;
      case 153:case 166:result=cpu.u32(take(4));break;
      case 160:return take(0);
      case 161:cpu.write(b,cpu.read(take(c),c));break;
      case 162:case 163:take(n===162?-b:b);break;
      case 164:result=cpu.read(take(1),1)[0]<<24>>24;break;
      case 165:result=cpu.u16(take(2))<<16>>16;break;
      case 167:result=cpu.read(take(1),1)[0];break;
      default:return;
    }
    cpu.u32(reader+4,at);return result;
  }

  openReader(address:number,id:number){
    const data=this.resourceFile(id);
    if(!data)throw Error('缺少 S60 界面资源');
    const bytes=readResource(data,id),ptr=this.allocate(4+bytes.length);
    this.cpu.u32(ptr,bytes.length);
    this.cpu.write(ptr+4,bytes);
    this.cpu.u32(address,ptr);this.cpu.u32(address+4,ptr+4);
    this.readers.set(address,{ptr,length:bytes.length});
    return {ptr,close:()=>{
      if(this.readers.get(address)?.ptr===ptr)this.readers.delete(address);
      this.free(ptr);
    }};
  }

  busyMessage(n:number,panel:SystemPanel,nowUs:number){
    if(!this.env||this.cpu.reg(0)!==this.env)return;
    if(n===197)panel.cancelBusy();
    else{
      const value=this.cpu.reg(1),delay=n===271||n===273?this.cpu.reg(2)|0:undefined;
      if(n===268||n===271)panel.showBusy(this.des.read16(value),nowUs,delay);
      else if(n===272||n===273){
        const file=this.resourceFile(value);
        if(!file)return -1;
        panel.showBusy(readResourceText(file,value),nowUs,delay);
      }else return;
    }
    this.invalidateFrame();
    return 0;
  }

  private resourceFile(id:number){
    return this.files.get((id>>>12)*4096)?.data??this.resources;
  }
}
