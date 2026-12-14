import assert from 'node:assert/strict';
import {test} from 'node:test';
import {watchGamepads} from '../src/platform/player/gamepad';
import type {KeyProfile} from '../src/platform/player/profiles';

function controller(index=0) {
  return {
    index, mapping:'standard', connected:true, axes:[0,0],
    buttons:Array.from({length:17},()=>({pressed:false})),
  };
}

function fixture(profile:KeyProfile='java',secondary='*') {
  const pad=controller();
  const devices:(typeof pad|null)[]=[pad];
  let denied=false;
  let frame=0;
  const callbacks=new Map<number,()=>void>();
  const win=Object.assign(new EventTarget(),{
    navigator:{getGamepads(){if(denied)throw Error('Permission denied');return devices;}},
    requestAnimationFrame(callback:()=>void){callbacks.set(++frame,callback);return frame;},
    cancelAnimationFrame(id:number){callbacks.delete(id);},
  });
  const canvas={closest:()=>null};
  const input={closest:(selector:string)=>selector.includes('input')?input:null};
  const doc=Object.assign(new EventTarget(),{
    defaultView:win,hidden:false,hasFocus:()=>true,activeElement:canvas as object,
  });
  const root=Object.assign(new EventTarget(),{
    ownerDocument:doc,contains:(node:object)=>node===canvas||node===input,closest:()=>null,
  });
  const changes:string[]=[];
  const dispose=watchGamepads(root as unknown as HTMLElement,profile,secondary,
    (source,key)=>{assert.ok(source.endsWith(':'+key));changes.push('+'+source);},
    source=>changes.push('-'+source))!;
  function focus(target:object){
    root.dispatchEvent(new Event('focusout'));
    doc.activeElement=target;
    root.dispatchEvent(new Event('focusin'));
  }
  function tick(){
    const current=[...callbacks.values()];
    callbacks.clear();
    for(const callback of current)callback();
  }
  return {pad,devices,changes,dispose,tick,canvas,input,focus,win,doc,callbacks,deny(){denied=true;}};
}

test('stick has a dead zone and release hysteresis, D-pad overrides one axis without repeat',()=>{
  const {pad,tick,changes,dispose}=fixture();
  pad.axes=[.5,-.34];tick();
  assert.deepEqual(changes,[]);
  pad.axes=[.65,-.8];tick();
  pad.axes=[.41,-.38];tick();
  assert.deepEqual(changes.splice(0),['+gamepad:0:ArrowRight','+gamepad:0:ArrowUp']);
  pad.buttons[14].pressed=true;tick();tick();
  assert.deepEqual(changes.splice(0),['-gamepad:0:ArrowRight','+gamepad:0:ArrowLeft']);
  pad.axes=[.2,0];pad.buttons[14].pressed=false;tick();
  assert.deepEqual(changes,['-gamepad:0:ArrowLeft','-gamepad:0:ArrowUp']);
  dispose();
});

test('phone actions follow the configured secondary key and NES has Start and Select',()=>{
  for(const profile of ['java','mrp','firmware','nes'] as const){
    const {pad,tick,changes,dispose}=fixture(profile,'7');
    for(const i of [0,1,4,5,8,9])pad.buttons[i].pressed=true;
    tick();tick();
    const keys=profile==='nes'?['A','B','Select','Start']:['Enter','7','SoftLeft','SoftRight'];
    assert.deepEqual(changes.splice(0),keys.map(key=>'+gamepad:0:'+key));
    dispose();
    assert.deepEqual(changes,keys.map(key=>'-gamepad:0:'+key));
  }
});

test('inactive fields, other players, blur, visibility and disposal stop polling',()=>{
  const {pad,tick,changes,focus,canvas,input,win,doc,dispose,callbacks}=fixture();
  pad.buttons[0].pressed=true;tick();
  focus(input);tick();focus({});tick();
  assert.deepEqual(changes.splice(0),['+gamepad:0:Enter','-gamepad:0:Enter']);
  assert.equal(callbacks.size,0);
  focus(canvas);tick();win.dispatchEvent(new Event('blur'));tick();
  assert.deepEqual(changes.splice(0),['+gamepad:0:Enter','-gamepad:0:Enter']);
  win.dispatchEvent(new Event('focus'));tick();
  doc.hidden=true;doc.dispatchEvent(new Event('visibilitychange'));tick();
  assert.deepEqual(changes.splice(0),['+gamepad:0:Enter','-gamepad:0:Enter']);
  doc.hidden=false;doc.dispatchEvent(new Event('visibilitychange'));tick();
  dispose();focus(canvas);win.dispatchEvent(new Event('gamepadconnected'));tick();
  assert.deepEqual(changes,['+gamepad:0:Enter','-gamepad:0:Enter']);
  assert.equal(callbacks.size,0);
});

test('disconnection releases only its own contacts and idle players wait for a connection',()=>{
  const {pad,devices,tick,win,changes,dispose,callbacks}=fixture();
  const second=controller(1);devices.push(second);
  pad.buttons[0].pressed=second.buttons[0].pressed=true;tick();
  devices[0]=null;
  win.dispatchEvent(Object.assign(new Event('gamepaddisconnected'),{gamepad:pad}));
  assert.deepEqual(changes.splice(0),['+gamepad:0:Enter','+gamepad:1:Enter','-gamepad:0:Enter']);
  devices[1]=null;tick();
  assert.deepEqual(changes.splice(0),['-gamepad:1:Enter']);
  assert.equal(callbacks.size,0);
  devices[0]=pad;win.dispatchEvent(new Event('gamepadconnected'));tick();
  assert.deepEqual(changes,['+gamepad:0:Enter']);
  dispose();
});

test('unmapped or blocked controllers leave no active contacts',()=>{
  const {pad,win,tick,deny,changes,dispose,callbacks}=fixture();
  pad.mapping='';pad.buttons[0].pressed=true;tick();
  assert.deepEqual(changes,[]);
  pad.mapping='standard';win.dispatchEvent(new Event('gamepadconnected'));tick();
  deny();tick();
  assert.deepEqual(changes,['+gamepad:0:Enter','-gamepad:0:Enter']);
  assert.equal(callbacks.size,0);
  dispose();
});
