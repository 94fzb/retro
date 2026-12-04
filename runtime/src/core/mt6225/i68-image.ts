// SPDX-License-Identifier: MIT
import {sha256Digest} from '../sha256';
// TOP25 ROMINFO v04 splits the 32 MiB NOR into program and writable storage.
const programLength = 0x1c00000;
const diskLength = 0x400000;
const build = 'MTK_ROMINFO_v04\0TOP25_06B_PCB01_GPRS_MT6225_S00.MAUI_06B_W07_28_MP_V8.BIN\0';

export async function verifyI68Program(bytes: Uint8Array<ArrayBuffer>) {
  if (bytes.length !== programLength && bytes.length !== programLength + diskLength) {
    throw new Error('SciPhone i68 需要 28 MiB 程序镜像或 32 MiB 整片镜像');
  }
  const program = bytes.subarray(0, programLength);
  const view = new DataView(program.buffer, program.byteOffset, program.length);
  if (new TextDecoder().decode(program.subarray(0x318, 0x318 + build.length)) !== build ||
      view.getUint32(0x3f4, true) !== programLength || view.getUint32(0x3f8, true) !== diskLength) {
    throw new Error('镜像与 SciPhone i68 TOP25 MP V8 不符');
  }
  const digest = new Uint8Array(await sha256Digest(program));
  if (Array.from(digest, b => b.toString(16).padStart(2, '0')).join('') !==
      'bf8fc5b164746e1d6b4632984c6165bc91769beff43842d6801bbcf842de8ffc') {
    throw new Error('SciPhone i68 程序区校验失败');
  }
  return program;
}
