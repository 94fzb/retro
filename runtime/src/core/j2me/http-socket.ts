// SPDX-License-Identifier: MIT
import {HandsetHttpRequest,httpWireResponse,type WireRequest} from '../handset/http-wire.js';
import {JavaThrow,type VM} from './vm.js';

const IO='javax/microedition/io/',CONNECTION=IO+'SocketConnection';
const INPUT=IO+'HandsetSocketInputStream',OUTPUT=IO+'HandsetSocketOutputStream';

// A SocketConnection for MIDlets that implement HTTP themselves. The browser
// only sees a parsed HTTP request, never an arbitrary TCP byte stream.
export function installHttpSockets(vm:VM) {
  const sessions=new Set<ReturnType<typeof create>>();
  const io=(message:string)=>vm.raise('java/io/IOException',message);
  const check=(s:any)=>{if(s.closed)io('Socket is closed');};
  function create(host:string,port:number,mode:number){
    const controller=new AbortController();
    let parser:HandsetHttpRequest|undefined=new HandsetHttpRequest(host,port);
    let response:Uint8Array<ArrayBuffer>|undefined, failure:unknown;
    let notify:()=>void;
    const completed=new Promise<void>(resolve=>{notify=resolve;});
    let waitTimer:ReturnType<typeof setTimeout>|undefined;
    const complete=(error?:unknown)=>{
      clearTimeout(waitTimer);
      failure=error;
      notify();
    };
    let input:any,output:any;
    const receive=async(req:WireRequest)=>{
      try{
        const result=await vm.host.httpSocket({...req,signal:controller.signal});
        if(controller.signal.aborted)return;
        const wire=httpWireResponse(result,req.method);
        vm.allocate(wire.length);
        response=wire;
        if(input&&!input.closed)input.data=response;
        complete();
      }catch(error){if(!controller.signal.aborted)complete(error||new Error('HTTP request failed'));}
    };
    const socket={
      ...vm.object(CONNECTION),host,port,mode,closed:false,
      openInput(){
        check(socket);
        if(mode===2)io('Write-only socket');
        if(input)io('Socket input already opened');
        return input={...vm.object(INPUT),pos:0,data:response,closed:false,async ready(){
          check(input);check(socket);
          if(!response&&!failure){
            // A different Java thread may still be writing the request.
            if(!waitTimer)waitTimer=setTimeout(()=>{
              controller.abort();complete(new Error('HTTP socket read timed out'));
            },30000);
            await completed;
          }
          check(input);check(socket);
          if(failure instanceof JavaThrow)throw failure;
          if(!response)io(failure instanceof Error?failure.message:'HTTP request failed');
        },closeStream(){
          input.closed=true;input.data=undefined;
          controller.abort();complete(new Error('Socket input closed'));
        }};
      },
      openOutput(){
        check(socket);
        if(mode===1)io('Read-only socket');
        if(output)io('Socket output already opened');
        return output={...vm.object(OUTPUT),closed:false,writeBytes(bytes:number[]|Uint8Array<ArrayBuffer>){
          check(output);check(socket);
          if(!bytes.length)return;
          if(!parser||failure)io('Socket accepts only one HTTP request');
          try{
            const req=parser!.append(bytes);
            if(req){parser=undefined;void receive(req);}
          }catch(e){
            parser=undefined;complete(e);
            io(e instanceof Error?e.message:'Invalid HTTP request');
          }
        },closeStream(){
          output.closed=true;
          if(parser){parser=undefined;complete(new Error('Incomplete HTTP request'));}
        }};
      },
      closeSocket(){
        if(socket.closed)return;
        socket.closed=true;
        controller.abort();
        if(input){input.closed=true;input.data=undefined;}
        parser=undefined;response=undefined;
        complete(new Error('Socket is closed'));sessions.delete(socket);
      },
    };
    return socket;
  }
  vm.nativeClass(INPUT,'java/io/InputStream');
  vm.nativeClass(OUTPUT,'java/io/OutputStream');
  for(const type of [INPUT,OUTPUT])vm.native(type,'close','()V',s=>s.closeStream());
  for(const desc of ['()I','([B)I','([BII)I']){
    const base=vm.findMethod('java/io/InputStream','read',desc).fn;
    vm.native(INPUT,'read',desc,async(s,args,thread)=>{
      if(desc!=='()I'){
        const [a,off=0,len=a?.data.length]=args;
        vm.nonnull(a);
        if(off<0||len<0||off+len>a.data.length)vm.raise('java/lang/IndexOutOfBoundsException');
        if(!len)return 0;
      }
      await s.ready();check(s);
      return base(s,args,thread);
    });
  }
  vm.native(INPUT,'available','()I',s=>{check(s);return s.data?s.data.length-s.pos:0;});
  vm.native(CONNECTION,'getAddress','()Ljava/lang/String;',s=>{check(s);return s.host;});
  vm.native(CONNECTION,'getPort','()I',s=>{check(s);return s.port;});
  for(const [name,desc] of [['getLocalAddress','()Ljava/lang/String;'],['getLocalPort','()I'],
    ['getSocketOption','(B)I'],['setSocketOption','(BI)V']]){
    vm.native(CONNECTION,name,desc,s=>{check(s);io('TCP endpoint information and options are unavailable over the HTTP bridge');});
  }
  return {
    open(name:string,mode:number){
      if(!vm.host.httpSocket)vm.raise(IO+'ConnectionNotFoundException','HTTP socket bridge is disabled');
      const parts=/^socket:\/\/([a-z0-9.-]{1,253}):([0-9]{1,5})$/i.exec(name);
      if(!parts||Number(parts[2])<1||Number(parts[2])>65535)
        vm.raise('java/lang/IllegalArgumentException','Invalid client socket address');
      if(sessions.size>=4)io('Too many open sockets');
      const socket=create(parts[1].toLowerCase(),Number(parts[2]),mode);
      sessions.add(socket);return socket;
    },
    close(){for(const socket of sessions)socket.closeSocket();},
  };
}
