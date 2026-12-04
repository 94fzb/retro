// SPDX-License-Identifier: MIT
// RAP display port, 8-bit DCS panel. 83/91/41 is a panel variant in the
// RM-303 firmware's own table. The first FIFO read in a read cycle is dummy.
export function createLcd() {
  const width = 240, height = 320;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const ids = [0x83, 0x91, 0x41];
  const idReads: (number | null)[] = [null, null, null];
  const commands: number[] = [], parameters: number[] = [];
  let command = -1, control = 0, mode = 0, remaining = 0, readIndex = 0;
  let column = [0, width - 1], row = [0, height - 1], x = 0, y = 0;
  let pixelFormat = 0x66, colorOrder = 0, pixel = 0, component = 0, written = 0;
  let pixelSetup = 0;
  const setupWords = new Uint32Array(5);
  let setupIndex = 0;
  function begin(next: number) {
    command = next;
    parameters.length = 0;
    readIndex = 0;
    if (commands.length === 96) commands.shift();
    commands.push(next);
    if (next === 0x2c) { x = column[0]; y = row[0]; component = pixel = 0; }
  }
  function data(byte: number) {
    if (command === 0x2c || command === 0x3c) {
      pixel = (pixel << 8) | byte;
      const format = pixelFormat & 7;
      if (++component !== (format === 5 ? 2 : 3)) return;
      let r, g, b;
      if (format === 5) {
        r = Math.round((pixel >>> 11) * 255 / 31);
        g = Math.round(((pixel >>> 5) & 63) * 255 / 63);
        b = Math.round((pixel & 31) * 255 / 31);
      } else {
        r = pixel >>> 16; g = (pixel >>> 8) & 255; b = pixel & 255;
      }
      if (x < width && y < height) {
        const i = 4 * (y * width + x);
        rgba[i] = colorOrder & 8 ? b : r;
        rgba[i + 1] = g;
        rgba[i + 2] = colorOrder & 8 ? r : b;
        rgba[i + 3] = 255;
        written++;
      }
      component = pixel = 0;
      if (++x > column[1]) { x = column[0]; if (++y > row[1]) y = row[0]; }
      return;
    }
    if (parameters.length < 16) parameters.push(byte);
    if (command === 0x3a) pixelFormat = byte;
    if (command === 0x36) colorOrder = byte;
    if ((command === 0x2a || command === 0x2b) && parameters.length === 4) {
      const [a,b,c,d] = parameters;
      const bounds = [(a << 8) | b, (c << 8) | d];
      if (command === 0x2a) column = bounds; else row = bounds;
    }
  }
  return {
    snapshot() { return { width, height, rgba, written, commands: commands.slice(), idReads: idReads.slice() }; },
    transfer(operation: string, offset: number, size: number, value: number) {
      if (size !== 4) return;
      if (operation === 'read') {
        if (offset === 8) return 8 | control;
        if (offset === 16 && mode === 0x0bb40000 && command >= 0xda && command <= 0xdc) {
          if (readIndex++ === 0) return 0;
          const index = command - 0xda;
          idReads[index] = ids[index];
          return ids[index];
        }
        return;
      }
      if (operation !== 'write') return;
      // The CPU-fed bulk routine configures the interface, loads five
      // setup words and then uses the same 0x05540000 byte FIFO as PIO.
      if (offset === 12 && (value === 0x67 || value === 0x47)) {
        pixelSetup = value;
        setupIndex = 0;
        return true;
      }
      if (offset === 20 && pixelSetup) {
        setupWords[setupIndex++ % setupWords.length] = value;
        return true;
      }
      if (offset === 8) { control = value & 1; return true; }
      if (offset === 4) {
        mode = (value & 0xfffc0000) >>> 0;
        remaining = (value & 0x3ffff) + 1;
        readIndex = 0;
        return true;
      }
      if (offset === 16 && mode === 0x05500000) { begin(value & 255); return true; }
      if (offset === 16 && mode === 0x05540000) {
        for (let i = 0; i < 4 && remaining > 0; i++, remaining--) data((value >>> (8 * i)) & 255);
        return true;
      }
    },
  };
}
