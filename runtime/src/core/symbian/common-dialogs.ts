// SymbianSource classicui CommonDialogs EABI: CAknMemorySelectionDialog,
// CAknFileSelectionDialog and CAknCommonDialogsBase::TReturnKey.
import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {SymbianDrives} from './drives';
import type {SymbianKey} from './input';
import type {S60Link} from './linker';
import type {AppUi} from './ui';
import {matches} from './directory';
import {Reader} from './setting-resources';

type Dialog={memory:boolean;title?:string;file?:string;folder?:string;back?:string;cancel?:string};
type Input=()=>Promise<SymbianKey|undefined>;
type Filter={style:number;patterns:string[]};

// Only list public documents on guest drives. There is no access to native
// host paths. E: is the private volume unless this session mounted a card.
export class CommonDialogs {
  private readonly dialogs=new Map<number,Dialog>();
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,
    private readonly drives:SymbianDrives,private readonly ui:Pick<AppUi,'chooseRow'|'dialogResource'>,
    private readonly allocate:(bytes:number)=>number,private readonly free:(ptr:number)=>void,
    private readonly virtual:S60Link['virtual'],private readonly leave:(n:number)=>never){}

  private create(memory:boolean,type:number){
    if(type!==0&&type!==1)return this.leave(-5);
    if(this.dialogs.size>=32)return this.leave(-4);
    const ptr=this.allocate(64);
    if(!ptr)return this.leave(-4);
    const library=memory?'CAknMemorySelectionDialog':'CAknFileSelectionDialog';
    this.cpu.u32(ptr,ptr+32);
    for(let i=0;i<8;i++)this.cpu.u32(ptr+32+i*4,this.virtual(library,i));
    this.dialogs.set(ptr,{memory});
    return ptr;
  }

  private async memory(item:Dialog,ref:number,next:Input){
    const selected=this.cpu.u32(ref)===1?1:0;
    const model={title:item.title||'选择存储位置',selected,
      rows:[{label:'手机存储',value:'C:'},{label:'存储卡',value:this.drives.hasCard?'E:':'E: · 应用私有'}],
      buttons:[item.file||'选择',item.cancel||'取消']};
    const key=await this.ui.chooseRow(model,next);
    if(!key||key==='SoftRight')return 0;
    this.cpu.u32(ref,model.selected);
    return key==='Enter'?2:1;
  }

  // CommonDialogs.rh: RunSelectDlgLD combines a memory picker and a
  // FILESELECTIONDIALOG. Only change the guest descriptor on selection.
  private async select(ref:number,memoryId:number,fileId:number,next:Input,title?:string){
    const memory:Dialog={memory:true},file:Dialog={memory:false,title};
    let locations:{root:string;folder:string}[]=[],root='',folder='',filters:Filter[]=[];
    if(memoryId){
      const data=this.ui.dialogResource(memoryId);
      if(!data)return;
      const r=new Reader(data);
      memory.title=r.text();memory.file=r.text();memory.cancel=r.text();
      locations=r.array(2,()=>({root:r.text(),folder:r.text()}),2);
      r.done();
    }
    if(fileId){
      const data=this.ui.dialogResource(fileId);
      if(!data)return;
      const r=new Reader(data);
      file.title=r.text();file.file=r.text();file.folder=r.text();file.cancel=r.text();file.back=r.text();
      root=r.text();folder=r.text();
      filters=r.array(6,()=>{
        const type=r.word(),style=r.word();
        if(type!==0||style<0||style>1)this.leave(-5); // Filename filters only.
        return {style,patterns:r.array(1,()=>r.text().toLowerCase(),64)};
      },8);
      r.done();
    }
    const selected=this.allocate(4);
    if(!selected)this.leave(-4);
    this.cpu.u32(selected,0);
    try{
      for(;;){
        if(!await this.memory(memory,selected,next))return 0;
        const drive=this.cpu.u32(selected)?'E:':'C:';
        const location=locations.find(entry=>entry.root.slice(0,2).toUpperCase()===drive);
        const path=location?.root||root||'\\';
        if(path[1]===':'&&path.slice(0,2).toUpperCase()!==drive)return this.leave(-21);
        const start=drive+(path[1]===':'?path.slice(2):path)+(location?.folder||folder);
        const result=await this.file(file,ref,next,start,filters);
        if(result!==0)return result;
      }
    }finally{this.free(selected);}
  }

  private async file(item:Dialog,ref:number,next:Input,start=this.des.read16(ref),filters:Filter[]=[]){
    const raw=start.replaceAll('/','\\');
    if(!/^[ce]:\\/i.test(raw)||/^..\\(?:private|system|sys|resource)(?:\\|$)/i.test(raw))
      return this.leave(-21);
    const root=raw.endsWith('\\')?raw:raw+'\\';
    if(!this.drives.hasDirectory(root))return this.leave(-12);
    const stack=[{path:root,selected:0}];
    for(;;){
      const current=stack.at(-1)!,{path}=current;
      const names=this.drives.list(path).filter(name=>path.length!==3||!/^(sys|system|resource|private)$/i.test(name));
      const rows=names.map(name=>{
        const folder=this.drives.stat(path+name).size===undefined;
        return {label:name,value:folder?'文件夹':'',folder};
      }).filter(row=>row.folder||filters.every(filter=>
        filter.patterns.some(p=>matches(p,row.label.toLowerCase()))===(filter.style===0)))
        .sort((a,b)=>Number(b.folder)-Number(a.folder));
      const buttons=['',stack.length===1?item.cancel||'取消':item.back||'返回'];
      const model={title:item.title||path,rows,selected:current.selected,buttons};
      const key=await this.ui.chooseRow(model,()=>{
        buttons[0]=!rows.length?'':rows[model.selected].folder?item.folder||'打开':item.file||'选择';
        return next();
      });
      if(!key)return;
      if(key==='SoftRight'){
        stack.pop();
        if(!stack.length)return 0;
        continue;
      }
      current.selected=model.selected;
      const row=rows[model.selected],file=path+row.label;
      if(row.folder){stack.push({path:file+'\\',selected:0});continue;}
      this.des.write16(ref,file);
      return 1;
    }
  }

  call(library:string,n:number,next:Input){
    const a=this.cpu.reg(0),b=this.cpu.reg(1);
    if(library==='commondialogs.dll'&&n>=18&&n<=20){
      if(this.cpu.reg(n===18?2:3))return; // Observer callbacks not implemented.
      const c=this.cpu.reg(2);
      return this.select(a,b,n===20?c:0,next,n===19?this.des.read16(c):undefined);
    }
    if(library==='commondialogs.dll'&&(n===39||n===67))return this.create(n===67,a);
    const item=this.dialogs.get(a);
    if(!item)return;
    if(library!=='commondialogs.dll'){
      if(library!==(item.memory?'CAknMemorySelectionDialog':'CAknFileSelectionDialog'))return;
      if(n===2)return -5;
      if(n===0||n===1)n=(item.memory?77:47)-n;
      else if(item.memory&&n===3)n=70;
      else return;
    }
    if(item.memory!==(n>=63))return;
    if(n===46||n===47||n===48||n===76||n===77||n===78){
      this.dialogs.delete(a);
      if(n===46||n===76)this.free(a);
      return 0;
    }
    if(n===70)return this.memory(item,b,next);
    if(n===41)return this.file(item,b,next);
    if(n===45||n===75)item.title=this.des.read16(b);
    else if(n===35||n===65)item.file=this.des.read16(b);
    else if(n===36)item.folder=this.des.read16(b);
    else if(n===37)item.back=this.des.read16(b);
    else if(n===38||n===66)item.cancel=this.des.read16(b);
    else return;
    return 0;
  }
}
