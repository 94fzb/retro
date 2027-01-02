import test from 'node:test';
import assert from 'node:assert/strict';
import {SessionClock} from '../src/core/handset/clock';
import {FrameSession} from '../src/platform/handset/frame-session';

test('session clock freezes elapsed time but keeps reading device calendar time',()=>{
  let wall=10,now=2;
  const clock=new SessionClock({monotonicMs:()=>now,wallMs:()=>wall});
  clock.pause();now+=100;wall+=200;clock.pause();
  assert.equal(clock.monotonicMs(),2);
  assert.equal(clock.wallMs(),210);
  clock.resume();now+=4;clock.resume();
  assert.equal(clock.monotonicMs(),6);
  clock.pause();now+=2;clock.resume();
  assert.equal(clock.monotonicMs(),6);
});

test('suspending at a frame boundary balances keys, holds one reply and cannot revive a closed worker',()=>{
  const session=new FrameSession<string>();
  session.key('a',true);session.take();session.key('b',true);
  let pauses=0,sent=0;
  session.waiting(()=>pauses++);
  session.pause();session.pause();
  session.key('c',true);
  session.reply(()=>sent++);
  assert.equal(sent,0);
  session.resume();session.resume();
  assert.equal(sent,1);assert.equal(pauses,1);
  assert.deepEqual(session.take(),[{key:'a',down:false}]);
  session.pause();session.waiting(()=>pauses++);
  assert.equal(pauses,2);
  session.reply(()=>sent++);
  session.close();session.resume();
  assert.equal(sent,1);
});

test('a full frame queue cannot leave an earlier pressed key stuck',()=>{
  const session=new FrameSession<string>();
  session.key('held',true);session.take();
  for(let i=0;i<256;i++)session.key('other',true);
  session.key('held',false);
  assert.deepEqual(session.take(),[{key:'held',down:false}]);
  assert.deepEqual(session.take(),[]);
});
