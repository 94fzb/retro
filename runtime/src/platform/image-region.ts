import { imagePosition, transforms } from './drawing.js';

// Some sprite fonts use setClip + a shifted drawImage of the entire atlas.
// Find the visible source rectangle before classifying/filtering the glyph.
export function visibleImageRegion(command: any,targetWidth: number,targetHeight: number){
  const a=command.args,[id,sx,sy,w,h,t,x,y,anchor]=command.op==='drawImage'?[a[0],0,0,a[1],a[2],0,...a.slice(3)]:a;
  const [left,top]=imagePosition(x,y,t>=4?h:w,t>=4?w:h,anchor),[cx,cy,cw,ch]=command.clip;
  const dx=left+command.tx,dy=top+command.ty;
  const x0=Math.max(0,cx,dx)-dx,y0=Math.max(0,cy,dy)-dy;
  const x1=Math.min(targetWidth,cx+cw,dx+(t>=4?h:w))-dx,y1=Math.min(targetHeight,cy+ch,dy+(t>=4?w:h))-dy;
  if(x1<=x0||y1<=y0)return null;
  const [m0,m1,m2,m3,m4,m5]=transforms[t](w,h),det=m0*m3-m1*m2;
  const points=[[x0,y0],[x1,y0],[x0,y1],[x1,y1]].map(([x,y])=>[(m3*(x-m4)-m2*(y-m5))/det,(-m1*(x-m4)+m0*(y-m5))/det]);
  const rx=Math.min(...points.map(p=>p[0])),ry=Math.min(...points.map(p=>p[1]));
  const rw=Math.max(...points.map(p=>p[0]))-rx,rh=Math.max(...points.map(p=>p[1]))-ry;
  const corners=[[rx,ry],[rx+rw,ry],[rx,ry+rh],[rx+rw,ry+rh]].map(([x,y])=>[m0*x+m2*y+m4,m1*x+m3*y+m5]);
  return {region:[sx+rx,sy+ry,rw,rh],command:{...command,op:'drawRegion',args:[id,sx+rx,sy+ry,rw,rh,t,left+Math.min(...corners.map(p=>p[0])),top+Math.min(...corners.map(p=>p[1])),20]}};
}
