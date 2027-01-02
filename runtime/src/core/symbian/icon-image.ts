import {SaxesParser} from 'saxes';
import {thumbnail} from '../handset/thumbnail';
import {handsetImageInfo} from '../handset/image';
import {mbmRecord,readColor} from './mbm';

const maxSvg=256*1024;
const svgNamespace='http://www.w3.org/2000/svg';
const shapes=new Set(['path','rect','circle','ellipse','polygon','polyline','line']);
const containers=new Set(['svg','g','switch','defs','linearGradient','radialGradient','stop']);
const paint=/^(?:#[0-9a-f]{3,8}|[a-z]{1,20}|rgba?\([\d.% ,]+\)|url\(#[a-z_][\w.-]{0,79}\))$/i;
const scalar=/^[-+\d.eE]+(?:px|%)?$/;
const presentation=new Set([
  'opacity','fill','fill-rule','fill-opacity','stroke','stroke-width','stroke-linecap',
  'stroke-linejoin','stroke-miterlimit','stroke-opacity','stop-color','stop-opacity',
]);

function invalid():never {throw Error('无效的 S60 应用图标');}

function viewport(value:string|undefined,width:string|undefined,height:string|undefined){
  if(value&&value.length>128)invalid();
  const numbers=value ? value.trim().split(/[\s,]+/).map(Number)
    : [0,0,Number(width?.replace(/px$/,'')),Number(height?.replace(/px$/,''))];
  if(numbers.length!==4||!numbers.every(n=>Number.isFinite(n)&&Math.abs(n)<=1e6)||
      numbers[2]<0.01||numbers[3]<0.01)invalid();
  return numbers.join(' ');
}

// Only emit geometry and local paint servers. Never return the original XML or
// pass a style sheet, event handler, external reference or entity to a browser.
function vectorIcon(bytes:Uint8Array){
  if(!bytes.length||bytes.length>1024*1024)return;
  // Illustrator can prepend a large unused pattern and append editable
  // source data to a single raster. Never emit such a wrapper as SVG.
  const rasterOnly=bytes.length>maxSvg;
  let raster:Blob|undefined;
  // Early SVG exporters assumed the DTD declared xlink. Keep DTD loading off.
  const parser=new SaxesParser({xmlns:true,additionalNamespaces:{xlink:'http://www.w3.org/1999/xlink'}});
  // Saxes does not load DTDs. Some Illustrator exports use these two names
  // for xmlns attributes. Their values are fixed here, never read from a DTD.
  const adobe=new Map([['ns_svg',svgNamespace],['ns_xlink','http://www.w3.org/1999/xlink'],
    ['ns_flows','http://ns.adobe.com/Flows/1.0/']]);
  for(const [id,label] of Object.entries({extend:'Extensibility',ai:'AdobeIllustrator',graphs:'Graphs',
    vars:'Variables',imrep:'ImageReplacement',sfw:'SaveForWeb',custom:'GenericCustomNamespace',adobe_xpath:'XPath'}))
    adobe.set('ns_'+id,'http://ns.adobe.com/'+label+'/'+(id==='ai'?'10':'1')+'.0/');
  for(const [key,uri] of adobe)parser.ENTITIES[key]=uri;
  parser.on('doctype',value=>{
    if(value.length>1024)invalid();
    const declaration=value.replace(/<!ENTITY\s+(\w+)\s+"([^"]+)"\s*>/g,
      (_,name,uri)=>adobe.get(name)===uri?'':invalid()).trim();
    if(!/^svg\s+PUBLIC\s+"-\/\/W3C\/\/DTD SVG (?:1\.[01](?: Tiny| Basic)?|20000303 Stylable)\/\/EN"\s+"https?:\/\/www\.w3\.org\/[\w./-]+"(?:\s*\[\s*\])?$/.test(declaration))invalid();
  });
  let depth=0,skip=0,count=0,drawn=0,attributesSeen=0,pixels=0;
  parser.on('processinginstruction',({target})=>{if(!skip||target!=='xpacket')invalid();});
  const result:string[]=[];
  parser.on('attribute',()=>{if(++attributesSeen>64)invalid();});
  parser.on('opentag',({local:name,uri,attributes})=>{
    attributesSeen=0;
    if(++depth>32||++count>2048)invalid();
    if(depth===1&&(name!=='svg'||(uri&&uri!==svgNamespace)))invalid();
    const editor=name==='foreignObject'&&/^http:\/\/ns\.adobe\.com\/(?:AdobeIllustrator|ImageReplacement)\//.test(attributes.requiredExtensions?.value??'');
    // Illustrator sometimes leaves an unpackaged bitmap in a vector
    // drawing. Drop the entire image; never resolve or emit its file name.
    const missing=name==='image'&&/^[\w-]{1,80}\.(?:png|jpe?g)$/i.test(attributes['xlink:href']?.value??'');
    if(skip||editor||missing||rasterOnly&&name==='pattern'||attributes.display?.value==='none'||(uri&&uri!==svgNamespace)||['title','desc','metadata','text'].includes(name)){
      skip++;
      return;
    }
    if(shapes.has(name)||name==='image')drawn++;
    else if(!containers.has(name)||(name==='svg'&&depth!==1))invalid();
    const gradient=name==='linearGradient'||name==='radialGradient';
    const attrs=new Map<string,string>();
    function add(key:string,value:string){
      value=value.trim();
      if(key==='d'||key==='points'){
        if(value.length>65536||!/^[MmZzLlHhVvCcSsQqTtAaEe0-9+.,\s-]+$/.test(value))invalid();
      }else if(key==='fill'||key==='stroke'||key==='stop-color'){
        if(!paint.test(value))invalid();
      }else if(key==='transform'||key==='gradientTransform'){
        if(value.length>1024||!/^(?:(?:matrix|rotate|scale|translate|skew[XY])\([\d.eE+,\s-]+\)[\s,]*)+$/.test(value))invalid();
      }else if(key==='href'||key==='xlink:href'){
        if(name==='image'){
          // Some exports omit the media type or label a PNG as JPEG. Accept
          // only bounded raster bytes, never XML or a caller-supplied URL.
          const prefix=/^data:(?:image\/(?:png|jpeg))?;base64,/i.exec(value);
          if(!prefix||attrs.has('href'))invalid();
          const raw=atob(value.slice(prefix[0].length));
          const data=Uint8Array.from(raw,c=>c.charCodeAt(0));
          const info=handsetImageInfo(data);
          if(!info||!(info.format==='png'&&raw.endsWith('\0\0\0\0IEND\xaeB\x60\x82')||
              info.format==='jpeg'&&raw.endsWith('\xff\xd9'))||info.width>1024||info.height>1024||
              (pixels+=info.width*info.height)>1024*1024)invalid();
          if(rasterOnly){
            if(raster)invalid();
            raster=new Blob([data],{type:'image/'+info.format});
          }
          value='data:image/'+info.format+';base64,'+btoa(raw);
        }else if(!gradient||!/^#[a-z_][\w.-]{0,79}$/i.test(value))invalid();
        key='href';
      }else if(key==='id'){
        if(!gradient||!/^[a-z_][\w.-]{0,79}$/i.test(value))return;
      }else if(/^(?:gradientUnits|spreadMethod|fill-rule|stroke-linecap|stroke-linejoin)$/.test(key)){
        if(!/^[a-zA-Z]{1,24}$/.test(value))return;
      }else if(presentation.has(key)||/^(?:[xy][12]?|[cf][xy]|r[xy]?|width|height|offset)$/.test(key)){
        if(name==='svg'&&!presentation.has(key))return;
        const number=Number(value.replace(/(?:%|px)$/,''));
        if(!scalar.test(value)||!Number.isFinite(number)||Math.abs(number)>1e6)return;
      }else if(/^on/i.test(key))invalid();
      else return;
      attrs.set(key,value);
    }
    for(const {name:key,value} of Object.values(attributes))add(key,value);
    if(name==='image'&&!attrs.has('href'))invalid();
    for(const style of attributes.style?.value.split(';')??[]){
      const at=style.indexOf(':'),key=style.slice(0,at).trim();
      if(at>0&&presentation.has(key))add(key,style.slice(at+1));
    }
    result.push('<'+name);
    if(name==='svg'){
      const box=viewport(attributes.viewBox?.value,attributes.width?.value,attributes.height?.value);
      result.push(` xmlns="${svgNamespace}" viewBox="${box}" width="128" height="128"`);
    }
    for(const [key,value] of attrs)result.push(` ${key}="${value}"`);
    result.push('>');
  });
  parser.on('closetag',({local:name})=>{
    if(skip)skip--;
    else result.push('</'+name+'>');
    depth--;
  });
  parser.write(new TextDecoder('utf-8',{fatal:true}).decode(bytes)).close();
  if(rasterOnly)return drawn===1?raster:undefined;
  const svg=result.join('');
  if(drawn&&svg.length<=maxSvg)return new Blob([svg],{type:'image/svg+xml'});
}

