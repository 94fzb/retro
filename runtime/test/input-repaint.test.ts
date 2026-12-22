import {test} from 'node:test';
import assert from 'node:assert/strict';
import {VM} from '../src/core/j2me/vm';
import {installLibrary} from '../src/core/j2me/library';
import {installMIDP} from '../src/core/j2me/midp';

const canvas='javax/microedition/lcdui/Canvas',game='javax/microedition/lcdui/game/GameCanvas';
function setup(type=canvas){
  const vm=new VM({files:new Map(),properties:{},midlets:[]});
  installLibrary(vm);installMIDP(vm);
  vm.screen=vm.object(type);vm.clock=100;
  return vm;
}
test('key repaint follows handler completion on both kinds of Canvas without inspecting artwork',()=>{
  for(const type of [canvas,game]){
    const vm=setup(type);
    vm.input(-4,true);
    assert.equal(vm.repaintRequested,false);
    vm.tick(100);
    assert.equal(vm.repaintRequested,true);
    vm.repaintRequested=false;
    vm.input(-4,true);vm.tick(101);
    vm.input(-4,false);vm.tick(102);
    assert.equal(vm.repaintRequested,false);
  }
});
test('skip self-presented frames and suppressed key handlers',()=>{
  const vm=setup(game);
  vm.input(-4,true);
  vm.findMethod(game,'flushGraphics','()V').fn(vm.screen,[],{});
  vm.tick(101);assert.equal(vm.repaintRequested,false);
  vm.screen.suppress=true;
  vm.input(-5,true);assert.equal(vm.events.length,0);
});
test('ignore stale input after a screen change, even when returning to the same screen',()=>{
  const vm=setup(),screen=vm.screen;
  vm.input(-1,true);
  const event=vm.events.shift();
  vm.setScreen(null);vm.setScreen(screen);vm.repaintRequested=false;
  event.onDone();
  assert.equal(vm.repaintRequested,false);
});
test('continuous repainting suppresses additional key paints until the screen settles',()=>{
  const vm=setup(),request=vm.findMethod(canvas,'repaint','()V').fn;
  for(const now of [100,120]){
    vm.clock=now;request(vm.screen,[]);vm.repaintRequested=false;
  }
  vm.input(-4,true);vm.tick(130);assert.equal(vm.repaintRequested,false);
  vm.input(-3,true);vm.tick(500);assert.equal(vm.repaintRequested,true);
});
