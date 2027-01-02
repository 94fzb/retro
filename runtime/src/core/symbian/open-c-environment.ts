import type {ArmCpu} from '../handset/arm';
import type {Heap} from '../handset/heap';
import type {Descriptors} from './descriptors';

// One initially empty environment per E32 process. Only guest setenv
// populates it. Values belong to the process, even when set by a worker.
export class OpenCEnvironment {
  private readonly entries=new Map<string,number>();
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,private readonly heap:Heap,
              private readonly errno:(code:number)=>void){}
  call(n:number){
    const {cpu,des,entries}=this;
    const key=cpu.reg(0),name=key?des.readCString(key,1,1024):undefined;
    if(!name||name.includes('=')){
      if(n===125)return 0;
      this.errno(22); // EINVAL
      return -1;
    }
    const old=entries.get(name);
    if(n===125)return old??0; // getenv
    if(n===412){ // unsetenv
      if(old){entries.delete(name);this.heap.free(old);}
      return 0;
    }
    if(n!==308)return;
    if(old&&!cpu.reg(2))return 0; // setenv with overwrite=0
    const source=cpu.reg(1);
    if(!source){this.errno(22);return -1;}
    const value=des.readCString(source,1,65535);
    if(value===undefined||(!old&&entries.size>=256)){this.errno(12);return -1;}
    const ptr=this.heap.alloc(value.length+1);
    if(!ptr){this.errno(12);return -1;}
    cpu.write(ptr,cpu.read(source,value.length+1));
    entries.set(name,ptr);
    if(old)this.heap.free(old);
    return 0;
  }
}
