import {useEffect,useRef,useState,type PointerEvent,type RefObject} from 'react';
import type {Player,SoftwareHost,SoftwarePlatform} from '../software-session';
import type {LcdCommand,LcdUiCanvas} from '../lcdui-canvas';
import type {TextInputRequest,UIScreen} from '../ui';
import {canvasTouch} from '../player/Controls';
import {playerKeyCode} from '../player/profiles';
import {LcdDisplay} from './LcdDisplay';
import {focusScreen} from './playerFocus';
import {useHandsetEditor} from './useHandsetEditor';

interface Props {
  platform:SoftwarePlatform;
  canvas:RefObject<HTMLCanvasElement|null>;
  player:RefObject<Player|null>;
  active:boolean;
  paused:boolean;
  width:number;
  height:number;
  renderScale?:number;
  onPaint?:()=>void;
}

/** Standard LCDUI and native editor adapter for openSoftware. The canvas
 * stays visible under a Java command strip and an MRP text dialog. */
export function useSoftwareInput({platform,canvas,player,active,paused,width,height,renderScale,onPaint}:Props){
  const display=useRef<LcdUiCanvas|null>(null);
  const [screen,setScreen]=useState<UIScreen|null>(null);
  const [commands,setCommands]=useState<LcdCommand[]>([]);
  const [editor,setEditor]=useState<TextInputRequest|null>(null);
  const handlers:Pick<SoftwareHost,'screen'|'commands'|'editor'>={screen:setScreen,commands:setCommands,editor:setEditor};
  const modal=useHandsetEditor(canvas,{request:editor,disabled:!active||paused,width,height,renderScale,
    submit(accepted,value){if(editor)player.current?.edit?.(accepted,value,editor.id);}});
  function reset(){
    setScreen(null);
    setCommands([]);
    setEditor(null);
  }
  function focus(){
    if(!editor)focusScreen(canvas.current);
  }
  useEffect(()=>{
    if(active&&!paused)focus();
  },[active,paused,!!screen,!!editor]);
  function send(key:string,down:boolean){
    if(!active||paused&&down||modal.route(key,down))return;
    const code=playerKeyCode(platform,key);
    if(code===undefined)return;
    if(display.current)display.current.key(code,down);
    else player.current?.input(code,down);
  }
  function touch(name:string,x:number,y:number){
    const node=canvas.current;
    if(!node||!active||paused||editor)return;
    player.current?.pointer?.(name,Math.floor(x*width/node.width),Math.floor(y*height/node.height));
  }
  const screenProps={
    hidden:!active||!!screen,
    tabIndex:0,
    onPointerDown:(e:PointerEvent<HTMLCanvasElement>)=>canvasTouch(e,'pointerPressed',touch),
    onPointerMove:(e:PointerEvent<HTMLCanvasElement>)=>canvasTouch(e,'pointerDragged',touch),
    onPointerUp:(e:PointerEvent<HTMLCanvasElement>)=>canvasTouch(e,'pointerReleased',touch),
    onPointerCancel:(e:PointerEvent<HTMLCanvasElement>)=>canvasTouch(e,'pointerReleased',touch),
  };
  const overlay=<>
    {active&&platform==='java'&&(screen||commands.length>0)&&
      <LcdDisplay onPaint={onPaint} width={width} height={height} renderScale={renderScale}
        screen={screen??{id:0,title:'',kind:'form',selected:-1,items:[]}} commandsOnly={!screen}
        commands={commands} disabled={paused} display={display} player={player}/>}
    {modal.overlay}
  </>;
  return {handlers,reset,focus,send,screenProps,screenVisible:!!screen,overlay};
}
