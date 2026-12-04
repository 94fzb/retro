// SPDX-License-Identifier: MIT
import type {PresentLcdFrame} from '../../core/handset/devices';

export function createCanvasLcd(canvas: HTMLCanvasElement): PresentLcdFrame {
  const context = canvas.getContext('2d')!;
  let image: ImageData | undefined;
  return ({width, height, pixels}) => {
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    if (!image || image.data !== pixels || image.width !== width || image.height !== height)
      image = new ImageData(pixels, width, height);
    context.putImageData(image, 0, 0);
  };
}
