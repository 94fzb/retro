// SPDX-License-Identifier: MIT
// Presentation only. The emulator keeps the DCS framebuffer at panel resolution.
const width = 240, height = 320;
const inks = new Set([0x000000, 0x001d63, 0xff0000, 0xaaaaaa, 0xbbbbbb, 0xc8c8c8, 0xcccccc, 0xffffff]);

export function hasStatusBar(frame: ArrayLike<number>) {
  // White outline and grey shadow of the stock aerial, shared by the
  // factory blue and XpressMusic themes. Fullscreen MIDlets own these pixels.
  const isGrey = (x: number, y: number, value: number) => {
    const at = 4 * (width * y + x);
    return frame[at] === value && frame[at + 1] === value && frame[at + 2] === value;
  };
  return isGrey(3, 4, 255) && isGrey(9, 4, 255) && isGrey(11, 4, 255) && isGrey(6, 16, 255) &&
    isGrey(7, 18, 255) && isGrey(7, 8, 68) && isGrey(7, 15, 68);
}

function contrast(frame: ArrayLike<number>, a: number, b: number) {
  return Math.max(Math.abs(frame[a] - frame[b]), Math.abs(frame[a + 1] - frame[b + 1]),
    Math.abs(frame[a + 2] - frame[b + 2]));
}

// Join nearby pieces of the same pen colour into glyphs or words. Both
// foreground/background polarity and the position of a label may change.
function labelBounds(frame: ArrayLike<number>) {
  const boxes = [], active = [];
  for (let y = 20; y < height; y++) {
    for (let i = active.length - 1; i >= 0; i--) {
      if (y - active[i].bottom > 2) boxes.push(active.splice(i, 1)[0]);
    }
    const row = new Map();
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      const ink = frame[at] << 16 | frame[at + 1] << 8 | frame[at + 2];
      if (!inks.has(ink)) continue;
      // A flat background, even black or white, is not a stroke. Look for
      // contrast on both sides so that broad panels don't join the label.
      const horizontal = x >= 2 && x + 2 < width && contrast(frame, at, at - 8) >= 46 && contrast(frame, at, at + 8) >= 46;
      const vertical = y + 2 < height && contrast(frame, at, at - 8 * width) >= 46 && contrast(frame, at, at + 8 * width) >= 46;
      if (!horizontal && !vertical) continue;
      let span = row.get(ink);
      if (!span || x - span.right > 3) {
        span = { ink, left: x, right: x, top: y, bottom: y, count: 0 };
        row.set(ink, span);
        active.push(span);
      }
      span.right = x;
      span.count++;
    }
    // Merge with the preceding scan lines, including both sides of a
    // disconnected radical when a later horizontal stroke joins them.
    for (let i = active.length - 1; i >= 0; i--) {
      const b = active[i];
      if (b.bottom !== y) continue;
      for (let j = i - 1; j >= 0; j--) {
        const a = active[j];
        if (a.ink !== b.ink || a.right + 3 < b.left || b.right + 3 < a.left) continue;
        a.left = Math.min(a.left, b.left); a.right = Math.max(a.right, b.right);
        a.top = Math.min(a.top, b.top); a.bottom = y; a.count += b.count;
        active.splice(i, 1);
        break;
      }
    }
  }
  return boxes.concat(active).filter(b => {
    const w = b.right - b.left + 1, h = b.bottom - b.top + 1;
    return w >= 5 && h >= 7 && h <= 26 && b.count >= 10 && b.count < w * h * 0.8;
  });
}

export function createTextLayer(layer: HTMLCanvasElement) {
  // Reconstruct fractional coverage from the LCD samples. The browser can
  // then resolve diagonal strokes at its own pixel density. The separate
  // mask keeps the wallpaper, icons and all unrecognised frames on the LCD.
  const stencil = document.createElement('canvas');
  stencil.width = width;
  stencil.height = height;
  const stencilContext = stencil.getContext('2d')!;
  const mask = stencilContext.createImageData(width, height);
  const opacity = new Uint32Array(mask.data.buffer);
  layer.width = width * 2;
  layer.height = height * 2;
  const ctx = layer.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';

  return {
    paint(frame: ArrayLike<number>, source: HTMLCanvasElement) {
      if (!hasStatusBar(frame)) { layer.hidden = true; return; }
      const labels = labelBounds(frame);
      if (!labels.length) { layer.hidden = true; return; }
      opacity.fill(0);
      for (const b of labels) {
        const top = Math.max(20, b.top - 2), bottom = Math.min(height - 1, b.bottom + 2);
        const left = Math.max(0, b.left - 2), right = Math.min(width - 1, b.right + 2);
        for (let y = top; y <= bottom; y++) {
          for (let x = left; x <= right; x++) {
            const at = (y * width + x) * 4;
            if ((frame[at] << 16 | frame[at + 1] << 8 | frame[at + 2]) !== b.ink) continue;
            for (let j = Math.max(20, y - 2); j <= Math.min(height - 1, y + 2); j++) {
              opacity.fill(0xffffffff, j * width + Math.max(0, x - 2), j * width + Math.min(width, x + 3));
            }
          }
        }
      }
      stencilContext.putImageData(mask, 0, 0);
      ctx.globalCompositeOperation = 'copy';
      ctx.drawImage(source, 0, 0, layer.width, layer.height);
      ctx.globalCompositeOperation = 'destination-in';
      ctx.drawImage(stencil, 0, 0, layer.width, layer.height);
      layer.hidden = false;
    },
  };
}

// The stock QVGA standby clock has two outlined dots ten rows apart.
// Menu clocks use the small system font. Inspect the raw LCD before text smoothing.
export function isRm303Standby(frame: Uint8ClampedArray) {
  if (frame.length !== 240 * 320 * 4 || !hasStatusBar(frame)) return false;
  function white(x: number, y: number) {
    const i = (y * 240 + x) * 4;
    return frame[i] === 255 && frame[i + 1] === 255 && frame[i + 2] === 255;
  }
  function clockDot(x: number, y: number) {
    return white(x,y) && white(x-1,y+1) && white(x+1,y+1) && !white(x,y+1) &&
      white(x-1,y+2) && white(x+1,y+2) && white(x,y+3);
  }
  for (let x = 170; x < 237; x++) {
    if (clockDot(x,18) && clockDot(x,28)) return true;
  }
  return false;
}
