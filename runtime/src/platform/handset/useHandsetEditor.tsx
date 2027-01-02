import {useRef,type ComponentProps,type RefObject} from 'react';
import {LcdTextEditor,type LcdEditorHandle} from './LcdTextEditor';
import {focusScreen} from './playerFocus';

type Props=ComponentProps<typeof LcdTextEditor>;

// The modal owns both key edges for as long as it is open. Keep it
// mounted while paused so the local draft survives without a guest reply.
export function useHandsetEditor(canvas:RefObject<HTMLCanvasElement|null>,{request,...props}:Omit<Props,'request'|'ref'>&{request?:Props['request']|null}){
  const editor=useRef<LcdEditorHandle>(null);
  const held=useRef(new Set<string>());
  function route(key:string,down:boolean){
    // Confirmation may close the modal before the virtual key comes up.
    const owned=held.current.delete(key);
    if(!request)return !down&&owned;
    if(down)held.current.add(key);
    // A slider or a toolbar action may have blurred the IME while the
    // editor stayed open. Restore it before handling a virtual key.
    if(down&&!props.disabled)focusScreen(canvas.current);
    editor.current?.key(key,down);
    return true;
  }
  const overlay=request&&<LcdTextEditor key={request.id} ref={editor} request={request} {...props}/>;
  return {route,overlay};
}
