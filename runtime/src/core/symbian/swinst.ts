import type {ArmCpu} from '../handset/arm';
import type {S60Link} from './linker';
import {setRequestStatus} from './request-status';

// SWInstCliU.DEF, SWInstApi.h and SymbianSource swinstcli_stub. The
// emulated phone cannot install or remove other packages. Even silent
// operations complete in the requesting thread without opening a file.
export class InstallerClient {
  private readonly tables=new Map<number,number>();
  constructor(private readonly cpu:ArmCpu,private readonly allocate:(size:number)=>number,
    private readonly virtual:S60Link['virtual']){}

  call(library:string,n:number){
    const {cpu}=this,a=cpu.reg(0);
    if(library==='RSWInstLauncher'){
      if(n===2||n===6)return n===2?0x102071c1:0x102072f0; // ServiceUid
      return;
    }
    if(n===25||n===26||n===32||n===33){
      const silent=n>=32?4:0;
      // RApaAppServiceBase is polymorphic, with the session handle at
      // +4. REikAppServiceBase adds one word, followed by iConnected.
      cpu.range(a,36+silent);
      let table=this.tables.get(silent);
      if(!table){
        table=this.allocate(16);
        for(let i=0;i<4;i++)cpu.u32(table+i*4,this.virtual('RSWInstLauncher',silent+i));
        this.tables.set(silent,table);
      }
      cpu.fill(a,0,36+silent);
      cpu.u32(a,table);
      return a;
    }
    if(!this.tables.has(0)&&!this.tables.has(4))return;
    const vptr=cpu.u32(a);
    if(vptr!==this.tables.get(0)&&vptr!==this.tables.get(4))return;
    switch(n){
      case 1:return 0; // No detailed error object.
      case 13:cpu.u32(a+4,0);cpu.u32(a+24,0);return 0;
      case 2:case 3:case 4:case 5:case 10:case 15:case 16:case 17:case 18:case 23:case 30:case 37:
        return setRequestStatus(cpu,cpu.reg(1),-5);
      case 6:case 7:case 8:case 9:case 11:case 12:case 14:case 19:case 20:case 21:case 22:case 24:
      case 29:case 31:case 36:return -5;
    }
  }
}
