type Bytes = Uint8Array<ArrayBuffer>;
export type PaRoot = CryptoKey | Bytes;

export async function sha1Digest(data: Bytes): Promise<Bytes> {
  if (crypto.subtle) return new Uint8Array(await crypto.subtle.digest('SHA-1', data));
  return (await import('./legacy-crypto.js')).sha1(data);
}

export async function verifySha1Signature(signer: JsonWebKey, signature: Bytes, data: Bytes) {
  if (!crypto.subtle) return (await import('./legacy-crypto.js')).verifySha1(signer, signature, data);
  const algorithm = 'RSASSA-PKCS1-v1_5';
  const key = await crypto.subtle.importKey('jwk', signer, {name: algorithm, hash:'SHA-1'}, false, ['verify']);
  return crypto.subtle.verify(algorithm, key, signature, data);
}

export async function createPaDevice(): Promise<PaRoot> {
  if (crypto.subtle) return crypto.subtle.generateKey({name:'HMAC', hash:'SHA-256', length:256}, false, ['sign']);
  return crypto.getRandomValues(new Uint8Array(32));
}

export async function derivePaKey(root: PaRoot, label: Bytes): Promise<Bytes> {
  if (root instanceof Uint8Array) return (await import('./legacy-crypto.js')).derive(root, label);
  return new Uint8Array(await crypto.subtle.sign('HMAC', root, label), 0, 16);
}

export async function paCipher(keyBytes: Bytes, ivBytes: Bytes) {
  const iv = ivBytes.slice();
  if (!crypto.subtle) {
    const key = keyBytes.slice();
    const {encryptBlocks} = await import('./legacy-crypto.js');
    return (data: Bytes) => encryptBlocks(key, iv, data);
  }
  const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-CBC', false, ['encrypt']);
  return async (data: Bytes) => new Uint8Array(await crypto.subtle.encrypt({name:'AES-CBC', iv}, key, data), 0, data.length);
}
