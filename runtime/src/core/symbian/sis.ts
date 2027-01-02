// Read-only Symbian OS 9 SIS inspection. Field IDs follow Swi::Sis::TFieldType
// (installationservices/swi/inc/swi/sisfieldtypes.h in the Symbian sources).
// No signature verification or installer actions. Only a bounded subset of
// numeric conditions is interpreted against the supplied virtual device.
import {isoDate,sisCertificates,type SisCertificate} from './sis-certificate';
import {SymbianDrives} from './drives';
export type {SisCertificate} from './sis-certificate';
const MiB = 1024 * 1024;
export const SIS_INPUT_LIMIT = 64 * MiB;
// HALData::EMachineUid for Nokia 6120 classic / 6121 classic (S60 3rd FP1).
// https://www.cnblogs.com/candyboy/archive/2010/04/18/1714731.html
export const S60_MACHINE_UID=0x20002d7e;
export const S60_MANUFACTURER=2; // HALData::EManufacturer_Nokia, hal_data.h
const MAX_CONTROLLER = 8 * MiB, MAX_OUTPUT = 128 * MiB;
const MAX_ITEMS = 4096;
const enum T {
  String=1, Array=2, Compressed=3, Version=4, VersionRange=5, Date=6, Time=7, DateTime=8, Uid=9, Language=11,
  Contents=12, Controller=13, Info=14, Languages=15, Options=16, Prerequisites=17, Dependency=18,
  CertificateChain=22, Description=24, Hash=25,
  If=26, ElseIf=27, Install=28, Expression=29, Data=30, Unit=31, File=32, Option=33,
  Signature=36, Blob=37, Algorithm=38, SignatureChain=39, DataIndex=40, Capabilities=41,
}

export interface SisFile {
  path: string;
  index: number;
  operation: number;
  bytes: Uint8Array;
  /** One of several possible install choices. Never apply them all as a manifest. */
  conditional?: true;
  condition?: 'match' | 'skip' | 'unknown';
  /** An explicit matching LANG = language-code branch, not a fallback. */
  languageVariant?: true;
}
export interface SisOption {
  /** One-based EPrimTypeOption number, independent of the localized label. */
  readonly id: number;
  readonly label: string;
}
export interface SisSignature {
  readonly signatureCount:number;
  readonly certificates:readonly SisCertificate[];
}
export interface SisDependency {
  readonly kind:'platform'|'package';
  readonly uid:number;
  readonly name?:string;
  readonly from?:string;
  readonly to?:string;
}
export interface SisDisplayCondition {
  readonly axis:'width'|'height';
  readonly operator:string;
  readonly value:number;
}
export interface SisPackage {
  uid: number;
  name: string;
  vendor: string;
  version: string;
  language?: number;
  /** Controller language codes in original order. */
  readonly languages?:readonly number[];
  /** UTC creation time from SISInfo, not a release date. */
  readonly createdAt?:string;
  /** Unverified, one entry per signature chain. Undefined if unreadable. */
  readonly signatures?:readonly SisSignature[];
  readonly dependencies?:readonly SisDependency[];
  /** Comparisons in installer expressions, not a screen requirement. */
  readonly displayConditions?:readonly SisDisplayCondition[];
  /** Original distribution wrapper, only when the mounted package is its sole application. */
  readonly outerPackage?:SisPackage;
  readonly options?: readonly SisOption[];
  /** Unmounted language pair for AppUi lookup only. Does not select an option. */
  readonly viewOption?:readonly SisFile[];
  files: SisFile[];
  warnings: string[];
}
export interface SisDevice {
  /** A Symbian TLanguage value. Default to ELangPrcChinese, then ELangEnglish. */
  language?: number;
  width?: number;
  height?: number;
  /** One-based option IDs. Omission leaves choices undecided; [] explicitly declines all. */
  selectedOptions?: readonly number[];
}

function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error('SIS ' + reason);
}

const utf16 = new TextDecoder('utf-16le', {fatal:true});

