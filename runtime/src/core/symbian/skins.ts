import type {ArmCpu} from '../handset/arm';
import type {S60Link} from './linker';

// SymbianSource AknsControlContext.h, AknsBackgroundLayout.h and Coemop.h.
// No skin server or ROM skin is installed. Applications still own layout
// contexts and their fallback drawing goes through the real CWindowGc.
const contextUid=0x10005a29;
type Invoke=(address:number,...args:number[])=>Promise<number>;

// GULCOLOR.H TLogicalColor. Use the same light background, dark text and
// blue selection contrast as the built-in Avkon controls on unskinned LCDs.
const paper=0xffffffff,ink=0xff122c49,pale=0xffe4f1fc,muted=0xff6d8196;
const blue=0xff175fa3,pressed=0xff103e70,gray=0xffc4d6e6;
const palette=[
  paper,ink, // window
  paper,ink,pale,ink,blue,paper,pale,muted,muted,pale, // control
  pale,ink,blue,pressed,paper,paper, // dialog
  blue,paper,pressed,paper,paper,ink,blue,paper,muted,muted,pale, // menus
  pale,gray,pressed,blue,ink,paper,muted, // buttons
  ink,pale, // message window
  muted,gray,pale,blue,pale,ink,paper,muted,blue,pressed,gray,muted, // scrollbars
  pale,ink,pale,ink, // toolbar and status pane
  ink,blue,muted,gray,blue, // labels
];
export function logicalColor(index:number){return palette[index];}

export class SkinContexts {
  private instance=0;
  private readonly contexts=new Set<number>();
  private table=0;

  constructor(private readonly cpu:ArmCpu,private readonly allocate:(size:number)=>number,
    private readonly free:(ptr:number)=>void,private readonly virtual:S60Link['virtual'],
    private readonly draw:(gc:number,slot:number,arg:number)=>number|undefined){}

  // MopGetById asks each provider, following MopNext until a match or NULL.
  async controlContext(provider:number,invoke:Invoke){
    const seen=new Set<number>();
    while(provider){
      if(seen.size>=128||seen.has(provider))throw Error('S60 控件对象提供链无效');
      seen.add(provider);
      const vtable=this.cpu.u32(provider);
      const object=await invoke(this.cpu.u32(vtable),provider,contextUid);
      if(object)return object;
      provider=await invoke(this.cpu.u32(vtable+4),provider);
    }
    return 0;
  }

  private create(item:number,rect:number,absolute:number){
    const {cpu}=this;
    const image=cpu.read(item,8),bounds=cpu.read(rect,16);
    if(!this.table){
      const table=this.table=this.allocate((6+7)*4);
      for(let i=0;i<6;i++)cpu.u32(table+4*i,
        i===2?this.virtual('euser.dll',2129):this.virtual('CAknsBasicBackgroundControlContext',i));
      for(let i=0;i<7;i++)cpu.u32(table+24+4*i,this.virtual('MAknsControlContext',i));
    }
    // CBase at +0, MAknsControlContext at +4, iLayout, iParentContext.
    // Allocate the owned 64-byte TAknsBackground in the same heap block.
    const ptr=this.allocate(80),layout=ptr+16;
    cpu.fill(ptr,0,80);
    cpu.u32(ptr,this.table);cpu.u32(ptr+4,this.table+24);
    cpu.u32(ptr+8,layout);
    cpu.write(layout,bounds);cpu.write(layout+16,image);
    cpu.u32(layout+48,absolute);
    this.contexts.add(ptr);
    return ptr;
  }

  private virtualCall(ptr:number,slot:number,arg:number){
    if(!this.contexts.has(ptr))return;
    switch(slot){
      case 0:case 1:
        this.contexts.delete(ptr);
        if(slot===1)this.free(ptr);
        return ptr;
      case 2:case 5:case 6:return 0; // no parameters, no updates, Reserved2
      case 3:return arg<=1?this.cpu.u32(ptr+8+4*arg):0;
      case 4:return Number(arg===0||arg===1); // Unknown or Basic
    }
  }

  call(library:string,n:number,a:number,b:number){
    const {cpu}=this;
    if(library==='MAknsControlContext')return this.virtualCall(a-4,n,b);
    if(library==='CAknsBasicBackgroundControlContext')return this.virtualCall(a,n>=3?n-1:n,b);
    switch(n){
      case 1:case 2:case 3:{ // Background: no image; clear with the current brush and report EFalse.
        if(a&&a!==this.instance||b&&!this.contexts.has(b-4))return;
        const gc=n===3?cpu.reg(2):cpu.reg(3);
        if(!gc)return 0;
        const flags=n===2?cpu.argument(5):0;
        if(flags&4)return 0; // PrepareOnly
        if(!(flags&0x82)&&this.draw(gc,55,cpu.argument(n===3?3:4))===undefined)return;
        if(this.draw(gc,16,1)===undefined)return; // ESolidPen
        return this.draw(gc,19,0); // ENullBrush
      }
      // DrawCachedImage and DrawFrame report EFalse when the theme has
      // no cached image or frame parts. Leave the target GC untouched.
      case 6: // DrawBackground with no matching skin image
      case 7:case 8:case 15:case 16:case 17:return a&&a!==this.instance?undefined:0;
      case 35:return a===contextUid?b:0;
      case 65:return this.create(a,b,cpu.reg(2));
      case 87:return this.instance;
      case 91:return a&&a!==this.instance?undefined:-5; // Preserve the unskinned fallback.
      case 95:return 0; // No ROM theme server.
      case 99:{ // InitSkinSupportL installs one borrowed instance in the UI environment.
        if(!this.instance){
          const ptr=this.allocate(4);
          cpu.u32(ptr,0);
          this.instance=ptr;
        }
        return 0;
      }
    }
    if(!this.contexts.has(a))return;
    const layout=a+16;
    switch(n){
      case 63:
        if(cpu.u32(layout+48))cpu.write(layout+52,cpu.read(b,8));
        return 0;
      case 64:cpu.u32(a+12,b);return 0;
      case 66:cpu.write(layout,cpu.read(b,16));return 0;
      case 67:cpu.write(layout+16,cpu.read(b,8));return 0;
    }
  }
}
