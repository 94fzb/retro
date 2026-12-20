import {useLayoutEffect,useRef,type PointerEvent,type RefObject} from 'react';
import {LcdUiCanvas,type LcdCommand} from '../lcdui-canvas';
import type {UIScreen,UIInput,UIItem} from '../ui';
import './lcd-display.css';
interface LcdHost {
  input(key:number,down:boolean):void;
  command?(index:number):void;
  uiInput?(data:UIInput):void;
  image?(id:number):Promise<HTMLCanvasElement|ImageBitmap|undefined>|undefined;
}

interface Props {
  onPaint?:()=>void;
  width?:number; height?:number; renderScale?:number;
  screen:UIScreen; commands:LcdCommand[]; disabled:boolean; commandsOnly:boolean;
  display:RefObject<LcdUiCanvas|null>; player:RefObject<LcdHost|null>;
}
export function LcdDisplay({screen,commands,disabled,commandsOnly,display,player,width=240,height=320,renderScale,onPaint}:Props) {
  const canvas=useRef<HTMLCanvasElement>(null),ime=useRef<HTMLTextAreaElement>(null);
  const editing=useRef<UIItem|null>(null),composing=useRef(false);
  const contact=useRef<{id:number;x:number;y:number;lastY:number;drag:boolean;custom?:{id:number;x:number;y:number}}|null>(null);
  function preview(send:boolean){
    const node=ime.current,item=editing.current;
    if(!node||!item)return;
    display.current?.setDraft({id:item.id,value:node.value,caret:node.selectionEnd,start:node.selectionStart});
    if(send&&!composing.current)player.current?.uiInput?.({screenId:screen.id,id:item.id,value:node.value,caret:node.selectionEnd});
  }
  function finish(){
    if(editing.current)preview(true);
    editing.current=null;display.current?.setDraft();
  }
  useLayoutEffect(()=>{
    display.current=new LcdUiCanvas(canvas.current!,{
      painted:onPaint,
      command:index=>player.current?.command?.(index),
      key:(code,down)=>player.current?.input(code,down),
      input:value=>player.current?.uiInput?.(value),
      image:id=>player.current?.image?.(id),
      edit(item){
        const node=ime.current!;
        editing.current=item;node.value=item.text??'';
        node.maxLength=item.maxSize??65535;
        const kind=(item.constraints??0)&65535;
        node.inputMode=item.kind==='date'?'text':kind===2?'numeric':kind===3?'tel':kind===4?'url':kind===5?'decimal':kind===1?'email':'text';
        node.setAttribute('aria-label',item.label||'编辑文字');
        const caret=item.caret??node.value.length;node.setSelectionRange(caret,caret);
        node.focus({preventScroll:true});preview(false);
      },
    },commandsOnly);
    if(!commandsOnly)canvas.current!.focus({preventScroll:true});
    return ()=>{display.current?.dispose();display.current=null;editing.current=null;};
  },[display,player,commandsOnly,screen.id,onPaint]);
  useLayoutEffect(()=>{
    const node=canvas.current!;
    function resize(){
      const scale=renderScale??window.devicePixelRatio*node.getBoundingClientRect().width/width;
      display.current?.resize(width,height,scale);
    }
    resize();
    if(renderScale!==undefined)return;
    const observer=new ResizeObserver(resize);
    observer.observe(node);
    window.addEventListener('resize',resize);
    return ()=>{observer.disconnect();window.removeEventListener('resize',resize);};
  },[display,width,height,renderScale,commandsOnly,screen.id]);
  useLayoutEffect(()=>{display.current?.update(screen,commands);},[display,screen,commands,commandsOnly,width,height]);
  useLayoutEffect(()=>{contact.current=null;if(disabled)ime.current?.blur();},[screen.id,disabled]);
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
        if(e.pointerType==="touch")e.preventDefault();
        const {x,y}=coords(e);
        contact.current={id:e.pointerId,x,y,lastY:y,drag:false,custom:display.current?.customAt(x,y)};
        e.currentTarget.setPointerCapture(e.pointerId);e.currentTarget.focus({preventScroll:true});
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
    <textarea ref={ime} className="lcd-ime" tabIndex={-1} disabled={disabled} aria-label="手机输入法"
      autoComplete="off" spellCheck={false} onBlur={finish} onChange={()=>preview(true)} onSelect={()=>preview(false)}
      onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={()=>{composing.current=false;preview(true);}}
      onKeyDown={e=>{
        if(e.nativeEvent.isComposing)return;
        if(e.key==='Escape'||e.key==='Enter'&&screen.kind!=='textbox'){e.preventDefault();canvas.current?.focus();}
        if(e.key==='F1'||e.key==='F2'){e.preventDefault();canvas.current?.focus();display.current?.key(e.key==='F1'?-6:-7,true);}
      }}/>
  </>;
}