class Cursor {
  private readonly view: DataView;
  private pos = 0;

  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  get remaining() { return this.bytes.length - this.pos; }
  get literal(){return this.remaining===8?{op:this.peek(),value:this.view.getInt32(this.pos+4,true)}:undefined;}
  done() { check(this.remaining === 0, '字段包含多余数据'); }

  peek() {
    check(this.remaining >= 4, '字段截断');
    return this.view.getUint32(this.pos,true);
  }
  word() {
    const n = this.peek();
    this.pos += 4;
    return n;
  }
  size() {
    const n = this.word();
    check(this.word() === 0, '长度超过上限');
    return n;
  }
  take(n: number) {
    check(n <= this.remaining, '字段越界');
    this.pos += n;
    return this.bytes.subarray(this.pos - n, this.pos);
  }

  private value() {
    let n = this.word();
    if (n >= 0x80000000) {
      check(this.word() === 0, '扩展字段超过上限');
      n &= 0x7fffffff;
    }
    const body = this.take(n);
    this.take((-n) & 3);
    return new Cursor(body);
  }
  field(type: T) {
    check(this.word() === type, '字段类型错误，预期 ' + type);
    return this.value();
  }
  // Arrays carry one type for the entire array. Each item starts at its length.
  array(type: T) {
    const src = this.field(T.Array);
    check(src.word() === type, '数组类型错误，预期 ' + type);
    const items: Cursor[] = [];
    while (src.remaining) {
      check(items.length < MAX_ITEMS, '数组过长');
      items.push(src.value());
    }
    return items;
  }
  fields(required: T[], optional?: T, extra?:(type:number,field:Cursor)=>void) {
    const found = new Map<T,Cursor>();
    let count = 0;
    while (this.remaining) {
      check(++count <= MAX_ITEMS, '字段过多');
      const type = this.word(), value = this.value();
      if (required.includes(type) || type===optional) {
        check(!found.has(type), '重复字段 ' + type);
        found.set(type,value);
      }else extra?.(type,value);
    }
    const fields = required.map(type => {
      const item = found.get(type);
      check(item, '缺少字段 ' + type);
      return item;
    });
    if (optional!==undefined && found.has(optional)) fields.push(found.get(optional)!);
    return fields;
  }
  string() {
    check(this.remaining <= 8192 && !(this.remaining % 2), '字符串长度无效');
    return utf16.decode(this.take(this.remaining));
  }
}

async function unpack(field: Cursor, limit: number) {
  const algorithm = field.word(), size = field.size();
  check(size <= limit, '解压大小超过上限');
  const payload = field.take(field.remaining);
  if (!algorithm) {
    check(payload.length === size, '原始大小不匹配');
    return payload;
  }
  check(algorithm === 1, '不支持的压缩方法 ' + algorithm);
  const input = new Blob([payload.slice()]).stream();
  const reader = input.pipeThrough(new DecompressionStream('deflate')).getReader();
  // Do not preallocate according to an untrusted size or collect unbounded output.
  let written = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      written += chunk.value.length;
      check(written <= size, '解压数据超过声明大小');
      chunks.push(chunk.value);
    }
  } catch (error) {
    await reader.cancel().catch(()=>{});
    throw new Error('SIS 解压失败', {cause:error});
  } finally {
    reader.releaseLock();
  }
  check(written === size, '解压大小不匹配');
  const output = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) { output.set(chunk,at); at += chunk.length; }
  return output;
}

function createdAt(field:Cursor){
  if(!field.remaining)return;
  try{
    const date=field.field(T.Date),time=field.field(T.Time);
    const [lo,hi,month,day]=date.take(4),[h,m,s]=time.take(3);
    date.done();time.done();field.done();
    // SISDate uses the C tm_mon convention, but tm_mday starts at one.
    return isoDate(lo+hi*256,month+1,day,h,m,s);
  }catch{return;}
}

