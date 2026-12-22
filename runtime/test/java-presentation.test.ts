import {test} from 'node:test';
import assert from 'node:assert/strict';
import {VM} from '../src/core/j2me/vm';
import {installLibrary} from '../src/core/j2me/library';
import {installMIDP} from '../src/core/j2me/midp';
import {Renderer} from '../src/platform/renderer';

test('MIDP transfers an independent signed pixel snapshot with negative stride',()=>{
  const vm=new VM({files:new Map(),properties:{},midlets:[]});
  installLibrary(vm);installMIDP(vm);
  const g=vm.graphics(null),data=[-1,2,3,4,5,6];
  vm.findMethod('javax/microedition/lcdui/Graphics','drawRGB','([IIIIIIIZ)V').fn(g,[{data},3,-3,0,0,2,2,1]);
  const cmd=vm.draws[0];
  assert.ok(cmd.midpSnapshot);
  const copy=structuredClone(cmd,{transfer:[cmd.args[0].buffer]});
  assert.deepEqual(Array.from(copy.args[0]),[4,5,-1,2]);
  assert.deepEqual(data,[-1,2,3,4,5,6]);
});

test('screen fills clip after translation and retain drawing order',async()=>{
  const rects:number[][]=[];
  const ctx={globalAlpha:1,save(){},restore(){},fillRect(...a:number[]){rects.push(a);}};
  const renderer=new Renderer({width:20,height:20,getContext:()=>ctx} as any);
  renderer.scale=2;
  const rect={op:'fillRect',tx:2,ty:-3,alpha:255,color:255,clip:[4,4,10,10]};
  await renderer.frame([[0,0,20,20],[0,0,1,1],[4,8,12,1]].map(args=>({...rect,args})));
  assert.deepEqual(rects,[[4,4,10,10],[6,5,8,1]]);
});
