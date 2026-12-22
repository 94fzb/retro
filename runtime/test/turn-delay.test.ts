import {test} from 'node:test';
import assert from 'node:assert/strict';
import {turnDelay} from '../src/core/j2me/turn-delay';
import {VM} from '../src/core/j2me/vm';
import {installLibrary} from '../src/core/j2me/library';
import {installMIDP} from '../src/core/j2me/midp';

function runtime(){
  const vm=new VM({files:new Map(),properties:{},midlets:[]});
  installLibrary(vm);installMIDP(vm);
  vm.clock=100;
  return vm;
}
test('flushGraphics respects its one millisecond yield without advancing the guest clock',()=>{
  const vm=runtime(), t=vm.spawn('java/lang/Object','toString','()Ljava/lang/String;',{},[]);
  vm.findMethod('javax/microedition/lcdui/game/GameCanvas','flushGraphics','()V').fn({},[],t);
  assert.equal(turnDelay(vm,100,false),1);
  assert.equal(turnDelay(vm,102,false),0);
  assert.equal(vm.clock,100);
  assert.equal(t.wakeAt,101);
});
test('serviceRepaints only wakes after the matching paint completes',()=>{
  const vm=runtime(), t=vm.spawn('java/lang/Object','toString','()Ljava/lang/String;',{},[]);
  t.waitPaint={screen:vm.screen,sequence:2};
  vm.paintCompleted=1;
  assert.equal(turnDelay(vm,100,false),16);
  vm.paintCompleted=2;
  assert.equal(turnDelay(vm,100,false),0);
});
test('idle waits respect sleep and scheduled deadlines without running cancelled or blocked tasks',()=>{
  const vm=runtime();
  const t=vm.spawn('java/lang/Object','toString','()Ljava/lang/String;',{},[]);
  t.sleeping=true;t.wakeAt=112;
  const timer={running:false,tasks:new Set([{due:103},{due:99,cancelled:true}])};
  vm.timers.add(timer);
  assert.equal(turnDelay(vm,100,false),3);
  timer.running=true;
  assert.equal(turnDelay(vm,100,false),12);
  assert.equal(turnDelay(vm,100,true),0);
  assert.equal(vm.clock,100);
});
