// SPDX-License-Identifier: MIT
// High-level model for PA_CRYPT's outbound operation on a virtual handset.
// The per-handset root and its derivation are emulator choices. The guest
// constructs the record, supplies the IV, and checks each callback itself.
import {derivePaKey, paCipher, sha1Digest, type PaRoot} from '../s40/crypto.js';
export {createPaDevice} from '../s40/crypto.js';

export function createPaCallbacks(root: PaRoot, bytes: Uint8Array<ArrayBuffer>, globals: number, globalsLength: number, buffer: number, capacity: number) {
  let cipher: {context: number; encrypt: Awaited<ReturnType<typeof paCipher>>} | undefined;
  function region(address: number, size: number) {
    const fits = (base: number, length: number) => address >= base && size <= base + length - address;
    if (!fits(globals, globalsLength) && !fits(buffer, capacity)) throw new Error('PA 回调缓冲区越界');
    return bytes.subarray(address, address + size);
  }
  return async function invoke(slot: number, a: number, b: number, c: number, d: number, stackPointer: number, stackTop: number) {
    switch (slot) {
      case 0x24: {
        const destination = region(a, 16);
        const label = region(b, 17);
        if (label[16] || !/^[0-9A-F]{16}$/.test(new TextDecoder().decode(label.subarray(0, 16)))) return 0;
        destination.set(await derivePaKey(root, label.subarray(0, 16)));
        return 1;
      }
      case 0xbc: {
        // PA copies the two context words from its own stack, then repeats
        // those bytes to form the IV. All destinations are in PA memory.
        const source = b >= stackPointer && b + c <= stackTop ? bytes.subarray(b, b + c) : region(b, c);
        region(a, c).set(source);
        return a;
      }
      case 0xc0:
        region(a, c).fill(b & 255);
        return a;
      case 0x80: {
        region(a, 20).set(await sha1Digest(region(b, c)));
        return 0;
      }
      case 0x58: {
        if (d !== 128 || new DataView(bytes.buffer).getUint32(stackPointer, true) !== 128) return 1;
        cipher = {context: a, encrypt: await paCipher(region(b, 16), region(c, 16))};
        return 0;
      }
      case 0x40: {
        if (!cipher || d !== cipher.context || !c || c % 16) return 1;
        const destination = region(a, c);
        destination.set(await cipher.encrypt(region(b, c)));
        return 0;
      }
      case 0x5c:
        cipher = undefined;
        return 0;
      default:
        throw new Error('PA 请求了未建模的 ROM 回调 0x' + slot.toString(16));
    }
  };
}
