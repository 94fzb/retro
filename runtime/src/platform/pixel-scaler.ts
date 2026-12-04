// Scale2x/Scale3x neighborhood rules: round pixel corners without introducing
// blended colors. In particular, keep the centers and gaps of small glyphs.
export function upscalePixels({rgba,width,height,factor}: {rgba: any; width: number; height: number; factor: any}){
  if(![2,3,4].includes(factor)||!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width*height>256*1024||rgba.length!==width*height*4)throw new Error('点阵增强尺寸超过限制');
  if(factor===4)return upscalePixels({...upscalePixels({rgba,width,height,factor:2}),factor:2});
  const input=new Uint32Array(width*height);
  for(let i=0;i<input.length;i++)input[i]=(rgba[i*4]|rgba[i*4+1]<<8|rgba[i*4+2]<<16|rgba[i*4+3]<<24)>>>0;
  const w=width*factor,h=height*factor,output=new Uint32Array(w*h);
  const at=(x: number,y: number)=>input[Math.max(0,Math.min(height-1,y))*width+Math.max(0,Math.min(width-1,x))];
  // Invisible RGB values must not create false edges around transparent glyphs.
  const eq=(a: number,b: number)=>a===b||(!(a>>>24)&&!(b>>>24));
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const a=at(x-1,y-1),b=at(x,y-1),c=at(x+1,y-1),d=at(x-1,y),e=at(x,y),f=at(x+1,y),g=at(x-1,y+1),h=at(x,y+1),i=at(x+1,y+1);
    const cells=Array(factor*factor).fill(e);
    if(!eq(b,h)&&!eq(d,f)){
      if(factor===2){cells[0]=eq(d,b)?d:e;cells[1]=eq(b,f)?f:e;cells[2]=eq(d,h)?d:e;cells[3]=eq(h,f)?f:e;}
      else{
        cells[0]=eq(d,b)?d:e;cells[1]=(eq(d,b)&&!eq(e,c))||(eq(b,f)&&!eq(e,a))?b:e;cells[2]=eq(b,f)?f:e;
        cells[3]=(eq(d,b)&&!eq(e,g))||(eq(d,h)&&!eq(e,a))?d:e;cells[5]=(eq(b,f)&&!eq(e,i))||(eq(h,f)&&!eq(e,c))?f:e;
        cells[6]=eq(d,h)?d:e;cells[7]=(eq(d,h)&&!eq(e,i))||(eq(h,f)&&!eq(e,g))?h:e;cells[8]=eq(h,f)?f:e;
      }
    }
    for(let yy=0;yy<factor;yy++)for(let xx=0;xx<factor;xx++)output[(y*factor+yy)*w+x*factor+xx]=cells[yy*factor+xx];
  }
  const result=new Uint8ClampedArray(w*h*4);
  for(let i=0;i<output.length;i++){const v=output[i];result[i*4]=v&255;result[i*4+1]=v>>>8&255;result[i*4+2]=v>>>16&255;result[i*4+3]=v>>>24;}
  return {rgba:result,width:w,height:h};
}
