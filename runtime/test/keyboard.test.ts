import assert from 'node:assert/strict';
import {test} from 'node:test';
import {defaultKey,keyboardId,keyboardLayout,keyHints} from '../src/platform/player/keyboard';
import {createKeyCapture} from '../src/platform/handset/keyboard';

function remapping(){
  const assignments:string[][]=[];
  const capture=createKeyCapture((id,key)=>{
    assignments.push([id,key]);
    if(key==='x')return 'X 已分配给「B」';
  });
  function press(id:string,key:string,flags:Partial<Parameters<typeof capture.keyDown>[1]>={}){
    let prevented=false,stopped=false;
    capture.keyDown(id,{key,repeat:false,ctrlKey:false,altKey:false,metaKey:false,
      preventDefault(){prevented=true;},stopPropagation(){stopped=true;},...flags});
    assert.equal(prevented,stopped);
    return prevented;
  }
  return {capture,assignments,press};
}

test('remapping leaves Tab alone, isolates active key events and ignores IME drafts and repeats',()=>{
  const {capture,assignments,press}=remapping();
  const changes:string[]=[];
  const unsubscribe=capture.subscribe(()=>changes.push(capture.getSnapshot().editing));
  assert.equal(press('A','x'),false);
  let focused=false;
  capture.toggle('A',{focus(options){focused=options?.preventScroll===true;}});
  assert.equal(focused,true);
  assert.equal(press('B','x'),false);
  assert.equal(press('A','Tab'),false);
  assert.equal(press('A','z',{repeat:true}),true);
  assert.equal(press('A','z',{isComposing:true}),true);
  assert.equal(press('A','Escape',{nativeEvent:{isComposing:true}}),true);
  assert.equal(capture.getSnapshot().editing,'A');
  assert.equal(press('A','Escape'),true);
  assert.deepEqual(capture.getSnapshot(),{editing:'',error:''});
  capture.toggle('B');
  capture.cancel();
  unsubscribe();
  capture.toggle('A');
  capture.toggle('A');
  assert.deepEqual(changes,['A','','B','']);
  assert.deepEqual(assignments,[]);
});

test('remapping rejects shortcuts before assignment, keeps conflicts editable and accepts Shift',()=>{
  const {capture,assignments,press}=remapping();
  capture.toggle('Select');
  for(const modifier of ['ctrlKey','altKey','metaKey']){
    assert.equal(press('Select','q',{[modifier]:true}),true);
    assert.deepEqual(capture.getSnapshot(),{editing:'Select',error:'组合键不可用'});
  }
  assert.equal(press('Select','x'),true);
  assert.deepEqual(capture.getSnapshot(),{editing:'Select',error:'X 已分配给「B」'});
  assert.equal(press('Select','Shift'),true);
  assert.deepEqual(capture.getSnapshot(),{editing:'',error:''});
  assert.equal(press('Select','Shift'),false);
  assert.deepEqual(assignments,[['Select','x'],['Select','Shift']]);
});

test('only valid program digests opt in, scoped to software and profile',()=>{
  const first='a'.repeat(64),second='b'.repeat(64);
  assert.ok(keyboardId('mrp',first));
  assert.equal(keyboardId('mrp',first),keyboardId('mrp',first.toUpperCase()));
  assert.notEqual(keyboardId('mrp',first),keyboardId('mrp',second));
  assert.notEqual(keyboardId('mrp',first),keyboardId('java',first));
  for(const hash of [undefined,'a'.repeat(63),'g'.repeat(64)])assert.equal(keyboardId('java',hash),undefined);
  assert.equal(keyboardId('firmware',first),undefined);
});

test('initial phone and NES bindings match the host defaults',()=>{
  for(const profile of ['java','mrp','nes','s60'] as const){
    for(const {id,key,aliases} of keyboardLayout(profile,null)){
      assert.equal(defaultKey(profile,key),id);
      for(const alias of aliases)assert.equal(defaultKey(profile,alias),id);
    }
  }
});

test('S60 maps only available Symbian keys and keeps its own preferences',()=>{
  const hash='5'.repeat(64);
  assert.notEqual(keyboardId('s60',hash),keyboardId('java',hash));
  assert.deepEqual(new Set(keyboardLayout('s60',null).map(item=>item.id)),new Set([
    'ArrowLeft','ArrowUp','ArrowDown','ArrowRight','Enter','SoftLeft','SoftRight','Clear',...'0123456789*#',
  ]));
});

test('S60 separates clearing from the right softkey with or without saved preferences',()=>{
  assert.equal(defaultKey('s60','Backspace'),'Clear');
  assert.equal(defaultKey('s60',' '),'Enter');
  assert.equal(defaultKey('s60','Clear'),'Clear');
  assert.equal(defaultKey('s60','F2'),'SoftRight');
  assert.equal(defaultKey('s60','E'),'SoftRight');
  for(const id of '*#0123456789')assert.equal(defaultKey('s60',id),id);
  const hints=new Map(keyHints('s60'));
  assert.equal(hints.get('E / F2'),'右软键');
  assert.equal(hints.get('Backspace / Clear'),'清除');
  const saved=keyboardLayout('s60',JSON.stringify({Clear:'c','*':'a','#':'b'}));
  assert.deepEqual(saved.filter(item=>['Clear','*','#'].includes(item.id)).map(b=>[b.id,b.key]),
    [['*','a'],['#','b'],['Clear','c']]);
  for(const profile of ['java','mrp','firmware'] as const){
    assert.equal(defaultKey(profile,'Backspace'),'SoftRight');
    assert.equal(defaultKey(profile,'Clear'),undefined);
    assert.equal(keyboardLayout(profile,null).some(item=>item.id==='Clear'),false);
  }
});

test('custom layouts support directional, action and numeric keys',()=>{
  const nes=keyboardLayout('nes',JSON.stringify({A:' ',ArrowRight:'D'}));
  assert.equal(nes.find(b=>b.id==='A')?.key,' ');
  assert.equal(nes.find(b=>b.id==='ArrowRight')?.key,'d');
  for(const profile of ['java','mrp','s60'] as const){
    const phone=keyboardLayout(profile,JSON.stringify({5:'W',SoftRight:'r'}));
    assert.equal(phone.find(b=>b.id==='5')?.key,'w');
    assert.deepEqual(phone.find(b=>b.id==='SoftRight')?.aliases,profile==='s60'?['F2']:['F2','Backspace']);
  }
});

test('corrupt settings, reserved keys and collisions fall back to defaults',()=>{
  for(const raw of ['null','{','{"Enter":"Tab"}','{"Enter":"Escape"}','{"Enter":"F2"}','{"Enter":"Backspace"}','{"Enter":"Q"}']){
    assert.deepEqual(keyboardLayout('java',raw),keyboardLayout('java',null));
  }
  assert.deepEqual(keyboardLayout('nes','{"A":"X"}'),keyboardLayout('nes',null));
});
