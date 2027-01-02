import {textCaret,validHandsetText,type TextInputRequest} from './text-input';

export interface EditorDraft {
  readonly value:string;
  readonly caret:number;
}

/** One guest request owns one draft. A host only renders it and forwards
 * events. Cancellation and disposal never send the draft to the guest. */
export function createHandsetEditor(request:TextInputRequest,submit:(accepted:boolean,value:string)=>void){
  let draft:EditorDraft={value:request.text,caret:request.text.length};
  let composing=false,paused=false,settled=false,canRetry=false;
  const enabled=()=>!paused&&!settled&&!composing;
  function edit(value:string,caret?:number){
    if(!enabled())return;
    const position=textCaret(value,caret);
    if(draft.value!==value||draft.caret!==position)draft={value,caret:position};
  }
  function dispose(){
    settled=true;
    canRetry=false;
    composing=false;
    draft={value:'',caret:0};
  }
  function finish(accepted:boolean){
    if(!enabled()||accepted&&!validHandsetText(draft.value,request))return false;
    const value=accepted?draft.value:'';
    dispose();
    canRetry=accepted;
    submit(accepted,value);
    return true;
  }
  return {
    get draft(){return draft;},
    get valid(){return validHandsetText(draft.value,request);},
    get enabled(){return enabled();},
    edit,finish,dispose,
    composition(active:boolean){if(!settled&&!paused)composing=active;},
    pause(value:boolean){paused=value;if(value)composing=false;},
    // A guest may reject an accepted value without changing the request ID.
    retry(next:TextInputRequest){
      if(!next.error||next.id!==request.id||!canRetry)return;
      request=next;
      canRetry=false;
      settled=false;
      draft={value:next.text,caret:next.text.length};
    },
  };
}
