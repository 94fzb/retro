import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {probeS60} from '../src/core/symbian/process';
import {readSis} from '../src/core/symbian/sis';
import type {SocketNetwork} from '../src/core/symbian/offline-sockets';
import {networkProbe,probeBody,probeUrl} from './fixtures/symbian-network';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
async function run(http?:SocketNetwork['http'],options?:Parameters<typeof networkProbe>[0]){
  const pkg=await readSis(networkProbe(options));
  const report=await probeS60(pkg,await wasm,undefined,undefined,undefined,undefined,http);
  assert.equal(report.reason,undefined);
  return report;
}

test('SIS guest resolves a host, sends its own GET, and checks the returned bytes in ARM',async()=>{
  const requests:Parameters<SocketNetwork['http']>[0][]=[];
  const report=await run(async request=>{
    requests.push(request);
    await new Promise(resolve=>setImmediate(resolve));
    return {status:200,statusText:'OK',headers:[['Content-Type','text/plain']],bytes:Buffer.from(probeBody)};
  });
  assert.equal(report.exitCode,0);
  assert.equal(requests.length,1);
  const [request]=requests;
  assert.equal(request.method,'GET');
  assert.equal(request.url,probeUrl);
  assert.equal(request.headers.host,new URL(probeUrl).host);
  assert.equal(request.body.length,0);
  assert.equal(report.trace.filter(r=>r.library==='euser.dll'&&r.ordinal===604).length,5);
  assert.deepEqual(report.trace.filter(r=>r.library==='esock.dll').map(r=>r.ordinal),
    [82,81,59,41,49,121,127,259,242,212,232,221,204,219,122,46]);
});

test('one ARM connection issues two verified GETs on separate logical sockets',async()=>{
  const host='assets.test',path='/local/note.txt',body='模拟响应\n'.repeat(240);
  const requests:Parameters<SocketNetwork['http']>[0][]=[];
  const report=await run(async request=>{
    requests.push(request);
    return {status:200,bytes:Buffer.from(body)};
  },{count:2,host,path,body});
  assert.equal(report.exitCode,0);
  assert.equal(requests.length,2);
  for(const request of requests){
    assert.equal(request.method,'GET');
    assert.equal(request.url,'http://'+host+path);
    assert.equal(request.headers.host,host);
    assert.equal(request.body.length,0);
  }
  const exchange=[242,212,232,221,204,219];
  assert.deepEqual(report.trace.filter(r=>r.library==='esock.dll').map(r=>r.ordinal),
    [82,81,59,41,49,121,127,259,...exchange,...exchange,122,46]);
});

test('the second ARM socket checks its own status, body bytes and exact response length',async()=>{
  for(const [status,body,expected] of [[404,probeBody,91],[200,'S60-NET-NO',92],
    [200,probeBody.slice(0,-1),92],[200,probeBody+'\n',92]] as const){
    let requests=0;
    const report=await run(async()=>++requests===1
      ?{status:200,bytes:Buffer.from(probeBody)}
      :{status,bytes:Buffer.from(body)},{count:2});
    assert.equal(requests,2);
    assert.equal(report.exitCode,expected);
  }
});

test('the ARM guest rejects a wrong status, a mismatched body and an extra trailing byte',async()=>{
  for(const [status,body,expected] of [[404,probeBody,91],[200,'S60-NET-NO',92],[200,probeBody+'\n',92]] as const){
    const report=await run(async()=>({status,bytes:Buffer.from(body)}));
    assert.equal(report.exitCode,expected);
  }
});

test('the ARM guest returns Symbian errors when offline or when the bridge rejects the request',async()=>{
  assert.equal((await run()).exitCode,-18);
  assert.equal((await run(async()=>{throw Error('offline');})).exitCode,-34);
});
