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

// Position-independent ARM module for the guest SDK. The loader owns the
// first two words and the registration. Event 10 supplies the extended entry,
// but the SDK also needs a separate message registration on event 0. Use the
// loader's own dispatcher (system slot 1, command 0x24, message mode 2).
// Ordinary input must return MR_IGNORE so that the game still sees the keys.
const moduleWords = [
  0xe51f2010, // +08 ldr r2, [pc, #-16]  ; SDK table
  0xe28f000c, // +0c add r0, pc, #12     ; event at +20
  0xe3a01014, // +10 mov r1, #20         ; sizeof(mr_c_function_st)
  0xe5922064, // +14 ldr r2, [r2, #0x64]
  0xe12fff12, // +18 bx r2
  0x7fd854eb, // +1c SDK descriptor signature
  0xe351000a, // +20 cmp r1, #10
  0x028f0084, // +24 addeq r0, pc, #132  ; extended entry at +b0
  0x012fff1e, // +28 bxeq lr
  0xe3510001, // +2c cmp r1, #1
  0x03a00001, // +30 moveq r0, #1        ; MR_IGNORE
  0x012fff1e, // +34 bxeq lr
  0xe3510000, // +38 cmp r1, #0
  0x1a000019, // +3c bne success
  0xe590200c, // +40 ldr r2, [r0, #12]   ; optional loader descriptor
  0xe3520000, // +44 cmp r2, #0
  0x0a000016, // +48 beq success
  0xe5923000, // +4c ldr r3, [r2]
  0xe51fc03c, // +50 ldr ip, [pc, #-60]  ; signature at +1c
  0xe153000c, // +54 cmp r3, ip
  0x0592301c, // +58 ldreq r3, [r2, #28] ; descriptor must refer to our state
  0x01530000, // +5c cmpeq r3, r0
  0x05923030, // +60 ldreq r3, [r2, #48] ; extended entry from event 10
  0x028fc044, // +64 addeq ip, pc, #68   ; +b0
  0x0153000c, // +68 cmpeq r3, ip
  0x1a00000d, // +6c bne success
  0xe592c028, // +70 ldr ip, [r2, #40]   ; SDK dispatcher
  0xe35c0000, // +74 cmp ip, #0
  0x0a00000a, // +78 beq success
  0xe92d4010, // +7c push {r4, lr}
  0xe3a00000, // +80 mov r0, #0
  0xe3a02000, // +84 mov r2, #0
  0xe3a04002, // +88 mov r4, #2
  0xe92d0017, // +8c push {r0-r2,r4}     ; 0, 0, 0, 2
  0xe3a00001, // +90 mov r0, #1
  0xe3a01024, // +94 mov r1, #0x24
  0xe3a0200a, // +98 mov r2, #10         ; NetPay slot, r3 is our handler
  0xe12fff3c, // +9c blx ip
  0xe28dd010, // +a0 add sp, sp, #16
  0xe8bd4010, // +a4 pop {r4, lr}
  0xe3a00000, // +a8 success: mov r0, #0
  0xe12fff1e, // +ac bx lr
  // Only acknowledge the empty status query sent to this handler. The
  // loader passes the destination in argument 8. Ignore all other messages.
  0xe3500031, // +b0 cmp r0, #0x31
  0x03510000, // +b4 cmpeq r1, #0
  0x03520000, // +b8 cmpeq r2, #0
  0x03530000, // +bc cmpeq r3, #0
  0x059d1000, // +c0 ldreq r1, [sp]
  0x03510000, // +c4 cmpeq r1, #0
  0x059d1004, // +c8 ldreq r1, [sp, #4]
  0x03510000, // +cc cmpeq r1, #0
  0x059d100c, // +d0 ldreq r1, [sp, #12]
  0x024f202c, // +d4 subeq r2, pc, #44   ; +b0
  0x01510002, // +d8 cmpeq r1, r2
  0x03a00000, // +dc moveq r0, #0        ; MR_SUCCESS
  0x13a00001, // +e0 movne r0, #1        ; MR_IGNORE
  0xe12fff1e, // +e4 bx lr
];

// Single uncompressed member. The SDK probes its first 128 bytes before
// reading the full image. Directory words are always little-endian.
export function makeSmsPlugin(littleEndian: boolean) {
  const name = encoder.encode('smsend.ext\0');
  const index = 240, body = index + 16 + name.length, offset = body + 8 + name.length;
  const size = 8 + moduleWords.length*4, appId = 480010, version = 1000;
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
