import type {ArmCpu} from '../handset/arm';
import type {FixedArrays} from './fixed-arrays';
import type {S60Link} from './linker';

interface Column {graphics:boolean;align:number;width:number}
interface List {columns:Map<number,Column>;last:number;icons:number}

// EIKCTLU.DEF and EIKCLBD.CPP: callers may use CColumnListBoxData for
// their own Draw methods, without constructing a system listbox view.
export class ColumnLists {
  private readonly lists=new Map<number,List>();
  private readonly iconArrays=new Set<number>();
  private iconTable=0;
  constructor(private readonly cpu:ArmCpu,private readonly arrays:FixedArrays,
    private readonly allocate:(bytes:number)=>number,private readonly free:(ptr:number)=>void,
    private readonly virtual:S60Link['virtual'],private readonly leave:(reason:number)=>never,
    private readonly invoke:(address:number,...args:number[])=>Promise<number>){}

  private async destroyItems(icons:number){
    const items=this.arrays.takePointers(icons);
    for(const item of items)if(item)await this.invoke(this.cpu.u32(this.cpu.u32(item)+4),item);
  }

  // AknIconArray.cpp: unlike a plain CArrayPtrFlat, the destructor owns
  // every CGulIcon. Detach first so a parent ResetAndDestroy cannot repeat it.
  iconArray(n:number){
    const {cpu}=this,a=cpu.reg(0);
    if(n===238||n===239){
      if(!this.iconTable){
        const ptr=this.allocate(12);
        if(!ptr)this.leave(-4);
        [241,240].forEach((ord,i)=>cpu.u32(ptr+4*i,this.virtual('avkon.dll',ord)));
        cpu.u32(ptr+8,this.virtual('euser.dll',2129));
        this.iconTable=ptr;
      }
      this.arrays.call(259);
      cpu.u32(a,this.iconTable);
      this.iconArrays.add(a);
      return a;
    }
    if(n>=240&&n<=242&&this.iconArrays.delete(a))return this.destroyIcons(a,n===240);
  }

  private async destroyIcons(icons:number,deleting:boolean){
    await this.destroyItems(icons);
    return this.invoke(this.virtual('euser.dll',deleting?266:267),icons);
  }

  icon(ptr:number,index:number){
    const icons=this.lists.get(ptr)?.icons;
    if(icons)return this.arrays.pointerAt(icons,index);
  }

  private async destroy(ptr:number,list:List,deleting:boolean){
    this.lists.delete(ptr);
    const {icons}=list;
    if(icons){
      if(!this.iconArrays.has(icons))await this.destroyItems(icons);
      await this.invoke(this.cpu.u32(this.cpu.u32(icons)+4),icons);
    }
    if(deleting)this.free(ptr);
    return deleting?0:ptr;
  }

  create(){
    const {cpu}=this;
    if(this.lists.size>=256)this.leave(-4);
    const ptr=this.allocate(16);
    if(!ptr)this.leave(-4);
    cpu.u32(ptr,ptr+4);
    cpu.u32(ptr+4,this.virtual('eikctl.dll',222));
    cpu.u32(ptr+8,this.virtual('eikctl.dll',221));
    cpu.u32(ptr+12,this.virtual('euser.dll',2129));
    this.lists.set(ptr,{columns:new Map(),last:-1,icons:0});
    return ptr;
  }

  call(n:number){
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1),index=b|0;
    if(n===216)return this.create();
    const list=this.lists.get(a);
    if(!list)return;
    const column=list.columns.get(index);
    switch(n){
      // SetIconArray transfers the new array. Disposing any previous
      // array is the caller's responsibility, as on the device.
      case 192:list.icons=b;return 0;
      case 203:case 206:case 209:{
        if(index<0)this.leave(-6);
        if(!column&&list.columns.size>=256)this.leave(-4);
        const value=column??{graphics:false,align:0,width:0};
        if(n===203)value.graphics=!!cpu.reg(2);
        else if(n===206)value.align=cpu.reg(2);
        else value.width=cpu.reg(2)|0;
        list.columns.set(index,value);
        list.last=Math.max(list.last,index);
        return 0;
      }
      case 221:case 222:case 223:return this.destroy(a,list,n===221);
      case 458:return list.last;
      case 466:return column?.align??0;
      case 467:return Number(!!column?.graphics);
      case 469:return column?.width??0;
      case 482:return list.icons;
    }
  }
}
