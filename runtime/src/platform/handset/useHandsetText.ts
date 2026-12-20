// SPDX-License-Identifier: MIT
import {useRef,type SyntheticEvent} from 'react';
import {textCaret} from '../../core/handset/text-input.js';

type Field=HTMLInputElement|HTMLTextAreaElement;
type Edit={value:string;caret:number};
type Options={
  onDraft?:(node:Field)=>void;
  onEdit:(value:string,caret:number)=>void;
  onCompositionChange?:(composing:boolean)=>void;
};

// Browser composition events, change and select may report the same edit
// in different orders. Keep drafts local and publish each settled state once.
export function useHandsetText({onDraft,onEdit,onCompositionChange}:Options){
  const composing=useRef(false);
  const last=useRef<Edit>({value:'',caret:0});
  function reset(value='',caret?:number){
    last.current={value,caret:textCaret(value,caret)};
    if(composing.current)onCompositionChange?.(false);
    composing.current=false;
  }
  function publish(node:Field){
    if(node.readOnly||node.disabled)return;
    onDraft?.(node);
    if(composing.current)return;
    const value=node.value,caret=node.selectionEnd??value.length;
    if(value===last.current.value&&caret===last.current.caret)return;
    last.current={value,caret};
    onEdit(value,caret);
  }
  const change=(event:SyntheticEvent<Field>)=>publish(event.currentTarget);
  const handlers={
    autoComplete:'off',autoCapitalize:'none',spellCheck:false,
    onChange:change,onSelect:change,
    onCompositionStart(){composing.current=true;onCompositionChange?.(true);},
    onCompositionEnd(event:SyntheticEvent<Field>){
      if(!composing.current)return;
      composing.current=false;
      onCompositionChange?.(false);
      publish(event.currentTarget);
    },
  };
  return {handlers,composing,reset,publish};
}
