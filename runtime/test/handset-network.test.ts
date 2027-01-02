// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {HandsetHttpRequest,handsetHttpMessage,httpWireResponse,MAX_HEADERS,MAX_REQUEST} from '../src/core/handset/http-wire';
import {MrpNetwork} from '../src/core/mrp/network';
import {browserHttp,browserDatagram} from '../src/platform/http';
import {createRuntimeSettings,handsetHttpAccess} from '../src/platform/handset/settings';

test('high-level handset requests obey the same host, framing and size policy as HTTP sockets',()=>{
  const request={url:'http://example.test/a?q=%2f',method:'POST',headers:{Host:'example.test'},body:Uint8Array.of(0,255)};
  const value=handsetHttpMessage(request);
  assert.equal(value.url,request.url);
  assert.equal(value.headers['content-length'],'2');
  assert.deepEqual(value.body,request.body);
  for(const headers of [{host:'other.test'},{'content-length':'1'},{'transfer-encoding':'chunked'},
    {'X-Test':'A\r\nHost: other.test'},{a:'x'.repeat(MAX_HEADERS)}])
    assert.throws(()=>handsetHttpMessage({...request,headers}));
  assert.throws(()=>handsetHttpMessage({...request,method:'GET'}));
  assert.throws(()=>handsetHttpMessage({...request,body:new Uint8Array(MAX_REQUEST+1)}));
  for(const url of ['ftp://example.test/','https://example.test/','http://name:pw@example.test/','http://example.test/#private'])
    assert.throws(()=>handsetHttpMessage({...request,url}));
});

test('one saved HTTP choice covers supported handsets, without storing or overriding host endpoints',t=>{
  const previous=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  const saved=new Map<string,string>();
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:(key:string)=>saved.get(key)??null,
    setItem:(key:string,value:string)=>saved.set(key,value),
  }});
  t.after(()=>previous?Object.defineProperty(globalThis,'localStorage',previous):Reflect.deleteProperty(globalThis,'localStorage'));
  const policy={httpBridge:'./api/http',onlineByDefault:true};
  const key='retro-runtime:preferences:v1';
  saved.set(key,JSON.stringify({audio:{muted:true},network:{http:'yes',httpBridge:'https://elsewhere.test/'}}));
  const settings=createRuntimeSettings();
  assert.equal(settings.getSnapshot().network,undefined);
  assert.equal(handsetHttpAccess('s60',settings.getSnapshot(),policy).online,true);
  assert.equal(handsetHttpAccess('java',settings.getSnapshot(),{httpBridge:policy.httpBridge}).online,true);
  assert.equal(handsetHttpAccess('s60',settings.getSnapshot(),{...policy,onlineByDefault:false}).online,false);
  settings.update('network',{http:false});
  settings.update('audio',{volume:18});
  const reopened=createRuntimeSettings();
  assert.deepEqual(reopened.getSnapshot().audio,{muted:true,volume:18});
  assert.deepEqual(JSON.parse(saved.get(key)!).network,{http:false});
  for(const platform of ['java','mrp','s60'] as const)
    assert.deepEqual(handsetHttpAccess(platform,reopened.getSnapshot(),policy),{available:true,online:false,httpBridge:null});
  reopened.update('network',{http:true});
  const preferences=createRuntimeSettings().getSnapshot();
  for(const platform of ['java','mrp','s60'] as const){
    assert.equal(handsetHttpAccess(platform,preferences,policy).httpBridge,policy.httpBridge);
    assert.equal(handsetHttpAccess(platform,preferences).online,false);
  }
  for(const platform of ['nes','firmware'] as const)
    assert.equal(handsetHttpAccess(platform,preferences,policy).available,false);
});

const encode=(value:string)=>new TextEncoder().encode(value);
const endpoint=(name:string)=>({protocol:'zrlog-json' as const,url:'/plugin/http?'+name});
const packet={host:'app.example',port:6009,bytes:Uint8Array.of(0,128,255),signal:new AbortController().signal};
const config={protocol:'zrlog-json',token:'a'.repeat(43)};
const gateway='10.0.0.172',target='feed.example:6009';
const route='/read%2Fstory?a=1&b=2';

