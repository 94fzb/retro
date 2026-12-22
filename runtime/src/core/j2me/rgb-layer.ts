// A full mutable-image read followed by a uniform fade and color key can
// retain its vector outlines. Any other pixel edit needs the guest bitmap.
export function keyedLayer(draws:any[], target:number, width:number, height:number,
                           rgba:Uint8ClampedArray, pixels:ArrayLike<number>) {
  const end=draws.length;
  let start=end-1, curved=false;
  for(;start>=0 && end-start<=128;start--){
    const c=draws[start];
    if(c.target!==target)return;
    if(c.op==='fillRect' && c.alpha===255 && c.args[0]+c.tx===0 && c.args[1]+c.ty===0 &&
       c.args[2]===width && c.args[3]===height && c.clip[0]===0 && c.clip[1]===0 &&
       c.clip[2]===width && c.clip[3]===height)break;
    if(['fillArc','drawArc','fillRoundRect','drawRoundRect'].includes(c.op))curved=true;
    else if(!['drawRegion','drawImage','fillRect','drawRect','drawLine'].includes(c.op))return;
  }
  if(!curved || start<0 || end-start>128)return;
  const key=draws[start].color;
  for(let i=start+1;i<end;i++){
    const part=draws[i];
    if(part.op!=='drawRegion' && part.op!=='drawImage' && part.color===key)return;
  }
  let opacity=-1, transparent=false;
  for(let i=0;i<pixels.length;i++){
    const p=pixels[i], j=i*4;
    const rgb=(rgba[j]<<16)|(rgba[j+1]<<8)|rgba[j+2];
    if(rgba[j+3]!==255)return;
    if(rgb===key){
      if(p>>>24)return;
      transparent=true;
    }else{
      if((p&0xffffff)!==rgb)return;
      if(opacity<0)opacity=p>>>24;
      if((p>>>24)!==opacity)return;
    }
  }
  if(transparent && opacity>0)return {start:start+1,end,opacity};
}
