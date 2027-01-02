// SymbianSource/oss.FCL.sf.mw.classicui, lafagnosticuifoundation/
// uigraphicsutils/{eabi/EGUL_DATACAGEDU.DEF,gulsrc/GULUTIL.CPP}.
import {RAM_BASE,type ArmCpu} from '../handset/arm';
import type {Bitmaps} from './bitmaps';
import type {PixelTarget} from './display';

// The 6120c window server and CFbsBitmap use EColor64K. Compare samples
// after RGB565 quantization, so the dither follows actual colour changes.
function gradient(target:PixelTarget,horizontal:boolean,length:number,start:number,end:number){
  target.charge(2*length);
  const rounding=Math.ceil(length/2);
  function channel(i:number,shift:number){
    const a=start>>>shift&255,b=end>>>shift&255;
    if(!i||a===b)return a;
    if(i===length-1)return b;
    return a+Math.trunc((i*(b-a)+(b>a?rounding:-rounding))/(length-1));
  }
  function sample(i:number){
    return 0xff000000|(channel(i,16)&248)<<16|(channel(i,8)&252)<<8|(channel(i,0)&248);
  }

  // A constant colour run has a solid first quarter, a checkerboard
  // middle, and a solid last quarter using the next colour. Scan each
  // run once, including long gradients whose endpoints map to one value.
  let first=0,color=sample(0);
  while(first<length){
    let next=color,last=first+1;
    while(last<length){
      next=sample(last);
      if(color!==next)break;
      last++;
    }
    const range=last-first;
    for(let i=first;i<last;i++){
      const position=4*(i-first);
      const low=position<3*range?color:next;
      const high=position<range?color:next;
      const one=i&1?low:high,two=i&1?high:low;
      if(horizontal){target.write(i,0,one);target.write(i,1,two);}
      else{target.write(0,i,one);target.write(1,i,two);}
    }
    first=last;
    color=next;
  }
}

export function egulCall(cpu:ArmCpu,bitmaps:Bitmaps,n:number):number|undefined{
  const a=cpu.reg(0);
  if(n===108)return Math.imul(a,20); // FontUtils::TwipsFromPoints(TInt)
  if(n===106)return ((a+10|0)/20)|0; // FontUtils::PointsFromTwips
  if(n!==21)return;
  // ColorUtils::CreateGradientBitmapL is static. R1 holds the window
  // session, R2 the length, R3 the orientation, then two stacked TRgb.
  const session=cpu.reg(1),length=cpu.reg(2)|0,orientation=cpu.reg(3);
  if(session<RAM_BASE||session>RAM_BASE+cpu.size-4)return -8;
  if(length<=0||orientation>1)return -6;
  const horizontal=orientation===1,start=cpu.argument(4),end=cpu.argument(5);
  const target=bitmaps.createSurface(a,horizontal?length:2,horizontal?2:length,7);
  if(typeof target==='number')return target;
  gradient(target,horizontal,length,start,end);
  return 0;
}
