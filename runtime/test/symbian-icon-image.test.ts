import assert from 'node:assert/strict';
import test from 'node:test';
import {inflateSync} from 'node:zlib';
import {decodeSymbianIcon} from '../src/core/symbian/icon-image';
import {mbmFile,stride} from '../src/core/symbian/mbm';

function words(...values:number[]){
  const bytes=Buffer.alloc(values.length*4);
  values.forEach((value,i)=>bytes.writeUInt32LE(value>>>0,i*4));
  return bytes;
}

function mif(xml:string){
  const svg=Buffer.from(xml),size=32+svg.length;
  return Buffer.concat([words(0x34232342,2,16,2,32,size,32,size),words(0x34232343,1,32,svg.length,1,0,0,0),svg]);
}

test('MIF v2 returns a standalone SVG with geometry, local gradient fills and no editor metadata',async()=>{
  const source=`<?xml version="1.0" encoding="utf-8"?>
    <!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [
        <!ENTITY ns_svg "http://www.w3.org/2000/svg">
        <!ENTITY ns_xlink "http://www.w3.org/1999/xlink">
    ]>
    <svg xmlns="&ns_svg;" xmlns:xlink="&ns_xlink;" viewBox="-1 -2 44 45">
      <metadata>private data</metadata>
      <defs>
        <linearGradient id="a"><stop offset="0" style="stop-color:#fff;stop-opacity:1"/></linearGradient>
        <linearGradient xlink:href="#a" id="b"/>
      </defs>
      <g transform="scale(1.25)"><path id="private" d="M0,0 L42,42" style="stroke:url(#b);stroke-width:2"/></g>
    </svg>`;
  const icon=decodeSymbianIcon(mif(source));
  assert.equal(icon?.type,'image/svg+xml');
  const svg=await icon.text();
  assert.match(svg,/viewBox="-1 -2 44 45"/);
  assert.match(svg,/stop-color="#fff"/);
  assert.match(svg,/href="#a"/);
  assert.match(svg,/stroke="url\(#b\)"/);
  assert.match(svg,/transform="scale\(1.25\)"/);
  assert.doesNotMatch(svg,/private|DOCTYPE|ENTITY|style=|xml version/);
  const simple=decodeSymbianIcon(mif('<svg width="48px" height="40"><rect width="10" height="20"/></svg>'));
  assert.match(await simple!.text(),/viewBox="0 0 48 40"/);
});

