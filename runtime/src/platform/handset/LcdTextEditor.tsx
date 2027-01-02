// SPDX-License-Identifier: MIT
import {forwardRef,useImperativeHandle,useLayoutEffect,useRef,useState} from 'react';
import type {TextInputRequest} from '../../core/handset/text-input.js';
import {createHandsetEditor} from '../../core/handset/editor';
import type {LcdCommand,LcdUiCanvas} from '../lcdui-canvas.js';
import type {UIScreen} from '../ui.js';
import {playerKeyCode} from '../player/profiles.js';
import {LcdDisplay,type LcdHost} from './LcdDisplay.js';

export interface LcdEditorHandle { key(id:string,down:boolean):void }
interface Props {
  request:TextInputRequest;
  width:number;
  height:number;
  renderScale?:number;
  disabled:boolean;
  submit(accepted:boolean,value:string):void;
}
const commands:LcdCommand[]=[{label:'确定',type:4},{label:'取消',type:3}];

// The handset editor owns a draft. Guests observe it only after OK.
// Compose a standard handset screen so the title, caret, wrapping, selection,
// theme and softkeys all use the existing LCDUI renderer and touch handling.
export const LcdTextEditor=forwardRef<LcdEditorHandle,Props>(function LcdTextEditor(
    {request,width,height,renderScale,disabled,submit},ref){
  const display=useRef<LcdUiCanvas|null>(null),host=useRef<LcdHost|null>(null);
  const reply=useRef(submit);
  const [editor]=useState(()=>createHandsetEditor(request,(accepted,value)=>reply.current(accepted,value)));
  const [draft,setDraft]=useState(editor.draft);
  const {value,caret}=draft;
  const title=request.title||(request.password?'输入密码':request.inputMode==='numeric'?'输入数字':'输入文字');
  const error=!editor.valid?(request.inputMode==='numeric'?'请输入数字':'输入内容无效'):request.error;
  const screen:UIScreen={id:request.id,title,kind:request.multiline?'textbox':'form',selected:0,items:[
    {id:1,kind:'text',label:'',text:value,caret,maxSize:request.maxLength,
      constraints:request.password?65536:request.inputMode==='numeric'?2:0,
      preferredSize:request.multiline?[-1,Math.max(32,height-92)]:undefined},
    {id:2,kind:'string',label:'',layout:2,font:{size:8,style:0,face:0},
      text:error||value.length+' / '+request.maxLength},
  ]};
  useLayoutEffect(()=>{reply.current=submit;},[submit]);
  useLayoutEffect(()=>{editor.pause(disabled);},[disabled,editor]);
  useLayoutEffect(()=>{
    if(request.error){editor.retry(request);setDraft(editor.draft);}
  },[request,editor]);
  host.current={
    input(){},
    composition:editor.composition,
    uiInput(data){
      if(typeof data.value==='string'){
        editor.edit(data.value,data.caret);
        setDraft(editor.draft);
      }
    },
    command(index){
      if(!disabled)editor.finish(index===0);
    },
  };
  useImperativeHandle(ref,()=>({
    key(id,down){
      if(disabled||!editor.enabled)return;
      // Both native keypads enter the same LCD key space. Fire confirms
      // the active modal editor; it does not reach the underlying application.
      const code=id==='Clear'?8:playerKeyCode('java',id==='Enter'?'SoftLeft':id);
      if(code===undefined)return;
      display.current?.key(code,down);
    },
  }));
  return <section className="lcd-editor" role="dialog" aria-label={title}>
    <LcdDisplay screen={screen} width={width} height={height} renderScale={renderScale}
      commands={commands} commandsOnly={false} display={display} player={host} disabled={disabled} modal/>
  </section>;
});
