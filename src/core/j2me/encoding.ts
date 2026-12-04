import type {VM} from './vm.js';
// Java aliases and ISO-8859-1 bytes differ from the browser's Windows-1252 decoder.
export function javaDecoder(vm: VM,encoding: string | {value: string}){
  vm.nonnull(encoding);const label=typeof encoding==='string'?encoding:encoding.value,key=label.toLowerCase().replace(/[-_]/g,'');
  if(['iso88591','latin1','isoir100'].includes(key))return {decode:(bytes: Uint8Array<ArrayBuffer>)=>Array.from(bytes,b=>String.fromCharCode(b)).join('')};
  if(['ascii','usascii'].includes(key))return {decode:(bytes: Uint8Array<ArrayBuffer>)=>Array.from(bytes,b=>String.fromCharCode(b<128?b:0xfffd)).join('')};
  if(key==='utf16'||key==='unicode')return {decode:(bytes: Uint8Array<ArrayBuffer>)=>{const le=bytes[0]===255&&bytes[1]===254;return new TextDecoder(le?'utf-16le':'utf-16be').decode(bytes);}};
  const aliases: Record<string,string>={utf8:'utf-8',utf16le:'utf-16le',utf16be:'utf-16be',unicodebigunmarked:'utf-16be',unicodelittleunmarked:'utf-16le',gb2312:'gbk',gbk:'gbk',ms936:'gbk'};
  try{return new TextDecoder(aliases[key]||label,{ignoreBOM:true});}catch{vm.raise('java/io/UnsupportedEncodingException',label);}
}
