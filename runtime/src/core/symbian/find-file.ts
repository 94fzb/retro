import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {FileServer} from './file-server';

const byDrives=0,drivesInPath=1,byPath=2;

// f32file.h and sfsrv/cl_find.cpp. TFindFile lives on the guest stack and
// has no destructor. Keep the cursor and the TParse used by inline File()
// there too, so stack reuse and copied objects need no host-side registry.
export function findFile(cpu:ArmCpu,des:Descriptors,fs:FileServer,n:number,findWild:(path:string)=>number){
  const self=cpu.reg(0),name=cpu.reg(1);
  const parser=self+4,file=parser+24,position=self+548,cursor=self+552,mode=self+556,
    pathPtr=self+560,drives=self+564,dir=self+600;
  if(n===182||n===183){
    cpu.fill(self,0,608);
    cpu.u32(self,name);
    fs.call(118,parser);
    cpu.u32(mode,-1);
    des.initBuf8(drives,26);
    return self;
  }
  const wild=n===177||n===178||n===180,out=n===180?name:cpu.reg(3);
  cpu.u32(dir,0);
  if(wild){
    if(!out)return -6;
    cpu.u32(out,0);
  }
  const rf=cpu.u32(self),session=fs.session(rf);
  if(!session)return -8;
  function found(){
    if(!wild)return fs.exists(rf,file);
    if((cpu.u32(file)&0x0fffffff)>256)return false;
    const list=findWild(des.read16(file).replaceAll('/','\\'));
    if(!list)return false;
    cpu.u32(dir,out);
    cpu.u32(out,list);
    return true;
  }
  function startDrives(nextMode:number){
    const first=(cpu.u16(file+8)|32)-97;
    if(first<0||first>=26)return -28;
    const status=fs.call(245,rf,drives);
    if(status)return status;
    cpu.write(drives+8+first,[0]);
    cpu.u32(mode,nextMode);
    cpu.u32(cursor,24);
    return 0;
  }
  function nextDrive(){
    // The first drive has already been tried. Descend from Y to A, then Z.
    let i=cpu.u32(cursor)|0;
    if(i>24)return -6;
    while(i>=-1){
      const drive=i<0?25:i;
      cpu.u32(cursor,--i);
      if(!cpu.read(drives+8+drive,1)[0])continue;
      cpu.u16(file+8,65+drive);
      if(found())return 0;
    }
    return -1;
  }

  if(n!==179&&n!==180){
    cpu.u32(mode,-1);
    if(!name||!(cpu.u32(name)&0x0fffffff))return -6;
    const paths=n===176||n===178,related=cpu.reg(2);
    const err=fs.parseForSession(parser,name,paths?0:related,session);
    if(err)return err;
    cpu.u32(position,0);
    cpu.u32(pathPtr,paths?related:0);
    if(paths)cpu.u32(mode,byPath);
    else{
      const status=startDrives(byDrives);
      if(status)return status;
    }
    if(found())return 0;
  }
  const state=cpu.u32(mode);
  if(state>byPath)return -6;
  if(state!==byPath){
    const result=nextDrive();
    if(result!==-1||state===byDrives)return result;
    cpu.u32(mode,byPath);
  }

  // FindByPath first tests the supplied name in the RFs session. For each
  // subsequent specification only NameAndExt survives. A drive-qualified
  // member tries exactly one drive, an unqualified one continues across drives.
  const ptr=cpu.u32(pathPtr);
  if(!ptr)return -1;
  if((cpu.u32(ptr)&0x0fffffff)>4096||(cpu.u32(file)&0x0fffffff)>256)return -28;
  const paths=des.read16(ptr),full=des.read16(file),leaf=full.slice(full.lastIndexOf('\\')+1);
  let pos=cpu.u32(position),remaining=128;
  while(pos<paths.length){
    if(--remaining<0)return -28;
    const end=paths.indexOf(';',pos),path=paths.slice(pos,end<0?paths.length:end);
    pos=end<0?paths.length:end+1;
    cpu.u32(position,pos);
    if(!path)continue;
    if(path.length>256||!path.endsWith('\\'))continue;
    des.write16(file,leaf);
    if(fs.parseForSession(parser,file,path,session))continue;
    if(path[1]===':'){
      if(found())return 0;
    }else{
      const status=startDrives(drivesInPath);
      if(status)return status;
      if(found())return 0;
      const result=nextDrive();
      if(result!==-1)return result;
      cpu.u32(mode,byPath);
    }
  }
  return -1;
}
