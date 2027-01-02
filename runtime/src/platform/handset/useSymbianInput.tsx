import {useLayoutEffect,useRef,useState,useSyncExternalStore,type MouseEvent,type KeyboardEvent,type RefObject} from 'react';
import type {RuntimeSettingsStore} from './settings';
import type {runSymbian,SymbianEditor,SymbianDisplayOptions,SymbianBinding} from '../../symbian';
import {isSymbianKey} from '../../core/symbian/input';
import {measureLcdScale,observeLcdSize} from './lcd-scale';
import {useHandsetEditor} from './useHandsetEditor';
import {focusScreen} from './playerFocus';
import {observePageVisibility} from './visibility';

type Draft={request:Parameters<SymbianEditor>[0];submit:Parameters<SymbianEditor>[1]};

// The full player and local SIS diagnostic share the same VM session API,
// handset editor, IME composition and virtual/physical key routing.
export function useSymbianInput(canvas:RefObject<HTMLCanvasElement|null>,sharp:boolean,imageMode:'original'|'hd',settings:RuntimeSettingsStore,hdLibrary?:string){
  const session=useRef<ReturnType<typeof runSymbian>|null>(null);
  const {audio}=useSyncExternalStore(settings.subscribe,settings.getSnapshot);
  useLayoutEffect(()=>{session.current?.setVolume(audio.volume);},[audio.volume]);
  useLayoutEffect(()=>{session.current?.setMuted(audio.muted);},[audio.muted]);

  const manual=useRef(false),suspended=useRef(false);
  const [paused,setPaused]=useState(false);
  function syncPause(hidden=document.hidden){
    const next=manual.current||hidden;
    if(!session.current||next===suspended.current)return;
    suspended.current=next;
    if(next)session.current.pause();
    else session.current.resume();
    setPaused(next);
  }
  useLayoutEffect(()=>observePageVisibility(syncPause),[]);
  function unlock(){
    if(!suspended.current)session.current?.unlockAudio();
  }
  function requestPause(value:boolean){
    if(manual.current===value)return;
    manual.current=value;
    syncPause();
    if(!suspended.current){
      unlock();
      // On resume the editor restores its draft and focus when enabled.
      if(!draft)focusScreen(canvas.current);
    }
  }
  const interactionProps={
    onPointerDownCapture:unlock,
    onClickCapture:unlock,
    onKeyDownCapture:(event:KeyboardEvent)=>{if(!event.repeat)unlock();},
  };
  const mode=useRef(imageMode);
  const [artStatus,setArtStatus]=useState('');
  useLayoutEffect(()=>{
    mode.current=imageMode;
    if(imageMode==='original')setArtStatus('');
    session.current?.setImageMode(imageMode);
  },[imageMode]);
  function display(signal:AbortSignal):SymbianDisplayOptions{
    return {
      ...settings.getSnapshot().audio,
      imageMode:mode.current,
      hdLibrary,
      onHdStatus(message){
        if(!signal.aborted&&mode.current==='hd')setArtStatus(message);
      },
    };
  }
  // A package may finish loading after the display preference changed.
  // Even an older attach callback must measure the latest committed layout.
  const resize=useRef<()=>void>(()=>{});
  useLayoutEffect(()=>{
    const node=canvas.current;
    const minimum=imageMode==='hd'?2:1;
    resize.current=()=>{
      const measured=node?measureLcdScale(node,240,{roundPixels:true}):1;
      const target=sharp?Math.max(minimum,Math.min(8,Math.round(measured))):1;
      // Fonts have already been rasterized at the target resolution. Avoid
      // a second filtering pass at fractional DPR, but smooth a reduced LCD.
      if(node)node.style.imageRendering=!sharp||measured===target?'pixelated':'auto';
      session.current?.setScale(target,sharp);
    };
    if(sharp&&node)return observeLcdSize(node,resize.current);
    resize.current();
  },[canvas,sharp,imageMode]);
  function attach(current:NonNullable<typeof session.current>){
    session.current=current;
    const audio=settings.getSnapshot().audio;
    current.setVolume(audio.volume);
    current.setMuted(audio.muted);
    manual.current=suspended.current=false;
    setPaused(false);
    syncPause();
    current.setImageMode(mode.current);
    resize.current();
  }
  const [draft,setDraft]=useState<Draft>();
  const onEditor:SymbianEditor=(request,submit)=>setDraft({request,submit});
  function close(){
    session.current=null;
    manual.current=suspended.current=false;
    setPaused(false);
    setArtStatus('');
    setDraft(undefined);
  }
  function send(key:string,down:boolean){
    if((suspended.current&&down)||editor.route(key,down))return;
    if(isSymbianKey(key))session.current?.key(key,down);
  }
  const screenProps={
    onClick(event:MouseEvent<HTMLCanvasElement>){
      if(suspended.current||draft)return;
      const node=event.currentTarget;
      node.focus({preventScroll:true});
      const rect=node.getBoundingClientRect();
      if(!rect.width||!rect.height)return;
      session.current?.edit({x:(event.clientX-rect.left)*240/rect.width,
        y:(event.clientY-rect.top)*320/rect.height});
    },
    onKeyDown(event:KeyboardEvent<HTMLCanvasElement>){
      if(event.key==='F4'&&!event.altKey&&!event.ctrlKey&&!event.metaKey){
        event.preventDefault();
        if(!event.repeat&&!suspended.current&&!draft)session.current?.edit();
      }
    },
  };
  const editor=useHandsetEditor(canvas,{request:draft?.request,width:240,height:320,renderScale:sharp?undefined:1,
    disabled:paused,submit(accepted,value){
      if(!draft||suspended.current)return;
      setDraft(undefined);
      draft.submit(accepted,value);
      canvas.current?.focus({preventScroll:true});
    }});
  const binding:SymbianBinding={attach,onEditor,display,detach(current){
    if(session.current===current)close();
  }};
  return {binding,send,screenProps,overlay:editor.overlay,artStatus,interactionProps,paused,requestPause,
    togglePause:()=>requestPause(!manual.current)};
}
