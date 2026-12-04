// Draw records carry this CSS font to the display renderer with logical-pixel metrics.
export const handsetFontFamily='"Nokia Sans S40","RM303 Han Common","RM303 Han",Tahoma,"Microsoft YaHei",sans-serif';
const javaFallback='"Noto Sans CJK SC","Microsoft YaHei","PingFang SC",monospace';
let handsetFonts=false;

export function useHandsetFonts(available:boolean){handsetFonts=available;}

export function canvasFont(size:number,family:string,style=0){
  return (style&2?'italic ':'')+(style&1?'bold ':'')+size+'px '+family;
}
export function midpFont(font?:{size?:number;face?:number;style?:number},family=handsetFonts?handsetFontFamily:javaFallback){
  const size=font?.size===8?12:font?.size===16?20:16;
  const style=font?.style??0;
  return {size,height:size+3,baseline:size,css:canvasFont(size,font?.face===32?'monospace':family,style),underline:!!(style&4)};
}
export function mrpFont(size=16){return canvasFont(size,handsetFonts?handsetFontFamily:'sans-serif');}