test('CMWAP accepts unambiguous destinations in gateway and absolute-URI requests',async()=>{
  for(const [path,host,online] of [
    [route,gateway,target],[route,target,target],[route,target,''],
    ['http://'+gateway+route,gateway,target],['http://'+target+route,gateway,target],
    ['http://'+target+route,gateway,''],['http://'+target+route,'',''],
    ['http://'+target+route,'feed.example',''],[route,'feed.example',target],
  ]){
    const conn=new HandsetHttpRequest(gateway,80);
    const request=encode('POST '+path+' HTTP/1.0\r\n'+(host?'Host: '+host+'\r\n':'')+
      (online?'X-Online-Host: '+online+'\r\n':'')+'Content-Length: 3\r\n\r\n');
    for(const b of request)assert.equal(conn.append([b]),null);
    assert.equal(conn.append([0,-128]),null);
    const result=conn.append([-1]);
    assert.equal(result?.url,'http://'+target+route);
    assert.deepEqual([...result!.body],[0,128,255]);
  }
  const calls:string[]=[];
  const net=new MrpNetwork(async({url}:{url:string})=>{
    calls.push(url);return {status:200,bytes:Uint8Array.of(1,2)};
  });
  net.init(null);const fd=net.socket(0,0);
  net.connect(fd,0x0a0000ac,80,1);
  const req=encode('GET /a HTTP/1.1\r\nHost: 10.0.0.172\r\nX-Online-Host: feed.example:6009\r\n\r\n');
  assert.equal(net.send(fd,req),req.length);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls,['http://feed.example:6009/a']);
  assert.deepEqual([...net.recv(fd,256)!.slice(-2)],[1,2]);
  net.close();
});
test('empty Host on a direct socket retains its endpoint and reports offline failure on receive',async()=>{
  const requests: {url:string;headers:Record<string,string>}[]=[];
  const net=new MrpNetwork(async(req:typeof requests[number])=>{
    requests.push(req);
    throw Error('offline');
  });
  net.init(null);
  const fd=net.socket(0,0);
  const ip=net.resolve('music.example',null);
  assert.equal(net.connect(fd,ip,7080,0),0);
  const head=encode('GET /list HTTP/1.1\r\nHost: \r\nX-Online-Host: old.example:6009\r\n');
  const end=encode('Accept: */*\r\n\r\n');
  assert.equal(net.send(fd,head),head.length);
  assert.equal(net.send(fd,end),end.length);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(requests.length,1);
  assert.equal(requests[0].url,'http://music.example:7080/list');
  assert.equal(requests[0].headers.host,'music.example:7080');
  assert.equal(requests[0].headers['x-online-host'],undefined);
  assert.equal(net.recv(fd,256),null);
  net.close();
  const parse=(text:string)=>new HandsetHttpRequest('music.example',7080).append(encode(text));
  assert.throws(()=>parse('GET http://music.example:7080/ HTTP/1.1\r\nHost: \r\n\r\n'));
  assert.throws(()=>parse('GET / HTTP/1.1\r\nHost: other.example\r\n\r\n'));
  assert.throws(()=>parse('GET / HTTP/1.1\r\nHost: music.example:80\r\n\r\n'));
  assert.throws(()=>parse('GET / HTTP/1.1\r\nHost: \r\nHost: music.example:7080\r\n\r\n'));
});
test('an ambiguous gateway, unsupported method and malformed framing fail before transport',()=>{
  const forward='X-Online-Host: feed.example:6009\r\n';
  for(const [path,extra] of [
    ['/',''],['/',forward+'Host: other.example\r\n'],['http://other.example/',forward],
    ['http://user@feed.example:6009/',forward],['http://feed.example:0/',''],
    ['http://feed.example:6009/','Host: feed.example:80\r\n'],
    ['http://feed.example:6009/','Host: feed.example:6010\r\n'],
    ['https://feed.example:6009/',forward],['//feed.example/',forward],['/\\a',forward],
    ['/#',forward],['/',forward+'Transfer-Encoding: \r\n'],['/',forward+'Host: \r\n'],
    ['/',forward+'Content-Length: +2\r\n'],['/',forward+'a: a\rfoo\r\n'],
    ['/',forward+'a: a\r\nA: b\r\n'],['/',forward+'Upgrade: h2\r\n'],
  ])assert.throws(()=>new HandsetHttpRequest(gateway,80).append(encode('GET '+path+' HTTP/1.1\r\n'+extra+'\r\n')));
  const parse=(s:string)=>new HandsetHttpRequest('feed.example',6009).append(encode(s));
  assert.throws(()=>parse('CONNECT feed.example:6009 HTTP/1.1\r\n\r\n'));
  assert.throws(()=>parse('GET / HTTP/1.1\r\nHost: '+gateway+'\r\n'+forward+'\r\n'));
  assert.throws(()=>parse('GET / HTTP/1.1\r\n\r\nGET / HTTP/1.1\r\n\r\n'));
  assert.throws(()=>parse('GET / HTTP/1.1\r\nx: '+'x'.repeat(MAX_HEADERS)));
  assert.throws(()=>parse('POST / HTTP/1.1\r\nContent-Length: '+(MAX_REQUEST+1)+'\r\n\r\n'));
});
test('maximum fragmented binary POST and reconstructed HEAD retain framing',()=>{
  const conn=new HandsetHttpRequest('service.example',80);
  assert.equal(conn.append(encode('POST / HTTP/1.1\r\nContent-Length: '+MAX_REQUEST+'\r\n\r\n')),null);
  const chunk=new Uint8Array(64).fill(0x80);
  for(let i=0;i<MAX_REQUEST-64;i+=64)assert.equal(conn.append(chunk),null);
  const req=conn.append(chunk);
  assert.equal(req?.body.length,MAX_REQUEST);
  assert.equal(req?.body.at(-1),128);
  const wire=httpWireResponse({status:200,statusText:'OK',headers:[['Content-Length','400'],['Transfer-Encoding','chunked']],bytes:chunk},'HEAD');
  assert.equal(new TextDecoder().decode(wire),'HTTP/1.1 200 OK\r\nContent-Length: 400\r\nConnection: close\r\n\r\n');
});

