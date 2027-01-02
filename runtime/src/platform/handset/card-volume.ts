import {FatFsDisk, FatFsMode} from 'fatfs-wasm';
import type {CardStorage} from '../../core/handset/sd-card';

export async function mountVolume(image:CardStorage) {
  // fatfs-wasm 4.0.0 declares a flat array, but disk_ioctl, ffw_disk_read
  // and ffw_disk_write only use byteLength, subarray and set respectively.
  // Exercise actual FAT operations on sparse images when upgrading it.
  const disk=await FatFsDisk.create(image as Uint8Array);
  disk.mount('',1);
  return disk;
}

export function freeCardBytes(disk:FatFsDisk,image:CardStorage) {
  const [clusters]=disk.getFree();
  // fatfs-wasm 4.0 reads cSize at the wrong struct offset. Use the mounted FAT boot sector.
  const first=image.subarray(0,512);
  const boot=new DataView(first.buffer,first.byteOffset,512);
  return clusters*boot.getUint16(11,true)*boot.getUint8(13);
}

export function entries(disk:FatFsDisk,path:string) {
  const dir=disk.openDir(path);
  try {return Array.from(dir);} finally {dir.close();}
}

export function readCardFile(disk:FatFsDisk,path:string) {
  const bytes=new Uint8Array(disk.stat(path).size), file=disk.open(path,FatFsMode.READ);
  try {
    for(let at=0;at<bytes.length;at+=65536) {
      const part=bytes.subarray(at,at+65536);
      if(file.read(part)!==part.length) throw Error('存储卡文件读取不完整');
    }
    return bytes;
  } finally {file.close();}
}

export function writeCardFile(disk:FatFsDisk,path:string,bytes:Uint8Array,replace=false) {
  const file=disk.open(path,FatFsMode.WRITE|(replace?FatFsMode.CREATE_ALWAYS:FatFsMode.CREATE_NEW));
  try {
    for(let at=0;at<bytes.length;at+=65536) {
      const part=bytes.subarray(at,at+65536);
      if(file.write(part)!==part.length) throw Error('存储卡空间不足');
    }
  } finally {file.close();}
}

export async function expandLegacyCard(oldImage:Uint8Array,newImage:CardStorage) {
  const source=await mountVolume(oldImage);
  try {
    const target=await mountVolume(newImage);
    try {
      function copy(directory:string) {
        for(const item of entries(source,directory)) {
          const path=directory+'/'+item.name;
          if(item.isDirectory) {target.mkdir(path);copy(path);}
          else writeCardFile(target,path,readCardFile(source,path));
          setCardTime(target,path,item.date);
          target.chmod(path,item.attrib,0x27);
        }
      }
      copy('');
      const [label]=source.getLabel();
      if(label)target.setLabel(label);
    } finally {target.unmount();}
  } finally {source.unmount();}
}

export function setCardTime(disk:FatFsDisk,path:string,time:Date) {
  // fatfs-wasm 4.0 encodes the FAT day field via getDay() in utime.
  const fatDate=new Date(time);
  fatDate.getDay=()=>fatDate.getDate();
  disk.utime(path,fatDate);
}
