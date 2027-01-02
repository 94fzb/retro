import {switches} from '../../core/handset/nokia5310-keys';

/** Translate KeyboardEvent.key to a physical phone switch. A null override unbinds a key. */
export function createPhoneKeyMap(overrides: Readonly<Record<string, string | null>> = {}) {
  const bindings = new Map(switches.map(key => [key.shortcut, key.id]));
  const normalize = (key: string) => key.length === 1 ? key.toLowerCase() : key;
  for (const [key, id] of Object.entries({q: 'SoftLeft', e: 'SoftRight', Backspace: 'SoftRight', ...overrides})) {
    if (id === null) bindings.delete(normalize(key));
    else bindings.set(normalize(key), id);
  }
  return (key: string) => bindings.get(normalize(key));
}

type CaptureEvent=Pick<KeyboardEvent,'key'|'repeat'|'ctrlKey'|'altKey'|'metaKey'|'preventDefault'|'stopPropagation'>&{
  isComposing?:boolean;
  nativeEvent?:Pick<KeyboardEvent,'isComposing'>;
};

/** One active remapping control per keyboard. Hosts pass through keydown
 * and call cancel on blur. The layout owns validation and persistence. */
export function createKeyCapture(assign:(id:string,key:string)=>string|undefined){
  let state:Readonly<{editing:string;error:string}>={editing:'',error:''};
  const listeners=new Set<()=>void>();
  function update(editing:string,error=''){
    if(state.editing===editing&&state.error===error)return;
    state={editing,error};
    listeners.forEach(notify=>notify());
  }
  const cancel=()=>update('');
  return {
    getSnapshot:()=>state,
    subscribe(notify:()=>void){
      listeners.add(notify);
      return ()=>{listeners.delete(notify);};
    },
    toggle(id:string,control?:Pick<HTMLElement,'focus'>){
      control?.focus({preventScroll:true});
      update(state.editing===id?'':id);
    },
    cancel,
    keyDown(id:string,event:CaptureEvent){
      if(!id||state.editing!==id||event.key==='Tab')return;
      event.preventDefault();
      event.stopPropagation();
      if(event.repeat||event.isComposing||event.nativeEvent?.isComposing)return;
      if(event.key==='Escape')return cancel();
      // Shift is a valid standalone key (NES Select).
      const error=event.ctrlKey||event.altKey||event.metaKey?'组合键不可用':assign(id,event.key);
      if(error)update(id,error);
      else cancel();
    },
  };
}
