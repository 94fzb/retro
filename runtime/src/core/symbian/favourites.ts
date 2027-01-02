import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {FixedArrays} from './fixed-arrays';
import type {S60Link} from './linker';

// FavouritesEngineU.DEF, FavouritesHandle.h and FavouritesLimits.h.
// Applications may inspect the phone's two empty, read-only browser stores.
// Do not read host bookmarks or let an application install links for another.
const library='favouritesengine.dll';
const maxName=50,maxUrl=1024;
const nameOffset=16,urlOffset=nameOffset+8+maxName*2;

export class Favourites {
  private readonly sessions=new Set<number>();
  private readonly handles=new Map<number,number>();
  private readonly lists=new Set<number>();
  private readonly items=new Set<number>();
  private listTable=0;
  private itemTable=0;

  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,private readonly fixed:FixedArrays,
    private readonly next:()=>number,private readonly allocate:(size:number)=>number,
    private readonly free:(ptr:number)=>void,private readonly virtual:S60Link['virtual'],
    private readonly push:(ptr:number)=>void,private readonly leave:(reason:number)=>never){}

  close(session:number){
    if(!this.sessions.delete(session))return false;
    for(const [handle,owner] of this.handles)if(owner===session)this.handles.delete(handle);
    return true;
  }

  private table(deleting:number){
    const table=this.allocate(12);
    this.cpu.u32(table,this.virtual(library,deleting+1));
    this.cpu.u32(table+4,this.virtual(library,deleting));
    this.cpu.u32(table+8,this.virtual('euser.dll',2129));
    return table;
  }

  private destroyItem(address:number,deleting:boolean){
    if(!this.items.delete(address))return;
    if(deleting)this.free(address);
    return deleting?0:address;
  }

  private item(cleanup:boolean){
    if(this.items.size>=256)this.leave(-4);
    this.itemTable||=this.table(48);
    const ptr=this.allocate(urlOffset+8+2*maxUrl);
    const {cpu,des}=this;
    cpu.u32(ptr,this.itemTable);cpu.u32(ptr+4,ptr+8);
    cpu.u32(ptr+8,0);cpu.u32(ptr+12,0);
    des.initBuf16(ptr+nameOffset,maxName);des.initBuf16(ptr+urlOffset,maxUrl);
    this.items.add(ptr);
    if(cleanup)this.push(ptr);
    return ptr;
  }

  call(n:number){
    const {cpu,des}=this,a=cpu.reg(0),b=cpu.reg(1);
    if(n===69){
      if(cpu.u32(a))return -14;
      if(this.sessions.size>=32)return -4;
      const handle=this.next();
      cpu.u32(a,handle);this.sessions.add(handle);
      return 0;
    }
    if(n===23){
      const session=cpu.u32(b);
      if(!this.sessions.has(session))return -8;
      if(cpu.u32(a+4))return -14;
      if(this.handles.size>=64)return -4;
      const name=des.read16(cpu.reg(2)).toLowerCase();
      if(name!=='browserbookmarks'&&name!=='browsersavedpages')return -1;
      const handle=this.next();
      cpu.u32(a,session);cpu.u32(a+4,handle);
      this.handles.set(handle,session);
      return 0;
    }
    if(n===63||n===28||n===21){
      const session=cpu.u32(a),handle=cpu.u32(a+4);
      if(!handle&&n===63)return 0;
      if(this.handles.get(handle)!==session)return -8;
      if(n===63){
        this.handles.delete(handle);cpu.fill(a,0,8);return 0;
      }
      if(n===21)return this.items.has(b)?-21:-6; // KErrAccessDenied
      // GetAll appends matching results, leaving existing items intact.
      return this.lists.has(b)?0:-6;
    }
    if(n===74||n===75){
      if(this.lists.size>=128)this.leave(-4);
      this.listTable||=this.table(76);
      // CFavouritesItemList is an owning CArrayPtrFlat, with the usual
      // euser accessors and a derived destructor for its elements.
      cpu.reg(1,8);
      try{this.fixed.call(259);}
      finally{cpu.reg(1,b);}
      cpu.u32(a,this.listTable);
      this.lists.add(a);
      return a;
    }
    if(n>=76&&n<=78){
      if(!this.lists.delete(a))return;
      for(const ptr of this.fixed.takePointers(a))this.destroyItem(ptr,true);
      return this.fixed.call(n===76?266:267);
    }
    if(n===41||n===42)return this.item(n===42);
    if(n>=48&&n<=50)return this.destroyItem(a,n===48);
    if(n===100||n===101){
      if(!this.items.has(b))return;
      const {ptr,length}=des.source(b+(n===100?urlOffset:nameOffset),2);
      cpu.range(a,8);cpu.u32(a,0x10000000|length);cpu.u32(a+4,ptr);
      return a;
    }
    if(!this.items.has(a))return;
    switch(n){
      case 40:cpu.u32(a+8,b);return 0;
      case 44:if(b>2)return;cpu.u32(a+12,b);return 0;
      case 45:case 46:{
        const url=n===45;
        if(des.source(b,2).length>(url?maxUrl:maxName))this.leave(-22);
        des.write16(a+(url?urlOffset:nameOffset),des.read16(b));
        return 0;
      }
      case 97:return cpu.u32(a+8);
      case 102:return cpu.u32(a+12);
      case 104:case 105:return Number(cpu.u32(a+12)===n-103);
    }
  }
}
