import {crc32} from '../../src/core/j2me/jar';

export function archive(entries: [string, string | Buffer][]) {
  const files: Buffer[] = [],
    directory: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of entries) {
    const data = Buffer.from(text),
      header = Buffer.alloc(30),
      central = Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50);
    central.writeUInt32LE(0x02014b50);
    for (const [pos, value] of [
      [14, crc32(data)],
      [18, data.length],
      [22, data.length],
    ])
      header.writeUInt32LE(value, pos);
    header.writeUInt16LE(name.length, 26);
    header.copy(central, 10, 8, 30);
    central.writeUInt32LE(offset, 42);
    files.push(header, Buffer.from(name), data);
    directory.push(central, Buffer.from(name));
    offset += header.length + name.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(Buffer.concat(directory).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, ...directory, end]);
}
