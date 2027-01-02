import test from 'node:test';
import assert from 'node:assert/strict';
import {createTextBridge} from '../src/platform/handset/text-bridge';
import {createHandsetEditor} from '../src/core/handset/editor';

test('composition publishes draft previews but only commits the finished text and distinct caret changes',()=>{
  const events:unknown[]=[];
  const node={value:'a',selectionEnd:1,readOnly:false,disabled:false};
  const bridge=createTextBridge({
    onDraft:field=>events.push(field.value),
    onCompositionChange:on=>events.push(on),
    onEdit:(value,caret)=>events.push([value,caret]),
  });
  bridge.reset('a');
  bridge.start();bridge.start();
  node.value='an';bridge.publish(node);
  node.value='安';bridge.end(node);bridge.publish(node);
  node.selectionEnd=0;bridge.publish(node);
  assert.deepEqual(events,[true,'an',false,'安',['安',1],'安','安',['安',0]]);
  events.length=0;
  bridge.start();bridge.reset('新的字段');bridge.end(node);
  node.disabled=true;bridge.publish(node);
  node.disabled=false;node.readOnly=true;bridge.publish(node);
  assert.deepEqual(events,[true,false]);
});

test('a guest editor owns its draft through pauses, validates on accept and replies only once',()=>{
  const replies:unknown[]=[];
  const request={id:1,title:'',text:'',multiline:false,inputMode:'numeric' as const,password:true,maxLength:4};
  const editor=createHandsetEditor(request,(ok,value)=>replies.push([ok,value]));
  editor.edit('x');
  assert.equal(editor.finish(true),false);
  editor.edit('123',99);
  editor.composition(true);
  assert.equal(editor.finish(false),false);
  editor.pause(true);editor.edit('4');
  assert.equal(editor.finish(true),false);
  assert.deepEqual(editor.draft,{value:'123',caret:3});
  editor.pause(false);
  assert.equal(editor.finish(true),true);
  assert.equal(editor.finish(false),false);
  assert.equal(editor.draft.value,'');
  editor.retry({...request,error:'重新输入'});
  editor.edit('0000');
  assert.equal(editor.finish(false),true);
  assert.deepEqual(replies,[[true,'123'],[false,'']]);
  const other=createHandsetEditor(request,()=>assert.fail('closed request'));
  other.edit('1234');other.dispose();
  assert.equal(other.draft.value,'');
  assert.equal(other.finish(true),false);
});
