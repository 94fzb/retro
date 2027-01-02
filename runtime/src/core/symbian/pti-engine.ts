// SymbianSource mw.inputmethods: PtiDefs.h, PtiLanguage.h, PtiEngineU.DEF.
// Local English key mappings exposed to native code querying PtiEngine.
// Composition and editor input still go through the shared runtime bridge.
import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {S60Link} from './linker';

const english=1,numeric=0x5000;
const enum Mode {None=0,MultiTap=1,Numeric=4,Qwerty=5}
const modes=[Mode.MultiTap,Mode.Numeric,Mode.Qwerty];
const digits=[' 0','.,?!1','abc2','def3','ghi4','jkl5','mno6','pqrs7','tuv8','wxyz9'];
// PtiDefs.h aliases punctuation keys to e32keys.h scan codes.
const symbols=new Map([[0x2b,'+'],[0x05,' '],[0x79,','],[0x7a,'.'],[0x7b,'/'],
  [0x7d,';'],[0x7e,"'"],[0x7f,'#'],[0x81,'@'],[0x82,'-']]);
const enum ErrorCode {Inactive=-1001,UnknownLanguage=-1002,UnsupportedMode=-1003}
interface State {language:number;mode:Mode}

function mapping(mode:Mode,key:number,textCase:number){
  const digit=key>=48&&key<=57;
  if(mode===Mode.Numeric)return digit||key===42||key===35?String.fromCharCode(key):'';
  const upper=!!(textCase&1);
  if(mode===Mode.MultiTap){
    const value=digit?digits[key-48]:key===42?'*':key===35?'#':'';
    return upper?value.toUpperCase():value;
  }
  if(mode===Mode.Qwerty){
    if(textCase>=2)return '';
    if(key>=65&&key<=90)return String.fromCharCode(upper?key:key+32);
    return digit?String.fromCharCode(key):symbols.get(key)??'';
  }
  return '';
}

