// SPDX-License-Identifier: MIT
// High-level model for PA_CRYPT's outbound operation on a virtual handset.
// The per-handset root and its derivation are emulator choices. The guest
// constructs the record, supplies the IV, and checks each callback itself.
export function createPaDevice() {
  return crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign']);
}

export function createPaCallbacks(root: CryptoKey, bytes: Uint8Array<ArrayBuffer>, globals: number, globalsLength: number, buffer: number, capacity: number) {
  let cipher: {context: number; key: CryptoKey; iv: Uint8Array<ArrayBuffer>} | undefined;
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
        const derived = await crypto.subtle.sign('HMAC', root, label.subarray(0, 16));
        destination.set(new Uint8Array(derived, 0, 16));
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
        const digest = await crypto.subtle.digest('SHA-1', region(b, c));
        region(a, 20).set(new Uint8Array(digest));
        return 0;
      }
      case 0x58: {
        if (d !== 128 || new DataView(bytes.buffer).getUint32(stackPointer, true) !== 128) return 1;
        const key = await crypto.subtle.importKey('raw', region(b, 16), 'AES-CBC', false, ['encrypt']);
        cipher = { context: a, key, iv: region(c, 16).slice() };
        return 0;
      }
      case 0x40: {
        if (!cipher || d !== cipher.context || !c || c % 16) return 1;
        const destination = region(a, c);
        const encrypted = await crypto.subtle.encrypt({ name: 'AES-CBC', iv: cipher.iv }, cipher.key, region(b, c));
        // Web Crypto appends a padding block. The guest owns padding and
        // passes an exact block count to the ROM primitive.
        destination.set(new Uint8Array(encrypted, 0, c));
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
