import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,readFile,readdir,realpath,rm,symlink,truncate,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test,{type TestContext} from 'node:test';
import {crc32,inflateSync} from 'node:zlib';
import {HdImagePack,identifyRgba} from '../src/platform/hd-image-pack';
import {array,description,field,install,sample,str,word} from './fixtures/symbian';
import {symbianHd} from '../tools/symbian-hd';

const sha=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
const words=(...values:number[])=>Buffer.concat(values.map(word));
function frame(w:number,h:number,bytes:number[],color=2,compression=0,bits=32){
  return Buffer.concat([words(40+bytes.length,40,w,h,0,0,bits,color,0,compression),Buffer.from(bytes)]);
}
function mbm(...records:Buffer[]){
  let offset=20;
  const positions=records.map(item=>{const start=offset;offset+=item.length;return start;});
  return Buffer.concat([words(0x10000037,0x10000042,0,0x47396439,offset),...records,words(records.length,...positions)]);
}

// Entirely synthetic pixels. Keep nonzero RGB under zero alpha to distinguish
// raw straight-alpha MBM rows from a browser canvas round trip.
const logo=frame(1,2,[30,20,10,128,3,2,1,0]);
const rgba=Uint8Array.of(10,20,30,128,1,2,3,0);
const pixel=frame(1,1,[3,2,1,255]);
const tile=frame(2,2,[3,30,20,10,255],2,6);
const sis=(app:Buffer<ArrayBuffer>,path='!:/resource/apps/tiles.MBM')=>sample({path,app});

