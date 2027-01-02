// SymbianSource mw.classicui: EIKON.RH, avkon.rh, avkon.hrh,
// AknQueryDialog.cpp and aknmessagequerydialog.cpp. Plain confirmations
// and scrollable messages reuse the same modal LCD and softkey routing.
// Text/password entry and list queries follow their own input paths.
import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {S60Link} from './linker';
import {Reader} from './setting-resources';
import type {PanelActions,SystemPanel} from './system-panel';

interface Question {message?:boolean;title?:string;prompt?:string;prepared?:number;heading?:number}
interface Button {id:number;position:number;label:string}

const confirmationCtor=(n:number)=>n===815||n===816||n===818||n===819;
const messageCtor=(n:number)=>n===1964||n===1969||n===1970||n===1975;

function readQuestion(record:Uint8Array,message=false){
  const r=new Reader(record);
  r.link(); // flags
  let title=r.text();
  if(r.link())return; // external pages
  const buttons=r.link(),count=r.word();
  if(count!==2&&(count!==1||message))return;
  let prompt:string|undefined,heading=false;
  for(let i=0;i<count;i++){
    const type=r.word();
    r.text();const id=r.word();r.link(); // DLG_LINE prompt, id, itemflags
    // CAknMessageQueryDialog expects a heading and a message control.
    // AVKON_MESSAGE_QUERY has just one LTEXT, without a query layout/icon.
    if(message&&(id!==i+1||type!==(i===0?0x166f:0x1679)))return;
    if(type===0x166f){ // EAknCtPopupHeadingPane
      heading=true;
      title=r.text()||title;
    }else if(type===0x1679&&message||type===0x1669&&r.word()===2&&prompt===undefined){ // EConfirmationQueryLayout
      prompt=r.text();
    }else return;
    if(type!==0x1679){r.text();r.word();r.word();r.link();} // optional icon and animation
    if(type===0x166f)r.link(); // headinglayout
    r.text();r.text();r.word();r.word();r.text(); // DLG_LINE trailer
  }
  if(r.link()||prompt===undefined)return;
  r.done();
  return {title,prompt,buttons,heading};
}

export class AvkonQueries {
  private readonly questions=new Map<number,Question>();
  private readonly tables=new Map<boolean,number>();
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,
    private readonly allocate:(size:number)=>number,private readonly free:(p:number)=>void,
    private readonly virtual:S60Link['virtual'],private readonly resource:(id:number)=>Uint8Array|undefined,
    private readonly buttons:(id:number)=>Button[]|undefined){}

  has(ptr:number){return this.questions.has(ptr);}
  private headingOwner(ptr:number){
    if(ptr)for(const q of this.questions.values())if(q.heading===ptr)return q;
  }
  handles(n:number,ptr:number){
    return n===806||n===1962||confirmationCtor(n)||messageCtor(n)||this.has(ptr)||
      n===1592&&!!this.headingOwner(ptr);
  }

  private create(address?:number,query:Question={}){
    if(this.questions.size>=16)throw Error('S60 对话框过多');
    const message=!!query.message;
    let table=this.tables.get(message);
    if(!table){
      // QueryHeading is the virtual at byte offset 0x134 in the EABI table.
      table=this.allocate(78*4);
      const methods=new Map([[0,message?1977:821],[1,message?1976:820],[45,811],[46,35],[47,809],[77,3062]]);
      for(let i=0;i<78;i++){
        const n=methods.get(i);
        this.cpu.u32(table+4*i,n?this.virtual('avkon.dll',n):this.virtual('CAknQueryDialog',i));
      }
      this.tables.set(message,table);
    }
    const ptr=address??this.allocate(message?220:192);
    this.cpu.u32(ptr,table);
    this.questions.set(ptr,query);
    return ptr;
  }

  private destroy(ptr:number,query:Question,deleting:boolean){
    this.questions.delete(ptr);
    if(query.heading)this.free(query.heading);
    if(deleting){this.free(ptr);return 0;}
    return ptr;
  }

  private async execute(ptr:number,query:Question,id:number,panel:SystemPanel,wait:()=>Promise<number>){
    const bytes=this.resource(id);
    const model=bytes&&readQuestion(bytes,query.message);
    if(!model||panel.active)return;
    const choices=this.buttons(model.buttons);
    const left=choices?.find(b=>b.position===0),right=choices?.find(b=>b.position===2);
    const content=query.prompt||model.prompt;
    if(!content||content.length>4096||!left?.label&&!right?.label)return;
    let result:number|undefined;
    const actions:PanelActions={
      left:left?.label||'',right:right?.label||'',
      reply:key=>{
        // CEikDialog::MappedCommandId converts cancel/back/no to a
        // zero ExecuteLD result. Preserve any other guest command ID.
        const button=key==='left'?left:key==='right'?right:undefined;
        const code=button?.id??-1;
        result=code===-1||code===3001||code===3006||code>=0x1000&&code<0x1100?0:code;
      },
    };
    try{
      panel.show({title:query.title||model.title||'提示',content,note:''},actions);
      await wait();
      return result;
    }finally{
      panel.cancel(actions);
      this.destroy(ptr,query,true);
    }
  }

  call(n:number,panel:SystemPanel,wait:()=>Promise<number>){
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1);
    if(n===806)return this.create();
    if(n===1962)return this.create(undefined,{message:true,prompt:this.des.read16(a)});
    if(n===1592){ // CAknPopupHeadingPane::SetTextL(TPtrC16), passed by value
      const owner=this.headingOwner(a),length=b&0x0fffffff,ptr=cpu.reg(2);
      if(!owner||b>>>28!==1||length>65535||ptr&1)return;
      owner.title=length?new TextDecoder('utf-16le').decode(cpu.read(ptr,length*2)):'';
      return 0;
    }
    // Direct C++ construction (including the non-allocating base variants).
    // ExecuteLD owns the object, D1/D2 alone leave its storage to the caller.
    if(confirmationCtor(n)||messageCtor(n))return a&&!this.questions.has(a)?this.create(a,{message:messageCtor(n)}):undefined;
    const query=this.questions.get(a);
    if(!query)return;
    if(n>=1945&&n<=1978&&!query.message)return;
    switch(n){
      case 35:{
        const bytes=this.resource(b),model=bytes&&readQuestion(bytes,query.message);
        if(query.prepared!==undefined||!model)return;
        if(model.heading)query.heading=this.allocate(8);
        query.prepared=b;
        return 0;
      }
      case 3062:case 3064:return query.heading??0;
      case 809:
        if(query.prepared===undefined)return;
        return this.execute(a,query,query.prepared,panel,wait);
      // Only the const-reference setters copy text. The deprecated pointer
      // overloads transfer ownership and are not handled here.
      case 777:case 1951:case 1952:query.prompt=this.des.read16(b);return 0;
      case 783:case 1947:case 1949:query.title=this.des.read16(b);return 0;
      case 810:case 811:case 812:
        if(n===812)query.prompt=this.des.read16(cpu.reg(2));
        return this.execute(a,query,b,panel,wait);
      case 820:case 821:case 822:case 1976:case 1977:case 1978:
        return this.destroy(a,query,n===820||n===1976);
    }
  }
}
