// SPDX-License-Identifier: MIT
// GSM 11.11 T=0 SIM on the test PLMN 001-01. The browser and board never
// need a host subscription, phone number or credentials.
import type {HandsetSim} from './devices';
import profile from './sim-profile.json' with {type: 'json'};

interface SimFile {
  id: number;
  parent: number;
  bytes?: Uint8Array;
  recordLength: number;
}

function semiOctets(digits: string) {
  return Array.from({length: Math.ceil(digits.length / 2)}, (_, i) =>
    parseInt((digits[2 * i + 1] ?? 'f') + digits[2 * i], 16));
}

export function createSimCard(): HandsetSim {
  const mf = 0x3f00, gsm = 0x7f20, telecom = 0x7f10;
  const filler = (size: number) => new Uint8Array(size).fill(0xff);
  const files = new Map<number, SimFile>();
  function add(parent: number, id: number, bytes: ArrayLike<number>, recordLength = 0) {
    files.set(id, {id, parent, bytes: Uint8Array.from(bytes), recordLength});
  }
  const root = {id: mf, parent: mf, recordLength: 0};
  for (const id of [mf, gsm, telecom]) files.set(id, {...root, id});
  const {imsi, mncLength, operatorName} = profile;
  const mnc = imsi.slice(3, 3 + mncLength);
  const plmn = semiOctets(imsi.slice(0, 3) + (mnc[2] ?? 'f') + mnc.slice(0, 2));
  const identity = semiOctets((imsi.length % 2 ? '9' : '1') + imsi);
  add(mf, 0x2fe2, semiOctets(profile.iccid));
  add(gsm, 0x6f07, [identity.length, ...identity]);
  add(gsm, 0x6fad, [0,0,0,mncLength]);
  add(gsm, 0x6f20, [...filler(8), 7]); // Kc, no key available
  add(gsm, 0x6f38, [0,0,0,0,3,0,0,0,0]); // Service 17, service provider name
  const spn = filler(17);
  spn[0] = 0;
  // EF_SPN allows 16 bytes for the alpha identifier. TS 51.011 Annex B
  // form 82 mixes GSM letters with offsets into a 128-character UCS-2 window.
  const base = Math.min(...Array.from(operatorName, ch => ch.charCodeAt(0)).filter(code => code >= 128));
  spn.set([0x82, operatorName.length, base >>> 8, base & 255], 1);
  spn.set(Array.from(operatorName, ch => {
    const code = ch.charCodeAt(0);
    return code < 128 ? code : 0x80 + code - base;
  }), 5);
  add(gsm, 0x6f46, spn);
  add(gsm, 0x6f7e, [0xff,0xff,0xff,0xff,...plmn,0xff,0xfe,0,1]); // LOCI, not updated
  add(gsm, 0x6f74, [0,0,0,0,1,0,0,0,0,0,0,0,0,0,0,0]); // BCCH information
  add(gsm, 0x6f78, [0,1]); // Access control class
  add(gsm, 0x6f7b, filler(12)); // No forbidden PLMNs
  add(gsm, 0x6f30, [...plmn,...filler(21)]);
  add(gsm, 0x6f31, [10]); // Home network search interval in six-minute units
  add(gsm, 0x6fae, [2]); // GSM phase 2
  add(gsm, 0x6f52, [...filler(8), 7]); // GPRS cipher key and sequence number
  add(gsm, 0x6f53, [0xff,0xff,0xff,0xff,0xff,0xff,0xff,...plmn,0xff,0xfe,0xff,1]); // GPRS location, not updated
  add(gsm, 0x6f05, [0xff,0xff]); // No preferred language
  let directory: SimFile = root, selected: SimFile = root;
  let pending: number[] | undefined, header: number[] | Uint8Array | undefined;
  function reset() {
    directory = selected = root;
    header = pending = undefined;
    return [0x3b,0x00];
  }
  function description(file: SimFile) {
    const {id, bytes, recordLength} = file;
    if (bytes) return [0,0,bytes.length >> 8,bytes.length & 255,id >> 8,id & 255,4,0,0,0xff,0xff,1,2,recordLength ? 1 : 0,recordLength];
    const children = [...files.values()].filter(f => f.id !== id && f.parent === id);
    return [0,0,0,0,id >> 8,id & 255,id === mf ? 1 : 2,0,0,0,0,0,9,
      0xf1,children.filter(f => !f.bytes).length,children.filter(f => f.bytes).length,2,0,0x83,0x8a,0x83,0x8a];
  }
  function exchange(input: number[] | Uint8Array) {
    if (header) {
      const [,ins,p1,p2,n] = header;
      header = undefined;
      if (input.length !== n) return [0x67,0];
      if (ins === 0xa4) {
        const id = input[0] * 256 + input[1], file = files.get(id);
        if (!file || (file.bytes && file.parent !== directory.id)) return [0x94,4];
        selected = file;
        if (!file.bytes) directory = file;
        pending = description(file);
        return [0x9f,pending.length];
      }
      if (!selected.bytes) return [0x94,0];
      const at = ins === 0xdc ? (p1 - 1) * selected.recordLength : (p1 << 8) | p2;
      if (at < 0 || at + n > selected.bytes.length) return [0x94,2];
      selected.bytes.set(input, at);
      return [0x90,0];
    }
    if (input.length !== 5) return [0x67,0];
    const [cla,ins,p1,p2,n] = input;
    if (cla !== 0xa0) return [0x6e,0];
    const length = n || 256;
    if (ins === 0xa4 || ins === 0xd6 || ins === 0xdc) {
      if ((ins === 0xa4 && n !== 2) || !n) return [0x67,0];
      header = input;
      return [ins];
    }
    let data;
    if (ins === 0xc0) {
      if (!pending) return [0x94,0];
      data = pending;
    } else if (ins === 0xf2) {
      data = description(directory);
    } else if (ins === 0xb0 || ins === 0xb2) {
      if (!selected.bytes) return [0x94,0];
      const at = ins === 0xb2 ? (p1 - 1) * selected.recordLength : (p1 << 8) | p2;
      if ((ins === 0xb2) !== !!selected.recordLength) return [0x94,8];
      if (at < 0 || at + length > selected.bytes.length) return [0x94,2];
      data = selected.bytes.subarray(at, at + length);
    } else return [0x6d,0];
    if (length > data.length) return [0x6c,data.length];
    if (ins === 0xc0) pending = undefined;
    return [ins,...data.slice(0,length),0x90,0];
  }
  reset();
  return {profile, operatorName, reset, exchange};
}