test('UDP is unavailable on legacy bridges and missing capabilities never lead to a POST',async t=>{
  assert.equal(browserDatagram(null),undefined);assert.equal(browserDatagram('/api/http'),undefined);
  const seen=t.mock.method(globalThis,'fetch',async()=>Response.json(config));
  await assert.rejects(browserDatagram(endpoint('old'))!(packet),/未配置/);
  assert.equal(seen.mock.calls.length,1);assert.equal(seen.mock.calls[0].arguments[1]?.method,undefined);
});
test('UDP shares the HTTP credential, refreshes only after explicit rejection and does not retry a delivery error',async t=>{
  const url=endpoint('json'),send=browserDatagram(url)!;
  let gets=0,posts=0;
  t.mock.method(globalThis,'fetch',async(path:unknown,options:RequestInit)=>{
    assert.equal(path,url.url);assert.equal(options.credentials,'omit');assert.equal(options.redirect,'error');
    assert.equal(options.cache,'no-store');
    if(!options.method)return Response.json({...config,token:String(++gets).repeat(43),datagrams:true});
    const req=JSON.parse(String(options.body));assert.equal(req.token,String(gets).repeat(43));
    if(++posts===1)return Response.json({status:200,statusText:'OK',headers:'',body:''});
    assert.deepEqual(req,{token:req.token,host:packet.host,port:6009,transport:'udp',body:'AID/'});
    if(posts===2)return Response.json({error:403,message:'expired'});
    if(posts===3)return Response.json({transport:'udp',body:'/4AA'});
    return Response.json({error:504,message:'no reply'});
  });
  await browserHttp({url:'https://app.example/',method:'GET'},url);
  assert.deepEqual([...(await send(packet))],[255,128,0]);
  await assert.rejects(send(packet),/no reply/);
  assert.equal(gets,2);assert.equal(posts,4);
});
test('UDP enforces size, format, port and cancellation both before and during a request',async t=>{
  const send=browserDatagram(endpoint('bounds'))!;
  const responses=[{body:'AID/'},{transport:'udp',body:''},{transport:'udp',body:'!!!!'},
    {transport:'udp',body:Buffer.alloc(4097).toString('base64')},{transport:'udp',body:'x'.repeat(8193)}];
  const started=Promise.withResolvers<void>();
  const seen=t.mock.method(globalThis,'fetch',async(_url:unknown,options:RequestInit)=>{
    if(!options.method)return Response.json({...config,datagrams:true});
    if(responses.length)return Response.json(responses.shift());
    started.resolve();
    return new Promise((_resolve,reject)=>options.signal!.addEventListener('abort',()=>reject(options.signal!.reason)));
  });
  for(const patch of [{port:70000},{port:0},{host:''},{bytes:new Uint8Array(4097)},{bytes:new Uint8Array()}])
    await assert.rejects(send({...packet,...patch}),/无效/);
  await assert.rejects(send({...packet,signal:AbortSignal.abort()}),{name:'AbortError'});
  assert.equal(seen.mock.calls.length,0);
  while(responses.length)await assert.rejects(send(packet));
  const abort=new AbortController();
  const pending=send({...packet,signal:abort.signal});
  await started.promise;abort.abort();await assert.rejects(pending,{name:'AbortError'});
});
