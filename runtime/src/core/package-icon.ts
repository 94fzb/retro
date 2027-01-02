import type {inspectRom} from './nes/rom';
import {handsetImageInfo} from './handset/image';
import {coverShape, mrpCover, mrpBitmap, mrpSquareIcon} from './mrp/artwork';

type IconSource = ReturnType<typeof inspectRom> | {applications:readonly unknown[];icon?:Blob} | {
  files: ReadonlyMap<string, Uint8Array>;
  packageFilename?: string;
  appId?: number;
  properties?: Readonly<Record<string, string>>;
  midlets?: readonly {icon?: string}[];
};

// Only inspect bounded raster headers here. The host's image decoder handles display.
function image(bytes?: Uint8Array, cover = false): Blob | undefined {
  if (!bytes || bytes.length < 14 || bytes.length > 256 * 1024) return;
  const info = handsetImageInfo(bytes);
  if (!info || info.width > 512 || info.height > 512 || (cover && !coverShape(info.width,info.height))) return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (info.format === 'png' && bytes.length >= 45 && view.getUint32(bytes.length - 8) === 0x49454e44 ||
      info.format === 'gif' && bytes.at(-1) === 0x3b ||
      info.format === 'jpeg' && view.getUint16(bytes.length - 2) === 0xffd9) {
    return new Blob([new Uint8Array(bytes)], {type:'image/' + info.format});
  }
}

const iconNames = ['icon_logo','app_icon','appicon','icon','ico'];
const coverNames = ['cover','title','splash','cover_mini'];
const extensions = ['.png','.gif','.jpg','.jpeg','.bmp256','.8bp','.bmp',''];
function mrpArtwork(pkg: Extract<IconSource,{files:unknown}>) {
  const files = new Map<string,Uint8Array>();
  for (const [path,bytes] of pkg.files) {
    const name = path.toLowerCase();
    if (!files.has(name)) files.set(name,bytes);
  }
  // Some desktop packages also contain icons named after *other* applications.
  // Consider only the current ID. Never pick an arbitrary icon_* toolbar image.
  const names = pkg.appId ? [...iconNames,String(pkg.appId)] : iconNames;
  for (const cover of [false,true]) {
    for (const base of cover ? coverNames : names) {
      for (const folder of ['','res/','images/','icons/']) {
        for (const ext of extensions) {
          const bytes = files.get(folder + base + ext);
          if (!bytes) continue;
          const icon = image(bytes,cover);
          if (icon) return icon;
          if (ext === '.png' && bytes[0] === 66 && bytes[1] === 77) continue;
          if (ext === '.png' || ext === '.8bp' || ext === '.bmp256' || ext === '.bmp' || !ext) {
            const bitmap = mrpBitmap(bytes,cover);
            if (bitmap) return bitmap;
          }
          // Some "icon.bmp" files are sprite sheets, paired with a selected
          // state sheet or used as game items on a separate start screen.
          if (!cover && ext === '.bmp' && !files.has('iconsel.bmp') && !files.has('startui.bmp') &&
              !(bytes[0] === 66 && bytes[1] === 77)) {
            const square = mrpSquareIcon(bytes);
            if (square) return square;
          }
        }
      }
    }
  }
  return mrpCover(files,pkg.packageFilename);
}

/** Reuse parsed packages or the artwork already resolved by package inspection. */
export function getPackageIcon(pkg: IconSource | undefined, fallback?: Uint8Array): Blob | undefined {
  if(pkg && 'applications' in pkg)return pkg.icon??image(fallback);
  if (pkg && 'files' in pkg) {
    if (pkg.properties) {
      for (const path of [pkg.properties['midlet-icon'], pkg.midlets?.[0]?.icon]) {
        if (!path) continue;
        const icon = image(pkg.files.get(path.trim().replace(/^\//, '')));
        if (icon) return icon;
      }
    } else {
      return mrpArtwork(pkg) ?? image(fallback);
    }
  }
  return image(fallback);
}
