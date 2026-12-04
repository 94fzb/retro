// SPDX-License-Identifier: MIT
import {sha256Digest} from '../sha256';
// ROMINFO v05 for the V1403 build places its writable flash disk in the
// final 2 MiB. The archived binary also contains the old contents of that disk.
export const h888ProgramLength = 0xe00000;
export const h888FlashLength = 0x1000000;
const build = 'TBG125631_6511_PCB01_GPRS_MT6225_S00.125631_6511_V1403.BIN';
export async function verifyH888Program(bytes: Uint8Array<ArrayBuffer>) {
  if (bytes.byteLength !== h888ProgramLength && bytes.byteLength !== h888FlashLength) {
    throw new Error('天语 H888 V1403 需要 14 MiB 程序镜像或 16 MiB 整片镜像');
  }
  const program = bytes.subarray(0, h888ProgramLength);
  const rom = new DataView(program.buffer, program.byteOffset, program.byteLength);
  const info = new TextDecoder().decode(program.subarray(0x3c4, 0x3d4 + build.length));
  if (info !== 'MTK_ROMINFO_v05\0' + build || rom.getUint32(0x4a0, true) !== h888ProgramLength ||
      rom.getUint32(0x4a4, true) !== h888FlashLength - h888ProgramLength) {
    throw new Error('镜像中的机型、构建号或闪存布局与天语 H888 V1403 不符');
  }
  const digest = new Uint8Array(await sha256Digest(program));
  if (Array.from(digest, b => b.toString(16).padStart(2, '0')).join('') !==
      'fd6a22533f4adff60613a1c85f88fe14ce5ffdb32fe6f81ba9852733bbcb92f4') {
    throw new Error('天语 H888 V1403 程序区校验失败');
  }
  return program;
}