async function setup(t:TestContext,bytes:Buffer){
  const root=await mkdtemp(join(await realpath(tmpdir()),'s60-hd-test-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const input=join(root,'sample.sisx'),art=join(root,'work'),pack=join(root,'pack'),edited=join(art,'edited');
  await writeFile(input,bytes);
  const invoke=(...args:string[])=>symbianHd(args,()=>{});
  const extract=async (dest=art,...options:string[])=>{
    await invoke('extract',input,'--out',dest,...options);
    return JSON.parse(await readFile(join(dest,'inventory.json'),'utf8'));
  };
  const prepare=async (factor='2',dest=pack)=>{
    await invoke('prepare',input,'--edited',edited,'--factor',factor,'--out',dest);
    return JSON.parse(await readFile(join(dest,'manifest.json'),'utf8'));
  };
  return {root,input,art,pack,edited,invoke,extract,prepare};
}

function pngRows(raw:Buffer,width:number,height:number){
  assert.equal(raw.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  assert.equal(raw.readUInt32BE(16),width);
  assert.equal(raw.readUInt32BE(20),height);
  assert.deepEqual([...raw.subarray(24,29)],[8,6,0,0,0]);
  const rows=[];
  for(let p=8;p<raw.length;){
    const end=p+8+raw.readUInt32BE(p);
    assert.equal(raw.readUInt32BE(end),crc32(raw.subarray(p+4,end)));
    if(raw.toString('ascii',p+4,p+8)==='IDAT')rows.push(raw.subarray(p+8,end));
    p=end+4;
  }
  return [...inflateSync(Buffer.concat(rows))];
}

test('SIS MBM extraction deduplicates decoded pixels, keeps alpha, masks, dimensions and provenance',async t=>{
  const mask=frame(2,1,[254,0,170,1,0],0,1,8);
  const padded=frame(1,1,[0,248,17,42],1,0,16);
  const compressed=frame(1,1,[1,0,248],1,3,16);
  const bytes=sis(mbm(logo,logo,mask,padded,compressed,frame(2,1,[30,20,10,128,3,2,1,0])),'!:/resource/data.bin');
  const {art,extract}=await setup(t,bytes);
  const inv=await extract();
  assert.equal(inv.gameSha256,sha(bytes));
  assert.equal(inv.frames,6);
  assert.equal(inv.entries.length,4);
  assert.equal((await readdir(join(art,'originals'))).length,4);
  const [first,gray,red,wide]=inv.entries;
  assert.equal(first.sourceEncoding,'rgba8');
  assert.equal(first.sourceSha256,sha(rgba));
  assert.equal(first.sourceWidth,1);
  assert.equal(first.sourceHeight,2);
  assert.equal(first.atlas,true);
  assert.deepEqual(first.region,[0,0,1,2]);
  assert.deepEqual(first.records,[0,1].map(index=>({path:'C:\\resource\\data.bin',index,mode:12})));
  assert.equal(wide.sourceSha256,first.sourceSha256);
  assert.notEqual(wide.original,first.original);
  const original=await readFile(join(art,first.original));
  assert.notEqual(first.sourceSha256,sha(original));
  assert.deepEqual(pngRows(original,1,2),[0,10,20,30,128,0,1,2,3,0]);
  assert.deepEqual(pngRows(await readFile(join(art,gray.original)),2,1),[0,0,0,0,255,170,170,170,255]);
  assert.equal(red.records.length,2);
  assert.deepEqual(pngRows(await readFile(join(art,red.original)),1,1),[0,255,0,0,255]);
});

test('selected SIS options and mounted aliases match the virtual drive',async t=>{
  const app=mbm(logo);
  const bytes=sample({app,path:'!:/resource/original.mbm',
    options:field(16,array(33,field(33,array(1,str('Extra'),str('附加'))))),
    additional:[field(26,field(29,word(14),word(1)),
      install([description('E:/resource/alias.mbm',0,app)]),array(27))]});
  const {root,extract}=await setup(t,bytes);
  const a=await extract(),b=await extract(join(root,'with'),'--options','1');
  const none=await extract(join(root,'without'),'--options','none');
  assert.equal(a.frames,1);
  assert.deepEqual(none.selectedOptions,[]);
  assert.equal(none.frames,1);
  assert.equal(b.frames,2);
  assert.equal(b.entries.length,1);
  assert.equal(b.entries[0].records[1].path,'E:\\resource\\alias.mbm');
  assert.equal(a.gameSha256,b.gameSha256);
});

test('prepared whole-image manifest uses raw RGBA identity and a content-hash PNG for package:hd',async t=>{
  const bytes=sis(mbm(pixel,tile,logo));
  const {art,edited,pack,extract,prepare}=await setup(t,bytes);
  const [source,large]=(await extract()).entries;
  const png=await readFile(join(art,large.original));
  await writeFile(join(edited,source.original.slice('originals/'.length)),png);
  const manifest=await prepare();
  const file=sha(png)+'.png';
  assert.deepEqual((await readdir(pack)).sort(),[file,'manifest.json'].sort());
  assert.deepEqual(await readFile(join(pack,file)),png);
  assert.deepEqual(manifest,{version:1,gameSha256:sha(bytes),factor:2,entries:[{
    sourceEncoding:'rgba8',sourceSha256:sha(Uint8Array.of(1,2,3,255)),sourceWidth:1,sourceHeight:1,
    region:[0,0,1,1],atlas:true,file,sha256:sha(png),bytes:png.length,
  }]});
  const textures=new HdImagePack(manifest,{gameSha256:sha(bytes),baseUrl:'file:///',
    readBytes:async()=>png,decodeImage:async()=>({width:2,height:2,close(){}} as ImageBitmap)});
  const key=await identifyRgba(textures,Uint8Array.of(1,2,3,255),1,1);
  assert.equal(key,'rgba8:'+source.sourceSha256);
  assert.equal(await identifyRgba(textures,Uint8Array.of(1,2,3,254),1,1),null);
  assert.ok(await textures.load(new Set([key])));
  assert.equal(textures.get(key,[0,0,1,1]).factor,2);
  textures.dispose();
});

test('wrong size, broken CRC, unrecognized edits and symlinks cannot create a pack',async t=>{
  const {root,input,art,edited,pack,extract,prepare}=await setup(t,sis(mbm(pixel,tile)));
  const [small,big]=(await extract()).entries;
  const name=join(edited,small.original.slice('originals/'.length));
  await writeFile(name,await readFile(join(art,small.original)));
  await assert.rejects(prepare(),/尺寸/);
  const bad=await readFile(join(art,big.original));
  bad[bad.length-1]^=1;await writeFile(name,bad);
  await assert.rejects(prepare(),/校验/);
  await writeFile(name,await readFile(join(art,big.original)));
  await writeFile(join(edited,'unknown.png'),bad);
  await assert.rejects(prepare(),/匹配/);
  await symlink(input,join(edited,'link.png'));
  await assert.rejects(prepare(),/普通 PNG/);
  assert.ok(!(await readdir(root)).includes('pack'));
  await assert.rejects(prepare('5'),/factor/);
  await assert.rejects(readFile(join(pack,'manifest.json')),/ENOENT/);
});

test('extract refuses traversal, malformed or oversized inputs and existing or linked output directories',async t=>{
  const {root,art,input,extract}=await setup(t,sis(mbm(pixel)));
  await mkdir(art);
  await writeFile(join(art,'inventory.json'),'kept');
  await assert.rejects(extract(),/EEXIST/);
  assert.equal(await readFile(join(art,'inventory.json'),'utf8'),'kept');
  const link=join(root,'link');
  await symlink(art,link,'dir');
  await assert.rejects(extract(link),/EEXIST/);
  await assert.rejects(extract(join(link,'child')),/符号链接/);
  const dest=join(root,'no-output');
  for(const [bytes,pattern] of [
    [sis(mbm(pixel),'!:/../escape.mbm'),/路径/],
    [sis(mbm(frame(2049,1,[]))),/2048/],
    [sis(mbm(frame(1,1,[255],2,6))),/MBM/],
    [sis(mbm(...Array(4097).fill(pixel))),/4096/],
    [sis(Buffer.alloc(64)),/MBM/],
    [sample(),/没有可提取/],
  ] as const){
    await writeFile(input,bytes);
    await assert.rejects(extract(dest),pattern);
  }
  await truncate(input,64*1024*1024+1);
  await assert.rejects(extract(dest),/大小/);
  assert.ok(!(await readdir(root)).includes('no-output'));
});
