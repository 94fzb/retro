import type {ArmCpu} from '../handset/arm';
import type {ColumnLists} from './column-list';
import type {Descriptors} from './descriptors';
import type {DescriptorArrays} from './descriptor-arrays';
import type {S60Link} from './linker';
import {listStart,type SettingFrame} from './setting-display';

type Invoke=(entry:number,...args:number[])=>Promise<number>;
interface List {
  address:number;
  plain:boolean;
  itemHeight?:number;
  formatted:boolean;
  marquee?:{enabled:boolean;loops:number;step:number;delay:number;interval:number};
  owner:number;
  flags:number;
  model:number;
  view:number;
  drawer:number;
  columns:number;
  scrollbar:number;
  observer?:number;
  emptyText?:string;
  selection?:number;
  items:number;
  ownership:number;
  current:number;
  count:number;
  first:number;
  rows:SettingFrame['rows'];
}

// EIKLBX.H, EIKLBV.H, EIKTXLBM.CPP and aknlists.h. A column list box is
// a real CCoeControl. The application supplies the rows through MDesCArray,
// receives keys first and can forward navigation to the system list.
export class GraphicLists {
  private readonly lists=new Map<number,List>();
  private readonly drawers=new Set<number>();
  private readonly models=new Set<number>();
  private modelTable=0;
  private listTable=0;
  private formattedTable=0;
  private viewTable=0;
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,
      private readonly columns:ColumnLists,private readonly allocate:(n:number)=>number,
      private readonly free:(ptr:number)=>void,private readonly virtual:S60Link['virtual'],
      private readonly cone:(ordinal:number,ptr:number,other?:number)=>number|undefined,
      private readonly arrays?:DescriptorArrays){}

  private table(name:string,slots:number){
    const ptr=this.allocate(4*slots);
    for(let i=0;i<slots;i++)this.cpu.u32(ptr+i*4,this.virtual(name,i));
    return ptr;
  }

  // EIKTXLBM.H / EIKLBM.H. A standalone CTextListBoxModel can also back
  // a guest's own drawing code. It owns no CCoeControl or list view.
  private textModel(n:number,a:number,b:number,invoke:Invoke){
    const {cpu}=this;
    if(n===608||n===609){
      if(this.models.has(a)||this.models.size>=128)throw Error('S60 文本列表模型数量无效');
      if(!this.modelTable){
        // CBase and the +4 MTextListBoxModel subobject each have an EABI
        // address point. Only the primary vtable has ConstructL (slot 6).
        const slots=[611,610,2123,1340,1341,1343,604,607,-4,0,1659,1658,1661,1662,1657,1663];
        const table=this.allocate(8+4*slots.length);
        cpu.fill(table,0,8);
        slots.forEach((ordinal,i)=>cpu.u32(table+8+4*i,ordinal<=0?ordinal:
          this.virtual(ordinal===2123?'euser.dll':'eikcoctl.dll',ordinal)));
        this.modelTable=table+8;
      }
      cpu.range(a,16);
      cpu.u32(a,this.modelTable);cpu.u32(a+4,this.modelTable+40);
      cpu.u32(a+8,0);cpu.u32(a+12,0);
      this.models.add(a);
      return a;
    }
    // ItemText returns a TPtrC16 by value, so 'this' moves to r1.
    const self=(n===1343||n===1663?b:a)-(n>=1657?4:0);
    if(!this.models.has(self))return;
    const items=cpu.u32(self+8),ownership=cpu.u32(self+12);
    switch(n){
      case 604:{
        if(items||b&&cpu.reg(2)>1)return;
        const array=b||this.arrays?.createTextItems();
        if(!array)return;
        cpu.u32(self+8,array);cpu.u32(self+12,b?cpu.reg(2):0);return 0;
      }
      case 605:
        if(!b)return;
        cpu.u32(self+8,b);
        if(items&&items!==b&&!ownership)return invoke(cpu.u32(cpu.u32(items)+4),items).then(()=>0);
        return 0;
      case 606:if(b>1)return;cpu.u32(self+12,b);return 0;
      case 607:case 1657:return 0;
      case 610:case 611:case 612:case 1658:case 1659:{
        this.models.delete(self);
        const deleting=n===610||n===1658;
        const finish=()=>{if(deleting)this.free(self);return deleting?0:self;};
        return items&&!ownership?invoke(cpu.u32(cpu.u32(items)+4),items).then(finish):finish();
      }
      case 1339:case 1341:case 1662:return items;
      case 1340:case 1661:return items?invoke(cpu.u32(cpu.u32(items)+8),items):0;
      case 1342:return ownership;
      case 1343:case 1663:
        if(items)return invoke(cpu.u32(cpu.u32(items)+12),a,items,cpu.reg(2)).then(()=>a);
    }
  }

  private construct(a:number,formatted:boolean,plain=false){
    if(this.lists.size>=32||this.lists.has(a))throw Error('S60 图文列表数量无效');
    if(this.cone(64,a)===undefined)return;
    if(formatted)this.formattedTable||=this.table('CAknDoubleGraphicStyleListBox',72);
    else this.listTable||=this.table('CAknSingleGraphicStyleListBox',72);
    this.viewTable||=this.table('CListBoxView',28);
    this.cpu.u32(a,formatted?this.formattedTable:this.listTable);
    // Opaque, list-owned objects each retain a stable address.
    const model=this.allocate(48),view=model+16,drawer=model+32;
    this.cpu.u32(view,this.viewTable);
    this.lists.set(a,{address:a,formatted,plain,model,view,drawer,columns:this.columns.create(),
      owner:0,flags:0,scrollbar:0,items:0,ownership:0,current:-1,count:0,first:0,rows:[]});
    return a;
  }

  private async destroy(list:List,deleting:boolean,invoke:Invoke){
    const {cpu}=this,{address,items,ownership,columns}=list;
    this.lists.delete(address);
    try{
      if(items&&!ownership)await invoke(cpu.u32(cpu.u32(items)+4),items);
      if(list.selection)await invoke(cpu.u32(cpu.u32(list.selection)+4),list.selection);
      await invoke(cpu.u32(cpu.u32(columns)+4),columns);
    }finally{
      if(list.scrollbar)this.free(list.scrollbar);
      this.free(list.model);
      this.cone(deleting?66:67,address);
    }
    return deleting?0:address;
  }

  // Sample only the visible rows. MdcaPoint returns a TPtrC16 in a hidden
  // argument and may recycle its storage on the next call.
  private async refresh(list:List,invoke:Invoke,selection=list.current){
    const {items}=list,{cpu}=this;
    const count=items?await invoke(cpu.u32(cpu.u32(items)+8),items):0;
    if(count>65536)throw Error('S60 图文列表过长');
    const current=count?Math.min(count-1,Math.max(0,selection)):-1;
    const page=list.plain?Math.max(1,Math.min(32,Math.floor(cpu.u32(list.address+32)/(list.itemHeight??22)))):5;
    const first=list.plain?Math.max(0,Math.min(count-page,Math.min(current,Math.max(list.first,current-page+1)))):
      listStart(count,current);
    const rows:SettingFrame['rows']=[];
    if(count){
      const item=this.allocate(8);
      try{
        for(let i=first;i<Math.min(count,first+page);i++){
          await invoke(cpu.u32(cpu.u32(items)+12),item,items,i);
          if((cpu.u32(item)&0x0fffffff)>4096)throw Error('S60 图文列表条目过长');
          const text=this.des.read16(item);
          if(list.plain){rows.push({label:text,value:''});continue;}
          const parts=text.split('\t');
          const index=parts.length>1?parts.shift()!:'';
          const icon=/^\d+$/.test(index)?this.columns.icon(list.columns,Number(index)):undefined;
          rows.push({label:parts.shift()!,value:parts.join(' '),icon});
        }
      }finally{this.free(item);}
    }
    if(this.lists.get(list.address)!==list||list.items!==items)throw Error('S60 图文列表绘制中被替换');
    Object.assign(list,{current,count,first,rows});
    return 0;
  }

  private async setItems(list:List,items:number,invoke:Invoke){
    const previous=list.items;
    list.items=items;
    if(previous&&previous!==items&&!list.ownership)await invoke(this.cpu.u32(this.cpu.u32(previous)+4),previous);
    return this.refresh(list,invoke);
  }

  // EIKLBO.H: MEikListBoxObserver has a single virtual method and does
  // not derive from CBase. The callback can close the originating list.
  private async report(list:List,event:number,invoke:Invoke){
    const {observer}=list;
    if(observer)await invoke(this.cpu.u32(this.cpu.u32(observer)),observer,list.address,event);
    return 0;
  }

  private async key(list:List,event:number,type:number,invoke:Invoke){
    if(type!==1||!list.count)return 0;
    const code=this.cpu.u32(event);
    if(code===13||code===0xf845){
      if(!this.cpu.u32(event+12))await this.report(list,0,invoke);
      return 1;
    }
    if(code!==0xf809&&code!==0xf80a)return 0;
    const next=list.current+(code===0xf809?-1:1);
    await this.refresh(list,invoke,list.flags&0x1000?(next+list.count)%list.count:next);
    return 1;
  }

  // EIKLBI.H / EIKLBI.CPP. A custom CListItemDrawer is a base subobject
  // of a guest class. Its constructor installs the guest vtable after C2;
  // the cell size, colours and flags are also read by inline methods.
  private drawer(n:number,a:number,b:number,invoke:Invoke){
    const {cpu}=this;
    if(n===414){
      if(this.drawers.size>=256||this.drawers.has(a))throw Error('S60 列表绘制器数量无效');
      cpu.range(a,92);
      cpu.u32(a+12,2);cpu.u32(a+16,10);
      cpu.u32(a+48,0xffffffff);cpu.u32(a+56,0xff275d92);cpu.u32(a+68,0xff000000);
      cpu.u32(a+88,0);
      this.drawers.add(a);
      return a;
    }
    if(n===759||n===760){cpu.u32(a,0);return a;}
    const self=n===1273||n===1275||n===1277||n===1875?b:a;
    if(!this.drawers.has(self))return;
    switch(n){
      case 401:case 403:case 413:{
        const flags=cpu.u32(a+88),set=n===413||n===403&&b!==0;
        let mask=n===403?1:b;
        if(set&&flags&128)mask&=~16;
        cpu.u32(a+88,(set?flags|mask:flags&~mask)&255);
        return 0;
      }
      case 402:case 1274:case 1276:case 1278:return 0; // Base defaults.
      case 404:cpu.write(a+20,cpu.read(b,16));return 0;
      case 405:cpu.u32(a+12,b);return 0;
      case 406:cpu.u32(a+76,b);return 0;
      case 407:cpu.write(a+4,cpu.read(b,8));return 0;
      case 409:cpu.u32(a+16,b);return 0;
      case 410:cpu.u32(a+80,b);return 0;
      case 411:cpu.u32(a+40,b);return 0;
      case 412:cpu.u32(a+72,b);return 0;
      case 415:case 416:case 417:return this.destroyDrawer(a,n===415,invoke);
      case 1271:return cpu.u32(a+16);
      case 1272:return cpu.u32(a+12);
      case 1273:cpu.u32(a,0);cpu.u32(a+4,cpu.u32(b+44));return a;
      case 1275:case 1277:cpu.fill(a,0,n===1275?8:16);return a;
      case 1279:return cpu.u32(a+80);
      case 1281:return cpu.u32(a+40);
      case 1875:cpu.write(a,cpu.read(b+4,8));return a;
    }
  }

  private async destroyDrawer(a:number,deleting:boolean,invoke:Invoke){
    const {cpu}=this,data=cpu.u32(a+72);
    this.drawers.delete(a);
    if(data)await invoke(cpu.u32(cpu.u32(data)+4),data);
    if(deleting)this.free(a);
    return deleting?0:a;
  }

  frame(owner:number,visible:(address:number)=>boolean):SettingFrame|undefined{
    for(const list of this.lists.values()){
      if(list.plain&&!list.count&&!list.emptyText)continue;
      if((owner===list.owner||owner===list.address)&&visible(list.address))
        return {title:'',buttons:[],rows:!list.count&&list.emptyText?[{label:list.emptyText,value:''}]:list.rows,selected:list.current,
          control:list.plain?{address:list.address,rowHeight:list.itemHeight??22}:undefined,
          window:{first:list.first,total:list.count}};
    }
  }

  call(library:string,n:number,invoke:Invoke){
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1);
    if(library==='eikcoctl.dll'&&(n>=604&&n<=612||n>=1339&&n<=1343||n>=1657&&n<=1663)){
      const result=this.textModel(n,a,b,invoke);
      if(result!==undefined)return result;
    }
    if(library==='eikcoctl.dll'&&(n>=401&&n<=417||n===759||n===760||n>=1271&&n<=1281||n===1875))
      return this.drawer(n,a,b,invoke);
    if(library==='avkon.dll'&&(n===2584||n===2585||n===2564||n===2565))return this.construct(a,n<2584);
    if(library==='eikcoctl.dll'&&(n===396||n===397))return this.construct(a,false,true);
    if(!this.lists.size)return;
    const list=this.lists.get(a);
    if(list&&library===(list.formatted?'CAknDoubleGraphicStyleListBox':'CAknSingleGraphicStyleListBox')){
      switch(n){
        case 0:case 1:return this.destroy(list,n===1,invoke);
        case 3:return this.key(list,b,cpu.reg(2),invoke);
        case 4:return this.cone(11,a,b);
        case 6:case 59:{
          const result=this.cone(39,a,b);
          if(result===0){list.owner=b;if(n===59)list.flags=cpu.reg(2);}
          return result;
        }
        case 8:return this.cone(61,a);
        case 26:case 27:case 41:return this.refresh(list,invoke);
        case 29:return 0; // Scrollbars are composed with the visible rows.
      }
    }
    if(library==='CListBoxView'&&n===4){
      for(const box of this.lists.values())if(box.view===a)return box.current;
    }
    // EIKFRLB.CPP / EIKFRLBD.CPP. Both named data accessors return the
    // same object. A formatted row uses tab-separated image, title and
    // subtitle fields, sharing the column list's icon-array ownership.
    if(library==='avkon.dll'){
      if(list?.formatted&&n===3283)return list.drawer;
      if(list?.formatted&&n===3286)return list.model;
      for(const box of this.lists.values())if(box.formatted){
        if(box.drawer===a&&(n===3377||n===3383))return box.columns;
        if(box.columns===a&&(n===2311||n===2313||n===3321))return this.columns.call(n===3321?482:192);
        if(box.columns===a){
          // The static list renderer ellipsizes long labels. Preserve
          // marquee settings without starting a host animation timer.
          if(n===2310)return Number(!!box.marquee?.enabled);
          if(n===2315){
            const state=box.marquee??={enabled:false,loops:0,step:0,delay:0,interval:0};
            state.enabled=!!b;return 0;
          }
          if(n===2322){
            box.marquee={enabled:!!box.marquee?.enabled,loops:b|0,step:cpu.reg(2)|0,
              delay:cpu.reg(3)|0,interval:cpu.argument(4)|0};
            return 0;
          }
        }
      }
    }
    if(library==='eikctl.dll'){
      if(list&&n===453)return list.drawer;
      if(list&&n===455)return list.model;
      if(n===509)for(const box of this.lists.values())if(box.drawer===a)return box.columns;
    }
    if(library!=='eikcoctl.dll')return;
    if(list?.plain)switch(n){
      case 398:case 399:case 400:return this.destroy(list,n===398,invoke);
      case 1270:return list.model;
    }
    if(list)switch(n){
      case 13:return list.selection?invoke(this.virtual('euser.dll',245),list.selection):0;
      case 15:return this.key(list,b,cpu.reg(2),invoke);
      case 16:return list.scrollbar;
      case 29:case 35:return this.refresh(list,invoke);
      case 32:list.observer=b;return 0;
      case 39:return this.report(list,b,invoke);
      case 40:case 389:{
        if(n===389&&!list.plain)return;
        if(b&&b!==list.owner){
          if(this.cone(39,a,b)!==0)return;
          list.owner=b;
        }
        if(n===389){
          list.flags=cpu.reg(2);
          if(!list.items&&this.arrays)list.items=this.arrays.createTextItems();
        }
        return 0;
      }
      case 17:if(!b||b>32767)return;list.itemHeight=b;return this.refresh(list,invoke);
      case 1141:return list.itemHeight;
      case 1140:return Number(b<list.count);
      case 1144:return list.first;
      case 1148:return list.first+list.rows.length-1;
      case 58:return this.cone(61,a);
      case 7:case 8:case 25:case 1160:case 1161:case 1165:case 1177:
        return this.refresh(list,invoke);
      // Scrollbars and row decorations are rendered inline, with no
      // separate component controls while the list has no item editor.
      case 1153:case 1166:return 0;
      case 46:return list.scrollbar||=this.allocate(12);
      case 1154:return list.current;
      case 1157:{
        if(list.selection)return list.selection;
        const ptr=this.allocate(24);
        list.selection=ptr;
        return invoke(this.virtual('euser.dll',259),ptr,4);
      }
      case 1162:case 1171:return this.refresh(list,invoke,b|0);
      case 1178:return list.view;
    }
    for(const box of this.lists.values()){
      if(box.view===a)switch(n){
        case 210:box.emptyText=this.des.read16(b);return 0;
        case 212:return this.refresh(box,invoke,b|0);
        case 1205:return box.first;
        case 1209:return Number(b>=box.first&&b<box.first+box.rows.length);
        case 1212:return box.first+box.rows.length-1;
        case 1213:return box.current;
      }
      if(box.model===a)switch(n){
        case 605:return this.setItems(box,b,invoke);
        case 606:if(b<=1){box.ownership=b;return 0;}return;
        case 1339:return box.items;
      }
      if(box.scrollbar&&box.scrollbar===a){
        if(n===660){cpu.u32(a,b);cpu.u32(a+4,cpu.reg(2));return 0;}
        if(n===654){cpu.u32(a+8,b);return 0;}
      }
    }
  }
}
