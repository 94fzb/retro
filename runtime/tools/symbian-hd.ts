// Local authoring only. Never mount a guest path on the host, execute an
// installer, contact a network service or write back to an existing directory.
import {constants} from 'node:fs';
import {lstat,mkdir,open,opendir,realpath,writeFile} from 'node:fs/promises';
import {basename,dirname,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {crc32,deflateSync,inflateSync} from 'node:zlib';
import {sha256Hex} from '../src/core/sha256';
import {SymbianDrives} from '../src/core/symbian/drives';
import {bitmapRgba,mbmRecord} from '../src/core/symbian/mbm';
import {readSis,SIS_INPUT_LIMIT} from '../src/core/symbian/sis';
import {HdImagePack} from '../src/platform/hd-image-pack';
import {HD_HEADER_BYTES,HD_MAX_FILE_BYTES,HD_MAX_MANIFEST_BYTES} from '../src/platform/hd-pack-format';

const MiB=1024*1024;
const signature=Buffer.from('89504e470d0a1a0a','hex');
const maxFrames=4096,maxOutput=64*MiB,maxExpansion=128*MiB;
const usage=[
  'node --import tsx tools/symbian-hd.ts extract 软件.sisx --out 新目录 [--options 1,2|none]',
  'node --import tsx tools/symbian-hd.ts prepare 软件.sisx --edited 编辑目录 --factor 2 --out 新目录 [--options 1,2|none]',
].join('\n');

async function localFile(path:string,limit:number){
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const info=await file.stat(),size=info.size;
    if(!info.isFile()||!size||size>limit)throw Error('需要非空本地普通文件，大小不能超过 '+limit+' 字节');
    // Read at most the checked size, even if the input grows concurrently.
    const bytes=Buffer.alloc(size);
    for(let at=0;at<size;){
      const {bytesRead}=await file.read(bytes,at,size-at,at);
      if(!bytesRead)throw Error('读取期间文件已更改');
      at+=bytesRead;
    }
    return bytes;
  }finally{await file.close();}
}

function chunk(name:string,data:Uint8Array=Buffer.alloc(0)){
  const out=Buffer.alloc(data.length+12);
  out.writeUInt32BE(data.length);
  out.write(name,4,'ascii');
  out.set(data,8);
  out.writeUInt32BE(crc32(out.subarray(4,-4)),out.length-4);
  return out;
}

function png(width:number,height:number,pixels:Uint8Array){
  const header=Buffer.alloc(13);
  header.writeUInt32BE(width);header.writeUInt32BE(height,4);
  header.set([8,6],8);
  const pitch=width*4;
  const rows=Buffer.alloc((pitch+1)*height);
  for(let y=0;y<height;y++)rows.set(pixels.subarray(y*pitch,(y+1)*pitch),y*(pitch+1)+1);
  return Buffer.concat([signature,chunk('IHDR',header),chunk('IDAT',deflateSync(rows)),chunk('IEND')]);
}

// Editing contract: ordinary non-interlaced 8-bit RGB or RGBA. Check lengths,
// CRCs and filtered row sizes before handing the files to package:hd.
function checkPng(bytes:Buffer,width:number,height:number){
  if(bytes.length<45||!bytes.subarray(0,8).equals(signature)||bytes.readUInt32BE(8)!==13||
     bytes.toString('latin1',12,16)!=='IHDR'||bytes.readUInt32BE(16)!==width||bytes.readUInt32BE(20)!==height)
    throw Error('高清 PNG 尺寸或文件头不符，要求 '+width+'×'+height);
  if(bytes[24]!==8||![2,6].includes(bytes[25])||bytes[26]||bytes[27]||bytes[28])
    throw Error('请导出非隔行的 8 位 RGB 或 RGBA PNG');
  const parts:Buffer[]=[];
  let end=false;
  for(let at=8;at<bytes.length;){
    if(at+12>bytes.length)throw Error('PNG 区块截断');
    const size=bytes.readUInt32BE(at),next=at+12+size;
    const type=bytes.toString('latin1',at+4,at+8);
    if(next>bytes.length||crc32(bytes.subarray(at+4,next-4))!==bytes.readUInt32BE(next-4))
      throw Error('PNG 区块校验失败');
    if(type==='IDAT')parts.push(bytes.subarray(at+8,next-4));
    else if(type==='IEND'){
      if(size||next!==bytes.length)throw Error('PNG 结尾无效');
      end=true;
    }else if(at!==8&&type!=='PLTE'&&!(bytes[at+4]&32))throw Error('PNG 包含未知关键区块');
    at=next;
  }
  if(!end||!parts.length)throw Error('PNG 缺少像素或结尾');
  const pitch=width*(bytes[25]===6?4:3)+1;
  const rows=inflateSync(Buffer.concat(parts),{maxOutputLength:pitch*height});
  if(rows.length!==pitch*height)throw Error('PNG 扫描行长度不符');
  for(let y=0;y<height;y++)if(rows[y*pitch]>4)throw Error('PNG 滤波类型无效');
}

