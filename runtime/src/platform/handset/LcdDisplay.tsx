import {useLayoutEffect,useRef,type KeyboardEvent,type PointerEvent,type RefObject} from 'react';
import {LcdUiCanvas,type LcdCommand} from '../lcdui-canvas';
import type {UIScreen,UIInput,UIItem} from '../ui';
import {editorKey,midpTextOptions,moveTextCaret,textCaret,validMidpText} from '../../core/handset/text-input.js';
import {useHandsetText} from './useHandsetText.js';
import {measureLcdScale,observeLcdSize} from './lcd-scale.js';
import './lcd-display.css';
export interface LcdHost {
  input(key:number,down:boolean):void;
  command?(index:number):void;
  uiInput?(data:UIInput):void;
  composition?(active:boolean):void;
  image?(id:number):Promise<HTMLCanvasElement|ImageBitmap|undefined>|undefined;
}

interface Props {
  onPaint?:()=>void;
  /** A system editor keeps its draft locally until a softkey ends the dialog. */
  modal?:boolean;
  width?:number; height?:number; renderScale?:number;
  screen:UIScreen; commands:LcdCommand[]; disabled:boolean; commandsOnly:boolean;
  display:RefObject<LcdUiCanvas|null>; player:RefObject<LcdHost|null>;
}
export function LcdDisplay({screen,commands,disabled,commandsOnly,display,player,width=240,height=320,renderScale,onPaint,modal=false}:Props) {
  const canvas=useRef<HTMLCanvasElement>(null),ime=useRef<HTMLTextAreaElement>(null);
  const single=useRef<HTMLInputElement>(null);
  const singleLine=modal&&screen.kind!=='textbox';
  const secretModal=modal&&midpTextOptions(screen.items[0]?.constraints).password;
  const editing=useRef<UIItem|null>(null);
  const contact=useRef<{id:number;x:number;y:number;lastY:number;drag:boolean;custom?:{id:number;x:number;y:number}}|null>(null);
  const entry=useHandsetText({
    onCompositionChange:active=>player.current?.composition?.(active),
    onDraft(node){
      const item=editing.current;
      if(item)display.current?.setDraft({id:item.id,value:node.value,caret:node.selectionEnd??node.value.length,start:node.selectionStart??0});
    },
    onEdit(value,caret){
      const item=editing.current;
      if(!item||disabled||!modal&&item.kind==='text'&&!validMidpText(value,item.maxSize??65535,item.constraints??0))return;
      player.current?.uiInput?.({screenId:screen.id,id:item.id,value,caret});
    },
  });
  function finish(){
    const item=editing.current;
    if(!item)return;
    const secret=midpTextOptions(item.constraints).password;
    const node=secret||singleLine?single.current:ime.current;
    if(node){
      entry.publish(node);
      if(secret)node.value='';
    }
    editing.current=null;entry.reset();display.current?.setDraft();
  }
  // Settings and capture controls can temporarily take focus. Re-enter
  // the editor from its local draft, never from a blurred password field.
  function resumeEditor(){
    if(!modal||disabled||editing.current)return;
    if(!canvas.current?.closest('dialog[open]')&&document.querySelector('dialog[open]'))return;
    display.current?.key(-5,true);
    display.current?.key(-5,false);
  }
  function handleKey(e:KeyboardEvent<HTMLTextAreaElement|HTMLInputElement>){
    e.stopPropagation();
    const action=editorKey(e.nativeEvent,entry.bridge.composing,screen.kind==='textbox'&&e.currentTarget!==single.current);
    if(action==='compose'||action==='edit')return;
    e.preventDefault();
    if(!modal)canvas.current?.focus({preventScroll:true});
    if(modal||e.key==='F1'||e.key==='F2'){
      const code=action==='accept'?-6:-7;
      display.current?.key(code,true);
      display.current?.key(code,false);
    }
  }
  useLayoutEffect(()=>{
    display.current=new LcdUiCanvas(canvas.current!,{
      painted:onPaint,
      command:index=>{if(!entry.bridge.composing)player.current?.command?.(index);},
      key:(code,down)=>player.current?.input(code,down),
      input:value=>player.current?.uiInput?.(value),
      image:id=>player.current?.image?.(id),
      editKey(code){
        const item=editing.current;
        if(!item)return false;
        if(entry.bridge.composing)return true;
        const node=midpTextOptions(item.constraints).password||singleLine?single.current:ime.current;
        if(!node||node.disabled||node.readOnly)return false;
        const start=node.selectionStart??node.value.length,end=node.selectionEnd??start;
        if(modal&&code===8){
          if(end){
            const from=start!==end?start:moveTextCaret(node.value,start,-1);
            node.setRangeText('',from,end,'end');
            node.dispatchEvent(new Event('input',{bubbles:true}));
          }
          return true;
        }
        if(code===42||code===35||(code>=48&&code<=57)){
          if(node.value.length-(end-start)<node.maxLength){
            node.setRangeText(String.fromCharCode(code),start,end,'end');
            node.dispatchEvent(new Event('input',{bubbles:true}));
          }
          return true;
        }
        if(code===-3||code===-4){
          const at=start===end?moveTextCaret(node.value,start,code===-3?-1:1):code===-3?start:end;
          node.setSelectionRange(at,at);
          node.dispatchEvent(new Event('select',{bubbles:true}));
          return true;
        }
        if(modal&&(code===-1||code===-2)){
          display.current?.scroll(code===-1?-18:18);
          return true;
        }
        if(!modal&&(code===-1||code===-2||code===-6||code===-7))node.blur();
        return false;
      },
      edit(item){
        const options=midpTextOptions(item.constraints);
        if(options.readOnly)return;
        const node=options.password||singleLine?single.current:ime.current;
        if(!node)return;
        if(editing.current?.id===item.id&&document.activeElement===node)return;
        editing.current=item;node.value=item.text??'';
        node.maxLength=item.maxSize??65535;
        node.inputMode=item.kind==='date'?'text':options.inputMode;
        node.setAttribute('aria-label',item.label||screen.title||'编辑文字');
        const caret=textCaret(node.value,item.caret);
        entry.reset(node.value,caret);
        node.setSelectionRange(caret,caret);
        node.focus({preventScroll:true});entry.publish(node);
      },
    },commandsOnly);
    if(!commandsOnly)canvas.current!.focus({preventScroll:true});
    return ()=>{display.current?.dispose();display.current=null;editing.current=null;entry.reset();if(single.current)single.current.value='';};
  },[display,player,commandsOnly,screen.id,onPaint,singleLine]);
  useLayoutEffect(()=>{
    const node=canvas.current!;
    if(renderScale!==undefined){
      display.current?.resize(width,height,renderScale);
      return;
    }
    return observeLcdSize(node,()=>{
      display.current?.resize(width,height,measureLcdScale(node,width,{roundPixels:true}));
    });
  },[display,width,height,renderScale,commandsOnly,screen.id]);
  useLayoutEffect(()=>{display.current?.update(screen,commands);},[display,screen,commands,commandsOnly,width,height]);
  useLayoutEffect(()=>{
    contact.current=null;
    if(disabled){ime.current?.blur();single.current?.blur();if(modal)finish();}
    else resumeEditor();
  },[screen.id,disabled,modal,display]);
  function coords(event:PointerEvent<HTMLCanvasElement>){
    const node=event.currentTarget,rect=node.getBoundingClientRect();
    return {x:(event.clientX-rect.left)*width/rect.width,y:(event.clientY-rect.top)*(display.current?.height??height)/rect.height};
  }
  function customPointer(pointer:'pointerPressed'|'pointerReleased'|'pointerDragged',x:number,y:number){
    const hit=contact.current?.custom;
    if(hit)player.current?.uiInput?.({screenId:screen.id,id:hit.id,pointer,x:Math.floor(x-hit.x),y:Math.floor(y-hit.y)});
  }
  return <>
    <canvas ref={canvas} className="lcd-display" style={{width:'100%',maxWidth:'100%',imageRendering:renderScale===1?'pixelated':'auto'}} width={width} height={commandsOnly?26:height} tabIndex={0} aria-label={screen.title||'Java ME 屏幕'} aria-disabled={disabled}
      onPointerDown={e=>{
        if(disabled||e.button!==0||contact.current)return;
        // Suppress the synthetic mouse press after a tap so it cannot steal IME focus.
        if(modal||e.pointerType==="touch")e.preventDefault();
        const {x,y}=coords(e);
        contact.current={id:e.pointerId,x,y,lastY:y,drag:false,custom:display.current?.customAt(x,y)};
        e.currentTarget.setPointerCapture(e.pointerId);
        if(!modal)e.currentTarget.focus({preventScroll:true});
        customPointer('pointerPressed',x,y);
      }}
      onPointerMove={e=>{
        const touch=contact.current;
        if(disabled||touch?.id!==e.pointerId)return;
        const {x,y}=coords(e);
        if(touch.custom){customPointer('pointerDragged',x,y);return;}
        if(Math.abs(y-touch.y)>4||Math.abs(x-touch.x)>4)touch.drag=true;
        if(touch.drag){display.current?.scroll(touch.lastY-y);touch.lastY=y;}
      }}
      onPointerUp={e=>{
        const touch=contact.current;
        if(touch?.id!==e.pointerId)return;
        const {x,y}=coords(e);
        if(touch.custom)customPointer('pointerReleased',x,y);
        else if(!disabled&&!touch.drag&&Math.abs(x-touch.x)<=4&&Math.abs(y-touch.y)<=4)display.current?.tap(x,y);
        contact.current=null;
      }}
      onLostPointerCapture={()=>{if(contact.current)customPointer('pointerReleased',contact.current.x,contact.current.lastY);contact.current=null;}}
      onWheel={e=>{if(!disabled)display.current?.scroll(e.deltaY);}}>
      {screen.items.map(i=><span key={i.id}>{i.label} {(i.constraints??0)&65536?'•'.repeat(i.text?.length??0):i.text} {i.options?.join(' ')}</span>)}
      {commands.map((c,i)=><button key={i} disabled={disabled} onClick={()=>player.current?.command?.(i)}>{c.label}</button>)}
    </canvas>
    {/* A press on the canvas may move focus here before keyup. The host
        releases only keys it already owns, including that opening press. */}
    {!singleLine&&!secretModal&&
      <textarea ref={ime} className="lcd-ime" tabIndex={-1} disabled={disabled} aria-label="手机输入法"
        {...entry.handlers} onFocus={resumeEditor} onBlur={finish} onKeyDown={handleKey}/>}
    {(singleLine||screen.items.some(item=>midpTextOptions(item.constraints).password))&&
      <input ref={single} type={singleLine&&!midpTextOptions(screen.items[0]?.constraints).password?'text':'password'} className="lcd-ime" tabIndex={-1} disabled={disabled} aria-label="手机输入法"
        {...entry.handlers} onFocus={resumeEditor} onBlur={finish} onKeyDown={handleKey}/>}
  </>;
}
