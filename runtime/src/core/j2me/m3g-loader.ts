import type { VM } from './vm.js';

// JSR-184 1.0, uncompressed sections, static meshes and indexed RGB(A) images.
const types: Record<number, string> = {
  1: 'AnimationController',
  2: 'AnimationTrack',
  3: 'Appearance',
  5: 'Camera',
  6: 'CompositingMode',
  8: 'PolygonMode',
  9: 'Group',
  10: 'Image2D',
  11: 'TriangleStripArray',
  13: 'Material',
  14: 'Mesh',
  17: 'Texture2D',
  19: 'KeyframeSequence',
  20: 'VertexArray',
  21: 'VertexBuffer',
  22: 'World',
};
export const sceneClasses = Object.values(types);
// Resolve external references only within the same JAR. Share section limits
// across the whole graph so compressed data cannot expand without bound.
export async function readScene(vm:VM,path:string,rotation:(v:number[])=>number[]){
  const cache=new Map<string,any[]>();
  let budget=8*1024*1024;
  async function read(name:string,depth:number):Promise<any[]>{
    if(depth>8 || /[:\\]/.test(name) || name.split('/').includes('..'))vm.raise('java/io/IOException',name);
    const prior=cache.get(name);
    if(prior)return prior;
    const bytes=vm.jar.files.get(name);
    if(!bytes) return vm.raise('java/io/IOException',name);
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
    const sections=new Map<number,Uint8Array>(),external=new Map<string,any>();
    for(let p=12;p<bytes.length;){
      const size=view.getUint32(p+1,true),length=view.getUint32(p+5,true);
      if(size<13 || p+size>bytes.length || bytes[p]>1 || (budget-=length+13)<0)throw Error('Invalid M3G section');
      let data=bytes.subarray(p+9,p+size-4);
      if(bytes[p]){
        const stream=new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
        data=new Uint8Array(length);
        let used=0;
        for(;;){
          const {done,value}=await stream.read();
          if(done)break;
          if(used+value.length>length){await stream.cancel();throw Error('M3G section overflow');}
          data.set(value,used);used+=value.length;
        }
        if(used!==length)throw Error('Truncated M3G section');
        sections.set(p,data);
      }
      const d=new DataView(data.buffer,data.byteOffset,data.length);
      for(let j=0;j<data.length;){
        const end=j+5+d.getUint32(j+1,true);
        if(end>data.length)throw Error('Invalid M3G object');
        if(data[j]===255){
          if(data[end-1]!==0 || end-j>1029)throw Error('Invalid M3G reference');
          const uri=new TextDecoder().decode(data.subarray(j+5,end-1));
          const target=uri.startsWith('/')?uri.slice(1):name.slice(0,name.lastIndexOf('/')+1)+uri;
          external.set(uri,(await read(target,depth+1))[0]);
        }
        j=end;
      }
      p+=size;
    }
    const roots=loadScene(vm,bytes,rotation,sections,external);
    cache.set(name,roots);
    return roots;
  }
  return read(path.replace(/^\//,''),0);
}

export function loadScene(vm: VM, bytes: Uint8Array, rotation: (v: number[]) => number[],
  sections=new Map<number,Uint8Array>(),external=new Map<string,any>()) {
  const check = (ok: unknown) => {
    if (!ok) throw Error('Invalid or unsupported M3G scene');
  };
  check(
    bytes.length <= 4 * 1024 * 1024 &&
      [171, 74, 83, 82, 49, 56, 52, 187, 13, 10, 26, 10].every((v, i) => bytes[i] === v)
  );
  let d = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const fileView=d,file=bytes;
  let p = 12,
    end = bytes.length;
  const take = (n: number) => {
    check(n <= end - p);
    p += n;
    return p - n;
  };
  const byte = () => d.getUint8(take(1)),
    short = () => d.getUint16(take(2), true),
    word = () => d.getUint32(take(4), true);
  const float = () => {
    const v = d.getFloat32(take(4), true);
    check(Number.isFinite(v));
    return v;
  };
  const list = <T>(n: number, read: () => T) => {
    check(n <= 65535 && n <= end - p);
    return Array.from({ length: n }, read);
  };
  const objects: any[] = [null, null],
    roots = new Set<any>();
  const ref = (kind: number, optional = false) => {
    const i = word();
    if (!i && optional) return null;
    const obj = objects[i];
    check(obj && (kind===0 ? [9,14,5].includes(obj.kind) : obj.kind === kind));
    roots.delete(obj);
    return obj;
  };
  const block = () => {
    const n = word();
    return bytes.subarray(take(n), p);
  };
  let header = false;
  while (p < bytes.length) {
    const start = p;
    const compressed=byte();
    const size = word(),
      length = word();
    check(size>=13 && size <= bytes.length-start && (compressed===0 ? size===length+13 : compressed===1 && sections.has(start)));
    let limit = start+size-4;
    let a = 1,
      b = 0;
    for (let i = start; i < limit; i++) {
      a = (a + bytes[i]) % 65521;
      b = (b + a) % 65521;
    }
    check(d.getUint32(limit, true) === b * 65536 + a);
    if(compressed){
      bytes=sections.get(start)!;
      d=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
      p=0;limit=bytes.length;
    }
    while (p < limit) {
      end = limit;
      const kind = byte(),
        n = word();
      check(n <= limit - p);
      end = p + n;
      if (!header) {
        check(kind === 0 && byte() === 1 && byte() === 0 && byte() <= 1 && word() === file.length);
        header = true;
        p = end;
        continue;
      }
      if(kind===255){
        const obj=external.get(new TextDecoder().decode(bytes.subarray(p,end-1)));
        check(obj && objects.length<4096);objects.push(obj);p=end;continue;
      }
      check(types[kind] && objects.length < 4096);
      vm.allocate(n + 64);
      const s = vm.object('javax/microedition/m3g/' + types[kind]);
      s.kind = kind;
      s.userID = word() | 0;
      s.tracks=list(word(),()=>ref(2));
      check(!word());
      if (kind === 9 || kind === 14 || kind === 22 || kind === 5 || kind === 17) {
        s.pos = [0, 0, 0];
        s.m = rotation([0, 0, 0, 0]);
        if (byte()) {
          s.pos = list(3, float);
          const scale = list(3, float);
          s.m = rotation(list(4, float)).map((x, i) => x * (scale[i % 4] ?? 1));
        }
        check(!byte());
        if (kind !== 17) {
          s.enabled = byte();
          byte();
          s.opacity = byte() / 255;
          word();
          check(!byte());
        }
      }
      switch (kind) {
        case 2:
          s.sequence=ref(19);s.controller=ref(1,true);s.property=word();
          break;
        case 19:{
          s.interpolation=byte();s.repeat=byte();check(byte()===0);
          s.duration=word();s.first=word();s.last=word();
          const components=word();
          check(components>0 && components<=4);
          s.frames=list(word(),()=>({time:word(),values:list(components,float)}));
          check(s.first<=s.last && s.last<s.frames.length);
          break;
        }
        case 1:
          s.speed=float();s.weight=float();s.start=word()|0;s.end=word()|0;
          s.sequenceTime=float();s.worldTime=word()|0;
          break;
        case 13:
          p = end;
          break;
        case 5:
          check(byte() === 50);
          s.projection = list(4, float);
          break;
        case 6:
          s.DepthTest=!!byte();s.DepthWrite=!!byte();s.ColorWrite=!!byte();s.AlphaWrite=!!byte();
          s.blend = byte();
          s.threshold = byte() / 255;
          take(8);
          break;
        case 8:
          s.cull = byte();
          s.shading=byte();s.winding=byte();take(3);
          break;
        case 10: {
          const channels = byte() - 96;
          check((channels === 3 || channels === 4) && !byte());
          const w = word(),
            h = word(),
            palette = block(),
            pixels = block();
          check(
            w &&
              h &&
              w <= 1024 &&
              h <= 1024 &&
              (palette.length
                ? pixels.length === w * h &&
                  palette.length % channels === 0 &&
                  palette.length <= 256 * channels &&
                  pixels.every((x) => x * channels < palette.length)
                : pixels.length === w * h * channels)
          );
          Object.assign(s, { w, h, channels, palette, pixels });
          break;
        }
        case 17:
          s.image = ref(10);
          take(3);
          s.blend = byte();
          s.wrap = [byte(), byte()];
          take(2);
          break;
        case 3:
          s.layer = byte();
          s.CompositingMode = ref(6, true);
          check(!word());
          s.PolygonMode = ref(8, true);
          s.Material = ref(13, true);
          s.textures = list(word(), () => ref(17, true));
          break;
        case 20: {
          const size = byte();
          s.n = byte();
          check((size === 1 || size === 2) && s.n >= 2 && s.n <= 4 && !byte());
          s.count = short();
          const length = s.n * s.count;
          s.buf = size === 1 ? new Int8Array(length) : new Int16Array(length);
          for (let j = 0; j < length; j++) s.buf[j] = size === 1 ? byte() : short();
          break;
        }
        case 21: {
          const [r, g, b, a] = list(4, byte);
          s.color = (a << 24) | (r << 16) | (g << 8) | b;
          s.v = ref(20);
          check(s.v.n === 3);
          s.bias = list(3, float);
          s.scale = float();
          ref(20, true);
          s.colors = ref(20, true);
          s.uv = list(word(), () => ({ v: ref(20), bias: list(3, float), scale: float() }));
          break;
        }
        case 11: {
          const encoding = byte();
          check(encoding === 129 || encoding === 130);
          s.indices = list(word(), encoding === 129 ? byte : short);
          s.first = 0;
          s.lengths = list(word(), word);
          check(
            s.lengths.every((v: number) => v >= 3) &&
              s.lengths.reduce((a: number, b: number) => a + b, 0) === s.indices.length
          );
          break;
        }
        case 14:
          s.vb = ref(21);
          s.apps = [];
          s.strips = list(word(), () => {
            const strip = ref(11);
            s.apps.push(ref(3, true));
            return strip;
          });
          break;
        case 9:
        case 22:
          s.children = list(word(), () => ref(0));
          for(const child of s.children){check(!child.parent);child.parent=s;}
          if(kind===9)break;
          s.camera = ref(5, true);
          check(!word());
          break;
      }
      check(p === end);
      objects.push(s);
      roots.add(s);
    }
    bytes=file;d=fileView;p=start+size;
    end = bytes.length;
  }
  check(header && roots.size);
  return [...roots];
}
