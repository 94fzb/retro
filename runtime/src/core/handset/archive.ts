import {crc32} from './crc32.js';
const LIMIT = 64 * 1024 * 1024;
export async function readArchive(input: ArrayBuffer | Uint8Array, limits:{packed:number;part:number;count:number;total?:number} = {packed:16*1024*1024, part:16*1024*1024, count:4096}, jarMetadata = false, manifestOnly: boolean | ((name:string,size:number)=>boolean) = false, details?:Map<string,{packed:number;crc:number}>) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length > limits.packed) throw new Error('压缩包超过 '+limits.packed/1024/1024+' MB 上限');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), utf = new TextDecoder();
  // Some MIDlet installers pad the complete ZIP with up to three erased
  // flash bytes. Only accept those after an otherwise exact end record.
  let end = bytes.length - 22;
  for (; end >= Math.max(0, bytes.length - 65557); end--) if (dv.getUint32(end, true) === 0x06054b50) {
    const stop=end+22+dv.getUint16(end+20,true);
    if(stop===bytes.length || (jarMetadata && stop<bytes.length && bytes.length-stop<=3 &&
        dv.getUint32(end+12,true)+dv.getUint32(end+16,true)===end &&
        bytes.subarray(stop).every(b=>b===255)))break;
  }
  if (end < 0 || end < bytes.length - 65557) throw new Error('这不是有效的 JAR / ZIP 文件');
  if (dv.getUint16(end + 4, true) || dv.getUint16(end + 6, true)) throw new Error('不支持分卷 JAR');
  const count = dv.getUint16(end + 10, true);
  let pos = dv.getUint32(end + 16, true), total = 0;
  if (count > limits.count) throw new Error('JAR 文件条目过多');
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(pos, true) !== 0x02014b50) throw new Error('损坏的 ZIP 目录');
    const flags = dv.getUint16(pos + 8, true), method = dv.getUint16(pos + 10, true);
    const crc = dv.getUint32(pos + 16, true), packed = dv.getUint32(pos + 20, true), size = dv.getUint32(pos + 24, true);
    const length = dv.getUint16(pos + 28, true), extra = dv.getUint16(pos + 30, true), comment = dv.getUint16(pos + 32, true);
    const offset = dv.getUint32(pos + 42, true), name = utf.decode(bytes.subarray(pos + 46, pos + 46 + length));
    pos += 46 + length + extra + comment;
    total += size;
    if (flags & 1 || size > limits.part || total > Math.min(limits.total??LIMIT,LIMIT)) throw new Error('JAR 加密或解压后超过限制');
    if (typeof manifestOnly === 'function' ? !manifestOnly(name,size) :
        manifestOnly && name.toUpperCase() !== 'META-INF/MANIFEST.MF') continue;
    const previous = files.get(name);
    if (previous && !(jarMetadata && (name === 'META-INF/' || name === 'META-INF/MANIFEST.MF')))
      throw new Error('JAR 包含重复条目');
    if (dv.getUint32(offset, true) !== 0x04034b50) throw new Error('损坏的 ZIP 条目');
    const start = offset + 30 + dv.getUint16(offset + 26, true) + dv.getUint16(offset + 28, true);
    if (start + packed > end) throw new Error('JAR 条目越界');
    const compressed = bytes.slice(start, start + packed);
    let data:Uint8Array<ArrayBuffer>;
    if (method === 0) data = compressed;
    else if (method === 8) {
      const reader = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
      const chunks = []; let length = 0;
      for (;;) {
        const { value, done } = await reader.read(); if (done) break;
        length += value.length;
        if (length > size) { await reader.cancel(); throw new Error('JAR 解压长度异常'); }
        chunks.push(value);
      }
      data = new Uint8Array(length); let n = 0;
      for (const chunk of chunks) { data.set(chunk, n); n += chunk.length; }
    } else throw new Error(`不支持的 ZIP 压缩方式 ${method}`);
    if (crc32(data) !== crc) throw new Error('JAR 校验失败：'+name);
    if(data.length!==size){
      // A legacy packer counted the missing final byte of the PNG IEND
      // checksum in both ZIP headers. The actual member must pass ZIP CRC.
      const tail=[0,0,0,0,73,69,78,68,174,66,96];
      if(!jarMetadata || data.length+1!==size || !/\.png$/i.test(name) || data.length<44 ||
         ![137,80,78,71,13,10,26,10].every((b,i)=>data[i]===b) ||
         !tail.every((b,i)=>data[data.length-tail.length+i]===b))
        throw new Error('JAR 校验失败：'+name);
      const png=new Uint8Array(size);
      png.set(data);png[size-1]=130;data=png;
    }
    if (previous && (previous.length !== data.length || !data.every((b,i) => previous[i] === b)))
      throw new Error('JAR 包含冲突的重复条目');
    details?.set(name,{packed,crc});
    files.set(name, data);
  }
  return files;
}
