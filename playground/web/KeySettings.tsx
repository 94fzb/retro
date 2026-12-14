import {useState,type KeyboardEvent} from 'react';
import {Button,Collapse} from 'antd';
import {UndoOutlined} from '@ant-design/icons';
import type {PlayerDisplayControls} from 'retro-software-runtime/player';
import './key-settings.css';

const names:Record<string,string>={ArrowUp:'↑',ArrowLeft:'←',ArrowRight:'→',ArrowDown:'↓',' ':'空格'};

export function KeySettings({controls}:{controls?:PlayerDisplayControls}){
  const keyboard=controls?.keyboard;
  const [editing,setEditing]=useState('');
  const [error,setError]=useState('');
  if(!keyboard)return null;
  function capture(event:KeyboardEvent,id:string){
    if(editing!==id||event.key==='Tab')return;
    event.preventDefault();
    event.stopPropagation();
    if(event.repeat||event.nativeEvent.isComposing)return;
    if(event.key==='Escape'){setEditing('');setError('');return;}
    const problem=event.ctrlKey||event.altKey||event.metaKey?'组合键不可用':keyboard?.assign(id,event.key);
    setError(problem??'');
    if(!problem)setEditing('');
  }
  return <Collapse className="key-settings" ghost size="small" items={[{
    key:'keyboard',label:'当前软件按键',children:<>
      <div className="key-bindings">
        {keyboard.bindings.map(({id,label,key})=>
          <Button key={id} aria-label={'设置按键 '+label} aria-pressed={editing===id}
            type={editing===id?'primary':'default'}
            onClick={e=>{e.currentTarget.focus({preventScroll:true});setEditing(editing===id?'':id);setError('');}}
            onBlur={()=>{setEditing('');setError('');}}
            onKeyDown={event=>capture(event,id)}>
            <span>{label}</span>
            <kbd>{editing===id?'…':names[key]??(key.length===1?key.toUpperCase():key)}</kbd>
          </Button>)}
      </div>
      <div className="key-settings-footer">
        <span role="status">{error||(!keyboard.stored?'仅本次有效':'')}</span>
        <Button type="link" size="small" icon={<UndoOutlined/>} disabled={!keyboard.changed} onClick={keyboard.reset}>恢复默认</Button>
      </div>
    </>,
  }]}/>;
}
