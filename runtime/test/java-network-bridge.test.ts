// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {VM,JavaThrow} from '../src/core/j2me/vm';
import {installLibrary} from '../src/core/j2me/library';
import {installMIDP} from '../src/core/j2me/midp';
import type {WireRequest} from '../src/core/handset/http-wire';

const IO='javax/microedition/io/',C=IO+'Connector';
const error=(type:string)=>(e:unknown)=>e instanceof JavaThrow&&e.object.className===type;
const io=error('java/io/IOException');
const get='GET / HTTP/1.1\r\nHost: app.example:6009\r\n\r\n';
const ok={status:200,statusText:'OK',headers:[],bytes:Uint8Array.of(0,128,255)};
function setup(host:Record<string,unknown>={}){
  const vm=new VM({files:new Map(),properties:{},midlets:[]},host);
  installLibrary(vm);installMIDP(vm);
  const call=(s:any,name:string,desc:string,...args:any[])=>vm.findMethod(vm.nameOf(s),name,desc).fn(s,args);
  const open=(url='socket://app.example:6009',mode=3)=>vm.findMethod(C,'open','(Ljava/lang/String;I)Ljavax/microedition/io/Connection;').fn(null,[url,mode]);
  const input=(s:any)=>call(s,'openInputStream','()Ljava/io/InputStream;');
  const output=(s:any)=>call(s,'openOutputStream','()Ljava/io/OutputStream;');
  const close=(s:any)=>call(s,'close','()V');
  const write=(s:any,slice:string)=>call(s,'write','([B)V',{data:[...Buffer.from(slice,'latin1')]});
  const permission=(kind:string)=>vm.findMethod('javax/microedition/midlet/MIDlet','checkPermission','(Ljava/lang/String;)I').fn(null,['javax.microedition.io.Connector.'+kind]);
  return {vm,call,open,input,output,close,write,permission};
}
test('closed bridges do not advertise socket, HTTP or HTTPS and raw connection types fail',async()=>{
  const {open,permission}=setup();
  for(const kind of ['socket','http','https','sms'])assert.equal(permission(kind),0);
  assert.throws(()=>open(),error(IO+'ConnectionNotFoundException'));
  const on=setup({httpSocket:async()=>ok,http:async()=>ok});
  for(const kind of ['socket','http','https'])assert.equal(on.permission(kind),1);
  for(const url of ['socket://:123','socket://app.example:0','socket://app.example:65536','socket://a@b:80','socket://app.example:80/path'])
    assert.throws(()=>on.open(url),error('java/lang/IllegalArgumentException'));
  assert.throws(()=>on.open('ssl://app.example:443'),error(IO+'ConnectionNotFoundException'));
  const handles=Array.from({length:4},()=>on.open());
  assert.throws(()=>on.open(),io);on.close(handles[0]);
  const next=on.open();assert.equal(on.call(next,'getAddress','()Ljava/lang/String;'),'app.example');
  assert.equal(on.call(next,'getPort','()I'),6009);
  on.vm.closeNetwork!();assert.throws(()=>on.output(next),io);
});
test('Java streams can block on input before fragmented CMWAP output and read the binary reply exactly once',async()=>{
  const sent:WireRequest[]=[];
  const {vm,open,input,output,write,call,close}=setup({httpSocket:async(r:WireRequest)=>{sent.push(r);return ok;}});
  const socket=open('socket://10.0.0.172:80');
  const stream=await input(socket);
  assert.equal(call(stream,'available','()I'),0);
  const buf=vm.array('B',256);
  assert.equal(await call(stream,'read','([BII)I',buf,0,0),0);
  const first=call(stream,'read','()I');
  const out=output(socket);
  for(const c of 'POST /hello HTTP/1.1\r\nHost: 10.0.0.172\r\nX-Online-Host: app.example:6009\r\nContent-Length: 3\r\n\r\n')
    call(out,'write','(I)V',c.charCodeAt(0));
  write(out,'\x00\x80');
  assert.equal(sent.length,0);
  call(out,'write','(I)V',-1);
  close(out);
  assert.equal(await first,72);
  assert.equal(sent.length,1);
  assert.equal(sent[0].url,'http://app.example:6009/hello');
  assert.deepEqual([...sent[0].body],[0,128,255]);
  const n=call(stream,'available','()I');
  assert.equal(await call(stream,'read','([BII)I',buf,2,200),n);
  assert.equal(Buffer.from(buf.data.slice(2,n-1)).toString('latin1'),'TTP/1.1 200 OK\r\nContent-Length: 3\r\nConnection: close\r\n\r\n');
  assert.deepEqual(buf.data.slice(n-1,n+2),[0,-128,-1]);
  assert.equal(await call(stream,'read','()I'),-1);
  close(stream);close(socket);
  await assert.rejects(call(stream,'read','()I'),io);
});
test('a private protocol, invalid destination and second request never reach the Java bridge',async()=>{
  let count=0;
  const {open,input,output,write,call,close}=setup({httpSocket:async()=>{count++;return ok;}});
  for(const text of ['PRIVATE',get.replace('app.example','other.example'),get+get,'\x16\x03\x01']){
    const s=open(),out=output(s),stream=await input(s);
    assert.throws(()=>write(out,text),io);
    await assert.rejects(call(stream,'read','()I'),io);
    close(s);
  }
  assert.equal(count,0);
  const s=open(),out=output(s);write(out,get);assert.throws(()=>write(out,get),io);close(s);
  assert.equal(count,1);
  const ro=open(undefined,1),wo=open(undefined,2);
  assert.throws(()=>output(ro),io);await assert.rejects(input(wo),io);
  close(ro);close(wo);
});
test('SocketConnection aborts active operations and delivers failures as Java I/O errors',async()=>{
  const pending=Promise.withResolvers<typeof ok>();
  let signal:AbortSignal|undefined;
  const {vm,open,input,output,write,call,close}=setup({httpSocket:(r:{signal:AbortSignal})=>{signal=r.signal;return pending.promise;}});
  const reader=open(),stream=await input(reader);
  const read=call(stream,'read','()I');
  write(output(reader),get);vm.closeNetwork!();
  assert(signal?.aborted);pending.resolve(ok);
  await assert.rejects(read,io);
  vm.host.httpSocket=async()=>{throw new Error('no response');};
  const failed=open(),in2=await input(failed);
  write(output(failed),get);await assert.rejects(call(in2,'read','()I'),io);
  close(failed);
  const partial=open(),out=output(partial),in3=await input(partial);
  write(out,'GET /');close(out);await assert.rejects(call(in3,'read','()I'),io);close(partial);
});
test('HttpConnection request headers replace prior mixed-case entries, omit fragments and abort on close',async()=>{
  const sent:(WireRequest&{signal:AbortSignal})[]=[];
  const {vm,open,call,close}=setup({http:async(r:typeof sent[number])=>{sent.push(r);return ok;}});
  const h=open('https://app.example/story?k=1#page');
  for(const [key,value] of [['X-Test','first'],['x-test','second']])
    call(h,'setRequestProperty','(Ljava/lang/String;Ljava/lang/String;)V',key,value);
  assert.equal(call(h,'getRequestProperty','(Ljava/lang/String;)Ljava/lang/String;','X-TEST'),'second');
  assert.equal(await call(h,'getResponseCode','()I'),200);
  assert.equal(sent[0].url,'https://app.example/story?k=1');
  assert.deepEqual(Object.entries(sent[0].headers),[['X-Test','second']]);
  close(h);
  for(const shutdown of [false,true]){
    const pending=Promise.withResolvers<typeof ok>();
    vm.host.http=(r:typeof sent[number])=>{sent.push(r);return pending.promise;};
    const s=open('https://app.example/');
    const reading=call(s,'getResponseCode','()I');
    if(shutdown)vm.closeNetwork!();else close(s);
    assert(sent.at(-1)!.signal.aborted);
    pending.resolve(ok);await assert.rejects(reading,io);
  }
});
