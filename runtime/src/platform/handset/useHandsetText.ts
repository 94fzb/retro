// SPDX-License-Identifier: MIT
import {useLayoutEffect,useRef,type SyntheticEvent} from 'react';
import {createTextBridge,type TextBridgeOptions} from './text-bridge';

type Field=HTMLInputElement|HTMLTextAreaElement;

// Adapt React events without giving a rerender a new IME composition session.
export function useHandsetText(options:TextBridgeOptions<Field>){
  const latest=useRef(options);
  useLayoutEffect(()=>{latest.current=options;});
  const instance=useRef<ReturnType<typeof createTextBridge<Field>>|null>(null);
  if(!instance.current)instance.current=createTextBridge<Field>({
    onDraft:node=>latest.current.onDraft?.(node),
    onEdit:(value,caret)=>latest.current.onEdit(value,caret),
    onCompositionChange:active=>latest.current.onCompositionChange?.(active),
  });
  const bridge=instance.current;
  const change=(event:SyntheticEvent<Field>)=>bridge.publish(event.currentTarget);
  const handlers={
    autoComplete:'off',autoCapitalize:'none',spellCheck:false,
    onChange:change,onSelect:change,
    onCompositionStart:bridge.start,
    onCompositionEnd:(event:SyntheticEvent<Field>)=>bridge.end(event.currentTarget),
  };
  return {handlers,bridge,reset:bridge.reset,publish:bridge.publish};
}
