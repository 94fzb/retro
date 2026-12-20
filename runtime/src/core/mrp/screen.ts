import {phoneResolutions} from '../../platform/handset/settings';
import type {readMrp} from './package';

type ScreenMetadata = Pick<Awaited<ReturnType<typeof readMrp>>, 'width' | 'height' | 'files'>;

export function mrpScreen(pkg: ScreenMetadata) {
  const supported = (w: number, h: number) => phoneResolutions.mrp.includes(w + 'x' + h);
  if (supported(pkg.width, pkg.height)) return {width: pkg.width, height: pkg.height, source: '包头'};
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
