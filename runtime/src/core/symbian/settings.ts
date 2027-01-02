import type {ArmCpu} from '../handset/arm';
import type {S60Link} from './linker';
import type {SettingFrame} from './setting-display';
import type {SymbianKey} from './input';
import {readSettingList,readSettingButtons,readSettingPopup,readSettingTexts,readSettingValues} from './setting-resources';

type Invoke=(fn:number,...args:number[])=>Promise<number>;
interface Item {
  ptr:number;id:number;binding:number;value:number;binary:boolean;hidden:boolean;
  name:string;empty:string;choices:{value:number;text:string}[];labels:string[];
}
interface List {
  view:number;array:number;title:string;flags:number;ordinal:number;items:Item[];
  selected:number;buttons:{text:string;id:number}[];popup?:{item:Item;selected:number};
}
const visible=(list:List)=>list.items.filter(item=>!item.hidden);
const next=(i:number,delta:number,count:number)=>count?(i+delta+count)%count:0;

// CAknSettingItemList owns items created by the application's virtual
// CreateSettingItemL. Edits stay internal until a guest StoreL/StoreSettingsL.
export class SettingLists {
  private readonly lists=new Map<number,List>();
  private readonly items=new Map<number,Item>();
  private itemTable=0;
  constructor(private readonly cpu:ArmCpu,private readonly read:(id:number)=>Uint8Array,
    private readonly allocate:(size:number)=>number,private readonly free:(p:number)=>void,
    private readonly virtual:S60Link['virtual']){}

  create(ptr:number,view:number){
    if(this.lists.has(ptr)||this.lists.size>=16)throw Error('S60 设置列表数量无效');
    this.lists.set(ptr,{view,array:0,title:'',flags:0,ordinal:0,items:[],selected:0,buttons:[]});
  }

  async construct(ptr:number,id:number,buttons:number,invoke:Invoke){
    const list=this.lists.get(ptr);
    if(!list||list.array)return;
    const spec=readSettingList(this.read(id));
    list.title=spec.title;list.flags=spec.flags;list.ordinal=spec.ordinal;
    if(buttons)list.buttons=readSettingButtons(this.read(buttons));
    const {cpu}=this;
    list.array=this.allocate(40+4*spec.items.length);
    cpu.fill(list.array,0,40);
    cpu.u32(list.array+12,4);
    let bytes=0;
    const resource=(link:number)=>{
      const data=this.read(link);
      bytes+=data.length;
      if(bytes>1024*1024)throw Error('S60 设置选项资源过大');
      return data;
    };
    for(const specItem of spec.items){
      const address=await invoke(cpu.u32(cpu.u32(ptr)+49*4),ptr,specItem.id);
      if(!address)continue;
      const item=this.items.get(address);
      if(!item||item.id!==specItem.id||item.choices.length)throw Error('S60 设置项类型或编号无效');
      item.name=specItem.name;item.empty=specItem.emptyText;
      const {enumerated,popup}=readSettingPopup(resource(specItem.associated));
      item.choices=readSettingValues(resource(enumerated));
      item.labels=popup?readSettingTexts(resource(popup)):item.choices.map(choice=>choice.text);
      if(!item.choices.length||item.labels.length!==item.choices.length||
        (item.binary&&(!item.choices.some(v=>v.value===0)||!item.choices.some(v=>v.value===1))))
        throw Error('S60 设置选项与显示文本不匹配');
      cpu.u32(list.array+40+4*list.items.length,address);
      list.items.push(item);
      cpu.u32(list.array+4,list.items.length);
    }
    return 0;
  }

  // CAknSettingItemArray inherits CArrayPtrFlat. At() returns the address
  // of a pointer, and its index includes the hidden rows.
  at(p:number,index:number){
    for(const list of this.lists.values())if(p&&list.array===p){
      if(index>=list.items.length)throw Error('S60 设置数组下标越界');
      return p+40+4*index;
    }
  }

  destroy(p:number){
    const list=this.lists.get(p);
    if(!list)return false;
    for(const item of list.items){
      this.items.delete(item.ptr);this.free(item.ptr);
    }
    if(list.array)this.free(list.array);
    this.lists.delete(p);
    return true;
  }

