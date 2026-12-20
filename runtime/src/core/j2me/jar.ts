const LIMIT = 64 * 1024 * 1024;
export function crc32(bytes: Uint8Array) {
  let crc = -1;
  for (const b of bytes) { crc ^= b; for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); }
  return (crc ^ -1) >>> 0;
}
export function parseManifest(text: string): Record<string, string> {
  const props = Object.create(null);
  for (const line of text.replace(/\r\n/g, '\n').replace(/\n /g, '').split('\n')) {
    const colon = line.indexOf(':');
    if (colon > 0) props[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
  }
  return props;
}
export async function readArchive(input: ArrayBuffer | Uint8Array, limits = {packed:16*1024*1024, part:16*1024*1024, count:4096}, jarMetadata = false, manifestOnly: boolean | ((name:string,size:number)=>boolean) = false) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length > limits.packed) throw new Error('压缩包超过 '+limits.packed/1024/1024+' MB 上限');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), utf = new TextDecoder();
  let end = bytes.length - 22;
  for (; end >= Math.max(0, bytes.length - 65557); end--) if (dv.getUint32(end, true) === 0x06054b50 && end + 22 + dv.getUint16(end + 20, true) === bytes.length) break;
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
    if (flags & 1 || size > limits.part || total > LIMIT) throw new Error('JAR 加密或解压后超过限制');
    if (typeof manifestOnly === 'function' ? !manifestOnly(name,size) :
        manifestOnly && name.toUpperCase() !== 'META-INF/MANIFEST.MF') continue;
    const previous = files.get(name);
    if (previous && !(jarMetadata && (name === 'META-INF/' || name === 'META-INF/MANIFEST.MF')))
      throw new Error('JAR 包含重复条目');
    if (dv.getUint32(offset, true) !== 0x04034b50) throw new Error('损坏的 ZIP 条目');
    const start = offset + 30 + dv.getUint16(offset + 26, true) + dv.getUint16(offset + 28, true);
    if (start + packed > end) throw new Error('JAR 条目越界');
    const compressed = bytes.slice(start, start + packed);
    let data;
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
    if (data.length !== size || crc32(data) !== crc) throw new Error(`JAR 校验失败：${name}`);
    if (previous && (previous.length !== data.length || !data.every((b,i) => previous[i] === b)))
      throw new Error('JAR 包含冲突的重复条目');
    files.set(name, data);
  }
  return files;
}
const jarLimits={packed:16*1024*1024,part:16*1024*1024,count:10240};
export async function readJar(input: ArrayBuffer | Uint8Array) {
  const files = await readArchive(input,jarLimits,true), utf = new TextDecoder();
  const manifestName = [...files.keys()].find(n => n.toUpperCase() === 'META-INF/MANIFEST.MF');
  const properties = parseManifest(utf.decode((manifestName && files.get(manifestName)) || new Uint8Array()));
  const midlets = Object.entries(properties).filter(([k]) => /^midlet-\d+$/.test(k)).sort(([a], [b]) => Number(a.slice(7)) - Number(b.slice(7))).map(([, v]) => {
    const [name, icon, entry] = v.split(',').map(x => x.trim());
    return { name, icon, entry: entry?.replaceAll('.', '/') };
  }).filter(m => m.entry);
  if (!midlets.length) throw new Error('未找到 MIDlet 入口。请选择老手机 J2ME JAR，而非桌面 Java 或 APK');
  return { files, properties, midlets };
}

// Target display sizes (e.g. Nokia-MIDlet-Target-Display-Size) describe the
// phone, not the coordinate system the application was authored for.
export function declaredJavaScreen(properties:Record<string,string>){
  for(const key of ['semc-screen-size','nokia-midlet-original-display-size','midlet-screen-size']){
    const match=/^(\d{2,3})\s*[,x×]\s*(\d{2,3})$/i.exec(properties[key]?.trim()||'');
    if(!match)continue;
    const width=Number(match[1]),height=Number(match[2]);
    if(width>=96&&height>=96&&width<=640&&height<=640)return {width,height,key};
  }
  return null;
}

export async function readJavaScreen(input:ArrayBuffer|Uint8Array,jad=''){
  const override=declaredJavaScreen(parseManifest(jad));
  if(override)return override;
  const files=await readArchive(input,jarLimits,true,true);
  const bytes=files.values().next().value;
  const properties=parseManifest(new TextDecoder().decode(bytes));
  const declared=declaredJavaScreen(properties);
  if(declared)return declared;
  // Original N-Gage and QD share a 176x208 screen. Ignore generic N-Gage service mentions.
  if(/\bfor\s+(?:nokia\s+)?n-?gage\s+qd\b/i.test(properties['midlet-description']??''))
    return {width:176,height:208,key:'N-Gage QD 机型推断'};

  // Older builds sometimes ship a separate UI for each screen with no
  // manifest hint. Never infer a size from an icon or a lone splash screen.
  let count=0;
  const images=await readArchive(input,jarLimits,true,(name,size)=>
    /^(?:(?:images?|res|gfx)\/)?(?:mm_bg|menu_bg|main_bg|back|background|splash)\.(?:png|jpe?g)$/i.test(name)
    && ++count<=6 && size<=256*1024);
  if(count!==images.size)return null;
  let menu=false,background=false,splash=false,screen;
  for(const [name,data] of images){
    const size=imageSize(data);
    if(!size || (screen && (size.width!==screen.width || size.height!==screen.height)))return null;
    screen=size;
    if(/(?:^|\/)splash\./i.test(name))splash=true;
    else if(/_bg\./i.test(name))menu=true;
    else background=true;
  }
  if(!screen || !(menu || (background && splash)))return null;
  const key=screen.width+'x'+screen.height;
  return ['128x160','176x208','176x220'].includes(key)?{...screen,key:'背景图推断'}:null;
}

function imageSize(bytes:Uint8Array){
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if(bytes.length>=24 && view.getUint32(0)===0x89504e47 && view.getUint32(4)===0x0d0a1a0a &&
     view.getUint32(8)===13 && view.getUint32(12)===0x49484452)
    return {width:view.getUint32(16),height:view.getUint32(20)};
  if(bytes[0]!==255 || bytes[1]!==216)return;
  for(let i=2;i+4<=bytes.length && bytes[i]===255;){
    const marker=bytes[i+1],length=view.getUint16(i+2);
    if(length<2 || i+2+length>bytes.length || marker===218 || marker===217)return;
    if(length>=8 && marker>=192 && marker<=194)
      return {width:view.getUint16(i+7),height:view.getUint16(i+5)};
    i+=2+length;
  }
}
