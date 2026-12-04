import {useEffect,useRef,useState} from 'react';
import {openHandsetDevices,type HandsetDevices} from 'retro-software-runtime';

export function DeviceLab() {
  const device=useRef<HandsetDevices|null>(null);
  const [result,setResult]=useState(''),[warning,setWarning]=useState('');
  const [ready,setReady]=useState(false);
  useEffect(()=>{
    let closed=false;
    void openHandsetDevices('example-device-lab',message=>{if(!closed)setWarning(message);}).then(d=>{
      if(closed){void d.close();return;}
      device.current=d;setReady(true);
    }).catch(e=>{if(!closed)setWarning(String(e));});
    return ()=>{closed=true;void device.current?.close();device.current=null;};
  },[]);
  function readPhone(){
    const {sim,battery}=device.current!;
    const atr=sim.reset().map(b=>b.toString(16).padStart(2,'0')).join(' ').toUpperCase();
    const state=battery.read();
    setResult(sim.operatorName+'（模拟 SIM，ATR '+atr+'） · 电量 '+Math.round(state.level*100)+'%（'+
      (state.source==='browser'?'浏览器报告':'模拟电池')+'，'+(state.charging?'充电中':'未充电')+'）');
  }
  async function tone(){
    const audio=device.current!.audio;
    try{await audio.unlock();audio.tone([660],0);audio.tone([],240);setResult('已向浏览器音频输出发送 660 Hz、240 毫秒的提示音');}
    catch(e){setResult(String(e));}
  }
  return <section className="lab"><div><h2>浏览器硬件接口</h2><p>用独立的测试设备体验手机共用的接口。</p></div>
    <div><div className="actions"><button disabled={!ready} onClick={readPhone}>读取 SIM 与电量</button>
    <button disabled={!ready} onClick={()=>void tone()}>试听提示音</button></div>
    {result&&<output>{result}</output>}{warning&&<p>{warning}</p>}</div></section>;
}
