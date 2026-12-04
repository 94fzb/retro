// SPDX-License-Identifier: Apache-2.0
import {runNorSystem} from './nor-system';
import {sha256Digest} from '../sha256';

const displays = new Set([
  'ea24f9cfd7d0b21ec6098e1736137d1d95e65c2f474ad5961cf346119d56e42c',
  'a2922648f316dd1b31d80b1eb38c563eebc6d18b41a199ca7aa8e091761523be',
]);
const board = {
  name: 'MT6225 显示实验板', ramBytes: 1 << 20, panelId: 0x9325,
  async verifyProgram(bytes:Uint8Array<ArrayBuffer>) {
    const digest = new Uint8Array(await sha256Digest(bytes));
    if (!displays.has(Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('')))
      throw Error('请选择随示例提供的 MT6225 显示实验镜像');
    return bytes;
  },
};

export function runExampleSystem(options: Parameters<typeof runNorSystem>[1]) {
  return runNorSystem(board,{...options,powerOnHoldMs:0});
}
