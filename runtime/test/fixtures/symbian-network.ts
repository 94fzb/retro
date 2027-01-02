import {exe,sample,word} from './symbian';

const defaultHost='s60-network.test',defaultPath='/s60-network.txt';
export const probeUrl='http://'+defaultHost+defaultPath;
export const probeBody='S60-NET-OK';

// Self-contained ARM E32 client. Only the supplied HTTP adapter handles a
// request. Each reply, including headers, must fit in one 4 KiB receive.
export function networkProbe({count=1,host=defaultHost,path=defaultPath,method='GET',body=probeBody}:{
  count?:number;host?:string;path?:string;method?:'GET'|'HEAD'|'POST';body?:string;
}={}){
  if(!Number.isInteger(count)||count<1||count>255)throw RangeError('Invalid ARM probe request count');
  const expected=Buffer.from(method==='HEAD'?'':body);
  const code:number[]=[],labels=new Map<string,number>();
  const fixups:(()=>void)[]=[],imports=new Map<string,Set<number>>();
  const label=(name:string)=>labels.set(name,code.length);
  function branch(name:string,op=0x1a000000){ // bne by default
    const pc=code.length;
    code.push(0);
    fixups.push(()=>{code[pc]=op+((labels.get(name)!-pc-2)&0xffffff);});
  }
  function ref(name:string,op:number){
    const pc=code.length;
    code.push(0);
    fixups.push(()=>{
      const offset=4*(labels.get(name)!-pc-2);
      if(offset<0||offset>4095)throw Error('Invalid ARM literal offset');
      code[pc]=op+offset;
    });
  }
  function imm(n:number){
    for(let i=0;i<16;i++){
      const v=((n<<2*i)|(n>>>(32-2*i)))>>>0;
      if(v<=255)return 256*i+v;
    }
    throw Error('Invalid ARM immediate '+n);
  }
  const stack=(r:number,offset:number)=>code.push(0xe28d0000+4096*r+imm(offset));
  const mov=(r:number,n:number)=>code.push(0xe3a00000+4096*r+imm(n));
  const store=(offset:number,n:number)=>{mov(0,n);code.push(0xe58d0000+offset);};
  function data(r:number,name:string){
    const pc=code.length;
    code.push(0);
    fixups.push(()=>{code[pc]=0xe28f0000+4096*r+imm(4*(labels.get(name)!-pc-2));});
  }
  function call(n:number,dll='esock.dll'){
    if(!imports.has(dll))imports.set(dll,new Set());
    imports.get(dll)!.add(n);
    ref(dll+n,0xe59fc000);code.push(0xe12fff3c); // ldr ip,slot / blx ip
  }
  function check(){code.push(0xe3500000);branch('exit');}
  function wait(){
    stack(0,status);call(604,'euser.dll');
    code.push(0xe59d0000+status);check();
  }

  const server=8,connection=16,socket=32,resolver=40,status=48,length=56,entry=80;
  const address=entry+528,buffer=768;
  code.push(0xe92d41f0,0xe24dd000+imm(8192)); // push {r4-r8,lr} / sub sp,#8192
  store(resolver,0);store(resolver+4,0);store(status+4,0);
  for(const [offset,size] of [[length,4],[entry,564],[buffer,4096]]){
    store(offset,0x30000000);store(offset+4,size);
  }
  stack(0,server);call(82);
  stack(0,server);mov(1,8);call(81);check();
  stack(0,connection);call(59);
  stack(0,connection);stack(1,server);mov(2,0x800);call(41);check();
  stack(0,connection);stack(1,status);call(49);wait(); // RConnection::Start

  stack(0,connection);code.push(0xe58d0000);
  stack(0,resolver);stack(1,server);mov(2,0x800);mov(3,17);call(121);check();
  stack(0,resolver);data(1,'hostname');stack(2,entry);stack(3,status);call(127);wait();
  stack(0,address);mov(1,80);call(259);

  // r8 is callee-saved. Keep the same RConnection and resolved address,
  // but construct and close a separate RSocket for each exchange.
  if(count>1)mov(8,count);
  label('open');
  stack(0,socket);call(242);
  store(0,6);stack(0,connection);code.push(0xe58d0004); // TCP, RConnection&
  stack(0,socket);stack(1,server);mov(2,0x800);mov(3,1);call(212);check();
  stack(0,socket);stack(1,address);stack(2,status);call(232);wait();
  stack(0,socket);data(1,'request');stack(2,status);call(221);wait();
  stack(0,length);code.push(0xe58d0000); // TSockXfrLength&
  stack(0,socket);stack(1,buffer);mov(2,0);stack(3,status);call(204);wait();
  stack(0,socket);call(219);

  // r4 = first received byte, r7 = exclusive end. Verify the status code.
  stack(4,buffer);code.push(0xe2844008,0xe59d6000+length+8,0xe0847006);
  mov(0,91);
  code.push(0xe356000d);branch('exit',0x3a000000); // blo
  for(const [i,ch] of [...' 200 '].entries()){
    code.push(0xe5d41000+8+i,0xe3510000+ch.charCodeAt(0));branch('exit');
  }
  // Scan for the first CRLF CRLF. Require an exact body, without a suffix.
  mov(0,92);
  ref('required',0xe59f3000); // ldr r3, size of CRLF CRLF and the UTF-8 body
  label('scan');
  code.push(0xe0476004,0xe1560003); // sub r6,r7,r4 / cmp r6,r3
  branch('exit',0x3a000000);
  code.push(0xe4d41001,0xe351000d);branch('scan'); // ldrb r1,[r4],#1
  for(const [i,ch] of [10,13,10].entries()){
    code.push(0xe5d41000+i,0xe3510000+ch);branch('scan');
  }
  code.push(0xe1560003);branch('exit');
  if(expected.length){
    code.push(0xe2844003);data(5,'expected');
    label('compare');
    code.push(0xe4d41001,0xe4d52001,0xe1510002);branch('exit');
    code.push(0xe1540007);branch('compare');
  }
  if(count>1){code.push(0xe2588001);branch('open');} // subs r8,r8,#1 / bne
  stack(0,resolver);call(122);
  stack(0,connection);call(46);
  mov(0,0);
  label('exit');
  code.push(0xe28dd000+imm(8192),0xe8bd81f0); // add sp,#8192 / pop {r4-r8,pc}

  function bytes(name:string,value:Buffer){
    label(name);
    const aligned=Buffer.concat([value,Buffer.alloc((-value.length)&3)]);
    for(let i=0;i<aligned.length;i+=4)code.push(aligned.readUInt32LE(i));
  }
  // Keep literal loads in range even for bodies approaching 4 KiB.
  bytes('required',word(4+expected.length));
  const slots:Record<string,number[]>={};
  for(const [dll,ordinals] of imports){
    slots[dll]=[];
    for(const n of ordinals){label(dll+n);slots[dll].push(code.length);code.push(n);}
  }
  bytes('hostname',Buffer.concat([word(host.length),Buffer.from(host,'utf16le')]));
  const payload=method==='POST'?Buffer.from([0,128,255]):Buffer.alloc(0);
  const size=payload.length?'Content-Length: '+payload.length+'\r\n':'';
  const request=Buffer.concat([Buffer.from(method+' '+path+' HTTP/1.1\r\nHost: '+host+'\r\n'+size+'Connection: close\r\n\r\n'),payload]);
  bytes('request',Buffer.concat([word(request.length),request]));
  bytes('expected',expected);
  for(const fix of fixups)fix();
  return sample({app:exe(code,slots),path:'!:\\sys\\bin\\s60-network.exe',title:'S60 网络测试'});
}
