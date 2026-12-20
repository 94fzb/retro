import type { VM } from './vm.js';
export const videoTypes = ['video/mp4', 'video/3gpp', 'video/mp4v-es', 'video/mpeg'];
// Read local ISO BMFF movie and video track headers without following data references.
export function movie(bytes: Uint8Array) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let duration = 0,
    width = 0,
    height = 0;
  function scan(start: number, end: number, level: number) {
    for (let i = start; i + 8 <= end; ) {
      const n = v.getUint32(i),
        id = v.getUint32(i + 4);
      if (n < 8 || n > end - i) throw Error('Invalid MP4 box');
      if ((level === 0 && id === 0x6d6f6f76) || (level === 1 && id === 0x7472616b)) scan(i + 8, i + n, level + 1);
      if (level === 1 && id === 0x6d766864 && n >= 28 && bytes[i + 8] === 0)
        duration = v.getUint32(i + 24) / v.getUint32(i + 20);
      if (level === 2 && id === 0x746b6864 && n >= 92 && v.getUint32(i + n - 8)) {
        width = v.getUint16(i + n - 8);
        height = v.getUint16(i + n - 4);
      }
      i += n;
    }
  }
  scan(0, bytes.length, 0);
  if (!(duration > 0 && duration <= 86400 && width && height && width <= 1920 && height <= 1920))
    throw Error('Unsupported MP4 metadata');
  return { width, height, duration };
}
export const videoControl = 'javax/microedition/media/control/VideoControl';
export function installVideo(vm: VM) {
  const V = videoControl,
    G = V.replace('VideoControl', 'GUIControl');
  vm.nativeClass(G, 'java/lang/Object', ['javax/microedition/media/Control']);
  vm.nativeClass(V, 'java/lang/Object', [G]);
  const change = (s: any) => {
    if (!s.player.state) vm.raise('java/lang/IllegalStateException');
    vm.host.frame?.([
      {
        op: 'video',
        id: s.player.id,
        action: 'layout',
        x: s.x,
        y: s.y,
        width: s.width,
        height: s.height,
        visible: s.visible,
      },
    ]);
  };
  for (const c of [V, G])
    vm.native(c, 'initDisplayMode', '(ILjava/lang/Object;)Ljava/lang/Object;', (s, [mode, target]) => {
      if (mode !== 1 || !target) vm.raise('java/lang/IllegalArgumentException');
      s.visible = false;
      change(s);
      return null;
    });
  vm.native(V, 'setDisplayLocation', '(II)V', (s, [x, y]) => {
    s.x = x;
    s.y = y;
    change(s);
  });
  vm.native(V, 'setDisplaySize', '(II)V', (s, [width, height]) => {
    if (width < 1 || height < 1) vm.raise('java/lang/IllegalArgumentException');
    s.width = width;
    s.height = height;
    change(s);
  });
  vm.native(V, 'setVisible', '(Z)V', (s, [value]) => {
    s.visible = !!value;
    change(s);
  });
  for (const key of ['Width', 'Height', 'X', 'Y'])
    vm.native(V, 'getDisplay' + key, '()I', (s) => s[key.toLowerCase()]);
  for (const key of ['Width', 'Height'])
    vm.native(V, 'getSource' + key, '()I', (s) => s.source[key.toLowerCase()]);
}