  model(address:number):SettingFrame|undefined{
    const list=this.lists.get(address);
    if(!list?.array)return;
    const {title,buttons,selected,popup}=list;
    const rows=visible(list).map((item,i)=>{
      const index=list.flags&2?list.items.indexOf(item):i;
      const number=list.flags&1?(list.ordinal+index)+'. ':'';
      return {label:number+item.name,value:item.choices.find(c=>c.value===item.value)?.text??item.empty};
    });
    return {title,buttons:buttons.map(b=>b.text),rows,selected,
      popup:popup&&{labels:popup.item.labels,selected:popup.selected}};
  }

  awaitingChoice(address:number){return !!this.lists.get(address)?.popup;}

  choose(address:number,key:SymbianKey){
    const list=this.lists.get(address);
    if(!list?.popup)return;
    const {popup}=list;
    if(key==='ArrowUp'||key==='ArrowDown')
      popup.selected=next(popup.selected,key==='ArrowUp'?-1:1,popup.item.choices.length);
    if(key==='Enter'||key==='SoftLeft'){
      popup.item.value=popup.item.choices[popup.selected].value;
      list.popup=undefined;
    }
    if(key==='SoftRight')list.popup=undefined;
  }

  async offer(address:number,event:number,type:number,invoke:Invoke){
    const list=this.lists.get(address);
    if(!list)return;
    if(type!==1)return 0;
    const {cpu}=this,code=cpu.u32(event);
    const step=code===0xf809?-1:code===0xf80a?1:0;
    const rows=visible(list);
    if(step){list.selected=next(list.selected,step,rows.length);return 1;}
    if(code===0xf845&&rows.length){
      // EditItemL receives the underlying array index from the list observer.
      await invoke(cpu.u32(cpu.u32(address)+46*4),address,list.items.indexOf(rows[list.selected]),0);
      return 1;
    }
    const button=code===0xf842?list.buttons[0]:code===0xf843?list.buttons[1]:undefined;
    if(!button||!list.view)return 0;
    await invoke(cpu.u32(cpu.u32(list.view)+7*4),list.view,button.id);
    return 1;
  }

  private edit(list:List,item:Item,menu:number){
    if(item.binary&&!menu)item.value=item.value?0:1;
    else list.popup={item,selected:Math.max(0,item.choices.findIndex(c=>c.value===item.value))};
    return 0;
  }

  call(n:number,a:number,b:number,c:number){
    const {cpu}=this;
    // Both the complete (C1) and base (C2) constructors bind a TInt&.
    // A derived guest item installs its own vtable after returning from C2.
    const binary=n===2365||n===2366;
    if(binary||n===2728||n===2729){
      if(this.items.has(a)||this.items.size>=1024)throw Error('S60 设置项数量无效');
      if(!this.itemTable){
        this.itemTable=this.allocate(16*4);
        for(let i=0;i<16;i++)cpu.u32(this.itemTable+4*i,this.virtual('CAknSettingItem',i));
      }
      cpu.u32(a,this.itemTable);
      this.items.set(a,{ptr:a,id:b|0,binding:c,value:cpu.u32(c)|0,binary,
        hidden:false,name:'',empty:'',choices:[],labels:[]});
      return a;
    }
    const item=this.items.get(a);
    if(item){
      switch(n){
        case 856:item.hidden=!!b;return 0;
        case 3078:return Number(item.hidden);
        case 3068:return item.id;
        case 2362:case 2725:item.value=cpu.u32(item.binding)|0;return 0;
        case 2363:case 2726:cpu.u32(item.binding,item.value);return 0;
        case 846:return 0; // ListBoxText is derived on each snapshot.
      }
    }
    const list=this.lists.get(a);
    if(!list)return;
    switch(n){
      case 3145:return list.array;
      case 1406:for(const row of list.items)row.value=cpu.u32(row.binding)|0;return 0;
      case 1408:for(const row of list.items)cpu.u32(row.binding,row.value);return 0;
      case 1418:list.selected=Math.min(list.selected,Math.max(0,visible(list).length-1));return 0;
      case 1420:if(list.items[b]&&!list.items[b].hidden)return this.edit(list,list.items[b],c);
    }
  }
}
