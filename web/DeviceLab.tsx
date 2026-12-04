import {useEffect,useRef,useState} from 'react';
import {Alert,Button,Card,Descriptions,Flex,Spin,Tag} from 'antd';
import {ReloadOutlined,SoundOutlined} from '@ant-design/icons';
import {openHandsetDevices,type HandsetDevices,type BatteryState} from 'retro-software-runtime';

interface Reading {operator:string; atr:string; battery:BatteryState}
function read(device:HandsetDevices):Reading {
  return {operator:device.sim.operatorName,atr:device.sim.reset().map(b=>b.toString(16).padStart(2,'0')).join(' ').toUpperCase(),battery:device.battery.read()};
}
export function DeviceLab() {
  const device=useRef<HandsetDevices|null>(null);
  const [reading,setReading]=useState<Reading>(),[warning,setWarning]=useState(''),[toneSent,setToneSent]=useState(false);
  useEffect(()=>{
    let closed=false;
    void openHandsetDevices('example-device-lab',message=>{if(!closed)setWarning(message);}).then(d=>{
      if(closed){void d.close();return;}
      device.current=d;setReading(read(d));
    }).catch(e=>{if(!closed)setWarning(String(e));});
    return ()=>{closed=true;void device.current?.close();device.current=null;};
  },[]);
  async function tone(){
    const current=device.current;
    if(!current)return;
    try{
      await current.audio.unlock();
      if(device.current!==current)return;
      current.audio.tone([660],0);current.audio.tone([],240);setToneSent(true);
    }catch(e){if(device.current===current)setWarning(String(e));}
  }
  return <div className="hardware-panels">
    <Card size="small" title="SIM 与电量" extra={<Button type="text" size="small" icon={<ReloadOutlined aria-hidden="true"/>} disabled={!device.current}
      onClick={()=>{if(device.current)setReading(read(device.current));}}>重新读取</Button>}>
      {reading?<Descriptions size="small" column={1} items={[
        {key:'operator',label:'运营商',children:<Flex wrap gap="small">{reading.operator}<Tag>模拟 SIM</Tag></Flex>},
        {key:'atr',label:'复位应答（ATR）',children:<code>{reading.atr}</code>},
        {key:'battery',label:'电池',children:<Flex wrap gap="small">{Math.round(reading.battery.level*100)}% · {reading.battery.charging?'充电中':'未充电'}
          <Tag>{reading.battery.source==='browser'?'浏览器报告':'模拟电池'}</Tag></Flex>},
      ]}/>:warning?null:<Spin size="small"/>}
    </Card>
    <Card size="small" title="音频输出"><Flex gap="middle" wrap align="center">
      <Button icon={<SoundOutlined aria-hidden="true"/>} disabled={!device.current} onClick={()=>void tone()}>试听提示音</Button>
      <span role="status">{toneSent?'已发送提示音 · ':''}660 Hz · 240 毫秒</span>
    </Flex></Card>
    {warning&&<Alert type="warning" showIcon title={warning}/>}
  </div>;
}
