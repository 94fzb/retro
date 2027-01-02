// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {VM} from '../src/core/j2me/vm';
import {installLibrary} from '../src/core/j2me/library';
import {installMIDP} from '../src/core/j2me/midp';

function runtime(){
  const vm=new VM({properties:{},files:new Map(),midlets:[]});
  installLibrary(vm);
  installMIDP(vm);
  const call=(key:string,self:any,...args:any[])=>vm.natives.get(key)!.fn(self,args);
  return {vm,call};
}

test('abstract base inherits a declaration while concrete receiver supplies its implementation',()=>{
  const {vm}=runtime();
  vm.nativeClass('Animation');
  vm.abstract('Animation','begin','(I)V');
  vm.nativeClass('Base','java/lang/Object',['Animation']);
  vm.nativeClass('Impl','Base');
  vm.native('Impl','begin','(I)V',()=>{});
  assert.equal(vm.findMethod('Base','begin','(I)V').owner.name,'Animation');
  assert.equal(vm.findMethod('Impl','begin','(I)V').owner.name,'Impl');
  assert.throws(()=>vm.findMethod('Impl','<init>','()V'));
});

test('CLDC date offsets and absolute resource paths used by legacy applications',()=>{
  const {vm,call}=runtime();
  const date={time:new Date(2026,11,31,7,8,9).getTime()};
  assert.equal(call('java/util/Date.toString()Ljava/lang/String;',date).slice(0,19),'Thu Dec 31 07:08:09');
  vm.jar.files.set('imgs/p.png',Uint8Array.of(1,2));
  const read=(path:string)=>call('java/lang/Class.getResourceAsStream(Ljava/lang/String;)Ljava/io/InputStream;',{name:'pkg/A'},path);
  assert.deepEqual(read('//imgs/p.png').data,[1,2]);
  assert.equal(read('imgs/p.png'),null);
});

test('absent devices report no sensors or gestures and cannot send SMS',()=>{
  const {vm,call}=runtime();
  const sensors='javax/microedition/sensor/';
  const list=call(sensors+'SensorManager.findSensors(Ljava/lang/String;Ljava/lang/String;)[L'+sensors+'SensorInfo;',null,'acceleration',null);
  assert.equal(list.data.length,0);
  const g='com/nokia/mid/ui/gestures/';
  assert.equal(call(g+'GestureRegistrationManager.register(Ljava/lang/Object;L'+g+'GestureInteractiveZone;)Z',null,{},{}),0);
  assert.throws(()=>call('com/samsung/util/SMS.send(Lcom/samsung/util/SM;)V',null,{}),
    (e:any)=>e.object.className==='java/io/IOException');
  assert.throws(()=>call('javax/microedition/io/Connector.open(Ljava/lang/String;)Ljavax/microedition/io/Connection;',null,'sms://:9366'),
    (e:any)=>e.object.className==='javax/microedition/io/ConnectionNotFoundException');
  assert.throws(()=>vm.array('B',4194305),(e:any)=>e.object.className==='java/lang/OutOfMemoryError');
});

test('private file paths normalize separators and still reject traversal',()=>{
  const {vm}=runtime();
  assert.equal(vm.openFile('file:///javaapp://MAP//config.db').path,'/MemoryCard/.javaapp/MAP/config.db');
  assert.throws(()=>vm.openFile('file:///javaapp://%2E%2E/config.db'));
  assert.throws(()=>vm.openFile('file:///E:/MAP/config.db'),
    (e:any)=>e.object.className==='javax/microedition/io/ConnectionNotFoundException');
});

test('MIDlet resume requests are idempotent while active',()=>{
  const {vm,call}=runtime();
  vm.midlet={};
  const resume=()=>call('javax/microedition/midlet/MIDlet.resumeRequest()V',vm.midlet);
  resume();
  assert.equal(vm.events.length,0);
  vm.paused=true;
  resume();
  resume();
  assert.equal(vm.paused,false);
  assert.deepEqual(vm.events.map(e=>e.name),['startApp']);
});

test('Samsung clips tolerate unsupported MMF without opening a player and validate slices',()=>{
  const {vm,call}=runtime();
  const clip={},data=vm.array('B',4);
  data.data=[77,77,77,68];
  const init=(offset:number)=>call('com/samsung/util/AudioClip.<init>(I[BII)V',clip,1,data,offset,4);
  init(0);
  call('com/samsung/util/AudioClip.play(II)V',clip,1,5);
  call('com/samsung/util/AudioClip.stop()V',clip);
  assert.equal(vm.mediaPlayers?.size,0);
  assert.throws(()=>init(1));
});

import {repairSpritePalette} from '../src/core/j2me/palette';
import {crc32} from '../src/core/handset/crc32';
import {readScene} from '../src/core/j2me/m3g-loader';
import {deflateSync} from 'node:zlib';

test('dynamic sprite recovery only replaces the palette CRC and never mutates the source',()=>{
  const bytes=Uint8Array.from(Buffer.from('89504e470d0a1a0a0000000d4948445200000014000000810803000000f7fc6acf00000003504c5445ab000000000000','hex'));
  const original=bytes.slice();
  const fixed=repairSpritePalette(bytes)!;
  assert.deepEqual(bytes,original);
  assert.deepEqual(fixed.slice(0,-4),original.slice(0,-4));
  assert.equal(new DataView(fixed.buffer).getUint32(44),crc32(bytes.subarray(37,44)));
  assert.equal(repairSpritePalette(fixed),undefined);
  assert.deepEqual(repairSpritePalette(fixed.slice(5)),fixed);
  const corrupt=fixed.slice(5);
  corrupt[12]^=1;
  assert.equal(repairSpritePalette(corrupt),undefined);
  assert.equal(repairSpritePalette(bytes.slice(0,-1)),undefined);
});

