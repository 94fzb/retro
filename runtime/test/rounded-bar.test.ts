import {test} from 'node:test';
import assert from 'node:assert/strict';
import {roundedBar,roundedOutline,menuTriangle} from '../src/platform/rounded-bar.js';
const commands=[[4,147,83,19],[4,146,86,146],[4,166,86,166],[3,147,3,165],[87,147,87,165]].map((args,i)=>({args,op:i?'drawLine':'fillRect',alpha:255,color:3113913,tx:0,ty:0,stroke:0,clip:[0,0,240,320]}));
test('keeps the bar bounds and rejects incomplete or mixed primitives',()=>{
  assert.deepEqual(roundedBar(commands,0)?.args,[3,146,85,21,4,4]);
  assert.equal(roundedBar(commands.slice(0,4),0),undefined);
  for(const patch of [{color:0},{stroke:1},{alpha:128},{target:7},{ty:1},{clip:[0,0,239,320]},{args:[87,147,87,166]}]){
    assert.equal(roundedBar([...commands.slice(0,4),{...commands[4],...patch}],0),undefined);
  }
});
test('menu arrows keep the tip and respect color, direction, clip and length',()=>{
  for(const color of [0xffffff,10868211]){
    const lines=[0,1,2,3].map(i=>({...commands[1],color,args:[86-i,156-i,86-i,156+i]}));
    const three=lines.slice(0,3);
    assert.deepEqual(menuTriangle(three,0)?.command.args,[84,154,84,159,87,156.5]);
    assert.equal(menuTriangle(lines,0)?.count,4);
    const mirror=three.map(l=>({...l,args:l.args.map((n,j)=>j%2?n:172-n)}));
    assert.deepEqual(menuTriangle(mirror,0)?.command.args,[89,154,89,159,86,156.5]);
    for(const patch of [{target:7},{color:0},{alpha:50},{stroke:1},{clip:[1,0,239,320]}]){
      assert.equal(menuTriangle([three[0],{...three[1],...patch},three[2]],0),undefined);
    }
  }
});
test('vertical arrows keep their footprint for either direction and different sizes',()=>{
  for(const step of [-1,1])for(const n of [3,5,9]){
    const lines=Array.from({length:n},(_,i)=>({...commands[1],args:[120+i,26+step*i,120-i,26+step*i]}));
    const result=menuTriangle(lines,0);
    assert.equal(result?.count,n);
    const y=26+(step===1?n:1-n);
    assert.deepEqual(result?.command.args,[121-n,y,120+n,y,120.5,step===1?26:27]);
    assert.equal(menuTriangle(lines.slice(0,2),0),undefined);
  }
});
test('outlined selection accepts reordered strokes and four inset dots, keeps gradient separate',()=>{
  const lines=[[0,97,0,69],[28,68,1,68],[29,69,29,97],[1,98,28,98],
    [1,69,1,69],[28,69,28,69],[1,97,1,97],[28,97,28,97]].map(args=>({...commands[1],args}));
  assert.deepEqual(roundedOutline(lines,0)?.command.args,[.5,68.5,29,30,6,6]);
  assert.equal(roundedOutline(lines,0)?.count,8);
  assert.equal(roundedOutline(lines.slice(0,4),0)?.count,4);
  for(const patch of [{target:7},{args:[0,68,0,98]},{color:0},{ty:5},{stroke:1}])
    assert.equal(roundedOutline([{...lines[0],...patch},...lines.slice(1)],0),undefined);
});
test('mixed thin rectangles and strokes also match base-first',()=>{
  for(const vertical of [true,false])for(const step of [1,-1]){
    const lines=Array.from({length:5},(_,i)=>{
      const pos=20+i*step;
      const args=vertical?[10-i,pos,10+i,pos]:[pos,10-i,pos,10+i];
      return i%2?{...commands[1],args}:{...commands[0],args:[args[0],args[1],args[2]-args[0]+1,args[3]-args[1]+1]};
    });
    const expected=menuTriangle(lines,0);
    assert.equal(expected?.count,5);
    assert.deepEqual(menuTriangle(lines.reverse(),0)?.command.args,expected?.command.args);
    assert.equal(menuTriangle(lines.slice(0,4),0),undefined);
  }
});
