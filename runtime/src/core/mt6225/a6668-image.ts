// SPDX-License-Identifier: MIT
import {sha256Digest} from '../sha256';
// XUFU ROMINFO v04 describes a 14 MiB program followed by a 2 MiB flash disk.
export async function verifyA6668Program(bytes: Uint8Array<ArrayBuffer>) {
  const length = 0xe00000;
  if (bytes.byteLength !== length && bytes.byteLength !== 0x1000000) {
    throw new Error('CECT A6668 需要 14 MiB 程序镜像或 16 MiB 整片镜像');
  }
  const program = bytes.subarray(0, length);
  const view = new DataView(program.buffer, program.byteOffset, length);
  const info = 'MTK_ROMINFO_v04\0XUFU_PCB01_GPRS_MT6225_S00.MT6225_06B_0720.BIN\0';
  if (new TextDecoder().decode(program.subarray(0x318, 0x318 + info.length)) !== info ||
      view.getUint32(0x3f4, true) !== length || view.getUint32(0x3f8, true) !== 0x200000) {
    throw new Error('镜像与 CECT A6668 06B 0720 不符');
  }
  const digest = new Uint8Array(await sha256Digest(program));
  if (Array.from(digest, b => b.toString(16).padStart(2, '0')).join('') !==
      '77308195dd35373eec41336f8d2c5aac56374ac26de5adb281fa717a410f42fa') {
    throw new Error('CECT A6668 程序区校验失败');
  }
  return program;
}
