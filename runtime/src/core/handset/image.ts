// SPDX-License-Identifier: MIT
// Probe dimensions without creating a bitmap. A successful header probe does
// not imply that the complete file will decode.
export type HandsetImageInfo={width:number;height:number;format:'bmp'|'jpeg'|'png'|'gif'};
export function handsetImageInfo(bytes:Uint8Array):HandsetImageInfo|undefined {
  if(bytes.length<10)return;
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  function size(format:HandsetImageInfo['format'],width:number,height:number){
    if(width>0&&height>0)return {format,width,height};
  }
  if(bytes.length>=24&&view.getUint32(0)===0x89504e47&&view.getUint32(4)===0x0d0a1a0a&&
     view.getUint32(8)===13&&view.getUint32(12)===0x49484452)
    return size('png',view.getUint32(16),view.getUint32(20));
  if(bytes.length>=13&&view.getUint32(0)===0x47494638&&[0x3761,0x3961].includes(view.getUint16(4)))
    return size('gif',view.getUint16(6,true),view.getUint16(8,true));
  if(bytes.length>=26&&view.getUint16(0)===0x424d){
    const dib=view.getUint32(14,true);
    if(dib===12)return size('bmp',view.getUint16(18,true),view.getUint16(20,true));
    if(dib>=40&&dib<=bytes.length-14)
      return size('bmp',view.getInt32(18,true),Math.abs(view.getInt32(22,true)));
    return;
  }
  if(view.getUint16(0)!==0xffd8)return;
  for(let i=2;i+4<=bytes.length&&bytes[i]===255;){
    if(bytes[i+1]===255){i++;continue;}
    const marker=bytes[i+1],length=view.getUint16(i+2);
    if(length<2||i+2+length>bytes.length||marker===218||marker===217)return;
    if(length>=8&&marker>=192&&marker<=194)
      return size('jpeg',view.getUint16(i+7),view.getUint16(i+5));
    i+=2+length;
  }
}

export const decodeHandsetImage=(bytes:Uint8Array<ArrayBuffer>)=>createImageBitmap(new Blob([bytes]));
