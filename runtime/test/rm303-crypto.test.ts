import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync, sign, createHash, createHmac, createCipheriv} from 'node:crypto';
import {derive, encryptBlocks, sha1, verifySha1} from '../src/core/s40/legacy-crypto';

test('HTTP handset primitives match native digests, derived keys and unpadded AES blocks', () => {
  const input = new Uint8Array(96).map((_,i)=>i).subarray(8,72);
  const key = input.slice(0,16), iv = input.slice(16,32);
  const cipher = createCipheriv('aes-128-cbc',key,iv).setAutoPadding(false);
  assert.deepEqual(Buffer.from(encryptBlocks(key,iv,input)),Buffer.concat([cipher.update(input),cipher.final()]));
  assert.deepEqual(Buffer.from(sha1(input)),createHash('sha1').update(input).digest());
  assert.deepEqual(Buffer.from(derive(key,input)),createHmac('sha256',key).update(input).digest().subarray(0,16));
});

test('HTTP handset verifies genuine RSA/SHA-1 signatures and rejects modified contents', () => {
  const {privateKey,publicKey} = generateKeyPairSync('rsa',{modulusLength:1024});
  const signer = publicKey.export({format:'jwk'}), data = Uint8Array.of(7,8,9);
  const signature = new Uint8Array(sign('sha1',data,privateKey));
  assert.equal(verifySha1(signer,signature,data),true);
  data[1]^=1;
  assert.equal(verifySha1(signer,signature,data),false);
  assert.equal(verifySha1(signer,signature.slice(1),data),false);
});
