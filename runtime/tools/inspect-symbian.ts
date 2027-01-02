import {readFile,stat} from 'node:fs/promises';
import {basename} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {sha256Hex} from '../src/core/sha256';
import {readSis,SIS_INPUT_LIMIT} from '../src/core/symbian/sis';
import {inspectSis} from '../src/core/symbian/inspect';
import {SymbianDrives} from '../src/core/symbian/drives';
import {auditS60,summarizeAudits,type S60Audit} from '../src/core/symbian/coverage';
import type {LaunchReport} from '../src/core/symbian/process';
import {auditCoverage} from './symbian-coverage';

function diagnostic(message:string){
  // Guest text can be a document name, a formatted string or a user message.
  if(message.startsWith('应用提示'))return '应用提示（内容已省略）';
  if(message.startsWith('S60 Panic '))return 'S60 Panic '+(message.match(/-?\d+$/)?.[0]??'');
  if(message.startsWith('Symbian Format '))return 'Symbian Format 不支持的格式';
  return message.replace(/[\x00-\x1f\x7f]/g,' ').slice(0,512);
}

function summary(report:LaunchReport){
  // Whitelist counters only. Never serialize a frame, RAM contents or guest logs.
  const {exe,applicationUid,instructions,calls,milestones,exitCode,reason,blocked,trace}=report;
  let frame=null;
  if(report.frame){
    const {width,height,rgba}=report.frame;
    const pixels=new DataView(rgba.buffer,rgba.byteOffset,rgba.byteLength);
    const colors=new Set<number>();
    for(let i=0;i<pixels.byteLength;i+=4)colors.add(pixels.getUint32(i));
    frame={width,height,colors:colors.size};
  }
  return {
    exe,applicationUid,instructions,calls,milestones,exitCode,warnings:report.warnings,memory:report.memory,
    blocked:blocked && {library:blocked.library,ordinal:blocked.ordinal},
    reason:reason ? diagnostic(reason) : exitCode!==undefined ? '程序退出，返回值 '+exitCode : '未知停止原因',
    traceTail:trace.slice(-8).map(({library,ordinal,lr})=>({library,ordinal,lr})),frame,
  };
}

function auditEntry(drives:SymbianDrives,selected?:string){
  const {executables,mainExecutable}=drives;
  if(!executables.length)throw Error('安装包没有可启动的 S60 EXE');
  if(!selected&&mainExecutable)return mainExecutable;
  const name=selected?.toLowerCase();
  const matches=name?executables.filter(path=>path.toLowerCase()===name||path.toLowerCase().endsWith('\\'+name)):executables;
  if(matches.length!==1)throw Error('请用 --exe 指定唯一的启动程序，可选 '+executables.join('、'));
  return matches[0];
}

export async function inspectPackages(args:string[],out:(s:string)=>void=console.log,err:(s:string)=>void=console.error){
  const usage='用法 npm run inspect:symbian -- [--probe | --audit [--exe 程序.exe] [--coverage]] 软件.sis [软件.sisx ...]\n'+
    '--coverage 计算至少 90% 成功审计样本的静态 DLL 最小并集。序号按输入顺序从 1 开始，exact=false 表示预算内估计。';
  let parsed;
  try{
    parsed=parseArgs({
      args,allowPositionals:true,
      options:{probe:{type:'boolean'},audit:{type:'boolean'},coverage:{type:'boolean'},
        exe:{type:'string'},help:{type:'boolean',short:'h'}},
    });
  }catch{
    err('无法识别参数。');err(usage);return 2;
  }
  const {positionals:inputs,values:{probe,audit,coverage,exe,help}}=parsed;
  if(help){out(usage);return 0;}
  if(!inputs.length||(probe&&audit)||(coverage&&!audit)||(exe!==undefined&&(!audit||!exe))){
    err(usage);return 2;
  }
  let status=0;
  let wasm:Uint8Array<ArrayBuffer>|undefined;
  const reports:(S60Audit|undefined)[]=[];
  for(const file of inputs){
    const path=basename(file);
    try {
      const info=await stat(file);
      if(!info.isFile()||info.size>SIS_INPUT_LIMIT) throw Error('请选择不超过 64 MiB 的本地安装包');
      const bytes=await readFile(file);
      const sha256=await sha256Hex(bytes);
      if(audit){
        const pkg=await readSis(bytes);
        const drives=new SymbianDrives(pkg,{installer:bytes});
        const result=auditS60(drives,auditEntry(drives,exe));
        reports.push(result);
        out(JSON.stringify({path,sha256,uid:pkg.uid,name:pkg.name,version:pkg.version,warnings:drives.warnings,audit:result}));
        continue;
      }
      if(probe){
        const pkg=await readSis(bytes);
        const {probeS60}=await import('../src/core/symbian/process');
        wasm??=new Uint8Array(await readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url)));
        const result=summary(await probeS60(pkg,wasm));
        out(JSON.stringify({path,sha256,uid:pkg.uid,name:pkg.name,version:pkg.version,probe:result}));
        if(result.exitCode!==0)status=1;
        continue;
      }
      const report=await inspectSis(bytes);
      out(JSON.stringify({path,sha256,...report}));
      if(report.failures.length) status=1;
    } catch(error) {
      if(audit)reports.push(undefined);
      const message=error instanceof Error ? error.message : String(error);
      const detail=error instanceof Error && 'syscall' in error && 'code' in error
        ? '本地文件读取失败（'+error.code+'）' : diagnostic(message);
      out(JSON.stringify({path,error:detail}));
      status=1;
    }
  }
  if(audit&&(inputs.length>1||coverage)){
    const successful=reports.filter(report=>report!==undefined);
    out(JSON.stringify({auditSummary:{...summarizeAudits(successful),failed:inputs.length-successful.length,
      coverage:coverage?auditCoverage(reports):undefined}}));
  }
  return status;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  process.exitCode=await inspectPackages(process.argv.slice(2));
