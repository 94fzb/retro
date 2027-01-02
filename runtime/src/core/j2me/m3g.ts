import {displayTexture} from './m3g-texture.js';
import { readScene, sceneClasses } from './m3g-loader.js';
export function inverse(m: number[]) {
  const a = Array.from({ length: 4 }, (_, i) => [...m.slice(i * 4, i * 4 + 4), ...I().slice(i * 4, i * 4 + 4)]);
  for (let i = 0; i < 4; i++) {
    let pivot = i;
    for (let j = i + 1; j < 4; j++) if (Math.abs(a[j][i]) > Math.abs(a[pivot][i])) pivot = j;
    [a[i], a[pivot]] = [a[pivot], a[i]];
    const k = a[i][i];
    if (!k) throw Error('Singular M3G transform');
    a[i] = a[i].map((x) => x / k);
    for (let j = 0; j < 4; j++) if (j !== i) a[j] = a[j].map((x, l) => x - a[j][i] * a[i][l]);
  }
  return a.flatMap((row) => row.slice(4));
}
import type { VM, NativeMethod } from './vm.js';
type Matrix = number[];
const I = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const apply = (m: Matrix, p: number[]) =>
  [0, 4, 8, 12].map((i) => m[i] * p[0] + m[i + 1] * p[1] + m[i + 2] * p[2] + m[i + 3] * p[3]);
const mul = (a: Matrix, b: Matrix) =>
  a.map((_, i) => {
    const r = i & 12,
      c = i & 3;
    return a[r] * b[c] + a[r + 1] * b[c + 4] + a[r + 2] * b[c + 8] + a[r + 3] * b[c + 12];
  });
