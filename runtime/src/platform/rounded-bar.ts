// Recognize complete MIDP screen primitives only. Never merge across state
// changes or rewrite the pixels of an image visible to the guest.
function sameStroke(base:any, line:any) {
  return (line?.op==='drawLine'||(line?.op==='fillRect'&&line.args[2]>0&&line.args[3]>0&&(line.args[2]===1||line.args[3]===1))) && !line.target && !line.stroke && line.alpha===255 &&
    line.color===base.color && line.tx===base.tx && line.ty===base.ty &&
    base.clip.every((v:number,i:number)=>line.clip[i]===v);
}

function endpoints(line:any){
  const [x,y,w,h]=line.args;
  return line.op==='drawLine'?line.args:[x,y,x+w-1,y+h-1];
}

// Four axis-aligned strokes with exactly the corner pixels omitted, in any
// order and either endpoint direction. The interior can be a separate gradient.
export function roundedOutline(commands:any[], index:number) {
  const first=commands[index];
  if(!sameStroke(first,first) || index+4>commands.length)return;
  const [x,y,u,v]=endpoints(first);
  if(Math.max(Math.abs(x-u),Math.abs(y-v))<4)return;
  let l=Infinity,t=Infinity,r=-Infinity,b=-Infinity;
  for(let i=0;i<4;i++){
    const line=commands[index+i];
    if(!sameStroke(first,line))return;
    const [x,y,u,v]=endpoints(line);
    if((x===u)===(y===v))return;
    l=Math.min(l,x,u);t=Math.min(t,y,v);r=Math.max(r,x,u);b=Math.max(b,y,v);
  }
  if(r-l<6||b-t<6)return;
  let sides=0;
  for(let i=0;i<4;i++){
    const [x,y,u,v]=endpoints(commands[index+i]);
    if(y===v && Math.min(x,u)===l+1 && Math.max(x,u)===r-1)
      sides|=y===t?1:y===b?2:0;
    if(x===u && Math.min(y,v)===t+1 && Math.max(y,v)===b-1)
      sides|=x===l?4:x===r?8:0;
  }
  if(sides!==15)return;
  // Some implementations add a point just inside each corner.
  let corners=0;
  for(let i=4;i<8;i++){
    const point=commands[index+i];
    if(!sameStroke(first,point))break;
    const [x,y,u,v]=endpoints(point);
    if(x!==u||y!==v||(x!==l+1&&x!==r-1)||(y!==t+1&&y!==b-1))break;
    corners|=1<<((x===l+1?0:1)+(y===t+1?0:2));
  }
  const diameter=corners===15?6:4;
  return {count:corners===15?8:4,command:{...first,op:'drawRoundRect',args:[l+.5,t+.5,r-l,b-t,diameter,diameter]}};
}

export function roundedBar(commands:any[], index:number) {
  const base=commands[index];
  if(base.op!=='fillRect'||base.target||base.alpha!==255||!sameStroke(base,commands[index+1]))return;
  const [x,y,w,h]=base.args;
  const outline=roundedOutline(commands,index+1);
  if(!outline||outline.count!==4)return;
  const [left,top,dx,dy]=outline.command.args;
  const l=left-.5,t=top-.5;
  if(x!==l+1||y!==t+1||w!==dx-1||h!==dy-1)return;
  return {...base,op:'fillRoundRect',args:[l,t,dx+1,dy+1,4,4]};
}

// A triangular indicator is a run of centered scanlines of lengths 1,3,5,...
// Infer its axis, direction and extent from the strokes, including the tip.
export function menuTriangle(commands:any[], index:number) {
  const tip=commands[index], next=commands[index+1];
  if(!sameStroke(tip,tip)||!sameStroke(tip,next))return;
  const [x,y,u,v]=endpoints(tip),second=endpoints(next);
  const radius=(Math.abs(x-u)+Math.abs(y-v))/2;
  if(!Number.isInteger(radius)||radius>31||radius===1)return;
  const vertical=second[1]===second[3];
  const center=vertical?(x+u)/2:(y+v)/2, start=vertical?y:x;
  const step=second[vertical?1:0]-start;
  if(Math.abs(step)!==1)return;
  let n=0;
  for(;n<=32;n++){
    const line=commands[index+n];
    if(!sameStroke(tip,line))break;
    const a=endpoints(line), pos=start+step*n;
    if(a[vertical?1:0]!==pos||a[vertical?3:2]!==pos)break;
    const s=a[vertical?0:1],e=a[vertical?2:3];
    if(s+e!==2*center||Math.abs(e-s)!==2*(radius?radius-n:n))break;
  }
  if(n<3||n>32||(radius&&n!==radius+1))return;
  const direction=radius?-step:step,origin=start+step*radius;
  const lo=center-n+1,hi=center+n,base=origin+(direction>0?n:1-n);
  const apex=origin+(direction<0?1:0);
  const args=vertical?[lo,base,hi,base,center+0.5,apex]:[base,lo,base,hi,apex,center+0.5];
  return {count:n,command:{...tip,op:'fillTriangle',args}};
}
