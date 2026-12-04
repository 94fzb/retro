import {useEffect,useRef,useState,type CSSProperties} from 'react';

// Platform adapters supply constraints and own acceptance/command semantics.
export type TextInputProps={
  value:string;label:string;maxLength?:number;caret?:number;multiline?:boolean;password?:boolean;
  inputMode?:'text'|'numeric'|'decimal'|'tel'|'email'|'url';readOnly?:boolean;disabled?:boolean;
  autoFocus?:boolean;style?:CSSProperties;onEdit:(value:string,caret:number)=>void;
  onCompositionChange?:(composing:boolean)=>void;
};
export function TextInput({value,label,maxLength,caret,multiline=false,password=false,inputMode='text',readOnly=false,disabled=false,autoFocus=false,style,onEdit,onCompositionChange}:TextInputProps){
  const [draft,setDraft]=useState(value),element=useRef<HTMLInputElement|HTMLTextAreaElement|null>(null);
  const composing=useRef(false),pending=useRef<string[]>([]),last=useRef({value,caret:caret??value.length});
  useEffect(()=>{
    // Worker echoes may arrive after later keystrokes; do not rewind the draft.
    const index=pending.current.indexOf(value);
    if(index>=0){pending.current.splice(0,index+1);if(pending.current.length)return;}
    else{pending.current=[];if(!composing.current)last.current={value,caret:caret??value.length};}
    if(!composing.current)setDraft(value);
  },[value]);
  useEffect(()=>{
    if(!autoFocus||disabled)return;const node=element.current;node?.focus({preventScroll:true});
    const at=Math.max(0,Math.min(node?.value.length??0,caret??value.length));node?.setSelectionRange(at,at);
  },[autoFocus,disabled]);
  function edit(node:HTMLInputElement|HTMLTextAreaElement){
    if(readOnly||disabled||composing.current)return;
    const next={value:node.value,caret:node.selectionStart??node.value.length};
    if(next.value===last.current.value&&next.caret===last.current.caret)return;
    if(next.value!==last.current.value){pending.current.push(next.value);if(pending.current.length>128)pending.current.shift();}
    last.current=next;onEdit(next.value,next.caret);
  }
  const props={value:draft,maxLength,readOnly,disabled,inputMode,spellCheck:false,autoComplete:'off',autoCapitalize:'none',className:'retro-text-control',
    ref:(node:HTMLInputElement|HTMLTextAreaElement|null)=>{element.current=node;},
    onChange:(event:React.ChangeEvent<HTMLInputElement|HTMLTextAreaElement>)=>{setDraft(event.currentTarget.value);edit(event.currentTarget);},
    onSelect:(event:React.SyntheticEvent<HTMLInputElement|HTMLTextAreaElement>)=>edit(event.currentTarget),
    onCompositionStart:()=>{composing.current=true;onCompositionChange?.(true);},
    onCompositionEnd:(event:React.CompositionEvent<HTMLInputElement|HTMLTextAreaElement>)=>{composing.current=false;onCompositionChange?.(false);setDraft(event.currentTarget.value);edit(event.currentTarget);}};
  return <label className="retro-text-field" style={style}><span>{label}</span>{password?<input {...props} type="password"/>:multiline?<textarea {...props} rows={6}/>:<input {...props} type="text"/>}</label>;
}
