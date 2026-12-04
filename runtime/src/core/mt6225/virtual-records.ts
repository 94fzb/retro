// SPDX-License-Identifier: MIT
// Session-local storage for records authored by the guest on the virtual board.
// A word keeps its opaque representation at its stream position across power
// cycles on the same virtual board. Only words written by it can be read back.
export function createVirtualRecords() {
  const streams = new Map();
  const random = new Uint32Array(1);
  return function transfer(writing: boolean, seed: number, offset: number, word: number) {
    let stream = streams.get(seed);
    if (!stream && writing) streams.set(seed, stream = new Map());
    let slot = stream?.get(offset);
    if (!slot && writing) {
      slot = {encoded: new Map(), decoded: new Map()};
      stream.set(offset, slot);
    }
    if (!writing) return slot?.decoded.get(word);
    if (slot.encoded.has(word)) return slot.encoded.get(word);
    let token;
    do {
      crypto.getRandomValues(random);
      token = random[0];
    } while (token === 0 || token === 0xffffffff || slot.decoded.has(token));
    slot.encoded.set(word, token);
    slot.decoded.set(token, word);
    return token;
  };
}
