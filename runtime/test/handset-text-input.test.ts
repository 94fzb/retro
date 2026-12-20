// SPDX-License-Identifier: MIT
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {editorKey,midpTextOptions,mrpTextOptions,textCaret,validMidpText,validMrpText} from '../src/core/handset/text-input';
import {VM} from '../src/core/j2me/vm';
import {installLibrary} from '../src/core/j2me/library';
import {installMIDP} from '../src/core/j2me/midp';

test('MIDP and MRP share keyboard hints while keeping their numeric and UTF-16 rules',()=>{
  assert.deepEqual([0,1,2,3,4,5].map(c=>midpTextOptions(c).inputMode),['text','email','numeric','tel','url','decimal']);
  assert.deepEqual(midpTextOptions(0x30002),{inputMode:'numeric',readOnly:true,password:true});
  assert.deepEqual(mrpTextOptions(2),{inputMode:'text',password:true,multiline:false});
  assert.equal(mrpTextOptions(0).multiline,true);
  assert.equal(mrpTextOptions(3).multiline,false);
  const numeric={...mrpTextOptions(1),maxLength:5};
  const plain={...mrpTextOptions(0),maxLength:3};
  for(const value of ['','0','00123']){
    assert(validMidpText(value,5,2));assert(validMrpText(value,numeric));
  }
  for(const value of ['+12','-23']){
    assert(validMidpText(value,5,2));assert(!validMrpText(value,numeric));
  }
  for(const value of ['+','-','1.2','1e2','１２','123456',7,undefined]){
    assert(!validMidpText(value,5,2));assert(!validMrpText(value,numeric));
  }
  assert(validMidpText('(+1) 2-p#*w',12,3));assert(!validMidpText('#a',12,3));
  for(const value of ['.4','-0.1','+3.','1'])assert(validMidpText(value,5,5));
  for(const value of ['.','-.','1,5','1.2.3'])assert(!validMidpText(value,5,5));
  assert(validMrpText('中𠮷',plain));assert(!validMrpText('中𠮷文',plain));
  assert(validMidpText('a\0b',3,0));assert(!validMrpText('a\0b',plain));
});

test('IME candidates and single/multiline confirmation have distinct key ownership',()=>{
  for(const event of [{key:'Process'},{key:'Enter',keyCode:229},{key:'F1',isComposing:true}]){
    assert.equal(editorKey(event,false,false),'compose');
  }
  assert.equal(editorKey({key:'Escape'},true,false),'compose');
  for(const key of ['F2','Escape'])assert.equal(editorKey({key},false,true),'cancel');
  for(const event of [{key:'F1'},{key:'Enter',ctrlKey:true},{key:'Enter',metaKey:true}]){
    assert.equal(editorKey(event,false,true),'accept');
  }
  assert.equal(editorKey({key:'Enter'},false,false),'accept');
  assert.equal(editorKey({key:'Enter'},false,true),'edit');
  assert.equal(editorKey({key:'q'},false,false),'edit');
  assert.deepEqual([undefined,1,999,-5,1.5,NaN].map(i=>textCaret('手机',i)),[2,1,2,0,2,2]);
});

test('MIDP caret movement, stale screens and intermediate edits do not notify ItemStateListener',()=>{
  const vm=new VM({files:new Map(),properties:{},midlets:[]});
  installLibrary(vm);installMIDP(vm);
  const base='javax/microedition/lcdui/';
  const form=vm.object(base+'Form'),item=vm.object(base+'TextField');
  vm.findMethod(form.className,'<init>','(Ljava/lang/String;)V').fn(form,['Form']);
  vm.findMethod(item.className,'<init>','(Ljava/lang/String;Ljava/lang/String;II)V').fn(item,['Value','12',4,2]);
  vm.findMethod(form.className,'append','(Ljavax/microedition/lcdui/Item;)I').fn(form,[item]);
  vm.setScreen(form);
  vm.nativeClass('TextListener');form.itemListener=vm.object('TextListener');
  const events:string[]=[];
  vm.event=(_receiver,name)=>{events.push(name);};
  const send=(value:string,caret:number,screenId=form.id)=>vm.uiInput({screenId,id:item.id,value,caret});
  send('12',0);assert.equal(item.caret,0);
  send('12',30);assert.equal(item.caret,2);
  send('-',1);send('12345',5);send('7',1,form.id+1);
  assert.equal(item.text,'12');assert.deepEqual(events,[]);
  send('-1',1);send('-1',2);send('-1',2);
  assert.equal(item.text,'-1');assert.equal(item.caret,2);assert.deepEqual(events,['itemStateChanged']);
  item.constraints|=0x20000;send('22',1);assert.equal(item.text,'-1');
  assert.equal(events.length,1);
});