function bitmapIcon(bytes:Uint8Array,index=0,maskIndex=1){
  const frame=mbmRecord(bytes,index);
  const {width,height}=frame;
  if(width>512||height>512)return;
  // MBM icon pairs use an inverted monochrome stencil or an EGray256
  // opacity plane. A standalone bitmap may have no mask at all.
  let mask:ReturnType<typeof mbmRecord>|undefined;
  try{mask=mbmRecord(bytes,maskIndex);}
  catch(error){if(!(error instanceof RangeError))throw error;}
  if(mask&&(mask.width!==width||mask.height!==height||mask.mode>4))mask=undefined;
  const pixels=frame.decode(),alpha=mask?.decode();
  return thumbnail(width,height,(x,y)=>{
    const color=readColor(pixels,frame.mode,x,y*frame.stride);
    if(!mask||!alpha)return color;
    const level=readColor(alpha,mask.mode,x,y*mask.stride)&255;
    const opacity=mask.mode===4?level:255-level;
    return (color&0xffffff)|(Math.round((color>>>24)*opacity/255)<<24);
  });
}

/** Decode only the first icon pair in a selected application resource.
 * MIF v2 stores either a vector record or negated indexes into a sibling MBM. */
export function decodeSymbianIcon(mif?:Uint8Array,mbm?:Uint8Array):Blob|undefined {
  try{
    if(!mif)return mbm&&bitmapIcon(mbm);
    const view=new DataView(mif.buffer,mif.byteOffset,mif.length);
    const u32=(at:number)=>view.getUint32(at,true);
    if(mif.length<32||u32(0)!==0x34232342||u32(4)!==2)return;
    const table=u32(8),count=u32(12);
    if(table<16||count<2||count>4096||table+count*8>mif.length)return;
    const start=u32(table),size=u32(table+4);
    if(!size&&mbm&&!u32(table+12)){
      const image=-view.getInt32(table,true),mask=-view.getInt32(table+8,true);
      if(image>=0&&mask>=0)return bitmapIcon(mbm,image,mask);
      return;
    }
    if(start<table+count*8||size<32||start+size>mif.length||
        u32(start)!==0x34232343||u32(start+4)!==1||u32(start+16)!==1)return;
    const header=u32(start+8),length=u32(start+12);
    if(header<32||header+length>size)return;
    return vectorIcon(mif.subarray(start+header,start+header+length));
  }catch{
    // Unsupported or damaged artwork must never prevent package inspection.
    return;
  }
}
