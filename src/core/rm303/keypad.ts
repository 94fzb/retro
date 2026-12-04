// SPDX-License-Identifier: MIT
// RM-303 System Module, table 8. GENIO 32..37 are pulled-up inputs.
// The four columns on GENIO 39..42 are driven low one at a time to scan.
const keys = [
  'SoftLeft', 'ArrowLeft', 'SoftRight', 'ArrowUp',
  'Call', 'ArrowRight', 'EndCall', 'ArrowDown',
  '1', '2', '3', 'Enter', '4', '5', '6', 'VolumeUp',
  '7', '8', '9', 'VolumeDown', '*', '0', '#', 'Previous',
];

export function createKeypad() {
  const contacts = new Uint8Array(6);
  return {
    column(key: string) {
      const index = keys.indexOf(key);
      return index < 0 ? undefined : index & 3;
    },
    setKey(key: string, down: boolean) {
      const index = keys.indexOf(key);
      if (index < 0) return false;
      const row = index >>> 2, mask = 1 << (index & 3);
      if (down) contacts[row] |= mask;
      else contacts[row] &= ~mask;
      return true;
    },
    rows(direction: number, output: number) {
      // A set direction bit releases the column. Closed contacts can
      // connect floating columns together when several keys are held.
      let lowColumns = (~(direction | output) >>> 7) & 15;
      let lowRows = ~direction & ~output & 63;
      let previous;
      do {
        previous = lowColumns;
        for (let row = 0; row < contacts.length; row++) {
          if ((contacts[row] & lowColumns) || (lowRows & (1 << row))) {
            lowRows |= 1 << row;
            lowColumns |= contacts[row];
          }
        }
      } while (previous !== lowColumns);
      return ~lowRows & 63;
    },
  };
}
