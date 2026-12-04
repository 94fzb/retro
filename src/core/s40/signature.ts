// SPDX-License-Identifier: MIT
// BB5 MCUSW v2 signs a header containing the SHA-1 of the executable body.
// Both checks use the exact historical algorithms in the distributed files.
export async function verifyMcuSignature(bytes: Uint8Array<ArrayBuffer>, signer: JsonWebKey) {
  if (!signer || !globalThis.crypto?.subtle) return 'unavailable';
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 56 || view.getUint32(0, true) !== 0x809795a3 || view.getUint32(4, true) !== 2)
    return 'format';
  const signedLength = view.getUint32(24, true);
  const body = view.getUint32(28, true);
  const end = view.getUint32(32, true) + 1;
  const algorithm = 'RSASSA-PKCS1-v1_5';
  const key = await crypto.subtle.importKey('jwk', signer, { name: algorithm, hash: 'SHA-1' }, false, ['verify']);
  const signatureOffset = body - Math.ceil((key.algorithm as RsaKeyAlgorithm).modulusLength / 8);
  if (signedLength < 56 || signedLength > signatureOffset || body >= end || end !== bytes.length)
    return 'format';
  if (!await crypto.subtle.verify(algorithm, key, bytes.subarray(signatureOffset, body), bytes.subarray(0, signedLength)))
    return 'signature';
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-1', bytes.subarray(body, end)));
  return digest.every((byte, i) => byte === bytes[36 + i]) ? 'verified' : 'digest';
}

// The PA v0 manifest has a separate SHA-1 for each module's load header
// with Thumb code, and for its initialized data. These checks describe
// the supplied image. The PA signature covers the populated manifest.
export async function readPaModules(bytes: Uint8Array<ArrayBuffer>) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 0x2a0 || view.getUint32(0, true) !== 0x83b2662f || view.getUint32(4, true) !== 0)
    throw new Error('未识别的 PA 模块格式');
  const modules = [];
  let previousEnd = 0x2a0;
  for (let record = 0x40; record + 44 <= 0x1a0; record += 44) {
    const start = view.getUint32(record, true);
    if (!start) break;
    if (start < previousEnd || start + 16 > bytes.length) throw new Error('PA 模块头越界');
    const entry = start + 16;
    const data = entry + view.getUint32(start + 4, true);
    const end = data + view.getUint32(start + 8, true);
    if (entry === data || end > bytes.length) throw new Error('PA 模块正文越界');
    for (const [from, to, expected] of [[start, data, record + 4], [data, end, record + 24]] as const) {
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-1', bytes.subarray(from, to)));
      if (!hash.every((b, i) => b === bytes[expected + i])) throw new Error('PA 模块内容与清单摘要不符');
    }
    modules.push({ id: view.getUint32(start, true), code: bytes.subarray(entry, data),
      initializedData: bytes.subarray(data, end), workspaceBytes: view.getUint32(start + 12, true) });
    previousEnd = end;
  }
  if (!modules.length) throw new Error('PA 模块目录为空');
  return modules;
}

export async function readSignedPaModules(source: Uint8Array<ArrayBuffer>, signer: JsonWebKey) {
  // Keep the signed manifest, hash inputs and executable views on the same
  // private copy while Web Crypto yields to the caller.
  const bytes = new Uint8Array(source);
  const modules = await readPaModules(bytes);
  if (modules.length !== bytes[23]) throw new Error('PA 模块数量与签名头不符');
  const algorithm = 'RSASSA-PKCS1-v1_5';
  const key = await crypto.subtle.importKey('jwk', signer, { name: algorithm, hash: 'SHA-1' }, false, ['verify']);
  const manifest = bytes.subarray(0, 0x40 + 44 * modules.length);
  if (!await crypto.subtle.verify(algorithm, key, bytes.subarray(0x1a0, 0x220), manifest))
    throw new Error('PA 模块目录的 RSA 签名校验失败');
  return modules;
}