// MPtiKeyMappings is a secondary base (EABI _ZThn56 thunks).
const languageSize=320,itu=160,qwerty=240,mapOffset=56;
export class PtiEngine {
  private readonly engines=new Map<number,State>();
  private readonly languages=new Map<number,number>();
  private readonly mappings=new Map<number,Mode>();
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,
    private readonly allocate:(n:number)=>number,private readonly free:(p:number)=>void,
    private readonly virtual:S60Link['virtual'],private readonly leave:(code:number)=>never,
    private readonly invoke:(address:number,...args:number[])=>Promise<number>){}

  private create(){
    if(this.engines.size>=64)this.leave(-4);
    const {cpu}=this,size=32+2*languageSize,ptr=this.allocate(size);
    if(!ptr)this.leave(-4);
    cpu.fill(ptr,0,size);
    cpu.u32(ptr,ptr+4);
    cpu.u32(ptr+4,this.virtual('ptiengine.dll',62));
    cpu.u32(ptr+8,this.virtual('ptiengine.dll',61));
    cpu.u32(ptr+12,this.virtual('euser.dll',2129));
    // MPtiLanguage is the second base of CPtiCoreLanguage, after CBase.
    for(let i=0;i<4;i++)cpu.u32(ptr+16+4*i,this.virtual('MPtiLanguage',i));
    for(const code of [english,numeric]){
      const lang=this.languagePtr(ptr,code);
      cpu.u32(lang+4,ptr+16);
      cpu.u32(lang+8,code);
      this.des.initBuf16(lang+20,50);
      this.des.write16(lang+20,code===english?'English':'Numeric');
      this.languages.set(lang,code);
      this.mappings.set(lang+itu,code===english?Mode.MultiTap:Mode.Numeric);
      if(code===english)this.mappings.set(lang+qwerty,Mode.Qwerty);
    }
    this.engines.set(ptr,{language:0,mode:Mode.None});
    return ptr;
  }

  private languagePtr(ptr:number,code:number){return ptr+32+(code===numeric?languageSize:0);}

  private close(ptr:number,deleting:boolean){
    for(const code of [english,numeric]){
      const addr=this.languagePtr(ptr,code);
      this.mappings.delete(addr+itu);
      this.mappings.delete(addr+qwerty);
      this.languages.delete(addr);
    }
    this.engines.delete(ptr);
    if(deleting)this.free(ptr);
    return deleting?0:ptr;
  }

  private write(out:number,value:string){
    this.des.write16(out,value.slice(0,this.cpu.u32(out+4)));
    return 0;
  }

  private async fillLanguages(out:number){
    // RArray<TInt> uses the RPointerArrayBase specialization.
    await this.invoke(this.virtual('euser.dll',471),out);
    const result=await this.invoke(this.virtual('euser.dll',472),out,english);
    if(result|0)this.leave(result|0);
    return 0;
  }

  private async fillModes(out:number,lang:number){
    const values=lang===numeric?[Mode.Numeric]:modes;
    const sp=this.cpu.reg(13);
    this.cpu.range(sp-8,8);
    this.cpu.reg(13,sp-8);
    try{
      await this.invoke(this.virtual('euser.dll',245),out);
      for(const mode of values){
        this.cpu.u32(sp-8,mode);
        await this.invoke(this.virtual('euser.dll',250),out,this.cpu.u32(out+4),sp-8);
      }
    }finally{this.cpu.reg(13,sp);}
    return 0;
  }

  language(n:number){
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1);
    const language=(n===3?b:a)-4,code=this.languages.get(language);
    if(!code)return;
    switch(n){
      case 0:return Number(code===numeric?b===Mode.Numeric:modes.includes(b));
      case 1:return this.fillModes(b,code);
      case 2:return code;
      case 3:{ // TPtrC16 returned via the hidden result pointer.
        const {length,ptr}=this.des.source(language+20,2);
        cpu.range(a,8);
        cpu.u32(a,0x10000000|length);cpu.u32(a+4,ptr);
        return a;
      }
    }
  }

  call(n:number):number|Promise<number>|undefined{
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2),d=cpu.reg(3);
    if(n===56)return this.create();
    if(n===197||n===227)return this.language(n===197?1:0);
    const code=this.languages.get(a);
    if(code){
      if(n===81)return this.fillModes(b,code);
      if(n===160)return Number(code===numeric?b===Mode.Numeric:modes.includes(b));
      if(n===161)return a+itu+mapOffset;
      if(n===162)return code===english?a+qwerty+mapOffset:0;
    }
    if(n===65||n===104){
      const mode=this.mappings.get(a);
      if(mode===undefined||((n===104)!==(mode===Mode.Qwerty)))return;
      return this.write(c,mapping(mode,b,d));
    }
    const state=this.engines.get(a);
    if(!state)return;
    switch(n){
      case 6:
        if(!state.language)return b?ErrorCode.Inactive:0;
        if(!modes.includes(b)||state.language===numeric&&b!==Mode.Numeric)return ErrorCode.UnsupportedMode;
        state.mode=b;return 0;
      case 19:return state.language?this.languagePtr(a,state.language)+4:0;
      case 22:
        state.language=0;state.mode=Mode.None;
        if(b!==english&&b!==numeric)return ErrorCode.UnknownLanguage;
        if(c&&(!modes.includes(c)||b===numeric&&c!==Mode.Numeric))return ErrorCode.UnsupportedMode;
        state.language=b;
        state.mode=c||(b===numeric?Mode.Numeric:Mode.MultiTap);
        return 0;
      case 36:state.language=0;state.mode=Mode.None;return 0;
      case 61:case 62:case 63:return this.close(a,n===61);
      case 147:return b===english||b===numeric?this.languagePtr(a,b)+4:0;
      case 149:return 1; // The numeric mapping is internal.
      case 159:return state.mode;
      case 245:return this.fillLanguages(b);
      case 252:return this.write(c,mapping(state.mode,b,d===2||d===3?d-2:d));
    }
  }
}
