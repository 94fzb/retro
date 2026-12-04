import {useLayoutEffect} from 'react';
import {Button,Card,Drawer,Flex,Tabs} from 'antd';
import {HddOutlined,SettingOutlined,ToolOutlined} from '@ant-design/icons';
import type {RuntimeSettingsStore} from 'retro-software-runtime';
import {CardManager} from './CardManager';
import {DeviceLab} from './DeviceLab';
import {PlayerSettings} from './PlayerSettings';
import type {Environment} from '../../web/shared/catalog';

export function WorkbenchTools({page,section,settings}:{page:Environment|'devices';section?:string;settings:RuntimeSettingsStore}){
  const software=page==='java'||page==='mrp'||page==='nes';
  const active=section==='hardware'||section==='storage'||(software&&section==='settings')?section:undefined;
  const show=(key:string)=>{location.hash=page+'/'+key;};
  useLayoutEffect(()=>settings.subscribeOpen(section=>{location.hash=page+'/'+(section==='saves'?'storage':'settings');}),[page,settings]);
  const tabs=<Tabs activeKey={active??'storage'} onChange={show} items={[
    ...(software?[{key:'settings',label:'运行设置',icon:<SettingOutlined aria-hidden="true"/>,children:<PlayerSettings platform={page} settings={settings}/>}]:[]),
    {key:'storage',label:'存储卡',icon:<HddOutlined aria-hidden="true"/>,children:<CardManager/>},
    {key:'hardware',label:'硬件检测',icon:<ToolOutlined aria-hidden="true"/>,children:<DeviceLab/>},
  ]}/>;
  if(page==='devices')return <Card className="tools-card">{tabs}</Card>;
  return <>
    <Card className="tools-card tools-shortcuts" size="small">
      <Flex justify="space-between" align="center" wrap gap="small"><strong>浏览器设备</strong><Flex wrap gap="small">
        <Button icon={<HddOutlined aria-hidden="true"/>} onClick={()=>show('storage')}>管理存储卡</Button>
        <Button icon={<ToolOutlined aria-hidden="true"/>} onClick={()=>show('hardware')}>硬件检测</Button>
      </Flex></Flex>
    </Card>
    <Drawer title={software?'设置与设备':'浏览器设备'} size="min(600px, 100vw)" open={!!active} onClose={()=>{location.hash=page;}} destroyOnHidden>
      {tabs}
    </Drawer>
  </>;
}
