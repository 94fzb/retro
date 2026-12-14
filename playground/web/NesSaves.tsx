import {useLayoutEffect,useRef,useState} from 'react';
import {Button,Flex,Segmented} from 'antd';
import {HistoryOutlined,SaveOutlined} from '@ant-design/icons';
import {NES_SAVE_SLOTS,type NesSaveSlot} from 'retro-software-runtime';
import type {Player} from './software';

const options=NES_SAVE_SLOTS.map(value=>({value,label:'槽位 '+value}));
const time=new Intl.DateTimeFormat('zh-CN',{dateStyle:'short',timeStyle:'medium'});
const message=(error:unknown)=>error instanceof Error?error.message:String(error);

interface Props {
  player:Player|null;
  onBusy:(busy:boolean)=>void;
  focusPlayer:()=>void;
}

export function NesSaves({player,onBusy,focusPlayer}:Props){
  const [slot,setSlot]=useState<NesSaveSlot>(1);
  const [info,setInfo]=useState<{savedAt:number|null}>();
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(true);
  const [pending,setPending]=useState<'save'|'load'>();
  const locked=useRef(false);
  const generation=useRef(0);

  useLayoutEffect(()=>{
    const current=++generation.current;
    setLoading(true);setInfo(undefined);setError('');
    player?.slotInfo?.(slot).then(value=>{
      if(current===generation.current){setInfo(value);setLoading(false);}
    },reason=>{
      if(current===generation.current){setError(message(reason));setLoading(false);}
    });
    return ()=>{generation.current++;};
  },[slot,player]);

  async function run(save:boolean){
    if(locked.current||loading||!player?.state||(!save&&!info))return;
    const current=generation.current;
    locked.current=true;onBusy(true);setPending(save?'save':'load');setError('');
    try{
      const value=await player.state(save,slot);
      if(current===generation.current)setInfo(value);
    }catch(reason){
      if(current===generation.current)setError(message(reason));
    }finally{
      if(current===generation.current){
        locked.current=false;onBusy(false);setPending(undefined);focusPlayer();
      }
    }
  }

  return <Flex vertical gap={6} style={{gridColumn:'1/-1',minWidth:0}}>
    <Segmented<NesSaveSlot> block aria-label="即时存档槽位" options={options}
      value={slot} disabled={!!pending} onChange={value=>{if(!locked.current)setSlot(value);}}/>
    <span role="status" style={{fontSize:12,color:error?'#b42728':'var(--retro-muted)',overflowWrap:'anywhere'}}>
      {error||(loading?'正在检查存档…':!info?'空槽位':info.savedAt?'最近保存 · '+time.format(info.savedAt):'已有存档 · 保存时间未知')}
    </span>
    <Flex className="save-actions" style={{marginTop:0}}>
      <Button icon={<SaveOutlined/>} loading={pending==='save'} disabled={loading||!!pending} onClick={()=>void run(true)}>保存即时存档</Button>
      <Button icon={<HistoryOutlined/>} loading={pending==='load'} disabled={loading||!!pending||!info} onClick={()=>void run(false)}>读取即时存档</Button>
    </Flex>
  </Flex>;
}