test('MIF accepts old SVG raster wrappers, canonicalizes mislabelled PNGs and drops Adobe alternate content',async()=>{
  const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZkAAAAASUVORK5CYII=';
  const wrap=(data:string)=>mif('<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 20000303 Stylable//EN" "http://www.w3.org/TR/old.dtd">'+
    '<svg viewBox="0 0 64 64"><switch><foreignObject requiredExtensions="http://ns.adobe.com/ImageReplacement/1.0/">'+
    '<g>editor data</g></foreignObject><image width="64" height="64" xlink:href="'+data+'"/></switch></svg>');
  const result=decodeSymbianIcon(wrap('data:image/jpeg;base64,\n'+png));
  const svg=await result!.text();
  assert.match(svg,/href="data:image\/png;base64,/);
  assert.doesNotMatch(svg,/foreignObject|adobe|editor data|DOCTYPE|jpeg/);
  // Large editor documents are only useful as a single raster source.
  const large=(body:string)=>mif('<svg viewBox="0 0 1 1"><metadata>'+'x'.repeat(256*1024)+
    '</metadata><pattern><path d="M0 0"/></pattern>'+body+'</svg>');
  const image='<image href="data:;base64,'+png+'"/>';
  const raster=decodeSymbianIcon(large(image));
  assert.equal(raster?.type,'image/png');
  assert.equal(Buffer.from(await raster.arrayBuffer()).toString('base64'),png);
  assert.equal(decodeSymbianIcon(large(image+image)),undefined);
  assert.equal(decodeSymbianIcon(large(image+'<script/>')),undefined);
  for(const data of ['https://example.invalid/icon.png','data:;base64,Zm9v','data:image/svg+xml;base64,'+png,
      'data:image/png;base64,'+png.slice(0,-12)]){
    assert.equal(decodeSymbianIcon(wrap(data)),undefined);
  }
});

test('unpackaged raster layers are omitted, leaving only the existing vector geometry',async()=>{
  const wrap=(ref:string,shape='')=>mif('<svg viewBox="0 0 8 8"><image xlink:href="'+ref+'"/>'+shape+'</svg>');
  const shape='<circle r="4"/>';
  const icon=decodeSymbianIcon(wrap('Layer.png',shape));
  const svg=await icon!.text();
  assert.match(svg,/<circle/);
  assert.doesNotMatch(svg,/image|href|Layer/);
  assert.equal(decodeSymbianIcon(wrap('Layer.png')),undefined);
  for(const url of ['https://example.invalid/a.png','../a.png','/a.png','a.png?query'])
    assert.equal(decodeSymbianIcon(wrap(url,shape)),undefined);
});

test('vector output rejects active content, external links, untrusted entity declarations and malformed XML',()=>{
  const rect='<rect width="8" height="8"/>';
  const svg=(body:string)=>'<svg viewBox="0 0 8 8">'+rect+body+'</svg>';
  for(const xml of [
    svg('<script>void 0</script>'),svg('<g onload="foo()"/>'),svg('<style>@import "file"</style>'),
    svg('<image href="file"/>'),svg('<foreignObject/>'),svg('<use href="#circle"/>'),
    svg('<linearGradient href="https://example.invalid"/>'),svg('<rect fill="url(https://example.invalid/)"/>'),
    svg('<rect style="stroke:url(data:image/png;base64,1234)"/>'),
    svg('<rect fill="red&quot; onload=&quot;foo"/>'),svg('<path d="M0 &#34;"/>'),svg('<g>'),
    '<?xml-stylesheet href="file"?>'+svg(''),
    '<!DOCTYPE svg [<!ENTITY p "file">]>'+svg(''),
    '<!DOCTYPE svg SYSTEM "file">'+svg(''),
    '<svg xmlns="urn:unknown" viewBox="0 0 2 2">'+rect+'</svg>',
    svg('<g>'.repeat(33)+'</g>'.repeat(33)),svg('<g/>'.repeat(2048)),
    svg('<g '+Array.from({length:65},(_,i)=>'a'+i+'="0"').join(' ')+'/>'),
    svg(' '.repeat(256*1024)),'<svg viewBox="0 0 1e500 1">'+rect+'</svg>',
  ])assert.equal(decodeSymbianIcon(mif(xml)),undefined,xml.slice(0,160));
});

test('MIF validates the entry table and individual payload before decoding',()=>{
  const bytes=mif('<svg viewBox="0 0 44 44"><circle r="18"/></svg>');
  for(const [offset,value] of [[0,0],[4,3],[8,0],[12,0xffff],[16,16],[20,0],[32,0],[36,0],[40,8],[44,0xffffffff],[48,2]]){
    const bad=Buffer.from(bytes);bad.writeUInt32LE(value,offset);
    assert.equal(decodeSymbianIcon(bad),undefined,String(offset));
  }
  for(const end of [0,4,16,31,64,bytes.length-1])assert.equal(decodeSymbianIcon(bytes.subarray(0,end)),undefined);
});

function record(mode:number,pixels:number[]){
  const layout={mode,width:2,height:1,stride:stride(2,mode)};
  const bytes=mbmFile(layout,Uint8Array.from(pixels))!.encode();
  return bytes.subarray(20,20+40+layout.stride);
}
function mbm(...entries:Uint8Array[]){
  let offset=20;
  const slots=entries.map(bytes=>{const start=offset;offset+=bytes.length;return start;});
  return Buffer.concat([words(0x10000037,0x10000042,0,0x47396439,offset),...entries,words(entries.length,...slots)]);
}
async function rgba(icon:Blob|undefined){
  assert.equal(icon?.type,'image/png');
  const bytes=Buffer.from(await icon.arrayBuffer());
  const idat=bytes.indexOf('IDAT');
  return [...inflateSync(bytes.subarray(idat+4,idat+4+bytes.readUInt32BE(idat-4))).subarray(1)];
}

test('MBM icons use inverse monochrome masks and direct gray opacity including bitmap references from MIF',async()=>{
  const pair=record(7,[0,248,31,0]);
  const mono=record(1,[1,0,0,0]),gray=record(4,[255,128,0,0]);
  const files=mbm(pair,mono,pair,gray);
  assert.deepEqual(await rgba(decodeSymbianIcon(undefined,files)),[255,0,0,0,0,0,255,255]);
  const ref=words(0x34232342,2,16,2,-2,0,-3,0);
  assert.deepEqual(await rgba(decodeSymbianIcon(ref,files)),[255,0,0,255,0,0,255,128]);
  assert.deepEqual(await rgba(decodeSymbianIcon(undefined,mbm(pair))),[255,0,0,255,0,0,255,255]);
  assert.equal(decodeSymbianIcon(ref),undefined);
  assert.equal(decodeSymbianIcon(ref,mbm(pair)),undefined);
  assert.equal(decodeSymbianIcon(undefined,files.subarray(0,-1)),undefined);
  const oversized=mbmFile({mode:7,width:513,height:1,stride:stride(513,7)},new Uint8Array(stride(513,7)))!;
  assert.equal(decodeSymbianIcon(undefined,oversized.encode()),undefined);
});
