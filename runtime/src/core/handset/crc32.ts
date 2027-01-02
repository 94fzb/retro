// SPDX-License-Identifier: MIT
// Reflected CRC-32 used by ZIP, PNG and MRP. Pass the previous result
// to continue with another segment, as in zlib's crc32().
const table=Uint32Array.from({length:256},(_,value)=>{
  for(let bit=0;bit<8;bit++)value=(value>>>1)^((value&1)?0xedb88320:0);
  return value;
});

export function crc32(bytes:Uint8Array,seed=0,zeroStart=-1,zeroLength=0){
  let crc=~seed;
  const end=zeroStart+zeroLength;
  for(let i=0;i<bytes.length;i++){
    // A package may include its own checksum field in the covered bytes.
    const byte=i>=zeroStart&&i<end?0:bytes[i];
    crc=table[(crc^byte)&255]^(crc>>>8);
  }
  return ~crc>>>0;
}