test('legacy soft keys send paired press/release and retain the MIDP FIRE action',()=>{
  for(const [profile,left,right,fire] of [['-21,-22',-21,-22,-20],['21,22',21,22,20],['-6,-11',-6,-11,-5],['',-6,-7,-5]] as const){
    const vm=new VM({properties:{'retro-softkeys':profile},files:new Map(),midlets:[]});
    installLibrary(vm);installMIDP(vm);
    vm.screen=vm.object('javax/microedition/lcdui/Canvas');
    for(const code of [-6,-7,-5]){vm.input(code,true);vm.input(code,false);}
    assert.deepEqual(vm.events.map(e=>e.args[0]),[left,left,right,right,fire,fire]);
    assert.equal(vm.keys.size,0);
    assert.equal(vm.findMethod(vm.screen.className,'getGameAction','(I)I').fn(vm.screen,[fire]),8);
  }
});

test('M3G groups preserve parentage and texture transforms when duplicating a hierarchy',()=>{
  const {vm,call}=runtime();
  const root='javax/microedition/m3g/';
  const group=vm.object(root+'Group'),mesh=vm.object(root+'Mesh');
  call(root+'Group.<init>()V',group);
  mesh.userID=73;
  call(root+'Group.addChild(L'+root+'Node;)V',group,mesh);
  const duplicate=call(root+'Object3D.duplicate()L'+root+'Object3D;',group);
  const child=call(root+'Object3D.find(I)L'+root+'Object3D;',duplicate,73);
  assert.notEqual(child,mesh);
  assert.equal(child.parent,duplicate);
  assert.equal(mesh.parent,group);
  assert.throws(()=>call(root+'Group.addChild(L'+root+'Node;)V',group,group));
  const mode={};
  call(root+'PolygonMode.setShading(I)V',mode,164);
  assert.equal(call(root+'PolygonMode.getShading()I',mode),164);
  assert.throws(()=>call(root+'PolygonMode.setShading(I)V',mode,170));
  const texture=vm.object(root+'Texture2D');
  vm.findMethod(texture.className,'setTranslation','(FFF)V').fn(texture,[1,2,3]);
  assert.deepEqual(texture.pos,[1,2,3]);
});

test('M3G compressed image sections validate bounds and checksums',async()=>{
  const {vm}=runtime();
  const word=(n:number)=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;};
  const section=(raw:Buffer,compress=false)=>{
    const data=compress?deflateSync(raw):raw;
    const chunk=Buffer.concat([Buffer.of(+compress),word(data.length+13),word(raw.length),data]);
    let a=1,b=0;
    for(const v of chunk){a=(a+v)%65521;b=(b+a)%65521;}
    return Buffer.concat([chunk,word(b*65536+a)]);
  };
  const magic=Buffer.from('ab4a5352313834bb0d0a1a0a','hex');
  const body=Buffer.concat([Buffer.alloc(12),Buffer.of(99,0),word(1),word(1),word(0),word(3),Buffer.of(1,2,3)]);
  const image=section(Buffer.concat([Buffer.of(10),word(body.length),body]),true);
  const header=section(Buffer.concat([Buffer.of(0),word(12),Buffer.of(1,0,0),word(42+image.length),word(120),Buffer.of(0)]));
  const file=Uint8Array.from(Buffer.concat([magic,header,image]));
  vm.jar.files.set('img.m3g',file);
  const [obj]=await readScene(vm,'img.m3g',()=>[]);
  assert.deepEqual([...obj.pixels],[1,2,3]);
  file[file.length-1]^=1;
  await assert.rejects(readScene(vm,'img.m3g',()=>[]));
  await assert.rejects(readScene(vm,'../img.m3g',()=>[]));
});

test('large bytecode byte arrays use signed octets and keep the allocation ceiling',()=>{
  const {vm,call}=runtime();
  const baseline=vm.allocated;
  const bytes=vm.newPrimitiveArray('B',100000);
  assert.equal(vm.allocated-baseline,100032);
  assert.ok(bytes.data instanceof Int8Array);
  bytes.data.set([255,128,127]);
  call('java/lang/System.arraycopy(Ljava/lang/Object;ILjava/lang/Object;II)V',null,bytes,0,bytes,1,3);
  assert.deepEqual([...bytes.data.slice(0,4)],[-1,-1,-128,127]);
  assert.throws(()=>vm.newPrimitiveArray('B',4194305));
  assert.throws(()=>vm.newPrimitiveArray('B',-1));
});

test('Samsung compatibility methods do not change handset detection by reflection',()=>{
  const {vm,call}=runtime();
  for(const name of ['AudioClip','SMS','SM','Vibration']){
    assert.ok(vm.classes.has('com/samsung/util/'+name));
    assert.throws(()=>call('java/lang/Class.forName(Ljava/lang/String;)Ljava/lang/Class;',null,'com.samsung.util.'+name),
      (e:any)=>e.object.className==='java/lang/ClassNotFoundException');
  }
});
