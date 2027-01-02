// SymbianSource/oss.FCL.sf.os.lbs locationmgmt/locationcore/LbsClient/LbsApi:
// EABI/LbsU.DEF, LbsCommon, LbsPosition, LbsPositionInfo and LbsPositioner.
import {setRequestStatus} from './request-status';
import type {ArmCpu} from '../handset/arm';

const enum Err {NotSupported=-5,NotReady=-18}
const positionSize=80,infoOffset=32,moduleQuality=152,qualitySize=188;

/** Offline location client. Value types can be constructed and copied even
 * without a positioning server. No module, last fix or host GPS is exposed. */
export class Lbs {
  constructor(private readonly cpu:ArmCpu){}

  private init(ptr:number,size:number){
    this.cpu.fill(ptr,0,size);
    this.cpu.u32(ptr,1); // First concrete class of each TPositionClassFamily.
    this.cpu.u32(ptr+4,size);
    return ptr;
  }

  private position(ptr:number){
    const {cpu}=this;
    cpu.fill(ptr,0,positionSize);
    // TCoordinate defaults to NaN, including TLocality accuracy. A zero
    // coordinate would represent a real point on the equator.
    cpu.u32(ptr+4,0x7ff80000);
    cpu.u32(ptr+12,0x7ff80000);
    cpu.u32(ptr+16,0x7fc00000);
    cpu.u32(ptr+20,0x101faa29); // KPositionDatumWgs84
    cpu.u32(ptr+28,0x7fc00000);
    cpu.u32(ptr+32,0x7fc00000);
    return ptr;
  }

  call(n:number):number|undefined{
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2);
    switch(n){
      case 28: // TPositionInfo
        this.init(a,infoOffset+positionSize);
        cpu.u32(a+12,1); // EPositionUpdateGeneral
        this.position(a+infoOffset);
        return a;
      case 214:return this.position(a);
      case 226:cpu.write(b,cpu.read(a+infoOffset,positionSize));return 0;
      case 223:case 225:{ // TReal64 Latitude / Longitude, soft-float r1:r0.
        const ptr=n===223?a:a+8;
        cpu.reg(1,cpu.u32(ptr+4));
        return cpu.u32(ptr);
      }
      case 80: // TPositionModuleInfo: empty TBuf<64>, no module or capabilities.
        this.init(a,452);
        cpu.u32(a+16,0x30000000);
        cpu.u32(a+20,64);
        this.init(a+moduleQuality,qualitySize);
        cpu.u32(a+moduleQuality+168,-1); // TPositionQualityBase::iHighwaterMark
        return a;
      case 257:return cpu.u32(a+moduleQuality+qualitySize+4); // DeviceLocation
      case 258:return cpu.u32(a+moduleQuality+qualitySize); // TechnologyType
      case 262:return cpu.u32(a+8); // ModuleId
      case 140:return this.init(a,24); // TPositionModuleStatus
      case 276:return cpu.u32(a+8); // DeviceStatus
      case 152:return this.init(a,64); // TPositionUpdateOptions
      case 180:{ // Aligned 64-bit TTimeIntervalMicroSeconds starts in r2.
        const high=cpu.reg(3);
        if(high>>>31)throw Error('S60 定位超时时间不能为负数');
        cpu.range(a+16,8);
        cpu.u32(a+16,c);cpu.u32(a+20,high);
        return 0;
      }
      case 49:cpu.fill(a,0,12);return a; // RPositionServer
      case 48:return Err.NotSupported; // Connect
      case 47:cpu.fill(a,0,12);return 0;
      case 237:cpu.u32(b,0);return Err.NotReady; // GetNumModules
      case 238:case 241:return Err.NotReady; // GetModuleStatus / GetModuleInfoByIndex
      case 15:cpu.fill(a,0,24);return a; // RPositioner
      case 13:cpu.fill(a+4,0,20);return 0;
      case 7:case 8:case 10:case 11:return Err.NotReady; // SetRequestor, SetUpdateOptions, Open
      case 219: // NotifyPositionUpdate: fail the request, leave the position untouched.
        setRequestStatus(cpu,c,Err.NotReady);
        return 0;
    }
  }
}