type Source={
  sourceEncoding:'rgba8';sourceSha256:string;sourceWidth:number;sourceHeight:number;
  region:[number,number,number,number];atlas:true;
};
type RecordSource={path:string;index:number;mode:number};
type Entry=Source&{original:string;records:RecordSource[]};
type Files=Map<string,Buffer>;

// Limit the directory before iterating. mbmRecord validates the file-store
// identifiers, every record offset, the layout and compression separately.
function frameCount(bytes:Uint8Array){
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
  const table=bytes.length>=24?view.getUint32(16,true):0;
  if(table<20||table+4>bytes.length)throw Error('MBM 目录偏移无效');
  const count=view.getUint32(table,true);
  if(!count||table+4+count*4>bytes.length)throw Error('MBM 目录长度无效');
  return count;
}

async function scan(path:string,selectedOptions:number[]|undefined,originals?:Files){
  const bytes=await localFile(path,SIS_INPUT_LIMIT);
  const gameSha256=await sha256Hex(bytes);
  const pkg=await readSis(bytes,{selectedOptions});
  const drives=new SymbianDrives(pkg);
  const sources=new Map<string,Entry>();
  let frames=0,expanded=0,output=0;
  for(const file of pkg.files){
    if(file.operation!==1||file.conditional&&file.condition!=='match')continue;
    const mounted=drives.stat(file.path);
    if(!mounted.readOnly)continue;
    const data=file.bytes;
    const view=new DataView(data.buffer,data.byteOffset,data.length);
    if(!/\.mbm$/i.test(file.path)&&!(data.length>=8&&view.getUint32(0,true)===0x10000037&&view.getUint32(4,true)===0x10000042))continue;
    const count=frameCount(data);
    frames+=count;
    if(frames>maxFrames)throw Error('MBM 位图总数超过 '+maxFrames);
    for(let index=0;index<count;index++){
      const frame=mbmRecord(data,index);
      const {width,height,mode}=frame;
      if(width>2048||height>2048)throw Error('高清原图边长超过 2048');
      expanded+=(frame.stride+width*4)*height;
      if(expanded>maxExpansion)throw Error('MBM 展开总量超过 128 MiB');
      const {rgba}=bitmapRgba(frame,frame.decode());
      // Same view as identifyRgba. Dimensions are matched separately there.
      const sourceSha256=await sha256Hex(rgba);
      const name=sourceSha256+'-'+width+'x'+height+'.png';
      const record={path:mounted.path,index,mode};
      const prior=sources.get(name);
      if(prior){prior.records.push(record);continue;}
      const original='originals/'+name;
      sources.set(name,{sourceEncoding:'rgba8',sourceSha256,sourceWidth:width,sourceHeight:height,
        region:[0,0,width,height],atlas:true,original,records:[record]});
      if(originals){
        const raw=png(width,height,rgba);
        output+=raw.length;
        if(output>maxOutput)throw Error('原图 PNG 总量超过 64 MiB');
        originals.set(original,raw);
      }
    }
  }
  if(!frames)throw Error('当前安装选项中没有可提取的 MBM 位图');
  return {version:1,gameSha256,language:pkg.language,selectedOptions,frames,
    warnings:drives.warnings,entries:Array.from(sources.values())};
}

