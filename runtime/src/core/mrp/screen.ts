import {phoneResolutions} from '../../platform/handset/settings';
import type {readMrp} from './package';
import {readSplitPak, type SplitPak} from './split-pak';

type Package = Awaited<ReturnType<typeof readMrp>>;
type ScreenMetadata = Pick<Package, 'width' | 'height' | 'files'> &
  Partial<Pick<Package, 'duplicates' | 'packageFilename'>>;
const supported = (w: number, h: number) => phoneResolutions.mrp.includes(w + 'x' + h);

export function mrpScreen(pkg: ScreenMetadata, archive?: SplitPak | null) {
  if (supported(pkg.width, pkg.height)) return {width: pkg.width, height: pkg.height, source: '包头'};
  if (archive === undefined && pkg.packageFilename && pkg.duplicates)
    archive = readSplitPak(pkg.packageFilename, pkg.files, pkg.duplicates);
  const size = archive?.formSize;
  if (size && supported(size.width, size.height)) return {...size, source: '包内界面布局'};
  const cover = pkg.files.get('cover.png');
  if (!cover || cover.length < 24) return;
  const view = new DataView(cover.buffer, cover.byteOffset, cover.byteLength);
  const png = view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a;
  if (png && (view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452)) return;
  // Some SDKs store a little-endian indexed bitmap under a .png name.
  const width = png ? view.getUint32(16) : view.getUint16(0, true);
  const height = png ? view.getUint32(20) : view.getUint16(2, true);
  if (!supported(width, height)) return;
  if (!png && (cover[4] > 1 || cover.length !== 7 + 2 * view.getUint16(5, true) + width * height)) return;
  return {width, height, source: 'cover.png'};
}

// Some SDKs switch from a device-sized launcher to a fixed-pitch game.
// A small dirty rectangle alone says nothing about the framebuffer pitch.
// Require three independently cleared and presented RGB565 frames. Keep the
// original allocation, and permit one return to the original device size.
export class MrpScreenProbe {
  private cleared = 0;
  private matches = 0;
  private candidate = '';
  private reduced = false;
  private done = false;

  constructor(readonly width: number, readonly height: number) {}

  clear(bytes: number) { this.cleared = bytes; }

  present(x: number, y: number, width: number, height: number) {
    const cleared = this.cleared;
    this.cleared = 0;
    const key = width + 'x' + height;
    if (this.done || x !== 0 || y !== 0 || !supported(width, height) ||
        (this.reduced ? width !== this.width || height !== this.height :
          width >= this.width || height >= this.height)) {
      this.matches = 0;
      return;
    }
    if (this.candidate !== key) {
      this.candidate = key;
      this.matches = 0;
    }
    if (!cleared) return;
    if (cleared !== width * height * 2) {
      this.matches = 0;
      return;
    }
    if (!this.reduced && ++this.matches < 3) return;
    this.done = this.reduced;
    this.reduced = true;
    return {width, height};
  }
}
