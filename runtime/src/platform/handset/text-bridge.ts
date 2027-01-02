// SPDX-License-Identifier: MIT
import {editorKey,textCaret,type TextInputRequest} from '../../core/handset/text-input';
import {createHandsetEditor} from '../../core/handset/editor';

export interface TextFieldState {
  value:string;
  selectionEnd:number|null;
  readOnly:boolean;
  disabled:boolean;
}

export interface TextBridgeOptions<T extends TextFieldState=TextFieldState> {
  onDraft?:(node:T)=>void;
  onEdit:(value:string,caret:number)=>void;
  onCompositionChange?:(composing:boolean)=>void;
}

/** Framework-independent browser IME protocol. One instance per active field.
 * A host can bind native input, selectionchange and composition events directly.
 * Reset on an application-driven value change, field replacement or cancellation. */
export function createTextBridge<T extends TextFieldState>(events:TextBridgeOptions<T>){
  let composing=false, value='', caret=0;
  function reset(next='',position?:number){
    value=next;
    caret=textCaret(next,position);
    if(composing){
      composing=false;
      events.onCompositionChange?.(false);
    }
  }
  function publish(node:T){
    if(node.readOnly||node.disabled)return;
    events.onDraft?.(node);
    if(composing)return;
    const position=textCaret(node.value,node.selectionEnd??undefined);
    if(value===node.value&&caret===position)return;
    value=node.value;
    caret=position;
    events.onEdit(value,caret);
  }
  function start(){
    if(composing)return;
    composing=true;
    events.onCompositionChange?.(true);
  }
  function end(node:T){
    if(!composing)return;
    composing=false;
    events.onCompositionChange?.(false);
    publish(node);
  }
  return {reset,publish,start,end,get composing(){return composing;}};
}

/** Optional native DOM binding. The caller supplies a dedicated field, no
 * markup or component library is required. Use a new binding per request. */
export function bindHandsetEditor(field:HTMLInputElement|HTMLTextAreaElement,request:TextInputRequest,
    submit:(accepted:boolean,value:string)=>void){
  if(request.password&&field.tagName!=='INPUT')throw Error('密码编辑需要 input 控件');
  const events=new AbortController();
  const {signal}=events;
  const editor=createHandsetEditor(request,(accepted,value)=>{
    dispose();
    submit(accepted,value);
  });
  const bridge=createTextBridge({onEdit:editor.edit,onCompositionChange:editor.composition});
  if(field.tagName==='INPUT')field.setAttribute('type',request.password?'password':'text');
  field.autocomplete='off';
  field.spellcheck=false;
  field.inputMode=request.inputMode;
  field.maxLength=request.maxLength;
  function restore(){
    const {value,caret}=editor.draft;
    field.value=value;
    field.setSelectionRange(caret,caret);
    bridge.reset(value,caret);
  }
  function publish(){
    if(!request.password||field.ownerDocument.activeElement===field)bridge.publish(field);
  }
  function finish(accepted:boolean){
    if(signal.aborted||field.disabled||bridge.composing)return false;
    if(accepted)publish();
    return editor.finish(accepted);
  }
  function dispose(){
    if(signal.aborted)return;
    events.abort();
    bridge.reset();
    editor.dispose();
    if(request.password)field.value='';
  }
  if(!request.password||field.ownerDocument.activeElement===field)restore();
  else field.value='';
  field.addEventListener('input',publish,{signal});
  field.addEventListener('select',publish,{signal});
  field.addEventListener('compositionstart',bridge.start,{signal});
  field.addEventListener('compositionend',()=>bridge.end(field),{signal});
  field.addEventListener('blur',()=>{
    if(request.password){
      bridge.reset();
      field.value='';
    }
  },{signal});
  if(request.password)field.addEventListener('focus',restore,{signal});
  field.addEventListener('keydown',event=>{
    const action=editorKey(event as KeyboardEvent,bridge.composing,request.multiline);
    if(action==='edit'||action==='compose')return;
    event.preventDefault();
    event.stopPropagation();
    finish(action==='accept');
  },{signal});
  function pause(paused:boolean){
    if(signal.aborted)return;
    editor.pause(paused);
    field.disabled=paused;
    if(paused){
      bridge.reset();
      if(request.password)field.value='';
    }else if(!request.password||field.ownerDocument.activeElement===field)restore();
  }
  return {finish,pause,dispose,get valid(){return editor.valid;}};
}
