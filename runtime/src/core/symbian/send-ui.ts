import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {S60Link} from './linker';

interface Address {address:string;alias:string}
interface Message {
  subject:string;
  body:string;
  to:Address[];
  cc:Address[];
  bcc:Address[];
}
export interface MessagePreview {title:string;content:string;note:string}

// messagingfw/senduiservices/eabi/SENDUIU.DEF, CMessageDataImpl.cpp.
// CreateAndSendMessageL launches an editor (void). Hand only a local snapshot
// to the viewer. No address book, OS intent, radio or outgoing message queue.
export class SendUi {
  private readonly services=new Set<number>();
  private readonly messages=new Map<number,Message>();
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,
    private readonly allocate:(bytes:number)=>number,private readonly free:(p:number)=>void,
    private readonly virtual:S60Link['virtual'],private readonly push:(p:number)=>void,
    private readonly text:(p:number)=>string|undefined,private readonly show:(model:MessagePreview)=>void){}

  private create(service:boolean,cleanup:boolean){
    if(this.services.size+this.messages.size>=128)throw Error('S60 消息对象过多');
    const {cpu}=this,ptr=this.allocate(16);
    cpu.u32(ptr,ptr+8);
    cpu.u32(ptr+4,0);
    for(let i=0;i<2;i++)cpu.u32(ptr+8+i*4,this.virtual(service?'CSendUi':'CMessageData',i));
    if(service)this.services.add(ptr);
    else this.messages.set(ptr,{subject:'',body:'',to:[],cc:[],bcc:[]});
    if(cleanup)this.push(ptr);
    return ptr;
  }

  private destroy(ptr:number,service:boolean,deleting:boolean){
    if(!(service?this.services:this.messages).delete(ptr))return;
    if(deleting)this.free(ptr);
    return ptr;
  }

  call(library:string,n:number){
    const {cpu,des}=this;
    const a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2);
    if((library==='CSendUi'||library==='CMessageData')&&n<2)
      return this.destroy(a,library==='CSendUi',n===1);
    if(library!=='sendui.dll')return;
    // TSendingCapabilities is a three-TInt value, not a service handle.
    if(n>=39&&n<=42){
      cpu.range(a,12);
      if(n===40||n===42)cpu.fill(a,0,12);
      else{cpu.u32(a,b);cpu.u32(a+4,c);cpu.u32(a+8,cpu.reg(3));}
      return a;
    }
    if(n===72||n===73){
      cpu.range(a,12);cpu.range(b,12);
      const same=cpu.u32(a)===cpu.u32(b)&&cpu.u32(a+4)===cpu.u32(b+4)&&cpu.u32(a+8)===cpu.u32(b+8);
      return Number(n===72?same:!same);
    }
    if(n===50||n===51||n===10||n===11)return this.create(n>=50,!!(n&1));
    if(n>=14&&n<=16||n>=52&&n<=54)return this.destroy(a,n>=52,n===14||n===52);
    if(n===45&&this.services.has(a))return 0; // No transport available.
    if(n===49&&this.services.has(a)){
      const data=this.messages.get(c);
      if(c&&!data)return;
      const recipients=data?.to.map(entry=>entry.alias||entry.address).filter(Boolean).join('、');
      const content=[recipients?'收件人：'+recipients:'',data?.subject,data?.body].filter(Boolean).join('\n');
      this.show({title:b===0x1000102c?'短信预览':'消息预览',content,note:'离线预览，消息未发送'});
      return 0;
    }
    const message=this.messages.get(a);
    if(!message)return;
    if(n===2){
      message.subject=b?des.read16(b).slice(0,1024):'';
      return 0;
    }
    if(n===3){
      // The caller can destroy or edit the CRichText immediately after this call.
      const text=b?this.text(b):'';
      if(text===undefined)return;
      if(text.length>65536)throw Error('S60 消息正文过长');
      message.body=text;
      return 0;
    }
    if(n===4||n===5||n===7){
      const list=n===5?message.to:n===4?message.cc:message.bcc;
      if(list.length>=64)throw Error('S60 收件人过多');
      const address=des.read16(b),alias=des.read16(c);
      if(address.length>256||alias.length>256)throw Error('S60 收件地址过长');
      list.push({address,alias});
      return 0;
    }
  }
}
