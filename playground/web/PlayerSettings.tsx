import {useSyncExternalStore} from 'react';
import {Alert,Divider,Flex,Form,Select,Slider,Switch} from 'antd';
import {phoneResolutions,type RuntimeSettingsStore,type RuntimePreferences} from 'retro-software-runtime';
import type {Platform} from './software';

import type {FullscreenJavaLayout,HandsetAppearance,PlayerDisplayControls} from 'retro-software-runtime/player';

const appearanceOptions: {value:HandsetAppearance;label:string}[] = [
  {value:'5310',label:'Nokia 5310 XpressMusic · 红色'},
  {value:'5310-blue',label:'Nokia 5310 XpressMusic · 蓝色'},
  {value:'keypad',label:'通用键盘'},
];

const javaLayoutOptions: {value:FullscreenJavaLayout;label:string}[] = [
  {value:'touch',label:'触屏模式'},
  {value:'game',label:'游戏模式（虚拟手柄）'},
  {value:'keypad',label:'完整手机键盘'},
];

export function DisplaySettings({controls}:{controls?:PlayerDisplayControls}){
  return (controls?.handsetAppearance||controls?.javaLayout)
    ?<Form layout="vertical" component="div" className="settings-form display-controls-form">
      {controls.handsetAppearance&&<Form.Item label="手机外观" htmlFor="handset-appearance">
        <Select<HandsetAppearance> id="handset-appearance" value={controls.handsetAppearance.value}
          options={controls.handsetAppearance.mtk?[{value:'mtk',label:'MTK 双卡触屏手机'},...appearanceOptions]:appearanceOptions}
          onChange={controls.handsetAppearance.onChange}/>
      </Form.Item>}
      {controls.javaLayout&&<Form.Item label="全屏操作布局" htmlFor="fullscreen-layout">
        <Select<FullscreenJavaLayout> id="fullscreen-layout" value={controls.javaLayout.value}
          options={javaLayoutOptions} onChange={controls.javaLayout.onChange}/>
      </Form.Item>}
    </Form>
    :<>
      {controls?.appearance&&<div className="player-preference">{controls.appearance}</div>}
      {controls?.fullscreenLayout&&<div className="player-preference"><label>全屏操作布局{controls.fullscreenLayout}</label></div>}
    </>;
}

export function PlayerSettings({settings,platform}:{settings:RuntimeSettingsStore;platform:Platform}) {
  const {display,audio,j2me,mrp}=useSyncExternalStore(settings.subscribe,settings.getSnapshot);
  const group=platform==='java'?'j2me':'mrp';
  const resolution=platform==='java'?j2me.resolution:mrp.resolution;
  const resolutions=phoneResolutions[group];
  return <Form layout="vertical" component="div" className="settings-form">
    {platform==='nes'?<Form.Item label="图片效果" htmlFor="image-mode" extra="按卡带版本匹配高清素材，未匹配的图块保留原始像素。">
      <Select<'original'|'hd'> id="image-mode" value={display.imageMode==='hd'?'hd':'original'}
        options={[{value:'original',label:'原始像素'},{value:'hd',label:'高清素材优先'}]}
        onChange={imageMode=>settings.update('display',{imageMode})}/>
    </Form.Item>:<>
      <Form.Item label="下次启动分辨率" htmlFor="resolution">
        <Select id="resolution" value={resolution} options={resolutions.map(value=>({value,label:value.replace('x',' × ')}))}
          onChange={value=>settings.update(group,{resolution:value})}/>
      </Form.Item>
      {platform==='java'&&<Form.Item label="下次启动机型" htmlFor="java-profile">
        <Select<RuntimePreferences['j2me']['profile']> id="java-profile" value={j2me.profile}
          options={[{value:'auto',label:'自动识别'},{value:'nokia',label:'Nokia'},{value:'generic',label:'通用 MIDP'}]}
          onChange={profile=>settings.update('j2me',{profile})}/>
      </Form.Item>}
      <Form.Item label="图片效果" htmlFor="image-mode">
        <Select<RuntimePreferences['display']['imageMode']> id="image-mode" value={platform==='mrp'&&display.imageMode==='hd'?'xbr':display.imageMode}
          options={[{value:'original',label:'原始像素'},{value:'xbr',label:'xBR 边缘增强'},...(platform==='java'?[{value:'hd',label:'AI 重绘（按游戏版本匹配）'}]:[])]}
          onChange={mode=>settings.update('display',mode==='original'?{imageMode:mode}:{imageMode:mode,sharp:true})}/>
      </Form.Item>
      <Flex className="switch-row" justify="space-between" align="center">
        <div className="switch-copy">
          <label htmlFor="sharp">清晰绘制</label>
          <span>按设备像素比缩放画面，关闭则保持原始像素</span>
        </div>
        <Switch id="sharp" checked={display.sharp} onChange={sharp=>settings.update('display',sharp?{sharp}:{sharp,imageMode:'original'})}/>
      </Flex>
      <Flex className="switch-row" justify="space-between" align="center">
        <div className="switch-copy">
          <label htmlFor="protect-small">小字清晰优先</label>
          <span>在 xBR / AI 增强时尽量保留细小文字锐度</span>
        </div>
        <Switch id="protect-small" checked={display.protectSmall} disabled={display.imageMode==='original'} onChange={protectSmall=>settings.update('display',{protectSmall})}/>
      </Flex>
      <Divider className="settings-divider"/>
    </>}
    {platform==='java'&&typeof navigator.vibrate==='function'&&
      <Flex className="switch-row" justify="space-between" align="center">
        <div className="switch-copy">
          <label htmlFor="game-key-vibration">全屏游戏按键振动</label>
          <span>触屏按下方向键或动作键时提供短促触觉反馈</span>
        </div>
        <Switch id="game-key-vibration" checked={j2me.gameKeyVibration!==false}
          onChange={gameKeyVibration=>settings.update('j2me',{gameKeyVibration})}/>
      </Flex>}
    <Flex className="switch-row" justify="space-between" align="center">
      <div className="switch-copy">
        <label htmlFor="muted">静音</label>
        <span>静音当前浏览器的运行声音输出</span>
      </div>
      <Switch id="muted" checked={audio.muted} onChange={muted=>settings.update('audio',{muted})}/>
    </Flex>
    <Form.Item label="音量" htmlFor="volume"><Flex align="center" gap="middle">
      <Slider id="volume" ariaLabelForHandle="音量" disabled={audio.muted} value={audio.volume} onChange={volume=>settings.update('audio',{volume})}/>
      <span className="volume-value">{audio.muted?'静音':audio.volume+'%'}</span>
    </Flex></Form.Item>
    {!settings.stored&&<Alert type="warning" showIcon title="当前浏览器只能在本次会话保留设置。"/>}
  </Form>;
}
