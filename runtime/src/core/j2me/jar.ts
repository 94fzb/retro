import {handsetImageInfo} from '../handset/image.js';
import {crc32 as checksum} from '../handset/crc32.js';
import {readArchive} from '../handset/archive.js';
export {readArchive};
export function crc32(bytes: Uint8Array) {
  return checksum(bytes);
}
export function parseManifest(text: string): Record<string, string> {
  const props = Object.create(null);
  for (const line of text.replace(/\r\n/g, '\n').replace(/\n /g, '').split('\n')) {
    const colon = line.indexOf(':');
    if (colon > 0) props[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
  }
  return props;
}
const jarLimits={packed:16*1024*1024,part:16*1024*1024,count:10240};
export async function readJar(input: ArrayBuffer | Uint8Array) {
  const files = await readArchive(input,jarLimits,true), utf = new TextDecoder();
  const manifestName = [...files.keys()].find(n => n.toUpperCase() === 'META-INF/MANIFEST.MF');
  const properties = parseManifest(utf.decode((manifestName && files.get(manifestName)) || new Uint8Array()));
  const midlets = Object.entries(properties).filter(([k]) => /^midlet-\d+$/.test(k)).sort(([a], [b]) => Number(a.slice(7)) - Number(b.slice(7))).map(([, v]) => {
    const [name, icon, entry] = v.split(',').map(x => x.trim());
    return { name, icon, entry: entry?.replaceAll('.', '/') };
  }).filter(m => m.entry);
  if (!midlets.length) throw new Error('未找到 MIDlet 入口。请选择老手机 J2ME JAR，而非桌面 Java 或 APK');
  return { files, properties, midlets };
}

// Target display sizes (e.g. Nokia-MIDlet-Target-Display-Size) describe the
// phone, not the coordinate system the application was authored for.
export function declaredJavaScreen(properties:Record<string,string>){
  for(const key of ['semc-screen-size','nokia-midlet-original-display-size','midlet-screen-size']){
    const match=/^(\d{2,3})\s*[,x×]\s*(\d{2,3})$/i.exec(properties[key]?.trim()||'');
    if(!match)continue;
    const width=Number(match[1]),height=Number(match[2]);
    if(width>=96&&height>=96&&width<=640&&height<=640)return {width,height,key};
  }
  return null;
}

export async function readJavaScreen(input:ArrayBuffer|Uint8Array,jad=''){
  const override=declaredJavaScreen(parseManifest(jad));
  if(override)return override;
  const files=await readArchive(input,jarLimits,true,true);
  const bytes=files.values().next().value;
  const properties=parseManifest(new TextDecoder().decode(bytes));
  const declared=declaredJavaScreen(properties);
  const description=properties['midlet-description']??'';
  // On some builds the original orientation describes the upstream
  // game. Require both a device match and two matching UI resources before
  // preferring a different target orientation.
  const landscape=/(?:^|[^a-z0-9])(?:nokia[ _-]*)?e62(?![a-z0-9])/i.test(description);
  const square=/(?:^|[^a-z0-9])(?:nokia[ _-]*)?n?5800(?:xm|系列|$)/i.test(description) &&
    properties['nokia-midlet-on-screen-keypad']==='gameactions';
  const swapped=landscape && declared?.key==='nokia-midlet-original-display-size' &&
    declared.width===240 && declared.height===320 &&
    /^320\s*[,x]\s*240$/i.test(properties['nokia-midlet-target-display-size']??'');
  if(swapped || (!declared && square)){
    const width=square?360:320,height=square?360:240;
    let count=0;
    const panels=await readArchive(input,jarLimits,true,(name,size)=>
      /^ig\d+\.z$/i.test(name) && size<=256*1024 && ++count<=6);
    let matches=0;
    for(const panel of panels.values()){
      const info=handsetImageInfo(panel);
      if(info?.width===width && info.height===height)matches++;
    }
    if(matches>=2)return {width,height,key:'机型与界面布局'};
  }
  if(declared)return declared;
  if(/(?:^|[^a-z0-9])(?:sony[ _-]*ericsson[ _-]*)?k700c(?![a-z0-9])/i.test(description))
    return {width:176,height:220,key:'K700C 机型推断'};
  if(landscape)return {width:320,height:240,key:'E62 机型推断'};
  if(/(?:^|[^a-z0-9])(?:moto[ _-]*)?l6(?:系列|$|[;；])/i.test(description))
    return {width:128,height:160,key:'L6 机型推断'};
  if(/(?:^|[^a-z0-9])(?:nokia[ _-]*)?n?6101(?![a-z0-9])/i.test(description))
    return {width:128,height:160,key:'6101 机型推断'};
  // Original N-Gage and QD share a 176x208 screen. Ignore generic N-Gage service mentions.
  if(/\bfor\s+(?:nokia\s+)?n-?gage\s+qd\b/i.test(properties['midlet-description']??''))
    return {width:176,height:208,key:'N-Gage QD 机型推断'};

  // Early square playfields with a separate softkey row. Require both
  // help panels and the portrait control screen, not a lone square sprite.
  if(properties['microedition-profile']==='MIDP-1.0'){
    const panels=await readArchive(input,jarLimits,true,(name,size)=>
      (name==='help1.png'||name==='help2.png'||name==='move') && size<=128*1024);
    const panel=(name:string)=>{
      const data=panels.get(name);
      return data && handsetImageInfo(data);
    };
    const help=panel('help1.png'),square=panel('help2.png'),controls=panel('move');
    if(help && square && controls && square.width===square.height &&
       help.height===square.height && help.width===controls.width &&
       help.width>=96 && help.width<=square.width && square.width-help.width<=8 &&
       controls.height>square.height && controls.height-square.height<=48 && controls.height<=320)
      return {width:square.width,height:controls.height,key:'方形游戏区与软键栏'};
  }
  // First-generation Nokia Series 40 MIDlets often pack the whole
  // 128-square background (or a 112-row scene plus a 16-row status bar)
  // in a small indexed image bank. Skip modern and larger archives.
  if(input.byteLength<=65536 && properties['microedition-profile']==='MIDP-1.0' &&
      properties['microedition-configuration']==='CLDC-1.0' && /nokia/i.test(description)){
    let count=0;
    const banks=await readArchive(input,jarLimits,true,(name,size)=>
      /^[a-z](?:\.pak)?$/i.test(name) && size<=65536 && ++count<=8);
    for(const data of banks.values()){
      const n=data[0];
      if(!n || (data[1+n*2]!==137 && data[1+n*4]!==137))continue;
      let scene=false,bar=false;
      for(let p=data.indexOf(137);p>=0;p=data.indexOf(137,p+1)){
        if(data[p+1]!==80)continue;
        const info=handsetImageInfo(data.subarray(p));
        if(info?.format!=='png')continue;
        if(info.width===128 && info.height===112)scene=true;
        if(info.width===128 && info.height===128)scene=bar=true;
        if(info.height===16)bar=true;
      }
      if(scene && bar)return {width:128,height:128,key:'早期 Nokia 图集布局'};
    }
  }
  // Older builds sometimes ship a separate UI for each screen with no
  // manifest hint. Never infer a size from an icon or a lone splash screen.
  let count=0;
  const images=await readArchive(input,jarLimits,true,(name,size)=>
    /^(?:(?:images?|res|gfx)\/)?(?:mm_bg|menu_bg|main_bg|back|background|frame|splash|new_exit|cover_\d{3}x\d{3})\.(?:png|jpe?g)$/i.test(name)
    && ++count<=6 && size<=256*1024);
  if(count!==images.size)return null;
  let menu=false,background=false,splash=false,screen;
  for(const [name,data] of images){
    const size=handsetImageInfo(data);
    if(!size || (size.format!=='png'&&size.format!=='jpeg') || (screen && (size.width!==screen.width || size.height!==screen.height)))return null;
    screen={width:size.width,height:size.height};
    if(name.toLowerCase()==='new_exit.png' && properties['midlet-vendor']?.toLowerCase()==='gameloft sa')menu=true;
    else if(name.toLowerCase().endsWith('cover_'+size.width+'x'+size.height+'.png'))menu=true;
    else if(/(?:^|\/)splash\./i.test(name))splash=true;
    else if(/_bg\./i.test(name))menu=true;
    else background=true;
  }
  if(screen?.width===128 && screen.height===140 && background && properties['microedition-profile']==='MIDP-1.0')
    return {...screen,key:'MIDP 1.0 背景布局'};
  if(!screen || !(menu || (background && splash)))return null;
  const key=screen.width+'x'+screen.height;
  return ['128x128','128x149','128x160','176x208','176x220'].includes(key)?{...screen,key:'背景图推断'}:null;
}
