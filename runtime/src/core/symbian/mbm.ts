// File-store MBM layout and scanline formats: SymbianSource/oss.FCL.sf.os.graphics,
// graphicstools/gdi_tools/bmconv/{BMCONV.H,PBMTOBM.CPP,UTILS.CPP,RGB.H}.
import {argbFrom565 as fromRgb565} from '../handset/raster';
export {fromRgb565};
const maxPixels = 4 * 1024 * 1024; // 16 MiB RGBA plus at most 16 MiB for expanded rows.
const headerSize = 40;
// TDisplayMode -> stored bits, including word-sized EColor4K samples.
export const depths=[0,1,2,4,8,4,8,16,24,32,16,32,32,32] as const;
const grayModes:Record<number,number>={1:1,2:2,4:3,8:4};
const colorModes:Record<number,number>={4:5,8:6,12:10,16:7,24:8,32:11};
export function stride(width:number, mode:number) {
  return mode===8 ? Math.ceil(width/4)*12 : Math.ceil(width*depths[mode]/32)*4;
}
interface Layout {width:number; height:number; mode:number; stride:number}

/** Both the file and CFbsBitmap::Header report 12 bits for EColor4K,
 * despite word-sized storage. */
export function bitmapHeader({width,height,mode,stride}:Layout){
  const bits=mode===10?12:depths[mode],color=mode<5?0:mode>=12?mode-10:1;
  return [headerSize+stride*height,headerSize,width,height,0,0,bits,color,0,0];
}

/** Single uncompressed bitmap in a direct file store. Defer allocation
 * until the file server has checked the path, size and I/O budget. */
export function mbmFile(layout:Layout,rows:Uint8Array){
  const {width,height,mode}=layout;
  if(!Number.isInteger(width)||!Number.isInteger(height)||width<=0||height<=0||width*height>maxPixels||
      !Number.isInteger(mode)||!depths[mode]||mode===9||layout.stride!==stride(width,mode)||
      rows.length!==layout.stride*height||rows.length>maxPixels*4)return;
  const header=bitmapHeader(layout),table=20+header[0],size=table+8;
  return {size,encode(){
    const bytes=new Uint8Array(size),view=new DataView(bytes.buffer);
    [0x10000037,0x10000042,0,0x47396439,table,...header].forEach((v,i)=>view.setUint32(i*4,v,true));
    bytes.set(rows,20+headerSize);
    view.setUint32(table,1,true);
    view.setUint32(table+4,20,true);
    return bytes;
  }};
}

// Default system palettes, packed here as 0xRRGGBB. Color256 interleaves
// four extra intensity ramps between the two halves of the 6x6x6 cube.
const color16 = [
  0x000000,0x555555,0x800000,0x808000,0x008000,0xff0000,0xffff00,0x00ff00,
  0xff00ff,0x0000ff,0x00ffff,0x800080,0x000080,0x008080,0xaaaaaa,0xffffff,
];
const color256 = Array.from({length:256},(_,i)=>{
  if (i>=108 && i<148) {
    const ramp = [0x010101,0x010000,0x000100,1,1,0x000100,0x010000,0x010101];
    const level = [1,2,4,5,7,8,10,11,13,14][(i-108)%5 + (i>=128 ? 5 : 0)];
    return ramp[Math.floor((i-108)/5)] * 17 * level;
  }
  const c = i>=148 ? i-40 : i;
  return ((c%6)<<16 | (Math.floor(c/6)%6)<<8 | Math.floor(c/36))*51;
});

function expand(data:Uint8Array, size:number, compression:number) {
  if (compression===0) {
    if (data.length!==size) throw Error('MBM 位图长度不符');
    // Keep writable FBS bitmap memory separate from the package file.
    return new Uint8Array(data);
  }
  if (data.length*128<size || data.length>size*2) throw Error('MBM 压缩长度无效');
  const rows = new Uint8Array(size);
  // Byte RLE acts on packed bytes. Other runs count pixels, including row
  // padding. 32-bit opaque RLE omits the unused high byte in each pixel.
  const unit = [0,1,2,2,3,4,4][compression];
  const stored = compression===5 ? 3 : unit;
  let src=0, dst=0;
  while (src<data.length) {
    if (compression===2) {
      // RGB444 stores run length minus one in the high nibble of the word.
      if (src+2>data.length) throw Error('MBM 12 位压缩数据截断');
      const end = dst + ((data[src+1]>>>4)+1)*2;
      if (end>size) throw Error('MBM 压缩数据越界');
      while (dst<end) {
        rows[dst++]=data[src];
        rows[dst++]=data[src+1]&15;
      }
      src+=2;
      continue;
    }
    const tag = data[src++];
    const literal = tag>=128;
    const count = literal ? 256-tag : tag+1;
    const consumed = (literal ? count : 1)*stored;
    if (src+consumed>data.length || dst+count*unit>size) throw Error('MBM 压缩数据越界');
    for (let i=0;i<count;i++) {
      const at = src + (literal ? i*stored : 0);
      for (let j=0;j<stored;j++) rows[dst+j]=data[at+j];
      dst+=unit;
    }
    src+=consumed;
  }
  if (dst!==size) throw Error('MBM 压缩数据长度不符');
  return rows;
}

