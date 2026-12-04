export const browserFontFamily = 'sans-serif';

export function canvasFont(size:number,family:string,style=0){
  return (style&2?'italic ':'')+(style&1?'bold ':'')+size+'px '+family;
}
export function midpFont(font?:{size?:number;face?:number;style?:number},family=browserFontFamily){
  const size=font?.size===8?12:font?.size===16?20:16;
  const style=font?.style??0;
  return {size,height:size+3,baseline:size,css:canvasFont(size,font?.face===32?'monospace':family,style),underline:!!(style&4)};
}
export function mrpFont(size=16){return canvasFont(size,browserFontFamily);}

// Workers lack the document language that selects system fallback glyphs on the page.
export function createTextCanvas(width:number,height:number,language:string) {
  const canvas=new OffscreenCanvas(width,height);
  const context=canvas.getContext('2d');
  if(context && 'lang' in context)context.lang=language;
  return canvas;
}
