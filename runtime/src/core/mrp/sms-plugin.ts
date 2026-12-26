// SPDX-License-Identifier: MIT
import {crc32} from './package.js';

// Older SDKs resolve this group of C strings before issuing any SMS call.
// Restrict the fallback to the external dependency. Packages with their
// own implementation and unrelated users of the downloader keep it.
const encoder = new TextEncoder();
const dependency = encoder.encode('netpay.mrp\0\0plugins\0smsend.ext\0\0verdload.ext\0');
const cmap = encoder.encode('MRPGCMAP');

export function needsSmsPlugin(files: ReadonlyMap<string, Uint8Array>, duplicates: ReadonlySet<string>) {
  const game = files.get('game.ext');
  if (!game || duplicates.has('game.ext') || game.length > 4*1024*1024 ||
      !cmap.every((value,i) => game[i] === value)) return false;
  for (const name of files.keys()) {
    if (/^(?:plugins\/)?(?:netpay\.mrp|smsend\.(?:mrp|ext))$/i.test(name)) return false;
  }
  for (let i = game.indexOf(dependency[0]); i >= 0; i = game.indexOf(dependency[0], i+1)) {
    if (i%4 === 0 && game[i-1] === 0 && dependency.every((value,j) => game[i+j] === value)) return true;
  }
  return false;
}

// Original position-independent ARM module for the guest SDK loader.
// The loader fills the first two words and owns the registration and unload.
// MR_IGNORE passes input back to the game. Consuming it here freezes menus.
// No host calls other than _mr_c_function_new, no network or payment service.
const moduleWords = [
  0xe51f2010, // +08 ldr r2, [pc, #-16]  ; SDK table
  0xe28f000c, // +0c add r0, pc, #12     ; event at +20
  0xe3a01014, // +10 mov r1, #20         ; sizeof(mr_c_function_st)
  0xe5922064, // +14 ldr r2, [r2, #0x64]
  0xe12fff12, // +18 bx r2
  0,          // +1c alignment
  0xe351000a, // +20 cmp r1, #10         ; query extended event handler
  0x028f000c, // +24 addeq r0, pc, #12   ; handler at +38
  0x012fff1e, // +28 bxeq lr
  0xe3510001, // +2c cmp r1, #1          ; ordinary event
  0x13a00000, // +30 movne r0, #0        ; lifecycle success
  0x112fff1e, // +34 bxne lr
  0xe3a00001, // +38 mov r0, #1          ; MR_IGNORE
  0xe12fff1e, // +3c bx lr
];

// Single uncompressed member. The SDK probes its first 128 bytes before
// reading the full image. Directory words are always little-endian.
export function makeSmsPlugin(littleEndian: boolean) {
  const name = encoder.encode('smsend.ext\0');
  const index = 240, body = index + 16 + name.length, offset = body + 8 + name.length;
  const size = 128, appId = 480010, version = 1000;
  const bytes = new Uint8Array(offset + size), view = new DataView(bytes.buffer);
  const word = (at: number, value: number) => view.setUint32(at,value,true);
  bytes.set(encoder.encode('MRPG'));
  word(4,body-8); word(8,bytes.length); word(12,index);
  bytes.set(encoder.encode('netpay.mrp'),16);
  bytes.set(encoder.encode('Retro offline SMS'),28);
  word(68,appId); word(72,version); word(76,7); word(80,10002);
  view.setUint32(192,appId,false); view.setUint32(196,version,false);
  bytes[208] = littleEndian ? 1 : 2;
  for (const at of [index,body]) {
    word(at,name.length);
    bytes.set(name,at+4);
  }
  word(body-12,offset); word(body-8,size); word(offset-4,size);
  bytes.set(cmap,offset);
  moduleWords.forEach((op,i) => view.setUint32(offset+8+i*4,op,littleEndian));
  word(84,crc32(bytes));
  return bytes;
}