/** Validate the directory and layout before allocating pixel storage. FBS
 * can charge the decoded size and keep the exact packed rows for DataAddress. */
export function mbmRecord(bytes:Uint8Array, index:number,source:'fbs'|'akn'='fbs') {
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const u32 = (at:number)=>view.getUint32(at,true);
  // Some application icon containers (.ttb) use a swapped low byte in
  // UID1. Accept this only on the icon path and validate every MBM record
  // normally. Neither the packaged bytes nor plain FBS loads are changed.
  if (bytes.length<24 || (u32(0)!==0x10000037 && !(source==='akn'&&u32(0)===0x10000073)) || u32(4)!==0x10000042 ||
      u32(8)!==0 || u32(12)!==0x47396439) throw Error('MBM 文件头无效');
  const table = u32(16);
  if (table<20 || table+4>bytes.length) throw Error('MBM 目录偏移无效');
  const count = u32(table);
  if (table+4+4*count>bytes.length) throw Error('MBM 目录截断');
  if (!Number.isInteger(index) || index<0 || index>=count) throw RangeError('MBM 位图索引越界');
  const slot = table+4+4*index;
  const start = u32(slot);
  const next = index+1<count ? u32(slot+4) : table;
  if (start<20 || start+headerSize>next || next>table) throw Error('MBM 位图偏移无效');
  const size = u32(start);
  if (u32(start+4)!==headerSize || size<headerSize || start+size>next)
    throw Error('MBM 位图头或长度无效');
  const width = u32(start+8), height = u32(start+12);
  if (!width || !height || width*height>maxPixels) throw Error('MBM 位图尺寸无效');
  const bits = u32(start+24), color = u32(start+28), compression = u32(start+36);
  const mode = color===0 ? grayModes[bits] : color===1 ? colorModes[bits]
    : (color===2 || color===3) && bits===32 ? 10+color : 0;
  if (!mode || u32(start+32)!==0) throw Error('MBM 不支持的颜色格式或调色板');
  const rle = bits<=8 ? 1 : bits===12 ? 2 : bits===16 ? 3 : bits===24 ? 4 : color===1 ? 5 : 6;
  if (compression!==0 && compression!==rle) throw Error('MBM 不支持的压缩格式');

  const pitch=stride(width,mode);
  if (pitch*height>maxPixels*4) throw Error('MBM 扫描行超过预算');
  return {width,height,mode,stride:pitch,
    decode:()=>expand(bytes.subarray(start+headerSize,start+size),pitch*height,compression)};
}

export function indexedColor(mode:5|6,index:number){
  return 0xff000000|(mode===5?color16[index&15]:color256[index&255]);
}

// FBS RAM and expanded MBM rows share the same layout. TRgb is 0xAARRGGBB.
export function readColor(bytes:Uint8Array, mode:number, x:number, row:number) {
  const bits=depths[mode];
  if (bits<=8) {
    const bit=x*bits, mask=(1<<bits)-1;
    const level=(bytes[row+(bit>>>3)]>>>(bit&7))&mask;
    if (mode===5 || mode===6) return indexedColor(mode,level);
    return 0xff000000 | (level*255/mask)*0x010101;
  }
  const p=row+x*(bits/8);
  if (bits===16) {
    const value=bytes[p]|(bytes[p+1]<<8);
    if (mode===10) return 0xff000000 | (((value&0xf00)<<8)|((value&0xf0)<<4)|(value&15))*17;
    return fromRgb565(value);
  }
  const alpha=mode>=12 ? bytes[p+3] : 255;
  if (mode===13) {
    const straight=(v:number)=>alpha ? Math.min(255,Math.round(v*255/alpha)) : 0;
    return alpha<<24 | straight(bytes[p+2])<<16 | straight(bytes[p+1])<<8 | straight(bytes[p]);
  }
  return alpha<<24 | bytes[p+2]<<16 | bytes[p+1]<<8 | bytes[p];
}

/** Masks retain opaque gray samples so BitBltMasked can apply the caller's
 * choice of polarity. The caller owns this independent RGBA snapshot. */
export function bitmapRgba({width,height,mode,stride}:Layout, rows:Uint8Array) {
  if (width*height>maxPixels) throw Error('MBM 位图快照超过预算');
  const rgba = new Uint8Array(width*height*4);
  if (!rgba.length) return {width,height,rgba};
  let dst=0;
  for (let y=0;y<height;y++) {
    const row = y*stride;
    for (let x=0;x<width;x++) {
      const argb=readColor(rows,mode,x,row);
      rgba[dst++]=argb>>>16; rgba[dst++]=argb>>>8; rgba[dst++]=argb; rgba[dst++]=argb>>>24;
    }
  }
  return {width,height,rgba};
}

export function readMbm(bytes:Uint8Array, index:number) {
  const frame=mbmRecord(bytes,index);
  return bitmapRgba(frame,frame.decode());
}
