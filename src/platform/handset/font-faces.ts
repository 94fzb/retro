import {useHandsetFonts} from '../../core/handset/font';

interface RuntimeFace {family:string; url:string; weight:string; range:string}
const families=new Set(['Nokia Sans S40','RM303 Han Common','RM303 Han']);
const sheets=new WeakMap<CSSStyleSheet,RuntimeFace[]>();

function fontRules(sheet:CSSStyleSheet):RuntimeFace[] {
  const cached=sheets.get(sheet);
  if(cached)return cached;
  let rules:CSSRuleList;
  try{rules=sheet.cssRules;}catch{return [];} // Browser may hide a host's cross-origin stylesheet.
  const faces:RuntimeFace[]=[];
  sheets.set(sheet,faces);
  for(const rule of rules){
    if(rule instanceof CSSImportRule && rule.styleSheet){faces.push(...fontRules(rule.styleSheet));continue;}
    if(!(rule instanceof CSSFontFaceRule))continue;
    const style=rule.style, family=style.getPropertyValue('font-family').replace(/^["']|["']$/g,'');
    if(!families.has(family))continue;
    const src=/url\(\s*["']?([^"')]+)["']?\s*\)/i.exec(style.getPropertyValue('src'))?.[1];
    if(!src)continue;
    const url=new URL(src,sheet.href||document.baseURI);
    if(url.origin!==location.origin)continue;
    faces.push({family,url:url.href,weight:style.getPropertyValue('font-weight')||'normal',range:style.getPropertyValue('unicode-range')||'U+0-10FFFF'});
  }
  return faces;
}

/** A VM measures synchronously. Prepare the same faces on both sides before its first instruction. */
export async function documentFontFaces():Promise<RuntimeFace[]> {
  if(typeof document==='undefined'||!document.fonts)return [];
  const rules=Array.from(document.styleSheets).flatMap(fontRules);
  if(!rules.length)return [];
  const loaded=await Promise.allSettled(Array.from(document.fonts).filter(face=>families.has(face.family.replace(/^["']|["']$/g,''))).map(face=>face.load()));
  const available=loaded.flatMap(result=>result.status==='fulfilled'?[result.value]:[]);
  return rules.filter(rule=>available.some(face=>face.family.replace(/^["']|["']$/g,'')===rule.family&&face.weight===rule.weight&&face.unicodeRange.toUpperCase().replace(/\s/g,'')===rule.range.toUpperCase().replace(/\s/g,'')));
}

export async function workerFontFaces(fonts:FontFaceSet,faces:RuntimeFace[]=[]){
  const loaded=await Promise.allSettled(faces.map(async face=>{
    const font=new FontFace(face.family,'url('+JSON.stringify(face.url)+')',{weight:face.weight,unicodeRange:face.range});
    fonts.add(await font.load());
  }));
  useHandsetFonts(loaded.some(result=>result.status==='fulfilled'));
}