function rotation([deg, x, y, z]: number[]) {
  const len = Math.hypot(x, y, z);
  if (!len) return I();
  x /= len;
  y /= len;
  z /= len;
  const t = (deg * Math.PI) / 180,
    c = Math.cos(t),
    s = Math.sin(t),
    u = 1 - c;
  return [
    x * x * u + c,
    x * y * u - z * s,
    x * z * u + y * s,
    0,
    x * y * u + z * s,
    y * y * u + c,
    y * z * u - x * s,
    0,
    x * z * u - y * s,
    y * z * u + x * s,
    z * z * u + c,
    0,
    0,
    0,
    0,
    1,
  ];
}
function orientation(m: Matrix) {
  const angle = Math.acos(Math.max(-1, Math.min(1, (m[0] + m[5] + m[10] - 1) / 2)));
  let axis = [m[9] - m[6], m[2] - m[8], m[4] - m[1]];
  if (angle < 1e-6) return [0, 0, 0, 1];
  if (Math.PI - angle < 1e-5) {
    const i = [0, 1, 2].sort((a, b) => m[b * 5] - m[a * 5])[0];
    axis = [0, 1, 2].map((j) => m[i * 4 + j] + Number(i === j));
  }
  const len = Math.hypot(...axis) || 1;
  return [(angle * 180) / Math.PI, ...axis.map((n) => n / len)];
}
export function installM3G(vm: VM, draw: (s: any, op: string, args: any[]) => void) {
  const root = 'javax/microedition/m3g/',
    ref = (t: string) => 'L' + root + t + ';';
  const N = (c: string, n: string, d: string, f: NativeMethod, stat = false) => vm.native(root + c, n, d, f, stat);
  const bad = () => vm.raise('java/lang/IllegalArgumentException');
  for (const name of new Set([
    ...sceneClasses,
    'Loader',
    'Object3D',
    'Transform',
    'Graphics3D',
    'Transformable',
    'Node',
    'Group',
    'World',
    'Mesh',
    'Camera',
    'VertexArray',
    'VertexBuffer',
    'IndexBuffer',
    'TriangleStripArray',
    'CompositingMode',
    'PolygonMode',
    'Appearance',
    'Background',
    'Sprite3D',
  ])) {
    const parents: Record<string, string> = {
      Node: 'Transformable',
      Texture2D: 'Transformable',
      Mesh: 'Node',
      Sprite3D:'Node',
      Group: 'Node',
      World: 'Group',
      Camera: 'Node',
      TriangleStripArray: 'IndexBuffer',
    };
    vm.nativeClass(
      root + name,
      name === 'Object3D' || name === 'Transform' || name === 'Graphics3D'
        ? 'java/lang/Object'
        : root + (parents[name] || 'Object3D')
    );
  }
  for (const c of [
    'Transform',
    'World',
    'Group',
    'Camera',
    'Appearance',
    'PolygonMode',
    'Background',
    'CompositingMode',
    'VertexBuffer',
  ])
    N(c, '<init>', '()V', (s) => {
      s.m = I();
      s.pos = [0, 0, 0];
      if (c === 'World' || c === 'Group') s.children = [];
    });
  function copy(out: any, values: number[]) {
    if (vm.nonnull(out).data.length < values.length) bad();
    values.forEach((v, i) => (out.data[i] = Math.fround(v)));
  }
  N('Transform', 'set', '([F)V', (s, [v]) => {
    if (vm.nonnull(v).data.length < 16) bad();
    s.m = v.data.slice(0, 16);
  });
  N('Transform', 'get', '([F)V', (s, [v]) => copy(v, s.m));
  N('Transform', 'set', '(' + ref('Transform') + ')V', (s, [v]) => {
    s.m = vm.nonnull(v).m.slice();
  });
  N('Transform', 'setIdentity', '()V', (s) => {
    s.m = I();
  });
  N('Transform', 'postTranslate', '(FFF)V', (s, a) => {
    const t = I();
    a.forEach((v, i) => (t[i * 4 + 3] = v));
    s.m = mul(s.m, t);
  });
  N('Transform', 'transform', '([F)V', (s, [a]) => {
    const p = vm.nonnull(a).data;
    if (p.length % 4) bad();
    for (let i = 0; i < p.length; i += 4) apply(s.m, p.slice(i, i + 4)).forEach((v, j) => (p[i + j] = v));
  });
  for (const c of ['Transform', 'Transformable'])
    N(c, 'postRotate', '(FFFF)V', (s, a) => {
      s.m = mul(s.m, rotation(a));
    });
  N('Transformable', 'preRotate', '(FFFF)V', (s, a) => {
    s.m = mul(rotation(a), s.m);
  });
  N('Transformable', 'setOrientation', '(FFFF)V', (s, a) => {
    s.m = rotation(a);
  });
  N('Transformable', 'getOrientation', '([F)V', (s, [v]) => copy(v, orientation(s.m)));
  N('Transformable', 'setTranslation', '(FFF)V', (s, a) => {
    s.pos = a.slice();
  });
  N('Transformable', 'getTranslation', '([F)V', (s, [v]) => copy(v, s.pos));
  N('Camera', 'setPerspective', '(FFFF)V', (s, [fov, aspect, near, far]) => {
    if (!(fov > 0 && fov < 180 && aspect > 0 && near > 0 && far > near)) bad();
    s.projection = [fov, aspect, near, far];
  });
  N('World', 'setActiveCamera', '(' + ref('Camera') + ')V', (s, [camera]) => {
    s.camera = camera;
  });
  N('Group', 'addChild', '(' + ref('Node') + ')V', (s, [child]) => {
    if (child?.parent) bad();
    for(let ancestor=s;ancestor;ancestor=ancestor.parent)if(ancestor===child)bad();
    vm.nonnull(child).parent = s;
    s.children.push(child);
  });
  N('VertexArray', '<init>', '(III)V', (s, [count, n, size]) => {
    if (count < 1 || count > 65535 || n < 2 || n > 4 || ![1, 2].includes(size)) bad();
    vm.allocate(count * n * size);
    s.n = n;
    s.buf = size === 1 ? new Int8Array(count * n) : new Int16Array(count * n);
  });
  for (const type of ['B', 'S'])
    N('VertexArray', 'set', '(II[' + type + ')V', (s, [first, count, a]) => {
      if (
        first < 0 ||
        count < 0 ||
        (first + count) * s.n > s.buf.length ||
        vm.nonnull(a).data.length < count * s.n
      )
        bad();
      s.buf.set(a.data.slice(0, count * s.n), first * s.n);
    });
  N('VertexBuffer', 'setPositions', '(' + ref('VertexArray') + 'F[F)V', (s, [v, scale, bias]) => {
    s.v = v;
    s.scale = scale;
    s.bias = bias?.data.slice(0, 3) ?? [0, 0, 0];
  });
  N('VertexBuffer', 'setDefaultColor', '(I)V', (s, [v]) => {
    s.color = v;
  });
  N('VertexBuffer', 'setColors', '(' + ref('VertexArray') + ')V', (s, [v]) => {
    s.colors = v;
  });
  N('TriangleStripArray', '<init>', '(I[I)V', (s, [first, l]) => {
    s.first = first;
    s.lengths = vm.nonnull(l).data.slice();
    if (
      first < 0 ||
      s.lengths.some((n: number) => n < 3) ||
      s.lengths.reduce((a: number, b: number) => a + b, first) > 65536
    )
      bad();
  });
  N(
    'Mesh',
    '<init>',
    '(' + ref('VertexBuffer') + '[' + ref('IndexBuffer') + '[' + ref('Appearance') + ')V',
    (s, [vb, idx, apps]) => {
      s.vb = vm.nonnull(vb);
      s.strips = vm.nonnull(idx).data.slice();
      s.apps = apps?.data.slice() ?? [];
      s.pos = [0, 0, 0];
      s.m = I();
      s.opacity = 1;
    }
  );
  N('Mesh', 'getAppearance', '(I)' + ref('Appearance'), (s, [i]) => s.apps[i] ?? null);
  N('Mesh', 'getSubmeshCount', '()I', (s) => s.strips.length);
  N('Node', 'setAlphaFactor', '(F)V', (s, [v]) => {
    s.opacity = v;
  });
  for (const name of ['PolygonMode', 'CompositingMode'])
    N('Appearance', 'set' + name, '(' + ref(name) + ')V', (s, [v]) => {
      s[name] = v;
    });
  for (const [name, field, first, last, initial] of [
    ['Culling','cull',160,162,160], ['Shading','shading',164,165,165], ['Winding','winding',168,169,168]
  ] as const) {
    N('PolygonMode','set'+name,'(I)V',(s,[v])=>{
      if(v<first || v>last)bad();
      s[field]=v;
    });
    N('PolygonMode','get'+name,'()I',s=>s[field]??initial);
  }
  for(const flag of ['DepthWrite','DepthTest','AlphaWrite','ColorWrite']){
    N('CompositingMode','set'+flag+'Enable','(Z)V',(s,[enabled])=>{s[flag]=!!enabled;});
    N('CompositingMode','is'+flag+'Enabled','()Z',s=>+(s[flag]!==false));
  }
  N('Transform','postScale','(FFF)V',(s,scale)=>{
    s.m=s.m.map((v:number,i:number)=>v*(scale[i%4]??1));
  });
  N('Transform','postMultiply','('+ref('Transform')+')V',(s,[t])=>{s.m=mul(s.m,vm.nonnull(t).m);});
  N('Transform','transpose','()V',s=>{s.m=s.m.map((_:number,i:number)=>s.m[(i%4)*4+(i>>2)]);});
  N('Transformable','setScale','(FFF)V',(s,scale)=>{s.scale=scale.slice();});
  N('Group','removeChild','('+ref('Node')+')V',(s,[child])=>{
    const i=s.children.indexOf(child);
    if(i>=0){s.children.splice(i,1);child.parent=null;}
  });
  N('VertexBuffer','setTexCoords','(I'+ref('VertexArray')+'F[F)V',(s,[i,v,scale,bias])=>{
    if(i<0||i>=8)vm.raise('java/lang/IndexOutOfBoundsException');
    if(v && (v.n>3 || (bias && bias.data.length<v.n)))bad();
    (s.uv??=[])[i]=v?{v,scale,bias:bias?.data.slice(0,v.n)??[0,0,0]}:null;
  });
  const vertexData=(data:any,out:any)=>{
    if(!data?.v)return null;
    if(out)copy(out,[data.scale,...data.bias.slice(0,data.v.n)]);
    return data.v;
  };
  N('VertexBuffer','getPositions','([F)'+ref('VertexArray'),(s,[out])=>vertexData(s,out));
  N('VertexBuffer','getTexCoords','(I[F)'+ref('VertexArray'),(s,[i,out])=>vertexData(s.uv?.[i],out));
  N('Mesh','<init>','('+ref('VertexBuffer')+ref('IndexBuffer')+ref('Appearance')+')V',(s,[vb,idx,app])=>{
    Object.assign(s,{vb:vm.nonnull(vb),strips:[vm.nonnull(idx)],apps:[app],m:I(),pos:[0,0,0],opacity:1});
  });
  N('Mesh','setAppearance','(I'+ref('Appearance')+')V',(s,[i,a])=>{
    if(i<0||i>=s.strips.length)vm.raise('java/lang/IndexOutOfBoundsException');
    s.apps[i]=a;
  });
  N('Appearance','setTexture','(I'+ref('Texture2D')+')V',(s,[i,t])=>{
    if(i<0||i>=8)vm.raise('java/lang/IndexOutOfBoundsException');
    (s.textures??=[])[i]=t;
  });
  N('Image2D','<init>','(ILjava/lang/Object;)V',(s,[format,image])=>{
    if(!vm.nonnull(image).surface||![99,100].includes(format))bad();
    const {width:w,height:h}=image,channels=format-96;
    vm.allocate(w*h*channels);
    const rgba=image.surface.getContext('2d').getImageData(0,0,w,h).data;
    const pixels=new Uint8Array(w*h*channels);
    for(let i=0;i<pixels.length;i++)pixels[i]=rgba[Math.floor(i/channels)*4+i%channels];
    Object.assign(s,{w,h,channels,pixels,palette:[]});
  });
  N('Texture2D','<init>','('+ref('Image2D')+')V',(s,[image])=>{
    Object.assign(s,{image:vm.nonnull(image),wrap:[241,241],m:I(),pos:[0,0,0]});
  });
  N('CompositingMode', 'setBlending', '(I)V', (s, [v]) => {
    s.blend = v;
  });
  N('CompositingMode', 'setAlphaThreshold', '(F)V', (s, [v]) => {
    s.threshold = v;
  });
  const G = 'Graphics3D';
  let graphics: any;
  N(G, 'getInstance', '()' + ref(G), () => (graphics ??= vm.object(root + G)), true);
  N(G, 'bindTarget', '(Ljava/lang/Object;ZI)V', (s, [g]) => {
    s.target = vm.nonnull(g);
  });
  N(G, 'releaseTarget', '()V', (s) => {
    s.depth = undefined;
    s.target = null;
  });
  N(
    'Loader',
    'load',
    '(Ljava/lang/String;)[L' + root + 'Object3D;',
    async (_, [name]) => {
      const path = typeof name === 'string' ? name : vm.nonnull(name).value;
      const data = vm.jar.files.get(path.replace(/^\//, ''));
      if (!data) return vm.raise('java/io/IOException', path);
      const nodes = await readScene(vm,path,rotation);
      const result = vm.array(ref('Object3D'), nodes.length);
      result.data = nodes;
      return result;
    },
    true
  );
  // Walk owned nodes, not parent links. Geometry and textures are shared
  // resources in a duplicated hierarchy, while child transforms are private.
  const walk=(root:any,visit:(node:any)=>void)=>{
    const pending=[root],seen=new Set();
    while(pending.length){
      const node=pending.pop();
      if(seen.has(node))continue;
      if(seen.size>=4096)bad();
      seen.add(node);visit(node);
      if(node.children)pending.push(...node.children);
    }
  };
  N('Object3D','find','(I)'+ref('Object3D'),(s,[id])=>{
    let found=null;
    walk(s,node=>{if(node.userID===id)found??=node;});
    return found;
  });
  N('Object3D','duplicate','()'+ref('Object3D'),s=>{
    const copies=new Map();
    walk(s,node=>{
      const clone={...node,...vm.object(node.className),parent:null};
      for(const key of ['pos','m','apps','textures','children','scale','crop'])
        if(Array.isArray(node[key]))clone[key]=node[key].slice();
      copies.set(node,clone);
    });
    for(const [node,clone] of copies){
      if(node.children)clone.children=node.children.map((c:any)=>{
        const child=copies.get(c);child.parent=clone;return child;
      });
      if(node.camera)clone.camera=copies.get(node.camera)??node.camera;
    }
    return copies.get(s);
  });
  N('Object3D','animate','(I)I',(s,[time])=>{
    let validity=0x7fffffff;
    walk(s,node=>{
      for(const track of node.tracks??[]){
        const {sequence:q,controller:c}=track;
        if(!c||!c.weight||(c.start!==c.end&&(time<c.start||time>=c.end)))continue;
        let t=c.sequenceTime+(time-c.worldTime)*c.speed;
        if(q.repeat===193&&q.duration)t=((t%q.duration)+q.duration)%q.duration;
        let i=q.first;
        while(i<q.last&&q.frames[i+1].time<=t)i++;
        const a=q.frames[i],b=q.frames[Math.min(q.last,i+1)];
        const u=a===b||q.interpolation===180?0:Math.max(0,(t-a.time)/(b.time-a.time));
        const v=a.values.map((x:number,j:number)=>x+(b.values[j]-x)*u);
        if(track.property===275)node.pos=v;
        if(track.property===270)node.scale=v;
        if(track.property===256)node.opacity=Math.max(0,Math.min(1,v[0]));
        if(track.property===276)node.enabled=+(v[0]>=0.5);
        if(track.property===268){
          const norm=Math.hypot(...v)||1;
          node.m=rotation([360*Math.acos(Math.max(-1,Math.min(1,v[3]/norm)))/Math.PI,...v.slice(0,3)]);
        }
        validity=1;
      }
    });
    return validity;
  });
  N('Sprite3D','<init>','(Z'+ref('Image2D')+ref('Appearance')+')V',(s,[scaled,image,app])=>{
    vm.nonnull(image);
    Object.assign(s,{scaled,image,app,crop:[0,0,image.w,image.h],pos:[0,0,0],m:I(),opacity:1});
  });
  N('Sprite3D','setCrop','(IIII)V',(s,args)=>{s.crop=args.slice();});
  N('Mesh', 'getSubmeshCount', '()I', (s) => s.apps.length);
  N('Mesh', 'getAppearance', '(I)' + ref('Appearance'), (s, [i]) => s.apps[i] ?? null);
  N('Appearance', 'getTexture', '(I)' + ref('Texture2D'), (s, [i]) => s.textures?.[i] ?? null);
  N('Appearance', 'setMaterial', '(' + ref('Material') + ')V', (s, [m]) => {
    s.Material = m;
  });
  N('Texture2D', 'setBlending', '(I)V', (s, [b]) => {
    s.blend = b;
  });
  N('Texture2D', 'setWrapping', '(II)V', (s, v) => {
    s.wrap = v.slice();
  });
  for (const key of ['Color', 'Depth'])
    N('Background', 'set' + key + 'ClearEnable', '(Z)V', (s, [v]) => {
      s[key] = !!v;
    });
  N(G, 'clear', '(' + ref('Background') + ')V', (s, [bg]) => {
    if (bg?.Depth !== false) s.depth?.fill(0);
    if (bg?.Color !== false)
      draw({ ...vm.nonnull(s.target), color: 0, alpha: 255 }, 'fillRect', [0, 0, vm.width, vm.height]);
  });
  N(G, 'resetLights', '()V', (s) => {
    s.lights = [];
  });
  N(G, 'setCamera', '(' + ref('Camera') + ref('Transform') + ')V', (s, [camera, t]) => {
    s.camera = camera;
    s.view = inverse(t?.m ?? I());
  });
  N('Transform', 'invert', '()V', (s) => {
    s.m = inverse(s.m);
  });
  N('Camera', 'getProjection', '(' + ref('Transform') + ')I', (s, [t]) => {
    const [fov, aspect, n, f] = s.projection,
      k = 1 / Math.tan((fov * Math.PI) / 360);
    if (t) t.m = [k / aspect, 0, 0, 0, 0, k, 0, 0, 0, 0, (f + n) / (n - f), (2 * f * n) / (n - f), 0, 0, -1, 0];
    return 50;
  });
  N(G, 'render', '(' + ref('Node') + ref('Transform') + ')V', (s, [node, t]) =>
    render(s, { camera: s.camera, children: [vm.nonnull(node)] }, mul(s.view ?? I(), t?.m ?? I()))
  );
  N(G, 'render', '(' + ref('World') + ')V', (s, [world]) => render(s, world));
  function render(s: any, world: any, transform?: Matrix) {
    const g = vm.nonnull(s.target),
      cam = vm.nonnull(world.camera),
      [fov, aspect, near, far] = cam.projection;
    // Keep projection and VM coordinates logical. Only increase texture raster density.
    const density = vm.host.m3gHD && vm.width * vm.height <= 180000 ? 3 : 1;
    const w = vm.width * density,
      h = vm.height * density,
      k = 0.5 / Math.tan((fov * Math.PI) / 360);
    const view = transform ?? cam.m.map((_: any, i: number) => cam.m[(i % 4) * 4 + (i >> 2)]);
    const triangles: { z: number; color: number; alpha: number; points: number[] }[] = [];
    let budget = 100000,
      pixelBudget = 4000000 * density * density;
    let buffer: Int32Array | undefined;
    let x0=w, y0=h, x1=0, y1=0;
    if (s.depth?.length !== w * h) s.depth = new Float32Array(w * h);
    const meshes:any[]=[];
    const stack=world.children.map((node:any)=>({node,parent:I(),opacity:1}));
    while(stack.length){
      const {node,parent,opacity}=stack.pop();
      if(--budget<0)throw Error('M3G scene budget exceeded');
      if(node.enabled===0)continue;
      const local=(node.m??I()).map((x:number,i:number)=>x*(node.scale?.[i%4]??1));
      for(let axis=0;axis<3;axis++)local[axis*4+3]+=node.pos?.[axis]??0;
      const m=mul(parent,local),alpha=opacity*(node.opacity??1);
      if(node.children){
        for(const child of node.children)stack.push({node:child,parent:m,opacity:alpha});
      }else if(node.crop && node.image && node.app){
        const [x,y,cw,ch]=node.crop,image=node.image;
        if(!cw||!ch)continue;
        const center=apply(view,apply(m,[0,0,0,1]));
        const sx=node.scaled?Math.hypot(m[0],m[4],m[8]):Math.abs(cw*center[2]/(k*vm.width)*aspect);
        const sy=node.scaled?Math.hypot(m[1],m[5],m[9]):Math.abs(ch*center[2]/(k*vm.height));
        const u=x/image.w,v=y/image.h,r=(x+cw)/image.w,b=(y+ch)/image.h;
        meshes.push({m:I(),cameraSpace:true,opacity:alpha,
          vb:{v:{n:3,buf:[-sx,sy,0,-sx,-sy,0,sx,sy,0,sx,-sy,0]},scale:0.5,bias:center.slice(0,3),
            uv:[{v:{n:2,buf:[u,v,u,b,r,v,r,b]},bias:[0,0],scale:1}]},
          strips:[{first:0,lengths:[4]}],apps:[{...node.app,PolygonMode:{cull:162},textures:[{image,wrap:[240,240]}]}]});
      }else if(node.vb)meshes.push({...node,m,opacity:alpha});
    }
    for (const mesh of meshes) {

      if (!mesh.vb || !mesh.opacity) continue;
      const { v, scale, bias, colors } = mesh.vb;
      const project = (i: number, strip: any) => {
        i = strip.indices?.[i] ?? i;
        if (--budget < 0) throw Error('M3G vertex budget exceeded');
        if (i * v.n + 2 >= v.buf.length) bad();
        const p = apply(mesh.m, [
          ...bias.map((b: number, j: number) => b + scale * v.buf[i * v.n + j]),
          1,
        ]);
        if (!transform && !mesh.cameraSpace) for (let j = 0; j < 3; j++) p[j] -= cam.pos[j];
        const [x, y, z] = mesh.cameraSpace?p:apply(view, p);
        return [w * (0.5 - (k * x) / z / aspect), h * (0.5 + (k * y) / z), -z];
      };
      mesh.strips.forEach((strip: any, index: number) => {
        const app = mesh.apps[index];
        if (!app) return;
        let i = strip.first;
        for (const count of strip.lengths) {
          let a = project(i++, strip),
            b = project(i++, strip);
          for (let j = 2; j < count; j++) {
            const c = project(i++, strip),
              z = (a[2] + b[2] + c[2]) / 3;
            const area = ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) * (j % 2 ? -1 : 1);
            const mode = app.PolygonMode?.cull ?? 160;
            const front = app.PolygonMode?.winding===169 ? area>0 : area<0;
            if (
              Math.min(a[2], b[2], c[2]) >= near &&
              z <= far &&
              area &&
              (mode === 162 || (mode === 160 ? front : !front))
            ) {
              let color = mesh.vb.color ?? -1;
              if (colors) {
                const o = (strip.indices?.[i - 1] ?? i - 1) * colors.n,
                  t = colors.buf;
                color =
                  ((colors.n === 4 ? t[o + 3] : 255) << 24) |
                  ((t[o] & 255) << 16) |
                  ((t[o + 1] & 255) << 8) |
                  (t[o + 2] & 255);
              }
              // Perspective correct UVs. Keep the depth buffer between node renders until clear.
              const uv = mesh.vb.uv?.[0],
                texture = app.textures?.[0];
              if (texture && uv) {
                const image = density>1 ? displayTexture(texture.image,vm.host.m3gTextures) : texture.image,
                  { palette, pixels, channels } = image;
                const left = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]))),
                  right = Math.min(w, Math.ceil(Math.max(a[0], b[0], c[0]))),
                  top = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]))),
                  bottom = Math.min(h, Math.ceil(Math.max(a[1], b[1], c[1])));
                pixelBudget -= Math.max(0, right - left) * Math.max(0, bottom - top);
                if (pixelBudget < 0) throw Error('M3G raster budget exceeded');
                x0=Math.min(x0,left);y0=Math.min(y0,top);
                x1=Math.max(x1,right);y1=Math.max(y1,bottom);
                const det = area * (j % 2 ? -1 : 1);
                const coords = (axis: number) =>
                  [i - 3, i - 2, i - 1].map((k)=>{
                    const value=uv.bias[axis]+uv.scale*uv.v.buf[(strip.indices?.[k]??k)*uv.v.n+axis];
                    return value*(texture.scale?.[axis]??1)+(texture.pos?.[axis]??0);
                  });
                const u = coords(0),
                  v = coords(1);
                const sample = (f: number, size: number, wrap: number) =>
                  Math.floor(size * (wrap === 241 ? f - Math.floor(f) : Math.min(0.999999, Math.max(0, f))));
                for (let y = top; y < bottom; y++)
                  for (let x = left; x < right; x++) {
                    const dx = x + 0.5 - a[0],
                      dy = y + 0.5 - a[1];
                    const beta = (dx * (c[1] - a[1]) - dy * (c[0] - a[0])) / det,
                      gamma = (dy * (b[0] - a[0]) - dx * (b[1] - a[1])) / det;
                    if (beta < 0 || gamma < 0 || beta + gamma > 1) continue;
                    const l = (1 - beta - gamma) / a[2],
                      m = beta / b[2],
                      n = gamma / c[2],
                      depth = l + m + n,
                      offset = y * w + x;
                    if (app.CompositingMode?.DepthTest!==false && depth < s.depth[offset]) continue;
                    const fu=(l * u[0] + m * u[1] + n * u[2]) / depth;
                    const fv=(l * v[0] + m * v[1] + n * v[2]) / depth;
                    const tx = sample(fu, image.w, texture.wrap[0]);
                    const ty = sample(fv, image.h, texture.wrap[1]);
                    const pixel = ty * image.w + tx,
                      data = palette.length ? palette : pixels,
                      o = (palette.length ? pixels[pixel] : pixel) * channels;
                    const alpha = Math.round((channels === 4 ? data[o + 3] : 255) * mesh.opacity);
                    if (!alpha || alpha < 255 * (app.CompositingMode?.threshold ?? 0)) continue;
                    if(app.CompositingMode?.DepthWrite!==false)s.depth[offset] = depth;
                    if(app.CompositingMode?.ColorWrite===false)continue;
                    buffer ??= new Int32Array(w * h);
                    if (density > 1 && channels === 3) {
                      // Filter opaque texels around their centers. Keep cutout alpha tests exact.
                      const px=fu*image.w-0.5, py=fv*image.h-0.5;
                      const ix=Math.floor(px), iy=Math.floor(py), fx=px-ix, fy=py-iy;
                      const at=(x:number,y:number)=>{
                        const index=sample((y+0.5)/image.h,image.h,texture.wrap[1])*image.w+
                          sample((x+0.5)/image.w,image.w,texture.wrap[0]);
                        return (palette.length ? pixels[index] : index)*3;
                      };
                      const p00=at(ix,iy),p10=at(ix+1,iy),p01=at(ix,iy+1),p11=at(ix+1,iy+1);
                      const channel=(i:number)=>Math.round(
                        (data[p00+i]*(1-fx)+data[p10+i]*fx)*(1-fy)+
                        (data[p01+i]*(1-fx)+data[p11+i]*fx)*fy);
                      buffer[offset]=(alpha<<24)|(channel(0)<<16)|(channel(1)<<8)|channel(2);
                    } else buffer[offset] = (alpha << 24) | (data[o] << 16) | (data[o + 1] << 8) | data[o + 2];
                  }
              } else {
                const alpha = (color >>> 24) * mesh.opacity;
                if (alpha >= 255 * (app.CompositingMode?.threshold ?? 0))
                  triangles.push({
                    z,
                    color: color & 0xffffff,
                    alpha: Math.round(alpha),
                    points: [a[0], a[1], b[0], b[1], c[0], c[1]].map(value=>value/density),
                  });
              }
            }
            a = b;
            b = c;
          }
        }
      });
    }
    if (!transform) draw({ ...g, color: 0, alpha: 255 }, 'fillRect', [0, 0, vm.width, vm.height]);
    if (buffer && density>1) {
      // Crop each projected layer before posting it to the canvas thread.
      const width=x1-x0, height=y1-y0;
      const tile=new Int32Array(width*height);
      for(let row=0;row<height;row++){
        const offset=(y0+row)*w+x0;
        tile.set(buffer.subarray(offset,offset+width),row*width);
      }
      draw(g,'drawRGB',[tile,x0/density,y0/density,width,height,true,density]);
    } else if (buffer) draw(g, 'drawRGB', [buffer, 0, 0, w, h, true]);
    for (const t of triangles.sort((a, b) => b.z - a.z))
      draw({ ...g, color: t.color, alpha: t.alpha }, 'fillTriangle', t.points);
  }
}
