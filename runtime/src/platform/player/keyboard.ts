import {useMemo,useState} from 'react';
import {switches} from '../../core/handset/nokia5310-keys';
import {isSymbianKey} from '../../core/symbian/input';
import {createPhoneKeyMap} from '../handset/keyboard';
import {playerKeyCode,type KeyProfile} from './profiles';

const phoneKey=createPhoneKeyMap();
const nesKeys=new Map(Object.entries({ArrowUp:'ArrowUp',ArrowDown:'ArrowDown',ArrowLeft:'ArrowLeft',ArrowRight:'ArrowRight',z:'A',x:'B',Enter:'Start',Shift:'Select'}));
const normalize=(key:string)=>key.length===1?key.toLowerCase():key;
const print=(key:string)=>key===' '?'空格':key.length===1?key.toUpperCase():key;
type Binding={id:string;label:string;key:string;aliases:string[]};

export interface PlayerKeyboard {
  bindings:readonly Binding[];
  changed:boolean;
  stored:boolean;
  assign:(id:string,key:string)=>string|undefined;
  reset:()=>void;
  resolve:(key:string)=>string|undefined;
}

export function defaultKey(profile:KeyProfile,key:string){
  if(profile==='nes')return nesKeys.get(normalize(key));
  if(profile==='s60'&&(key==='Backspace'||key==='Clear'))return 'Clear';
  if(profile==='s60'&&key===' ')return 'Enter';
  const id=phoneKey(key);
  return profile==='s60'&&id&&!isSymbianKey(id)?undefined:id;
}

export function keyboardId(profile:KeyProfile,hash?:string){
  if(profile!=='firmware'&&hash&&/^[a-f\d]{64}$/i.test(hash))return 'retro-runtime:keyboard:'+profile+':'+hash.toLowerCase();
}

function defaults(profile:KeyProfile):Binding[]{
  const directions=[['ArrowUp','上'],['ArrowDown','下'],['ArrowLeft','左'],['ArrowRight','右']];
  const keys:Binding[]=directions.map(([id,label])=>({id,label,key:id,aliases:[]}));
  if(profile==='nes'){
    return keys.concat([['A','A','z'],['B','B','x'],['Start','开始','Enter'],['Select','选择','Shift']]
      .map(([id,label,key])=>({id,label,key,aliases:[]})));
  }
  if(profile==='firmware')return [];
  for(const {id,label,shortcut} of switches){
    if(id.startsWith('Arrow'))continue;
    if(profile==='s60'?!isSymbianKey(id):playerKeyCode(profile,id)===undefined)continue;
    const aliases=id==='SoftLeft'?['F1']:id==='SoftRight'?(profile==='s60'?['F2']:['F2','Backspace']):[];
    if(profile==='s60'&&id==='Enter')aliases.push(' ');
    keys.push({id,label,key:id==='SoftLeft'?'q':id==='SoftRight'?'e':shortcut,aliases});
  }
  if(profile==='s60')keys.push({id:'Clear',label:'清除',key:'Backspace',aliases:['Clear']});
  return keys;
}

function valid(key:string){
  return /^[ -~]$/.test(key)||/^(Arrow(Left|Right|Up|Down)|Enter|Backspace|Shift|F[1-4])$/.test(key);
}

function conflict(bindings:Binding[],id:string,key:string){
  if(!valid(key))return '该键不可用';
  const owner=bindings.find(item=>item.id!==id&&(item.key===key||item.aliases.includes(key)));
  if(owner)return print(key)+' 已分配给「'+owner.label+'」';
}

export function keyboardLayout(profile:KeyProfile,raw:string|null){
  const original=defaults(profile);
  if(!raw)return original;
  try{
    const saved=JSON.parse(raw);
    const bindings=original.map(item=>({...item,key:typeof saved[item.id]==='string'?normalize(saved[item.id]):item.key}));
    if(!bindings.some(item=>conflict(bindings,item.id,item.key)))return bindings;
  }catch{ /* Ignore invalid local preferences. */ }
  return original;
}

export function usePlayerKeyboard(profile:KeyProfile,hash?:string){
  const id=keyboardId(profile,hash);
  const [edited,setEdited]=useState<{id:string;bindings:Binding[];stored:boolean}>();
  return useMemo(():PlayerKeyboard|undefined=>{
    if(!id)return;
    const original=defaults(profile);
    let bindings=original,stored=true;
    if(edited?.id===id)({bindings,stored}=edited);
    else try{bindings=keyboardLayout(profile,localStorage.getItem(id));}catch{stored=false;}
    const changed=bindings.some((item,i)=>item.key!==original[i].key);
    function save(next:Binding[]){
      let saved=true;
      try{
        if(next===original)localStorage.removeItem(id!);
        else localStorage.setItem(id!,JSON.stringify(Object.fromEntries(next.map(item=>[item.id,item.key]))));
      }catch{saved=false;}
      setEdited({id:id!,bindings:next,stored:saved});
    }
    return {
      bindings,changed,stored,
      resolve(key){
        const input=normalize(key);
        return bindings.find(item=>item.key===input||item.aliases.includes(input))?.id;
      },
      assign(target,key){
        const input=normalize(key);
        const error=conflict(bindings,target,input);
        if(error)return error;
        save(bindings.map(item=>item.id===target?{...item,key:input}:item));
      },
      reset(){save(original);},
    };
  },[id,profile,edited]);
}

export function keyHints(profile:KeyProfile,keyboard?:PlayerKeyboard):[string,string][]{
  function label(id:string,fallback:string){
    const binding=keyboard?.bindings.find(item=>item.id===id);
    return binding?[...new Set([binding.key,...binding.aliases])].map(print).join(' / '):fallback;
  }
  const directions=['ArrowUp','ArrowLeft','ArrowDown','ArrowRight'];
  const movement=directions.some(key=>label(key,key)!==key)
    ? directions.map(key=>label(key,key).replace('Arrow','')).join(' '):'方向键';
  if(profile==='nes')return [[movement,'移动'],[label('A','Z')+' / '+label('B','X'),'A / B'],[label('Start','Enter'),'开始'],[label('Select','Shift'),'选择']];
  const hints:[string,string][]=[[movement,'移动'],[label('Enter','Enter'),'中键'],[label('SoftLeft','Q / F1'),'左软键'],
    [label('SoftRight',profile==='s60'?'E / F2':'E / F2 / Backspace'),'右软键']];
  if(profile==='s60')hints.push([label('Clear','Backspace / Clear'),'清除']);
  return hints;
}
