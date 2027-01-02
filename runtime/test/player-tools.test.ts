import {test} from 'node:test';
import assert from 'node:assert/strict';
import {appendPlayerStatus,playerDebugReport,playerHttpStatus} from '../src/platform/player/diagnostics';
import {createSaveTransfer,type SaveTransferState} from '../src/platform/player/save-transfer';

test('the HTTP summary distinguishes permission, bridge refusal, target response and failure',()=>{
  const ok={status:200,bytes:17,count:2};
  assert.deepEqual(playerHttpStatus(false,ok),{summary:'离线运行'});
  assert.deepEqual(playerHttpStatus(true),{summary:'运行中'});
  const blocked=playerHttpStatus(true,{error:'blocked',count:1});
  assert.equal(blocked.summary,'HTTP 请求被代理拦截');
  assert.match(blocked.detail!,/拦截.*403/);
  assert.equal(playerHttpStatus(true,{error:'failed',count:2}).summary,'HTTP 请求失败');
  assert.equal(playerHttpStatus(true,{error:'unreachable',count:3}).summary,'目标地址不可达');
  assert.equal(playerHttpStatus(true,{...ok,status:403}).summary,'目标返回 HTTP 403');
  assert.deepEqual(playerHttpStatus(true,ok),{summary:'目标返回 HTTP 200',detail:'第 2 次请求 · HTTP 200 · 收到 17 字节'});
});

test('debug reports use explicit fields, bounded history and file size only',()=>{
  const at=new Date(2026,0,1,12,34,56);
  let history:string[]=[];
  for(let i=0;i<25;i++)history=appendPlayerStatus(history,'状态 '+i,at);
  const file=new File(['private data'],'secret.jar');
  const data={
    platform:'Java',title:'演示',status:'运行中',source:'本地文件',size:[240,320] as const,
    file,fields:[['版本','1.2']] as const,events:Array.from({length:13},(_,i)=>'事件 '+i),
    input:'user text',save:'saved guest values',
  };
  const report=playerDebugReport(data,history);
  assert.equal(history.length,24);
  assert.equal(report.records.length,36);
  assert.equal(report.records[0],'12:34:56  状态 1');
  assert.equal(report.records[24],'事件 1');
  assert.match(report.text,/Java · 演示\n状态　运行中/);
  assert.match(report.text,/逻辑屏幕　240 × 320\n文件大小　12 字节\n版本　1.2/);
  assert.doesNotMatch(report.text,/secret|private data|user text|saved guest/);
  const long='a'.repeat(3000);
  const truncated=playerDebugReport({...data,status:long,events:[long]},appendPlayerStatus([],long));
  assert.equal(truncated.records[1].length,1025);
  assert.ok(!truncated.text.includes(long));
});

test('save import requires a pending file and explicit confirmation, then clears the selection',async()=>{
  const file=new File(['{}'],'backup.json');
  const changes:SaveTransferState[]=[];
  const transfer=createSaveTransfer(state=>changes.push(state));
  const restored:File[]=[];
  async function restore(file:File){restored.push(file);}
  transfer.select(file);
  transfer.select();
  await transfer.confirm(restore);
  assert.deepEqual(restored,[]);
  transfer.select(file);
  assert.equal(transfer.state.pending,file);
  assert.deepEqual(restored,[]);
  await transfer.confirm(restore);
  await transfer.confirm(restore);
  assert.deepEqual(restored,[file]);
  assert.equal(changes.at(-2)?.busy,true);
  assert.equal(transfer.state.pending,undefined);
  assert.equal(transfer.state.busy,false);
  assert.match(transfer.state.notice,/已导入存档/);
  transfer.select(file);
  await transfer.confirm(async()=>{throw new Error('不属于当前软件版本');});
  assert.equal(transfer.state.notice,'不属于当前软件版本');
  assert.equal(transfer.state.pending,undefined);
  assert.equal(transfer.state.busy,false);
});

test('save export is exclusive, cancellable and cannot clobber a later selection',async()=>{
  const transfer=createSaveTransfer();
  const file=new File(['{}'],'backup.json');
  const downloads:Blob[]=[];
  function save(blob:Blob){downloads.push(blob);}
  let release!:(blob:Blob)=>void;
  let signal!:AbortSignal;
  const pending=transfer.export(value=>{
    signal=value;
    return new Promise(resolve=>{release=resolve;});
  },save);
  assert.equal(transfer.state.busy,true);
  transfer.select(file);
  assert.equal(transfer.state.pending,undefined);
  await transfer.export(async()=>file,save);
  transfer.abort();
  assert.ok(signal.aborted);
  transfer.select(file);
  release(file);
  await pending;
  assert.equal(transfer.state.pending,file);
  assert.deepEqual(downloads,[]);
  await transfer.export(async()=>file,save);
  assert.deepEqual(downloads,[file]);
  assert.equal(transfer.state.busy,false);
  assert.match(transfer.state.notice,/已导出本地存档/);
});
