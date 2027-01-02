import type {ArmCpu} from '../handset/arm';
import type {ActiveScheduler} from './active';

type Invoke=(address:number,...args:number[])=>Promise<number>;
export const dialogButtonHeight=30;
interface Dialog {
  line?:{id:number;control:number};
  prepared?:boolean;
  buttons?:number;
  wait?:{address:number;result?:number};
}

// EIKON.RH DIALOG with a single custom DLG_LINE. The guest owns the
// format of the embedded control resource, including its length.
export class AvkonDialogs {
  private readonly dialogs=new Map<number,Dialog>();
  constructor(private readonly cpu:ArmCpu,private readonly allocate:(size:number)=>number,
              private readonly free:(ptr:number)=>void,
              private readonly cone:(ordinal:number,ptr:number,other?:number)=>number|undefined,
              private readonly openReader:(address:number,id:number)=>{ptr:number;close():void},
              private readonly createButtons:(id:number)=>number){}

  has(address:number){return this.dialogs.has(address);}

  control(address:number){return this.dialogs.get(address)?.line?.control;}

  query(ordinal:number,address:number,id:number){
    const dialog=this.dialogs.get(address);
    if(!dialog)return;
    if(ordinal===20){ // MappedCommandId, EIKDIALG.CPP and avkon.hrh.
      if(id===3001||id===3006||id>=0x1000&&id<0x1100)return -1;
      return id;
    }
    if(ordinal===27||ordinal===38)return 0; // default Pre/PostLayoutDynInitL
    if(ordinal===217)return dialog.buttons;
    if(ordinal===196||ordinal===230){
      if(dialog.line?.id===id)return dialog.line.control;
      if(ordinal===196)return 0;
    }
  }
  construct(address:number){
    if(this.has(address))return;
    // CAknDialog C2. The derived E32 constructor sets its own vptr.
    if(this.cone(65,address)===undefined)return;
    this.dialogs.set(address,{});
    return address;
  }

  private slot(address:number,index:number){
    return this.cpu.u32(this.cpu.u32(address)+4*index);
  }

  async destroy(address:number,invoke:Invoke){
    const dialog=this.dialogs.get(address);
    if(!dialog)return;
    this.dialogs.delete(address);
    if(dialog.line)await invoke(this.slot(dialog.line.control,1),dialog.line.control);
    if(dialog.buttons)this.cone(66,dialog.buttons);
    return this.cone(68,address);
  }

  async execute(address:number,id:number,invoke:Invoke){
    await invoke(this.slot(address,46),address,id); // PrepareLC
    return invoke(this.slot(address,47),address); // RunLD
  }

  async run(address:number,invoke:Invoke,scheduler:ActiveScheduler,start:(control:number)=>Promise<number>){
    const dialog=this.dialogs.get(address),{cpu}=this;
    if(!dialog?.prepared||!dialog.line||dialog.wait)return;
    const control=dialog.line.control,rect=this.allocate(16);
    try{
      await invoke(this.slot(address,57),address); // PreLayoutDynInitL
      if(this.cone(50,address)===undefined)return;
      // CCoeControl::MinimumSize returns a TSize via a hidden argument.
      await invoke(this.slot(control,14),rect,control);
      // The popup owns its window. Its single content control can use
      // local coordinates for both Rect() and absolute drawing points.
      for(const offset of [0,4]){
        const extent=cpu.u32(address+28+offset)-(offset?dialogButtonHeight:0);
        const size=Math.min(extent,cpu.u32(rect+offset));
        const origin=Math.floor((extent-size)/2);
        cpu.u32(rect+offset,origin);cpu.u32(rect+offset+8,origin+size);
      }
      this.cone(57,address,rect);
      cpu.u32(rect,0);cpu.u32(rect+4,0);
      cpu.u32(rect+8,cpu.u32(address+28));cpu.u32(rect+12,cpu.u32(address+32));
      this.cone(57,control,rect);
      await invoke(this.slot(control,27),control); // SizeChanged
      await invoke(this.slot(address,58),address); // PostLayoutDynInitL
      this.cone(61,control);
    }finally{this.free(rect);}

    // EIKDIALG.CPP WaitAsRequired. Keep timer and active-object dispatch
    // running while the caller is suspended inside RunLD.
    const wait:NonNullable<Dialog['wait']>={address:this.allocate(8)};
    dialog.wait=wait;
    try{
      await scheduler.call(508,wait.address);
      try{await scheduler.startWait(wait.address,()=>start(control));}
      finally{await scheduler.call(511,wait.address);}
      return wait.result;
    }finally{dialog.wait=undefined;this.free(wait.address);}
  }

  async tryExit(address:number,button:number,invoke:Invoke,scheduler:ActiveScheduler){
    const wait=this.dialogs.get(address)?.wait;
    if(!wait||wait.result!==undefined)return;
    // A Cancel button bypasses validation unless EEikDialogFlagNotifyEsc
    // is set. Other buttons may be vetoed by the derived dialog.
    if(button!==-1){
      await invoke(this.slot(address,48),address); // PrepareForFocusTransitionL
      if(!await invoke(this.slot(address,56),address,button))return 0;
    }
    const mapped=await invoke(this.slot(address,64),address,button);
    wait.result=(mapped|0)===-1?0:button;
    await invoke(this.slot(address,1),address);
    return scheduler.call(507,wait.address);
  }

  async prepare(address:number,id:number,invoke:Invoke){
    const dialog=this.dialogs.get(address),{cpu}=this;
    if(!dialog||dialog.prepared||dialog.line)return;
    const info=this.allocate(20),reader=info+12;
    try{
      const record=this.openReader(reader,id);
      try{
        const length=cpu.u32(record.ptr),start=record.ptr+4;
        // Both legacy CEikDialog and CAknDialog encode the button
        // resource in the same slot. Only synchronous single-line forms.
        if(length<35||![1,0x2001].includes(cpu.u32(start))||cpu.read(start+4,1)[0]||cpu.u32(start+5)||
            cpu.u16(start+13)!==1||cpu.read(start+17,1)[0]||cpu.u32(start+20))return;
        const type=cpu.u16(start+15),lineId=cpu.u16(start+18);
        if(this.cone(25,address)===undefined)return;
        dialog.buttons=this.createButtons(cpu.u32(start+9));
        if(!dialog.buttons)return;
        cpu.fill(info,0,12);
        // EIKFCTRY.H SEikControlInfo returned by value (hidden result ptr).
        await invoke(this.slot(address,51),info,address,type);
        const control=cpu.u32(info);
        if(!control||control===address)return;
        dialog.line={id:lineId,control};
        if(cpu.u32(info+4)||cpu.u32(info+8)||this.cone(39,control,address)===undefined)return;
        cpu.u32(reader+4,start+24);
        await invoke(this.slot(control,7),control,reader); // ConstructFromResourceL
        // Empty trailer, bitmap file and tooltip followed by null form.
        const end=cpu.u32(reader+4);
        if(end!==start+length-11||cpu.u16(end)||cpu.u16(end+2)!==0xffff||
            cpu.read(end+6,1)[0]||cpu.u32(end+7))return;
        dialog.prepared=true;
        return 0;
      }finally{record.close();}
    }finally{this.free(info);}
  }
}
