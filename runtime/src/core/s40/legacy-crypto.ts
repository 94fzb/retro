// Loaded on demand for browser contexts without SubtleCrypto.
import forge from 'node-forge/lib/forge.js';
import 'node-forge/lib/rsa.js';
import 'node-forge/lib/aes.js';
import 'node-forge/lib/sha1.js';
import 'node-forge/lib/sha256.js';
import 'node-forge/lib/hmac.js';

const binary = (data: Uint8Array<ArrayBuffer>) => forge.util.createBuffer(data).getBytes();
const bytes = (value: string) => Uint8Array.from(value, c => c.charCodeAt(0));

function sha1Binary(data: Uint8Array<ArrayBuffer>) {
  const hash = forge.md.sha1.create();
  for (let i = 0; i < data.length; i += 32768) hash.update(binary(data.subarray(i, i + 32768)));
  return hash.digest().getBytes();
}
export function sha1(data: Uint8Array<ArrayBuffer>) {
  return bytes(sha1Binary(data));
}

export function verifySha1(signer: JsonWebKey, signature: Uint8Array<ArrayBuffer>, data: Uint8Array<ArrayBuffer>) {
  if (signer.kty !== 'RSA' || !signer.n || !signer.e) throw new Error('无效的固件签名公钥');
  const integer = (encoded: string) => new forge.jsbn.BigInteger(
    forge.util.bytesToHex(atob(encoded.replace(/-/g, '+').replace(/_/g, '/'))), 16);
  const key = forge.pki.rsa.setPublicKey(integer(signer.n), integer(signer.e));
  // Compare the complete RFC 8017 SHA-1 DigestInfo after Forge checks RSA and type-1 padding.
  const digestInfo = forge.util.hexToBytes('3021300906052b0e03021a05000414') + sha1Binary(data);
  try { return key.verify(digestInfo, binary(signature), 'NONE'); }
  catch { return false; }
}

export function derive(root: Uint8Array<ArrayBuffer>, label: Uint8Array<ArrayBuffer>) {
  const mac = forge.hmac.create();
  mac.start('sha256', binary(root));
  mac.update(binary(label));
  return bytes(mac.digest().getBytes()).subarray(0, 16);
}

export function encryptBlocks(key: Uint8Array<ArrayBuffer>, iv: Uint8Array<ArrayBuffer>, data: Uint8Array<ArrayBuffer>) {
  const cipher = forge.cipher.createCipher('AES-CBC', binary(key));
  cipher.start({iv: binary(iv)});
  cipher.update(forge.util.createBuffer(data));
  if (!cipher.finish()) throw new Error('虚拟芯片 AES 运算失败');
  return bytes(cipher.output.getBytes(data.length));
}
