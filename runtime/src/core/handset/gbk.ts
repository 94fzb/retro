// SPDX-License-Identifier: MIT
// TextEncoder only supports UTF-8. Build both directions once from the
// host's GBK decoder, keeping the first encoded form for duplicate values.
// The 256 KiB tables are only needed for non-ASCII data.
let tables:{encoded:Uint16Array;decoded:Uint16Array}|undefined;
function mappings(){
  if(tables)return tables;
  const decoder=new TextDecoder('gbk'),encoded=new Uint16Array(65536),decoded=new Uint16Array(65536);
  const pair=new Uint8Array(2);
  for(let hi=0x81;hi<=0xfe;hi++){
    pair[0]=hi;
    for(let lo=0x40;lo<=0xfe;lo++){
      if(lo===0x7f)continue;
      pair[1]=lo;
      const text=decoder.decode(pair);
      if(text.length!==1||text==='\ufffd')continue;
      const code=hi*256+lo,unit=text.charCodeAt(0);
      decoded[code]=unit;
      encoded[unit]||=code;
    }
  }
  return tables={encoded,decoded};
}

export function gbkPair(unit:number){
  return mappings().encoded[unit]||undefined;
}
export function gbkUnit(pair:number){
  return mappings().decoded[pair]||undefined;
}

// Strict filenames use the WHATWG single-byte euro mapping. Callers with
// descriptor limits and replacement rules can instead consume gbkPair().
export function encodeGbk(text:string){
  const bytes=new Uint8Array(2*text.length);
  let used=0;
  for(let i=0;i<text.length;i++){
    const unit=text.charCodeAt(i);
    const code=unit<128?unit:unit===0x20ac?0x80:gbkPair(unit);
    if(code===undefined)return;
    if(code>255)bytes[used++]=code>>>8;
    bytes[used++]=code;
  }
  return bytes.slice(0,used);
}