async function prepare(inventory:Awaited<ReturnType<typeof scan>>,edited:string,factor:number,files:Files){
  if(!(await lstat(edited)).isDirectory())throw Error('编辑目录无效');
  const names=new Set<string>();
  for await(const file of await opendir(edited)){
    if(!file.isFile()||!file.name.endsWith('.png'))throw Error('编辑目录只接受普通 PNG 文件');
    names.add(file.name);
    if(names.size>512)throw Error('高清包条目超过 512');
  }
  if(!names.size)throw Error('编辑目录没有 PNG 文件');
  const entries=[];
  let total=0,decoded=0;
  for(const {original,records,...source} of inventory.entries){
    const name=basename(original);
    if(!names.delete(name))continue;
    const width=source.sourceWidth*factor,height=source.sourceHeight*factor;
    decoded+=width*height*4;
    if(width>4096||height>4096||decoded>64*MiB)throw Error('高清 PNG 边长超过 4096 或解码量超过 64 MiB');
    const raw=await localFile(join(edited,name),2*MiB);
    total+=raw.length;
    if(total>HD_MAX_FILE_BYTES)throw Error('高清包超过 32 MiB');
    checkPng(raw,width,height);
    const sha256=await sha256Hex(raw),file=sha256+'.png';
    files.set(file,raw);
    entries.push({...source,file,sha256,bytes:raw.length});
  }
  if(names.size)throw Error('有编辑图无法匹配这份安装包和组件选择');
  const manifest={version:1,gameSha256:inventory.gameSha256,factor,entries};
  // Reuse runtime validation (including source hashes with conflicting dimensions).
  new HdImagePack(manifest,{gameSha256:inventory.gameSha256,baseUrl:'file:///',
    decodeImage:async()=>{throw Error('离线检查不需要解码器');}}).dispose();
  const hash='0'.repeat(64);
  const bundle={format:'png-concat-v1',file:hash+'.bin',sha256:hash,bytes:total};
  const size=Buffer.byteLength(JSON.stringify({...manifest,bundle}));
  if(size>HD_MAX_MANIFEST_BYTES||HD_HEADER_BYTES+size+total>HD_MAX_FILE_BYTES)
    throw Error('高清包索引或总大小超限');
  return manifest;
}

export async function symbianHd(args:string[],out:(s:string)=>void=console.log){
  const {positionals,values}=parseArgs({args,allowPositionals:true,options:{
    out:{type:'string'},edited:{type:'string'},factor:{type:'string'},options:{type:'string'},
    help:{type:'boolean',short:'h'},
  }});
  if(values.help){out(usage);return;}
  const [command,input]=positionals,extract=command==='extract';
  if(positionals.length!==2||!values.out||!input||(!extract&&command!=='prepare')||
    (extract?(values.edited!==undefined||values.factor!==undefined):(!values.edited||!/^([234])$/.test(values.factor??''))))
    throw Error(usage);
  const options=values.options;
  if(options!==undefined&&options!=='none'&&!/^[1-9]\d*(,[1-9]\d*)*$/.test(options))throw Error('组件编号无效');
  const selected=options===undefined?undefined:options==='none'?[]:options.split(',').map(Number);
  const files:Files=new Map();
  const inventory=await scan(input,selected,extract?files:undefined);
  const result=extract?inventory:await prepare(inventory,values.edited!,Number(values.factor),files);
  const index=extract?'inventory.json':'manifest.json';
  const dest=resolve(values.out);
  if(await realpath(dirname(dest))!==dirname(dest))throw Error('输出目录的父路径不能包含符号链接');
  // mkdir without recursive fails for any existing file, directory or link.
  // An interrupted write cannot leave an apparently complete index.
  await mkdir(dest,{mode:0o700});
  if(extract){
    await mkdir(join(dest,'originals'),{mode:0o700});
    await mkdir(join(dest,'edited'),{mode:0o700});
  }
  for(const [name,bytes] of files)await writeFile(join(dest,name),bytes,{mode:0o600,flag:'wx'});
  await writeFile(join(dest,index),JSON.stringify(result,null,2)+'\n',{mode:0o600,flag:'wx'});
  out(JSON.stringify({gameSha256:result.gameSha256,frames:inventory.frames,entries:result.entries.length,index}));
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{await symbianHd(process.argv.slice(2));}
  catch(error){
    const msg=error instanceof Error?error.message:String(error);
    console.error(msg.replace(/[\x00-\x09\x0b-\x1f\x7f]/g,' ').slice(0,512));
    process.exitCode=1;
  }
}