function dependencies(field:Cursor,preferred:number){
  const result:SisDependency[]=[];
  if(!field.remaining)return result;
  function version(range:Cursor){
    const v=range.field(T.Version),parts=[v.word(),v.word(),v.word()];
    v.done();
    return parts.map(value=>value===0xffffffff?'*':value).join('.');
  }
  for(const kind of ['platform','package'] as const){
    for(const item of field.array(T.Dependency)){
      const id=item.field(T.Uid),uid=id.word();
      id.done();
      const range=item.field(T.VersionRange);
      const from=version(range),to=range.remaining?version(range):undefined;
      range.done();
      const names=item.array(T.String).map(value=>value.string());
      item.done();
      result.push({kind,uid,name:names[preferred]||names[0]||undefined,from,to});
    }
  }
  field.done();
  return result;
}

function signature(chain:Cursor,warnings:Set<string>):SisSignature{
  const signatures=chain.array(T.Signature);
  for(const item of signatures){
    item.field(T.Algorithm);
    check(item.field(T.Blob).remaining>0,'空签名');
    item.done();
  }
  const signatureCount=signatures.length;
  check(signatureCount>0,'空签名列表');
  try{
    const certs=chain.field(T.CertificateChain),blob=certs.field(T.Blob);
    chain.done();certs.done();
    return {signatureCount,certificates:sisCertificates(blob.take(blob.remaining))};
  }catch{
    warnings.add('无法读取签名证书信息。');
    return {signatureCount,certificates:[]};
  }
}

function metadata(info: Cursor, languages: Cursor, supported: Cursor|undefined, expected: number|undefined, requested=31) {
  const uidField = info.field(T.Uid), uid = uidField.word();
  uidField.done();
  check(expected===undefined||uid===expected, '包头和控制器的 UID 不一致');
  const uniqueVendor = info.field(T.String).string();
  const names = info.array(T.String).map(item=>item.string());
  const vendors = info.array(T.String).map(item=>item.string());
  const v = info.field(T.Version), version = [v.word(), v.word(), v.word()].join('.');
  v.done();
  const time=createdAt(info.field(T.DateTime));
  info.take(2); // Install type and flags.
  info.done();
  const ids = languages.array(T.Language).map(lang=>{
    const id = lang.word();
    lang.done();
    return id;
  });
  languages.done();
  check(names.length > 0 && names.length === ids.length, '语言与包名数量不符');
  const language = ids.includes(requested) ? requested : ids.includes(1) ? 1 : ids[0];
  const preferred = ids.indexOf(language);
  // SISSupportedOptions contains one SISSupportedOption per checkbox, each
  // with one label per controller language. Labels never select a branch.
  const options = supported?.remaining ? supported.array(T.Option).map((item,i)=>{
    const labels = item.array(T.String).map(label=>label.string());
    item.done();
    check(labels.length===ids.length,'语言与选项名称数量不符');
    return {id:i+1,label:labels[preferred] || labels[0] || String(i+1)};
  }) : [];
  supported?.done();
  return {uid,language,languages:ids,createdAt:time,name:names[preferred] || names[0],
    vendor:vendors[preferred] || vendors[0] || uniqueVendor,version,options};
}

