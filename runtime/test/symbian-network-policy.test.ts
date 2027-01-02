import assert from 'node:assert/strict';
import test from 'node:test';
import {symbianHttp,resolveNetwork,type NetworkEvent} from '../src/platform/symbian-network';

const url='http://s60-network.test/check?a=1&b=%2F';
const request={url,method:'GET',headers:{Cookie:'guest-only',Authorization:'guest-only',Host:'s60-network.test',Accept:'text/plain'},
  body:new Uint8Array(),signal:new AbortController().signal};
const origin='https://play.example',policy={httpBridge:origin+'/api/http'};

test('only a same-origin HTTP bridge descriptor crosses the S60 worker boundary',()=>{
  const before=['document','location'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)] as const);
  try{
    Object.assign(globalThis,{document:{baseURI:origin+'/'},location:{origin}});
    assert.deepEqual(resolveNetwork({httpBridge:'./api/http',onResult:()=>assert.fail()}),policy);
    assert.deepEqual(resolveNetwork({httpBridge:{url:'/bridge',protocol:'zrlog-json'}}),
      {httpBridge:{url:origin+'/bridge',protocol:'zrlog-json'}});
    for(const httpBridge of ['',url,'file:///tmp/local','https://user:secret@play.example/api/http','//elsewhere.test/'])
      assert.throws(()=>resolveNetwork({httpBridge}));
    assert.throws(()=>resolveNetwork({url} as never),/未配置/);
  }finally{
    for(const [key,value] of before)if(value)Object.defineProperty(globalThis,key,value);else Reflect.deleteProperty(globalThis,key);
  }
});

test('one permission covers multiple guest requests through the shared binary bridge',async t=>{
  const events:NetworkEvent[]=[];
  const http=symbianHttp(policy,event=>events.push(event));
  const fetch=t.mock.method(globalThis,'fetch',async(target:string,options:RequestInit)=>{
    assert.equal(target,policy.httpBridge+'?url='+encodeURIComponent(url));
    assert.equal(options.method,'POST');
    assert.equal(options.credentials,'omit');
    assert.equal(options.mode,'same-origin');
    assert.equal(options.redirect,'error');
    assert.equal(options.referrerPolicy,'origin');
    const method=['GET','HEAD','POST'][events.length];
    assert.deepEqual(options.headers,{'X-Retro-Bridge':'1','Content-Type':'application/octet-stream',
      'X-Retro-Method':method,'X-Retro-Request-Accept':'text/plain'});
    assert.deepEqual(options.body,method==='POST'?Uint8Array.of(0,255):new Uint8Array());
    return new Response(method==='HEAD'?null:Uint8Array.of(0,128,255),{headers:{
      'X-Retro-Status':method==='POST'?'403':'200','X-Retro-Reason':btoa('Guest'),
      'X-Retro-Headers':btoa('content-type\ttext/plain\n'),
    }});
  });
  for(const method of ['GET','HEAD','POST']){
    const body=method==='POST'?Uint8Array.of(0,255):new Uint8Array();
    const reply=await http({...request,method,body});
    assert.deepEqual(reply.headers,[['content-type','text/plain']]);
    assert.equal(reply.statusText,'Guest');
    assert.deepEqual([...reply.bytes],method==='HEAD'?[]:[0,128,255]);
  }
  assert.equal(fetch.mock.callCount(),3);
  assert.deepEqual(events,[{status:200,bytes:3},{status:200,bytes:0},{status:403,bytes:3}]);
});

test('a backend rejection, failure, bad framing and excess size never cause a direct retry',async t=>{
  const events:NetworkEvent[]=[];
  const http=symbianHttp(policy,event=>events.push(event));
  const replies=[new Response(null,{status:403}),new Response(null,{status:502}),new Response('<html>'),
    new Response('ignored',{headers:{'x-retro-status':'200','content-length':'9000000'}})];
  const fetch=t.mock.method(globalThis,'fetch',async()=>replies.shift()!);
  await assert.rejects(http({...request,signal:AbortSignal.abort()}),{name:'AbortError'});
  assert.equal(fetch.mock.callCount(),0);
  for(const error of [/403/,/502/,/未就绪/,/大小限制/])await assert.rejects(http(request),error);
  assert.equal(fetch.mock.callCount(),4);
  assert.deepEqual(events,[{error:'blocked'},{error:'failed'},{error:'failed'},{error:'failed'}]);
});

test('unusable DNS terminates the exchange without a guest response, while upstream 502 is guest data',async t=>{
  const events:NetworkEvent[]=[];
  const http=symbianHttp(policy,event=>events.push(event));
  const replies=[new Response(null,{status:502,headers:{'X-Retro-Error':'unreachable'}}),
    new Response('upstream',{headers:{'X-Retro-Status':'502'}})];
  const fetch=t.mock.method(globalThis,'fetch',async()=>replies.shift()!);
  await assert.rejects(http(request),{message:'目标地址不可达',kind:'unreachable'});
  const reply=await http(request);
  assert.equal(reply.status,502);
  assert.equal(new TextDecoder().decode(reply.bytes),'upstream');
  assert.deepEqual(events,[{error:'unreachable'},{status:502,bytes:8}]);
  assert.equal(fetch.mock.callCount(),2);
});

test('aborting the socket stops a pending relay without a late UI event',async t=>{
  const controller=new AbortController();
  const http=symbianHttp(policy,()=>assert.fail());
  t.mock.method(globalThis,'fetch',async(_url:unknown,options:RequestInit)=>
    new Promise((_resolve,reject)=>options.signal!.addEventListener('abort',()=>reject(options.signal!.reason))));
  const pending=http({...request,signal:controller.signal});
  controller.abort();
  await assert.rejects(pending,{name:'AbortError'});
});
