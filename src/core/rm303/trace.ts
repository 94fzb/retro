// SPDX-License-Identifier: MIT
// Channel EF sends a NUL-terminated printf format followed by packed arguments.
// Integers are little endian. Doubles arrive as the high word then the low word.
export function formatPacket({ format, args }: {format: string; args: number[]}) {
  const raw = Uint8Array.from(args);
  const view = new DataView(raw.buffer);
  let position = 0;
  const fallback = () => format + '  [' + args.join(' ') + ']';
  try {
    const line = format.replace(/%(?:%|([0]?)(\d*)(?:\.(\d+))?l?([cdfsuXx]))/g,
      (specifier: string, zero: string, width: string, precision: string, kind: string) => {
        if (specifier === '%%') return '%';
        if (kind === 'c') return String.fromCharCode(view.getUint8(position++));
        if (kind === 's') {
          const end = raw.indexOf(0, position);
          if (end < 0) throw new RangeError('Incomplete string');
          const str = new TextDecoder().decode(raw.subarray(position, end));
          position = end + 1;
          return str;
        }
        const word = view.getUint32(position, true);
        position += 4;
        let text;
        if (kind === 'f') {
          const number = new DataView(new ArrayBuffer(8));
          number.setUint32(0, word);
          number.setUint32(4, view.getUint32(position, true));
          position += 4;
          text = number.getFloat64(0).toFixed(Number(precision || 6));
        } else if (kind === 'x' || kind === 'X') {
          text = word.toString(16);
          if (kind === 'X') text = text.toUpperCase();
        } else text = String(kind === 'd' ? word | 0 : word);
        return text.padStart(Math.min(Number(width), 64), zero === '0' ? '0' : ' ');
      });
    return position === raw.length ? line : fallback();
  } catch (error) {
    if (error instanceof RangeError) return fallback();
    throw error;
  }
}