// Swi::Sis::TOperator (sisfieldtypes.h), KVariableLanguage (sisexpression.h)
// and HALData::EDisplayXPixels / EDisplayYPixels. Unknown does not mean false:
// an unevaluated condition must never silently select an ELSE branch.
type Condition = NonNullable<SisFile['condition']>;
function condition(expression:Cursor, variables:Map<number,number>, options:Set<number>|undefined, optionCount:number,
                   display:Map<string,SisDisplayCondition>,uid:number):{state:Condition;language?:boolean;option?:number} {
  let count = 0,language=false;
  const literal=expression.literal;
  let option=literal?.op===14?literal.value:undefined;
  function evaluate(node:Cursor, depth:number):number|undefined {
    if (depth>=32 || ++count>256 || node.remaining<8) return;
    const op = node.word(), value = node.word()|0;
    if (!node.remaining) {
      if (op === 16) return value;
      if (op === 15) return variables.get(value);
      if (op === 14 && options && value>0 && value<=optionCount) return Number(options.has(value));
      return;
    }
    // EFuncExists is limited to virtual drive presence and ROM platform markers.
    // Never inspect files in a host directory, private save or shared card.
    if(op===10){
      const path=node.field(T.String).string();
      if(node.remaining)return;
      // RFs can only mount C, D, E and Z. Malformed paths stay unknown.
      if(path.length<=256&&/^[a-z]:[\\/][^:*?"<>\x00-\x1f|]+$/i.test(path)&&
        !/^[cdez]/i.test(path)&&path.slice(3).split(/[\\/]/).every(p=>!!p&&!/[. ]$/.test(p)))return 0;
      const marker=/^z:[\\/]system[\\/]install[\\/]series60v(3\.[12]|5\.[0-3])\.sis$/i.exec(path);
      return marker?Number(marker[1]===SymbianDrives.platformVersion):undefined;
    }
    if(op===12){ // PACKAGE(uid), the device registry before this installation.
      const arg=node.field(T.Expression).literal;
      if(node.remaining||arg?.op!==16)return;
      const id=arg.value>>>0;
      if(id===0x101f7961||id===0x102032be||id===S60_MACHINE_UID)return 1;
      // Each package runs on an isolated fresh install, even on save restore.
      if(id===0x102752ae||id===0x1028315f||id===uid)return 0;
      return;
    }
    if (op<1 || op>9) return;
    const left=node.field(T.Expression),l=left.literal;
    const a=evaluate(left,depth+1);
    if (op===9) return a===undefined||node.remaining ? undefined : Number(!a);
    const right=node.field(T.Expression),r=right.literal;
    const b=evaluate(right,depth+1);
    // A bare OPTIONn or OPTIONn = 1 can describe an independent language pack.
    // Do not infer a choice from labels, compound conditions or defaults.
    if(!depth&&op===1&&!node.remaining){
      if(l?.op===14&&r?.op===16&&r.value===1)option=l.value;
      if(r?.op===14&&l?.op===16&&l.value===1)option=r.value;
    }
    if (a===undefined||b===undefined || node.remaining) return;
    if(op<=6&&l&&r&&((l.op===15&&r.op===16)||(l.op===16&&r.op===15))){
      const id=l.op===15?l.value:r.value,value=l.op===15?r.value:l.value;
      if(!depth&&op===1&&id===0x1000)language=true;
      const operator=(l.op===15?['','=','!=','>','<','>=','<=']:['','=','!=','<','>','<=','>='])[op];
      if((id===31||id===32)&&display.size<MAX_ITEMS)
        display.set(id+operator+value,{axis:id===31?'width':'height',operator,value});
    }
    switch (op) {
      case 1: return Number(a===b);
      case 2: return Number(a!==b);
      case 3: return Number(a>b);
      case 4: return Number(a<b);
      case 5: return Number(a>=b);
      case 6: return Number(a<=b);
      case 7: return Number(!!a && !!b);
      case 8: return Number(!!a || !!b);
    }
  }
  try {
    const result = evaluate(expression,0);
    return {state:result===undefined?'unknown':result?'match':'skip',language,option};
  } catch {
    // Malformed nested expression. Retain the static inventory without
    // interpreting it. The enclosing install block still has strict bounds.
    return {state:'unknown'};
  }
}

function description(field: Cursor) {
  const path = field.field(T.String).string();
  field.field(T.String); // MIME type
  if (field.peek() === T.Capabilities) field.field(T.Capabilities);
  field.field(T.Hash);
  const operation = field.word();
  field.word(); // Operation options.
  field.size(); // Compressed length.
  const size = field.size(), index = field.word();
  field.done();
  check(!/[\x00-\x1f]/.test(path) && !path.split(/[\\/]/).some(p=>p === '..' || p === '.'), '文件路径无效');
  return {path, operation, size, index};
}

/** Read an installation without running its actions or combining controllers. */
export async function readSis(bytes: Uint8Array, device:SisDevice={}): Promise<SisPackage> {
  check(bytes.length >= 24 && bytes.length <= SIS_INPUT_LIMIT, '文件大小无效');
  const source = new Cursor(new Uint8Array(bytes));
  check(source.word() === 0x10201a7a, '仅支持 Symbian OS 9.x 格式');
  source.word();
  const packageUid = source.word();
  source.word();
  const [packed, data] = source.field(T.Contents).fields([T.Compressed,T.Data]);
  const warnings = new Set<string>();
  if(source.remaining){
    // Downloaders sometimes append NUL padding, an ASCII distribution tag or
    // a closing MIME boundary after SISContents. Keep all inner sizes exact.
    const trailer=source.take(source.remaining);
    check(trailer.length<=4096&&trailer.every(b=>b===0||b===9||b===10||b===13||(b>=32&&b<=126)),
      '字段包含多余数据');
    warnings.add('已忽略安装包末尾的 '+trailer.length+' 字节附加数据。');
  }
  const decoded = new Cursor(await unpack(packed, MAX_CONTROLLER));
  const root=decoded.field(T.Controller),units=data.array(T.Unit);
  decoded.done();
  data.done();
  const budget={bytes:MAX_OUTPUT,blocks:MAX_ITEMS,files:MAX_ITEMS};
  const outer=await readController(root,units,device,budget,warnings,0,packageUid);
  const {pkg,embedded,hasConditions}=outer;
  if(!embedded.length)return pkg;
  if(embedded.length===1&&!hasConditions&&!pkg.options?.length&&pkg.files.every(file=>
    file.operation===1&&!/\.(exe|dll|sisx?)$/i.test(file.path))){
    // A distribution wrapper may consist only of channel data and one
    // embedded installer. Child indices are relative to the parent's unit.
    // Require one registered, directly installed EXE. Never promote a
    // setup action or guess between two applications.
    try{
      const child=await readController(embedded[0],units,device,budget,new Set(),outer.unitIndex);
      const inner=child.pkg;
      if(!child.embedded.length&&child.unitIndex!==outer.unitIndex){
        const drives=new SymbianDrives(inner);
        const entry=drives.mainExecutable;
        if(entry&&drives.applications.size===1&&inner.files.some(file=>
          file.operation===1&&(!file.conditional||file.condition==='match')&&
          file.path.replace(/^!/,'C').replaceAll('/','\\').toLowerCase()===entry.toLowerCase())){
          return {...inner,outerPackage:pkg,warnings:[...pkg.warnings,...inner.warnings,
            '已选择唯一注册的内嵌应用，外层安装包文件未挂载。']};
        }
      }
    }catch{
      pkg.warnings.push('内嵌控制器无法独立读取。');
    }
  }
  pkg.warnings.push('包含嵌套安装包，仅列出主包资源。');
  return pkg;
}

async function readController(controller:Cursor,units:Cursor[],device:SisDevice,
    budget:{bytes:number;blocks:number;files:number},warnings:Set<string>,base:number,packageUid?:number){
  const chains:Cursor[]=[];
  let required:Cursor|undefined;
  const [info, languages, install, dataIndex, supported] = controller
    .fields([T.Info,T.Languages,T.Install,T.DataIndex],T.Options,(type,field)=>{
      if(type===T.Prerequisites)required=field;
      if(type===T.SignatureChain&&field.remaining)chains.push(field);
    });
  const meta = metadata(info,languages,supported,packageUid,device.language);
  let prerequisites:SisDependency[]|undefined,signatures:SisSignature[]|undefined;
  try{if(required)prerequisites=dependencies(required,meta.languages.indexOf(meta.language));}
  catch{warnings.add('无法读取安装包依赖。');}
  try{signatures=chains.map(item=>signature(item,warnings));}
  catch{warnings.add('无法读取签名信息。');}
  const variables = new Map([[0x1000,meta.language],[0,S60_MANUFACTURER],[5,S60_MACHINE_UID],
    [31,device.width ?? 240],[32,device.height ?? 320]]);
  // Preserve direct numeric choices for unlabeled manifests.
  const optionCount = meta.options.length || MAX_ITEMS;
  const options = device.selectedOptions && new Set(device.selectedOptions);
  if (options) for (const id of options)
    check(Number.isInteger(id) && id>0 && id<=optionCount,'安装选项编号无效');
  const unitIndex=base+dataIndex.word(),unit=units[unitIndex];
  dataIndex.done();
  check(unit, '包数据单元不存在，暂不支持存根');
  const records = unit.array(T.File);
  unit.done();

  const files: SisFile[] = [], display=new Map<string,SisDisplayCondition>();
  const cache = new Map<number,Uint8Array>();
  const embedded:Cursor[]=[];
  const viewPairs=new Map<number,SisFile[]>();
  let hasConditions = false, unknown = false;
  async function visit(block: Cursor, depth: number, state:Condition,languageVariant=false):Promise<boolean> {
    check(depth < 32 && --budget.blocks>=0, '条件分支过多或嵌套过深');
    const entries=block.array(T.Description);
    for (const entry of entries) {
      const {path,operation,size,index} = description(entry);
      if (operation === 8) continue; // EOpNull has no payload.
      check(--budget.files>=0, '文件过多');
      // Charge every path, even references to an already decoded file. A consumer
      // may copy each alias into a distinct virtual file or inspect it again.
      check(size <= budget.bytes, '文件总大小超过上限');
      let payload = cache.get(index);
      if (!payload) {
        const record = records[index];
        check(record, '文件索引越界');
        payload = await unpack(record.field(T.Compressed),size);
        record.done();
        cache.set(index,payload);
      }
      check(payload.length === size, '文件描述大小不匹配');
      budget.bytes -= size;
      files.push({path,operation,index,bytes:payload,...(depth ? {conditional:true as const,condition:state} : {}),
        ...(languageVariant&&operation===0?{languageVariant:true as const}:{})});
    }
    const nested=block.array(T.Controller),branches=block.array(T.If);
    for(const child of nested)if(embedded.length<2)embedded.push(child);
    for (const branch of branches) {
      hasConditions = true;
      let pending = state;
      async function choice(item:Cursor) {
        const expr = item.field(T.Expression);
        const result=condition(expr,variables,options,optionCount,display,meta.uid);
        const selected = pending==='match' ? result.state : pending;
        if (selected==='match') pending = 'skip';
        if (selected==='unknown') { pending = 'unknown'; unknown = true; }
        const pair=await visit(item.field(T.Install),depth+1,selected,selected==='match'&&result.language);
        if(pair)return result.option;
      }
      const start=files.length,id=await choice(branch),alternatives=branch.array(T.ElseIf);
      // Some installers offer only localized app/registration pairs, with
      // no default resource. Require one independent IF per declared option.
      if(!depth&&!options&&!nested.length&&!alternatives.length&&branches.length===meta.options.length&&
        id&&id>0&&id<=meta.options.length&&files.length===start+2){
        const pair=files.slice(start);
        if(pair.every(f=>f.operation===1&&/\.r\d{2,3}$/i.test(f.path)))viewPairs.set(id,pair);
      }
      for (const alternative of alternatives) {
        await choice(alternative);
        alternative.done();
      }
      branch.done();
    }
    block.done();
    return entries.length===2&&!nested.length&&!branches.length;
  }
  await visit(install,0,'match');
  if (hasConditions) warnings.add(unknown
    ? '清单保留所有条件分支，未确定的条件及其后续备选项将跳过。'
    : '清单保留所有条件分支，安装时仅选取符合设备设置的记录。');
  const suffix='.r'+String(meta.language).padStart(2,'0');
  const views=viewPairs.size>1&&viewPairs.size===meta.options.length
    ? [...viewPairs.values()].filter(pair=>pair.every(f=>f.path.toLowerCase().endsWith(suffix))) : [];
  const pkg:SisPackage={...meta,files,signatures,dependencies:prerequisites,
    ...(views.length===1?{viewOption:views[0]}:{}),
    displayConditions:[...display.values()],warnings:[...warnings]};
  return {pkg,embedded,hasConditions,unitIndex};
}
