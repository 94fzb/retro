// SymbianSource mw.classicui: uifw/AvKon/EABI/AknNotifyU.DEF, notifsrc/,
// AknGlobalUI/OldStyleNotif/Src/aknsystem*popup.cpp and notpisrc/aknnotpi.rss.
import {pending,setRequestStatus} from './request-status';
import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {S60Link} from './linker';
import type {PanelActions,SystemPanel} from './system-panel';

type Button={position:number;id:number;label?:string;dimmed?:boolean};
type Client={destructor:number;softkeys:number};
type Commands={left:number;right:number;leftText:string;rightText:string};
type Request={client:Client;status:number;actions:PanelActions;buttons:Commands;note?:number};
const labels=new Map([[-2,'确定'],[-1,'取消'],[-6,'选择'],[3000,'选项'],[3001,'返回'],
  [3005,'是'],[3006,'否'],[3007,'完成'],[3008,'关闭'],[3009,'退出']]);
const noteTitles=['','提示','警告','确认','错误'];
const softTitles=['网络信息','选择网络','服务消息','语音留言','线路一留言','线路二留言','小区广播',
  '发送报告','即时短信','未接来电','新消息','新邮件'];

// All notes belong to one guest process. No web notifications or host
// permissions. The LCD owns a pending query until the user chooses a key.
export class AknNotify {
  private readonly clients=new Map<number,Client>();
  private readonly counts=new Map<number,{value:number}>();
  private request?:Request;
  private notice?:{id:number};
  private nextId=1;

  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,private readonly panel:SystemPanel,
    private readonly now:()=>number,private readonly alloc:(size:number)=>number,private readonly free:(ptr:number)=>void,
    private readonly virtual:S60Link['virtual'],private readonly push:(ptr:number)=>void,
    private readonly leave:(code:number)=>never,private readonly buttonSet:(id:number)=>Button[]|undefined){}

  private create(dtor:number,cleanup:boolean){
    if(this.clients.size>=256)this.leave(-4);
    const ptr=this.alloc(16);
    if(!ptr)this.leave(-4);
    const {cpu}=this;
    cpu.u32(ptr,ptr+4);
    cpu.u32(ptr+4,this.virtual('aknnotify.dll',dtor+1));
    cpu.u32(ptr+8,this.virtual('aknnotify.dll',dtor));
    cpu.u32(ptr+12,this.virtual('euser.dll',2129));
    if(cleanup)this.push(ptr);
    this.clients.set(ptr,{destructor:dtor,softkeys:0});
    return ptr;
  }

  private setStatus(status:number,result:number){
    setRequestStatus(this.cpu,status,result);
  }

  waiting(a:number,b?:number){
    return !!this.request&&(this.request.status===a||this.request.status===b);
  }

  private buttons(id:number,confirm=false){
    // The global notifier server defaults to Yes/No for confirmation and
    // OK/Cancel for message queries. The return code is the raw command ID.
    const resource=id||(confirm?0x08cc0024:0x08cc0014);
    const buttons=this.buttonSet(resource);
    if(!buttons)return;
    const key=(position:number)=>buttons.find(b=>b.position===position&&b.id&&!b.dimmed);
    const left=key(0),right=key(2);
    const text=(b?:Button)=>b?.label||labels.get(b?.id??0)||'';
    if(!text(left)&&!text(right))return;
    return {left:left?.id??-1,right:right?.id??-1,leftText:text(left),rightText:text(right)};
  }

  private query(client:Client,status:number,content:string,title:string,resource:number,note?:number){
    this.cpu.range(status,8);
    if(this.waiting(status))this.leave(-14);
    if(this.panel.active||this.request){this.setStatus(status,-14);return;}
    const buttons=this.buttons(resource,client.destructor===121);
    if(!buttons){this.setStatus(status,-6);return;}
    this.setStatus(status,pending);
    client.softkeys=resource;
    const actions:PanelActions={
      left:buttons.leftText,right:buttons.rightText,
      reply:key=>{
        if(this.request?.client!==client)return;
        this.request=undefined;
        if(this.cpu.u32(status)===pending)this.setStatus(status,key==='cancel'?-1:buttons[key]);
      },
    };
    this.request={client,status,actions,buttons,note};
    this.panel.show({title,content,note:''},actions);
  }

  private update(client:Client,resource:number){
    const request=this.request;
    if(request?.client!==client)return 0;
    const buttons=this.buttons(resource,client.destructor===121);
    if(!buttons){
      if(this.cpu.u32(request.status)===pending)this.setStatus(request.status,-6);
      return this.cancel(client);
    }
    Object.assign(request.buttons,buttons);
    this.panel.update(request.actions,buttons.leftText,buttons.rightText);
    return 0;
  }

  private cancel(client:Client){
    if(this.request?.client===client)this.panel.cancel(this.request.actions);
    return 0;
  }

  private note(client:Client,type:number,ptr:number,status?:number){
    if(!((type>=1&&type<=11)||type===13||type===105||type===106))this.leave(-6);
    const text=this.des.read16(ptr),id=this.nextId++;
    if(status!==undefined)this.query(client,status,text,noteTitles[type]||'提示',client.softkeys||0x08cc0012,id);
    else{
      this.notice={id};
      this.panel.infoPrint(text,this.now(),this.notice);
    }
    return id;
  }

  private soft(type:number,count:number,add:boolean,text=0){
    if(type>=16||count<0)this.leave(-6);
    const previous=this.counts.get(type);
    const value=Math.min(0x7fffffff,count+(add?(previous?.value??0):0));
    if(!value){
      this.counts.delete(type);
      if(previous)this.panel.dismissNotice(previous);
      return 0;
    }
    const title=(text&&this.des.read16(text))||softTitles[type]||'通知';
    const owner={value};
    this.counts.set(type,owner);
    this.panel.infoPrint(title+' ('+value+')',this.now(),owner);
    return 0;
  }

  call(n:number):number|undefined{
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2),d=cpu.reg(3);
    switch(n){
      case 8:case 9:return this.create(13,n===9);
      case 22:case 23:return this.create(24,n===23);
      case 54:case 55:return this.create(56,n===55);
      case 74:case 75:return this.create(76,n===75);
      case 119:case 120:return this.create(121,n===120);
    }
    const client=this.clients.get(a);
    if(!client)return;
    const kind=client.destructor;
    if(n>=kind&&n<=kind+2){
      this.cancel(client);
      this.clients.delete(a);
      if(n===kind)this.free(a);
      return n===kind?0:a;
    }
    if(kind===13){
      if(n===4){client.softkeys=b;return 0;}
      if(n===11)return this.note(client,b,c);
      if(n===12)return this.note(client,c,d,b);
      if(n===2){
        if(this.notice?.id===b){this.panel.dismissNotice(this.notice);this.notice=undefined;}
        if(this.request?.note===b)this.cancel(client);
        return 0;
      }
    }
    if(kind===24&&n===20){
      this.panel.infoPrint(this.des.read16(b),this.now());
      return 0;
    }
    if(kind===56){
      if(n===46)return this.soft(b,1,true,c);
      if(n===47||n===48)return this.soft(b,c|0,n===47,n===48?d:0);
      if(n===51)return this.soft(b,0,false);
    }
    if(kind===76&&n===70||kind===121&&n===116){
      const heading=n===70?cpu.argument(4):0;
      this.query(client,b,this.des.read16(c),(heading&&this.des.read16(heading))||'提示',d);
      return 0;
    }
    if(kind===76&&n===71||kind===121&&n===117)return this.cancel(client);
    if(kind===76&&n===73||kind===121&&n===118)return this.update(client,b);
  }
}
