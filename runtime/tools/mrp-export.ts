// SPDX-License-Identifier: MIT
import {createHash} from 'node:crypto';

const noteHash = '49608bc6f0c6c85005142543e961f7621a1da0d331b3298b57cfc52a22f4caaa';
export const manifests = new Map([
  ['mrp-failures-20261220.md', 49],
  ['mrp-failures-v2.md', 126]
]);

export type Sample = {id: string; sha256: string; size?: number};
export function parseManifest(text: string, version: string): Sample[] {
  const lines = text.split(/\r?\n/).filter(line => line.startsWith('- id:'));
  if (lines.length !== manifests.get(version)) throw Error('清单不完整');
  const ids = new Set<string>();
  return lines.map(line => {
    const match = /^- id: ([\w-]+)\s+分类: .+?\s+包: \S+(?:\s+大小: (None|\d+))?\s+sha256: (None|[a-f0-9]{64})\s*$/.exec(line);
    if (!match) throw Error('清单格式错误');
    const [, id, length, hash] = match;
    if (ids.has(id)) throw Error('清单 ID 重复 ' + id);
    ids.add(id);
    // Both exports omit the size and digest for this pinned public fixture.
    if (id === 'note' && hash === 'None' && (!length || length === 'None'))
      return {id, sha256: noteHash, size: 150156};
    if (hash === 'None' || length === 'None' || (!length && version === 'mrp-failures-20261220.md'))
      throw Error('样本缺少校验信息 ' + id);
    return {id, sha256: hash, size: length ? Number(length) : undefined};
  });
}

export function verifySample(row: Sample, bytes: Uint8Array) {
  if ((row.size !== undefined && row.size !== bytes.length) ||
      createHash('sha256').update(bytes).digest('hex') !== row.sha256)
    throw Error('样本不匹配 ' + row.id);
}

export function selectSamples(rows: Sample[], selectors: string[]) {
  const unique = new Map<string, Sample>();
  for (const selector of selectors) {
    const exact = rows.find(row => row.id === selector);
    const matches = exact ? [exact] : rows.filter(row => /^[a-f0-9]{8,64}$/.test(selector) && row.sha256.startsWith(selector));
    if (new Set(matches.map(row => row.sha256)).size !== 1) throw Error('找不到唯一样本 ' + selector);
    unique.set(matches[0].sha256, matches[0]);
  }
  if (!selectors.length) for (const row of rows) if (!unique.has(row.sha256)) unique.set(row.sha256, row);
  return [...unique.values()];
}

export function parseSteps(input: string) {
  let total = 0;
  const steps = input.split(',');
  if (steps.length > 256) throw Error('回放步骤过多');
  return steps.map(step => {
    const match = /^(?:(\d{1,2}):)?(\d{1,6})$/.exec(step);
    if (!match) throw Error('回放步骤无效 ' + step);
    const key = match[1] === undefined ? undefined : Number(match[1]);
    const delay = Number(match[2]);
    total += delay;
    if ((key !== undefined && key > 26) || total > 180000) throw Error('回放步骤超出范围 ' + step);
    return {key, delay};
  });
}
