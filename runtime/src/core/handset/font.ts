// Generic CJK fallback can select Japanese glyphs, especially in workers.
const scFonts = '"Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", "Source Han Sans SC"';
export const browserFontFamily = scFonts + ', sans-serif';
export const monoFontFamily = '"Noto Sans Mono CJK SC", Menlo, Consolas, ' + scFonts + ', monospace';

export function canvasFont(size:number,family:string,style=0){
  return (style&2?'italic ':'')+(style&1?'bold ':'')+size+'px '+family;
}
export function midpFont(font?:{size?:number;face?:number;style?:number},family=browserFontFamily){
  const size=font?.size===8?12:font?.size===16?20:16;
  const style=font?.style??0;
  return {size,height:size+3,baseline:size,css:canvasFont(size,font?.face===32?monoFontFamily:family,style),underline:!!(style&4)};
}
export function mrpFont(size=16){return canvasFont(size,browserFontFamily);}

// Reuse the same glyph positioning in the worker and at display resolution.
// MIDP supplies an alphabetic baseline. Native MRP can supply a top origin,
// measured ascent or the per-code-unit advances already used for line breaks.
export function drawHandsetText(
  ctx:CanvasRenderingContext2D|OffscreenCanvasRenderingContext2D,
  text:string,x:number,y:number,baseline:'alphabetic'|'top',
  advances?:Uint8Array,ascent?:number,
) {
  ctx.textAlign='left';
  ctx.textBaseline=baseline;
  if(ascent!==undefined&&Number.isFinite(ascent)){
    const actual=ctx.measureText(text).actualBoundingBoxAscent;
    if(Number.isFinite(actual))y+=actual-ascent;
  }
  if(!advances){ctx.fillText(text,x,y);return;}
  for(let i=0;i<text.length;i++){
    ctx.fillText(text[i],x,y,advances[i]);
    x+=advances[i];
  }
}

// Workers lack the document language that selects system fallback glyphs on the page.
export function createTextCanvas(width:number,height:number,language:string,options?:CanvasRenderingContext2DSettings) {
  const canvas=new OffscreenCanvas(width,height);
  const context=canvas.getContext('2d',options);
  if(context && 'lang' in context)context.lang=language;
  return canvas;
}
