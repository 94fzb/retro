import test from 'node:test';
import assert from 'node:assert/strict';
import {makeNesFixture} from './nes-fixture.js';

test('input advances an existing NES tick without adding frames or speeding up the game',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let now=0;
  t.mock.method(performance,'now',()=>now);
  const frames:number[]=[];
  const scope={
    onmessage:(_event:{data:unknown})=>{},
    postMessage(data:{type:string;message?:string}){
      if(data.type==='error')assert.fail(data.message);
      if(data.type==='frame')frames.push(now);
    },
  };
  const original=globalThis.self;
  Object.assign(globalThis,{self:scope});
  t.after(()=>Object.assign(globalThis,{self:original}));
  await import('../src/core/nes/nes-worker.js');
  const send=(data:unknown)=>scope.onmessage({data});
  const advance=()=>{now++;t.mock.timers.tick(1);};
  send({type:'load',bytes:makeNesFixture()});
  while(now<200)advance();
  const start=frames.at(-1)!;
  while(now<1200){
    send({type:'input',key:0,pressed:now%2===0});
    advance();
  }
  const active=frames.filter(time=>time>start);
  assert.ok(active[0]-start<15,'a press need not wait a full 16.7 ms frame');
  assert.equal(active.length,60);
  send({type:'pause'});
  const total=frames.length;
  send({type:'input',key:0,pressed:true});
  while(now<1300)advance();
  assert.equal(frames.length,total);
});
