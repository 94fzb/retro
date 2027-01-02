// SPDX-License-Identifier: MIT
import {crc32} from '../handset/crc32.js';

// Some MIDlets recolor sprites by rewriting PLTE in a byte[] without
// updating its CRC. Only retry that one chunk, after normal decoding failed.
export function repairSpritePalette(bytes:Uint8Array<ArrayBuffer>){
  // Packed sprite sheets also occur with the first five signature bytes
  // omitted. Check the full IHDR and its checksum before restoring them.
  if(bytes.length>=40 && bytes[0]===10 && bytes[1]===26 && bytes[2]===10){
    const header=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
    if(header.getUint32(3)!==13 || header.getUint32(7)!==0x49484452 ||
       header.getUint32(24)!==crc32(bytes.subarray(7,24)) ||
       !header.getUint32(11) || !header.getUint32(15) ||
       header.getUint32(11)*header.getUint32(15)>4*1024*1024)return;
    const result=new Uint8Array(bytes.length+5);
    result.set([137,80,78,71,13]);result.set(bytes,5);
    return result;
  }
  if(bytes.length<45 || bytes[25]!==3)return;
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
  if(view.getUint32(0)!==0x89504e47 || view.getUint32(4)!==0x0d0a1a0a ||
     view.getUint32(8)!==13 || view.getUint32(12)!==0x49484452)return;
  for(let offset=33;offset+12<=bytes.length;){
    const size=view.getUint32(offset),type=view.getUint32(offset+4),end=offset+8+size;
    if(end+4>bytes.length || type===0x49444154)return;
    if(type===0x504c5445){
      if(!size || size>768 || size%3)return;
      const crc=crc32(bytes.subarray(offset+4,end));
      if(crc===view.getUint32(end))return;
      const result=new Uint8Array(bytes);
      new DataView(result.buffer).setUint32(end,crc);
      return result;
    }
    offset=end+4;
  }
}
